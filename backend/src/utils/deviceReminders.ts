import { createHash, randomBytes } from 'node:crypto';
import { pool } from '../config/db.js';
import { ensureCareModuleSchema } from './careModuleSchema.js';
import { ensureDoctorLinkSchema } from './doctorLink.js';
import { formatTimeLabel, zonedDateTimeToUtc } from './time.js';
import { hashToken } from './tokens.js';

let schemaPromise: Promise<void> | null = null;
let lastPruneMs = 0;

export function formatDevicePhoneCode(clientKey: string): string {
  const digest = createHash('sha256').update(clientKey).digest('hex').slice(0, 8).toUpperCase();
  return `CC-${digest.slice(0, 4)}-${digest.slice(4, 8)}`;
}

export interface ActiveDeviceContext {
  id: number;
  userId: number;
  familyId: number | null;
  familyName: string | null;
  userName: string | null;
  phoneCode: string;
  heartConditionSafe: boolean;
  soundVolume: number;
  lastEventId: number;
  memberFamilyIds: number[];
  doctorFamilyIds: number[];
  allFamilyIds: number[];
}

export interface UpcomingScheduleItem {
  dedupeKey: string;
  kind: 'MEDICINE' | 'APPOINTMENT_DUE' | 'APPOINTMENT_UPCOMING' | 'TASK_DUE';
  familyId: number;
  familyName: string | null;
  occurrenceId?: number;
  appointmentId?: number;
  medicineId?: number;
  taskId?: number;
  triggerAtUtcMs: number;
  scheduledAt: string;
  timeLabel: string;
  title: string;
  body: string;
  spokenText: string;
  payload: Record<string, any>;
}

/**
 * Idempotently ensure tables required for paired-device background & logged-out reminders:
 *  - device_reminder_tokens (SHA-256 hashed read-only reminder device token)
 *  - device_reminder_events (recent due reminders & updates so polling/sleeping phones never miss)
 *  - device_reminder_acks (per-device silence state without spoofing authenticated actions)
 */
