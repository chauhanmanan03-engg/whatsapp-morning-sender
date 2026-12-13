import EventEmitter from 'node:events';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  appendLogEntry,
  createRunRecord,
  getSettings,
  updateRunRecord,
} from '../storage/store.js';
import { whatsappManager } from './client.js';
import {
  classifySendError,
  renderCaption,
  resolveRecipientDisplayName,
} from './message-utils.js';

export { classifySendError, renderCaption, resolveRecipientDisplayName };

function randomIntInclusive(min, max) {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  if (hi <= lo) return lo;
  return Math.floor(Math.random() * (hi - lo + 1)) + lo;
}

/**
 * Sleeps for `ms` milliseconds while respecting an AbortSignal so users can
 * cancel an active queue immediately without waiting out a delay.
 */
function abortableSleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Delivery job cancelled by user.');
      err.code = 'JOB_CANCELLED';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('Delivery job cancelled by user.');
      err.code = 'JOB_CANCELLED';
      reject(err);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class DeliveryManager extends EventEmitter {
  constructor() {
    super();
    this.activeJob = null;
    this.abortController = null;
  }

  getActiveJob() {
    return this.activeJob ? { ...this.activeJob } : null;
  }

  isBusy() {
    return Boolean(this.activeJob);
  }

  cancelActiveJob() {
    if (!this.activeJob || !this.abortController) {
      return false;
    }
    this.abortController.abort();
    return true;
  }

  emitProgress(patch = {}) {
    if (this.activeJob) {
      this.activeJob = { ...this.activeJob, ...patch };
    }
    this.emit('progress', this.getActiveJob());
  }

  /**
   * Executes a queued delivery run sequentially with randomized delays,
   * batch cool-down pauses, transient-only retries, and persistent logging.
   */
  async startJob({
    triggerType = 'manual',
    scheduleId = null,
    imagePath,
    imageName,
    caption = '',
    recipients = [],
  }) {
    if (this.activeJob) {
      const err = new Error('Another delivery job is already running.');
      err.code = 'JOB_IN_PROGRESS';
      throw err;
    }
    if (!whatsappManager.isReady()) {
      const err = new Error('WhatsApp is not connected. Scan the QR code first.');
      err.code = 'CLIENT_NOT_READY';
      throw err;
    }
    if (!imagePath || !fs.existsSync(imagePath)) {
      const err = new Error('Selected image file was not found on disk.');
      err.code = 'FILE_MISSING';
      throw err;
    }
    if (!Array.isArray(recipients) || recipients.length === 0) {
      const err = new Error('Select at least one recipient before sending.');
      err.code = 'NO_RECIPIENTS';
      throw err;
    }

    const settings = await getSettings();
    const runId = `run_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const startedAt = new Date().toISOString();
    this.abortController = new AbortController();
    const { signal } = this.abortController;

    let currentBatchLimit = randomIntInclusive(settings.batchMinSize, settings.batchMaxSize);
    let sentSincePause = 0;

    this.activeJob = {
      runId,
      triggerType,
      scheduleId,
      imageName: imageName || 'image',
      total: recipients.length,
      completed: 0,
      sentCount: 0,
      failedCount: 0,
      phase: 'starting', // starting | sending | waiting | batch_pause | retrying | completed | cancelled
      currentRecipient: null,
      waitSecondsRemaining: 0,
      nextActionAt: null,
      startedAt,
    };

    await createRunRecord({
      id: runId,
      triggerType,
      scheduleId,
      imageName: imageName || 'image',
      captionTemplate: caption,
      totalRecipients: recipients.length,
      sentCount: 0,
      failedCount: 0,
      status: 'running',
      startedAt,
      finishedAt: null,
    });

    this.emitProgress();

    try {
      for (let i = 0; i < recipients.length; i += 1) {
        if (signal.aborted) {
          throw Object.assign(new Error('Delivery job cancelled by user.'), {
            code: 'JOB_CANCELLED',
          });
        }

        const recipient = recipients[i];

        // Apply human-like delay or batch cool-down before every message after the first
        if (i > 0) {
          if (sentSincePause >= currentBatchLimit) {
            const pauseSec = randomIntInclusive(
              settings.batchPauseMinSec,
              settings.batchPauseMaxSec
            );
            this.emitProgress({
              phase: 'batch_pause',
              currentRecipient: recipient.name || recipient.id,
              waitSecondsRemaining: pauseSec,
              nextActionAt: new Date(Date.now() + pauseSec * 1000).toISOString(),
            });
            await abortableSleep(pauseSec * 1000, signal);
            sentSincePause = 0;
            currentBatchLimit = randomIntInclusive(
              settings.batchMinSize,
              settings.batchMaxSize
            );
          } else {
            const delaySec = randomIntInclusive(settings.minDelaySec, settings.maxDelaySec);
            this.emitProgress({
              phase: 'waiting',
              currentRecipient: recipient.name || recipient.id,
              waitSecondsRemaining: delaySec,
              nextActionAt: new Date(Date.now() + delaySec * 1000).toISOString(),
            });
            await abortableSleep(delaySec * 1000, signal);
          }
        }

        const resolvedCaption = renderCaption(caption, recipient, settings);
        const maxAttempts = 1 + settings.maxTransientRetries;
        let delivered = false;
        let attemptsUsed = 0;
        let lastFailureReason = '';

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          attemptsUsed = attempt;
          this.emitProgress({
            phase: attempt > 1 ? 'retrying' : 'sending',
            currentRecipient: recipient.name || recipient.id,
            waitSecondsRemaining: 0,
            nextActionAt: null,
          });

          try {
            await whatsappManager.sendImageMessage(recipient.id, imagePath, resolvedCaption);
            delivered = true;
            break;
          } catch (err) {
            const classified = classifySendError(err);
            lastFailureReason = classified.reason;

            if (!classified.retryable || attempt >= maxAttempts) {
              break;
            }

            // Brief backoff before transient retry
            const retryWaitSec = 8 * attempt;
            this.emitProgress({
              phase: 'retrying',
              currentRecipient: `${recipient.name || recipient.id} (retry ${attempt}/${settings.maxTransientRetries})`,
              waitSecondsRemaining: retryWaitSec,
              nextActionAt: new Date(Date.now() + retryWaitSec * 1000).toISOString(),
            });
            await abortableSleep(retryWaitSec * 1000, signal);
          }
        }

        const logEntry = {
          id: `log_${Date.now()}_${randomUUID().slice(0, 6)}`,
          runId,
          timestamp: new Date().toISOString(),
          triggerType,
          recipientId: recipient.id,
          recipientName: recipient.name || recipient.pushname || recipient.number || recipient.id,
          isGroup: Boolean(recipient.isGroup),
          imageName: imageName || 'image',
          captionSent: resolvedCaption,
          status: delivered ? 'Sent' : 'Failed',
          attempts: attemptsUsed,
          error: delivered ? null : lastFailureReason,
        };

        await appendLogEntry(logEntry);
        this.emit('log', logEntry);

        if (delivered) {
          this.activeJob.sentCount += 1;
          sentSincePause += 1;
        } else {
          this.activeJob.failedCount += 1;
        }
        this.activeJob.completed += 1;
        this.emitProgress();
      }

      const finishedAt = new Date().toISOString();
      await updateRunRecord(runId, {
        status: this.activeJob.failedCount > 0 && this.activeJob.sentCount === 0
          ? 'failed'
          : 'completed',
        sentCount: this.activeJob.sentCount,
        failedCount: this.activeJob.failedCount,
        finishedAt,
      });

      const summary = { ...this.activeJob, phase: 'completed', finishedAt };
      this.emit('complete', summary);
      return summary;
    } catch (err) {
      const isCancelled = err?.code === 'JOB_CANCELLED';
      const finishedAt = new Date().toISOString();
      await updateRunRecord(runId, {
        status: isCancelled ? 'cancelled' : 'failed',
        sentCount: this.activeJob.sentCount,
        failedCount: this.activeJob.failedCount,
        finishedAt,
        error: err.message,
      });
      const summary = {
        ...this.activeJob,
        phase: isCancelled ? 'cancelled' : 'failed',
        finishedAt,
        error: err.message,
      };
      this.emit('complete', summary);
      if (!isCancelled) throw err;
      return summary;
    } finally {
      this.activeJob = null;
      this.abortController = null;
      this.emit('progress', null);
    }
  }
}

export const deliveryManager = new DeliveryManager();
