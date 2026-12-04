import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { assertMemberOfFamily } from '../middleware/family.js';
import { broadcastToFamily, publishReminderEvent } from '../realtime/hub.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { decodeValidatedImage } from '../utils/images.js';
import { resolveStoredFilePath, saveMediaAsset } from '../utils/mediaStorage.js';
import { formatAlertDeadline, toUtcIso, tzNowParts } from '../utils/time.js';
import { emitMedicineHandledChatMessage } from './chat.js';

export const alertsRouter = Router();
alertsRouter.use(requireAuth);

const VALID_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['ACCEPTED', 'ESCALATED', 'CANCELLED', 'FOLLOW_UP_REQUIRED', 'UNCONFIRMED', 'MEDICINE_CONFIRMED'],
  ACCEPTED: ['CALL_PENDING', 'FOLLOW_UP_REQUIRED', 'MEDICINE_CONFIRMED', 'UNCONFIRMED', 'ESCALATED', 'CANCELLED'],
  CALL_PENDING: ['FOLLOW_UP_REQUIRED', 'MEDICINE_CONFIRMED', 'UNCONFIRMED', 'ACCEPTED', 'ESCALATED'],
  FOLLOW_UP_REQUIRED: ['MEDICINE_CONFIRMED', 'UNCONFIRMED', 'ESCALATED', 'CANCELLED'],
  ESCALATED: ['ACCEPTED', 'CANCELLED', 'MEDICINE_CONFIRMED', 'UNCONFIRMED', 'FOLLOW_UP_REQUIRED'],
  MEDICINE_CONFIRMED: ['RESOLVED'],
  UNCONFIRMED: ['RESOLVED', 'ESCALATED', 'FOLLOW_UP_REQUIRED'],
  RESOLVED: [],
  CANCELLED: [],
};

function assertTransition(from: string, to: string): void {
  if (!VALID_TRANSITIONS[from]?.includes(to)) {
    throw conflict('INVALID_TRANSITION', `Cannot move alert from ${from} to ${to}`);
  }
}

async function loadAlert(alertId: number, userId: number) {
  const [rows] = await pool.execute(
    `SELECT a.*, f.name AS family_name, m.name AS medicine_name, m.dosage AS medicine_dosage,
            m.food_note AS medicine_food_note, m.image_url AS medicine_image_url,
            m.senior_user_id,
            sp.full_name AS senior_name,
            u.phone AS senior_phone,
            occ.status AS occurrence_status,
            sp2.full_name AS confirmed_by_name,
            aa.member_id AS accepted_by_id,
            ap.full_name AS accepted_by_name,
            aa.accepted_at
     FROM family_alerts a
     JOIN families f ON f.id = a.family_id
     JOIN medicines m ON m.id = a.medicine_id
     LEFT JOIN schedule_occurrences occ ON occ.id = a.occurrence_id
     LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
     LEFT JOIN users u ON u.id = m.senior_user_id
     LEFT JOIN user_profiles sp2 ON sp2.user_id = occ.confirmed_by
     LEFT JOIN alert_acceptances aa ON aa.alert_id = a.id
     LEFT JOIN user_profiles ap ON ap.user_id = aa.member_id
     WHERE a.id = ?`,
    [alertId]
  );
  const alert = (rows as Record<string, any>[])[0];
  if (!alert) throw notFound('Alert not found');
  const access = await assertMemberOfFamily(userId, Number(alert.family_id));
  return { alert, access };
}

function mapAlert(row: Record<string, any>) {
  return {
    id: row.id,
    familyId: row.family_id,
    familyName: row.family_name,
    occurrenceId: row.occurrence_id ? Number(row.occurrence_id) : undefined,
    medicineId: row.medicine_id ? Number(row.medicine_id) : undefined,
    type: row.type,
    status: row.status,
    escalationLevel: Number(row.escalation_level ?? 0),
    acceptanceStatus: row.accepted_by_id ? 'ACCEPTED' : 'PENDING',
    acceptedBy: row.accepted_by_name ?? null,
    acceptedAt: toUtcIso(row.accepted_at),
    scheduledAt: row.scheduled_at,
    deadlineAt: formatAlertDeadline(row, env.escalation.deadlineMin),
    escalatedAt: toUtcIso(row.escalated_at),
    resolvedAt: toUtcIso(row.resolved_at),
    medicine: {
      id: row.medicine_id,
      name: row.medicine_name,
      dosage: row.medicine_dosage,
      foodNote: row.medicine_food_note ?? null,
      imageUrl: row.medicine_image_url ?? null,
    },
    medicineName: row.medicine_name ?? null,
    dosage: row.medicine_dosage ?? null,
    foodNote: row.medicine_food_note ?? null,
    imageUrl: row.medicine_image_url ?? null,
    seniorName: row.senior_name ?? 'Family member',
    seniorPhone: row.senior_phone ?? null,
    seniorUserId: row.senior_user_id ?? null,
    occurrenceStatus: row.occurrence_status ?? null,
  };
}

