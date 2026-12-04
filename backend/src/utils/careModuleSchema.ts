import { pool } from '../config/db.js';

let careModuleSchemaPromise: Promise<void> | null = null;

async function widenEnumColumnIfNeeded(table: string, column: string): Promise<void> {
  try {
    const [rows] = await pool.execute(
      `SELECT DATA_TYPE AS dt
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column]
    );
    const dt = String((rows as Array<{ dt?: string }>)[0]?.dt ?? '').toLowerCase();
    if (dt === 'enum') {
      await pool.execute(
        `ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` VARCHAR(80) NOT NULL DEFAULT 'OTHER'`
      );
    }
  } catch {
    /* ignore concurrent alteration */
  }
}

async function ensureColumn(table: string, column: string, alterSql: string): Promise<void> {
  try {
    const [rows] = await pool.execute(
      `SELECT COUNT(*) AS c
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column]
    );
    if (Number((rows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
      await pool.execute(alterSql);
    }
  } catch {
    /* ignore concurrent alteration */
  }
}

/**
 * Idempotently ensure custom category/type support on health_records, care_expenses,
 * medical_documents, reminder tracking column on care_tasks, and per-user heart safety
 * & sound level columns on user_profiles.
 */
export async function ensureCareModuleSchema(): Promise<void> {
  if (!careModuleSchemaPromise) {
    careModuleSchemaPromise = (async () => {
      await Promise.all([
        widenEnumColumnIfNeeded('health_records', 'kind'),
        widenEnumColumnIfNeeded('care_expenses', 'category'),
        widenEnumColumnIfNeeded('medical_documents', 'category'),
        ensureColumn(
          'care_tasks',
          'reminded_at',
          'ALTER TABLE `care_tasks` ADD COLUMN `reminded_at` DATETIME DEFAULT NULL AFTER `completed_at`'
        ),
        ensureColumn(
          'user_profiles',
          'heart_condition_safe',
          'ALTER TABLE `user_profiles` ADD COLUMN `heart_condition_safe` TINYINT(1) NOT NULL DEFAULT 0 AFTER `tts_enabled`'
        ),
        ensureColumn(
          'user_profiles',
          'heart_safety_answered',
          'ALTER TABLE `user_profiles` ADD COLUMN `heart_safety_answered` TINYINT(1) NOT NULL DEFAULT 0 AFTER `heart_condition_safe`'
        ),
        ensureColumn(
          'user_profiles',
          'sound_volume',
          'ALTER TABLE `user_profiles` ADD COLUMN `sound_volume` TINYINT UNSIGNED NOT NULL DEFAULT 100 AFTER `heart_safety_answered`'
        ),
      ]);
    })().catch((err) => {
      careModuleSchemaPromise = null;
      throw err;
    });
  }
  return careModuleSchemaPromise;
}
