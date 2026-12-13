import EventEmitter from 'node:events';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import pkg from 'whatsapp-web.js';
import puppeteer from 'puppeteer';
import QRCode from 'qrcode';
import { AUTH_DIR, SERVER_CONFIG } from '../config.js';
import { getContactsCache, saveContactsCache } from '../storage/store.js';

const execFileAsync = promisify(execFile);
const { Client, LocalAuth, MessageMedia } = pkg;

const CLIENT_ID = 'morning-sender';

/**
 * Resolves an explicit browser binary when PUPPETEER_EXECUTABLE_PATH is set,
 * or falls back to an installed system browser (Chrome/Edge/Chromium) if
 * Puppeteer's managed Chromium binary is missing.
 */
function resolveBrowserExecutable() {
  if (SERVER_CONFIG.puppeteerExecutablePath) {
    return SERVER_CONFIG.puppeteerExecutablePath;
  }

  try {
    const bundled = puppeteer.executablePath();
    if (bundled && fs.existsSync(bundled)) {
      return undefined;
    }
  } catch {
    // Fall through to system browser discovery
  }

  const candidatesByPlatform = {
    win32: [
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ],
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
    linux: [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
    ],
  };

  const candidates = (candidatesByPlatform[process.platform] || []).filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

/**
 * Terminates orphaned headless Chrome/Edge processes left holding this app's
 * specific session directory after an abrupt crash or restart, then removes
 * stale Chromium lock files. Never touches unrelated user browser windows.
 */
async function cleanupStaleLocks() {
  const sessionDir = path.join(AUTH_DIR, `session-${CLIENT_ID}`);
  if (process.platform === 'win32') {
    const escapedSession = sessionDir.replace(/'/g, "''");
    const psScript = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${escapedSession}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript]).catch(() => {});
  }

  for (const lockName of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']) {
    const lockPath = path.join(sessionDir, lockName);
    if (fs.existsSync(lockPath)) {
      await fsp.unlink(lockPath).catch(() => {});
    }
  }
}