async function recordEvent(
  conn: { execute: (sql: string, params?: any[]) => Promise<unknown> },
  alertId: number,
  actorId: number | null,
  eventType: string,
  from: string | null,
  to: string | null,
  metadata?: unknown
): Promise<void> {
  await conn.execute(
    `INSERT INTO alert_events (alert_id, actor_id, event_type, from_status, to_status, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [alertId, actorId, eventType, from, to, metadata ? JSON.stringify(metadata) : null]
  );
}

/** Enqueue a notification job (outbox pattern) — idempotent by key. */
async function enqueueNotification(
  conn: { execute: (sql: string, params?: any[]) => Promise<unknown> },
  params: {
    familyId: number;
    alertId: number;
    kind: string;
    title: string;
    body: string;
    payload?: unknown;
    idempotencyKey: string;
  }
): Promise<void> {
  await conn.execute(
    `INSERT IGNORE INTO notification_outbox (family_id, alert_id, kind, title, body, payload_json, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      params.familyId,
      params.alertId,
      params.kind,
      params.title,
      params.body,
      params.payload ? JSON.stringify(params.payload) : null,
      params.idempotencyKey,
    ]
  );
}

// ---------- Lists ----------

alertsRouter.get('/alerts/active', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const [rows] = await pool.execute(
      `SELECT a.*, f.name AS family_name, f.timezone AS family_tz, m.name AS medicine_name, m.dosage AS medicine_dosage,
              m.food_note AS medicine_food_note, m.image_url AS medicine_image_url,
              m.senior_user_id, sp.full_name AS senior_name, u.phone AS senior_phone,
              occ.status AS occurrence_status,
              aa.member_id AS accepted_by_id, ap.full_name AS accepted_by_name, aa.accepted_at
       FROM family_alerts a
       JOIN families f ON f.id = a.family_id
       JOIN family_members fm ON fm.family_id = a.family_id AND fm.user_id = ? AND fm.status = 'ACTIVE'
       JOIN medicines m ON m.id = a.medicine_id
       LEFT JOIN schedule_occurrences occ ON occ.id = a.occurrence_id
       LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
       LEFT JOIN users u ON u.id = m.senior_user_id
       LEFT JOIN alert_acceptances aa ON aa.alert_id = a.id
       LEFT JOIN user_profiles ap ON ap.user_id = aa.member_id
       WHERE a.status IN ('PENDING','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED','ESCALATED')
       ORDER BY FIELD(a.status,'ESCALATED','FOLLOW_UP_REQUIRED','PENDING','ACCEPTED','CALL_PENDING'), a.scheduled_at`,
      [r.userId]
    );
    const filtered = (rows as Record<string, any>[]).filter((row) => {
      if (row.status !== 'PENDING') return true;
      const localNow = tzNowParts((row.family_tz as string | null) ?? 'Asia/Kolkata').dateTimeStr;
      return String(row.scheduled_at ?? '').slice(0, 19) <= localNow;
    });
    res.json({ items: filtered.map(mapAlert) });
  } catch (err) {
    next(err);
  }
});

