import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { hashPassword, verifyPassword } from './password.js';

export type FeatureLockMap = {
  voiceReminders: boolean;
  languageSwitch: boolean;
  pdfExport: boolean;
  backgroundReminders: boolean;
  chatText: boolean;
  chatMedia: boolean;
  chatCalls: boolean;
};

export const DEFAULT_FEATURE_LOCKS: FeatureLockMap = {
  voiceReminders: true,
  languageSwitch: true,
  pdfExport: true,
  backgroundReminders: true,
  chatText: true,
  chatMedia: true,
  chatCalls: true,
};

export interface AppBillingSettings {
  trialDays: number;
  trialMaxMembers: number;
  feedbackPromptDays: number;
  offerBannerText: string;
  locks: FeatureLockMap;
}

export const DEFAULT_BILLING_SETTINGS: AppBillingSettings = {
  trialDays: 7,
  trialMaxMembers: 2,
  feedbackPromptDays: 4,
  offerBannerText: '',
  locks: { ...DEFAULT_FEATURE_LOCKS },
};

async function ensureColumn(table: string, column: string, alterSql: string): Promise<void> {
  try {
    const [rows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column]
    );
    if (Number((rows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
      await pool.execute(alterSql);
    }
  } catch {
    /* ignore if already applied concurrently */
  }
}

async function ensureIndex(table: string, indexName: string, createSql: string): Promise<void> {
  try {
    const [rows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
      [table, indexName]
    );
    if (Number((rows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
      await pool.execute(createSql);
    }
  } catch {
    /* ignore if already applied concurrently */
  }
}

/** Idempotently create billing, subscription, offer, feedback, and admin tables on startup. */
export async function ensureBillingSchema(): Promise<void> {
  await ensureColumn(
    'users',
    'first_seen_at',
    'ALTER TABLE `users` ADD COLUMN `first_seen_at` DATETIME DEFAULT NULL AFTER `locale`'
  );
  await ensureColumn(
    'users',
    'feedback_prompted_at',
    'ALTER TABLE `users` ADD COLUMN `feedback_prompted_at` DATETIME DEFAULT NULL AFTER `first_seen_at`'
  );
  await ensureColumn(
    'users',
    'last_login_at',
    'ALTER TABLE `users` ADD COLUMN `last_login_at` DATETIME DEFAULT NULL AFTER `feedback_prompted_at`'
  );
  await ensureColumn(
    'families',
    'trial_expired_notified_at',
    'ALTER TABLE `families` ADD COLUMN `trial_expired_notified_at` DATETIME DEFAULT NULL AFTER `created_at`'
  );
  await pool
    .execute('UPDATE `users` SET `first_seen_at` = COALESCE(`first_seen_at`, `created_at`) WHERE `first_seen_at` IS NULL')
    .catch(() => {});

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`subscription_plans\` (
      \`id\`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`code\`               VARCHAR(40) NOT NULL,
      \`name\`               VARCHAR(100) NOT NULL,
      \`description\`        VARCHAR(300) DEFAULT NULL,
      \`duration_days\`      INT UNSIGNED NOT NULL,
      \`price_inr\`          DECIMAL(10,2) NOT NULL,
      \`original_price_inr\` DECIMAL(10,2) DEFAULT NULL,
      \`offer_label\`        VARCHAR(80) DEFAULT NULL,
      \`max_members\`        INT UNSIGNED DEFAULT NULL,
      \`is_active\`          TINYINT(1) NOT NULL DEFAULT 1,
      \`sort_order\`         INT NOT NULL DEFAULT 0,
      \`created_at\`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_plan_code\` (\`code\`)
    ) ENGINE=InnoDB
  `);
  await ensureColumn(
    'subscription_plans',
    'max_members',
    'ALTER TABLE `subscription_plans` ADD COLUMN `max_members` INT UNSIGNED DEFAULT NULL AFTER `offer_label`'
  );

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`app_settings\` (
      \`setting_key\` VARCHAR(64) NOT NULL,
      \`setting_val\` TEXT NOT NULL,
      \`updated_at\`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`setting_key\`)
    ) ENGINE=InnoDB
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`family_subscriptions\` (
      \`id\`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`family_id\`           BIGINT UNSIGNED NOT NULL,
      \`plan_id\`             BIGINT UNSIGNED DEFAULT NULL,
      \`plan_code\`           VARCHAR(40) NOT NULL,
      \`plan_name\`           VARCHAR(100) NOT NULL,
      \`paid_by_user_id\`     BIGINT UNSIGNED DEFAULT NULL,
      \`amount_inr\`          DECIMAL(10,2) NOT NULL DEFAULT 0,
      \`duration_days\`       INT UNSIGNED NOT NULL,
      \`status\`              ENUM('ACTIVE','EXPIRED','CANCELLED','GRANTED') NOT NULL DEFAULT 'ACTIVE',
      \`starts_at\`           DATETIME NOT NULL,
      \`expires_at\`          DATETIME NOT NULL,
      \`razorpay_order_id\`   VARCHAR(120) DEFAULT NULL,
      \`razorpay_payment_id\` VARCHAR(120) DEFAULT NULL,
      \`notes\`               VARCHAR(300) DEFAULT NULL,
      \`created_at\`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_fsub_family_status\` (\`family_id\`, \`status\`, \`expires_at\`),
      CONSTRAINT \`fk_fsub_family\` FOREIGN KEY (\`family_id\`) REFERENCES \`families\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_fsub_user\` FOREIGN KEY (\`paid_by_user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE SET NULL
    ) ENGINE=InnoDB
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`payment_orders\` (
      \`id\`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`family_id\`           BIGINT UNSIGNED NOT NULL,
      \`user_id\`             BIGINT UNSIGNED NOT NULL,
      \`plan_id\`             BIGINT UNSIGNED NOT NULL,
      \`plan_code\`           VARCHAR(40) NOT NULL,
      \`amount_paise\`        BIGINT UNSIGNED NOT NULL,
      \`currency\`            VARCHAR(10) NOT NULL DEFAULT 'INR',
      \`razorpay_order_id\`   VARCHAR(120) NOT NULL,
      \`razorpay_payment_id\` VARCHAR(120) DEFAULT NULL,
      \`razorpay_signature\`  VARCHAR(255) DEFAULT NULL,
      \`status\`              ENUM('CREATED','PAID','FAILED') NOT NULL DEFAULT 'CREATED',
      \`paid_at\`             DATETIME DEFAULT NULL,
      \`created_at\`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_rzp_order\` (\`razorpay_order_id\`),
      KEY \`idx_po_family\` (\`family_id\`, \`status\`),
      CONSTRAINT \`fk_po_family\` FOREIGN KEY (\`family_id\`) REFERENCES \`families\` (\`id\`) ON DELETE CASCADE,
      CONSTRAINT \`fk_po_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  await ensureColumn(
    'payment_orders',
    'payment_link_id',
    'ALTER TABLE `payment_orders` ADD COLUMN `payment_link_id` VARCHAR(120) DEFAULT NULL AFTER `razorpay_signature`'
  );
  await ensureColumn(
    'payment_orders',
    'checkout_url',
    'ALTER TABLE `payment_orders` ADD COLUMN `checkout_url` VARCHAR(500) DEFAULT NULL AFTER `payment_link_id`'
  );

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS \`app_feedback\` (
      \`id\`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      \`user_id\`    BIGINT UNSIGNED NOT NULL,
      \`family_id\`  BIGINT UNSIGNED DEFAULT NULL,
      \`rating\`     TINYINT UNSIGNED NOT NULL,
      \`category\`   VARCHAR(60) NOT NULL DEFAULT 'GENERAL',
      \`comment\`    VARCHAR(1500) DEFAULT NULL,
      \`status\`     ENUM('NEW','REVIEWED','RESOLVED') NOT NULL DEFAULT 'NEW',
      \`admin_note\` VARCHAR(500) DEFAULT NULL,
      \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updated_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_feedback_user\` (\`user_id\`),
      CONSTRAINT \`fk_fb_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);

  // Seed default subscription plans only if empty (preserve any admin edits)
  const [planCountRows] = await pool.execute('SELECT COUNT(*) AS c FROM `subscription_plans`');
  if (Number((planCountRows as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
    const seeds = [
      ['PLAN_1M', '1 Month Basic', '1 person pays · share free with up to 4 family members for 30 days', 30, 340, null, '4 Members Linked', 4, 1, 1],
      ['PLAN_1M_8', '1 Month Family Plus', '1 person pays · share free with up to 8 family members for 30 days', 30, 650, 900, '8 Members Linked', 8, 1, 2],
      ['PLAN_5M', '5 Months Unlimited', '1 person pays · unlimited family members free for 150 days', 150, 1500, 1700, 'Save 12% · Unlimited', null, 1, 3],
      ['PLAN_1Y', '1 Year Unlimited', '1 person pays · unlimited family members & annual protection', 365, 2500, 4080, 'Best Value · Unlimited', null, 1, 4],
    ];
    for (const s of seeds) {
      await pool.execute(
        `INSERT INTO \`subscription_plans\`
         (\`code\`, \`name\`, \`description\`, \`duration_days\`, \`price_inr\`, \`original_price_inr\`, \`offer_label\`, \`max_members\`, \`is_active\`, \`sort_order\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s
      );
    }
  }

  // Sync v3 pricing & limits: 340 (1M -> 4), 650 (1M -> 8), 1500 (5M -> Unlimited), 2500 (1Y -> Unlimited)
  const [mig3Rows] = await pool.execute('SELECT `setting_val` FROM `app_settings` WHERE `setting_key` = ?', [
    'member_limit_v3_migrated',
  ]);
  if ((mig3Rows as unknown[]).length === 0) {
    await pool.execute(
      `UPDATE \`subscription_plans\`
       SET \`name\` = '1 Month Basic',
           \`duration_days\` = 30,
           \`price_inr\` = 340,
           \`max_members\` = 4,
           \`description\` = '1 person pays · share free with up to 4 family members for 30 days',
           \`offer_label\` = '4 Members Linked',
           \`is_active\` = 1,
           \`sort_order\` = 1
       WHERE \`code\` = 'PLAN_1M'`
    );
    await pool.execute(
      `INSERT INTO \`subscription_plans\`
         (\`code\`, \`name\`, \`description\`, \`duration_days\`, \`price_inr\`, \`original_price_inr\`, \`offer_label\`, \`max_members\`, \`is_active\`, \`sort_order\`)
       VALUES ('PLAN_1M_8', '1 Month Family Plus', '1 person pays · share free with up to 8 family members for 30 days', 30, 650, 900, '8 Members Linked', 8, 1, 2)
       ON DUPLICATE KEY UPDATE
         \`name\` = VALUES(\`name\`),
         \`description\` = VALUES(\`description\`),
         \`duration_days\` = VALUES(\`duration_days\`),
         \`price_inr\` = VALUES(\`price_inr\`),
         \`original_price_inr\` = VALUES(\`original_price_inr\`),
         \`offer_label\` = VALUES(\`offer_label\`),
         \`max_members\` = VALUES(\`max_members\`),
         \`is_active\` = 1,
         \`sort_order\` = 2`
    );
    await pool.execute(
      `INSERT INTO \`subscription_plans\`
         (\`code\`, \`name\`, \`description\`, \`duration_days\`, \`price_inr\`, \`original_price_inr\`, \`offer_label\`, \`max_members\`, \`is_active\`, \`sort_order\`)
       VALUES ('PLAN_5M', '5 Months Unlimited', '1 person pays · unlimited family members free for 150 days', 150, 1500, 1700, 'Save 12% · Unlimited', NULL, 1, 3)
       ON DUPLICATE KEY UPDATE
         \`name\` = VALUES(\`name\`),
         \`description\` = VALUES(\`description\`),
         \`duration_days\` = VALUES(\`duration_days\`),
         \`price_inr\` = VALUES(\`price_inr\`),
         \`original_price_inr\` = VALUES(\`original_price_inr\`),
         \`offer_label\` = VALUES(\`offer_label\`),
         \`max_members\` = NULL,
         \`is_active\` = 1,
         \`sort_order\` = 3`
    );
    await pool.execute(
      `UPDATE \`subscription_plans\`
       SET \`name\` = '1 Year Unlimited',
           \`duration_days\` = 365,
           \`price_inr\` = 2500,
           \`original_price_inr\` = 4080,
           \`description\` = '1 person pays · unlimited family members & annual protection',
           \`offer_label\` = 'Best Value · Unlimited',
           \`max_members\` = NULL,
           \`is_active\` = 1,
           \`sort_order\` = 4
       WHERE \`code\` = 'PLAN_1Y'`
    );
    await pool.execute(
      `UPDATE \`subscription_plans\` SET \`is_active\` = 0 WHERE \`code\` = 'PLAN_3M'`
    );
    await pool.execute(
      `INSERT INTO \`app_settings\` (\`setting_key\`, \`setting_val\`) VALUES (?, '1')
       ON DUPLICATE KEY UPDATE \`setting_val\` = '1'`,
      ['member_limit_v3_migrated']
    );
  }

  // Seed billing settings if absent
  const [setRows] = await pool.execute('SELECT `setting_val` FROM `app_settings` WHERE `setting_key` = ?', [
    'billing_config',
  ]);
  const existingCfgRaw = (setRows as Array<{ setting_val: string }>)[0]?.setting_val;
  if (!existingCfgRaw) {
    await pool.execute('INSERT INTO `app_settings` (`setting_key`, `setting_val`) VALUES (?, ?)', [
      'billing_config',
      JSON.stringify(DEFAULT_BILLING_SETTINGS),
    ]);
  } else {
    // Migrate existing installs so 7-day free trial links up to 2 members with all features unlocked
    const [migTrialRows] = await pool.execute('SELECT `setting_val` FROM `app_settings` WHERE `setting_key` = ?', [
      'trial_2members_v1_migrated',
    ]);
    if ((migTrialRows as unknown[]).length === 0) {
      try {
        const parsedCfg = JSON.parse(existingCfgRaw) as Partial<AppBillingSettings>;
        const nextCfg: AppBillingSettings = {
          trialDays: Number.isFinite(Number(parsedCfg.trialDays)) ? Math.max(0, Number(parsedCfg.trialDays)) : 7,
          trialMaxMembers: 2,
          feedbackPromptDays: Number.isFinite(Number(parsedCfg.feedbackPromptDays)) ? Number(parsedCfg.feedbackPromptDays) : 4,
          offerBannerText: typeof parsedCfg.offerBannerText === 'string' ? parsedCfg.offerBannerText : '',
          locks: { ...DEFAULT_FEATURE_LOCKS, ...(parsedCfg.locks ?? {}) },
        };
        await pool.execute(
          `INSERT INTO \`app_settings\` (\`setting_key\`, \`setting_val\`) VALUES (?, ?)
           ON DUPLICATE KEY UPDATE \`setting_val\` = VALUES(\`setting_val\`)`,
          ['billing_config', JSON.stringify(nextCfg)]
        );
      } catch {
        /* ignore malformed existing billing_config JSON */
      }
      await pool.execute(
        `INSERT INTO \`app_settings\` (\`setting_key\`, \`setting_val\`) VALUES (?, '1')
         ON DUPLICATE KEY UPDATE \`setting_val\` = '1'`,
        ['trial_2members_v1_migrated']
      );
    }
  }

  // High-concurrency indexes for 10k+ users, families, payments, and analytics
  await Promise.all([
    ensureIndex('users', 'idx_users_status_role_created', 'CREATE INDEX `idx_users_status_role_created` ON `users` (`status`, `role`, `created_at`)'),
    ensureIndex('users', 'idx_users_first_seen', 'CREATE INDEX `idx_users_first_seen` ON `users` (`first_seen_at`)'),
    ensureIndex('families', 'idx_families_created', 'CREATE INDEX `idx_families_created` ON `families` (`created_at`)'),
    ensureIndex('family_subscriptions', 'idx_fsub_status_exp', 'CREATE INDEX `idx_fsub_status_exp` ON `family_subscriptions` (`status`, `expires_at`)'),
    ensureIndex('payment_orders', 'idx_po_status_created', 'CREATE INDEX `idx_po_status_created` ON `payment_orders` (`status`, `created_at`)'),
    ensureIndex('payment_orders', 'idx_po_plink', 'CREATE INDEX `idx_po_plink` ON `payment_orders` (`payment_link_id`)'),
    ensureIndex('app_feedback', 'idx_fb_status_created', 'CREATE INDEX `idx_fb_status_created` ON `app_feedback` (`status`, `created_at`)'),
    ensureIndex('medicine_logs', 'idx_mlog_family_status_time', 'CREATE INDEX `idx_mlog_family_status_time` ON `medicine_logs` (`family_id`, `status`, `logged_at`)'),
  ]);

  // Ensure configured Admin user exists and has ADMIN role
  if (env.admin.email && env.admin.password) {
    const [adminRows] = await pool.execute(
      'SELECT id, password_hash, role FROM `users` WHERE LOWER(email) = ?',
      [env.admin.email]
    );
    const existingAdmin = (adminRows as Array<{ id: number; password_hash: string; role: string }>)[0];
    if (!existingAdmin) {
      const [res] = await pool.execute(
        `INSERT INTO \`users\` (\`email\`, \`password_hash\`, \`role\`, \`status\`, \`timezone\`, \`locale\`, \`first_seen_at\`, \`feedback_prompted_at\`)
         VALUES (?, ?, 'admin', 'active', 'Asia/Kolkata', 'en', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [env.admin.email, hashPassword(env.admin.password)]
      );
      const adminId = Number((res as { insertId: number }).insertId);
      await pool.execute('INSERT INTO `user_profiles` (`user_id`, `full_name`) VALUES (?, ?)', [
        adminId,
        'CareCircle Admin',
      ]);
    } else {
      const passOk = verifyPassword(env.admin.password, existingAdmin.password_hash);
      if (existingAdmin.role !== 'admin' || !passOk) {
        await pool.execute(
          `UPDATE \`users\` SET \`role\` = 'admin', \`status\` = 'active'${passOk ? '' : ', `password_hash` = ?'}, \`feedback_prompted_at\` = COALESCE(\`feedback_prompted_at\`, UTC_TIMESTAMP()) WHERE id = ?`,
          passOk ? [existingAdmin.id] : [hashPassword(env.admin.password), existingAdmin.id]
        );
      }
    }
  }
}
