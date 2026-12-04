-- ============================================================
-- CareCircle - Complete MySQL / MariaDB Schema
-- Database: carecircle  (XAMPP MariaDB 10.4+, port 3306)
-- Rules: UTC timestamps, IANA timezone per user (default Asia/Kolkata),
--        foreign keys, unique constraints, indexes.
-- ============================================================

CREATE DATABASE IF NOT EXISTS `carecircle`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `carecircle`;

SET FOREIGN_KEY_CHECKS = 1;

-- ============================================================
-- 1. AUTHENTICATION AND FAMILY
-- ============================================================

CREATE TABLE IF NOT EXISTS `users` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `email`         VARCHAR(255) NOT NULL,
  `phone`         VARCHAR(20)  DEFAULT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `role`          ENUM('user','admin') NOT NULL DEFAULT 'user',
  `status`        ENUM('active','suspended','deleted') NOT NULL DEFAULT 'active',
  `email_verified` TINYINT(1) NOT NULL DEFAULT 0,
  `timezone`      VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  `locale`        ENUM('en','te') NOT NULL DEFAULT 'en',
  `first_seen_at` DATETIME DEFAULT NULL,
  `feedback_prompted_at` DATETIME DEFAULT NULL,
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  KEY `idx_users_phone` (`phone`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `user_profiles` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`      BIGINT UNSIGNED NOT NULL,
  `full_name`    VARCHAR(120) NOT NULL,
  `avatar_url`   VARCHAR(500) DEFAULT NULL,
  `date_of_birth` DATE DEFAULT NULL,
  `gender`       ENUM('female','male','other','prefer_not_say') DEFAULT NULL,
  `address`      VARCHAR(500) DEFAULT NULL,
  `emergency_name`  VARCHAR(120) DEFAULT NULL,
  `emergency_phone` VARCHAR(20) DEFAULT NULL,
  `easy_mode`    TINYINT(1) NOT NULL DEFAULT 0,
  `tts_enabled`  TINYINT(1) NOT NULL DEFAULT 1,
  `heart_condition_safe` TINYINT(1) NOT NULL DEFAULT 0,
  `heart_safety_answered` TINYINT(1) NOT NULL DEFAULT 0,
  `sound_volume` TINYINT UNSIGNED NOT NULL DEFAULT 100,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_profile_user` (`user_id`),
  CONSTRAINT `fk_profile_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `families` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`        VARCHAR(120) NOT NULL,
  `timezone`    VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  `created_by`  BIGINT UNSIGNED NOT NULL,
  `settings_json` JSON DEFAULT NULL,
  `created_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_families_created_by` (`created_by`),
  CONSTRAINT `fk_families_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `family_members` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`   BIGINT UNSIGNED NOT NULL,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `role`        ENUM('ADMIN','CAREGIVER','MEMBER','SENIOR') NOT NULL DEFAULT 'MEMBER',
  `status`      ENUM('PENDING','ACTIVE','REMOVED') NOT NULL DEFAULT 'ACTIVE',
  `permissions_json` JSON DEFAULT NULL,
  `joined_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_family_user` (`family_id`,`user_id`),
  KEY `idx_members_user` (`user_id`),
  KEY `idx_members_family_status` (`family_id`,`status`),
  CONSTRAINT `fk_members_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_members_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `family_invites` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`     BIGINT UNSIGNED NOT NULL,
  `token`         VARCHAR(64) NOT NULL,
  `role`          ENUM('ADMIN','CAREGIVER','MEMBER','SENIOR') NOT NULL DEFAULT 'MEMBER',
  `email`         VARCHAR(255) DEFAULT NULL,
  `phone`         VARCHAR(20) DEFAULT NULL,
  `invited_by`    BIGINT UNSIGNED NOT NULL,
  `status`        ENUM('PENDING','ACCEPTED','REVOKED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  `max_uses`      INT UNSIGNED NOT NULL DEFAULT 1,
  `uses`          INT UNSIGNED NOT NULL DEFAULT 0,
  `expires_at`    DATETIME NOT NULL,
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_invite_token` (`token`),
  KEY `idx_invite_family_status` (`family_id`,`status`),
  CONSTRAINT `fk_invite_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_invite_creator` FOREIGN KEY (`invited_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `devices` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`       BIGINT UNSIGNED NOT NULL,
  `platform`      ENUM('android','ios','web') NOT NULL DEFAULT 'android',
  `fcm_token`     VARCHAR(512) NOT NULL,
  `device_name`   VARCHAR(120) DEFAULT NULL,
  `app_version`   VARCHAR(32) DEFAULT NULL,
  `last_seen_at`  DATETIME DEFAULT NULL,
  `status`        ENUM('active','invalid') NOT NULL DEFAULT 'active',
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_device_fcm` (`fcm_token`),
  KEY `idx_device_user` (`user_id`),
  CONSTRAINT `fk_device_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `refresh_tokens` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`       BIGINT UNSIGNED NOT NULL,
  `token_hash`    VARCHAR(128) NOT NULL,
  `device_id`     BIGINT UNSIGNED DEFAULT NULL,
  `family_id`     BIGINT UNSIGNED DEFAULT NULL,
  `issued_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`    DATETIME NOT NULL,
  `revoked_at`    DATETIME DEFAULT NULL,
  `replaced_by`   BIGINT UNSIGNED DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rt_hash` (`token_hash`),
  KEY `idx_rt_user` (`user_id`,`expires_at`),
  CONSTRAINT `fk_rt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ============================================================
-- 2. MEDICINE
-- ============================================================

CREATE TABLE IF NOT EXISTS `medicines` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`     BIGINT UNSIGNED NOT NULL,
  `senior_user_id` BIGINT UNSIGNED DEFAULT NULL,
  `name`          VARCHAR(160) NOT NULL,
  `dosage`        VARCHAR(120) DEFAULT NULL,
  `instructions`  VARCHAR(500) DEFAULT NULL,
  `food_note`     ENUM('BEFORE_FOOD','AFTER_FOOD','WITH_FOOD','ANY') DEFAULT NULL,
  `doctor_name`   VARCHAR(120) DEFAULT NULL,
  `image_url`     VARCHAR(500) DEFAULT NULL,
  `start_date`    DATE DEFAULT NULL,
  `end_date`      DATE DEFAULT NULL,
  `notes`         VARCHAR(1000) DEFAULT NULL,
  `status`        ENUM('ACTIVE','PAUSED','ENDED') NOT NULL DEFAULT 'ACTIVE',
  `created_by`    BIGINT UNSIGNED NOT NULL,
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_med_family_status` (`family_id`,`status`),
  KEY `idx_med_senior` (`senior_user_id`),
  CONSTRAINT `fk_med_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_med_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `medicine_schedules` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `medicine_id`   BIGINT UNSIGNED NOT NULL,
  `label`         VARCHAR(60) DEFAULT NULL,
  `time_of_day`   TIME NOT NULL,
  `recurrence`    ENUM('DAILY','WEEKDAYS','CUSTOM') NOT NULL DEFAULT 'DAILY',
  `weekdays_json` JSON DEFAULT NULL,          -- e.g. [1,2,3,4,5] (1=Mon .. 7=Sun)
  `start_date`    DATE NOT NULL,
  `end_date`      DATE DEFAULT NULL,
  `status`        ENUM('ACTIVE','PAUSED') NOT NULL DEFAULT 'ACTIVE',
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sched_med` (`medicine_id`,`status`),
  CONSTRAINT `fk_sched_med` FOREIGN KEY (`medicine_id`) REFERENCES `medicines` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- One occurrence per schedule + scheduled time (duplicate prevention)
CREATE TABLE IF NOT EXISTS `schedule_occurrences` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `schedule_id`    BIGINT UNSIGNED NOT NULL,
  `medicine_id`    BIGINT UNSIGNED NOT NULL,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `scheduled_at`   DATETIME NOT NULL,          -- UTC
  `status`         ENUM('SCHEDULED','NOTIFIED','CONFIRMED','MISSED','CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
  `confirmed_by`   BIGINT UNSIGNED DEFAULT NULL,
  `confirmed_at`   DATETIME DEFAULT NULL,
  `generated_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_occurrence` (`schedule_id`,`scheduled_at`),
  KEY `idx_occ_family_time` (`family_id`,`scheduled_at`),
  KEY `idx_occ_med_status` (`medicine_id`,`status`),
  CONSTRAINT `fk_occ_sched` FOREIGN KEY (`schedule_id`) REFERENCES `medicine_schedules` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_occ_med` FOREIGN KEY (`medicine_id`) REFERENCES `medicines` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_occ_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `medicine_logs` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `occurrence_id`  BIGINT UNSIGNED DEFAULT NULL,
  `medicine_id`    BIGINT UNSIGNED NOT NULL,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `member_id`      BIGINT UNSIGNED NOT NULL,
  `status`         ENUM('TAKEN','SKIPPED','MISSED') NOT NULL,
  `note`           VARCHAR(500) DEFAULT NULL,
  `logged_at`      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_log_med_time` (`medicine_id`,`logged_at`),
  KEY `idx_log_family_time` (`family_id`,`logged_at`),
  CONSTRAINT `fk_log_med` FOREIGN KEY (`medicine_id`) REFERENCES `medicines` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_log_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_log_member` FOREIGN KEY (`member_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `medicine_inventory` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`        BIGINT UNSIGNED NOT NULL,
  `medicine_id`      BIGINT UNSIGNED DEFAULT NULL,
  `name`             VARCHAR(160) NOT NULL,
  `quantity`         DECIMAL(12,2) NOT NULL DEFAULT 0,
  `unit`             VARCHAR(30) NOT NULL DEFAULT 'tablets',
  `refill_threshold` DECIMAL(12,2) NOT NULL DEFAULT 10,
  `expiry_date`      DATE DEFAULT NULL,
  `notes`            VARCHAR(500) DEFAULT NULL,
  `updated_at`       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_inv_family` (`family_id`),
  CONSTRAINT `fk_inv_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_inv_med` FOREIGN KEY (`medicine_id`) REFERENCES `medicines` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `medicine_purchases` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `medicine_id`  BIGINT UNSIGNED DEFAULT NULL,
  `inventory_id` BIGINT UNSIGNED DEFAULT NULL,
  `quantity`     DECIMAL(12,2) NOT NULL,
  `unit_price`   DECIMAL(12,2) DEFAULT NULL,
  `total_amount` DECIMAL(12,2) DEFAULT NULL,
  `purchased_on` DATE NOT NULL,
  `pharmacy`     VARCHAR(160) DEFAULT NULL,
  `notes`        VARCHAR(500) DEFAULT NULL,
  `created_by`   BIGINT UNSIGNED NOT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_pur_family_date` (`family_id`,`purchased_on`),
  CONSTRAINT `fk_pur_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ============================================================
-- 3. ALERTS (critical shared family alert engine)
-- ============================================================

CREATE TABLE IF NOT EXISTS `family_alerts` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`         BIGINT UNSIGNED NOT NULL,
  `occurrence_id`     BIGINT UNSIGNED NOT NULL,
  `medicine_id`       BIGINT UNSIGNED NOT NULL,
  `type`              ENUM('MEDICINE','CHECKIN_OVERDUE','SOS','APPOINTMENT') NOT NULL DEFAULT 'MEDICINE',
  `status`            ENUM('PENDING','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED','MEDICINE_CONFIRMED','UNCONFIRMED','ESCALATED','CANCELLED','RESOLVED')
                      NOT NULL DEFAULT 'PENDING',
  `escalation_level`  INT UNSIGNED NOT NULL DEFAULT 0,
  `scheduled_at`      DATETIME NOT NULL,
  `escalated_at`      DATETIME DEFAULT NULL,
  `deadline_at`       DATETIME DEFAULT NULL,
  `resolved_at`       DATETIME DEFAULT NULL,
  `created_at`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_alert_occurrence` (`occurrence_id`),      -- one alert per occurrence
  KEY `idx_alert_family_status` (`family_id`,`status`),
  KEY `idx_alert_scheduled` (`scheduled_at`,`status`),
  CONSTRAINT `fk_alert_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_alert_occ` FOREIGN KEY (`occurrence_id`) REFERENCES `schedule_occurrences` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_alert_med` FOREIGN KEY (`medicine_id`) REFERENCES `medicines` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `alert_events` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `alert_id`     BIGINT UNSIGNED NOT NULL,
  `actor_id`     BIGINT UNSIGNED DEFAULT NULL,
  `event_type`   VARCHAR(60) NOT NULL,     -- CREATED, ACCEPTED, CALL_MADE, CONFIRMED, ESCALATED...
  `from_status`  VARCHAR(40) DEFAULT NULL,
  `to_status`    VARCHAR(40) DEFAULT NULL,
  `metadata_json` JSON DEFAULT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ae_alert` (`alert_id`,`created_at`),
  CONSTRAINT `fk_ae_alert` FOREIGN KEY (`alert_id`) REFERENCES `family_alerts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ae_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

-- One successful acceptance per alert
CREATE TABLE IF NOT EXISTS `alert_acceptances` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `alert_id`     BIGINT UNSIGNED NOT NULL,
  `member_id`    BIGINT UNSIGNED NOT NULL,
  `accepted_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_acceptance_alert` (`alert_id`),          -- atomic single-accepter guarantee
  KEY `idx_acc_member` (`member_id`),
  CONSTRAINT `fk_acc_alert` FOREIGN KEY (`alert_id`) REFERENCES `family_alerts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_acc_member` FOREIGN KEY (`member_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `call_updates` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `alert_id`     BIGINT UNSIGNED NOT NULL,
  `family_id`    BIGINT UNSIGNED DEFAULT NULL,
  `member_id`    BIGINT UNSIGNED NOT NULL,
  `call_outcome` ENUM('ANSWERED','NO_ANSWER','UNABLE_TO_CALL','FOLLOW_UP_REQUIRED') DEFAULT NULL,
  `response_category` VARCHAR(40) DEFAULT NULL,
  `outcome`      ENUM('ANSWERED','NO_ANSWER','UNABLE_TO_CALL','FOLLOW_UP_REQUIRED') NOT NULL,
  `note`         VARCHAR(500) DEFAULT NULL,
  `notes`        VARCHAR(1000) DEFAULT NULL,
  `attempted_at` DATETIME DEFAULT NULL,
  `submitted_at` DATETIME DEFAULT NULL,
  `submitted_by` BIGINT UNSIGNED DEFAULT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `called_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_call_alert` (`alert_id`,`submitted_at`),
  CONSTRAINT `fk_call_alert` FOREIGN KEY (`alert_id`) REFERENCES `family_alerts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_call_member` FOREIGN KEY (`member_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `evidence_files` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `alert_id`     BIGINT UNSIGNED NOT NULL,
  `call_update_id` BIGINT UNSIGNED DEFAULT NULL,
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `uploaded_by`  BIGINT UNSIGNED NOT NULL,
  `file_name`    VARCHAR(255) NOT NULL,
  `storage_key`  VARCHAR(500) NOT NULL,
  `mime_type`    VARCHAR(120) DEFAULT NULL,
  `file_size`    BIGINT UNSIGNED DEFAULT NULL,
  `content_type` VARCHAR(120) DEFAULT NULL,
  `size_bytes`   BIGINT UNSIGNED DEFAULT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ev_alert` (`alert_id`),
  KEY `idx_evidence_call` (`call_update_id`),
  CONSTRAINT `fk_ev_alert` FOREIGN KEY (`alert_id`) REFERENCES `family_alerts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `notification_outbox` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED DEFAULT NULL,
  `user_id`        BIGINT UNSIGNED DEFAULT NULL,
  `device_id`      BIGINT UNSIGNED DEFAULT NULL,
  `alert_id`       BIGINT UNSIGNED DEFAULT NULL,
  `kind`           VARCHAR(60) NOT NULL,
  `title`          VARCHAR(200) NOT NULL,
  `body`           VARCHAR(1000) NOT NULL,
  `payload_json`   JSON DEFAULT NULL,
  `status`         ENUM('PENDING','SENDING','SENT','FAILED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  `attempts`       INT UNSIGNED NOT NULL DEFAULT 0,
  `max_attempts`   INT UNSIGNED NOT NULL DEFAULT 5,
  `next_attempt_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `idempotency_key` VARCHAR(128) NOT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at`        DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_outbox_idem` (`idempotency_key`),
  KEY `idx_outbox_poll` (`status`,`next_attempt_at`),
  CONSTRAINT `fk_outbox_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_outbox_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `notification_deliveries` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `outbox_id`      BIGINT UNSIGNED NOT NULL,
  `device_id`      BIGINT UNSIGNED DEFAULT NULL,
  `provider`       VARCHAR(30) NOT NULL DEFAULT 'FCM',
  `provider_msg_id` VARCHAR(255) DEFAULT NULL,
  `status`         ENUM('DELIVERED','FAILED','DROPPED') NOT NULL,
  `error_code`     VARCHAR(60) DEFAULT NULL,
  `error_message`  VARCHAR(500) DEFAULT NULL,
  `attempt`        INT UNSIGNED NOT NULL DEFAULT 1,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_nd_outbox` (`outbox_id`),
  CONSTRAINT `fk_nd_outbox` FOREIGN KEY (`outbox_id`) REFERENCES `notification_outbox` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_nd_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ============================================================
-- 4. OTHER MODULES
-- ============================================================

CREATE TABLE IF NOT EXISTS `check_ins` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `user_id`        BIGINT UNSIGNED NOT NULL,
  `period`         ENUM('MORNING','AFTERNOON','NIGHT') NOT NULL,
  `expected_at`    DATETIME NOT NULL,
  `response`       ENUM('FINE','NEEDS_HELP') DEFAULT NULL,
  `note`           VARCHAR(500) DEFAULT NULL,
  `status`         ENUM('EXPECTED','SUBMITTED','OVERDUE') NOT NULL DEFAULT 'EXPECTED',
  `responded_at`   DATETIME DEFAULT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_checkin` (`family_id`,`user_id`,`expected_at`),
  KEY `idx_ci_family_time` (`family_id`,`expected_at`),
  CONSTRAINT `fk_ci_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ci_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `emergency_contacts` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `name`         VARCHAR(120) NOT NULL,
  `phone`        VARCHAR(20) NOT NULL,
  `relation`     VARCHAR(60) DEFAULT NULL,
  `is_primary`   TINYINT(1) NOT NULL DEFAULT 0,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ec_family` (`family_id`),
  CONSTRAINT `fk_ec_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `emergency_events` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `user_id`        BIGINT UNSIGNED NOT NULL,
  `type`           ENUM('SOS','FALL','MEDICAL','OTHER') NOT NULL DEFAULT 'SOS',
  `status`         ENUM('ACTIVE','ACKNOWLEDGED','RESOLVED','FALSE_ALARM') NOT NULL DEFAULT 'ACTIVE',
  `message`        VARCHAR(500) DEFAULT NULL,
  `latitude`       DECIMAL(10,7) DEFAULT NULL,
  `longitude`      DECIMAL(10,7) DEFAULT NULL,
  `location_shared` TINYINT(1) NOT NULL DEFAULT 0,
  `location_address` VARCHAR(255) DEFAULT NULL,
  `location_updated_at` DATETIME(6) DEFAULT NULL,
  `ack_by`         BIGINT UNSIGNED DEFAULT NULL,
  `ack_at`         DATETIME DEFAULT NULL,
  `resolved_at`    DATETIME DEFAULT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ee_family_status` (`family_id`,`status`),
  CONSTRAINT `fk_ee_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ee_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `doctors` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `name`           VARCHAR(120) NOT NULL,
  `specialty`      VARCHAR(120) DEFAULT NULL,
  `hospital`       VARCHAR(160) DEFAULT NULL,
  `phone`          VARCHAR(20) DEFAULT NULL,
  `email`          VARCHAR(255) DEFAULT NULL,
  `doctor_user_id` BIGINT UNSIGNED DEFAULT NULL,
  `notes`          VARCHAR(500) DEFAULT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_doc_family` (`family_id`),
  KEY `idx_doc_user` (`doctor_user_id`),
  CONSTRAINT `fk_doc_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `appointments` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`         BIGINT UNSIGNED NOT NULL,
  `doctor_id`         BIGINT UNSIGNED DEFAULT NULL,
  `doctor_name`       VARCHAR(120) DEFAULT NULL,
  `hospital`          VARCHAR(160) DEFAULT NULL,
  `appointment_at`    DATETIME NOT NULL,
  `reason`            VARCHAR(300) DEFAULT NULL,
  `notes`             VARCHAR(500) DEFAULT NULL,
  `status`            ENUM('SCHEDULED','COMPLETED','CANCELLED','MISSED') NOT NULL DEFAULT 'SCHEDULED',
  `remind_before_min` INT UNSIGNED NOT NULL DEFAULT 60,
  `early_notified_at` DATETIME DEFAULT NULL,
  `due_notified_at`   DATETIME DEFAULT NULL,
  `created_by`        BIGINT UNSIGNED NOT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_appt_family_time` (`family_id`,`appointment_at`),
  CONSTRAINT `fk_appt_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_appt_doctor` FOREIGN KEY (`doctor_id`) REFERENCES `doctors` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `care_tasks` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `title`          VARCHAR(200) NOT NULL,
  `description`    VARCHAR(1000) DEFAULT NULL,
  `assigned_to`    BIGINT UNSIGNED DEFAULT NULL,
  `due_at`         DATETIME DEFAULT NULL,
  `priority`       ENUM('LOW','MEDIUM','HIGH','URGENT') NOT NULL DEFAULT 'MEDIUM',
  `status`         ENUM('TODO','IN_PROGRESS','COMPLETED','CANCELLED') NOT NULL DEFAULT 'TODO',
  `created_by`     BIGINT UNSIGNED NOT NULL,
  `completed_at`   DATETIME DEFAULT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_task_family_status` (`family_id`,`status`),
  KEY `idx_task_assigned` (`assigned_to`,`status`),
  CONSTRAINT `fk_task_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_task_assignee` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `task_assignments` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `task_id`    BIGINT UNSIGNED NOT NULL,
  `member_id`  BIGINT UNSIGNED NOT NULL,
  `assigned_by` BIGINT UNSIGNED NOT NULL,
  `assigned_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_task_member` (`task_id`,`member_id`),
  CONSTRAINT `fk_ta_task` FOREIGN KEY (`task_id`) REFERENCES `care_tasks` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ta_member` FOREIGN KEY (`member_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `health_records` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `user_id`        BIGINT UNSIGNED NOT NULL,      -- the person the record belongs to
  `recorded_by`    BIGINT UNSIGNED NOT NULL,
  `kind`           VARCHAR(80) NOT NULL DEFAULT 'OTHER',
  `value_num1`     DECIMAL(10,2) DEFAULT NULL,    -- systolic / primary
  `value_num2`     DECIMAL(10,2) DEFAULT NULL,    -- diastolic / secondary
  `unit`           VARCHAR(30) DEFAULT NULL,
  `note`           VARCHAR(500) DEFAULT NULL,
  `measured_at`    DATETIME NOT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_hr_family_time` (`family_id`,`measured_at`),
  KEY `idx_hr_user_kind` (`user_id`,`kind`,`measured_at`),
  CONSTRAINT `fk_hr_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_hr_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `care_expenses` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `category`     VARCHAR(80) NOT NULL DEFAULT 'OTHER',
  `amount`       DECIMAL(12,2) NOT NULL,
  `currency`     CHAR(3) NOT NULL DEFAULT 'INR',
  `spent_on`     DATE NOT NULL,
  `paid_by`      BIGINT UNSIGNED NOT NULL,
  `description`  VARCHAR(300) DEFAULT NULL,
  `notes`        VARCHAR(500) DEFAULT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_exp_family_date` (`family_id`,`spent_on`),
  CONSTRAINT `fk_exp_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_exp_payer` FOREIGN KEY (`paid_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `care_shifts` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `member_id`      BIGINT UNSIGNED NOT NULL,
  `starts_at`      DATETIME NOT NULL,
  `ends_at`        DATETIME NOT NULL,
  `notes`          VARCHAR(500) DEFAULT NULL,
  `status`         ENUM('SCHEDULED','ACTIVE','COMPLETED','SWAPPED','CANCELLED') NOT NULL DEFAULT 'SCHEDULED',
  `created_by`     BIGINT UNSIGNED NOT NULL,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY idx_shift_family_time (`family_id`,`starts_at`),
  CONSTRAINT `fk_shift_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_shift_member` FOREIGN KEY (`member_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `shift_handover` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `shift_id`     BIGINT UNSIGNED NOT NULL,
  `from_member`  BIGINT UNSIGNED NOT NULL,
  `to_member`    BIGINT UNSIGNED NOT NULL,
  `notes`        VARCHAR(1000) NOT NULL,
  `handed_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_sh_shift` (`shift_id`),
  CONSTRAINT `fk_sh_shift` FOREIGN KEY (`shift_id`) REFERENCES `care_shifts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `medical_documents` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `uploaded_by`    BIGINT UNSIGNED NOT NULL,
  `title`          VARCHAR(200) NOT NULL,
  `category`       VARCHAR(80) NOT NULL DEFAULT 'OTHER',
  `file_name`      VARCHAR(255) NOT NULL,
  `storage_key`    VARCHAR(500) NOT NULL,
  `content_type`   VARCHAR(120) DEFAULT NULL,
  `size_bytes`     BIGINT UNSIGNED DEFAULT NULL,
  `is_revoked`     TINYINT(1) NOT NULL DEFAULT 0,
  `created_at`     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_doc_family` (`family_id`,`category`),
  CONSTRAINT `fk_md_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_md_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `document_permissions` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `document_id` BIGINT UNSIGNED NOT NULL,
  `user_id`     BIGINT UNSIGNED NOT NULL,
  `can_edit`    TINYINT(1) NOT NULL DEFAULT 0,
  `granted_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_doc_user` (`document_id`,`user_id`),
  CONSTRAINT `fk_dp_doc` FOREIGN KEY (`document_id`) REFERENCES `medical_documents` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_dp_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`     BIGINT UNSIGNED DEFAULT NULL,
  `actor_id`      BIGINT UNSIGNED DEFAULT NULL,
  `action`        VARCHAR(80) NOT NULL,
  `entity_type`   VARCHAR(60) NOT NULL,
  `entity_id`     BIGINT UNSIGNED DEFAULT NULL,
  `before_json`   JSON DEFAULT NULL,
  `after_json`    JSON DEFAULT NULL,
  `ip_address`    VARCHAR(45) DEFAULT NULL,
  `created_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_family_time` (`family_id`,`created_at`),
  KEY `idx_audit_entity` (`entity_type`,`entity_id`),
  CONSTRAINT `fk_audit_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_audit_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

-- ============================================================
-- VIEWS: convenient read models
-- ============================================================

CREATE OR REPLACE VIEW `v_family_members_active` AS
SELECT fm.id, fm.family_id, fm.user_id, fm.role, fm.joined_at,
       u.email, u.phone, u.timezone, p.full_name, p.avatar_url
FROM family_members fm
JOIN users u ON u.id = fm.user_id
LEFT JOIN user_profiles p ON p.user_id = u.id
WHERE fm.status = 'ACTIVE';

CREATE OR REPLACE VIEW `v_active_alerts` AS
SELECT a.*, f.name AS family_name,
       occ.status AS occurrence_status
FROM family_alerts a
JOIN families f ON f.id = a.family_id
JOIN schedule_occurrences occ ON occ.id = a.occurrence_id
WHERE a.status IN ('PENDING','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED','ESCALATED');

-- ============================================================
-- 8. REAL-TIME FAMILY CHAT & IN-APP AUDIO/VIDEO CALLS
-- ============================================================

CREATE TABLE IF NOT EXISTS `chat_messages` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `sender_id`    BIGINT UNSIGNED NOT NULL,
  `recipient_id` BIGINT UNSIGNED DEFAULT NULL,
  `kind`         ENUM('TEXT','IMAGE','VIDEO','AUDIO','DOCUMENT','CALL') NOT NULL DEFAULT 'TEXT',
  `body`         VARCHAR(2000) DEFAULT NULL,
  `media_key`    VARCHAR(255) DEFAULT NULL,
  `media_name`   VARCHAR(255) DEFAULT NULL,
  `media_mime`   VARCHAR(120) DEFAULT NULL,
  `media_size`   BIGINT UNSIGNED DEFAULT NULL,
  `duration_sec` INT UNSIGNED DEFAULT NULL,
  `created_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_chat_family_id` (`family_id`, `id`),
  KEY `idx_chat_dm` (`family_id`, `sender_id`, `recipient_id`, `id`),
  CONSTRAINT `fk_chat_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_chat_sender` FOREIGN KEY (`sender_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `chat_reads` (
  `family_id`    BIGINT UNSIGNED NOT NULL,
  `user_id`      BIGINT UNSIGNED NOT NULL,
  `peer_id`      BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `last_read_id` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `updated_at`   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`family_id`, `user_id`, `peer_id`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `chat_calls` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`   BIGINT UNSIGNED NOT NULL,
  `caller_id`   BIGINT UNSIGNED NOT NULL,
  `callee_id`   BIGINT UNSIGNED DEFAULT NULL,
  `call_type`   ENUM('VIDEO','AUDIO') NOT NULL DEFAULT 'VIDEO',
  `status`      ENUM('RINGING','ACTIVE','ENDED','DECLINED','MISSED') NOT NULL DEFAULT 'RINGING',
  `started_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `answered_at` DATETIME DEFAULT NULL,
  `ended_at`    DATETIME DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_call_family` (`family_id`, `status`),
  CONSTRAINT `fk_call_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_call_caller` FOREIGN KEY (`caller_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `user_presence` (
  `user_id`      BIGINT UNSIGNED NOT NULL,
  `is_online`    TINYINT(1) NOT NULL DEFAULT 0,
  `online_since` DATETIME DEFAULT NULL,
  `last_seen_at` DATETIME DEFAULT NULL,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_pres_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `device_reminder_tokens` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`         BIGINT UNSIGNED NOT NULL,
  `family_id`       BIGINT UNSIGNED DEFAULT NULL,
  `client_key`      VARCHAR(120) NOT NULL,
  `token_hash`      VARCHAR(128) NOT NULL,
  `platform`        ENUM('android','ios','web') NOT NULL DEFAULT 'android',
  `device_name`     VARCHAR(120) DEFAULT NULL,
  `expo_push_token` VARCHAR(512) DEFAULT NULL,
  `enabled`         TINYINT(1) NOT NULL DEFAULT 1,
  `last_event_id`   BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `last_seen_at`    DATETIME DEFAULT NULL,
  `created_at`      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_drt_client_key` (`client_key`),
  UNIQUE KEY `uq_drt_token_hash` (`token_hash`),
  KEY `idx_drt_user` (`user_id`),
  KEY `idx_drt_family` (`family_id`),
  CONSTRAINT `fk_drt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `device_reminder_events` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`      BIGINT UNSIGNED NOT NULL,
  `doctor_user_id` BIGINT UNSIGNED DEFAULT NULL,
  `event_type`     VARCHAR(48) NOT NULL,
  `occurrence_id`  BIGINT UNSIGNED DEFAULT NULL,
  `appointment_id` BIGINT UNSIGNED DEFAULT NULL,
  `emergency_id`   BIGINT UNSIGNED DEFAULT NULL,
  `payload_json`   JSON NOT NULL,
  `created_at`     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  KEY `idx_dre_family_id` (`family_id`, `id`),
  KEY `idx_dre_doctor_id` (`doctor_user_id`, `id`),
  KEY `idx_dre_created` (`created_at`),
  CONSTRAINT `fk_dre_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `device_reminder_acks` (
  `device_token_id` BIGINT UNSIGNED NOT NULL,
  `event_id`        BIGINT UNSIGNED NOT NULL,
  `acked_at`        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`device_token_id`, `event_id`),
  CONSTRAINT `fk_dra_device` FOREIGN KEY (`device_token_id`) REFERENCES `device_reminder_tokens` (id) ON DELETE CASCADE,
  CONSTRAINT `fk_dra_event` FOREIGN KEY (`event_id`) REFERENCES `device_reminder_events` (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ============================================================
-- 9. SUBSCRIPTION PLANS, RAZORPAY BILLING, ADMIN & FEEDBACK
-- ============================================================

CREATE TABLE IF NOT EXISTS `subscription_plans` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `code`               VARCHAR(40) NOT NULL,
  `name`               VARCHAR(100) NOT NULL,
  `description`        VARCHAR(300) DEFAULT NULL,
  `duration_days`      INT UNSIGNED NOT NULL,
  `price_inr`          DECIMAL(10,2) NOT NULL,
  `original_price_inr` DECIMAL(10,2) DEFAULT NULL,
  `offer_label`        VARCHAR(80) DEFAULT NULL,
  `is_active`          TINYINT(1) NOT NULL DEFAULT 1,
  `sort_order`         INT NOT NULL DEFAULT 0,
  `created_at`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_plan_code` (`code`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `app_settings` (
  `setting_key` VARCHAR(64) NOT NULL,
  `setting_val` TEXT NOT NULL,
  `updated_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `family_subscriptions` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`           BIGINT UNSIGNED NOT NULL,
  `plan_id`             BIGINT UNSIGNED DEFAULT NULL,
  `plan_code`           VARCHAR(40) NOT NULL,
  `plan_name`           VARCHAR(100) NOT NULL,
  `paid_by_user_id`     BIGINT UNSIGNED DEFAULT NULL,
  `amount_inr`          DECIMAL(10,2) NOT NULL DEFAULT 0,
  `duration_days`       INT UNSIGNED NOT NULL,
  `status`              ENUM('ACTIVE','EXPIRED','CANCELLED','GRANTED') NOT NULL DEFAULT 'ACTIVE',
  `starts_at`           DATETIME NOT NULL,
  `expires_at`          DATETIME NOT NULL,
  `razorpay_order_id`   VARCHAR(120) DEFAULT NULL,
  `razorpay_payment_id` VARCHAR(120) DEFAULT NULL,
  `notes`               VARCHAR(300) DEFAULT NULL,
  `created_at`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_fsub_family_status` (`family_id`, `status`, `expires_at`),
  CONSTRAINT `fk_fsub_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_fsub_user` FOREIGN KEY (`paid_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `payment_orders` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `family_id`           BIGINT UNSIGNED NOT NULL,
  `user_id`             BIGINT UNSIGNED NOT NULL,
  `plan_id`             BIGINT UNSIGNED NOT NULL,
  `plan_code`           VARCHAR(40) NOT NULL,
  `amount_paise`        BIGINT UNSIGNED NOT NULL,
  `currency`            VARCHAR(10) NOT NULL DEFAULT 'INR',
  `razorpay_order_id`   VARCHAR(120) NOT NULL,
  `razorpay_payment_id` VARCHAR(120) DEFAULT NULL,
  `razorpay_signature`  VARCHAR(255) DEFAULT NULL,
  `status`              ENUM('CREATED','PAID','FAILED') NOT NULL DEFAULT 'CREATED',
  `paid_at`             DATETIME DEFAULT NULL,
  `created_at`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rzp_order` (`razorpay_order_id`),
  KEY `idx_po_family` (`family_id`, `status`),
  CONSTRAINT `fk_po_family` FOREIGN KEY (`family_id`) REFERENCES `families` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_po_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `app_feedback` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `family_id`  BIGINT UNSIGNED DEFAULT NULL,
  `rating`     TINYINT UNSIGNED NOT NULL,
  `category`   VARCHAR(60) NOT NULL DEFAULT 'GENERAL',
  `comment`    VARCHAR(1500) DEFAULT NULL,
  `status`     ENUM('NEW','REVIEWED','RESOLVED') NOT NULL DEFAULT 'NEW',
  `admin_note` VARCHAR(500) DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_feedback_user` (`user_id`),
  CONSTRAINT `fk_fb_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;
