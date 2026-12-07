import path from 'node:path';
import express, { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireFamily, assertMemberOfFamily, type FamilyAccess } from '../middleware/family.js';
import { broadcastToFamily, broadcastToPairedDevices, publishReminderEvent } from '../realtime/hub.js';
import { ensureCareModuleSchema } from '../utils/careModuleSchema.js';
import { badRequest, notFound, unauthorized } from '../utils/errors.js';
import { inferMediaKind, MAX_MEDIA_BYTES, resolveStoredFilePath, saveMediaAsset } from '../utils/mediaStorage.js';
import { formatTimeLabel, toUtcIso } from '../utils/time.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { triggerOutboxSend, triggerTaskReminderCheck } from '../workers/index.js';
import { emitFamilyGroupChatMessage } from './chat.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/);
const norm = (v: string) => v.replace('T', ' ').replace(/(\d{2}:\d{2})(?::\d{2})?$/, '$1:00');

function humanizeLabel(raw: string): string {
  const clean = raw.trim();
  if (!clean) return 'Other';
  if (/^[A-Z0-9_]+$/.test(clean)) {
    return clean
      .toLowerCase()
      .split('_')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' ');
  }
  return clean;
}

// ==================== CARE TASKS ====================

export const tasksRouter = Router();
tasksRouter.use(requireAuth);

const taskSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  assignedTo: z.number().int().nullable().optional(),
  dueAt: isoDate.nullable().optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).default('MEDIUM'),
});

function mapTask(r: Record<string, any>) {
  return {
    id: r.id,
    familyId: r.family_id,
    title: r.title,
    description: r.description,
    assignedTo: r.assigned_to,
    assignedToName: r.assigned_to_name ?? null,
    dueAt: r.due_at,
    priority: r.priority,
    status: r.status,
    completedAt: r.completed_at,
    createdAt: r.created_at,
  };
}

