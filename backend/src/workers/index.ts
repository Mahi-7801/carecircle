import type mysql from 'mysql2/promise';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { broadcastToFamily, broadcastToPairedDevices, publishReminderEvent } from '../realtime/hub.js';
import { ensureTodayCheckInsForFamily, mapCheckIn } from '../routes/care.js';
import { emitAppointmentChatAlert } from '../routes/chat.js';
import { expireDueSubscriptions } from '../utils/billing.js';
import { ensureCareModuleSchema } from '../utils/careModuleSchema.js';
import { ensureDeviceReminderSchema } from '../utils/deviceReminders.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { formatTimeLabel, tzCalendarParts, utcDateTimeStr, zonedDateTimeToUtc } from '../utils/time.js';

/**
 * Background workers:
 *  1. occurrenceGenerator — idempotently creates schedule_occurrences + one family_alert per occurrence
 *  2. dueMedicineReminderWorker — detects due SCHEDULED occurrences and broadcasts real-time family alerts
 *  3. dueAppointmentReminderWorker — checks appointment times, posts Doctor/Family chat alerts & rings voice alerts
 *  4. outboxSender — delivers pending notification_outbox rows (log adapter in dev, FCM hook for prod)
 *  5. escalator — escalates alerts nobody accepted within the deadline (bounded levels)
 *  6. checkInMonitor — marks overdue check-ins and notifies caregivers
 *
 * All runs are idempotent and safe to restart: DB is the source of truth,
 * unique keys prevent duplicates, outbox uses idempotency_key.
 */

const GENERATOR_INTERVAL_MS = 20_000;
const DUE_REMINDER_INTERVAL_MS = 2_000;
const DUE_REMINDER_WINDOW_MS = 15 * 60_000;
const OUTBOX_INTERVAL_MS = 15_000;
const ESCALATION_INTERVAL_MS = 60_000;
const CHECKIN_INTERVAL_MS = 15_000;
const HORIZON_HOURS = 24; // generate occurrences up to 24h ahead

const LEADER_LOCK_NAME = 'carecircle_workers_leader_v1';
const LEADER_HEARTBEAT_MS = 30_000;
const LEADER_RETRY_MS = 5_000;

let timers: NodeJS.Timeout[] = [];
let leaderTimer: NodeJS.Timeout | null = null;
let leaderConn: mysql.PoolConnection | null = null;
let leaderBusy = false;
let workersStarted = false;
let leaderFailCount = 0;
let lastGenAt: string | null = null;
let lastMedAt: string | null = null;
let lastApptAt: string | null = null;
let lastTaskAt: string | null = null;
let lastCheckInAt: string | null = null;
let lastWorkerError: string | null = null;
let medDueBusy = false;
let apptDueBusy = false;
let taskDueBusy = false;
let outboxBusy = false;

export function getWorkerStats(): {
  started: boolean;
  isLeader: boolean;
  leaderFailCount: number;
  lastGenAt: string | null;
  lastMedAt: string | null;
  lastApptAt: string | null;
  lastTaskAt: string | null;
  lastCheckInAt: string | null;
  lastError: string | null;
} {
  return {
    started: workersStarted,
    isLeader: Boolean(leaderConn),
    leaderFailCount,
    lastGenAt,
    lastMedAt,
    lastApptAt,
    lastTaskAt,
    lastCheckInAt,
    lastError: lastWorkerError,
  };
}

async function runDueMedicineGuard(): Promise<void> {
  if (medDueBusy) return;
  medDueBusy = true;
  try {
    await dueMedicineReminderWorker();
  } finally {
    medDueBusy = false;
  }
}

async function runDueAppointmentGuard(): Promise<void> {
  if (apptDueBusy) return;
  apptDueBusy = true;
  try {
    await dueAppointmentReminderWorker();
  } finally {
    apptDueBusy = false;
  }
}

async function runDueTaskGuard(): Promise<void> {
  if (taskDueBusy) return;
  taskDueBusy = true;
  try {
    await dueTaskReminderWorker();
  } finally {
    taskDueBusy = false;
  }
}

async function runOutboxGuard(): Promise<void> {
  if (outboxBusy) return;
  outboxBusy = true;
  try {
    await outboxSender();
  } finally {
    outboxBusy = false;
  }
}

function clearWorkerLoops(): void {
  timers.forEach(clearInterval);
  timers = [];
  workersStarted = false;
}

function startWorkerLoops(): void {
  if (workersStarted) return;
  workersStarted = true;
  timers.push(setInterval(safeRun(occurrenceGenerator), GENERATOR_INTERVAL_MS));
  timers.push(setInterval(safeRun(runDueMedicineGuard), DUE_REMINDER_INTERVAL_MS));
  timers.push(setInterval(safeRun(runDueAppointmentGuard), DUE_REMINDER_INTERVAL_MS));
  timers.push(setInterval(safeRun(runDueTaskGuard), DUE_REMINDER_INTERVAL_MS));
  timers.push(setInterval(safeRun(runOutboxGuard), OUTBOX_INTERVAL_MS));
  timers.push(setInterval(safeRun(escalator), ESCALATION_INTERVAL_MS));
  timers.push(setInterval(safeRun(checkInMonitor), CHECKIN_INTERVAL_MS));
  timers.push(setInterval(safeRun(subscriptionExpiryMonitor), CHECKIN_INTERVAL_MS));
  // run once shortly after boot (after server is accepting connections)
  setTimeout(safeRun(occurrenceGenerator), 2_000).unref?.();
  setTimeout(safeRun(runDueMedicineGuard), 2_500).unref?.();
  setTimeout(safeRun(runDueAppointmentGuard), 2_500).unref?.();
  setTimeout(safeRun(runDueTaskGuard), 3_000).unref?.();
  console.log(
    '[workers] leader acquired -> started: occurrenceGenerator, dueMedicineReminderWorker (2s), dueAppointmentReminderWorker (2s), dueTaskReminderWorker (2s), outboxSender, escalator, checkInMonitor'
  );
}

