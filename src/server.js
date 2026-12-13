import express from 'express';
import { PUBLIC_DIR, SERVER_CONFIG } from './config.js';
import { createApiRouter } from './routes/api.js';
import { scheduleManager } from './scheduler/scheduler.js';
import { whatsappManager } from './whatsapp/client.js';
import { deliveryManager } from './whatsapp/sender.js';

const app = express();

app.use(express.json({ limit: '2mb' }));
app.use('/api', createApiRouter());
app.use(express.static(PUBLIC_DIR));

// Centralized JSON error handler
app.use((err, _req, res, _next) => {
  console.error('[Server] Unhandled request error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error.',
  });
});

let server;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Server] Received ${signal}. Shutting down cleanly...`);

  deliveryManager.cancelActiveJob();
  scheduleManager.clearAllTimers();

  await whatsappManager.destroy().catch(() => {});
  if (server) {
    await new Promise((resolve) => server.close(() => resolve()));
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

async function start() {
  await scheduleManager.initialize();

  server = app.listen(SERVER_CONFIG.port, SERVER_CONFIG.host, () => {
    const url = `http://${SERVER_CONFIG.host}:${SERVER_CONFIG.port}`;
    console.log(`[Server] WhatsApp Good Morning Dashboard listening at ${url}`);
  });

  // Start WhatsApp Web client in the background so the dashboard loads immediately
  if (process.env.SKIP_WHATSAPP_INIT !== '1') {
    whatsappManager.initialize().catch((err) => {
      console.error('[WhatsApp] Startup error:', err.message);
    });
  }
}

start().catch((err) => {
  console.error('[Server] Fatal startup failure:', err);
  process.exit(1);
});
