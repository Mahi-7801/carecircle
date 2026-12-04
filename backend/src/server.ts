import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './config/db.js';
import { attachRealtimeServer, stopRealtimeServer } from './realtime/hub.js';
import { ensureBillingSchema } from './utils/billingSchema.js';
import { ensureCareModuleSchema } from './utils/careModuleSchema.js';
import { ensureChatSchema } from './utils/chatSchema.js';
import { ensureDeviceReminderSchema } from './utils/deviceReminders.js';
import { ensureDoctorLinkSchema } from './utils/doctorLink.js';
import { startWorkers, stopWorkers } from './workers/index.js';

import { ensureCoreSchema } from './utils/coreSchema.js';

async function main(): Promise<void> {
  // fail fast if the database is unreachable
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const conn = await pool.getConnection();
      await conn.ping();
      await conn.query('SET GLOBAL max_connections = GREATEST(@@GLOBAL.max_connections, 400)').catch(() => {});
      conn.release();
      console.log(`[db] connected to ${env.db.host}:${env.db.port}/${env.db.name} (pool=${env.db.connectionLimit})`);
      break;
    } catch (err) {
      if (attempt === 10) throw err;
      console.log(`[db] waiting for MySQL... (attempt ${attempt}/10)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  await ensureCoreSchema();
  await ensureChatSchema();
  await ensureDoctorLinkSchema();
  await ensureDeviceReminderSchema();
  await ensureCareModuleSchema();
  await ensureBillingSchema();

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[api] CareCircle backend listening on http://localhost:${env.port}/api/v1`);
    console.log(`[api] realtime ws: ws://localhost:${env.port}/ws`);
    console.log(`[api] health: http://localhost:${env.port}/health  ready: http://localhost:${env.port}/ready`);
  });
  // Keep-alive & timeout tuning for high-concurrency mobile & proxy keep-alive connections
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  attachRealtimeServer(server);
  startWorkers();

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[server] ${signal} received, shutting down gracefully...`);
    stopWorkers();
    stopRealtimeServer();
    server.close(() => {
      pool
        .end()
        .then(() => {
          console.log('[server] closed');
          process.exit(0);
        })
        .catch(() => process.exit(1));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    console.error('[server] unhandledRejection:', (reason as Error)?.message ?? reason);
  });
}

main().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