async function ensureWorkerLeader(): Promise<void> {
  if (leaderBusy) return;
  leaderBusy = true;
  try {
    if (leaderConn) {
      try {
        await leaderConn.ping();
        leaderFailCount = 0;
        if (!workersStarted) startWorkerLoops();
        return;
      } catch {
        try {
          leaderConn.release();
        } catch {
          /* ignore */
        }
        leaderConn = null;
        clearWorkerLoops();
      }
    }

    const conn = await pool.getConnection();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, 0) AS got', [LEADER_LOCK_NAME]);
      const got = Number((rows as Array<{ got?: number | null }>)[0]?.got ?? 0) === 1;
      if (got) {
        leaderFailCount = 0;
        leaderConn = conn;
        conn.on('error', () => {
          if (leaderConn === conn) {
            leaderConn = null;
            clearWorkerLoops();
          }
        });
        startWorkerLoops();
      } else {
        conn.release();
        leaderFailCount += 1;
        // If another instance/stale proxy socket holds GET_LOCK > 15s (3 retries), fail-safe start idempotent loops anyway
        if (leaderFailCount >= 3) {
          if (!workersStarted) {
            console.warn('[workers] GET_LOCK held across 3 checks; starting idempotent fail-safe worker loops');
            startWorkerLoops();
          }
        } else {
          clearWorkerLoops();
          setTimeout(safeRun(ensureWorkerLeader), LEADER_RETRY_MS).unref?.();
        }
      }
    } catch {
      try {
        conn.release();
      } catch {
        /* ignore */
      }
      leaderFailCount += 1;
      if (leaderFailCount >= 3 && !workersStarted) {
        startWorkerLoops();
      }
    }
  } finally {
    leaderBusy = false;
  }
}

export function startWorkers(): void {
  stopWorkers();
  if (process.env.ENABLE_WORKERS === 'false') {
    console.log('[workers] skipped (ENABLE_WORKERS=false)');
    return;
  }
  leaderTimer = setInterval(safeRun(ensureWorkerLeader), LEADER_HEARTBEAT_MS);
  leaderTimer.unref?.();
  void safeRun(ensureWorkerLeader)();
}

export function stopWorkers(): void {
  if (leaderTimer) {
    clearInterval(leaderTimer);
    leaderTimer = null;
  }
  clearWorkerLoops();
  if (leaderConn) {
    const conn = leaderConn;
    leaderConn = null;
    void conn
      .query('SELECT RELEASE_LOCK(?)', [LEADER_LOCK_NAME])
      .catch(() => {})
      .finally(() => {
        try {
          conn.release();
        } catch {
          /* ignore */
        }
      });
  }
}

/** Trigger immediate occurrence & alert generation (safe to fire-and-forget on schedule edits). */
export async function triggerOccurrenceGeneration(): Promise<void> {
  await occurrenceGenerator();
  await runDueMedicineGuard();
}

/** Trigger an immediate check for due doctor appointments (safe to fire-and-forget on save). */
export async function triggerAppointmentReminderCheck(): Promise<void> {
  await runDueAppointmentGuard();
}

/** Trigger an immediate check for due care tasks (safe to fire-and-forget on save). */
export async function triggerTaskReminderCheck(): Promise<void> {
  await runDueTaskGuard();
}

/** Flush queued chat/call/alert Expo Push deliveries right away instead of waiting for the 15s interval. */
export async function triggerOutboxSend(): Promise<void> {
  await runOutboxGuard();
}

