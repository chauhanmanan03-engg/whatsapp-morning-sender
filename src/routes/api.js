import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import multer from 'multer';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  ALLOWED_IMAGE_MIME_TYPES,
  SAFETY_FLOORS,
  SERVER_CONFIG,
  UPLOADS_DIR,
} from '../config.js';
import {
  addUploadRecord,
  clearLogs,
  deleteUploadRecord,
  getContactsCache,
  getLogs,
  getSavedRecipients,
  getSchedules,
  getSettings,
  getUploadById,
  getUploadsState,
  saveRecipients,
  saveSettings,
  setActiveUpload,
} from '../storage/store.js';
import { whatsappManager } from '../whatsapp/client.js';
import { deliveryManager, renderCaption } from '../whatsapp/sender.js';
import { scheduleManager } from '../scheduler/scheduler.js';

/**
 * Verifies actual image file signature (magic bytes) for JPG, PNG, or WEBP
 * so renamed or spoofed files are rejected safely.
 */
async function hasValidImageSignature(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const { bytesRead } = await fh.read(buf, 0, 12, 0);
    if (bytesRead < 12) return false;

    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a;
    const isWebp =
      buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';

    return isJpeg || isPng || isWebp;
  } finally {
    await fh.close();
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_IMAGE_EXTENSIONS.has(ext) ? ext : '.jpg';
    cb(null, `gm_${Date.now()}_${randomUUID().slice(0, 8)}${safeExt}`);
  },
});

const uploadMiddleware = multer({
  storage,
  limits: { fileSize: SERVER_CONFIG.maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mimeOk = ALLOWED_IMAGE_MIME_TYPES.has((file.mimetype || '').toLowerCase());
    const extOk = ALLOWED_IMAGE_EXTENSIONS.has(ext);
    if (!mimeOk || !extOk) {
      cb(new Error('Only JPG, PNG, and WEBP image files are supported.'));
      return;
    }
    cb(null, true);
  },
});

async function resolveRecipientsFromInput(recipientIds, recipients) {
  const saved = await getSavedRecipients();
  const cache = await getContactsCache();
  const lookup = new Map([
    ...cache.items.map((item) => [item.id, item]),
    ...saved.recipients.map((item) => [item.id, item]),
  ]);

  if (Array.isArray(recipients) && recipients.length > 0) {
    return recipients
      .filter((r) => r && (typeof r === 'string' || typeof r.id === 'string'))
      .map((r) => {
        const id = typeof r === 'string' ? r : r.id;
        return lookup.get(id) || r;
      });
  }

  if (Array.isArray(recipientIds) && recipientIds.length > 0) {
    return recipientIds
      .filter((id) => typeof id === 'string' && id.trim())
      .map((id) => lookup.get(id) || { id, name: id, isGroup: id.endsWith('@g.us') });
  }

  return saved.recipients;
}

