/**
 * Headless CLI trigger for Windows Task Scheduler or external automation.
 * Communicates with the running local server so the active WhatsApp Web
 * Chromium session (.wwebjs_auth) is never double-locked by two processes.
 *
 * Usage:
 *   node src/cli-trigger.js            # Triggers saved Daily schedule now
 *   node src/cli-trigger.js --active   # Sends active uploaded image to saved recipients
 */

import { SERVER_CONFIG } from './config.js';

const baseUrl = `http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}`;
const useActive = process.argv.includes('--active');
const endpoint = useActive ? '/api/send/saved' : '/api/schedules/daily/run-now';

async function main() {
  console.log(`[CLI Trigger] Calling ${baseUrl}${endpoint} ...`);
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`[CLI Trigger] Failed (${response.status}):`, payload.error || response.statusText);
    process.exitCode = 1;
    return;
  }

  console.log('[CLI Trigger] Delivery job started:', JSON.stringify(payload));
}

main().catch((err) => {
  console.error(
    '[CLI Trigger] Could not reach local server. Ensure "npm start" is running first.',
    err.message
  );
  process.exitCode = 1;
});