function safeRun(fn: () => Promise<void>) {
  return () => {
    fn().catch((err) => {
      const msg = String(err?.message ?? err);
      lastWorkerError = `${fn.name}: ${msg}`;
      console.error('[worker]', fn.name, msg);
    });
  };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
function utcDateStr(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// ---------------------------------------------------------------------------
// 1. Occurrence + alert generation
// ---------------------------------------------------------------------------
async function occurrenceGenerator(): Promise<void> {
  lastGenAt = new Date().toISOString();
  const now = new Date();
  const horizon = new Date(now.getTime() + HORIZON_HOURS * 3600_000);
  // Widen SQL date range slightly (±1 day) so all time zones near midnight are covered.
  const rangeStart = utcDateStr(new Date(now.getTime() - 24 * 3600_000));
  const rangeEnd = utcDateStr(new Date(horizon.getTime() + 24 * 3600_000));

  // Find active schedules whose window overlaps [now-1h, horizon]
  const [schedules] = await pool.execute(
    `SELECT s.id AS schedule_id, s.medicine_id, s.time_of_day, s.recurrence, s.weekdays_json,
            s.start_date, s.end_date, m.family_id, m.status AS med_status, f.timezone AS family_tz
     FROM medicine_schedules s
     JOIN medicines m ON m.id = s.medicine_id
     JOIN families f ON f.id = m.family_id
     WHERE s.status = 'ACTIVE' AND m.status = 'ACTIVE'
       AND s.start_date <= ?
       AND (s.end_date IS NULL OR s.end_date >= ?)`,
    [rangeEnd, rangeStart]
  );

  let created = 0;
  for (const raw of schedules as Record<string, any>[]) {
    const familyId = Number(raw.family_id);
    const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
    const timeStr = String(raw.time_of_day).slice(0, 8); // HH:MM:SS
    const weekdays: number[] | null = raw.weekdays_json ? JSON.parse(String(raw.weekdays_json)) : null;
    const localNow = tzCalendarParts(now, familyTz);

    // Candidate days: today and tomorrow in family local time
    for (const dayOffset of [0, 1]) {
      const day = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + dayOffset));
      const dateStr = utcDateStr(day);
      const startDateStr = String(raw.start_date ?? '').slice(0, 10);
      const endDateStr = raw.end_date ? String(raw.end_date).slice(0, 10) : null;
      if (dateStr < startDateStr) continue;
      if (endDateStr && dateStr > endDateStr) continue;

      const weekdayIso = day.getUTCDay() === 0 ? 7 : day.getUTCDay(); // 1=Mon..7=Sun
      if (raw.recurrence === 'WEEKDAYS' && weekdayIso > 5) continue;
      if (raw.recurrence === 'CUSTOM' && weekdays && !weekdays.includes(weekdayIso)) continue;

      const scheduledAt = `${dateStr} ${timeStr}`;
      const schedDate = zonedDateTimeToUtc(dateStr, timeStr, familyTz);
      if (schedDate.getTime() < now.getTime() - 3600_000) continue; // don't backfill older than 1h
      if (schedDate.getTime() > horizon.getTime()) continue;
      const deadlineAtUtc = utcDateTimeStr(new Date(schedDate.getTime() + env.escalation.deadlineMin * 60_000));

      // Idempotent: unique key (schedule_id, scheduled_at)
      const [ins] = await pool.execute(
        `INSERT IGNORE INTO schedule_occurrences (schedule_id, medicine_id, family_id, scheduled_at)
         VALUES (?, ?, ?, ?)`,
        [raw.schedule_id, raw.medicine_id, familyId, scheduledAt]
      );
      const inserted = Number((ins as { affectedRows: number }).affectedRows ?? 0);
      if (inserted === 0) continue;
      created++;
      const occurrenceId = Number((ins as { insertId: number }).insertId);
      broadcastToPairedDevices({ familyId, payload: { type: 'schedule:sync', familyId } });
      void broadcastToFamily(familyId, { type: 'schedule:sync', familyId }).catch(() => {});

      // One alert per occurrence (unique on occurrence_id); deadline_at stored in UTC for escalator()
      const [alertIns] = await pool.execute(
        `INSERT IGNORE INTO family_alerts (family_id, occurrence_id, medicine_id, type, status, scheduled_at, deadline_at)
         VALUES (?, ?, ?, 'MEDICINE', 'PENDING', ?, ?)`,
        [familyId, occurrenceId, raw.medicine_id, scheduledAt, deadlineAtUtc]
      );
      const alertInserted = Number((alertIns as { affectedRows: number }).affectedRows ?? 0);
      if (alertInserted === 0) continue;
      const alertId = Number((alertIns as { insertId: number }).insertId);

      // Alert creation event + notification outbox (idempotent)
      await pool.execute(
        `INSERT INTO alert_events (alert_id, event_type, to_status) VALUES (?, 'CREATED', 'PENDING')`,
        [alertId]
      );
      const [medRows] = await pool.execute(
        `SELECT m.name, m.dosage, f.name AS family_name, sp.full_name AS senior_name,
                u.phone AS senior_phone
         FROM medicines m
         JOIN families f ON f.id = m.family_id
         LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
         LEFT JOIN users u ON u.id = m.senior_user_id
         WHERE m.id = ?`,
        [raw.medicine_id]
      );
      const med = (medRows as Record<string, any>[])[0];
      const timeLabel = formatTimeLabel(timeStr);
      // Only enqueue push outbox for current/upcoming occurrences scheduled at `schedDate` (never stale hours-old seeds)
      if (schedDate.getTime() >= now.getTime() - 120_000) {
        const deliverAtStr = utcDateTimeStr(schedDate.getTime() > now.getTime() ? schedDate : now);
        await pool.execute(
          `INSERT IGNORE INTO notification_outbox (family_id, alert_id, kind, title, body, payload_json, next_attempt_at, idempotency_key)
           VALUES (?, ?, 'MEDICINE_REMINDER', ?, ?, ?, ?, ?)`,
          [
            familyId,
            alertId,
            `Medicine reminder — ${med?.name ?? 'medicine'}`,
            `${med?.senior_name ?? 'A family member'} needs ${med?.name ?? 'medicine'} at ${timeLabel}. Family: ${med?.family_name ?? ''}.`,
            JSON.stringify({ alertId, medicineName: med?.name, scheduledAt, seniorPhone: med?.senior_phone ?? null }),
            deliverAtStr,
            `alert:${alertId}:created`,
          ]
        );
      }
    }
  }
  if (created > 0) console.log(`[occurrenceGenerator] created ${created} occurrence(s)`);
}

// ---------------------------------------------------------------------------
// 2. Notification outbox sender
// ---------------------------------------------------------------------------
interface TargetPushToken {
  deviceId: number | null;
  userId: number;
  token: string;
  heartSafeMode: boolean;
  soundVolume: number;
}

async function resolveTargetPushTokens(
  userId: number | null,
  familyId: number | null,
  excludeUserId?: number | null,
  includeDoctors?: boolean
): Promise<TargetPushToken[]> {
  await ensureCareModuleSchema().catch(() => {});
  const results: TargetPushToken[] = [];
  const seen = new Set<string>();

  const pushTarget = (row: Record<string, any>, tokRaw: unknown, deviceId: number | null) => {
    const uid = Number(row.user_id ?? userId ?? 0);
    if (excludeUserId != null && uid === Number(excludeUserId)) return;
    const tok = String(tokRaw ?? '').trim();
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    const heartSafeMode = Boolean(row.heart_condition_safe ?? 0);
    const soundVolume =
      row.sound_volume === null || row.sound_volume === undefined
        ? heartSafeMode
          ? 0
          : 100
        : Math.max(0, Math.min(100, Number(row.sound_volume)));
    results.push({ deviceId, userId: uid, token: tok, heartSafeMode, soundVolume });
  };

  if (userId) {
    if (excludeUserId != null && userId === Number(excludeUserId)) return results;
    const [devRows] = await pool.execute(
      `SELECT d.id, d.user_id, d.fcm_token, up.heart_condition_safe, up.sound_volume
       FROM devices d
       LEFT JOIN user_profiles up ON up.user_id = d.user_id
       WHERE d.user_id = ? AND d.status = 'active' AND d.fcm_token IS NOT NULL AND d.fcm_token != ''`,
      [userId]
    );
    for (const d of devRows as Record<string, any>[]) pushTarget(d, d.fcm_token, Number(d.id));

    const [remRows] = await pool.execute(
      `SELECT drt.user_id, drt.expo_push_token, up.heart_condition_safe, up.sound_volume
       FROM device_reminder_tokens drt
       LEFT JOIN user_profiles up ON up.user_id = drt.user_id
       WHERE drt.user_id = ? AND drt.enabled = 1 AND drt.expo_push_token IS NOT NULL AND drt.expo_push_token != ''`,
      [userId]
    ).catch(() => [[]] as unknown[]);
    for (const r of remRows as Record<string, any>[]) pushTarget(r, r.expo_push_token, null);
    return results;
  }

  if (familyId) {
    const [devRows] = await pool.execute(
      `SELECT d.id, d.user_id, d.fcm_token, up.heart_condition_safe, up.sound_volume
       FROM devices d
       JOIN family_members fm ON fm.user_id = d.user_id AND fm.family_id = ? AND fm.status = 'ACTIVE'
       LEFT JOIN user_profiles up ON up.user_id = d.user_id
       WHERE d.status = 'active' AND d.fcm_token IS NOT NULL AND d.fcm_token != ''`,
      [familyId]
    );
    for (const d of devRows as Record<string, any>[]) pushTarget(d, d.fcm_token, Number(d.id));

    const [remRows] = await pool.execute(
      `SELECT drt.user_id, drt.expo_push_token, up.heart_condition_safe, up.sound_volume
       FROM device_reminder_tokens drt
       JOIN family_members fm ON fm.user_id = drt.user_id AND fm.family_id = ? AND fm.status = 'ACTIVE'
       LEFT JOIN user_profiles up ON up.user_id = drt.user_id
       WHERE drt.enabled = 1 AND drt.expo_push_token IS NOT NULL AND drt.expo_push_token != ''`,
      [familyId]
    ).catch(() => [[]] as unknown[]);
    for (const r of remRows as Record<string, any>[]) pushTarget(r, r.expo_push_token, null);

    if (includeDoctors) {
      const [docDevRows] = await pool.execute(
        `SELECT d.id, d.user_id, d.fcm_token, up.heart_condition_safe, up.sound_volume
         FROM devices d
         JOIN doctors doc ON doc.doctor_user_id = d.user_id AND doc.family_id = ?
         LEFT JOIN user_profiles up ON up.user_id = d.user_id
         WHERE d.status = 'active' AND d.fcm_token IS NOT NULL AND d.fcm_token != ''`,
        [familyId]
      ).catch(() => [[]] as unknown[]);
      for (const d of docDevRows as Record<string, any>[]) pushTarget(d, d.fcm_token, Number(d.id));

      const [docRemRows] = await pool.execute(
        `SELECT drt.user_id, drt.expo_push_token, up.heart_condition_safe, up.sound_volume
         FROM device_reminder_tokens drt
         JOIN doctors doc ON doc.doctor_user_id = drt.user_id AND doc.family_id = ?
         LEFT JOIN user_profiles up ON up.user_id = drt.user_id
         WHERE drt.enabled = 1 AND drt.expo_push_token IS NOT NULL AND drt.expo_push_token != ''`,
        [familyId]
      ).catch(() => [[]] as unknown[]);
      for (const r of docRemRows as Record<string, any>[]) pushTarget(r, r.expo_push_token, null);
    }
  }
  return results;
}

