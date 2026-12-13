import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SAFETY_FLOORS, sanitizeSettings } from '../src/config.js';
import {
  classifySendError,
  renderCaption,
  resolveRecipientDisplayName,
} from '../src/whatsapp/message-utils.js';
import { parseTimeOfDay } from '../src/scheduler/schedule-utils.js';

describe('Anti-ban safety floors', () => {
  it('enforces minimum delay and batch pause floors even when given unsafe values', () => {
    const result = sanitizeSettings({
      minDelaySec: 1,
      maxDelaySec: 3,
      batchMinSize: 1,
      batchMaxSize: 2,
      batchPauseMinSec: 2,
      batchPauseMaxSec: 5,
      maxTransientRetries: 99,
    });

    assert.equal(result.minDelaySec, SAFETY_FLOORS.MIN_DELAY_SEC);
    assert.equal(result.maxDelaySec, SAFETY_FLOORS.MIN_DELAY_SEC);
    assert.equal(result.batchMinSize, SAFETY_FLOORS.BATCH_MIN_SIZE);
    assert.equal(result.batchMaxSize, SAFETY_FLOORS.BATCH_MIN_SIZE);
    assert.equal(result.batchPauseMinSec, SAFETY_FLOORS.BATCH_PAUSE_MIN_SEC);
    assert.equal(result.batchPauseMaxSec, SAFETY_FLOORS.BATCH_PAUSE_MIN_SEC);
    assert.equal(result.maxTransientRetries, SAFETY_FLOORS.MAX_RETRIES_CAP);
  });
});

describe('Caption personalization and {name} fallback handling', () => {
  it('substitutes friendly contact names and ignores bare phone numbers', () => {
    const settings = sanitizeSettings({ nameFallbackMode: 'omit' });

    assert.equal(
      renderCaption('Good Morning, {name}!', { id: '1@c.us', savedName: 'Priya', isGroup: false }, settings),
      'Good Morning, Priya!'
    );

    assert.equal(
      resolveRecipientDisplayName({ id: '919876543210@c.us', name: '919876543210', isGroup: false }, settings),
      ''
    );
  });

  it('omits {name} cleanly without dangling commas or extra spaces', () => {
    const settings = sanitizeSettings({ nameFallbackMode: 'omit' });
    const unnamed = { id: '919876543210@c.us', name: '919876543210', isGroup: false };

    assert.equal(renderCaption('Good Morning, {name}!', unnamed, settings), 'Good Morning!');
    assert.equal(renderCaption('Good Morning {name}!', unnamed, settings), 'Good Morning!');
    assert.equal(renderCaption('{name} - Good Morning!', unnamed, settings), 'Good Morning!');
    assert.equal(renderCaption('{name}', unnamed, settings), '');
  });

  it('supports custom fallback text and optional group subject toggle', () => {
    const customSettings = sanitizeSettings({
      nameFallbackMode: 'custom',
      customNameFallback: 'everyone',
      useGroupSubjectForName: false,
    });

    assert.equal(
      renderCaption('Good Morning, {name}!', { id: '123@g.us', name: 'Family Group', isGroup: true }, customSettings),
      'Good Morning, everyone!'
    );
  });
});

describe('Error classification for transient-only retries', () => {
  it('marks network and session glitches as retryable', () => {
    assert.equal(classifySendError(new Error('ETIMEDOUT while sending')).retryable, true);
    assert.equal(classifySendError(new Error('Protocol error (Runtime.callFunctionOn): Target closed')).retryable, true);
  });

  it('marks invalid recipients, blocks, and missing files as non-retryable', () => {
    assert.equal(classifySendError(new Error('Phone number is not registered on WhatsApp')).retryable, false);
    assert.equal(classifySendError(new Error('Recipient blocked you')).retryable, false);
    assert.equal(classifySendError(Object.assign(new Error('missing'), { code: 'FILE_MISSING' })).retryable, false);
  });
});

describe('Schedule time parser', () => {
  it('validates 24-hour HH:MM strings', () => {
    assert.deepEqual(parseTimeOfDay('07:30'), { hour: 7, minute: 30, normalized: '07:30' });
    assert.equal(parseTimeOfDay('25:00'), null);
    assert.equal(parseTimeOfDay('7:30 AM'), null);
  });
});
