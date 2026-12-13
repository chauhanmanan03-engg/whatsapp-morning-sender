import { sanitizeSettings } from '../config.js';

/**
 * Determines whether a recipient has a human-friendly display name (ignoring
 * raw WhatsApp JIDs or bare phone numbers so "{name}" never inserts raw digits).
 */
export function resolveRecipientDisplayName(recipient, settings) {
  if (!recipient) return '';
  const isGroup = Boolean(recipient.isGroup || recipient.id?.endsWith('@g.us'));
  if (isGroup && !settings.useGroupSubjectForName) {
    return '';
  }

  const candidates = isGroup
    ? [recipient.name, recipient.savedName]
    : [recipient.savedName, recipient.name, recipient.pushname];

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.includes('@c.us') || trimmed.includes('@g.us') || trimmed.includes('@lid')) {
      continue;
    }
    const digitsOnly = trimmed.replace(/[\s+\-()]/g, '');
    if (!isGroup && /^\d{7,}$/.test(digitsOnly)) {
      continue;
    }
    return trimmed;
  }

  return '';
}

/**
 * Renders a caption template with `{name}` personalization and clean fallback
 * handling when a contact or group has no usable display name.
 */
export function renderCaption(template, recipient, rawSettings) {
  if (typeof template !== 'string' || !template.trim()) {
    return '';
  }

  const settings = sanitizeSettings(rawSettings);
  if (!/\{name\}/i.test(template)) {
    return template.trim();
  }

  const friendlyName = resolveRecipientDisplayName(recipient, settings);
  if (friendlyName) {
    return template.replace(/\{name\}/gi, friendlyName).trim();
  }

  if (settings.nameFallbackMode === 'custom' && settings.customNameFallback) {
    return template.replace(/\{name\}/gi, settings.customNameFallback).trim();
  }

  // Omit mode: remove {name} and tidy surrounding punctuation/whitespace per line
  const cleanedLines = template.split(/\r?\n/).map((line) => {
    if (!/\{name\}/i.test(line)) return line.trim();

    return line
      .replace(/[,;:\-–—]*\s*\{name\}\s*/gi, ' ')
      .replace(/\s+([,!?;:.])/g, '$1')
      .replace(/^[\s,;:\-–—]+/, '')
      .replace(/[\s,;:\-–—]+$/, (match, offset, full) =>
        match.trim() === '.' && offset > 0 && /\w/.test(full[offset - 1]) ? '.' : ''
      )
      .replace(/([,;:])\s*([!?.])/g, '$2')
      .replace(/\s{2,}/g, ' ')
      .trim();
  });

  return cleanedLines.filter(Boolean).join('\n').trim();
}

/**
 * Classifies send failures so only transient network/session errors are
 * retried, never invalid numbers, blocks, or permission errors.
 */
export function classifySendError(err) {
  const message = String(err?.message || err || 'Unknown error');
  const code = String(err?.code || '');
  const lower = message.toLowerCase();

  const permanentPatterns = [
    'file_missing',
    'image file missing',
    'not registered',
    'invalid wid',
    'invalid jid',
    'no lid for user',
    'chat not found',
    'cannot send messages to this group',
    'not a participant',
    'blocked',
    'restricted',
    'announcement',
    'evaluation failed: typeerror',
  ];

  if (
    code === 'FILE_MISSING' ||
    permanentPatterns.some((pattern) => lower.includes(pattern))
  ) {
    return { retryable: false, reason: message };
  }

  const transientPatterns = [
    'etimedout',
    'econnreset',
    'econnrefused',
    'enotfound',
    'timeout',
    'timed out',
    'protocol error',
    'protocolerror',
    'execution context was destroyed',
    'target closed',
    'session closed',
    'network',
    'client_not_ready',
    'whatsapp client is not connected',
    'disconnected',
  ];

  if (
    code === 'CLIENT_NOT_READY' ||
    transientPatterns.some((pattern) => lower.includes(pattern))
  ) {
    return { retryable: true, reason: message };
  }

  return { retryable: false, reason: message };
}
