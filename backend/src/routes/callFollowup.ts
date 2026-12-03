import { Router } from 'express';
import { z } from 'zod';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pool, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { assertMemberOfFamily } from '../middleware/family.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { decodeValidatedImage } from '../utils/images.js';

export const callFollowupRouter = Router();
callFollowupRouter.use(requireAuth);

const OUTCOMES = ['ANSWERED', 'NO_ANSWER', 'UNABLE_TO_CALL', 'FOLLOW_UP_REQUIRED'] as const;
const RESPONSES = ['CONFIRMED_REMINDER', 'CONFIRMED_TAKEN', 'NOT_TAKEN_YET', 'NEEDS_ASSISTANCE', 'OTHER', 'NO_RESPONSE'] as const;

const STORAGE_ROOT = path.resolve(process.cwd(), 'storage', 'evidence');

function utcNow(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

async function loadCallUpdate(callUpdateId: number, userId: number) {
  const [rows] = await pool.execute(
    `SELECT cu.*, a.family_id AS alert_family_id, a.status AS alert_status
     FROM call_updates cu JOIN family_alerts a ON a.id = cu.alert_id WHERE cu.id = ?`,
    [callUpdateId]
  );
  const cu = (rows as Record<string, any>[])[0];
  if (!cu) throw notFound('Call update not found');
  const familyId = Number(cu.family_id ?? cu.alert_family_id);
  await assertMemberOfFamily(userId, familyId);
  return { cu, familyId };
}

async function audit(familyId: number, actorId: number, action: string, entity: string, entityId: number, meta?: unknown): Promise<void> {
  await pool.execute(
    `INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id, after_json) VALUES (?, ?, ?, ?, ?, ?)`,
    [familyId, actorId, action, entity, entityId, meta ? JSON.stringify(meta) : null]
  );
}

async function notifyFamily(familyId: number, alertId: number, kind: string, title: string, body: string, key: string): Promise<void> {
  await pool.execute(
    `INSERT IGNORE INTO notification_outbox (family_id, alert_id, kind, title, body, payload_json, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [familyId, alertId, kind, title, body, JSON.stringify({ alertId }), key]
  );
}

/* ------------------------------------------------------------------ *
 * STEP 4/6 — Create a call follow-up record (mandatory outcome).
 * The record starts as a DRAFT (submitted_at = NULL). It becomes final
 * only after a screenshot is attached and /submit is called.
 * ------------------------------------------------------------------ */
callFollowupRouter.post('/alerts/:alertId/call-updates', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        callOutcome: z.enum(OUTCOMES),
        responseCategory: z.enum(RESPONSES).optional(),
        notes: z.string().max(1000).optional(),
        attemptedAt: z.string().max(40).optional(),
      })
      .strict()
      .parse(req.body);

    // Mandatory response detail depending on the outcome.
    if (body.callOutcome === 'ANSWERED' && !body.responseCategory) {
      throw badRequest('RESPONSE_REQUIRED', 'Select what the grandmother responded.');
    }
    if (body.callOutcome === 'NO_ANSWER' && body.responseCategory !== 'NO_RESPONSE') {
      throw badRequest('NO_RESPONSE_REQUIRED', 'Record that no response was received.');
    }
    if (body.callOutcome === 'ANSWERED' && body.responseCategory === 'NO_RESPONSE') {
      throw badRequest('INVALID_RESPONSE', 'An answered call cannot have "no response" as the response.');
    }

    const alertId = Number(req.params.alertId);
    const [alertRows] = await pool.execute(
      `SELECT a.*, m.name AS medicine_name, sp.full_name AS senior_name
       FROM family_alerts a JOIN medicines m ON m.id = a.medicine_id
       LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
       WHERE a.id = ?`,
      [alertId]
    );
    const alert = (alertRows as Record<string, any>[])[0];
    if (!alert) throw notFound('Alert not found');
    await assertMemberOfFamily(r.userId, Number(alert.family_id));

    const [acc] = await pool.execute('SELECT member_id FROM alert_acceptances WHERE alert_id = ?', [alertId]);
    if ((acc as unknown[]).length === 0) throw conflict('NOT_ACCEPTED', 'Accept the alert before recording a call');

    const attempted = body.attemptedAt ? new Date(body.attemptedAt).toISOString().slice(0, 19).replace('T', ' ') : utcNow();

    const result = await withTransaction(async (conn) => {
      const [ins] = await conn.execute(
        `INSERT INTO call_updates
          (alert_id, family_id, member_id, call_outcome, response_category, outcome, notes, note, attempted_at, called_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          alertId, alert.family_id, r.userId, body.callOutcome, body.responseCategory ?? null,
          body.callOutcome, body.notes ?? null, body.notes ?? null, attempted, attempted,
        ]
      );
      const id = Number((ins as { insertId: number }).insertId);

      // Keep alert unresolved; mark it as actively being followed up.
      const [cur] = await conn.execute('SELECT status FROM family_alerts WHERE id = ? FOR UPDATE', [alertId]);
      const current = String((cur as Array<{ status: string }>)[0]?.status);
      const next = body.callOutcome === 'NO_ANSWER' || body.callOutcome === 'FOLLOW_UP_REQUIRED'
        ? 'FOLLOW_UP_REQUIRED'
        : 'CALL_PENDING';
      try {
        if (current !== next) {
          await conn.execute('UPDATE family_alerts SET status = ? WHERE id = ?', [next, alertId]);
        }
      } catch {
        // non-fatal: the call record is already saved
      }
      await conn.execute(
        `INSERT INTO alert_events (alert_id, actor_id, event_type, from_status, to_status, metadata_json)
         VALUES (?, ?, 'CALL_ATTEMPTED', ?, ?, ?)`,
        [alertId, r.userId, current, next, JSON.stringify({ callUpdateId: id, callOutcome: body.callOutcome, responseCategory: body.responseCategory ?? null })]
      );
      await audit(Number(alert.family_id), r.userId, 'CALL_UPDATE_DRAFTED', 'call_update', id, { callOutcome: body.callOutcome });
      return id;
    });

    notifyFamily(Number(alert.family_id), alertId, 'CALL_FOLLOWUP', 'Call follow-up recorded',
      `${alert.senior_name ?? 'A family member'} was called. Outcome: ${body.callOutcome}. Awaiting screenshot.`,
      `call:${result}:drafted`).catch((e) => console.error('[call] notify', e));

    res.status(201).json({
      id: result,
      alertId,
      callOutcome: body.callOutcome,
      responseCategory: body.responseCategory ?? null,
      notes: body.notes ?? null,
      attemptedAt: attempted,
      submittedAt: null,
      evidenceCount: 0,
      status: 'DRAFT',
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ *
 * STEP 5 — Upload optional-by-schema but required-for-submit screenshot.
 * Private storage, base64 JSON upload, strict validation.
 * ------------------------------------------------------------------ */
callFollowupRouter.post('/call-updates/:callUpdateId/evidence', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        fileName: z.string().min(1).max(255),
        mimeType: z.string().max(120).optional(),
        base64: z.string().min(16),
      })
      .strict()
      .parse(req.body);

    const { cu, familyId } = await loadCallUpdate(Number(req.params.callUpdateId), r.userId);
    if (cu.submitted_at) throw conflict('ALREADY_SUBMITTED', 'This follow-up was already submitted');

    const { buffer, ext, mimeType: detectedMime } = decodeValidatedImage(body.base64);
    const dir = path.join(STORAGE_ROOT, String(familyId));
    await mkdir(dir, { recursive: true });
    const storageKey = `${familyId}/${randomUUID()}.${ext}`;
    await writeFile(path.join(STORAGE_ROOT, storageKey), buffer, { mode: 0o600 });

    const [ins] = await pool.execute(
      `INSERT INTO evidence_files (alert_id, call_update_id, family_id, uploaded_by, file_name, storage_key, mime_type, file_size, content_type, size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cu.alert_id, cu.id, familyId, r.userId,
        body.fileName.slice(0, 255), storageKey, detectedMime, buffer.length, detectedMime, buffer.length,
      ]
    );
    const evidenceId = Number((ins as { insertId: number }).insertId);
    await audit(familyId, r.userId, 'CALL_EVIDENCE_UPLOADED', 'evidence', evidenceId, { callUpdateId: cu.id });

    res.status(201).json({ id: evidenceId, callUpdateId: cu.id, mimeType: detectedMime, fileSize: buffer.length });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ *
 * STEP 6 — Final submit: requires outcome AND at least one screenshot.
 * ------------------------------------------------------------------ */
callFollowupRouter.post('/call-updates/:callUpdateId/submit', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const { cu, familyId } = await loadCallUpdate(Number(req.params.callUpdateId), r.userId);
    if (cu.submitted_at) throw conflict('ALREADY_SUBMITTED', 'This follow-up was already submitted');
    if (!cu.call_outcome && !cu.outcome) throw badRequest('OUTCOME_REQUIRED', 'Select a call outcome first.');

    const [ev] = await pool.execute('SELECT COUNT(*) AS c FROM evidence_files WHERE call_update_id = ?', [cu.id]);
    if (Number((ev as Array<{ c: number }>)[0].c) === 0) {
      throw badRequest('SCREENSHOT_REQUIRED', 'A call screenshot is required to submit the follow-up.');
    }

    const [acc] = await pool.execute('SELECT member_id FROM alert_acceptances WHERE alert_id = ? FOR UPDATE', [cu.alert_id]);
    if ((acc as Array<{ member_id: number }>)[0]?.member_id !== r.userId) {
      throw forbidden('Only the accepting member can submit this follow-up');
    }

    await withTransaction(async (conn) => {
      await conn.execute('UPDATE call_updates SET submitted_at = ?, submitted_by = ? WHERE id = ?', [utcNow(), r.userId, cu.id]);
      await conn.execute(
        `INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id, after_json)
         VALUES (?, ?, 'CALL_FOLLOWUP_SUBMITTED', 'call_update', ?, ?)`,
        [familyId, r.userId, cu.id, JSON.stringify({ callOutcome: cu.call_outcome ?? cu.outcome, evidence: true })]
      );
    });

    notifyFamily(familyId, Number(cu.alert_id), 'CALL_FOLLOWUP_SUBMITTED', 'Call follow-up submitted',
      'A family member has submitted the call follow-up with screenshot proof.',
      `call:${cu.id}:submitted`).catch((e) => console.error('[call] notify', e));

    res.json({ ok: true, callUpdateId: cu.id, submittedAt: utcNow() });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ *
 * STEP 5 — Replace / remove screenshot.
 * ------------------------------------------------------------------ */
async function loadEvidence(evidenceId: number, userId: number) {
  const [rows] = await pool.execute('SELECT * FROM evidence_files WHERE id = ?', [evidenceId]);
  const ev = (rows as Record<string, any>[])[0];
  if (!ev) throw notFound('Evidence not found');
  await assertMemberOfFamily(userId, Number(ev.family_id));
  return ev;
}

callFollowupRouter.delete('/evidence/:evidenceId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const ev = await loadEvidence(Number(req.params.evidenceId), r.userId);
    if (Number(ev.uploaded_by) !== r.userId) throw forbidden('Only the uploader may remove this screenshot');

    const [cuRows] = await pool.execute('SELECT submitted_at FROM call_updates WHERE id = ?', [ev.call_update_id ?? 0]);
    if ((cuRows as Array<{ submitted_at: string | null }>)[0]?.submitted_at) {
      throw conflict('LOCKED', 'This screenshot is part of a submitted follow-up and cannot be removed');
    }

    await withTransaction(async (conn) => {
      await conn.execute('DELETE FROM evidence_files WHERE id = ?', [ev.id]);
      await audit(Number(ev.family_id), r.userId, 'CALL_EVIDENCE_DELETED', 'evidence', ev.id, { callUpdateId: ev.call_update_id });
    });
    try {
      await unlink(path.join(STORAGE_ROOT, String(ev.storage_key)));
    } catch { /* file may already be gone */ }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ *
 * Private access: short-lived signed URLs.
 * ------------------------------------------------------------------ */
function sign(evidenceId: number, expires: number): string {
  const data = `${evidenceId}:${expires}`;
  return createHmac('sha256', env.jwt.evidenceSecret).update(data).digest('base64url');
}

function verifyToken(evidenceId: number, token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = Buffer.from(sign(evidenceId, expires));
  const actual = Buffer.from(parts[1]);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

callFollowupRouter.get('/evidence/:evidenceId/url', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const ev = await loadEvidence(Number(req.params.evidenceId), r.userId);
    const expires = Date.now() + 5 * 60 * 1000;
    const token = `${expires}.${sign(Number(ev.id), expires)}`;
    res.json({ url: `/api/v1/evidence/${ev.id}/content?token=${token}`, expiresAt: new Date(expires).toISOString() });
  } catch (err) {
    next(err);
  }
});

callFollowupRouter.get('/evidence/:evidenceId/content', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const id = Number(req.params.evidenceId);
    const token = String(req.query.token ?? '');
    if (!verifyToken(id, token)) throw forbidden('Invalid or expired evidence link');
    const ev = await loadEvidence(id, r.userId);
    const bytes = await readFile(path.join(STORAGE_ROOT, String(ev.storage_key)));
    res.setHeader('Content-Type', String(ev.mime_type ?? 'application/octet-stream'));
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(bytes);
  } catch (err) {
    next(err);
  }
});