export async function ensureDeviceReminderSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await ensureDoctorLinkSchema().catch(() => {});
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS device_reminder_tokens (
          id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          user_id         BIGINT UNSIGNED NOT NULL,
          family_id       BIGINT UNSIGNED DEFAULT NULL,
          client_key      VARCHAR(120) NOT NULL,
          token_hash      VARCHAR(128) NOT NULL,
          platform        ENUM('android','ios','web') NOT NULL DEFAULT 'android',
          device_name     VARCHAR(120) DEFAULT NULL,
          expo_push_token VARCHAR(512) DEFAULT NULL,
          enabled         TINYINT(1) NOT NULL DEFAULT 1,
          last_event_id   BIGINT UNSIGNED NOT NULL DEFAULT 0,
          last_seen_at    DATETIME DEFAULT NULL,
          created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uq_drt_client_key (client_key),
          UNIQUE KEY uq_drt_token_hash (token_hash),
          KEY idx_drt_user (user_id),
          KEY idx_drt_family (family_id),
          CONSTRAINT fk_drt_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        ) ENGINE=InnoDB
      `);
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS device_reminder_events (
          id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          family_id      BIGINT UNSIGNED NOT NULL,
          doctor_user_id BIGINT UNSIGNED DEFAULT NULL,
          target_user_id BIGINT UNSIGNED DEFAULT NULL,
          exclude_user_id BIGINT UNSIGNED DEFAULT NULL,
          event_type     VARCHAR(48) NOT NULL,
          occurrence_id  BIGINT UNSIGNED DEFAULT NULL,
          appointment_id BIGINT UNSIGNED DEFAULT NULL,
          emergency_id   BIGINT UNSIGNED DEFAULT NULL,
          call_id        BIGINT UNSIGNED DEFAULT NULL,
          payload_json   JSON NOT NULL,
          created_at     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
          PRIMARY KEY (id),
          KEY idx_dre_family_id (family_id, id),
          KEY idx_dre_doctor_id (doctor_user_id, id),
          KEY idx_dre_created (created_at),
          CONSTRAINT fk_dre_family FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE
        ) ENGINE=InnoDB
      `);
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS device_reminder_acks (
          device_token_id BIGINT UNSIGNED NOT NULL,
          event_id        BIGINT UNSIGNED NOT NULL,
          acked_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (device_token_id, event_id),
          CONSTRAINT fk_dra_device FOREIGN KEY (device_token_id) REFERENCES device_reminder_tokens (id) ON DELETE CASCADE,
          CONSTRAINT fk_dra_event FOREIGN KEY (event_id) REFERENCES device_reminder_events (id) ON DELETE CASCADE
        ) ENGINE=InnoDB
      `);
      for (const [tableName, col, alterSql] of [
        ['device_reminder_tokens', 'device_name', 'ALTER TABLE device_reminder_tokens ADD COLUMN device_name VARCHAR(120) DEFAULT NULL'],
        ['device_reminder_tokens', 'expo_push_token', 'ALTER TABLE device_reminder_tokens ADD COLUMN expo_push_token VARCHAR(255) DEFAULT NULL'],
        ['device_reminder_tokens', 'enabled', 'ALTER TABLE device_reminder_tokens ADD COLUMN enabled TINYINT(1) NOT NULL DEFAULT 1'],
        ['device_reminder_tokens', 'last_event_id', 'ALTER TABLE device_reminder_tokens ADD COLUMN last_event_id BIGINT UNSIGNED NOT NULL DEFAULT 0'],
        ['device_reminder_tokens', 'last_seen_at', 'ALTER TABLE device_reminder_tokens ADD COLUMN last_seen_at DATETIME DEFAULT NULL'],
        ['device_reminder_events', 'doctor_user_id', 'ALTER TABLE device_reminder_events ADD COLUMN doctor_user_id BIGINT UNSIGNED DEFAULT NULL'],
        ['device_reminder_events', 'target_user_id', 'ALTER TABLE device_reminder_events ADD COLUMN target_user_id BIGINT UNSIGNED DEFAULT NULL'],
        ['device_reminder_events', 'exclude_user_id', 'ALTER TABLE device_reminder_events ADD COLUMN exclude_user_id BIGINT UNSIGNED DEFAULT NULL'],
        ['device_reminder_events', 'emergency_id', 'ALTER TABLE device_reminder_events ADD COLUMN emergency_id BIGINT UNSIGNED DEFAULT NULL'],
        ['device_reminder_events', 'call_id', 'ALTER TABLE device_reminder_events ADD COLUMN call_id BIGINT UNSIGNED DEFAULT NULL'],
      ] as const) {
        try {
          const [cols] = await pool.execute(
            `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
            [tableName, col]
          );
          if (Number((cols as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
            await pool.execute(alterSql);
          }
        } catch {
          /* ignore concurrent alteration */
        }
      }
      for (const [tbl, idxName, idxSql] of [
        ['device_reminder_events', 'idx_dre_poll', 'CREATE INDEX idx_dre_poll ON device_reminder_events (family_id, created_at, id)'],
        ['device_reminder_tokens', 'idx_drt_user_enabled', 'CREATE INDEX idx_drt_user_enabled ON device_reminder_tokens (user_id, enabled)'],
      ] as const) {
        try {
          const [idxs] = await pool.execute(
            `SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
            [tbl, idxName]
          );
          if (Number((idxs as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
            await pool.execute(idxSql);
          }
        } catch {
          /* ignore concurrent index creation */
        }
      }
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

export async function getLatestDeviceEventId(): Promise<number> {
  await ensureDeviceReminderSchema();
  const [rows] = await pool.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM device_reminder_events');
  return Number((rows as Array<{ max_id: number }>)[0]?.max_id ?? 0);
}

async function resolveDefaultFamilyForUser(userId: number, requestedFamilyId?: number | null): Promise<{
  familyId: number | null;
  familyName: string | null;
}> {
  await ensureDoctorLinkSchema().catch(() => {});
  if (requestedFamilyId && requestedFamilyId > 0) {
    const [rows] = await pool.execute(
      `SELECT f.id, f.name
       FROM families f
       WHERE f.id = ?
         AND (
           EXISTS (SELECT 1 FROM family_members fm WHERE fm.family_id = f.id AND fm.user_id = ? AND fm.status = 'ACTIVE')
           OR EXISTS (SELECT 1 FROM doctors d WHERE d.family_id = f.id AND d.doctor_user_id = ?)
         )
       LIMIT 1`,
      [requestedFamilyId, userId, userId]
    );
    const hit = (rows as Array<{ id: number; name: string }>)[0];
    if (hit) return { familyId: Number(hit.id), familyName: hit.name };
  }

  const [fallbackRows] = await pool.execute(
    `SELECT f.id, f.name
     FROM families f
     WHERE EXISTS (SELECT 1 FROM family_members fm WHERE fm.family_id = f.id AND fm.user_id = ? AND fm.status = 'ACTIVE')
        OR EXISTS (SELECT 1 FROM doctors d WHERE d.family_id = f.id AND d.doctor_user_id = ?)
     ORDER BY f.id ASC
     LIMIT 1`,
    [userId, userId]
  );
  const first = (fallbackRows as Array<{ id: number; name: string }>)[0];
  return first ? { familyId: Number(first.id), familyName: first.name } : { familyId: null, familyName: null };
}

export async function pairDeviceReminderToken(params: {
  userId: number;
  familyId?: number | null;
  clientKey: string;
  platform: 'android' | 'ios' | 'web';
  deviceName?: string | null;
  enabled?: boolean;
  expoPushToken?: string | null;
}): Promise<{
  token: string;
  userId: number;
  phoneCode: string;
  enabled: boolean;
  familyId: number | null;
  familyName: string | null;
  userName: string | null;
  heartSafeMode: boolean;
  soundVolume: number;
  latestEventId: number;
}> {
  await Promise.all([ensureDeviceReminderSchema(), ensureCareModuleSchema()]);
  const rawToken = randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const enabled = params.enabled !== false;
  const resolved = await resolveDefaultFamilyForUser(params.userId, params.familyId);
  const latestEventId = await getLatestDeviceEventId();

  await pool.execute(
    `INSERT INTO device_reminder_tokens
       (user_id, family_id, client_key, token_hash, platform, device_name, expo_push_token, enabled, last_event_id, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       user_id = VALUES(user_id),
       family_id = VALUES(family_id),
       token_hash = VALUES(token_hash),
       platform = VALUES(platform),
       device_name = COALESCE(VALUES(device_name), device_name),
       expo_push_token = COALESCE(VALUES(expo_push_token), expo_push_token),
       enabled = VALUES(enabled),
       last_event_id = VALUES(last_event_id),
       last_seen_at = UTC_TIMESTAMP()`,
    [
      params.userId,
      resolved.familyId,
      params.clientKey,
      tokenHash,
      params.platform,
      params.deviceName ?? null,
      params.expoPushToken ?? null,
      enabled ? 1 : 0,
      latestEventId,
    ]
  );

  const [profRows] = await pool.execute(
    'SELECT full_name, heart_condition_safe, sound_volume FROM user_profiles WHERE user_id = ? LIMIT 1',
    [params.userId]
  );
  const prof = (profRows as Array<{
    full_name: string | null;
    heart_condition_safe?: number;
    sound_volume?: number;
  }>)[0];
  const heartSafeMode = Boolean(prof?.heart_condition_safe ?? 0);
  const soundVolume =
    prof?.sound_volume === null || prof?.sound_volume === undefined
      ? heartSafeMode
        ? 0
        : 100
      : Math.max(0, Math.min(100, Number(prof.sound_volume)));

  return {
    token: rawToken,
    userId: params.userId,
    phoneCode: formatDevicePhoneCode(params.clientKey),
    enabled,
    familyId: resolved.familyId,
    familyName: resolved.familyName,
    userName: prof?.full_name ?? null,
    heartSafeMode,
    soundVolume,
    latestEventId,
  };
}

export async function updateDeviceReminderPreference(params: {
  userId: number;
  clientKey: string;
  enabled?: boolean;
  familyId?: number | null;
}): Promise<void> {
  await ensureDeviceReminderSchema();
  const sets: string[] = [];
  const values: any[] = [];
  if (params.enabled !== undefined) {
    sets.push('enabled = ?');
    values.push(params.enabled ? 1 : 0);
  }
  if (params.familyId !== undefined) {
    const resolved = await resolveDefaultFamilyForUser(params.userId, params.familyId);
    sets.push('family_id = ?');
    values.push(resolved.familyId);
  }
  if (sets.length === 0) return;
  values.push(params.clientKey, params.userId);
  await pool.execute(
    `UPDATE device_reminder_tokens SET ${sets.join(', ')}, last_seen_at = UTC_TIMESTAMP()
     WHERE client_key = ? AND user_id = ?`,
    values
  );
}

export async function revokeDeviceReminderByClientKey(userId: number, clientKey: string): Promise<void> {
  await ensureDeviceReminderSchema();
  await pool.execute('DELETE FROM device_reminder_tokens WHERE client_key = ? AND user_id = ?', [clientKey, userId]);
}

export async function revokeDeviceReminderByToken(rawToken: string): Promise<boolean> {
  const clean = rawToken.trim();
  if (clean.length < 32) return false;
  await ensureDeviceReminderSchema();
  const [res] = await pool.execute('DELETE FROM device_reminder_tokens WHERE token_hash = ?', [hashToken(clean)]);
  return Number((res as { affectedRows: number }).affectedRows ?? 0) > 0;
}

export async function findActiveDeviceByToken(rawToken: string): Promise<ActiveDeviceContext | null> {
  const clean = rawToken.trim();
  if (clean.length < 32) return null;
  await Promise.all([ensureDeviceReminderSchema(), ensureCareModuleSchema()]);

  const [rows] = await pool.execute(
    `SELECT d.id, d.user_id, d.family_id, d.client_key, d.last_event_id, d.enabled,
            u.status AS user_status, p.full_name AS user_name,
            p.heart_condition_safe, p.sound_volume, f.name AS family_name
     FROM device_reminder_tokens d
     JOIN users u ON u.id = d.user_id
     LEFT JOIN user_profiles p ON p.user_id = d.user_id
     LEFT JOIN families f ON f.id = d.family_id
     WHERE d.token_hash = ? AND d.enabled = 1 AND u.status = 'active'
     LIMIT 1`,
    [hashToken(clean)]
  );
  const dev = (rows as Record<string, any>[])[0];
  if (!dev) return null;

  const userId = Number(dev.user_id);
  const [memRows] = await pool.execute(
    `SELECT DISTINCT family_id FROM family_members WHERE user_id = ? AND status = 'ACTIVE'`,
    [userId]
  );
  const [docRows] = await pool.execute(
    `SELECT DISTINCT family_id FROM doctors WHERE doctor_user_id = ?`,
    [userId]
  );

  const memberFamilyIds = (memRows as Array<{ family_id: number }>).map((r) => Number(r.family_id));
  const doctorFamilyIds = (docRows as Array<{ family_id: number }>).map((r) => Number(r.family_id));
  const allFamilyIds = Array.from(new Set([...memberFamilyIds, ...doctorFamilyIds]));
  const heartConditionSafe = Boolean(dev.heart_condition_safe ?? 0);
  const soundVolume =
    dev.sound_volume === null || dev.sound_volume === undefined
      ? heartConditionSafe
        ? 0
        : 100
      : Math.max(0, Math.min(100, Number(dev.sound_volume)));

  return {
    id: Number(dev.id),
    userId,
    familyId: dev.family_id ? Number(dev.family_id) : (allFamilyIds[0] ?? null),
    familyName: dev.family_name ? String(dev.family_name) : null,
    userName: dev.user_name ? String(dev.user_name) : null,
    phoneCode: formatDevicePhoneCode(String(dev.client_key ?? dev.id)),
    heartConditionSafe,
    soundVolume,
    lastEventId: Number(dev.last_event_id ?? 0),
    memberFamilyIds,
    doctorFamilyIds,
    allFamilyIds,
  };
}

export function deviceCanReceiveEvent(
  device: ActiveDeviceContext,
  event: {
    familyId: number;
    doctorUserId?: number | null;
    targetUserId?: number | null;
    targetUserIds?: number[];
    excludeUserId?: number | null;
  }
): boolean {
  if (event.excludeUserId != null && Number(event.excludeUserId) === device.userId) {
    return false;
  }
  if (event.targetUserIds && event.targetUserIds.length > 0) {
    return event.targetUserIds.includes(device.userId);
  }
  if (event.targetUserId != null) {
    return Number(event.targetUserId) === device.userId;
  }
  if (device.memberFamilyIds.includes(event.familyId)) return true;
  if (event.doctorUserId != null && Number(event.doctorUserId) === device.userId) return true;
  return false;
}

export async function recordDeviceReminderEvent(params: {
  familyId: number;
  doctorUserId?: number | null;
  targetUserId?: number | null;
  excludeUserId?: number | null;
  eventType: string;
  occurrenceId?: number | null;
  appointmentId?: number | null;
  emergencyId?: number | null;
  callId?: number | null;
  payload: Record<string, any>;
}): Promise<number> {
  await ensureDeviceReminderSchema();
  const [res] = await pool.execute(
    `INSERT INTO device_reminder_events
       (family_id, doctor_user_id, target_user_id, exclude_user_id, event_type, occurrence_id, appointment_id, emergency_id, call_id, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.familyId,
      params.doctorUserId ?? null,
      params.targetUserId ?? null,
      params.excludeUserId ?? null,
      params.eventType,
      params.occurrenceId ?? null,
      params.appointmentId ?? null,
      params.emergencyId ?? null,
      params.callId ?? null,
      JSON.stringify(params.payload),
    ]
  );
  const eventId = Number((res as { insertId: number }).insertId);

  const now = Date.now();
  if (now - lastPruneMs > 10 * 60_000) {
    lastPruneMs = now;
    void pool
      .execute(`DELETE FROM device_reminder_events WHERE created_at < DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 48 HOUR)`)
      .catch(() => {});
  }

  return eventId;
}

export async function pollDeviceReminderEvents(params: {
  device: ActiveDeviceContext;
  afterId: number;
}): Promise<{ latestEventId: number; events: Array<Record<string, any>> }> {
  const { device, afterId } = params;
  await ensureDeviceReminderSchema();

  const globalMax = await getLatestDeviceEventId();
  // Recover automatically if a client holds an older event cursor higher than current DB sequence
  const effectiveAfterId = afterId > globalMax ? 0 : afterId;

  const clauses: string[] = [];
  const sqlParams: any[] = [device.id, effectiveAfterId];

  if (device.memberFamilyIds.length > 0) {
    const placeholders = device.memberFamilyIds.map(() => '?').join(', ');
    clauses.push(`e.family_id IN (${placeholders})`);
    sqlParams.push(...device.memberFamilyIds);
  }
  if (device.doctorFamilyIds.length > 0) {
    clauses.push(`e.doctor_user_id = ?`);
    sqlParams.push(device.userId);
  }
  sqlParams.push(device.userId, device.userId);

  void pool
    .execute('UPDATE device_reminder_tokens SET last_seen_at = UTC_TIMESTAMP() WHERE id = ?', [device.id])
    .catch(() => {});

  if (clauses.length === 0) {
    const latest = await getLatestDeviceEventId();
    return { latestEventId: Math.max(afterId, latest), events: [] };
  }

  const [rows] = await pool.execute(
    `SELECT e.id, e.event_type, e.payload_json,
            occ.status AS occ_status,
            appt.status AS appt_status,
            ee.status AS sos_status,
            cc.status AS call_status
     FROM device_reminder_events e
     LEFT JOIN device_reminder_acks ack ON ack.device_token_id = ? AND ack.event_id = e.id
     LEFT JOIN schedule_occurrences occ ON occ.id = e.occurrence_id
     LEFT JOIN appointments appt ON appt.id = e.appointment_id
     LEFT JOIN emergency_events ee ON ee.id = e.emergency_id
     LEFT JOIN chat_calls cc ON cc.id = e.call_id
     WHERE (
         e.id > ?
         OR (
           e.event_type = 'alert:sos'
           AND ee.status = 'ACTIVE'
           AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE)
         )
         OR (
           e.event_type = 'alert:medicine'
           AND occ.status = 'NOTIFIED'
           AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE)
         )
         OR (
           e.event_type = 'alert:appointment'
           AND appt.status = 'SCHEDULED'
           AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE)
         )
         OR (
           e.event_type = 'call:invite'
           AND cc.status = 'RINGING'
           AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 2 MINUTE)
         )
         OR (
           e.event_type = 'alert:voice_notice'
           AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 5 MINUTE)
         )
       )
       AND ack.event_id IS NULL
       AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 25 MINUTE)
       AND (${clauses.join(' OR ')})
       AND (e.target_user_id IS NULL OR e.target_user_id = ?)
       AND (e.exclude_user_id IS NULL OR e.exclude_user_id != ?)
     ORDER BY e.id ASC
     LIMIT 40`,
    sqlParams
  );

  let latestEventId = effectiveAfterId;
  const events: Array<Record<string, any>> = [];

  for (const raw of rows as Record<string, any>[]) {
    const eid = Number(raw.id);
    if (eid > latestEventId) latestEventId = eid;

    // Skip stale alarms or calls that have already been resolved/confirmed/answered/ended since emission
    if (raw.event_type === 'alert:medicine' && (raw.occ_status === 'CONFIRMED' || raw.occ_status === 'MISSED' || raw.occ_status === 'CANCELLED')) {
      continue;
    }
    if (raw.event_type === 'alert:appointment' && (raw.appt_status === 'COMPLETED' || raw.appt_status === 'CANCELLED' || raw.appt_status === 'MISSED')) {
      continue;
    }
    if ((raw.event_type === 'alert:sos' || raw.event_type === 'alert:sos:location') && (raw.sos_status === 'RESOLVED' || raw.sos_status === 'FALSE_ALARM')) {
      continue;
    }
    if (raw.event_type === 'call:invite' && raw.call_status && raw.call_status !== 'RINGING') {
      continue;
    }

    let payload: Record<string, any>;
    try {
      payload = typeof raw.payload_json === 'string' ? JSON.parse(raw.payload_json) : (raw.payload_json as Record<string, any>);
    } catch {
      continue;
    }
    events.push({ ...payload, eventId: eid });
  }

  if (latestEventId !== afterId) {
    void pool
      .execute('UPDATE device_reminder_tokens SET last_event_id = ? WHERE id = ?', [
        latestEventId,
        device.id,
      ])
      .catch(() => {});
  }

  return { latestEventId: Math.max(latestEventId, globalMax), events };
}

export async function ackDeviceReminderEvent(deviceId: number, eventId: number): Promise<void> {
  if (!Number.isFinite(eventId) || eventId <= 0) return;
  await ensureDeviceReminderSchema();
  await pool.execute(
    'INSERT IGNORE INTO device_reminder_acks (device_token_id, event_id) VALUES (?, ?)',
    [deviceId, eventId]
  );
}

export async function listUpcomingSchedulesForDevice(device: ActiveDeviceContext): Promise<UpcomingScheduleItem[]> {
  await Promise.all([ensureDeviceReminderSchema(), ensureCareModuleSchema().catch(() => {})]);
  const nowMs = Date.now();
  const minWindowMs = nowMs - 2 * 60_000;
  const maxWindowMs = nowMs + 36 * 3600_000;
  const items: UpcomingScheduleItem[] = [];

  // 1. Upcoming medicine occurrences for active family memberships
  if (device.memberFamilyIds.length > 0) {
    const placeholders = device.memberFamilyIds.map(() => '?').join(', ');
    const [medRows] = await pool.execute(
      `SELECT o.id AS occurrence_id, o.medicine_id, o.family_id,
              DATE_FORMAT(o.scheduled_at, '%Y-%m-%d %H:%i:%s') AS scheduled_at_str,
              m.name AS medicine_name, m.dosage, m.food_note, m.instructions, m.image_url,
              f.name AS family_name, f.timezone AS family_tz,
              sp.full_name AS senior_name,
              fa.id AS alert_id
       FROM schedule_occurrences o
       JOIN medicines m ON m.id = o.medicine_id
       JOIN families f ON f.id = o.family_id
       LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
       LEFT JOIN family_alerts fa ON fa.occurrence_id = o.id
       WHERE o.family_id IN (${placeholders})
         AND o.status = 'SCHEDULED'
         AND m.status = 'ACTIVE'
         AND o.scheduled_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 18 HOUR)
                                AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 42 HOUR)
       ORDER BY o.scheduled_at ASC
       LIMIT 60`,
      device.memberFamilyIds
    );

    for (const raw of medRows as Record<string, any>[]) {
      const scheduledStr = String(raw.scheduled_at_str ?? '');
      if (scheduledStr.length < 19) continue;
      const datePart = scheduledStr.slice(0, 10);
      const timePart = scheduledStr.slice(11, 19);
      const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
      const triggerAtUtcMs = zonedDateTimeToUtc(datePart, timePart, familyTz).getTime();
      if (triggerAtUtcMs < minWindowMs || triggerAtUtcMs > maxWindowMs) continue;

      const occurrenceId = Number(raw.occurrence_id);
      const familyId = Number(raw.family_id);
      const medicineName = String(raw.medicine_name ?? 'Medicine');
      const dosage = raw.dosage ? String(raw.dosage) : null;
      const foodNote = raw.food_note ? String(raw.food_note) : null;
      const instructions = raw.instructions ? String(raw.instructions) : null;
      const imageUrl = raw.image_url ? String(raw.image_url) : null;
      const seniorName = raw.senior_name ? String(raw.senior_name) : null;
      const familyName = raw.family_name ? String(raw.family_name) : null;
      const timeLabel = formatTimeLabel(timePart);
      const alertId = raw.alert_id ? Number(raw.alert_id) : null;

      const spokenParts = [
        `Medicine reminder for ${seniorName ?? 'family member'}.`,
        `Time for ${medicineName}${dosage ? `, ${dosage}` : ''}, scheduled at ${timeLabel}.`,
      ];
      if (instructions) spokenParts.push(instructions);

      items.push({
        dedupeKey: `med:${occurrenceId}`,
        kind: 'MEDICINE',
        familyId,
        familyName,
        occurrenceId,
        medicineId: Number(raw.medicine_id),
        triggerAtUtcMs,
        scheduledAt: scheduledStr,
        timeLabel,
        title: `Medicine Time · ${medicineName}`,
        body: [dosage, timeLabel, seniorName].filter(Boolean).join(' · '),
        spokenText: spokenParts.join(' '),
        payload: {
          type: 'alert:medicine',
          familyId,
          reminder: {
            occurrenceId,
            alertId,
            medicineId: Number(raw.medicine_id),
            familyId,
            medicineName,
            dosage,
            foodNote,
            instructions,
            imageUrl,
            seniorName,
            familyName,
            scheduledAt: scheduledStr,
            timeLabel,
          },
        },
      });
    }
  }

  // 2. Upcoming doctor appointments (both for member families and linked doctor user)
  const apptClauses: string[] = [];
  const apptParams: any[] = [];
  if (device.memberFamilyIds.length > 0) {
    const placeholders = device.memberFamilyIds.map(() => '?').join(', ');
    apptClauses.push(`a.family_id IN (${placeholders})`);
    apptParams.push(...device.memberFamilyIds);
  }
  if (device.doctorFamilyIds.length > 0) {
    apptClauses.push(`d.doctor_user_id = ?`);
    apptParams.push(device.userId);
  }

  if (apptClauses.length > 0) {
    const [apptRows] = await pool.execute(
      `SELECT a.id AS appointment_id, a.family_id, a.doctor_id, a.doctor_name, a.hospital,
              DATE_FORMAT(a.appointment_at, '%Y-%m-%d %H:%i:%s') AS appointment_at_str,
              a.reason, a.remind_before_min, a.early_notified_at, a.due_notified_at,
              f.name AS family_name, f.timezone AS family_tz,
              d.name AS doc_name, d.specialty, d.hospital AS doc_hospital,
              d.phone AS doctor_phone, d.doctor_user_id
       FROM appointments a
       JOIN families f ON f.id = a.family_id
       LEFT JOIN doctors d ON d.id = a.doctor_id
       WHERE a.status = 'SCHEDULED'
         AND (a.due_notified_at IS NULL OR a.early_notified_at IS NULL)
         AND (${apptClauses.join(' OR ')})
         AND a.appointment_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 18 HOUR)
                                  AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 42 HOUR)
       ORDER BY a.appointment_at ASC
       LIMIT 40`,
      apptParams
    );

    for (const raw of apptRows as Record<string, any>[]) {
      const apptStr = String(raw.appointment_at_str ?? '');
      if (apptStr.length < 19) continue;
      const datePart = apptStr.slice(0, 10);
      const timePart = apptStr.slice(11, 19);
      const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
      const apptUtcMs = zonedDateTimeToUtc(datePart, timePart, familyTz).getTime();

      const appointmentId = Number(raw.appointment_id);
      const familyId = Number(raw.family_id);
      const familyName = raw.family_name ? String(raw.family_name) : null;
      const doctorName = String(raw.doc_name ?? raw.doctor_name ?? 'Doctor');
      const doctorPhone = raw.doctor_phone ? String(raw.doctor_phone) : null;
      const doctorUserId = raw.doctor_user_id ? Number(raw.doctor_user_id) : null;
      const specialty = raw.specialty ? String(raw.specialty) : null;
      const hospital = (raw.hospital ?? raw.doc_hospital ?? null) ? String(raw.hospital ?? raw.doc_hospital) : null;
      const reason = raw.reason ? String(raw.reason) : null;
      const timeLabel = formatTimeLabel(timePart);

      const makeApptPayload = (remindKind: 'DUE' | 'UPCOMING') => ({
        type: 'alert:appointment',
        familyId,
        appointment: {
          appointmentId,
          familyId,
          familyName: familyName ?? 'CareCircle Family',
          doctorId: raw.doctor_id ? Number(raw.doctor_id) : null,
          doctorUserId,
          doctorName,
          doctorPhone,
          specialty,
          hospital,
          appointmentAt: apptStr,
          timeLabel,
          reason,
          remindKind,
        },
      });

      if (!raw.due_notified_at && apptUtcMs >= minWindowMs && apptUtcMs <= maxWindowMs) {
        items.push({
          dedupeKey: `appt:${appointmentId}:DUE`,
          kind: 'APPOINTMENT_DUE',
          familyId,
          familyName,
          appointmentId,
          triggerAtUtcMs: apptUtcMs,
          scheduledAt: apptStr,
          timeLabel,
          title: `Appointment Alert · ${doctorName}`,
          body: [timeLabel, hospital, reason].filter(Boolean).join(' · '),
          spokenText: `Appointment alert for ${timeLabel}. Today's appointment with ${doctorName}${reason ? `. ${reason}` : ''}. Please call ${doctorName} now.`,
          payload: makeApptPayload('DUE'),
        });
      }

      const remindBeforeMin = Number(raw.remind_before_min ?? 0);
      if (remindBeforeMin > 0 && !raw.early_notified_at) {
        const earlyUtcMs = apptUtcMs - remindBeforeMin * 60_000;
        if (earlyUtcMs >= minWindowMs && earlyUtcMs <= maxWindowMs) {
          items.push({
            dedupeKey: `appt:${appointmentId}:UPCOMING`,
            kind: 'APPOINTMENT_UPCOMING',
            familyId,
            familyName,
            appointmentId,
            triggerAtUtcMs: earlyUtcMs,
            scheduledAt: apptStr,
            timeLabel,
            title: `Upcoming Appointment · ${doctorName}`,
            body: [timeLabel, hospital, reason].filter(Boolean).join(' · '),
            spokenText: `Upcoming appointment reminder with ${doctorName} at ${timeLabel}${reason ? `. ${reason}` : ''}.`,
            payload: makeApptPayload('UPCOMING'),
          });
        }
      }
    }
  }

  // 3. Upcoming care tasks with due times for active family memberships
  if (device.memberFamilyIds.length > 0) {
    const placeholders = device.memberFamilyIds.map(() => '?').join(', ');
    const [taskRows] = await pool
      .execute(
        `SELECT t.id AS task_id, t.family_id, t.title, t.priority, t.assigned_to,
                DATE_FORMAT(t.due_at, '%Y-%m-%d %H:%i:%s') AS due_at_str,
                f.name AS family_name, f.timezone AS family_tz,
                sp.full_name AS creator_name
         FROM care_tasks t
         JOIN families f ON f.id = t.family_id
         LEFT JOIN user_profiles sp ON sp.user_id = t.created_by
         WHERE t.family_id IN (${placeholders})
           AND t.status IN ('TODO', 'IN_PROGRESS')
           AND t.due_at IS NOT NULL
           AND t.reminded_at IS NULL
           AND (t.assigned_to IS NULL OR t.assigned_to = ?)
           AND t.due_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 18 HOUR)
                            AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 42 HOUR)
         ORDER BY t.due_at ASC
         LIMIT 40`,
        [...device.memberFamilyIds, device.userId]
      )
      .catch(() => [[]] as unknown[]);

    for (const raw of taskRows as Record<string, any>[]) {
      const dueStr = String(raw.due_at_str ?? '');
      if (dueStr.length < 19) continue;
      const datePart = dueStr.slice(0, 10);
      const timePart = dueStr.slice(11, 19);
      const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
      const dueUtcMs = zonedDateTimeToUtc(datePart, timePart, familyTz).getTime();
      if (dueUtcMs < minWindowMs || dueUtcMs > maxWindowMs) continue;

      const taskId = Number(raw.task_id);
      const familyId = Number(raw.family_id);
      const familyName = raw.family_name ? String(raw.family_name) : null;
      const creatorName = String(raw.creator_name ?? 'Family member');
      const title = String(raw.title ?? 'Care task');
      const priority = String(raw.priority ?? 'MEDIUM');
      const timeLabel = formatTimeLabel(timePart);
      const spokenText = raw.assigned_to
        ? `Care task reminder due now at ${timeLabel}. ${title}. Assigned by ${creatorName}.`
        : `Care task reminder due now at ${timeLabel} for ${familyName ?? 'family'}: ${title}.`;

      items.push({
        dedupeKey: `task:${taskId}`,
        kind: 'TASK_DUE',
        familyId,
        familyName,
        taskId,
        triggerAtUtcMs: dueUtcMs,
        scheduledAt: dueStr,
        timeLabel,
        title: `Task Due · ${title}`,
        body: `Due at ${timeLabel} · ${priority}`,
        spokenText,
        payload: {
          type: 'alert:voice_notice',
          familyId,
          noticeKind: 'TASK_DUE',
          taskId,
          title: `Task Due · ${title}`,
          body: `Due at ${timeLabel} · ${priority}`,
          spokenText,
          actorName: creatorName,
          taskTitle: title,
          priority,
          timeLabel,
          route: '/tasks',
        },
      });
    }
  }

  items.sort((a, b) => a.triggerAtUtcMs - b.triggerAtUtcMs);
  return items.slice(0, 60);
}
