import mysql from 'mysql2/promise';
import { env } from './env.js';

export const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.name,
  ...(env.db.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
  waitForConnections: true,
  connectionLimit: env.db.connectionLimit,
  maxIdle: Math.min(env.db.connectionLimit, 60),
  idleTimeout: 60_000,
  queueLimit: Number(process.env.DB_QUEUE_LIMIT ?? 2000),
  connectTimeout: 10_000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10_000,
  charset: 'utf8mb4',
  timezone: 'Z', // all DATETIME values handled as UTC
  dateStrings: true, // return 'YYYY-MM-DD HH:MM:SS' strings (no local tz shifts)
});

export async function pingDb(): Promise<boolean> {
  const conn = await pool.getConnection();
  try {
    await conn.ping();
    return true;
  } finally {
    conn.release();
  }
}

/** Run fn inside a transaction; commits on success, rolls back on error. */
export async function withTransaction<T>(
  fn: (conn: mysql.PoolConnection) => Promise<T>
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