export function createApiRouter() {
  const router = express.Router();
  const sseClients = new Set();

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  }

  whatsappManager.on('state', (state) => broadcast('whatsapp_state', state));
  whatsappManager.on('contacts', (cache) =>
    broadcast('contacts_updated', { syncedAt: cache.syncedAt, count: cache.items.length })
  );
  deliveryManager.on('progress', (job) => broadcast('job_progress', job));
  deliveryManager.on('log', (entry) => broadcast('log_entry', entry));
  deliveryManager.on('complete', (summary) => broadcast('job_complete', summary));

  // Periodic SSE keep-alive comment
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      res.write(': ping\n\n');
    }
  }, 25000);
  heartbeat.unref?.();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, whatsappReady: whatsappManager.isReady() });
  });

  router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`event: whatsapp_state\ndata: ${JSON.stringify(whatsappManager.getState())}\n\n`);
    res.write(`event: job_progress\ndata: ${JSON.stringify(deliveryManager.getActiveJob())}\n\n`);

    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  router.get('/state', async (_req, res) => {
    const [settings, uploads, savedRecipients, schedules, contactsCache] = await Promise.all([
      getSettings(),
      getUploadsState(),
      getSavedRecipients(),
      getSchedules(),
      getContactsCache(),
    ]);

    res.json({
      whatsapp: whatsappManager.getState(),
      activeJob: deliveryManager.getActiveJob(),
      settings,
      safetyFloors: SAFETY_FLOORS,
      uploads,
      savedRecipients,
      schedules,
      contactsSyncedAt: contactsCache.syncedAt,
      contactsCount: contactsCache.items.length,
    });
  });

  // --- WhatsApp Auth ---

  router.post('/whatsapp/reconnect', async (_req, res) => {
    whatsappManager.reconnect().catch((err) => {
      console.error('[API] WhatsApp reconnect error:', err.message);
    });
    res.json({ ok: true, state: whatsappManager.getState() });
  });

  router.post('/whatsapp/logout', async (_req, res) => {
    try {
      await whatsappManager.logoutAndReset();
      res.json({ ok: true, state: whatsappManager.getState() });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to unlink WhatsApp session.' });
    }
  });

  // --- Contacts & Saved Recipients ---

  router.get('/contacts', async (req, res) => {
    if (req.query.refresh === '1' && whatsappManager.isReady()) {
      const fresh = await whatsappManager.syncContactsAndGroups();
      return res.json(fresh);
    }
    const cache = await getContactsCache();
    return res.json(cache);
  });

  router.post('/contacts/refresh', async (_req, res) => {
    if (!whatsappManager.isReady()) {
      return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
    }
    const cache = await whatsappManager.syncContactsAndGroups();
    return res.json(cache);
  });

  router.get('/recipients', async (_req, res) => {
    res.json(await getSavedRecipients());
  });

  router.put('/recipients', async (req, res) => {
    const { recipients, recipientIds } = req.body || {};
    const resolved = await resolveRecipientsFromInput(recipientIds, recipients);
    const saved = await saveRecipients(resolved);
    res.json(saved);
  });

  // --- Image Uploads ---

  router.get('/uploads', async (_req, res) => {
    res.json(await getUploadsState());
  });

  router.post('/upload', (req, res) => {
    uploadMiddleware.single('image')(req, res, async (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Image upload failed.' });
      }
      if (!req.file) {
        return res.status(400).json({ error: 'Please select an image file to upload.' });
      }

      try {
        const validSignature = await hasValidImageSignature(req.file.path);
        if (!validSignature) {
          await fsp.unlink(req.file.path).catch(() => {});
          return res.status(400).json({
            error: 'Uploaded file does not match a valid JPG, PNG, or WEBP image signature.',
          });
        }

        const record = {
          id: `img_${Date.now()}_${randomUUID().slice(0, 6)}`,
          filename: req.file.filename,
          originalName: req.file.originalname,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
          path: req.file.path,
          uploadedAt: new Date().toISOString(),
        };

        const state = await addUploadRecord(record, { setActive: true });
        return res.status(201).json({ upload: record, uploads: state });
      } catch (innerErr) {
        await fsp.unlink(req.file.path).catch(() => {});
        return res.status(500).json({ error: innerErr.message });
      }
    });
  });

  router.put('/uploads/active', async (req, res) => {
    try {
      const { imageId } = req.body || {};
      const state = await setActiveUpload(imageId);
      res.json(state);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  router.delete('/uploads/:id', async (req, res) => {
    const state = await deleteUploadRecord(req.params.id);
    res.json(state);
  });

  router.get('/uploads/:id/file', async (req, res) => {
    const upload = await getUploadById(req.params.id);
    if (!upload || !fs.existsSync(upload.path)) {
      return res.status(404).json({ error: 'Image not found.' });
    }
    // dotfiles: 'allow' is required because the workspace sits under .gemini
    return res.sendFile(path.resolve(upload.path), { dotfiles: 'allow' });
  });

  // --- Caption Preview ---

  router.post('/caption/preview', async (req, res) => {
    const { caption = '', sampleName = 'Aarav', sampleGroup = 'Family Group' } = req.body || {};
    const settings = await getSettings();
    res.json({
      namedContact: renderCaption(caption, { id: '123@c.us', name: sampleName, isGroup: false }, settings),
      unnamedContact: renderCaption(caption, { id: '919876543210@c.us', name: '919876543210', isGroup: false }, settings),
      groupChat: renderCaption(caption, { id: '456@g.us', name: sampleGroup, isGroup: true }, settings),
    });
  });

  // --- Delivery Actions ---

  router.post('/send', async (req, res) => {
    if (deliveryManager.isBusy()) {
      return res.status(409).json({ error: 'A delivery job is already in progress.' });
    }
    if (!whatsappManager.isReady()) {
      return res.status(503).json({ error: 'WhatsApp is not connected. Scan the QR code first.' });
    }

    const { imageId, caption = '', recipientIds, recipients } = req.body || {};
    const uploadsState = await getUploadsState();
    const targetId = imageId || uploadsState.activeImageId;
    const upload = targetId ? uploadsState.items.find((i) => i.id === targetId) : null;

    if (!upload || !fs.existsSync(upload.path)) {
      return res.status(400).json({ error: 'Please upload or select an image before sending.' });
    }

    const targetRecipients = await resolveRecipientsFromInput(recipientIds, recipients);
    if (!targetRecipients.length) {
      return res.status(400).json({ error: 'Please select or save at least one recipient.' });
    }

    // Launch delivery asynchronously so the HTTP response returns immediately
    // while SSE streams live progress and logs.
    deliveryManager
      .startJob({
        triggerType: 'manual',
        imagePath: upload.path,
        imageName: upload.originalName,
        caption,
        recipients: targetRecipients,
      })
      .catch((err) => {
        console.error('[Delivery] Manual job error:', err.message);
      });

    return res.status(202).json({
      ok: true,
      message: `Started sending "${upload.originalName}" to ${targetRecipients.length} recipient(s).`,
      totalRecipients: targetRecipients.length,
    });
  });

  router.post('/send/saved', async (req, res) => {
    if (deliveryManager.isBusy()) {
      return res.status(409).json({ error: 'A delivery job is already in progress.' });
    }
    if (!whatsappManager.isReady()) {
      return res.status(503).json({ error: 'WhatsApp is not connected.' });
    }

    const [uploadsState, saved, schedules] = await Promise.all([
      getUploadsState(),
      getSavedRecipients(),
      getSchedules(),
    ]);

    const upload = uploadsState.activeImageId
      ? uploadsState.items.find((i) => i.id === uploadsState.activeImageId)
      : null;
    if (!upload || !fs.existsSync(upload.path)) {
      return res.status(400).json({ error: 'No active uploaded image available.' });
    }
    if (!saved.recipients.length) {
      return res.status(400).json({ error: 'No saved recipients configured.' });
    }

    const caption =
      typeof req.body?.caption === 'string' ? req.body.caption : schedules.daily.caption || '';

    deliveryManager
      .startJob({
        triggerType: 'cli_active_trigger',
        imagePath: upload.path,
        imageName: upload.originalName,
        caption,
        recipients: saved.recipients,
      })
      .catch((err) => {
        console.error('[Delivery] CLI active trigger error:', err.message);
      });

    return res.status(202).json({
      ok: true,
      imageName: upload.originalName,
      totalRecipients: saved.recipients.length,
    });
  });

  router.post('/send/cancel', (_req, res) => {
    const cancelled = deliveryManager.cancelActiveJob();
    if (!cancelled) {
      return res.status(404).json({ error: 'No active delivery job to cancel.' });
    }
    return res.json({ ok: true, message: 'Cancellation requested.' });
  });

  // --- Schedules ---

  router.get('/schedules', async (_req, res) => {
    res.json(await getSchedules());
  });

  router.post('/schedules/one-time', async (req, res) => {
    try {
      const { runAt, imageId, caption, recipientIds, recipients } = req.body || {};
      const job = await scheduleManager.createOneTimeSchedule({
        runAt,
        imageId,
        caption,
        recipientIds,
        recipients,
      });
      const schedules = await getSchedules();
      broadcast('schedules_updated', schedules);
      res.status(201).json({ job, schedules });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/schedules/one-time/:id/cancel', async (req, res) => {
    try {
      const schedules = await scheduleManager.cancelOneTimeSchedule(req.params.id);
      broadcast('schedules_updated', schedules);
      res.json(schedules);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  router.delete('/schedules/one-time/:id', async (req, res) => {
    const schedules = await scheduleManager.deleteOneTimeSchedule(req.params.id);
    broadcast('schedules_updated', schedules);
    res.json(schedules);
  });

  router.put('/schedules/daily', async (req, res) => {
    try {
      const daily = await scheduleManager.updateDailySchedule(req.body || {});
      const schedules = await getSchedules();
      broadcast('schedules_updated', schedules);
      res.json({ daily, schedules });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/schedules/daily/run-now', async (_req, res) => {
    if (deliveryManager.isBusy()) {
      return res.status(409).json({ error: 'A delivery job is already running.' });
    }
    if (!whatsappManager.isReady()) {
      return res.status(503).json({ error: 'WhatsApp is not connected.' });
    }

    scheduleManager.executeDailyJob({ manualTrigger: true }).catch((err) => {
      console.error('[Scheduler] Manual daily run failed:', err.message);
    });

    return res.status(202).json({ ok: true, message: 'Daily Good Morning run triggered.' });
  });

  // --- Logs & Settings ---

  router.get('/logs', async (req, res) => {
    const limit = Number.parseInt(String(req.query.limit || '200'), 10) || 200;
    const status = String(req.query.status || 'all');
    const runId = String(req.query.runId || '');
    res.json(await getLogs({ limit, status, runId }));
  });

  router.delete('/logs', async (_req, res) => {
    await clearLogs();
    res.json({ ok: true });
  });

  router.get('/settings', async (_req, res) => {
    res.json({ settings: await getSettings(), safetyFloors: SAFETY_FLOORS });
  });

  router.put('/settings', async (req, res) => {
    const saved = await saveSettings(req.body || {});
    res.json({ settings: saved, safetyFloors: SAFETY_FLOORS });
  });

  return router;
}
