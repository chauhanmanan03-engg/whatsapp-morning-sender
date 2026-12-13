import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  DATA_DIR,
  UPLOADS_DIR,
  DEFAULT_SETTINGS,
  sanitizeSettings,
} from '../config.js';

const FILES = Object.freeze({
  recipients: path.join(DATA_DIR, 'recipients.json'),
  schedules: path.join(DATA_DIR, 'schedules.json'),
  logs: path.join(DATA_DIR, 'logs.json'),
  settings: path.join(DATA_DIR, 'settings.json'),
  uploads: path.join(DATA_DIR, 'uploads.json'),
  contactsCache: path.join(DATA_DIR, 'contacts-cache.json'),
});

const MAX_LOG_ENTRIES = 2000;
const MAX_RUN_RECORDS = 150;

// Serialize writes per file path to prevent race conditions and Windows EPERM conflicts.
const fileWriteQueues = new Map();

function ensureDirectories() {
  for (const dir of [DATA_DIR, UPLOADS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

ensureDirectories();

async function renameWithRetry(src, dest, attempts = 5) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await fsp.rename(src, dest);
      return;
    } catch (err) {
      const retryable = err?.code === 'EPERM' || err?.code === 'EACCES' || err?.code === 'EBUSY';
      if (!retryable || i === attempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 40 * (i + 1)));
    }
  }
}

async function readJson(filePath, defaultValue) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return structuredClone(defaultValue);
    }
    throw err;
  }
}

function enqueueWrite(filePath, writerFn) {
  const previous = fileWriteQueues.get(filePath) || Promise.resolve();
  const next = previous.then(writerFn, writerFn);
  fileWriteQueues.set(
    filePath,
    next.finally(() => {
      if (fileWriteQueues.get(filePath) === next) {
        fileWriteQueues.delete(filePath);
      }
    })
  );
  return next;
}

async function writeJsonAtomic(filePath, data) {
  ensureDirectories();
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  );
  const payload = JSON.stringify(data, null, 2);
  await fsp.writeFile(tmpPath, payload, 'utf8');
  await renameWithRetry(tmpPath, filePath);
}

async function updateJson(filePath, defaultValue, mutator) {
  return enqueueWrite(filePath, async () => {
    const current = await readJson(filePath, defaultValue);
    const updated = await mutator(current);
    await writeJsonAtomic(filePath, updated);
    return updated;
  });
}

// --- Settings ---

export async function getSettings() {
  const stored = await readJson(FILES.settings, DEFAULT_SETTINGS);
  return sanitizeSettings(stored);
}

export async function saveSettings(partialSettings) {
  return updateJson(FILES.settings, DEFAULT_SETTINGS, (current) =>
    sanitizeSettings({ ...current, ...partialSettings })
  );
}

// --- Saved Recipients ---

const DEFAULT_RECIPIENTS = { updatedAt: null, recipients: [] };

export async function getSavedRecipients() {
  return readJson(FILES.recipients, DEFAULT_RECIPIENTS);
}

export async function saveRecipients(recipients) {
  const normalized = Array.isArray(recipients)
    ? recipients
        .filter((r) => r && typeof r.id === 'string' && r.id.trim())
        .map((r) => ({
          id: r.id.trim(),
          name: typeof r.name === 'string' ? r.name.trim() : '',
          pushname: typeof r.pushname === 'string' ? r.pushname.trim() : '',
          number: typeof r.number === 'string' ? r.number.trim() : '',
          isGroup: Boolean(r.isGroup || r.id.endsWith('@g.us')),
        }))
    : [];

  // Deduplicate by WhatsApp serialized ID
  const deduped = Array.from(new Map(normalized.map((r) => [r.id, r])).values());

  return updateJson(FILES.recipients, DEFAULT_RECIPIENTS, () => ({
    updatedAt: new Date().toISOString(),
    recipients: deduped,
  }));
}

// --- Cached WhatsApp Contacts/Chats ---

const DEFAULT_CONTACTS_CACHE = { syncedAt: null, items: [] };

export async function getContactsCache() {
  return readJson(FILES.contactsCache, DEFAULT_CONTACTS_CACHE);
}

export async function saveContactsCache(items) {
  return updateJson(FILES.contactsCache, DEFAULT_CONTACTS_CACHE, () => ({
    syncedAt: new Date().toISOString(),
    items: Array.isArray(items) ? items : [],
  }));
}

// --- Uploaded Images ---

const DEFAULT_UPLOADS = { activeImageId: null, items: [] };