tasksRouter.post('/families/:familyId/tasks', requireFamily, async (req, res, next) => {
  try {
    await ensureCareModuleSchema();
    const fa = req as unknown as FamilyAccess;
    const body = taskSchema.parse(req.body);
    if (body.assignedTo) await assertMemberOfFamily(body.assignedTo, fa.familyId);
    const dueNorm = body.dueAt ? norm(body.dueAt) : null;
    const [result] = await pool.execute(
      `INSERT INTO care_tasks (family_id, title, description, assigned_to, due_at, priority, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [fa.familyId, body.title, body.description ?? null, body.assignedTo ?? null, dueNorm, body.priority, fa.userId]
    );
    const id = Number((result as { insertId: number }).insertId);
    const [rows] = await pool.execute(
      `SELECT t.*, p.full_name AS assigned_to_name FROM care_tasks t
       LEFT JOIN user_profiles p ON p.user_id = t.assigned_to WHERE t.id = ?`,
      [id]
    );
    const mapped = mapTask((rows as Record<string, any>[])[0]);

    if (body.assignedTo) {
      try {
        const [metaRows] = await pool.execute(
          `SELECT up.full_name AS creator_name, f.name AS family_name
           FROM families f
           LEFT JOIN user_profiles up ON up.user_id = ?
           WHERE f.id = ?`,
          [fa.userId, fa.familyId]
        );
        const meta = (metaRows as Record<string, any>[])[0] ?? {};
        const actorName = String(meta.creator_name ?? 'Family member');
        const duePart = dueNorm
          ? ` on ${dueNorm.slice(0, 10)} at ${formatTimeLabel(dueNorm.slice(11, 19))}`
          : '';
        const spokenText = `Care task reminder from ${actorName}. Assigned to you: ${body.title}${duePart}. Priority: ${body.priority.toLowerCase()}.`;

        await pool.execute(
          `INSERT IGNORE INTO notification_outbox (family_id, user_id, kind, title, body, payload_json, idempotency_key)
           VALUES (?, ?, 'TASK_ASSIGNED', ?, ?, ?, ?)`,
          [
            fa.familyId,
            body.assignedTo,
            `Care task assigned — ${body.title}`,
            `${actorName} assigned you: ${body.title}${duePart}`,
            JSON.stringify({ taskId: id, assignedTo: body.assignedTo, priority: body.priority }),
            `task:${id}:assigned:${body.assignedTo}`,
          ]
        ).catch(() => {});

        await publishReminderEvent({
          familyId: fa.familyId,
          targetUserIds: [body.assignedTo],
          eventType: 'alert:voice_notice',
          payload: {
            type: 'alert:voice_notice',
            familyId: fa.familyId,
            noticeKind: 'TASK_ASSIGNED',
            title: `Care Task · ${body.title}`,
            body: `${actorName} assigned to you${duePart}`,
            spokenText,
            actorName,
            taskTitle: body.title,
            priority: body.priority,
            dueAt: dueNorm,
            route: '/tasks',
          },
        }).catch(() => {});
        void triggerOutboxSend().catch(() => {});
      } catch {
        /* non-blocking notification */
      }
    }

    if (dueNorm) {
      broadcastToPairedDevices({ familyId: fa.familyId, payload: { type: 'schedule:sync', familyId: fa.familyId } });
      void broadcastToFamily(fa.familyId, { type: 'schedule:sync', familyId: fa.familyId }).catch(() => {});
      await triggerTaskReminderCheck().catch(() => {});
    }
    res.status(201).json(mapped);
  } catch (err) {
    next(err);
  }
});

tasksRouter.get('/families/:familyId/tasks', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const base = `SELECT t.*, p.full_name AS assigned_to_name FROM care_tasks t
       LEFT JOIN user_profiles p ON p.user_id = t.assigned_to WHERE t.family_id = ?`;
    const [rows] = status
      ? await pool.execute(`${base} AND t.status = ? ORDER BY t.due_at IS NULL, t.due_at, FIELD(t.priority,'URGENT','HIGH','MEDIUM','LOW')`, [fa.familyId, status])
      : await pool.execute(`${base} ORDER BY FIELD(t.status,'TODO','IN_PROGRESS','COMPLETED','CANCELLED'), t.due_at IS NULL, t.due_at`, [fa.familyId]);
    res.json({ items: (rows as Record<string, any>[]).map(mapTask) });
  } catch (err) {
    next(err);
  }
});

async function loadTask(id: number, userId: number) {
  const [rows] = await pool.execute('SELECT * FROM care_tasks WHERE id = ?', [id]);
  const task = (rows as Record<string, any>[])[0];
  if (!task) throw notFound('Task not found');
  await assertMemberOfFamily(userId, Number(task.family_id));
  return task;
}

tasksRouter.patch('/tasks/:taskId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const task = await loadTask(Number(req.params.taskId), r.userId);
    const body = taskSchema
      .partial()
      .extend({ status: z.enum(['TODO', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional() })
      .parse(req.body);
    if (body.assignedTo) await assertMemberOfFamily(body.assignedTo, Number(task.family_id));

    const sets: string[] = [];
    const values: any[] = [];
    const push = (col: string, v: unknown) => { sets.push(`${col} = ?`); values.push(v); };
    if (body.title !== undefined) push('title', body.title);
    if (body.description !== undefined) push('description', body.description);
    if (body.assignedTo !== undefined) push('assigned_to', body.assignedTo);
    if (body.dueAt !== undefined) {
      push('due_at', body.dueAt ? norm(body.dueAt) : null);
      push('reminded_at', null);
    }
    if (body.priority !== undefined) push('priority', body.priority);
    if (body.status !== undefined) {
      push('status', body.status);
      push('completed_at', body.status === 'COMPLETED' ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);
    }
    if (sets.length === 0) { res.json(mapTask(task)); return; }
    values.push(task.id);
    await pool.execute(`UPDATE care_tasks SET ${sets.join(', ')} WHERE id = ?`, values);
    const [rows] = await pool.execute(
      `SELECT t.*, p.full_name AS assigned_to_name FROM care_tasks t
       LEFT JOIN user_profiles p ON p.user_id = t.assigned_to WHERE t.id = ?`,
      [task.id]
    );
    broadcastToPairedDevices({ familyId: Number(task.family_id), payload: { type: 'schedule:sync', familyId: Number(task.family_id) } });
    void broadcastToFamily(Number(task.family_id), { type: 'schedule:sync', familyId: Number(task.family_id) }).catch(() => {});
    if (body.dueAt !== undefined || body.status === 'TODO' || body.status === 'IN_PROGRESS') {
      await triggerTaskReminderCheck().catch(() => {});
    }
    res.json(mapTask((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

tasksRouter.delete('/tasks/:taskId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const task = await loadTask(Number(req.params.taskId), r.userId);
    await pool.execute('DELETE FROM care_tasks WHERE id = ?', [task.id]);
    broadcastToPairedDevices({ familyId: Number(task.family_id), payload: { type: 'schedule:sync', familyId: Number(task.family_id) } });
    void broadcastToFamily(Number(task.family_id), { type: 'schedule:sync', familyId: Number(task.family_id) }).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== HEALTH RECORDS ====================

export const healthRouter = Router();
healthRouter.use(requireAuth);

const healthSchema = z.object({
  userId: z.number().int(),
  kind: z.string().trim().min(1).max(80),
  valueNum1: z.number().optional().nullable(),
  valueNum2: z.number().optional().nullable(),
  unit: z.string().max(30).optional(),
  note: z.string().max(500).optional(),
  measuredAt: isoDate,
});

function mapHealth(r: Record<string, any>) {
  return {
    id: r.id,
    userId: r.user_id,
    personName: r.person_name ?? 'Family member',
    recordedBy: r.recorded_by,
    kind: r.kind,
    valueNum1: r.value_num1,
    valueNum2: r.value_num2,
    unit: r.unit,
    note: r.note,
    measuredAt: r.measured_at,
    createdAt: r.created_at,
  };
}

healthRouter.post('/families/:familyId/health-records', requireFamily, async (req, res, next) => {
  try {
    await ensureCareModuleSchema();
    const fa = req as unknown as FamilyAccess;
    const body = healthSchema.parse(req.body);
    await assertMemberOfFamily(body.userId, fa.familyId);
    const [result] = await pool.execute(
      `INSERT INTO health_records (family_id, user_id, recorded_by, kind, value_num1, value_num2, unit, note, measured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [fa.familyId, body.userId, fa.userId, body.kind, body.valueNum1 ?? null, body.valueNum2 ?? null, body.unit ?? null, body.note ?? null, norm(body.measuredAt)]
    );
    const id = Number((result as { insertId: number }).insertId);
    const [rows] = await pool.execute(
      `SELECT h.*, p.full_name AS person_name FROM health_records h
       LEFT JOIN user_profiles p ON p.user_id = h.user_id WHERE h.id = ?`,
      [id]
    );
    res.status(201).json(mapHealth((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

healthRouter.get('/families/:familyId/health-records', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const userId = typeof req.query.userId === 'string' ? Number(req.query.userId) : null;
    const kind = typeof req.query.kind === 'string' ? req.query.kind : null;
    const from = typeof req.query.from === 'string' ? req.query.from : '1970-01-01';
    const to = typeof req.query.to === 'string' ? req.query.to : '2999-12-31';
    const clauses = ['h.family_id = ?', 'DATE(h.measured_at) BETWEEN ? AND ?'];
    const params: any[] = [fa.familyId, from, to];
    if (userId) { clauses.push('h.user_id = ?'); params.push(userId); }
    if (kind) { clauses.push('h.kind = ?'); params.push(kind); }
    const [rows] = await pool.execute(
      `SELECT h.*, p.full_name AS person_name FROM health_records h
       LEFT JOIN user_profiles p ON p.user_id = h.user_id
       WHERE ${clauses.join(' AND ')} ORDER BY h.measured_at DESC LIMIT 300`,
      params
    );
    res.json({ items: (rows as Record<string, any>[]).map(mapHealth) });
  } catch (err) {
    next(err);
  }
});

healthRouter.delete('/health-records/:recordId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const [rows] = await pool.execute('SELECT * FROM health_records WHERE id = ?', [Number(req.params.recordId)]);
    const rec = (rows as Record<string, any>[])[0];
    if (!rec) throw notFound('Record not found');
    await assertMemberOfFamily(r.userId, Number(rec.family_id));
    await pool.execute('DELETE FROM health_records WHERE id = ?', [rec.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== EXPENSES ====================

export const expensesRouter = Router();
expensesRouter.use(requireAuth);

const expenseSchema = z.object({
  category: z.string().trim().min(1).max(80),
  amount: z.number().positive().max(10_000_000),
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paidBy: z.number().int(),
  description: z.string().max(300).optional(),
  notes: z.string().max(500).optional(),
});

function mapExpense(r: Record<string, any>) {
  return {
    id: r.id,
    familyId: r.family_id,
    category: r.category,
    amount: Number(r.amount),
    currency: r.currency ?? 'INR',
    spentOn: r.spent_on,
    paidBy: r.paid_by,
    paidByName: r.paid_by_name ?? null,
    description: r.description ?? null,
    notes: r.notes ?? null,
    createdAt: toUtcIso(r.created_at),
  };
}

expensesRouter.post('/families/:familyId/expenses', requireFamily, async (req, res, next) => {
  try {
    await ensureCareModuleSchema();
    const fa = req as unknown as FamilyAccess;
    const body = expenseSchema.parse(req.body);
    await assertMemberOfFamily(body.paidBy, fa.familyId);
    const [result] = await pool.execute(
      `INSERT INTO care_expenses (family_id, category, amount, spent_on, paid_by, description, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [fa.familyId, body.category, body.amount, body.spentOn, body.paidBy, body.description ?? null, body.notes ?? null]
    );
    const expenseId = Number((result as { insertId: number }).insertId);
    const [rows] = await pool.execute(
      `SELECT e.*, p.full_name AS paid_by_name FROM care_expenses e
       LEFT JOIN user_profiles p ON p.user_id = e.paid_by WHERE e.id = ?`,
      [expenseId]
    );
    const mapped = mapExpense((rows as Record<string, any>[])[0]);

    try {
      const [actorRows] = await pool.execute(`SELECT full_name FROM user_profiles WHERE user_id = ?`, [fa.userId]);
      const actorName = String((actorRows as Array<{ full_name?: string }>)[0]?.full_name ?? mapped.paidByName ?? 'Family member');
      const paidByName = String(mapped.paidByName ?? actorName);
      const catLabel = humanizeLabel(body.category);
      const amountNum = Number(body.amount);
      const amountLabel = Number.isInteger(amountNum) ? String(amountNum) : amountNum.toFixed(2);
      const descPart = body.description?.trim() ? `\nNote: ${body.description.trim()}` : '';
      const chatBody =
        `💸 Care Expense Added by ${actorName}\n` +
        `Category: ${catLabel}\n` +
        `Amount: ₹${amountLabel}\n` +
        `Paid by: ${paidByName} · Date: ${body.spentOn}${descPart}`;

      await emitFamilyGroupChatMessage({
        familyId: fa.familyId,
        senderId: fa.userId,
        bodyText: chatBody,
        kind: 'TEXT',
      }).catch(() => {});

      await pool.execute(
        `INSERT IGNORE INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
         VALUES (?, 'EXPENSE_ADDED', ?, ?, ?, ?)`,
        [
          fa.familyId,
          `Expense Added — ₹${amountLabel} (${catLabel})`,
          `${paidByName} spent ₹${amountLabel} on ${catLabel} (${body.spentOn})`,
          JSON.stringify({ expenseId, category: body.category, amount: amountNum }),
          `expense:${expenseId}:added`,
        ]
      ).catch(() => {});

      const spokenText = `Expense update from ${actorName}. ₹${amountLabel} spent on ${catLabel} on ${body.spentOn}${body.description?.trim() ? `. ${body.description.trim()}` : ''}.`;
      await publishReminderEvent({
        familyId: fa.familyId,
        eventType: 'alert:voice_notice',
        payload: {
          type: 'alert:voice_notice',
          familyId: fa.familyId,
          noticeKind: 'EXPENSE_ADDED',
          title: `Expense · ₹${amountLabel} (${catLabel})`,
          body: `${paidByName} · ${body.spentOn}${body.description?.trim() ? ` · ${body.description.trim()}` : ''}`,
          spokenText,
          actorName,
          category: catLabel,
          amount: amountNum,
          route: '/expenses',
        },
      }).catch(() => {});
    } catch {
      /* non-blocking notification */
    }

    res.status(201).json(mapped);
  } catch (err) {
    next(err);
  }
});

expensesRouter.get('/families/:familyId/expenses', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const from = typeof req.query.from === 'string' ? req.query.from : '1970-01-01';
    const to = typeof req.query.to === 'string' ? req.query.to : '2999-12-31';
    const category = typeof req.query.category === 'string' ? req.query.category : null;
    const clauses = ['e.family_id = ?', 'DATE(e.spent_on) BETWEEN ? AND ?'];
    const params: any[] = [fa.familyId, from, to];
    if (category) { clauses.push('e.category = ?'); params.push(category); }
    const [rows] = await pool.execute(
      `SELECT e.*, p.full_name AS paid_by_name FROM care_expenses e
       LEFT JOIN user_profiles p ON p.user_id = e.paid_by
       WHERE ${clauses.join(' AND ')} ORDER BY e.spent_on DESC, e.id DESC LIMIT 300`,
      params
    );
    const items = (rows as Record<string, any>[]).map(mapExpense);
    const total = items.reduce((sum, r) => sum + Number(r.amount), 0);
    res.json({ items, total: Math.round(total * 100) / 100 });
  } catch (err) {
    next(err);
  }
});

expensesRouter.delete('/expenses/:expenseId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const [rows] = await pool.execute('SELECT * FROM care_expenses WHERE id = ?', [Number(req.params.expenseId)]);
    const exp = (rows as Record<string, any>[])[0];
    if (!exp) throw notFound('Expense not found');
    await assertMemberOfFamily(r.userId, Number(exp.family_id));
    await pool.execute('DELETE FROM care_expenses WHERE id = ?', [exp.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== CARE SHIFTS (ROSTER) ====================

export const shiftsRouter = Router();
shiftsRouter.use(requireAuth);

const shiftSchema = z.object({
  memberId: z.number().int(),
  startsAt: isoDate,
  endsAt: isoDate,
  notes: z.string().max(500).optional(),
});

function mapShift(r: Record<string, any>) {
  return {
    id: r.id,
    memberId: r.member_id,
    memberName: r.member_name ?? 'Family member',
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    notes: r.notes,
    status: r.status,
    createdAt: r.created_at,
  };
}

shiftsRouter.post('/families/:familyId/shifts', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = shiftSchema.parse(req.body);
    await assertMemberOfFamily(body.memberId, fa.familyId);
    const starts = norm(body.startsAt);
    const ends = norm(body.endsAt);
    if (new Date(ends.replace(' ', 'T')) <= new Date(starts.replace(' ', 'T'))) {
      res.status(400).json({ error: { code: 'INVALID_RANGE', message: 'End time must be after start time' } });
      return;
    }
    // conflict prevention: same member overlapping active shift
    const [conflicts] = await pool.execute(
      `SELECT id FROM care_shifts
       WHERE family_id = ? AND member_id = ? AND status IN ('SCHEDULED','ACTIVE')
         AND starts_at < ? AND ends_at > ? LIMIT 1`,
      [fa.familyId, body.memberId, ends, starts]
    );
    if ((conflicts as unknown[]).length > 0) {
      res.status(409).json({ error: { code: 'SHIFT_CONFLICT', message: 'That member already has an overlapping shift' } });
      return;
    }
    const [result] = await pool.execute(
      `INSERT INTO care_shifts (family_id, member_id, starts_at, ends_at, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
      [fa.familyId, body.memberId, starts, ends, body.notes ?? null, fa.userId]
    );
    const [rows] = await pool.execute(
      `SELECT s.*, p.full_name AS member_name FROM care_shifts s
       LEFT JOIN user_profiles p ON p.user_id = s.member_id WHERE s.id = ?`,
      [Number((result as { insertId: number }).insertId)]
    );
    res.status(201).json(mapShift((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

shiftsRouter.get('/families/:familyId/shifts', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const from = typeof req.query.from === 'string' ? req.query.from : '1970-01-01';
    const to = typeof req.query.to === 'string' ? req.query.to : '2999-12-31';
    const [rows] = await pool.execute(
      `SELECT s.*, p.full_name AS member_name FROM care_shifts s
       LEFT JOIN user_profiles p ON p.user_id = s.member_id
       WHERE s.family_id = ? AND DATE(s.starts_at) BETWEEN ? AND ?
       ORDER BY s.starts_at LIMIT 300`,
      [fa.familyId, from, to]
    );
    res.json({ items: (rows as Record<string, any>[]).map(mapShift) });
  } catch (err) {
    next(err);
  }
});

async function loadShift(id: number, userId: number) {
  const [rows] = await pool.execute('SELECT * FROM care_shifts WHERE id = ?', [id]);
  const shift = (rows as Record<string, any>[])[0];
  if (!shift) throw notFound('Shift not found');
  await assertMemberOfFamily(userId, Number(shift.family_id));
  return shift;
}

shiftsRouter.patch('/shifts/:shiftId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const shift = await loadShift(Number(req.params.shiftId), r.userId);
    const body = z
      .object({
        status: z.enum(['SCHEDULED', 'ACTIVE', 'COMPLETED', 'SWAPPED', 'CANCELLED']).optional(),
        notes: z.string().max(500).nullable().optional(),
        startsAt: isoDate.optional(),
        endsAt: isoDate.optional(),
      })
      .parse(req.body);
    const sets: string[] = [];
    const values: any[] = [];
    if (body.status !== undefined) { sets.push('status = ?'); values.push(body.status); }
    if (body.notes !== undefined) { sets.push('notes = ?'); values.push(body.notes); }
    if (body.startsAt !== undefined) { sets.push('starts_at = ?'); values.push(norm(body.startsAt)); }
    if (body.endsAt !== undefined) { sets.push('ends_at = ?'); values.push(norm(body.endsAt)); }
    if (sets.length > 0) {
      values.push(shift.id);
      await pool.execute(`UPDATE care_shifts SET ${sets.join(', ')} WHERE id = ?`, values);
    }
    const [rows] = await pool.execute(
      `SELECT s.*, p.full_name AS member_name FROM care_shifts s
       LEFT JOIN user_profiles p ON p.user_id = s.member_id WHERE s.id = ?`,
      [shift.id]
    );
    res.json(mapShift((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

shiftsRouter.post('/shifts/:shiftId/handover', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z.object({ toMember: z.number().int(), notes: z.string().min(1).max(1000) }).parse(req.body);
    const shift = await loadShift(Number(req.params.shiftId), r.userId);
    await assertMemberOfFamily(body.toMember, Number(shift.family_id));
    await pool.execute(
      'INSERT INTO shift_handover (shift_id, from_member, to_member, notes) VALUES (?, ?, ?, ?)',
      [shift.id, shift.member_id, body.toMember, body.notes]
    );
    await pool.execute(`UPDATE care_shifts SET member_id = ?, status = 'SWAPPED' WHERE id = ?`, [body.toMember, shift.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

shiftsRouter.delete('/shifts/:shiftId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const shift = await loadShift(Number(req.params.shiftId), r.userId);
    await pool.execute('DELETE FROM care_shifts WHERE id = ?', [shift.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== DOCUMENTS ====================

export const documentFileRouter = Router();

documentFileRouter.get('/documents/:documentId/file', async (req, res, next) => {
  try {
    const rawHeader = req.headers.authorization;
    const headerToken = rawHeader?.startsWith('Bearer ') ? rawHeader.slice(7).trim() : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const token = headerToken || queryToken;
    if (!token) throw unauthorized('Missing access token');

    let userId: number;
    try {
      userId = verifyAccessToken(token).sub;
    } catch {
      throw unauthorized('Invalid or expired access token');
    }

    const [rows] = await pool.execute('SELECT * FROM medical_documents WHERE id = ? AND is_revoked = 0', [
      Number(req.params.documentId),
    ]);
    const doc = (rows as Record<string, any>[])[0];
    if (!doc) throw notFound('Document not found');
    await assertMemberOfFamily(userId, Number(doc.family_id));

    const diskPath = doc.storage_key ? await resolveStoredFilePath(String(doc.storage_key)) : null;
    if (!diskPath) throw notFound('Uploaded file not found');

    res.setHeader('Content-Type', String(doc.content_type ?? 'application/octet-stream'));
    res.setHeader('Content-Disposition', `inline; filename="${String(doc.file_name ?? 'document').replace(/["\r\n]/g, '')}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(diskPath, (err) => {
      if (err && !res.headersSent) next(notFound('Document file not found'));
    });
  } catch (err) {
    next(err);
  }
});

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

function mapDocument(r: Record<string, any>) {
  const key = r.storage_key ? String(r.storage_key) : '';
  const hasRealFile = key.startsWith('chat/') || key.startsWith('chat_doc/') || key.startsWith('chat_videos_audio/');
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    title: r.title,
    category: r.category,
    fileName: r.file_name ?? null,
    contentType: r.content_type ?? null,
    sizeBytes: r.size_bytes !== null && r.size_bytes !== undefined ? Number(r.size_bytes) : null,
    fileUrl: hasRealFile ? `/api/v1/documents/${r.id}/file` : null,
    uploadedBy: r.uploaded_by,
    uploadedByName: r.uploaded_by_name ?? null,
    isRevoked: Boolean(r.is_revoked),
    createdAt: r.created_at,
  };
}

const docSchema = z.object({
  title: z.string().min(1).max(200),
  category: z.string().trim().min(1).max(80).default('OTHER'),
  fileName: z.string().min(1).max(255),
  storageKey: z.string().max(500).optional(),
  contentType: z.string().max(120).optional(),
  sizeBytes: z.number().int().min(0).max(25 * 1024 * 1024).optional(),
});

documentsRouter.post(
  '/families/:familyId/documents/upload',
  requireFamily,
  express.raw({ type: '*/*', limit: '25mb' }),
  async (req, res, next) => {
    try {
      const fa = req as unknown as FamilyAccess;
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buffer.length > MAX_MEDIA_BYTES) {
        throw badRequest('FILE_TOO_LARGE', 'File must be 25 MB or smaller');
      }
      const rawName = String(req.headers['x-file-name'] ?? req.query.name ?? `document-${Date.now()}`);
      const fileName = decodeURIComponent(rawName);
      const mimeType = String(req.headers['x-file-type'] ?? req.query.mime ?? req.headers['content-type'] ?? '');
      const saved = await saveMediaAsset({
        familyId: fa.familyId,
        fileName,
        mimeType,
        buffer,
      });
      res.status(201).json({
        storageKey: saved.storageKey,
        fileName: saved.fileName,
        contentType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        folder: saved.folder,
      });
    } catch (err) {
      next(err);
    }
  }
);

documentsRouter.post('/families/:familyId/documents', requireFamily, async (req, res, next) => {
  try {
    await ensureCareModuleSchema();
    const fa = req as unknown as FamilyAccess;
    const body = docSchema.parse(req.body);
    const safePrefix = `${fa.familyId}-`;
    const providedValid =
      body.storageKey &&
      (/^(?:chat|chat_doc|chat_videos_audio)\/\d+-[0-9a-f-]{36}\.[a-z0-9]{2,8}$/i.test(body.storageKey)) &&
      body.storageKey.split('/')[1]?.startsWith(safePrefix);
    const storageKey = providedValid
      ? body.storageKey!
      : `families/${fa.familyId}/docs/${Date.now()}-${body.fileName.replace(/[^\w.\-]/g, '_')}`;
    const [result] = await pool.execute(
      `INSERT INTO medical_documents (family_id, uploaded_by, title, category, file_name, storage_key, content_type, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [fa.familyId, fa.userId, body.title, body.category, body.fileName, storageKey, body.contentType ?? null, body.sizeBytes ?? null]
    );
    const id = Number((result as { insertId: number }).insertId);
    await pool.execute(
      'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
      [fa.familyId, fa.userId, 'DOCUMENT_UPLOADED', 'document', id]
    );
    const [rows] = await pool.execute(
      `SELECT d.*, p.full_name AS uploaded_by_name FROM medical_documents d
       LEFT JOIN user_profiles p ON p.user_id = d.uploaded_by WHERE d.id = ?`,
      [id]
    );
    const mapped = mapDocument((rows as Record<string, any>[])[0]);

    try {
      const uploaderName = String(mapped.uploadedByName ?? 'Family member');
      const catLabel = humanizeLabel(body.category);
      const chatMediaKey = providedValid ? path.posix.basename(storageKey.replace(/\\/g, '/')) : null;
      const ext = path.extname(body.fileName).replace('.', '').toLowerCase();
      const chatKind = chatMediaKey ? inferMediaKind(ext, body.contentType ?? '') : 'TEXT';
      const chatBody =
        `📎 Medical Document Shared by ${uploaderName}\n` +
        `Title: ${body.title}\n` +
        `Category: ${catLabel}` +
        `${!chatMediaKey ? `\nFile: ${body.fileName}` : ''}`;

      await emitFamilyGroupChatMessage({
        familyId: fa.familyId,
        senderId: fa.userId,
        bodyText: chatBody,
        kind: chatKind,
        mediaKey: chatMediaKey,
        mediaName: chatMediaKey ? body.fileName : null,
        mediaMime: chatMediaKey ? (body.contentType ?? 'application/octet-stream') : null,
        mediaSize: chatMediaKey ? (body.sizeBytes ?? null) : null,
      }).catch(() => {});

      await pool.execute(
        `INSERT IGNORE INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
         VALUES (?, 'DOCUMENT_ADDED', ?, ?, ?, ?)`,
        [
          fa.familyId,
          `Medical Document — ${body.title}`,
          `${uploaderName} shared ${body.title} (${catLabel})`,
          JSON.stringify({ documentId: id, category: body.category, fileName: body.fileName }),
          `doc:${id}:added`,
        ]
      ).catch(() => {});

      const spokenText = `Medical document shared by ${uploaderName}. Added ${body.title} under ${catLabel}.`;
      await publishReminderEvent({
        familyId: fa.familyId,
        eventType: 'alert:voice_notice',
        payload: {
          type: 'alert:voice_notice',
          familyId: fa.familyId,
          noticeKind: 'DOCUMENT_ADDED',
          title: `Document Shared · ${body.title}`,
          body: `${uploaderName} · ${catLabel} · ${body.fileName}`,
          spokenText,
          actorName: uploaderName,
          category: catLabel,
          docTitle: body.title,
          route: '/chat/group',
        },
      }).catch(() => {});
    } catch {
      /* non-blocking notification */
    }

    res.status(201).json(mapped);
  } catch (err) {
    next(err);
  }
});

documentsRouter.get('/families/:familyId/documents', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const [rows] = await pool.execute(
      `SELECT d.*, p.full_name AS uploaded_by_name FROM medical_documents d
       LEFT JOIN user_profiles p ON p.user_id = d.uploaded_by
       WHERE d.family_id = ? AND d.is_revoked = 0 ORDER BY d.created_at DESC LIMIT 300`,
      [fa.familyId]
    );
    res.json({ items: (rows as Record<string, any>[]).map(mapDocument) });
  } catch (err) {
    next(err);
  }
});

documentsRouter.delete('/documents/:documentId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const [rows] = await pool.execute('SELECT * FROM medical_documents WHERE id = ?', [Number(req.params.documentId)]);
    const doc = (rows as Record<string, any>[])[0];
    if (!doc) throw notFound('Document not found');
    await assertMemberOfFamily(r.userId, Number(doc.family_id));
    // Revoke rather than hard-delete: keeps audit trail, revokes access.
    await pool.execute('UPDATE medical_documents SET is_revoked = 1 WHERE id = ?', [doc.id]);
    await pool.execute(
      'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
      [doc.family_id, r.userId, 'DOCUMENT_REVOKED', 'document', doc.id]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
