import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { rateLimit } from './middleware/rateLimit.js';
import { authRouter } from './routes/auth.js';
import { adminRouter } from './routes/admin.js';
import { billingPublicRouter, billingRouter } from './routes/billing.js';
import { familiesRouter } from './routes/families.js';
import { medicinesPublicRouter, medicinesRouter } from './routes/medicines.js';
import { alertsRouter } from './routes/alerts.js';
import { checkInsRouter, emergencyRouter, doctorsRouter, appointmentsRouter } from './routes/care.js';
import { tasksRouter, healthRouter, expensesRouter, shiftsRouter, documentsRouter, documentFileRouter } from './routes/modules.js';
import { dashboardRouter, deviceReminderPublicRouter, devicesRouter } from './routes/dashboard.js';
import { callFollowupRouter } from './routes/callFollowup.js';
import { chatPublicRouter, chatRouter } from './routes/chat.js';
import { pingDb } from './config/db.js';
import { getRealtimeStats } from './realtime/hub.js';
import { getWorkerStats } from './workers/index.js';

export function createApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1); // honor X-Forwarded-For behind nginx/cloud load balancers for 10k concurrent clients
  app.disable('x-powered-by');
  app.disable('etag'); // prevent 304s on dynamic API data (always fresh)
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: (origin, cb) => {
        // allow non-browser clients (no origin) and configured origins
        if (
          !origin ||
          env.corsOrigins.includes('*') ||
          env.corsOrigins.includes(origin) ||
          env.nodeEnv === 'development'
        ) {
          cb(null, true);
        } else {
          cb(new Error('Not allowed by CORS'));
        }
      },
      credentials: true,
    })
  );
  app.use(
    express.json({
      limit: '22mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // request id + structured access log
  app.use((req, res, next) => {
    const start = Date.now();
    res.setHeader('X-Request-Id', `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    res.on('finish', () => {
      const ms = Date.now() - start;
      if (!req.path.startsWith('/health')) {
        console.log(`${res.statusCode} ${req.method} ${req.path} ${ms}ms`);
      }
    });
    next();
  });

  // global rate limit (keyed by bearer prefix or IP, high headroom for CGNAT & 10k simultaneous users)
  app.use(
    '/api/',
    rateLimit({
      windowMs: 60_000,
      max: 12_000,
      keyPrefix: 'api',
      keyFn: (req) => {
        const auth = req.headers.authorization;
        return auth && auth.length > 24 ? `${req.ip ?? 'u'}:${auth.slice(-16)}` : (req.ip ?? 'unknown');
      },
    })
  );

  // health: liveness vs readiness distinction
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      uptime: Math.round(process.uptime()),
      realtime: getRealtimeStats(),
      workers: getWorkerStats(),
    });
  });
  app.get('/ready', async (_req, res) => {
    try {
      await pingDb();
      res.json({ status: 'ready', database: 'up' });
    } catch {
      res.status(503).json({ status: 'not-ready', database: 'down' });
    }
  });

  const api = express.Router();
  api.use('/auth', authRouter);
  api.use('/families', familiesRouter);
  // Token-or-header media & document download routes MUST precede requireAuth '/' routers
  api.use('/', chatPublicRouter);
  api.use('/', billingPublicRouter);
  api.use('/', documentFileRouter);
  api.use('/', medicinesPublicRouter);
  api.use('/', deviceReminderPublicRouter);
  api.use('/', medicinesRouter);
  api.use('/', alertsRouter);
  api.use('/', checkInsRouter);
  api.use('/', emergencyRouter);
  api.use('/', doctorsRouter);
  api.use('/', appointmentsRouter);
  api.use('/', tasksRouter);
  api.use('/', healthRouter);
  api.use('/', expensesRouter);
  api.use('/', shiftsRouter);
  api.use('/', documentsRouter);
  api.use('/', dashboardRouter);
  api.use('/', devicesRouter);
  api.use('/', callFollowupRouter);
  api.use('/', chatRouter);
  api.use('/', billingRouter);
  api.use('/', adminRouter);

  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
