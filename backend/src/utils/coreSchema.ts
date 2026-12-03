import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Split raw SQL into executable statements, stripping comments and DB-selection lines. */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let buf = '';
  let quote: "'" | '"' | '`' | null = null;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';

    if (quote) {
      buf += ch;
      if (ch === '\\' && quote !== '`' && i + 1 < sql.length) {
        buf += sql[++i];
      } else if (ch === quote) {
        if (next === quote) {
          buf += sql[++i];
        } else {
          quote = null;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-' && /\s/.test(sql[i + 2] ?? ' ')) {
      while (i < sql.length && sql[i] !== '\n') i++;
      buf += '\n';
      continue;
    }

    if (ch === '#') {
      while (i < sql.length && sql[i] !== '\n') i++;
      buf += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i++;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      buf += ch;
      continue;
    }

    if (ch === ';') {
      const trimmed = buf.trim();
      if (trimmed && !/^(?:CREATE\s+DATABASE|USE)\b/i.test(trimmed)) {
        statements.push(trimmed);
      }
      buf = '';
      continue;
    }

    buf += ch;
  }

  const tail = buf.trim();
  if (tail && !/^(?:CREATE\s+DATABASE|USE)\b/i.test(tail)) {
    statements.push(tail);
  }
  return statements;
}

async function resolveSchemaPath(): Promise<string> {
  const candidates = [
    path.resolve(__dirname, '../../sql/schema.sql'),
    path.resolve(__dirname, '../../../database/schema.sql'),
    path.resolve(process.cwd(), 'sql/schema.sql'),
    path.resolve(process.cwd(), 'database/schema.sql'),
    path.resolve(process.cwd(), '../database/schema.sql'),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      /* try next candidate */
    }
  }
  throw new Error(`Unable to locate schema.sql. Checked: ${candidates.join(', ')}`);
}

/**
 * Bootstrap core CareCircle MySQL tables and views when starting against a fresh
 * database (e.g. a newly provisioned Railway MySQL instance).
 */
export async function ensureCoreSchema(): Promise<void> {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('users', 'families', 'medicines', 'chat_messages', 'app_feedback')`
  );
  const existing = Number((rows as Array<{ c: number }>)[0]?.c ?? 0);
  if (existing >= 5) return;

  const schemaPath = await resolveSchemaPath();
  const rawSql = await fs.readFile(schemaPath, 'utf8');
  const statements = splitSqlStatements(rawSql);

  const conn = await pool.getConnection();
  try {
    for (const stmt of statements) {
      await conn.query(stmt);
    }
  } finally {
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    } catch {
      /* ignore cleanup error if connection dropped */
    }
    conn.release();
  }

  console.log(`[db] initialized core schema (${statements.length} statements) from ${path.basename(schemaPath)}`);
}
