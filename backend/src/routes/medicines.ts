import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireFamily, assertMemberOfFamily, type FamilyAccess } from '../middleware/family.js';
import { broadcastToFamily, broadcastToPairedDevices, publishReminderEvent } from '../realtime/hub.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { detectImageFormat, EXT_TO_IMAGE_MIME } from '../utils/images.js';
import { STORAGE_ROOT } from '../utils/mediaStorage.js';
import { tzNowParts } from '../utils/time.js';
import { triggerOccurrenceGeneration } from '../workers/index.js';

export const medicinesPublicRouter = Router();
export const medicinesRouter = Router();
medicinesRouter.use(requireAuth);

const MED_IMAGE_ROOT = path.join(STORAGE_ROOT, 'medicines');
const MED_IMAGE_PREFIX = '/api/v1/medicines/images/';
const MED_IMAGE_RE = /^(\d+)-[0-9a-f-]{36}\.([a-z0-9]{2,8})$/i;
const MAX_MED_IMAGE_BYTES = 16 * 1024 * 1024;
const ALLOWED_FALLBACK_IMAGE_EXT = new Set([
  ...Object.keys(EXT_TO_IMAGE_MIME),
  'jxl',
  'jfif',
  'pjpeg',
  'pjp',
  'dng',
  'raw',
]);

async function saveMedicineImageBuffer(
  familyId: number,
  buffer: Buffer,
  fileNameHint?: string,
  mimeHint?: string
): Promise<string> {
  if (buffer.length === 0) throw badRequest('EMPTY_IMAGE', 'The image is empty');
  if (buffer.length > MAX_MED_IMAGE_BYTES) {
    throw badRequest('IMAGE_TOO_LARGE', 'Medicine image must be 16 MB or smaller');
  }

  const detected = detectImageFormat(buffer);
  let ext = detected?.ext ?? '';
  if (!ext) {
    const cleanMime = (mimeHint ?? '').toLowerCase().split(';')[0].trim();
    const rawExt = path.extname(fileNameHint ?? '').replace('.', '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanMime.startsWith('image/') && !cleanMime.includes('script')) {
      ext = ALLOWED_FALLBACK_IMAGE_EXT.has(rawExt) ? rawExt : cleanMime.replace('image/', '').replace(/[^a-z0-9]/g, '').slice(0, 8) || 'jpg';
    } else if (ALLOWED_FALLBACK_IMAGE_EXT.has(rawExt)) {
      ext = rawExt;
    } else {
      throw badRequest('INVALID_IMAGE', 'Unsupported or invalid image file');
    }
  }

  await mkdir(MED_IMAGE_ROOT, { recursive: true });
  const fileName = `${familyId}-${randomUUID()}.${ext}`;
  await writeFile(path.join(MED_IMAGE_ROOT, fileName), buffer, { mode: 0o644 });
  return `${MED_IMAGE_PREFIX}${fileName}`;
}

async function saveMedicineImageBase64(
  familyId: number,
  base64Input: string,
  fileNameHint?: string,
  mimeHint?: string
): Promise<string> {
  const cleanBase64 = base64Input.replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');
  return saveMedicineImageBuffer(familyId, buffer, fileNameHint, mimeHint);
}

async function deleteMedicineImageFile(url?: string | null): Promise<void> {
  if (!url || !url.startsWith(MED_IMAGE_PREFIX)) return;
  const file = url.slice(MED_IMAGE_PREFIX.length);
  if (!MED_IMAGE_RE.test(file)) return;
  await unlink(path.join(MED_IMAGE_ROOT, file)).catch(() => { });
}

