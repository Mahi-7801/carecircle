import { pool } from '../config/db.js';

/**
 * Call follow-up / screenshot evidence migration.
 * Idempotent: adds only missing columns, backfills from legacy columns.
 */
async function columnExists(table: string, column: string): Promise<boolean> {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number((rows as Array<{ c: number }>)[0].c) > 0;
}

async function addColumn(table: string, column: string, ddl: string): Promise<void> {
  if (await columnExists(table, column)) return;
  await pool.execute(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
  console.log(`  + ${table}.${column}`);
}

async function indexExists(table: string, index: string): Promise<boolean> {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS c FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  return Number((rows as Array<{ c: number }>)[0].c) > 0;
}

async function main(): Promise<void> {
  console.log('[migrate] call follow-up schema...');

  // ---- call_updates ----
  await addColumn('call_updates', 'family_id', 'family_id BIGINT UNSIGNED DEFAULT NULL AFTER alert_id');
  await addColumn('call_updates', 'call_outcome', "call_outcome VARCHAR(40) DEFAULT NULL AFTER member_id");
  await addColumn('call_updates', 'response_category', "response_category VARCHAR(40) DEFAULT NULL AFTER call_outcome");
  await addColumn('call_updates', 'notes', 'notes VARCHAR(1000) DEFAULT NULL AFTER note');
  await addColumn('call_updates', 'attempted_at', 'attempted_at DATETIME DEFAULT NULL AFTER notes');
  await addColumn('call_updates', 'submitted_at', 'submitted_at DATETIME DEFAULT NULL AFTER attempted_at');
  await addColumn('call_updates', 'submitted_by', 'submitted_by BIGINT UNSIGNED DEFAULT NULL AFTER submitted_at');
  await addColumn('call_updates', 'created_at', 'created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER submitted_at');

  // Backfill legacy rows
  await pool.execute(`UPDATE call_updates cu JOIN family_alerts a ON a.id = cu.alert_id SET cu.family_id = a.family_id WHERE cu.family_id IS NULL`);
  await pool.execute(`UPDATE call_updates SET call_outcome = outcome WHERE call_outcome IS NULL AND outcome IS NOT NULL`);
  await pool.execute(`UPDATE call_updates SET notes = note WHERE notes IS NULL AND note IS NOT NULL`);
  await pool.execute(`UPDATE call_updates SET attempted_at = called_at WHERE attempted_at IS NULL AND called_at IS NOT NULL`);
  await pool.execute(`UPDATE call_updates SET submitted_at = created_at WHERE submitted_at IS NULL`);
  if (!(await indexExists('call_updates', 'idx_call_alert'))) {
    await pool.execute(`CREATE INDEX idx_call_alert ON call_updates (alert_id, submitted_at)`);
  }

  // ---- evidence_files ----
  await addColumn('evidence_files', 'call_update_id', 'call_update_id BIGINT UNSIGNED DEFAULT NULL AFTER alert_id');
  await addColumn('evidence_files', 'mime_type', 'mime_type VARCHAR(120) DEFAULT NULL AFTER storage_key');
  await addColumn('evidence_files', 'file_size', 'file_size BIGINT UNSIGNED DEFAULT NULL AFTER mime_type');
  await pool.execute(`UPDATE evidence_files SET mime_type = content_type WHERE mime_type IS NULL AND content_type IS NOT NULL`);
  await pool.execute(`UPDATE evidence_files SET file_size = size_bytes WHERE file_size IS NULL AND size_bytes IS NOT NULL`);
  if (!(await indexExists('evidence_files', 'idx_evidence_call'))) {
    await pool.execute(`CREATE INDEX idx_evidence_call ON evidence_files (call_update_id)`);
  }

  // ---- notification outbox: allow evidence-related kinds (no schema change needed) ----
  console.log('[migrate] done.');
  await pool.end();
}

main().catch(async (err) => {
  console.error('[migrate] failed:', err);
  await pool.end();
  process.exit(1);
});
