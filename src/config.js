import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
export const AUTH_DIR = path.join(ROOT_DIR, '.wwebjs_auth');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

/**
 * Loads key=value pairs from a local .env file without overriding existing
 * environment variables. Zero external dependencies.
 */
export function loadEnvFile(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

/**
 * Strict anti-ban safety floors so automated sending cannot be misconfigured
 * into rapid-fire spam bursts.
 */
export const SAFETY_FLOORS = Object.freeze({
  MIN_DELAY_SEC: 10,
  MAX_DELAY_CAP_SEC: 300,
  BATCH_MIN_SIZE: 5,
  BATCH_MAX_SIZE_CAP: 50,
  BATCH_PAUSE_MIN_SEC: 30,
  BATCH_PAUSE_MAX_CAP_SEC: 600,
  MAX_RETRIES_CAP: 2,
});

function parseIntEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const SERVER_CONFIG = Object.freeze({
  port: parseIntEnv('PORT', 3000),
  host: process.env.HOST || '127.0.0.1',
  maxUploadBytes: Math.max(1, parseIntEnv('MAX_UPLOAD_MB', 16)) * 1024 * 1024,
  headless: process.env.HEADLESS !== 'false',
  puppeteerExecutablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '',
});

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export const DEFAULT_SETTINGS = sanitizeSettings({
  minDelaySec: parseIntEnv('MIN_DELAY_SEC', 15),
  maxDelaySec: parseIntEnv('MAX_DELAY_SEC', 45),
  batchMinSize: parseIntEnv('BATCH_MIN_SIZE', 8),
  batchMaxSize: parseIntEnv('BATCH_MAX_SIZE', 12),
  batchPauseMinSec: parseIntEnv('BATCH_PAUSE_MIN_SEC', 60),
  batchPauseMaxSec: parseIntEnv('BATCH_PAUSE_MAX_SEC', 120),
  maxTransientRetries: parseIntEnv('MAX_TRANSIENT_RETRIES', 1),
  nameFallbackMode: 'omit', // 'omit' | 'custom'
  customNameFallback: 'friend',
  useGroupSubjectForName: true,
});

/**
 * Normalizes and enforces strict minimum safety bounds on user settings.
 */
export function sanitizeSettings(input = {}) {
  const clampInt = (val, min, max, fallback) => {
    const num = Number.parseInt(val, 10);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  };

  const minDelaySec = clampInt(
    input.minDelaySec,
    SAFETY_FLOORS.MIN_DELAY_SEC,
    SAFETY_FLOORS.MAX_DELAY_CAP_SEC,
    15
  );
  const maxDelaySec = Math.max(
    minDelaySec,
    clampInt(input.maxDelaySec, minDelaySec, SAFETY_FLOORS.MAX_DELAY_CAP_SEC, 45)
  );

  const batchMinSize = clampInt(
    input.batchMinSize,
    SAFETY_FLOORS.BATCH_MIN_SIZE,
    SAFETY_FLOORS.BATCH_MAX_SIZE_CAP,
    8
  );
  const batchMaxSize = Math.max(
    batchMinSize,
    clampInt(input.batchMaxSize, batchMinSize, SAFETY_FLOORS.BATCH_MAX_SIZE_CAP, 12)
  );

  const batchPauseMinSec = clampInt(
    input.batchPauseMinSec,
    SAFETY_FLOORS.BATCH_PAUSE_MIN_SEC,
    SAFETY_FLOORS.BATCH_PAUSE_MAX_CAP_SEC,
    60
  );
  const batchPauseMaxSec = Math.max(
    batchPauseMinSec,
    clampInt(
      input.batchPauseMaxSec,
      batchPauseMinSec,
      SAFETY_FLOORS.BATCH_PAUSE_MAX_CAP_SEC,
      120
    )
  );

  const maxTransientRetries = clampInt(
    input.maxTransientRetries,
    0,
    SAFETY_FLOORS.MAX_RETRIES_CAP,
    1
  );

  const nameFallbackMode = input.nameFallbackMode === 'custom' ? 'custom' : 'omit';
  const customNameFallback =
    typeof input.customNameFallback === 'string' && input.customNameFallback.trim()
      ? input.customNameFallback.trim().slice(0, 40)
      : 'friend';

  const useGroupSubjectForName =
    typeof input.useGroupSubjectForName === 'boolean' ? input.useGroupSubjectForName : true;

  return {
    minDelaySec,
    maxDelaySec,
    batchMinSize,
    batchMaxSize,
    batchPauseMinSec,
    batchPauseMaxSec,
    maxTransientRetries,
    nameFallbackMode,
    customNameFallback,
    useGroupSubjectForName,
  };
}