class WhatsAppManager extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.status = 'disconnected'; // disconnected | initializing | qr | authenticated | ready | auth_failure | error
    this.qrDataUrl = null;
    this.lastError = null;
    this.loadingPercent = null;
    this.accountInfo = null;
    this.contactsSyncing = false;
    this.initPromise = null;
    this.destroying = false;
  }

  getState() {
    return {
      status: this.status,
      qrDataUrl: this.qrDataUrl,
      lastError: this.lastError,
      loadingPercent: this.loadingPercent,
      accountInfo: this.accountInfo,
      contactsSyncing: this.contactsSyncing,
    };
  }

  emitState() {
    this.emit('state', this.getState());
  }

  async teardownExistingClient() {
    if (!this.client) {
      await cleanupStaleLocks();
      return;
    }

    const oldClient = this.client;
    this.client = null;
    this.destroying = true;
    try {
      await oldClient.destroy().catch(() => {});
      if (oldClient.pupBrowser) {
        await oldClient.pupBrowser.close().catch(() => {});
      }
    } finally {
      this.destroying = false;
      await cleanupStaleLocks();
    }
  }

  async initialize() {
    if (this.initPromise) {
      return this.initPromise;
    }

    // Ensure any previous failed/orphaned browser is closed before launching a new one
    await this.teardownExistingClient();

    this.destroying = false;
    this.status = 'initializing';
    this.lastError = null;
    this.loadingPercent = null;
    this.qrDataUrl = null;
    this.emitState();

    const executablePath = resolveBrowserExecutable();
    const puppeteerOptions = {
      headless: SERVER_CONFIG.headless,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
      ...(executablePath ? { executablePath } : {}),
    };

    const client = new Client({
      authStrategy: new LocalAuth({
        dataPath: AUTH_DIR,
        clientId: CLIENT_ID,
      }),
      authTimeoutMs: 90000,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      puppeteer: puppeteerOptions,
    });

    this.client = client;
    this.wireClientEvents(client);

    this.initPromise = client.initialize().catch(async (err) => {
      const msg = typeof err === 'string' ? err : err?.message || 'Failed to initialize WhatsApp Web client.';
      this.status = 'error';
      this.lastError = msg;
      this.loadingPercent = null;
      this.initPromise = null;
      await this.teardownExistingClient();
      this.emitState();
      throw err instanceof Error ? err : new Error(msg);
    });

    return this.initPromise;
  }

  async reconnect() {
    this.initPromise = null;
    await this.teardownExistingClient();
    return this.initialize();
  }

  wireClientEvents(client) {
    client.on('loading_screen', (percent) => {
      if (this.client !== client) return;
      this.loadingPercent = Number.isFinite(Number(percent)) ? Number(percent) : null;
      this.emitState();
    });

    client.on('qr', async (qr) => {
      if (this.client !== client) return;
      try {
        this.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 });
        this.status = 'qr';
        this.loadingPercent = null;
        this.lastError = null;
        this.emitState();
        console.log('[WhatsApp] QR code generated — scan via the web dashboard.');
      } catch (err) {
        this.lastError = `Failed to render QR code: ${err.message}`;
        this.emitState();
      }
    });

    client.on('authenticated', () => {
      if (this.client !== client) return;
      this.status = 'authenticated';
      this.qrDataUrl = null;
      this.lastError = null;
      this.emitState();
      console.log('[WhatsApp] Session authenticated.');
    });

    client.on('auth_failure', async (msg) => {
      if (this.client !== client) return;
      this.status = 'auth_failure';
      this.qrDataUrl = null;
      this.loadingPercent = null;
      this.lastError = msg || 'WhatsApp authentication failed.';
      this.initPromise = null;
      await this.teardownExistingClient();
      this.emitState();
      console.error('[WhatsApp] Authentication failure:', msg);
    });

    client.on('ready', async () => {
      if (this.client !== client) return;
      this.status = 'ready';
      this.qrDataUrl = null;
      this.loadingPercent = null;
      this.lastError = null;
      const info = client.info;
      this.accountInfo = info
        ? {
            pushname: info.pushname || '',
            wid: info.wid?._serialized || '',
            platform: info.platform || '',
          }
        : null;
      this.emitState();
      console.log(`[WhatsApp] Connected as ${this.accountInfo?.pushname || this.accountInfo?.wid || 'user'}.`);

      this.syncContactsAndGroups().catch((err) => {
        console.warn('[WhatsApp] Initial contact sync warning:', err.message);
      });
    });

    client.on('change_state', (state) => {
      if (this.client !== client) return;
      console.log(`[WhatsApp] Connection state: ${state}`);
    });

    client.on('disconnected', async (reason) => {
      if (this.destroying || this.client !== client) return;
      this.status = 'disconnected';
      this.qrDataUrl = null;
      this.loadingPercent = null;
      this.accountInfo = null;
      this.initPromise = null;
      this.lastError = reason ? `Disconnected: ${reason}` : 'Disconnected from WhatsApp.';
      await this.teardownExistingClient();
      this.emitState();
      console.warn('[WhatsApp] Disconnected:', reason);
    });
  }

  isReady() {
    return this.status === 'ready' && Boolean(this.client);
  }

  /**
   * Fetches and merges WhatsApp chats (including groups) and saved contacts,
   * normalizing fields and caching them locally.
   */
  async syncContactsAndGroups() {
    if (!this.isReady()) {
      return getContactsCache();
    }
    if (this.contactsSyncing) {
      return getContactsCache();
    }

    this.contactsSyncing = true;
    this.emitState();

    try {
      const [chats, contacts] = await Promise.all([
        this.client.getChats(),
        this.client.getContacts(),
      ]);

      const merged = new Map();

      for (const contact of contacts) {
        const id = contact?.id?._serialized;
        if (!id || id === 'status@broadcast' || id.endsWith('@newsletter')) continue;
        const isGroup = Boolean(contact.isGroup || id.endsWith('@g.us'));
        if (!isGroup && !contact.isWAContact && !contact.isMyContact) continue;

        const savedName = typeof contact.name === 'string' ? contact.name.trim() : '';
        const pushname = typeof contact.pushname === 'string' ? contact.pushname.trim() : '';
        const number = typeof contact.number === 'string' ? contact.number.trim() : '';

        merged.set(id, {
          id,
          name: savedName || pushname || number || id,
          savedName,
          pushname,
          number,
          isGroup,
          isMyContact: Boolean(contact.isMyContact),
          hasRecentChat: false,
        });
      }

      for (const chat of chats) {
        const id = chat?.id?._serialized;
        if (!id || id === 'status@broadcast' || id.endsWith('@newsletter')) continue;
        const isGroup = Boolean(chat.isGroup || id.endsWith('@g.us'));
        const chatName = typeof chat.name === 'string' ? chat.name.trim() : '';
        const existing = merged.get(id);

        if (existing) {
          merged.set(id, {
            ...existing,
            name: existing.savedName || chatName || existing.pushname || existing.number || id,
            isGroup,
            hasRecentChat: true,
          });
        } else {
          merged.set(id, {
            id,
            name: chatName || id.replace(/@.+$/, ''),
            savedName: isGroup ? chatName : '',
            pushname: '',
            number: isGroup ? '' : id.replace(/@.+$/, ''),
            isGroup,
            isMyContact: false,
            hasRecentChat: true,
          });
        }
      }

      const items = Array.from(merged.values()).sort((a, b) => {
        if (a.isGroup !== b.isGroup) return a.isGroup ? 1 : -1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

      const cache = await saveContactsCache(items);
      this.emit('contacts', cache);
      return cache;
    } finally {
      this.contactsSyncing = false;
      this.emitState();
    }
  }

  /**
   * Sends an image file with an optional caption to a WhatsApp chat ID.
   */
  async sendImageMessage(chatId, filePath, caption = '') {
    if (!this.isReady()) {
      const err = new Error('WhatsApp client is not connected.');
      err.code = 'CLIENT_NOT_READY';
      throw err;
    }
    if (!fs.existsSync(filePath)) {
      const err = new Error(`Image file missing on disk: ${filePath}`);
      err.code = 'FILE_MISSING';
      throw err;
    }

    const media = MessageMedia.fromFilePath(filePath);
    const options = caption ? { caption } : {};
    return this.client.sendMessage(chatId, media, options);
  }

  async logoutAndReset() {
    this.initPromise = null;
    if (this.client && this.status === 'ready') {
      await this.client.logout().catch(() => {});
    }
    await this.teardownExistingClient();

    // Clear saved session directory so a fresh QR code is generated cleanly
    const sessionDir = path.join(AUTH_DIR, `session-${CLIENT_ID}`);
    await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => {});

    this.accountInfo = null;
    this.qrDataUrl = null;
    this.loadingPercent = null;
    this.status = 'disconnected';
    this.emitState();

    // Start fresh QR pairing in background
    this.initialize().catch((err) => {
      console.error('[WhatsApp] Reset re-init error:', err.message);
    });
  }

  async destroy() {
    this.initPromise = null;
    await this.teardownExistingClient();
    this.status = 'disconnected';
    this.emitState();
  }
}

export const whatsappManager = new WhatsAppManager();
