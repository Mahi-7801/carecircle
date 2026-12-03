import { pool } from '../config/db.js';
import { ensureMediaFolders } from './mediaStorage.js';

/** Idempotently create/upgrade built-in chat, read-receipt, presence, and call tables on startup. */
export async function ensureChatSchema(): Promise<void> {
  await ensureMediaFolders();

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`chat_messages\` (
      \`id\`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`family_id\`    BIGINT UNSIGNED NOT NULL,
      \`sender_id\`    BIGINT UNSIGNED NOT NULL,
      \`recipient_id\` BIGINT UNSIGNED DEFAULT NULL,
      \`kind\`         ENUM('TEXT','IMAGE','VIDEO','AUDIO','DOCUMENT','CALL') NOT NULL DEFAULT 'TEXT',
      \`body\`         VARCHAR(2000) DEFAULT NULL,
      \`media_key\`    VARCHAR(255) DEFAULT NULL,
      \`media_name\`   VARCHAR(255) DEFAULT NULL,
      \`media_mime\`   VARCHAR(120) DEFAULT NULL,
      \`media_size\`   BIGINT UNSIGNED DEFAULT NULL,
      \`duration_sec\` INT UNSIGNED DEFAULT NULL,
      \`created_at\`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_chat_family_id\` (\`family_id\`, \`id\`),
      KEY \`idx_chat_dm\` (\`family_id\`, \`sender_id\`, \`recipient_id\`, \`id\`),
      CONSTRAINT \`fk_chat_family\` FOREIGN KEY (\`family_id\`) REFERENCES \`families\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_chat_sender\` FOREIGN KEY (\`sender_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  // Ensure DOCUMENT kind exists if table was created prior to adding document support
  await pool.execute(`
    ALTER TABLE \`chat_messages\`
    MODIFY COLUMN \`kind\` ENUM('TEXT','IMAGE','VIDEO','AUDIO','DOCUMENT','CALL') NOT NULL DEFAULT 'TEXT'
  `).catch(() => {});

  // Ensure medicines.image_url exists on existing databases
  try {
    const [colRows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'medicines' AND COLUMN_NAME = 'image_url'`
    );
    if (Number((colRows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
      await pool.execute(`ALTER TABLE \`medicines\` ADD COLUMN \`image_url\` VARCHAR(500) DEFAULT NULL AFTER \`doctor_name\``);
    }
  } catch {
    /* ignore if schema check unavailable */
  }

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`chat_reads\` (
      \`family_id\`    BIGINT UNSIGNED NOT NULL,
      \`user_id\`      BIGINT UNSIGNED NOT NULL,
      \`peer_id\`      BIGINT UNSIGNED NOT NULL DEFAULT 0,
      \`last_read_id\` BIGINT UNSIGNED NOT NULL DEFAULT 0,
      \`updated_at\`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`family_id\`, \`user_id\`, \`peer_id\`)
    ) ENGINE=InnoDB
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`chat_calls\` (
      \`id\`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`family_id\`   BIGINT UNSIGNED NOT NULL,
      \`caller_id\`   BIGINT UNSIGNED NOT NULL,
      \`callee_id\`   BIGINT UNSIGNED DEFAULT NULL,
      \`call_type\`   ENUM('VIDEO','AUDIO') NOT NULL DEFAULT 'VIDEO',
      \`status\`      ENUM('RINGING','ACTIVE','ENDED','DECLINED','MISSED') NOT NULL DEFAULT 'RINGING',
      \`started_at\`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`answered_at\` DATETIME DEFAULT NULL,
      \`ended_at\`    DATETIME DEFAULT NULL,
      PRIMARY KEY (\`id\`),
      KEY \`idx_call_family\` (\`family_id\`, \`status\`),
      CONSTRAINT \`fk_call_family\` FOREIGN KEY (\`family_id\`) REFERENCES \`families\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_call_caller\` FOREIGN KEY (\`caller_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`user_presence\` (
      \`user_id\`      BIGINT UNSIGNED NOT NULL,
      \`is_online\`    TINYINT(1) NOT NULL DEFAULT 0,
      \`online_since\` DATETIME DEFAULT NULL,
      \`last_seen_at\` DATETIME DEFAULT NULL,
      PRIMARY KEY (\`user_id\`),
      CONSTRAINT \`fk_pres_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  // Repair any existing rows stored with local server time (NOW/CURRENT_TIMESTAMP) ahead of UTC_TIMESTAMP()
  try {
    const [tzRows] = await pool.execute(`SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offsetSec`);
    const offsetSec = Number((tzRows as Array<{ offsetSec: number }>)[0]?.offsetSec ?? 0);
    if (offsetSec > 60) {
      const fixes: Array<[string, string]> = [
        ['chat_messages', 'created_at'],
        ['chat_reads', 'updated_at'],
        ['chat_calls', 'started_at'],
        ['chat_calls', 'answered_at'],
        ['chat_calls', 'ended_at'],
        ['user_presence', 'online_since'],
        ['user_presence', 'last_seen_at'],
        ['medical_documents', 'created_at'],
        ['alert_acceptances', 'accepted_at'],
        ['family_alerts', 'escalated_at'],
        ['family_alerts', 'resolved_at'],
        ['emergency_events', 'created_at'],
        ['emergency_events', 'ack_at'],
        ['emergency_events', 'resolved_at'],
        ['emergency_events', 'location_updated_at'],
      ];
      for (const [table, col] of fixes) {
        await pool
          .execute(
            `UPDATE \`${table}\` SET \`${col}\` = DATE_SUB(\`${col}\`, INTERVAL ? SECOND)
             WHERE \`${col}\` IS NOT NULL AND \`${col}\` > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)`,
            [offsetSec]
          )
          .catch(() => {});
      }
    }
  } catch {
    /* ignore if offset query unavailable */
  }

  for (const [col, ddl] of [
    ['location_address', 'ALTER TABLE `emergency_events` ADD COLUMN `location_address` VARCHAR(255) DEFAULT NULL AFTER `location_shared`'],
    ['location_updated_at', 'ALTER TABLE `emergency_events` ADD COLUMN `location_updated_at` DATETIME(6) DEFAULT NULL AFTER `location_address`'],
  ] as const) {
    try {
      const [rows] = await pool.execute(
        `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'emergency_events' AND COLUMN_NAME = ?`,
        [col]
      );
      if (Number((rows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
        await pool.execute(ddl);
      }
    } catch {
      /* ignore concurrent column creation */
    }
  }
}
