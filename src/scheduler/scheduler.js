import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import {
  createRunRecord,
  getContactsCache,
  getSavedRecipients,
  getSchedules,
  getUploadById,
  getUploadsState,
  saveSchedules,
} from '../storage/store.js';
import { deliveryManager } from '../whatsapp/sender.js';
import { whatsappManager } from '../whatsapp/client.js';
import { formatLocalDate, parseTimeOfDay } from './schedule-utils.js';

export { parseTimeOfDay };

const MAX_TIMEOUT_MS = 2_000_000_000; // ~23.1 days (safely under Node's 32-bit timer cap)
const MISSED_GRACE_MS = 2 * 60 * 1000; // 2 minutes grace window for server restarts

class ScheduleManager {
  constructor() {
    this.oneTimeTimers = new Map();
    this.dailyCronTask = null;
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;
    this.initialized = true;
    await this.reloadAll();
  }

  clearAllTimers() {
    for (const timer of this.oneTimeTimers.values()) {
      clearTimeout(timer);
    }
    this.oneTimeTimers.clear();

    if (this.dailyCronTask) {
      this.dailyCronTask.stop();
      this.dailyCronTask = null;
    }
  }

  async reloadAll() {
    this.clearAllTimers();
    const state = await getSchedules();
    const now = Date.now();
    let changed = false;

    const updatedOneTime = state.oneTime.map((job) => {
      if (job.status !== 'pending') return job;
      const targetMs = Date.parse(job.runAt);
      if (!Number.isFinite(targetMs)) {
        changed = true;
        return { ...job, status: 'failed', error: 'Invalid runAt timestamp.' };
      }
      if (targetMs < now - MISSED_GRACE_MS) {
        changed = true;
        return {
          ...job,
          status: 'missed',
          error: 'Missed scheduled time while server was offline.',
        };
      }
      return job;
    });

    if (changed) {
      await saveSchedules((current) => ({ ...current, oneTime: updatedOneTime }));
    }

    for (const job of updatedOneTime) {
      if (job.status === 'pending') {
        this.armOneTimeTimer(job);
      }
    }

    if (state.daily.enabled) {
      this.armDailyCron(state.daily);
    }
  }

  armOneTimeTimer(job) {
    const existing = this.oneTimeTimers.get(job.id);
    if (existing) clearTimeout(existing);

    const targetMs = Date.parse(job.runAt);
    const delayMs = Math.max(0, targetMs - Date.now());

    // Chain timeouts cleanly if target is more than ~23 days away
    if (delayMs > MAX_TIMEOUT_MS) {
      const timer = setTimeout(() => this.armOneTimeTimer(job), MAX_TIMEOUT_MS);
      this.oneTimeTimers.set(job.id, timer);
      return;
    }

    const timer = setTimeout(() => {
      this.oneTimeTimers.delete(job.id);
      this.executeOneTimeJob(job.id).catch((err) => {
        console.error(`[Scheduler] One-time job ${job.id} failed:`, err.message);
      });
    }, delayMs);

    this.oneTimeTimers.set(job.id, timer);
  }

  armDailyCron(dailyConfig) {
    if (this.dailyCronTask) {
      this.dailyCronTask.stop();
      this.dailyCronTask = null;
    }
    const parsed = parseTimeOfDay(dailyConfig.timeOfDay);
    if (!parsed) return;

    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const expression = `${parsed.minute} ${parsed.hour} * * *`;

    this.dailyCronTask = cron.schedule(
      expression,
      () => {
        this.executeDailyJob({ manualTrigger: false }).catch((err) => {
          console.error('[Scheduler] Daily job failed:', err.message);
        });
      },
      timezone ? { timezone } : undefined
    );
    console.log(
      `[Scheduler] Daily Good Morning task armed for ${parsed.normalized} (${timezone || 'local time'}).`
    );
  }