medicinesPublicRouter.get('/medicines/images/:file', async (req, res, next) => {
  try {
    const file = String(req.params.file ?? '');
    if (!MED_IMAGE_RE.test(file)) throw notFound('Medicine image not found');
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = EXT_TO_IMAGE_MIME[ext] ?? `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const bytes = await readFile(path.join(MED_IMAGE_ROOT, file)).catch(() => null);
    if (!bytes) throw notFound('Medicine image not found');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(bytes);
  } catch (err) {
    next(err);
  }
});

const foodNoteEnum = z.enum(['BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'ANY']).nullable();

const medicineSchema = z.object({
  name: z.string().min(1).max(160),
  dosage: z.string().max(120).optional(),
  instructions: z.string().max(500).optional(),
  foodNote: foodNoteEnum.optional(),
  doctorName: z.string().max(120).optional(),
  imageUrl: z.string().max(500).nullable().optional(),
  imageBase64: z.string().min(16).optional(),
  imageFileName: z.string().max(255).optional(),
  imageMimeType: z.string().max(120).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  notes: z.string().max(1000).optional(),
  seniorUserId: z.number().int().optional(),
});

const scheduleSchema = z.object({
  label: z.string().max(60).optional(),
  timeOfDay: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
  recurrence: z.enum(['DAILY', 'WEEKDAYS', 'CUSTOM']).default('DAILY'),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

/** Load medicine and assert caller is a member of its family. */
async function loadMedicine(medicineId: number, userId: number) {
  const [rows] = await pool.execute('SELECT * FROM medicines WHERE id = ?', [medicineId]);
  const med = (rows as Record<string, any>[])[0];
  if (!med) throw notFound('Medicine not found');
  await assertMemberOfFamily(userId, Number(med.family_id));
  return med;
}

// ---------- CRUD & Medicine Image Upload ----------

function sanitizeImageUrl(url?: string | null): string | null | undefined {
  if (url === undefined) return undefined;
  if (url === null || url === '') return null;
  if (!url.startsWith(MED_IMAGE_PREFIX)) {
    throw badRequest('INVALID_IMAGE', 'Invalid medicine image URL');
  }
  const file = url.slice(MED_IMAGE_PREFIX.length);
  if (!MED_IMAGE_RE.test(file)) {
    throw badRequest('INVALID_IMAGE', 'Invalid medicine image filename');
  }
  return url;
}

medicinesRouter.post(
  '/families/:familyId/medicines/image/upload',
  requireFamily,
  express.raw({ type: '*/*', limit: '18mb' }),
  async (req, res, next) => {
    try {
      const fa = req as unknown as FamilyAccess;
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const rawName = String(req.headers['x-file-name'] ?? req.query.name ?? `med-${Date.now()}`);
      const fileName = decodeURIComponent(rawName);
      const mimeType = String(req.headers['x-file-type'] ?? req.query.mime ?? req.headers['content-type'] ?? '');
      const imageUrl = await saveMedicineImageBuffer(fa.familyId, buffer, fileName, mimeType);
      res.status(201).json({ imageUrl });
    } catch (err) {
      next(err);
    }
  }
);

medicinesRouter.post('/families/:familyId/medicines/image', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        fileName: z.string().max(255).optional(),
        mimeType: z.string().max(120).optional(),
        base64: z.string().min(16),
      })
      .parse(req.body);
    const imageUrl = await saveMedicineImageBase64(fa.familyId, body.base64, body.fileName, body.mimeType);
    res.status(201).json({ imageUrl });
  } catch (err) {
    next(err);
  }
});

medicinesRouter.post('/families/:familyId/medicines', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = medicineSchema.parse(req.body);
    let resolvedImageUrl: string | null = sanitizeImageUrl(body.imageUrl) ?? null;
    if (body.imageBase64) {
      resolvedImageUrl = await saveMedicineImageBase64(
        fa.familyId,
        body.imageBase64,
        body.imageFileName,
        body.imageMimeType
      );
    }
    const [result] = await pool.execute(
      `INSERT INTO medicines (family_id, senior_user_id, name, dosage, instructions, food_note, doctor_name, image_url, start_date, end_date, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fa.familyId,
        body.seniorUserId ?? null,
        body.name,
        body.dosage ?? null,
        body.instructions ?? null,
        body.foodNote ?? null,
        body.doctorName ?? null,
        resolvedImageUrl,
        body.startDate ?? null,
        body.endDate ?? null,
        body.notes ?? null,
        fa.userId,
      ]
    );
    const id = Number((result as { insertId: number }).insertId);
    const [rows] = await pool.execute('SELECT * FROM medicines WHERE id = ?', [id]);
    res.status(201).json(rowsToMedicine((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

function rowsToMedicine(row: Record<string, any>) {
  return {
    id: row.id,
    familyId: row.family_id,
    seniorUserId: row.senior_user_id,
    name: row.name,
    dosage: row.dosage,
    instructions: row.instructions,
    foodNote: row.food_note,
    doctorName: row.doctor_name,
    imageUrl: row.image_url ?? null,
    startDate: row.start_date,
    endDate: row.end_date,
    notes: row.notes,
    status: row.status,
    createdAt: row.created_at,
  };
}

medicinesRouter.get('/families/:familyId/medicines', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const [rows] = await pool.execute(
      `SELECT m.*,
              (SELECT COUNT(*) FROM medicine_schedules s WHERE s.medicine_id = m.id AND s.status='ACTIVE') AS schedule_count
       FROM medicines m WHERE m.family_id = ? ORDER BY m.status, m.name`,
      [fa.familyId]
    );
    res.json({
      items: (rows as Record<string, any>[]).map((r) => ({ ...rowsToMedicine(r), scheduleCount: Number(r.schedule_count) })),
    });
  } catch (err) {
    next(err);
  }
});

medicinesRouter.get('/medicines/:medicineId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const med = await loadMedicine(Number(req.params.medicineId), r.userId);
    const [schedRows] = await pool.execute(
      'SELECT * FROM medicine_schedules WHERE medicine_id = ? ORDER BY time_of_day',
      [med.id]
    );
    res.json({
      medicine: rowsToMedicine(med),
      schedules: (schedRows as Record<string, any>[]).map((s) => ({
        id: s.id,
        label: s.label,
        timeOfDay: s.time_of_day,
        recurrence: s.recurrence,
        weekdays: s.weekdays_json ? JSON.parse(String(s.weekdays_json)) : null,
        startDate: s.start_date,
        endDate: s.end_date,
        status: s.status,
      })),
    });
  } catch (err) {
    next(err);
  }
});

medicinesRouter.patch('/medicines/:medicineId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const med = await loadMedicine(Number(req.params.medicineId), r.userId);
    const body = medicineSchema.partial().extend({ status: z.enum(['ACTIVE', 'PAUSED', 'ENDED']).optional() }).parse(req.body);
    const map: Record<string, string> = {
      name: 'name', dosage: 'dosage', instructions: 'instructions', foodNote: 'food_note',
      doctorName: 'doctor_name', startDate: 'start_date', endDate: 'end_date', notes: 'notes',
      status: 'status', seniorUserId: 'senior_user_id',
    };
    const sets: string[] = [];
    const values: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      if ((body as Record<string, any>)[k] !== undefined) {
        sets.push(`${col} = ?`);
        values.push((body as Record<string, any>)[k]);
      }
    }

    let replacedImage = false;
    if (body.imageBase64) {
      const nextUrl = await saveMedicineImageBase64(
        Number(med.family_id),
        body.imageBase64,
        body.imageFileName,
        body.imageMimeType
      );
      sets.push('image_url = ?');
      values.push(nextUrl);
      replacedImage = true;
    } else if (body.imageUrl !== undefined) {
      const cleanUrl = sanitizeImageUrl(body.imageUrl);
      sets.push('image_url = ?');
      values.push(cleanUrl ?? null);
      if (cleanUrl !== med.image_url) replacedImage = true;
    }

    if (sets.length === 0) throw badRequest('NO_CHANGES', 'Nothing to update');
    values.push(med.id);
    await pool.execute(`UPDATE medicines SET ${sets.join(', ')} WHERE id = ?`, values);
    if (replacedImage) await deleteMedicineImageFile(med.image_url);

    const [rows] = await pool.execute('SELECT * FROM medicines WHERE id = ?', [med.id]);
    broadcastToPairedDevices({ familyId: Number(med.family_id), payload: { type: 'schedule:sync', familyId: Number(med.family_id) } });
    void broadcastToFamily(Number(med.family_id), { type: 'schedule:sync', familyId: Number(med.family_id) }).catch(() => {});
    res.json(rowsToMedicine((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

medicinesRouter.delete('/medicines/:medicineId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const med = await loadMedicine(Number(req.params.medicineId), r.userId);
    await pool.execute('DELETE FROM medicines WHERE id = ?', [med.id]);
    await deleteMedicineImageFile(med.image_url);
    broadcastToPairedDevices({ familyId: Number(med.family_id), payload: { type: 'schedule:sync', familyId: Number(med.family_id) } });
    void broadcastToFamily(Number(med.family_id), { type: 'schedule:sync', familyId: Number(med.family_id) }).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------- Schedules ----------

medicinesRouter.post('/medicines/:medicineId/schedules', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const med = await loadMedicine(Number(req.params.medicineId), r.userId);
    const body = scheduleSchema.parse(req.body);
    if (body.recurrence === 'CUSTOM' && !body.weekdays) {
      throw badRequest('WEEKDAYS_REQUIRED', 'weekdays required for CUSTOM recurrence');
    }
    const time = body.timeOfDay.length === 5 ? `${body.timeOfDay}:00` : body.timeOfDay;
    const [result] = await pool.execute(
      `INSERT INTO medicine_schedules (medicine_id, label, time_of_day, recurrence, weekdays_json, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        med.id,
        body.label ?? null,
        time,
        body.recurrence,
        body.weekdays ? JSON.stringify(body.weekdays) : null,
        body.startDate,
        body.endDate ?? null,
      ]
    );
    const id = Number((result as { insertId: number }).insertId);
    const [rows] = await pool.execute('SELECT * FROM medicine_schedules WHERE id = ?', [id]);
    await triggerOccurrenceGeneration().catch((err) => console.error('[schedule]', err?.message ?? err));
    broadcastToPairedDevices({ familyId: Number(med.family_id), payload: { type: 'schedule:sync', familyId: Number(med.family_id) } });
    void broadcastToFamily(Number(med.family_id), { type: 'schedule:sync', familyId: Number(med.family_id) }).catch(() => {});
    res.status(201).json((rows as Record<string, any>[])[0]);
  } catch (err) {
    next(err);
  }
});

async function loadSchedule(scheduleId: number, userId: number) {
  const [rows] = await pool.execute(
    `SELECT s.*, m.family_id FROM medicine_schedules s JOIN medicines m ON m.id = s.medicine_id WHERE s.id = ?`,
    [scheduleId]
  );
  const sched = (rows as Record<string, any>[])[0];
  if (!sched) throw notFound('Schedule not found');
  await assertMemberOfFamily(userId, Number(sched.family_id));
  return sched;
}

medicinesRouter.patch('/schedules/:scheduleId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const sched = await loadSchedule(Number(req.params.scheduleId), r.userId);
    const body = scheduleSchema
      .partial()
      .extend({ status: z.enum(['ACTIVE', 'PAUSED']).optional(), label: z.string().max(60).nullable().optional() })
      .parse(req.body);
    const map: Record<string, string> = {
      label: 'label', timeOfDay: 'time_of_day', recurrence: 'recurrence',
      startDate: 'start_date', endDate: 'end_date', status: 'status',
    };
    const sets: string[] = [];
    const values: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      if ((body as Record<string, any>)[k] !== undefined) {
        sets.push(`${col} = ?`);
        values.push((body as Record<string, any>)[k]);
      }
    }
    if (body.timeOfDay !== undefined) {
      // normalize already handled above via map; ensure seconds
      const idx = sets.findIndex((s) => s.startsWith('time_of_day'));
      if (idx >= 0) {
        const v = String(values[idx]);
        values[idx] = v.length === 5 ? `${v}:00` : v;
      }
    }
    if (body.weekdays !== undefined) {
      sets.push('weekdays_json = ?');
      values.push(JSON.stringify(body.weekdays));
    }
    if (sets.length === 0) throw badRequest('NO_CHANGES', 'Nothing to update');
    values.push(sched.id);
    await pool.execute(`UPDATE medicine_schedules SET ${sets.join(', ')} WHERE id = ?`, values);
    const [rows] = await pool.execute('SELECT * FROM medicine_schedules WHERE id = ?', [sched.id]);
    if (body.status !== 'PAUSED') {
      await triggerOccurrenceGeneration().catch((err) => console.error('[schedule]', err?.message ?? err));
    }
    broadcastToPairedDevices({ familyId: Number(sched.family_id), payload: { type: 'schedule:sync', familyId: Number(sched.family_id) } });
    void broadcastToFamily(Number(sched.family_id), { type: 'schedule:sync', familyId: Number(sched.family_id) }).catch(() => {});
    res.json((rows as Record<string, any>[])[0]);
  } catch (err) {
    next(err);
  }
});

medicinesRouter.delete('/schedules/:scheduleId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const sched = await loadSchedule(Number(req.params.scheduleId), r.userId);
    await pool.execute('DELETE FROM medicine_schedules WHERE id = ?', [sched.id]);
    broadcastToPairedDevices({ familyId: Number(sched.family_id), payload: { type: 'schedule:sync', familyId: Number(sched.family_id) } });
    void broadcastToFamily(Number(sched.family_id), { type: 'schedule:sync', familyId: Number(sched.family_id) }).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------- Today's schedule ----------

medicinesRouter.get('/families/:familyId/medicines/today', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    let date: string;
    if (typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)) {
      date = req.query.date;
    } else {
      const [famRows] = await pool.execute('SELECT timezone FROM families WHERE id = ?', [fa.familyId]);
      const familyTz = (famRows as Array<{ timezone?: string | null }>)[0]?.timezone ?? 'Asia/Kolkata';
      date = tzNowParts(familyTz).dateStr;
    }

    const [rows] = await pool.execute(
      `SELECT o.id AS occurrence_id, o.medicine_id, o.scheduled_at, o.status,
              o.confirmed_by, o.confirmed_at,
              m.name, m.dosage, m.food_note, m.instructions, m.image_url,
              p.full_name AS confirmed_by_name
       FROM schedule_occurrences o
       JOIN medicines m ON m.id = o.medicine_id
       LEFT JOIN user_profiles p ON p.user_id = o.confirmed_by
       WHERE o.family_id = ? AND DATE(o.scheduled_at) = ?
       ORDER BY o.scheduled_at`,
      [fa.familyId, date]
    );
    res.json({
      date,
      items: (rows as Record<string, any>[]).map((r) => ({
        occurrenceId: r.occurrence_id,
        medicineId: r.medicine_id,
        name: r.name,
        dosage: r.dosage,
        foodNote: r.food_note,
        instructions: r.instructions,
        imageUrl: r.image_url ?? null,
        scheduledAt: r.scheduled_at,
        status: r.status,
        takenBy: r.confirmed_by_name ?? null,
        takenAt: r.confirmed_at ?? null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** Confirm a medicine occurrence (taken/skipped). Separate from alert acceptance. */
medicinesRouter.post('/occurrences/:occurrenceId/confirm', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({ status: z.enum(['TAKEN', 'SKIPPED']), note: z.string().max(500).optional() })
      .parse(req.body);

    const occurrenceId = Number(req.params.occurrenceId);
    const [occRows] = await pool.execute('SELECT * FROM schedule_occurrences WHERE id = ?', [occurrenceId]);
    const occ = (occRows as Record<string, any>[])[0];
    if (!occ) throw notFound('Occurrence not found');
    await assertMemberOfFamily(r.userId, Number(occ.family_id));

    if (occ.status === 'CANCELLED') throw badRequest('CANCELLED', 'This occurrence was cancelled');

    await withTransaction(async (conn) => {
      await conn.execute(
        `UPDATE schedule_occurrences SET status = ?, confirmed_by = ?, confirmed_at = NOW(6) WHERE id = ?`,
        [body.status === 'TAKEN' ? 'CONFIRMED' : 'MISSED', r.userId, occurrenceId]
      );
      await conn.execute(
        `INSERT INTO medicine_logs (occurrence_id, medicine_id, family_id, member_id, status, note)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [occurrenceId, occ.medicine_id, occ.family_id, r.userId, body.status === 'TAKEN' ? 'TAKEN' : 'SKIPPED', body.note ?? null]
      );
      // medicine confirmation also resolves the linked alert as CONFIRMED (separate action, but linked)
      if (body.status === 'TAKEN') {
        await conn.execute(
          `UPDATE family_alerts SET status = 'MEDICINE_CONFIRMED', resolved_at = UTC_TIMESTAMP(6)
           WHERE occurrence_id = ? AND status != 'CANCELLED'`,
          [occurrenceId]
        );
      }
    });

    const [rows] = await pool.execute('SELECT * FROM schedule_occurrences WHERE id = ?', [occurrenceId]);
    void publishReminderEvent({
      familyId: Number(occ.family_id),
      eventType: 'alert:medicine:updated',
      occurrenceId,
      payload: {
        type: 'alert:medicine:updated',
        familyId: Number(occ.family_id),
        occurrenceId,
        status: body.status === 'TAKEN' ? 'CONFIRMED' : 'MISSED',
      },
    }).catch(() => {});
    res.json((rows as Record<string, any>[])[0]);
  } catch (err) {
    next(err);
  }
});
