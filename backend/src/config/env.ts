import 'dotenv/config';

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env ${name}`);
  return v;
}

function parseMysqlUrl(raw?: string): {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  name?: string;
  ssl?: boolean;
} {
  if (!raw?.trim()) return {};
  try {
    const u = new URL(raw.trim());
    const dbName = u.pathname.replace(/^\/+/, '');
    const sslMode = (u.searchParams.get('ssl-mode') ?? u.searchParams.get('ssl') ?? '').toLowerCase();
    return {
      host: u.hostname || undefined,
      port: u.port ? Number(u.port) : undefined,
      user: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : '',
      name: dbName ? decodeURIComponent(dbName) : undefined,
      ssl: sslMode === 'true' || sslMode === 'required' || sslMode === 'verify_ca' || sslMode === 'verify_identity',
    };
  } catch {
    return {};
  }
}

const parsedDb = parseMysqlUrl(
  process.env.DB_URL || process.env.DATABASE_URL || process.env.MYSQL_URL || process.env.MYSQL_PUBLIC_URL
);

export const env = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  db: {
    host: process.env.DB_HOST ?? parsedDb.host ?? process.env.MYSQLHOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? parsedDb.port ?? process.env.MYSQLPORT ?? 3306),
    user: process.env.DB_USER ?? parsedDb.user ?? process.env.MYSQLUSER ?? 'root',
    password: process.env.DB_PASSWORD ?? process.env.MYSQLPASSWORD ?? parsedDb.password ?? '',
    name: process.env.DB_NAME ?? parsedDb.name ?? process.env.MYSQLDATABASE ?? 'carecircle',
    connectionLimit: Math.max(20, Math.min(500, Number(process.env.DB_CONNECTION_LIMIT ?? 120))),
    ssl: process.env.DB_SSL === 'true' || Boolean(parsedDb.ssl),
  },
  jwt: {
    accessSecret: required('JWT_ACCESS_SECRET', 'dev-access-secret-change-me-32chars-min'),
    refreshSecret: required('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-me-32chars-min'),
    evidenceSecret: required('EVIDENCE_SIGNING_SECRET', 'dev-evidence-signing-secret-change-me-32chars'),
    accessTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
    refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30),
  },
  corsOrigins: (
    process.env.CORS_ORIGINS ??
    (process.env.NODE_ENV === 'production' ? '*' : 'http://localhost:19006,http://localhost:8081')
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  notificationAdapter: process.env.NOTIFICATION_ADAPTER ?? 'log',
  escalation: {
    deadlineMin: Number(process.env.ALERT_ESCALATION_DEADLINE_MIN ?? 10),
    maxLevel: Number(process.env.ALERT_ESCALATION_MAX_LEVEL ?? 3),
  },
  razorpay: {
    keyId: (process.env.RAZORPAY_KEY_ID ?? '').trim(),
    keySecret: (process.env.RAZORPAY_KEY_SECRET ?? '').trim(),
  },
  admin: {
    email: (process.env.ADMIN_EMAIL ?? 'pmahi7801@gmail.com').trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD ?? 'mahibujji',
  },
};