  async createOneTimeSchedule({ runAt, imageId, caption, recipientIds, recipients }) {
    const targetDate = new Date(runAt);
    if (Number.isNaN(targetDate.getTime())) {
      throw new Error('Invalid schedule date/time.');
    }
    if (targetDate.getTime() <= Date.now() + 5000) {
      throw new Error('Scheduled time must be at least 5 seconds in the future.');
    }

    const upload = imageId ? await getUploadById(imageId) : null;
    const uploadsState = upload ? null : await getUploadsState();
    const resolvedUpload =
      upload ||
      (uploadsState?.activeImageId
        ? uploadsState.items.find((i) => i.id === uploadsState.activeImageId)
        : null);

    if (!resolvedUpload || !fs.existsSync(resolvedUpload.path)) {
      throw new Error('Please upload or select an image before scheduling.');
    }

    const saved = await getSavedRecipients();
    const cache = await getContactsCache();
    const byId = new Map([
      ...cache.items.map((item) => [item.id, item]),
      ...saved.recipients.map((item) => [item.id, item]),
    ]);

    let targetRecipients = [];
    let useSavedRecipients = false;

    if (Array.isArray(recipients) && recipients.length > 0) {
      targetRecipients = recipients.map((r) =>
        typeof r === 'string' ? byId.get(r) || { id: r, name: r, isGroup: r.endsWith('@g.us') } : r
      );
    } else if (Array.isArray(recipientIds) && recipientIds.length > 0) {
      targetRecipients = recipientIds.map(
        (id) => byId.get(id) || { id, name: id, isGroup: id.endsWith('@g.us') }
      );
    } else {
      targetRecipients = saved.recipients;
      useSavedRecipients = true;
    }

    if (!targetRecipients.length) {
      throw new Error('No recipients selected or saved for this schedule.');
    }

    const job = {
      id: `sched_${Date.now()}_${randomUUID().slice(0, 6)}`,
      runAt: targetDate.toISOString(),
      imageId: resolvedUpload.id,
      imagePath: resolvedUpload.path,
      imageName: resolvedUpload.originalName,
      caption: typeof caption === 'string' ? caption : '',
      useSavedRecipients,
      recipientsSnapshot: targetRecipients,
      status: 'pending',
      createdAt: new Date().toISOString(),
      executedAt: null,
      runId: null,
      error: null,
    };

    await saveSchedules((current) => ({
      ...current,
      oneTime: [job, ...current.oneTime].slice(0, 100),
    }));

    this.armOneTimeTimer(job);
    return job;
  }

  async cancelOneTimeSchedule(scheduleId) {
    const timer = this.oneTimeTimers.get(scheduleId);
    if (timer) {
      clearTimeout(timer);
      this.oneTimeTimers.delete(scheduleId);
    }

    let found = false;
    const next = await saveSchedules((current) => ({
      ...current,
      oneTime: current.oneTime.map((job) => {
        if (job.id !== scheduleId) return job;
        found = true;
        if (job.status === 'pending') {
          return { ...job, status: 'cancelled' };
        }
        return job;
      }),
    }));

    if (!found) {
      throw new Error('Schedule not found.');
    }
    return next;
  }

  async deleteOneTimeSchedule(scheduleId) {
    const timer = this.oneTimeTimers.get(scheduleId);
    if (timer) {
      clearTimeout(timer);
      this.oneTimeTimers.delete(scheduleId);
    }
    return saveSchedules((current) => ({
      ...current,
      oneTime: current.oneTime.filter((job) => job.id !== scheduleId),
    }));
  }

  async updateDailySchedule(patch) {
    const updated = await saveSchedules(async (current) => {
      const nextTime = patch.timeOfDay !== undefined ? patch.timeOfDay : current.daily.timeOfDay;
      const parsed = parseTimeOfDay(nextTime);
      if (!parsed) {
        throw new Error('Daily schedule time must be in HH:MM (24-hour) format.');
      }

      let imageId = patch.imageId !== undefined ? patch.imageId : current.daily.imageId;
      if (imageId) {
        const upload = await getUploadById(imageId);
        if (!upload) {
          throw new Error('Selected image for daily schedule no longer exists.');
        }
      }

      return {
        ...current,
        daily: {
          ...current.daily,
          enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.daily.enabled,
          timeOfDay: parsed.normalized,
          caption: typeof patch.caption === 'string' ? patch.caption : current.daily.caption,
          imageId,
          useActiveImageFallback:
            patch.useActiveImageFallback !== undefined
              ? Boolean(patch.useActiveImageFallback)
              : current.daily.useActiveImageFallback,
          updatedAt: new Date().toISOString(),
        },
      };
    });

    if (updated.daily.enabled) {
      this.armDailyCron(updated.daily);
    } else if (this.dailyCronTask) {
      this.dailyCronTask.stop();
      this.dailyCronTask = null;
    }

    return updated.daily;
  }