alertsRouter.get('/alerts/:alertId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const { alert } = await loadAlert(Number(req.params.alertId), r.userId);

    const [eventRows] = await pool.execute(
      `SELECT e.id, e.event_type, e.from_status, e.to_status, e.created_at, p.full_name AS actor_name
       FROM alert_events e LEFT JOIN user_profiles p ON p.user_id = e.actor_id
       WHERE e.alert_id = ? ORDER BY e.created_at`,
      [alert.id]
    );
    const [accRows] = await pool.execute(
      `SELECT aa.member_id, aa.accepted_at, p.full_name
       FROM alert_acceptances aa LEFT JOIN user_profiles p ON p.user_id = aa.member_id
       WHERE aa.alert_id = ?`,
      [alert.id]
    );
    const [callRows] = await pool.execute(
      `SELECT c.id, c.call_outcome, c.outcome, c.response_category, c.notes, c.note,
              c.attempted_at, c.submitted_at, c.called_at, c.member_id, p.full_name,
              (SELECT COUNT(*) FROM evidence_files e WHERE e.call_update_id = c.id) AS evidence_count
       FROM call_updates c LEFT JOIN user_profiles p ON p.user_id = c.member_id
       WHERE c.alert_id = ? ORDER BY c.called_at`,
      [alert.id]
    );
    const acceptance = (accRows as Record<string, any>[])[0];
    let confirmedByName: string | null = null;
    if (!acceptance && alert.occurrence_id) {
      const [logRows] = await pool.execute(
        `SELECT p.full_name
         FROM medicine_logs ml
         LEFT JOIN user_profiles p ON p.user_id = ml.member_id
         WHERE ml.occurrence_id = ? AND ml.status = 'TAKEN'
         ORDER BY ml.logged_at DESC LIMIT 1`,
        [alert.occurrence_id]
      );
      confirmedByName = (logRows as Record<string, any>[])[0]?.full_name ?? null;
    }
    res.json({
      alert: mapAlert(alert),
      acceptance: acceptance
        ? { memberId: acceptance.member_id, memberName: acceptance.full_name ?? 'Family member', acceptedAt: toUtcIso(acceptance.accepted_at) }
        : null,
      confirmedByName,
      calls: (callRows as Record<string, any>[]).map((c) => ({
        id: c.id,
        memberId: c.member_id,
        memberName: c.full_name ?? 'Family member',
        callOutcome: c.call_outcome ?? c.outcome,
        outcome: c.outcome,
        responseCategory: c.response_category ?? null,
        notes: c.notes ?? c.note ?? null,
        attemptedAt: toUtcIso(c.attempted_at ?? c.called_at),
        submittedAt: toUtcIso(c.submitted_at),
        hasEvidence: Number(c.evidence_count) > 0,
        evidenceCount: Number(c.evidence_count),
      })),
      events: (eventRows as Record<string, any>[]).map((e) => ({
        id: e.id,
        type: e.event_type,
        from: e.from_status,
        to: e.to_status,
        actorName: e.actor_name ?? 'System',
        createdAt: toUtcIso(e.created_at),
      })),
      canAccept: !acceptance && ['PENDING', 'ESCALATED'].includes(String(alert.status)),
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Atomic acceptance: exactly one winner ----------

alertsRouter.post('/alerts/:alertId/accept', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const alertId = Number(req.params.alertId);
    const { alert } = await loadAlert(alertId, r.userId);

    const result = await withTransaction(async (conn) => {
      // Lock the alert row so concurrent acceptances serialize.
      const [locked] = await conn.execute('SELECT id, status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = (locked as Array<{ id: number; status: string }>)[0];
      if (!current) throw notFound('Alert not found');
      if (!['PENDING', 'ESCALATED'].includes(current.status)) {
        const [acc] = await conn.execute(
          `SELECT aa.member_id, aa.accepted_at, p.full_name FROM alert_acceptances aa
           LEFT JOIN user_profiles p ON p.user_id = aa.member_id WHERE aa.alert_id = ?`,
          [alertId]
        );
        const winner = (acc as Array<Record<string, any>>)[0];
        throw conflict(
          'ALREADY_ACCEPTED',
          winner?.full_name
            ? `${winner.full_name} has already accepted this reminder.`
            : 'A family member has already accepted this reminder.'
        );
      }

      // Unique key on alert_id guarantees a single successful INSERT.
      try {
        await conn.execute('INSERT INTO alert_acceptances (alert_id, member_id, accepted_at) VALUES (?, ?, UTC_TIMESTAMP(6))', [alertId, r.userId]);
      } catch (e) {
        if ((e as { errno?: number }).errno === 1062) {
          throw conflict('ALREADY_ACCEPTED', 'A family member has already accepted this reminder.');
        }
        throw e;
      }

      await conn.execute(
        `UPDATE family_alerts SET status = 'ACCEPTED', deadline_at = NULL WHERE id = ? AND status IN ('PENDING','ESCALATED')`,
        [alertId]
      );
      await recordEvent(conn, alertId, r.userId, 'ACCEPTED', current.status, 'ACCEPTED');
      await enqueueNotification(conn, {
        familyId: Number(alert.family_id),
        alertId,
        kind: 'ALERT_ACCEPTED',
        title: 'Reminder accepted',
        body: 'A family member has accepted this reminder.',
        payload: { alertId, acceptedBy: r.userId },
        idempotencyKey: `alert:${alertId}:accepted:${r.userId}`,
      });
      const [profile] = await conn.execute('SELECT full_name FROM user_profiles WHERE user_id = ?', [r.userId]);
      return { memberName: (profile as Array<{ full_name: string }>)[0]?.full_name ?? 'You' };
    });

    const [accRows] = await pool.execute(
      `SELECT aa.member_id, aa.accepted_at, p.full_name FROM alert_acceptances aa
       LEFT JOIN user_profiles p ON p.user_id = aa.member_id WHERE aa.alert_id = ?`,
      [alertId]
    );
    const acc = (accRows as Record<string, any>[])[0];
    const [alertRows] = await pool.execute(
      `SELECT a.*, f.name AS family_name, m.name AS medicine_name, m.dosage AS medicine_dosage,
              m.food_note AS medicine_food_note, m.image_url AS medicine_image_url,
              m.senior_user_id, sp.full_name AS senior_name, u.phone AS senior_phone,
              occ.status AS occurrence_status,
              aa.member_id AS accepted_by_id, ap.full_name AS accepted_by_name, aa.accepted_at
       FROM family_alerts a
       JOIN families f ON f.id = a.family_id
       JOIN medicines m ON m.id = a.medicine_id
       LEFT JOIN schedule_occurrences occ ON occ.id = a.occurrence_id
       LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
       LEFT JOIN users u ON u.id = m.senior_user_id
       LEFT JOIN alert_acceptances aa ON aa.alert_id = a.id
       LEFT JOIN user_profiles ap ON ap.user_id = aa.member_id
       WHERE a.id = ?`,
      [alertId]
    );
    void broadcastToFamily(Number(alert.family_id), {
      type: 'alert:updated',
      familyId: Number(alert.family_id),
      alertId,
      status: 'ACCEPTED',
    }).catch(() => { });
    res.json({
      alert: mapAlert((alertRows as Record<string, any>[])[0]),
      acceptance: { memberId: acc.member_id, memberName: acc.full_name ?? result.memberName, acceptedAt: toUtcIso(acc.accepted_at) },
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Call follow-up: see routes/callFollowup.ts (mandatory outcome + screenshot) ----------

// ---------- Medicine confirmation (separate from call) ----------

alertsRouter.post('/alerts/:alertId/resolve', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        medicineStatus: z.enum(['CONFIRMED', 'UNCONFIRMED', 'FOLLOW_UP_REQUIRED']),
        note: z.string().max(500).optional(),
      })
      .parse(req.body);
    const alertId = Number(req.params.alertId);
    const { alert } = await loadAlert(alertId, r.userId);

    // The workflow must be completed before the alert can be resolved:
    // an accepted alert + a submitted call follow-up with screenshot proof.
    const [followup] = await pool.execute(
      `SELECT cu.id, cu.member_id, cu.submitted_at,
              (SELECT COUNT(*) FROM evidence_files e WHERE e.call_update_id = cu.id) AS evidence_count
       FROM call_updates cu WHERE cu.alert_id = ? AND cu.submitted_at IS NOT NULL
       ORDER BY cu.submitted_at DESC LIMIT 1`,
      [alertId]
    );
    if ((followup as unknown[]).length === 0) {
      throw badRequest('FOLLOWUP_REQUIRED', 'Submit the call follow-up with screenshot before resolving the alert');
    }
    const f = (followup as Record<string, any>[])[0];
    if (Number(f.evidence_count) === 0) {
      throw badRequest('SCREENSHOT_REQUIRED', 'A screenshot is required to resolve this alert');
    }

    const toStatus =
      body.medicineStatus === 'CONFIRMED'
        ? 'MEDICINE_CONFIRMED'
        : body.medicineStatus === 'UNCONFIRMED'
          ? 'UNCONFIRMED'
          : 'FOLLOW_UP_REQUIRED';

    await withTransaction(async (conn) => {
      const [locked] = await conn.execute('SELECT status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = String((locked as Array<{ status: string }>)[0]?.status);
      assertTransition(current, toStatus);
      await conn.execute(
        `UPDATE family_alerts SET status = ?, resolved_at = IF(? IN ('MEDICINE_CONFIRMED','UNCONFIRMED'), UTC_TIMESTAMP(6), resolved_at)
         WHERE id = ?`,
        [toStatus, toStatus, alertId]
      );
      if (toStatus === 'MEDICINE_CONFIRMED') {
        await conn.execute(
          `UPDATE schedule_occurrences SET status = 'CONFIRMED', confirmed_by = ?, confirmed_at = NOW(6)
           WHERE id = ? AND status != 'CONFIRMED'`,
          [r.userId, alert.occurrence_id]
        );
      }
      await recordEvent(conn, alertId, r.userId, 'MEDICINE_STATUS', current, toStatus, { note: body.note ?? null });
      await enqueueNotification(conn, {
        familyId: Number(alert.family_id),
        alertId,
        kind: 'MEDICINE_STATUS',
        title: `Medicine ${body.medicineStatus.toLowerCase()}`,
        body: body.note ?? '',
        payload: { alertId, medicineStatus: body.medicineStatus },
        idempotencyKey: `alert:${alertId}:medicine:${toStatus}:${Date.now()}`,
      });
    });

    const [rows] = await pool.execute('SELECT * FROM family_alerts WHERE id = ?', [alertId]);
    const updated = (rows as Record<string, any>[])[0];
    void broadcastToFamily(Number(alert.family_id), {
      type: 'alert:updated',
      familyId: Number(alert.family_id),
      alertId,
      status: updated.status,
    }).catch(() => { });
    res.json({
      id: updated.id,
      status: updated.status,
      resolvedAt: toUtcIso(updated.resolved_at),
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Escalation / cancel ----------

alertsRouter.post('/alerts/:alertId/escalate', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const alertId = Number(req.params.alertId);
    const { alert, access } = await loadAlert(alertId, r.userId);
    if (access.role !== 'ADMIN' && access.role !== 'CAREGIVER') {
      throw forbidden('Only admins/caregivers can escalate alerts');
    }
    await withTransaction(async (conn) => {
      const [locked] = await conn.execute('SELECT status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = String((locked as Array<{ status: string }>)[0]?.status);
      assertTransition(current, 'ESCALATED');
      await conn.execute(
        `UPDATE family_alerts SET status = 'ESCALATED', escalation_level = escalation_level + 1, escalated_at = UTC_TIMESTAMP(6) WHERE id = ?`,
        [alertId]
      );
      await recordEvent(conn, alertId, r.userId, 'ESCALATED', current, 'ESCALATED');
      await enqueueNotification(conn, {
        familyId: Number(alert.family_id),
        alertId,
        kind: 'ALERT_ESCALATED',
        title: 'Reminder escalated',
        body: 'Nobody has accepted this reminder yet — please check in.',
        payload: { alertId },
        idempotencyKey: `alert:${alertId}:escalated:${Date.now()}`,
      });
    });
    const [rows] = await pool.execute('SELECT * FROM family_alerts WHERE id = ?', [alertId]);
    void broadcastToFamily(Number(alert.family_id), {
      type: 'alert:updated',
      familyId: Number(alert.family_id),
      alertId,
      status: 'ESCALATED',
    }).catch(() => { });
    res.json((rows as Record<string, any>[])[0]);
  } catch (err) {
    next(err);
  }
});

alertsRouter.post('/alerts/:alertId/cancel', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const alertId = Number(req.params.alertId);
    const { alert, access } = await loadAlert(alertId, r.userId);
    if (access.role !== 'ADMIN') throw forbidden('Only an admin can cancel alerts');
    await withTransaction(async (conn) => {
      const [locked] = await conn.execute('SELECT status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = String((locked as Array<{ status: string }>)[0]?.status);
      assertTransition(current, 'CANCELLED');
      await conn.execute(`UPDATE family_alerts SET status = 'CANCELLED', resolved_at = UTC_TIMESTAMP(6) WHERE id = ?`, [alertId]);
      await recordEvent(conn, alertId, r.userId, 'CANCELLED', current, 'CANCELLED');
    });
    const [rows] = await pool.execute('SELECT * FROM family_alerts WHERE id = ?', [alertId]);
    void broadcastToFamily(Number(alert.family_id), {
      type: 'alert:updated',
      familyId: Number(alert.family_id),
      alertId,
      status: 'CANCELLED',
    }).catch(() => { });
    res.json((rows as Record<string, any>[])[0]);
  } catch (err) {
    next(err);
  }
});

const EVIDENCE_ROOT = path.resolve(process.cwd(), 'storage', 'evidence');
const CHAT_MEDIA_KEY_RE = /^(?:(?:chat|chat_doc|chat_videos_audio)\/)?(\d+-[0-9a-f-]{36}\.[a-z0-9]{2,12})$/i;

/**
 * Atomic 1-click alert handling submission:
 *  - Accepts the alert if not yet accepted by another member
 *  - Records call outcome, response, notes, and proof photo
 *  - Updates alert + schedule occurrence status
 *  - Posts the summary + proof image into Family Group Chat & broadcasts voice reminder to all family members
 */
alertsRouter.post('/alerts/:alertId/complete-handling', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const alertId = Number(req.params.alertId);
    const body = z
      .object({
        callOutcome: z.enum(['ANSWERED', 'NO_ANSWER', 'UNABLE_TO_CALL', 'FOLLOW_UP_REQUIRED']),
        responseCategory: z
          .enum(['CONFIRMED_REMINDER', 'CONFIRMED_TAKEN', 'NOT_TAKEN_YET', 'NEEDS_ASSISTANCE', 'OTHER', 'NO_RESPONSE'])
          .optional(),
        medicineStatus: z.enum(['CONFIRMED', 'UNCONFIRMED', 'FOLLOW_UP_REQUIRED']),
        notes: z.string().max(1000).optional(),
        mediaKey: z.string().max(255).optional(),
        mediaName: z.string().max(255).optional(),
        mediaMime: z.string().max(120).optional(),
        mediaSize: z.number().int().nonnegative().optional(),
        screenshotBase64: z.string().min(16).optional(),
        screenshotFileName: z.string().max(255).optional(),
        screenshotMimeType: z.string().max(120).optional(),
      })
      .parse(req.body);

    const resolvedResponse =
      body.callOutcome === 'ANSWERED'
        ? body.responseCategory
        : body.callOutcome === 'NO_ANSWER'
          ? 'NO_RESPONSE'
          : body.responseCategory;

    if (body.callOutcome === 'ANSWERED' && !resolvedResponse) {
      throw badRequest('RESPONSE_REQUIRED', 'Select how the family member responded.');
    }

    const { alert } = await loadAlert(alertId, r.userId);
    const familyId = Number(alert.family_id);

    const rawMediaKey = body.mediaKey?.trim() ?? '';
    const keyMatch = rawMediaKey ? CHAT_MEDIA_KEY_RE.exec(rawMediaKey) : null;
    const bareMatchedKey = keyMatch?.[1] && keyMatch[1].startsWith(`${familyId}-`) ? keyMatch[1] : null;
    const storedMediaPath = bareMatchedKey ? await resolveStoredFilePath(bareMatchedKey) : null;

    let chatMediaKey: string | null = storedMediaPath && bareMatchedKey ? bareMatchedKey : null;
    let chatMediaName: string | null = body.mediaName ?? body.screenshotFileName ?? null;
    let chatMediaMime: string | null = body.mediaMime ?? body.screenshotMimeType ?? null;
    let chatMediaSize: number | null = body.mediaSize ?? null;
    let evidenceStorageKey: string | null = null;
    let evidenceBytes = body.mediaSize ?? 0;

    if (storedMediaPath && bareMatchedKey) {
      const uploadedBuf = await readFile(storedMediaPath);
      const ext = path.extname(bareMatchedKey).replace('.', '') || 'jpg';
      const dir = path.join(EVIDENCE_ROOT, String(familyId));
      await mkdir(dir, { recursive: true });
      evidenceStorageKey = `${familyId}/${randomUUID()}.${ext}`;
      await writeFile(path.join(EVIDENCE_ROOT, evidenceStorageKey), uploadedBuf, { mode: 0o600 });
      evidenceBytes = uploadedBuf.length;
      chatMediaSize = uploadedBuf.length;
      chatMediaName = chatMediaName ?? `proof-${Date.now()}.${ext}`;
    } else if (body.screenshotBase64) {
      const decoded = decodeValidatedImage(body.screenshotBase64);
      const dir = path.join(EVIDENCE_ROOT, String(familyId));
      await mkdir(dir, { recursive: true });
      evidenceStorageKey = `${familyId}/${randomUUID()}.${decoded.ext}`;
      await writeFile(path.join(EVIDENCE_ROOT, evidenceStorageKey), decoded.buffer, { mode: 0o600 });
      evidenceBytes = decoded.buffer.length;
      chatMediaMime = decoded.mimeType;
      chatMediaName = body.screenshotFileName ?? `proof-${Date.now()}.${decoded.ext}`;
      chatMediaSize = decoded.buffer.length;

      if (!chatMediaKey) {
        const savedChatImg = await saveMediaAsset({
          familyId,
          kind: 'IMAGE',
          fileName: chatMediaName,
          mimeType: decoded.mimeType,
          buffer: decoded.buffer,
        });
        chatMediaKey = savedChatImg.mediaKey;
        chatMediaMime = savedChatImg.mimeType;
        chatMediaName = savedChatImg.fileName;
        chatMediaSize = savedChatImg.sizeBytes;
      }
    }

    const toStatus =
      body.medicineStatus === 'CONFIRMED'
        ? 'MEDICINE_CONFIRMED'
        : body.medicineStatus === 'UNCONFIRMED'
          ? 'UNCONFIRMED'
          : 'FOLLOW_UP_REQUIRED';

    const outcome = await withTransaction(async (conn) => {
      const [locked] = await conn.execute('SELECT status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = String((locked as Array<{ status: string }>)[0]?.status ?? '');
      if (!current) throw notFound('Alert not found');
      if (current === 'CANCELLED' || current === 'RESOLVED') {
        throw conflict('ALREADY_CLOSED', 'This alert has already been closed');
      }

      const [accRows] = await conn.execute(
        'SELECT member_id FROM alert_acceptances WHERE alert_id = ? FOR UPDATE',
        [alertId]
      );
      const existingAcc = (accRows as Array<{ member_id: number }>)[0];
      if (!existingAcc) {
        await conn.execute(
          'INSERT INTO alert_acceptances (alert_id, member_id, accepted_at) VALUES (?, ?, UTC_TIMESTAMP(6))',
          [alertId, r.userId]
        );
        await recordEvent(conn, alertId, r.userId, 'ACCEPTED', current, 'ACCEPTED');
      } else if (Number(existingAcc.member_id) !== r.userId) {
        throw conflict('ALREADY_ACCEPTED', 'Another family member is already handling this alert.');
      }

      if (!evidenceStorageKey) {
        const [prevEv] = await conn.execute(
          'SELECT COUNT(*) AS c FROM evidence_files WHERE alert_id = ? AND uploaded_by = ?',
          [alertId, r.userId]
        );
        if (Number((prevEv as Array<{ c: number }>)[0]?.c ?? 0) === 0) {
          throw badRequest('SCREENSHOT_REQUIRED', 'Please upload proof photo before completing.');
        }
      }

      const nowStr = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const [cuIns] = await conn.execute(
        `INSERT INTO call_updates
          (alert_id, family_id, member_id, call_outcome, response_category, outcome, notes, note, attempted_at, called_at, submitted_at, submitted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          alertId,
          familyId,
          r.userId,
          body.callOutcome,
          resolvedResponse ?? null,
          body.callOutcome,
          body.notes?.trim() || null,
          body.notes?.trim() || null,
          nowStr,
          nowStr,
          nowStr,
          r.userId,
        ]
      );
      const callUpdateId = Number((cuIns as { insertId: number }).insertId);

      if (evidenceStorageKey) {
        await conn.execute(
          `INSERT INTO evidence_files (alert_id, call_update_id, family_id, uploaded_by, file_name, storage_key, mime_type, file_size, content_type, size_bytes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            alertId,
            callUpdateId,
            familyId,
            r.userId,
            (chatMediaName ?? 'proof.jpg').slice(0, 255),
            evidenceStorageKey,
            chatMediaMime ?? 'image/jpeg',
            evidenceBytes,
            chatMediaMime ?? 'image/jpeg',
            evidenceBytes,
          ]
        );
      }

      await recordEvent(conn, alertId, r.userId, 'CALL_ATTEMPTED', current, toStatus, {
        callUpdateId,
        callOutcome: body.callOutcome,
        responseCategory: resolvedResponse ?? null,
      });

      await conn.execute(
        `UPDATE family_alerts SET status = ?, deadline_at = NULL,
         resolved_at = IF(? IN ('MEDICINE_CONFIRMED','UNCONFIRMED'), UTC_TIMESTAMP(6), resolved_at)
         WHERE id = ?`,
        [toStatus, toStatus, alertId]
      );

      if (toStatus === 'MEDICINE_CONFIRMED' && alert.occurrence_id) {
        await conn.execute(
          `UPDATE schedule_occurrences SET status = 'CONFIRMED', confirmed_by = ?, confirmed_at = NOW(6)
           WHERE id = ? AND status != 'CONFIRMED'`,
          [r.userId, alert.occurrence_id]
        );
      }

      await recordEvent(conn, alertId, r.userId, 'MEDICINE_STATUS', current, toStatus, {
        note: body.notes?.trim() || null,
      });

      const [profRows] = await conn.execute('SELECT full_name FROM user_profiles WHERE user_id = ?', [r.userId]);
      const actorName = String((profRows as Array<{ full_name?: string }>)[0]?.full_name ?? 'Family member');

      await enqueueNotification(conn, {
        familyId,
        alertId,
        kind: 'ALERT_HANDLED',
        title: `${actorName} handled ${alert.medicine_name ?? 'medicine'}`,
        body: `Call: ${body.callOutcome}. Medicine status: ${body.medicineStatus}.`,
        payload: { alertId, actorId: r.userId, medicineStatus: body.medicineStatus },
        idempotencyKey: `alert:${alertId}:handled:${Date.now()}`,
      });

      return { actorName, callUpdateId };
    });

    const outcomeLabel: Record<string, string> = {
      ANSWERED: 'Call answered',
      NO_ANSWER: 'No answer',
      UNABLE_TO_CALL: 'Unable to call',
      FOLLOW_UP_REQUIRED: 'Follow-up needed',
    };
    const respLabel: Record<string, string> = {
      CONFIRMED_REMINDER: 'Confirmed reminder',
      CONFIRMED_TAKEN: 'Confirmed taken',
      NOT_TAKEN_YET: 'Not taken yet',
      NEEDS_ASSISTANCE: 'Needs assistance',
      OTHER: 'Other',
      NO_RESPONSE: 'No response',
    };
    const medStatusText =
      body.medicineStatus === 'CONFIRMED'
        ? 'Confirmed taken'
        : body.medicineStatus === 'UNCONFIRMED'
          ? 'Not confirmed'
          : 'Follow-up needed';

    const respPart = resolvedResponse ? ` (${respLabel[resolvedResponse] ?? resolvedResponse})` : '';
    const notesPart = body.notes?.trim() ? `\nNote: ${body.notes.trim()}` : '';
    const chatBody =
      `🩺 Alert Handled by ${outcome.actorName}\n` +
      `Medicine: ${alert.medicine_name ?? 'Medicine'}${alert.senior_name ? ` (for ${alert.senior_name})` : ''}\n` +
      `Call: ${outcomeLabel[body.callOutcome] ?? body.callOutcome}${respPart}\n` +
      `Status: ${medStatusText}${notesPart}`;

    const handledChatMsg = await emitMedicineHandledChatMessage({
      familyId,
      senderId: r.userId,
      bodyText: chatBody,
      mediaKey: chatMediaKey,
      mediaName: chatMediaName,
      mediaMime: chatMediaMime,
      mediaSize: chatMediaSize,
    }).catch((err) => {
      console.error('[alert:complete-handling:chat]', err?.message ?? err);
      return null;
    });

    await broadcastToFamily(familyId, {
      type: 'alert:updated',
      familyId,
      alertId,
      status: toStatus,
    }).catch(() => {});

    if (alert.occurrence_id) {
      await publishReminderEvent({
        familyId,
        eventType: 'alert:medicine:updated',
        occurrenceId: Number(alert.occurrence_id),
        payload: {
          type: 'alert:medicine:updated',
          familyId,
          occurrenceId: Number(alert.occurrence_id),
          status: body.medicineStatus === 'CONFIRMED' ? 'CONFIRMED' : 'MISSED',
        },
      }).catch(() => {});
    }

    await publishReminderEvent({
      familyId,
      eventType: 'alert:handled',
      occurrenceId: alert.occurrence_id ? Number(alert.occurrence_id) : null,
      payload: {
        type: 'alert:handled',
        familyId,
        alertId,
        occurrenceId: alert.occurrence_id ? Number(alert.occurrence_id) : undefined,
        medicineName: String(alert.medicine_name ?? 'Medicine'),
        dosage: alert.medicine_dosage ? String(alert.medicine_dosage) : null,
        seniorName: alert.senior_name ? String(alert.senior_name) : null,
        actorId: r.userId,
        actorName: outcome.actorName,
        callOutcome: body.callOutcome,
        responseCategory: resolvedResponse ?? null,
        medicineStatus: body.medicineStatus,
        notes: body.notes?.trim() || null,
        proofMediaUrl: handledChatMsg?.mediaUrl ?? null,
        handledAt: new Date().toISOString(),
      },
    }).catch(() => {});

    const updatedDetail = await loadAlert(alertId, r.userId);
    res.json({
      ok: true,
      alert: mapAlert(updatedDetail.alert),
      callUpdateId: outcome.callUpdateId,
      handledBy: outcome.actorName,
    });
  } catch (err) {
    next(err);
  }
});