async function outboxSender(): Promise<void> {
  const [rows] = await pool.execute(
    `SELECT o.*
     FROM notification_outbox o
     WHERE o.status = 'PENDING' AND o.next_attempt_at <= UTC_TIMESTAMP()
     ORDER BY o.next_attempt_at
     LIMIT 25`
  );

  for (const raw of rows as Record<string, any>[]) {
    const outboxId = Number(raw.id);
    // claim the row atomically so parallel workers don't double-send
    const [claim] = await pool.execute(
      `UPDATE notification_outbox SET status = 'SENDING' WHERE id = ? AND status = 'PENDING'`,
      [outboxId]
    );
    if (Number((claim as { affectedRows: number }).affectedRows) === 0) continue;

    try {
      const payload = raw.payload_json ? JSON.parse(String(raw.payload_json)) : {};
      const excludeUid = payload?.excludeUserId != null ? Number(payload.excludeUserId) : null;
      const includeDoctors = Boolean(payload?.includeDoctors);
      const tokens = await resolveTargetPushTokens(
        raw.user_id ? Number(raw.user_id) : null,
        raw.family_id ? Number(raw.family_id) : null,
        excludeUid,
        includeDoctors
      );

      let delivery: SendResult;
      if (tokens.length === 0) {
        // Family/device alerts are already broadcast over live WebSockets + device reminder polling
        delivery = {
          provider: 'REALTIME',
          status: 'DELIVERED',
          messageId: `rt-${Date.now()}`,
          deviceId: null,
          error: null,
        };
      } else {
        let lastDelivery: SendResult = { provider: 'REALTIME', status: 'DELIVERED', messageId: `rt-${Date.now()}`, deviceId: null };
        for (const t of tokens) {
          lastDelivery = await sendNotification({
            fcmToken: t.token,
            deviceId: t.deviceId,
            title: String(raw.title),
            body: String(raw.body),
            kind: String(raw.kind ?? ''),
            heartSafeMode: t.heartSafeMode,
            soundVolume: t.soundVolume,
            payload,
          });
        }
        delivery = lastDelivery;
      }

      await pool.execute(
        `UPDATE notification_outbox SET status = 'SENT', sent_at = UTC_TIMESTAMP(), attempts = attempts + 1 WHERE id = ?`,
        [outboxId]
      );
      await pool.execute(
        `INSERT INTO notification_deliveries (outbox_id, device_id, provider, provider_msg_id, status, attempt)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [outboxId, delivery.deviceId ?? null, delivery.provider, delivery.messageId ?? null, delivery.status, Number(raw.attempts) + 1]
      );
      if (delivery.status === 'FAILED' && delivery.error) {
        console.warn('[outbox] delivery failed:', delivery.error);
      }
    } catch (err) {
      const attempts = Number(raw.attempts) + 1;
      const maxAttempts = Number(raw.max_attempts ?? 5);
      if (attempts >= maxAttempts) {
        await pool.execute(
          `UPDATE notification_outbox SET status = 'FAILED', attempts = ? WHERE id = ?`,
          [attempts, outboxId]
        );
        await pool.execute(
          `INSERT INTO notification_deliveries (outbox_id, status, error_message, attempt)
           VALUES (?, 'FAILED', ?, ?)`,
          [outboxId, String((err as Error)?.message ?? err).slice(0, 500), attempts]
        );
      } else {
        // exponential backoff with jitter: base 30s * 2^attempts ± 20%
        const base = 30_000 * Math.pow(2, attempts - 1);
        const jitter = base * 0.2 * (Math.random() * 2 - 1);
        const nextDelay = Math.min(base + jitter, 15 * 60_000);
        await pool.execute(
          `UPDATE notification_outbox SET status = 'PENDING', attempts = ?,
             next_attempt_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND)
           WHERE id = ?`,
          [attempts, Math.round(nextDelay / 1000), outboxId]
        );
      }
    }
  }
}

interface SendResult {
  provider: string;
  status: 'DELIVERED' | 'FAILED' | 'DROPPED';
  messageId?: string | null;
  deviceId?: number | null;
  error?: string | null;
}

async function sendNotification(params: {
  fcmToken: string | null;
  deviceId?: number | null;
  title: string;
  body: string;
  kind?: string;
  heartSafeMode?: boolean;
  soundVolume?: number;
  payload: Record<string, any>;
}): Promise<SendResult> {
  if (params.fcmToken && (params.fcmToken.startsWith('ExponentPushToken[') || params.fcmToken.startsWith('ExpoPushToken['))) {
    try {
      const vibrateOnly =
        Boolean(params.heartSafeMode && (params.soundVolume ?? 0) === 0) ||
        (params.soundVolume !== undefined && params.soundVolume <= 0);
      const isCall =
        params.kind === 'CALL_INCOMING' ||
        params.payload?.kind === 'CALL_INCOMING' ||
        params.payload?.type === 'call:invite';
      const channelId = vibrateOnly
        ? 'cc_reminders_vibrate_v2'
        : isCall
          ? 'cc_reminders_calls_v3'
          : 'cc_reminders_urgent_v4';
      const resp = await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          to: params.fcmToken,
          title: params.title,
          body: params.body,
          sound: vibrateOnly ? null : 'default',
          priority: 'high',
          channelId,
          data: {
            ...params.payload,
            heartSafeMode: Boolean(params.heartSafeMode),
            soundVolume: params.soundVolume ?? 100,
          },
        }),
      });
      if (resp.ok) {
        const json = (await resp.json().catch(() => ({}))) as { data?: { id?: string; status?: string } };
        return {
          provider: 'EXPO_PUSH',
          status: 'DELIVERED',
          messageId: json?.data?.id ?? `expo-${Date.now()}`,
          deviceId: params.deviceId ?? null,
          error: null,
        };
      }
    } catch {
      // Offline/network unavailable — fall through to realtime/device poll delivery
    }
  }
  return { provider: 'LOG', status: 'DELIVERED', messageId: `log-${Date.now()}`, deviceId: params.deviceId ?? null, error: null };
}

// ---------------------------------------------------------------------------
// 3. Escalation
// ---------------------------------------------------------------------------
async function escalator(): Promise<void> {
  const [rows] = await pool.execute(
    `SELECT id, family_id, escalation_level, scheduled_at
     FROM family_alerts
     WHERE status IN ('PENDING','ESCALATED')
       AND deadline_at IS NOT NULL AND deadline_at <= UTC_TIMESTAMP()
       AND escalation_level < ?
     ORDER BY deadline_at
     LIMIT 20`,
    [env.escalation.maxLevel]
  );

  for (const raw of rows as Record<string, any>[]) {
    const alertId = Number(raw.id);
    const [locked] = await pool.execute(
      `SELECT status FROM family_alerts WHERE id = ? AND status IN ('PENDING','ESCALATED') FOR UPDATE`,
      [alertId]
    );
    if ((locked as unknown[]).length === 0) continue;

    await pool.execute(
      `UPDATE family_alerts
       SET status = 'ESCALATED', escalation_level = escalation_level + 1,
           escalated_at = UTC_TIMESTAMP(),
           deadline_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
       WHERE id = ? AND escalation_level < ?`,
      [env.escalation.deadlineMin, alertId, env.escalation.maxLevel]
    );
    await pool.execute(
      `INSERT INTO alert_events (alert_id, event_type, from_status, to_status) VALUES (?, 'AUTO_ESCALATED', 'PENDING', 'ESCALATED')`,
      [alertId]
    );
    // Notify backup contacts (bounded: one notification per escalation level)
    await pool.execute(
      `INSERT IGNORE INTO notification_outbox (family_id, alert_id, kind, title, body, payload_json, idempotency_key)
       VALUES (?, ?, 'ALERT_ESCALATED', 'Reminder needs attention', 'Nobody has accepted this medicine reminder yet.', ?, ?)`,
      [raw.family_id, alertId, JSON.stringify({ alertId }), `alert:${alertId}:escalation:${Number(raw.escalation_level) + 1}`]
    );
    console.log(`[escalator] alert ${alertId} escalated to level ${Number(raw.escalation_level) + 1}`);
  }
}

// ---------------------------------------------------------------------------
// 5. Due medicine reminder broadcaster (triggers at exact scheduled time)
// ---------------------------------------------------------------------------
async function dueMedicineReminderWorker(): Promise<void> {
  lastMedAt = new Date().toISOString();
  const now = new Date();
  const [rows] = await pool.execute(
    `SELECT o.id AS occurrence_id, o.medicine_id, o.family_id,
            DATE_FORMAT(o.scheduled_at, '%Y-%m-%d %H:%i:%s') AS scheduled_at_str,
            m.name AS medicine_name, m.dosage, m.food_note, m.instructions, m.image_url,
            f.name AS family_name, f.timezone AS family_tz,
            sp.full_name AS senior_name,
            fa.id AS alert_id
     FROM schedule_occurrences o
     JOIN medicines m ON m.id = o.medicine_id
     JOIN families f ON f.id = m.family_id
     LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
     LEFT JOIN family_alerts fa ON fa.occurrence_id = o.id
     WHERE o.status = 'SCHEDULED'
       AND m.status = 'ACTIVE'
       AND o.scheduled_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 13 HOUR)
                              AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 HOUR)
     ORDER BY o.scheduled_at DESC
     LIMIT 2000`
  );

  let triggered = 0;
  for (const raw of rows as Record<string, any>[]) {
    const scheduledStr = String(raw.scheduled_at_str ?? '');
    if (scheduledStr.length < 19) continue;
    const datePart = scheduledStr.slice(0, 10);
    const timePart = scheduledStr.slice(11, 19);
    const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
    const dueUtc = zonedDateTimeToUtc(datePart, timePart, familyTz);
    const lagMs = now.getTime() - dueUtc.getTime();
    // Notify only once the due minute arrives, and avoid flooding stale >15m backlog
    if (lagMs < 0 || lagMs > DUE_REMINDER_WINDOW_MS) continue;

    const occurrenceId = Number(raw.occurrence_id);
    const familyId = Number(raw.family_id);
    const [upd] = await pool.execute(
      `UPDATE schedule_occurrences SET status = 'NOTIFIED' WHERE id = ? AND status = 'SCHEDULED'`,
      [occurrenceId]
    );
    const changed = Number((upd as { affectedRows: number }).affectedRows ?? 0);
    if (changed === 0) continue;
    triggered++;

    const medicineName = String(raw.medicine_name ?? 'Medicine');
    const dosage = raw.dosage ? String(raw.dosage) : null;
    const foodNote = raw.food_note ? String(raw.food_note) : null;
    const instructions = raw.instructions ? String(raw.instructions) : null;
    const imageUrl = raw.image_url ? String(raw.image_url) : null;
    const seniorName = raw.senior_name ? String(raw.senior_name) : null;
    const familyName = raw.family_name ? String(raw.family_name) : null;
    const timeLabel = formatTimeLabel(timePart);
    const alertId = raw.alert_id ? Number(raw.alert_id) : null;

    await pool.execute(
      `INSERT IGNORE INTO notification_outbox (family_id, alert_id, kind, title, body, payload_json, idempotency_key)
       VALUES (?, ?, 'MEDICINE_DUE', ?, ?, ?, ?)`,
      [
        familyId,
        alertId,
        `Medicine reminder — ${medicineName}`,
        `${seniorName ?? 'Family member'} needs ${medicineName}${dosage ? ` (${dosage})` : ''} now (${timeLabel}).`,
        JSON.stringify({ occurrenceId, alertId, medicineId: Number(raw.medicine_id), medicineName, scheduledAt: scheduledStr }),
        `occ:${occurrenceId}:due`,
      ]
    );

    await publishReminderEvent({
      familyId,
      eventType: 'alert:medicine',
      occurrenceId,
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
  if (triggered > 0) {
    console.log(`[dueMedicineReminderWorker] triggered ${triggered} due medicine reminder(s)`);
    void triggerOutboxSend().catch(() => {});
  }
}

async function dispatchAppointmentAlert(
  raw: Record<string, any>,
  apptStr: string,
  timePart: string,
  remindKind: 'DUE' | 'UPCOMING'
): Promise<void> {
  const appointmentId = Number(raw.appointment_id);
  const familyId = Number(raw.family_id);
  const familyName = String(raw.family_name ?? 'CareCircle Family');
  const doctorName = String(raw.doc_name ?? raw.doctor_name ?? 'Doctor');
  const doctorPhone = raw.doctor_phone ? String(raw.doctor_phone) : null;
  const doctorUserId = raw.doctor_user_id ? Number(raw.doctor_user_id) : null;
  const specialty = raw.specialty ? String(raw.specialty) : null;
  const hospital = (raw.hospital ?? raw.doc_hospital ?? null) ? String(raw.hospital ?? raw.doc_hospital) : null;
  const reason = raw.reason ? String(raw.reason) : null;
  const timeLabel = formatTimeLabel(timePart);

  const [memberRows] = await pool.execute(
    `SELECT user_id FROM family_members
     WHERE family_id = ? AND status = 'ACTIVE'
     ORDER BY FIELD(role, 'ADMIN', 'CAREGIVER', 'MEMBER', 'SENIOR'), id`,
    [familyId]
  );
  const familyMemberIds = (memberRows as Array<{ user_id: number }>).map((r) => Number(r.user_id));
  const createdBy = Number(raw.created_by ?? 0);
  const chatSenderId = familyMemberIds.includes(createdBy)
    ? createdBy
    : (familyMemberIds[0] ?? doctorUserId ?? createdBy);

  const hospitalPart = hospital ? ` (${hospital})` : '';
  const reasonPart = reason ? ` — ${reason}` : '';
  const phonePart = doctorPhone ? ` at ${doctorPhone}` : '';
  const prefix = remindKind === 'DUE' ? '🩺 Appointment Alert' : '🕒 Upcoming Appointment';
  const groupBody =
    remindKind === 'DUE'
      ? `${prefix} (${timeLabel}): Today's appointment with ${doctorName}${hospitalPart}${reasonPart}. Please call ${doctorName}${phonePart} now.`
      : `${prefix} (${timeLabel}): Upcoming appointment with ${doctorName}${hospitalPart}${reasonPart}. Please be ready to call ${doctorName}${phonePart}.`;
  const doctorBody =
    remindKind === 'DUE'
      ? `${prefix} (${timeLabel}): ${familyName}'s appointment with you is scheduled now${reasonPart}. Please expect a call or message from the family.`
      : `${prefix} (${timeLabel}): ${familyName} has an upcoming appointment with you at ${timeLabel}${reasonPart}.`;

  if (chatSenderId > 0) {
    await emitAppointmentChatAlert({
      familyId,
      senderId: chatSenderId,
      doctorUserId,
      groupBody,
      doctorBody,
    }).catch((err) => console.error('[appointmentAlert:chat]', err?.message ?? err));
  }

  await pool.execute(
    `INSERT IGNORE INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      familyId,
      remindKind === 'DUE' ? 'APPOINTMENT_DUE' : 'APPOINTMENT_UPCOMING',
      `${doctorName} — ${timeLabel}`,
      groupBody,
      JSON.stringify({ appointmentId, doctorId: raw.doctor_id ? Number(raw.doctor_id) : null, remindKind }),
      `appt:${appointmentId}:${remindKind.toLowerCase()}`,
    ]
  );

  const targets = doctorUserId ? [...familyMemberIds, doctorUserId] : familyMemberIds;
  await publishReminderEvent({
    familyId,
    doctorUserId,
    targetUserIds: targets,
    eventType: 'alert:appointment',
    appointmentId,
    payload: {
      type: 'alert:appointment',
      familyId,
      appointment: {
        appointmentId,
        familyId,
        familyName,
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
    },
  });
}

// ---------------------------------------------------------------------------
// 6. Due appointment reminder worker (voice + Doctor/Family chat alert)
// ---------------------------------------------------------------------------
async function dueAppointmentReminderWorker(): Promise<void> {
  lastApptAt = new Date().toISOString();
  await ensureDoctorLinkSchema();
  const now = new Date();
  const [rows] = await pool.execute(
    `SELECT a.id AS appointment_id, a.family_id, a.doctor_id, a.doctor_name, a.hospital,
            DATE_FORMAT(a.appointment_at, '%Y-%m-%d %H:%i:%s') AS appointment_at_str,
            a.reason, a.notes, a.remind_before_min, a.created_by,
            a.early_notified_at, a.due_notified_at,
            f.name AS family_name, f.timezone AS family_tz,
            d.name AS doc_name, d.specialty, d.hospital AS doc_hospital,
            d.phone AS doctor_phone, d.doctor_user_id
     FROM appointments a
     JOIN families f ON f.id = a.family_id
     LEFT JOIN doctors d ON d.id = a.doctor_id
     WHERE a.status = 'SCHEDULED'
       AND (a.due_notified_at IS NULL OR a.early_notified_at IS NULL)
       AND a.appointment_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 13 HOUR)
                                AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 HOUR)
     ORDER BY a.appointment_at DESC
     LIMIT 2000`
  );

  let triggered = 0;
  for (const raw of rows as Record<string, any>[]) {
    const apptStr = String(raw.appointment_at_str ?? '');
    if (apptStr.length < 19) continue;
    const datePart = apptStr.slice(0, 10);
    const timePart = apptStr.slice(11, 19);
    const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
    const apptUtc = zonedDateTimeToUtc(datePart, timePart, familyTz);
    const diffFromDueMs = now.getTime() - apptUtc.getTime();
    const appointmentId = Number(raw.appointment_id);

    // Exact appointment time (e.g. today 6:00 PM)
    if (!raw.due_notified_at && diffFromDueMs >= 0 && diffFromDueMs <= DUE_REMINDER_WINDOW_MS) {
      const [upd] = await pool.execute(
        `UPDATE appointments SET due_notified_at = UTC_TIMESTAMP()
         WHERE id = ? AND status = 'SCHEDULED' AND due_notified_at IS NULL`,
        [appointmentId]
      );
      if (Number((upd as { affectedRows: number }).affectedRows ?? 0) === 1) {
        triggered++;
        await dispatchAppointmentAlert(raw, apptStr, timePart, 'DUE');
      }
      continue;
    }

    // Optional early advance notice (remindBeforeMin > 0) before appointment time
    const remindBeforeMin = Number(raw.remind_before_min ?? 0);
    if (remindBeforeMin > 0 && !raw.early_notified_at && diffFromDueMs < 0) {
      const earlyTriggerMs = apptUtc.getTime() - remindBeforeMin * 60_000;
      const earlyLagMs = now.getTime() - earlyTriggerMs;
      if (earlyLagMs >= 0 && earlyLagMs <= DUE_REMINDER_WINDOW_MS) {
        const [upd] = await pool.execute(
          `UPDATE appointments SET early_notified_at = UTC_TIMESTAMP()
           WHERE id = ? AND status = 'SCHEDULED' AND early_notified_at IS NULL`,
          [appointmentId]
        );
        if (Number((upd as { affectedRows: number }).affectedRows ?? 0) === 1) {
          triggered++;
          await dispatchAppointmentAlert(raw, apptStr, timePart, 'UPCOMING');
        }
      }
    }
  }
  if (triggered > 0) {
    console.log(`[dueAppointmentReminderWorker] triggered ${triggered} appointment alert(s)`);
    void triggerOutboxSend().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 4. Check-in monitor
// ---------------------------------------------------------------------------
let lastCheckInEnsureMs = 0;

async function checkInMonitor(): Promise<void> {
  lastCheckInAt = new Date().toISOString();
  const nowMs = Date.now();
  if (nowMs - lastCheckInEnsureMs >= 5 * 60_000) {
    lastCheckInEnsureMs = nowMs;
    const [famRows] = await pool.execute(
      `SELECT DISTINCT f.id
       FROM families f
       JOIN family_members fm ON fm.family_id = f.id AND fm.status = 'ACTIVE'
       LIMIT 500`
    ).catch(() => [[]] as unknown[]);
    for (const f of famRows as Array<{ id: number }>) {
      await ensureTodayCheckInsForFamily(Number(f.id)).catch(() => {});
    }
  }

  // Quietly age out very old expected slots (> 2h overdue) so stale history doesn't spam
  await pool.execute(
    `UPDATE check_ins SET status = 'OVERDUE'
     WHERE status = 'EXPECTED' AND expected_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR)`
  ).catch(() => {});

  const [dueRows] = await pool.execute(
    `SELECT c.*, DATE_FORMAT(c.expected_at, '%Y-%m-%d %H:%i:%s') AS expected_at_str,
            p.full_name, f.timezone AS family_tz
     FROM check_ins c
     JOIN families f ON f.id = c.family_id
     JOIN family_members fm ON fm.family_id = c.family_id AND fm.user_id = c.user_id AND fm.status = 'ACTIVE'
     LEFT JOIN user_profiles p ON p.user_id = c.user_id
     WHERE c.status = 'EXPECTED'
       AND c.expected_at < UTC_TIMESTAMP()
       AND c.expected_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR)
       AND c.expected_at >= DATE_SUB(fm.joined_at, INTERVAL 1 MINUTE)
     ORDER BY c.expected_at ASC
     LIMIT 80`
  );

  let alerted = 0;
  for (const r of dueRows as Record<string, any>[]) {
    const checkInId = Number(r.id);
    const [upd] = await pool.execute(
      `UPDATE check_ins SET status = 'OVERDUE' WHERE id = ? AND status = 'EXPECTED'`,
      [checkInId]
    );
    if (Number((upd as { affectedRows: number }).affectedRows ?? 0) !== 1) continue;

    alerted++;
    const familyId = Number(r.family_id);
    const memberUserId = Number(r.user_id);
    const memberName = String(r.full_name ?? 'Family member');
    const periodRaw = String(r.period ?? 'MORNING');
    const periodWord =
      periodRaw === 'NIGHT' ? 'Night' : periodRaw === 'AFTERNOON' ? 'Afternoon' : 'Morning';
    const expectedStr = String(r.expected_at_str ?? '');
    const familyTz = (r.family_tz as string | null) ?? 'Asia/Kolkata';
    let timeLabel = periodWord;
    if (expectedStr.length >= 19) {
      const utcDate = new Date(`${expectedStr.replace(' ', 'T')}Z`);
      if (!Number.isNaN(utcDate.getTime())) {
        const localParts = tzCalendarParts(utcDate, familyTz);
        const pad2 = (n: number) => String(n).padStart(2, '0');
        timeLabel = formatTimeLabel(`${pad2(localParts.hour)}:${pad2(localParts.minute)}:00`);
      }
    }

    const title = `${memberName} did not tap "I'm Fine"`;
    const body = `${memberName} missed ${periodWord} check-in (${timeLabel}). Please check on ${memberName}.`;
    const spokenText = `Attention! ${memberName} has not clicked I am fine for ${periodWord} check-in at ${timeLabel}. Please check on ${memberName} immediately.`;

    await pool.execute(
      `INSERT IGNORE INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
       VALUES (?, 'CHECKIN_OVERDUE', ?, ?, ?, ?)`,
      [
        familyId,
        title,
        body,
        JSON.stringify({ checkInId, excludeUserId: memberUserId, memberName, period: periodRaw }),
        `checkin-overdue:${checkInId}`,
      ]
    ).catch(() => {});

    const updatedRow = { ...r, status: 'OVERDUE' };
    void broadcastToFamily(familyId, {
      type: 'checkin:updated',
      familyId,
      checkIn: mapCheckIn(updatedRow),
    }).catch(() => {});

    await publishReminderEvent({
      familyId,
      excludeUserId: memberUserId,
      eventType: 'alert:voice_notice',
      payload: {
        type: 'alert:voice_notice',
        familyId,
        noticeKind: 'CHECKIN_OVERDUE',
        title,
        body,
        spokenText,
        actorName: memberName,
        memberName,
        period: periodRaw,
        timeLabel,
        route: '/checkin',
      },
    }).catch(() => {});

    // Also remind the member themselves so they know to tap "I'm Fine" even when app is closed/open
    await publishReminderEvent({
      familyId,
      targetUserIds: [memberUserId],
      eventType: 'alert:voice_notice',
      payload: {
        type: 'alert:voice_notice',
        familyId,
        noticeKind: 'CHECKIN_DUE',
        title: `${periodWord} Check-In Due`,
        body: `Please tap "I'm Fine" now (${timeLabel}).`,
        spokenText: `Reminder for ${memberName}. It is time for your ${periodWord} check-in at ${timeLabel}. Please open CareCircle and tap I am fine.`,
        actorName: memberName,
        memberName,
        period: periodRaw,
        timeLabel,
        route: '/checkin',
      },
    }).catch(() => {});
  }

  if (alerted > 0) {
    console.log(`[checkInMonitor] ${alerted} check-in(s) marked OVERDUE and family members alerted`);
    void triggerOutboxSend().catch(() => {});
  }
}

async function dueTaskReminderWorker(): Promise<void> {
  lastTaskAt = new Date().toISOString();
  const now = new Date();
  const [rows] = await pool.execute(
    `SELECT t.id, t.family_id, t.title, t.priority, t.assigned_to, t.created_by,
            DATE_FORMAT(t.due_at, '%Y-%m-%d %H:%i:%s') AS due_at_str,
            f.name AS family_name, f.timezone AS family_tz,
            sp.full_name AS creator_name
     FROM care_tasks t
     JOIN families f ON f.id = t.family_id
     LEFT JOIN user_profiles sp ON sp.user_id = t.created_by
     WHERE t.status IN ('TODO','IN_PROGRESS')
       AND t.due_at IS NOT NULL
       AND t.reminded_at IS NULL
       AND t.due_at BETWEEN DATE_SUB(UTC_TIMESTAMP(), INTERVAL 13 HOUR)
                        AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 HOUR)
     ORDER BY t.due_at DESC
     LIMIT 2000`
  ).catch(() => [[]] as unknown[]);

  let triggeredTasks = 0;
  for (const raw of rows as Record<string, any>[]) {
    const dueStr = String(raw.due_at_str ?? '');
    if (dueStr.length < 19) continue;
    const datePart = dueStr.slice(0, 10);
    const timePart = dueStr.slice(11, 19);
    const familyTz = (raw.family_tz as string | null) ?? 'Asia/Kolkata';
    const dueUtc = zonedDateTimeToUtc(datePart, timePart, familyTz);
    const lagMs = now.getTime() - dueUtc.getTime();
    if (lagMs < 0 || lagMs > DUE_REMINDER_WINDOW_MS) continue;

    const taskId = Number(raw.id);
    const [upd] = await pool.execute(
      `UPDATE care_tasks SET reminded_at = UTC_TIMESTAMP()
       WHERE id = ? AND reminded_at IS NULL AND status IN ('TODO','IN_PROGRESS')`,
      [taskId]
    );
    if (Number((upd as { affectedRows: number }).affectedRows ?? 0) !== 1) continue;
    triggeredTasks++;

    const familyId = Number(raw.family_id);
    const assignedTo = raw.assigned_to ? Number(raw.assigned_to) : null;
    const timeLabel = formatTimeLabel(timePart);
    const creatorName = String(raw.creator_name ?? 'Family member');
    const title = String(raw.title ?? 'Care task');
    const spokenText = assignedTo
      ? `Care task reminder due now at ${timeLabel}. ${title}. Assigned by ${creatorName}.`
      : `Care task reminder due now at ${timeLabel} for ${String(raw.family_name ?? 'family')}: ${title}.`;

    await pool.execute(
      `INSERT IGNORE INTO notification_outbox (family_id, user_id, kind, title, body, payload_json, idempotency_key)
       VALUES (?, ?, 'TASK_DUE', ?, ?, ?, ?)`,
      [
        familyId,
        assignedTo,
        `Care Task Due — ${title}`,
        `${title} is due now (${timeLabel}).`,
        JSON.stringify({ taskId, assignedTo }),
        `task:${taskId}:due`,
      ]
    ).catch(() => { });

    await publishReminderEvent({
      familyId,
      targetUserIds: assignedTo ? [assignedTo] : undefined,
      eventType: 'alert:voice_notice',
      payload: {
        type: 'alert:voice_notice',
        familyId,
        noticeKind: 'TASK_DUE',
        taskId,
        title: `Task Due · ${title}`,
        body: `Due at ${timeLabel} · ${String(raw.priority ?? 'MEDIUM')}`,
        spokenText,
        actorName: creatorName,
        taskTitle: title,
        priority: String(raw.priority ?? 'MEDIUM'),
        timeLabel,
        route: '/tasks',
      },
    }).catch(() => { });
  }
  if (triggeredTasks > 0) {
    void triggerOutboxSend().catch(() => {});
  }
}

async function subscriptionExpiryMonitor(): Promise<void> {
  const expiredFamilies = await expireDueSubscriptions(true);
  if (expiredFamilies.length > 0) {
    console.log(`[subscriptionExpiryMonitor] expired subscriptions for ${expiredFamilies.length} family(ies)`);
  }
}