  async executeOneTimeJob(scheduleId) {
    const state = await getSchedules();
    const job = state.oneTime.find((j) => j.id === scheduleId);
    if (!job || job.status !== 'pending') return;

    await saveSchedules((current) => ({
      ...current,
      oneTime: current.oneTime.map((j) =>
        j.id === scheduleId ? { ...j, status: 'running', executedAt: new Date().toISOString() } : j
      ),
    }));

    try {
      let recipients = job.recipientsSnapshot || [];
      if (job.useSavedRecipients) {
        const saved = await getSavedRecipients();
        if (saved.recipients.length > 0) {
          recipients = saved.recipients;
        }
      }

      if (!whatsappManager.isReady()) {
        throw new Error('WhatsApp client is not connected at scheduled time.');
      }
      if (!fs.existsSync(job.imagePath)) {
        throw new Error('Scheduled image file no longer exists on disk.');
      }
      if (deliveryManager.isBusy()) {
        throw new Error('Another delivery job was already running at scheduled time.');
      }

      const summary = await deliveryManager.startJob({
        triggerType: 'one_time_schedule',
        scheduleId,
        imagePath: job.imagePath,
        imageName: job.imageName,
        caption: job.caption,
        recipients,
      });

      await saveSchedules((current) => ({
        ...current,
        oneTime: current.oneTime.map((j) =>
          j.id === scheduleId
            ? {
                ...j,
                status: summary.phase === 'cancelled' ? 'cancelled' : 'completed',
                runId: summary.runId,
                error: null,
              }
            : j
        ),
      }));
    } catch (err) {
      await createRunRecord({
        id: `run_err_${Date.now()}`,
        triggerType: 'one_time_schedule',
        scheduleId,
        imageName: job.imageName || 'image',
        captionTemplate: job.caption || '',
        totalRecipients: (job.recipientsSnapshot || []).length,
        sentCount: 0,
        failedCount: (job.recipientsSnapshot || []).length,
        status: 'failed',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        error: err.message,
      });

      await saveSchedules((current) => ({
        ...current,
        oneTime: current.oneTime.map((j) =>
          j.id === scheduleId ? { ...j, status: 'failed', error: err.message } : j
        ),
      }));
      throw err;
    }
  }

  async executeDailyJob({ manualTrigger = false } = {}) {
    const state = await getSchedules();
    const daily = state.daily;
    const today = formatLocalDate();

    if (!manualTrigger && !daily.enabled) return null;
    if (!manualTrigger && daily.lastRunDate === today) {
      console.log(`[Scheduler] Daily task already ran for ${today}; skipping duplicate trigger.`);
      return null;
    }

    const uploadsState = await getUploadsState();
    let image = daily.imageId
      ? uploadsState.items.find((i) => i.id === daily.imageId)
      : null;

    if (!image && daily.useActiveImageFallback && uploadsState.activeImageId) {
      image = uploadsState.items.find((i) => i.id === uploadsState.activeImageId) || null;
    }

    const saved = await getSavedRecipients();

    try {
      if (!whatsappManager.isReady()) {
        throw new Error('WhatsApp client is not connected.');
      }
      if (!image || !fs.existsSync(image.path)) {
        throw new Error('No valid image configured or uploaded for the daily schedule.');
      }
      if (!saved.recipients.length) {
        throw new Error('No saved recipients configured for the daily schedule.');
      }
      if (deliveryManager.isBusy()) {
        throw new Error('Another delivery job is already in progress.');
      }

      const summary = await deliveryManager.startJob({
        triggerType: manualTrigger ? 'daily_manual_trigger' : 'daily_schedule',
        scheduleId: 'daily',
        imagePath: image.path,
        imageName: image.originalName,
        caption: daily.caption || '',
        recipients: saved.recipients,
      });

      await saveSchedules((current) => ({
        ...current,
        daily: {
          ...current.daily,
          lastRunDate: today,
          lastRunStatus: `${summary.sentCount}/${summary.total} sent (${summary.phase})`,
        },
      }));

      return summary;
    } catch (err) {
      await createRunRecord({
        id: `run_daily_err_${Date.now()}`,
        triggerType: manualTrigger ? 'daily_manual_trigger' : 'daily_schedule',
        scheduleId: 'daily',
        imageName: image?.originalName || 'none',
        captionTemplate: daily.caption || '',
        totalRecipients: saved.recipients.length,
        sentCount: 0,
        failedCount: saved.recipients.length,
        status: 'failed',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        error: err.message,
      });

      await saveSchedules((current) => ({
        ...current,
        daily: {
          ...current.daily,
          lastRunDate: today,
          lastRunStatus: `Failed: ${err.message}`,
        },
      }));
      throw err;
    }
  }
}

export const scheduleManager = new ScheduleManager();