export async function getUploadsState() {
  const state = await readJson(FILES.uploads, DEFAULT_UPLOADS);
  // Drop entries whose image files no longer exist on disk
  const validItems = [];
  for (const item of state.items || []) {
    if (item?.path && fs.existsSync(item.path)) {
      validItems.push(item);
    }
  }
  const activeExists = validItems.some((i) => i.id === state.activeImageId);
  return {
    activeImageId: activeExists ? state.activeImageId : validItems[0]?.id || null,
    items: validItems,
  };
}

export async function addUploadRecord(record, { setActive = true } = {}) {
  return updateJson(FILES.uploads, DEFAULT_UPLOADS, (current) => {
    const items = [record, ...(current.items || []).filter((i) => i.id !== record.id)].slice(0, 30);
    return {
      activeImageId: setActive ? record.id : current.activeImageId || record.id,
      items,
    };
  });
}

export async function setActiveUpload(imageId) {
  return updateJson(FILES.uploads, DEFAULT_UPLOADS, (current) => {
    const exists = (current.items || []).some((i) => i.id === imageId);
    if (!exists) {
      throw new Error(`Upload "${imageId}" not found.`);
    }
    return {
      ...current,
      activeImageId: imageId,
    };
  });
}

export async function getUploadById(imageId) {
  const state = await getUploadsState();
  return state.items.find((i) => i.id === imageId) || null;
}

export async function deleteUploadRecord(imageId) {
  let removedPath = null;
  const nextState = await updateJson(FILES.uploads, DEFAULT_UPLOADS, (current) => {
    const target = (current.items || []).find((i) => i.id === imageId);
    removedPath = target?.path || null;
    const remaining = (current.items || []).filter((i) => i.id !== imageId);
    return {
      activeImageId:
        current.activeImageId === imageId ? remaining[0]?.id || null : current.activeImageId,
      items: remaining,
    };
  });

  if (removedPath && fs.existsSync(removedPath)) {
    await fsp.unlink(removedPath).catch(() => {});
  }
  return nextState;
}

// --- Schedules ---

const DEFAULT_SCHEDULES = {
  oneTime: [],
  daily: {
    enabled: false,
    timeOfDay: '07:30',
    caption: 'Good Morning, {name}!',
    imageId: null,
    useActiveImageFallback: true,
    useSavedRecipients: true,
    lastRunDate: null,
    lastRunStatus: null,
    updatedAt: null,
  },
};

export async function getSchedules() {
  const stored = await readJson(FILES.schedules, DEFAULT_SCHEDULES);
  return {
    oneTime: Array.isArray(stored.oneTime) ? stored.oneTime : [],
    daily: { ...DEFAULT_SCHEDULES.daily, ...(stored.daily || {}) },
  };
}

export async function saveSchedules(mutator) {
  return updateJson(FILES.schedules, DEFAULT_SCHEDULES, async (current) => {
    const normalized = {
      oneTime: Array.isArray(current.oneTime) ? current.oneTime : [],
      daily: { ...DEFAULT_SCHEDULES.daily, ...(current.daily || {}) },
    };
    return mutator(normalized);
  });
}

// --- Delivery Logs ---

const DEFAULT_LOGS = { runs: [], entries: [] };

export async function getLogs({ limit = 200, status = 'all', runId = '' } = {}) {
  const data = await readJson(FILES.logs, DEFAULT_LOGS);
  let entries = Array.isArray(data.entries) ? data.entries : [];
  if (status && status !== 'all') {
    entries = entries.filter((e) => e.status === status);
  }
  if (runId) {
    entries = entries.filter((e) => e.runId === runId);
  }
  return {
    runs: (data.runs || []).slice(0, 50),
    entries: entries.slice(0, Math.max(1, Math.min(1000, limit))),
  };
}

export async function createRunRecord(runRecord) {
  return updateJson(FILES.logs, DEFAULT_LOGS, (current) => ({
    runs: [runRecord, ...(current.runs || [])].slice(0, MAX_RUN_RECORDS),
    entries: current.entries || [],
  }));
}

export async function updateRunRecord(runId, patch) {
  return updateJson(FILES.logs, DEFAULT_LOGS, (current) => ({
    runs: (current.runs || []).map((r) => (r.id === runId ? { ...r, ...patch } : r)),
    entries: current.entries || [],
  }));
}

export async function appendLogEntry(entry) {
  return updateJson(FILES.logs, DEFAULT_LOGS, (current) => ({
    runs: current.runs || [],
    entries: [entry, ...(current.entries || [])].slice(0, MAX_LOG_ENTRIES),
  }));
}

export async function clearLogs() {
  return updateJson(FILES.logs, DEFAULT_LOGS, () => ({ runs: [], entries: [] }));
}
