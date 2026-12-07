import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireFamily, requireFamilyOrLinkedDoctor, type FamilyAccess } from '../middleware/family.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { getRealtimeStats } from '../realtime/hub.js';
import {
  ackDeviceReminderEvent,
  findActiveDeviceByToken,
  listUpcomingSchedulesForDevice,
  pairDeviceReminderToken,
  pollDeviceReminderEvents,
  revokeDeviceReminderByClientKey,
  revokeDeviceReminderByToken,
  updateDeviceReminderPreference,
} from '../utils/deviceReminders.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { isFamilyFeatureUnlocked, requireUserFeature } from '../utils/billing.js';
import { unauthorized } from '../utils/errors.js';
import { buildDailyReportPdf, type DailyReportPayload, type ReportSectionScope } from '../utils/pdfReport.js';
import { formatAlertDeadline, toUtcIso, tzNowParts, utcDateTimeStr } from '../utils/time.js';
import { ensureTodayCheckInsForFamily, getFamilyDayWindow, mapCheckIn } from './care.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

/** Single aggregated endpoint so the Home screen makes ONE request. */
dashboardRouter.get('/families/:familyId/overview', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    await ensureDoctorLinkSchema();
    const fa = req as unknown as FamilyAccess;
    const isDoctor = fa.role === 'DOCTOR';
    if (!isDoctor) {
      await ensureTodayCheckInsForFamily(fa.familyId, fa.userId).catch(() => { });
    }
    const dayWindow = await getFamilyDayWindow(fa.familyId);
    const dayStartUtc = utcDateTimeStr(dayWindow.startUtc);
    const dayEndUtc = utcDateTimeStr(dayWindow.endUtc);
    const localNow = tzNowParts(dayWindow.familyTz);
    const localTodayStr = localNow.dateStr;
    const todayDate =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : null;
    const targetDayStr = todayDate ?? localTodayStr;

    const [
      [familyRows],
      [todayRows],
      [alertRows],
      [taskRows],
      [apptRows],
      [stockRows],
      [checkInRows],
      [todayCheckInRows],
      [memberCount],
      [contacts],
    ] = await Promise.all([
      pool.execute('SELECT id, name, timezone FROM families WHERE id = ?', [fa.familyId]),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT o.id AS occurrence_id, o.medicine_id, o.scheduled_at, o.status,
                    m.name, m.dosage, m.food_note, m.image_url,
                    p.full_name AS confirmed_by_name
             FROM schedule_occurrences o
             JOIN medicines m ON m.id = o.medicine_id
             LEFT JOIN user_profiles p ON p.user_id = o.confirmed_by
             WHERE o.family_id = ? AND DATE(o.scheduled_at) = ?
             ORDER BY o.scheduled_at`,
          [fa.familyId, todayDate ?? localTodayStr]
        ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT a.id, a.status, a.scheduled_at, a.deadline_at, a.escalated_at, a.escalation_level, a.resolved_at,
                    m.name AS medicine_name, sp.full_name AS senior_name,
                    aa.member_id AS accepted_by_id, ap.full_name AS accepted_by_name, aa.accepted_at,
                    cu.call_outcome, cu.response_category, cu.submitted_at AS followup_at,
                    (SELECT COUNT(*) FROM evidence_files e WHERE e.call_update_id = cu.id) AS evidence_count
             FROM family_alerts a
             JOIN medicines m ON m.id = a.medicine_id
             LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
             LEFT JOIN alert_acceptances aa ON aa.alert_id = a.id
             LEFT JOIN user_profiles ap ON ap.user_id = aa.member_id
             LEFT JOIN call_updates cu ON cu.id = (SELECT MAX(id) FROM call_updates WHERE alert_id = a.id)
             WHERE a.family_id = ? AND a.status IN ('PENDING','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED','ESCALATED','MEDICINE_CONFIRMED','UNCONFIRMED')
               AND DATE(a.scheduled_at) <= ?
               AND (a.status != 'PENDING' OR a.scheduled_at <= ?)
               AND (a.status != 'MEDICINE_CONFIRMED' OR DATE(a.scheduled_at) = ?)
             ORDER BY a.scheduled_at`,
          [fa.familyId, targetDayStr, localNow.dateTimeStr, targetDayStr]
        ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT t.id, t.title, t.due_at, t.priority, p.full_name AS assigned_to_name
             FROM care_tasks t LEFT JOIN user_profiles p ON p.user_id = t.assigned_to
             WHERE t.family_id = ? AND t.status IN ('TODO','IN_PROGRESS')
             ORDER BY t.due_at IS NULL, t.due_at LIMIT 10`,
          [fa.familyId]
        ),
      pool.execute(
        `SELECT a.id, a.appointment_at, a.doctor_id, a.doctor_name, a.hospital, a.reason,
                d.name AS doc_name, d.phone AS doctor_phone, d.doctor_user_id, d.specialty
         FROM appointments a
         LEFT JOIN doctors d ON d.id = a.doctor_id
         WHERE a.family_id = ? AND a.status = 'SCHEDULED' AND DATE(a.appointment_at) >= ?
         ORDER BY a.appointment_at LIMIT 5`,
        [fa.familyId, localTodayStr]
      ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT id, name, quantity, unit, refill_threshold FROM medicine_inventory
             WHERE family_id = ? AND quantity <= refill_threshold`,
          [fa.familyId]
        ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT id, period, expected_at, status FROM check_ins
             WHERE family_id = ? AND user_id = ? AND status != 'SUBMITTED' AND expected_at >= ? AND expected_at < ?
             ORDER BY expected_at LIMIT 10`,
          [fa.familyId, fa.userId, dayStartUtc, dayEndUtc]
        ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
             LEFT JOIN user_profiles p ON p.user_id = c.user_id
             WHERE c.family_id = ? AND c.expected_at >= ? AND c.expected_at < ?
             ORDER BY FIELD(c.period, 'MORNING', 'AFTERNOON', 'NIGHT'), p.full_name, c.id`,
          [fa.familyId, dayStartUtc, dayEndUtc]
        ),
      pool.execute(
        `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND status = 'ACTIVE'`,
        [fa.familyId]
      ),
      isDoctor
        ? Promise.resolve([[]])
        : pool.execute(
          `SELECT name, phone, relation FROM emergency_contacts WHERE family_id = ? ORDER BY is_primary DESC`,
          [fa.familyId]
        ),
    ]);
    const family = (familyRows as Record<string, any>[])[0];

    const mapTime = (v: unknown) => {
      const s = String(v ?? '');
      return s.length >= 16 ? s.slice(11, 16) : s.slice(0, 5);
    };

    res.json({
      serverTime: new Date().toISOString(),
      family: { id: family.id, name: family.name, timezone: family.timezone },
      memberCount: Number((memberCount as Array<{ c: number }>)[0].c),
      todayMedicines: (todayRows as Record<string, any>[]).map((r) => ({
        occurrenceId: r.occurrence_id,
        medicineId: r.medicine_id,
        name: r.name,
        dosage: r.dosage,
        foodNote: r.food_note,
        imageUrl: r.image_url ?? null,
        scheduledAt: r.scheduled_at,
        time: mapTime(r.scheduled_at),
        status: r.status,
        takenBy: r.confirmed_by_name ?? null,
      })),
      activeAlerts: (alertRows as Record<string, any>[]).map((r) => ({
        id: r.id,
        status: r.status,
        scheduledAt: r.scheduled_at,
        deadlineAt: formatAlertDeadline(r, env.escalation.deadlineMin),
        escalatedAt: toUtcIso(r.escalated_at),
        escalationLevel: Number(r.escalation_level),
        medicineName: r.medicine_name,
        seniorName: r.senior_name ?? 'Family member',
        acceptanceStatus: r.accepted_by_id ? 'ACCEPTED' : 'PENDING',
        acceptedBy: r.accepted_by_name ?? null,
        acceptedAt: toUtcIso(r.accepted_at),
        callOutcome: r.call_outcome ?? null,
        responseCategory: r.response_category ?? null,
        followupAt: toUtcIso(r.followup_at),
        screenshotAttached: Number(r.evidence_count) > 0,
        medicineStatus: r.status === 'MEDICINE_CONFIRMED' ? 'CONFIRMED' : r.status === 'UNCONFIRMED' ? 'UNCONFIRMED' : 'NOT_CONFIRMED',
        resolvedAt: toUtcIso(r.resolved_at),
      })),
      pendingTasks: (taskRows as Record<string, any>[]).map((r) => ({
        id: r.id,
        title: r.title,
        dueAt: r.due_at,
        priority: r.priority,
        assignedToName: r.assigned_to_name,
      })),
      upcomingAppointments: (apptRows as Record<string, any>[]).map((r) => ({
        id: r.id,
        doctorId: r.doctor_id ? Number(r.doctor_id) : null,
        doctorUserId: r.doctor_user_id ? Number(r.doctor_user_id) : null,
        appointmentAt: r.appointment_at,
        doctorName: r.doctor_name ?? r.doc_name ?? null,
        doctorPhone: r.doctor_phone ?? null,
        specialty: r.specialty ?? null,
        hospital: r.hospital ?? r.doc_hospital ?? null,
        reason: r.reason,
      })),
      lowStock: (stockRows as Record<string, any>[]).map((r) => ({
        id: r.id,
        name: r.name,
        quantity: Number(r.quantity),
        unit: r.unit,
        refillThreshold: Number(r.refill_threshold),
      })),
      pendingCheckIns: (checkInRows as Record<string, any>[]).map((r) => ({
        id: Number(r.id),
        period: r.period,
        expectedAt: toUtcIso(r.expected_at),
      })),
      todayCheckIns: (todayCheckInRows as Record<string, any>[]).map(mapCheckIn),
      emergencyContacts: contacts,
    });
  } catch (err) {
    next(err);
  }
});

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clampDateSpan(startIso: string, endIso: string): { startDate: string; endDate: string } {
  const s = startIso <= endIso ? startIso : endIso;
  const e = startIso <= endIso ? endIso : startIso;
  const startMs = new Date(`${s}T00:00:00Z`).getTime();
  const endMs = new Date(`${e}T00:00:00Z`).getTime();
  const diffDays = Math.round((endMs - startMs) / 86_400_000);
  if (diffDays <= 62) return { startDate: s, endDate: e };
  const clampedStart = new Date(endMs - 62 * 86_400_000).toISOString().slice(0, 10);
  return { startDate: clampedStart, endDate: e };
}

export async function fetchDailyReportRangeData(
  fid: number,
  userId: number,
  rawStartDate: unknown,
  rawEndDate?: unknown
): Promise<{ familyName: string; report: DailyReportPayload }> {
  await ensureTodayCheckInsForFamily(fid, userId).catch(() => { });
  const reqStart = typeof rawStartDate === 'string' && ISO_DATE_RE.test(rawStartDate) ? rawStartDate : undefined;
  const reqEnd = typeof rawEndDate === 'string' && ISO_DATE_RE.test(rawEndDate) ? rawEndDate : reqStart;
  const startWindow = await getFamilyDayWindow(fid, reqStart);
  const endWindow = reqEnd && reqEnd !== startWindow.localDate
    ? await getFamilyDayWindow(fid, reqEnd)
    : startWindow;

  const { startDate, endDate } = clampDateSpan(startWindow.localDate, endWindow.localDate);
  const clampedStartWin = startDate === startWindow.localDate ? startWindow : await getFamilyDayWindow(fid, startDate);
  const clampedEndWin = endDate === endWindow.localDate ? endWindow : await getFamilyDayWindow(fid, endDate);
  const rangeStartUtc = utcDateTimeStr(clampedStartWin.startUtc);
  const rangeEndUtc = utcDateTimeStr(clampedEndWin.endUtc);

  const [
    [familyRows],
    [meds],
    [alerts],
    [checkins],
    [tasks],
    [appts],
    [expenses],
    [shifts],
    [health],
  ] = await Promise.all([
    pool.execute('SELECT name, timezone FROM families WHERE id = ?', [fid]),
    pool.execute(
      `SELECT o.id, o.medicine_id, o.scheduled_at, o.status, m.name, m.dosage, m.image_url,
              p.full_name AS confirmed_by_name
       FROM schedule_occurrences o JOIN medicines m ON m.id = o.medicine_id
       LEFT JOIN user_profiles p ON p.user_id = o.confirmed_by
       WHERE o.family_id = ? AND DATE(o.scheduled_at) BETWEEN ? AND ? ORDER BY o.scheduled_at`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT a.id, a.status, a.scheduled_at, a.escalation_level, m.name AS medicine_name,
              sp.full_name AS senior_name, ap.full_name AS accepted_by_name
       FROM family_alerts a
       JOIN medicines m ON m.id = a.medicine_id
       LEFT JOIN user_profiles sp ON sp.user_id = m.senior_user_id
       LEFT JOIN alert_acceptances aa ON aa.alert_id = a.id
       LEFT JOIN user_profiles ap ON ap.user_id = aa.member_id
       WHERE a.family_id = ? AND DATE(a.scheduled_at) BETWEEN ? AND ? ORDER BY a.scheduled_at`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT c.id, c.user_id, c.period, c.expected_at, c.status, c.response, c.responded_at, p.full_name AS member_name
       FROM check_ins c LEFT JOIN user_profiles p ON p.user_id = c.user_id
       WHERE c.family_id = ? AND c.expected_at >= ? AND c.expected_at < ?
       ORDER BY c.expected_at, FIELD(c.period, 'MORNING', 'AFTERNOON', 'NIGHT'), p.full_name, c.id`,
      [fid, rangeStartUtc, rangeEndUtc]
    ),
    pool.execute(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at, p.full_name AS assigned_to_name
       FROM care_tasks t LEFT JOIN user_profiles p ON p.user_id = t.assigned_to
       WHERE t.family_id = ? AND DATE(t.due_at) BETWEEN ? AND ? ORDER BY t.due_at`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT id, doctor_name, appointment_at, reason, status FROM appointments
       WHERE family_id = ? AND DATE(appointment_at) BETWEEN ? AND ? ORDER BY appointment_at`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT id, category, amount, spent_on, description FROM care_expenses
       WHERE family_id = ? AND spent_on BETWEEN ? AND ? ORDER BY spent_on DESC, id DESC`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT s.id, s.starts_at, s.ends_at, s.status, p.full_name AS member_name
       FROM care_shifts s LEFT JOIN user_profiles p ON p.user_id = s.member_id
       WHERE s.family_id = ? AND DATE(s.starts_at) BETWEEN ? AND ? ORDER BY s.starts_at`,
      [fid, startDate, endDate]
    ),
    pool.execute(
      `SELECT h.id, h.kind, h.value_num1, h.value_num2, h.unit, h.measured_at,
              p.full_name AS member_name
       FROM health_records h LEFT JOIN user_profiles p ON p.user_id = h.user_id
       WHERE h.family_id = ? AND DATE(h.measured_at) BETWEEN ? AND ? ORDER BY h.measured_at`,
      [fid, startDate, endDate]
    ),
  ]);

  const familyRow = (familyRows as Record<string, any>[])[0];
  const familyName = String(familyRow?.name ?? 'CareCircle Family');
  const familyTz = (familyRow?.timezone as string | null) ?? 'Asia/Kolkata';
  const nowLocal = tzNowParts(familyTz);
  const nowUtcMs = Date.now();

  const missing: Array<{ kind: string; label: string; detail: string; date?: string }> = [];
  for (const m of meds as Record<string, any>[]) {
    const schedStr = String(m.scheduled_at ?? '').slice(0, 19);
    if (m.status === 'SCHEDULED' && schedStr > nowLocal.dateTimeStr) continue;
    if (['SCHEDULED', 'NOTIFIED', 'MISSED', 'CANCELLED'].includes(String(m.status))) {
      missing.push({
        kind: 'MEDICINE',
        label: String(m.name),
        date: String(m.scheduled_at).slice(0, 10),
        detail: `scheduled ${String(m.scheduled_at).slice(11, 16)} — ${String(m.status).toLowerCase()}${m.confirmed_by_name ? ` (${m.confirmed_by_name})` : ''}`,
      });
    }
  }
  for (const a of alerts as Record<string, any>[]) {
    const schedStr = String(a.scheduled_at ?? '').slice(0, 19);
    if (a.status === 'PENDING' && schedStr > nowLocal.dateTimeStr) continue;
    if (!['MEDICINE_CONFIRMED', 'RESOLVED', 'CANCELLED'].includes(String(a.status))) {
      missing.push({
        kind: 'ALERT',
        label: `Alert: ${String(a.medicine_name ?? 'medicine')}`,
        date: String(a.scheduled_at).slice(0, 10),
        detail: `${String(a.status).toLowerCase()}${a.accepted_by_name ? ` — accepted by ${a.accepted_by_name}` : ' — nobody accepted yet'}`,
      });
    }
  }
  for (const c of checkins as Record<string, any>[]) {
    const expIso = toUtcIso(c.expected_at);
    const expMs = expIso ? new Date(expIso).getTime() : 0;
    if (c.status === 'EXPECTED' && expMs > nowUtcMs) continue;
    if (c.status !== 'SUBMITTED') {
      const pLabel = c.period === 'NIGHT' ? 'evening / night' : String(c.period).toLowerCase();
      missing.push({
        kind: 'CHECKIN',
        label: `Check-in: ${c.member_name ?? 'Member'} (${pLabel})`,
        date: String(c.expected_at).slice(0, 10),
        detail: `${String(c.status).toLowerCase()}${c.response ? ` — ${String(c.response).toLowerCase()}` : ''}`,
      });
    }
  }
  for (const t of tasks as Record<string, any>[]) {
    if (t.due_at && String(t.due_at).slice(0, 10) > nowLocal.dateStr) continue;
    if (t.status === 'TODO' || t.status === 'IN_PROGRESS') {
      missing.push({
        kind: 'TASK',
        label: String(t.title),
        date: t.due_at ? String(t.due_at).slice(0, 10) : undefined,
        detail: `${String(t.status).toLowerCase()}${t.assigned_to_name ? ` — ${t.assigned_to_name}` : ''}`,
      });
    }
  }
  for (const a of appts as Record<string, any>[]) {
    const apptStr = String(a.appointment_at ?? '').slice(0, 19);
    if (a.status === 'SCHEDULED' && apptStr > nowLocal.dateTimeStr) continue;
    if (a.status === 'SCHEDULED' || a.status === 'MISSED') {
      missing.push({
        kind: 'APPOINTMENT',
        label: `Appointment: ${String(a.doctor_name ?? 'doctor')}`,
        date: String(a.appointment_at).slice(0, 10),
        detail: `${String(a.status).toLowerCase()} at ${String(a.appointment_at).slice(11, 16)}`,
      });
    }
  }
  return {
    familyName,
    report: {
      date: startDate,
      endDate,
      medicines: meds as DailyReportPayload['medicines'],
      alerts: alerts as DailyReportPayload['alerts'],
      checkins: checkins as DailyReportPayload['checkins'],
      tasks: tasks as DailyReportPayload['tasks'],
      appointments: appts as DailyReportPayload['appointments'],
      expenses: expenses as DailyReportPayload['expenses'],
      shifts: shifts as DailyReportPayload['shifts'],
      health: health as DailyReportPayload['health'],
      missing,
    },
  };
}

/** Day-wise report: all workflows for a selected date + what is missing. */
dashboardRouter.get('/families/:familyId/daily-report', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const { report } = await fetchDailyReportRangeData(fa.familyId, fa.userId, req.query.date, req.query.date);
    res.json(report);
  } catch (err) {
    next(err);
  }
});

async function sendReportPdfResponse(req: Request, res: Response, next: NextFunction) {
  try {
    const fa = req as unknown as FamilyAccess;
    await requireUserFeature(fa.userId, fa.familyId, 'pdfExport');
    const startRaw = req.query.startDate ?? req.query.date;
    const endRaw = req.query.endDate ?? startRaw;
    const section: ReportSectionScope = req.query.section === 'attention' ? 'attention' : 'full';
    const { familyName, report } = await fetchDailyReportRangeData(fa.familyId, fa.userId, startRaw, endRaw);
    const pdf = buildDailyReportPdf({ ...report, familyName, section });
    const spanTag = report.endDate && report.endDate !== report.date ? `${report.date}_to_${report.endDate}` : report.date;
    const prefix = section === 'attention' ? 'carecircle-attention' : 'carecircle-report';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${prefix}-${spanTag}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  } catch (err) {
    next(err);
  }
}

/** Downloadable day-wise or custom date-range care report (full or Needs Attention) as PDF. */
dashboardRouter.get('/families/:familyId/daily-report/pdf', requireFamily, sendReportPdfResponse);
dashboardRouter.get('/families/:familyId/reports/pdf', requireFamily, sendReportPdfResponse);

// ==================== DEVICES ====================

export const devicesRouter = Router();
devicesRouter.use(requireAuth);

devicesRouter.post('/devices/register', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = zDevice.parse(req.body);
    // Upsert by unique fcm_token: re-registering moves the device to this user.
    await pool.execute(
      `INSERT INTO devices (user_id, platform, fcm_token, device_name, app_version, last_seen_at)
       VALUES (?, ?, ?, ?, ?, NOW(6))
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), device_name = VALUES(device_name),
         app_version = VALUES(app_version), last_seen_at = NOW(6), status = 'active'`,
      [r.userId, body.platform, body.fcmToken, body.deviceName ?? null, body.appVersion ?? null]
    );
    const [rows] = await pool.execute('SELECT * FROM devices WHERE fcm_token = ?', [body.fcmToken]);
    const dev = (rows as Record<string, any>[])[0];
    res.status(201).json({ id: dev.id, fcmToken: dev.fcm_token, platform: dev.platform });
  } catch (err) {
    next(err);
  }
});

const zDevice = z.object({
  fcmToken: z.string().min(10).max(512),
  platform: z.enum(['android', 'ios', 'web']).default('android'),
  deviceName: z.string().max(120).optional(),
  appVersion: z.string().max(32).optional(),
});

devicesRouter.delete('/devices/:deviceId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    await pool.execute('DELETE FROM devices WHERE id = ? AND user_id = ?', [Number(req.params.deviceId), r.userId]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const zDeviceReminderPair = z.object({
  clientKey: z.string().min(6).max(120),
  platform: z.enum(['android', 'ios', 'web']).default('android'),
  deviceName: z.string().max(120).optional().nullable(),
  familyId: z.number().int().positive().optional().nullable(),
  enabled: z.boolean().optional(),
  expoPushToken: z.string().min(10).max(512).optional().nullable(),
});

/** Pair this device/browser so due reminders and logged-out emergency SOS alerts continue seamlessly. */
devicesRouter.post('/devices/reminder-pair', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = zDeviceReminderPair.parse(req.body);
    const result = await pairDeviceReminderToken({
      userId: r.userId,
      familyId: body.familyId ?? null,
      clientKey: body.clientKey,
      platform: body.platform,
      deviceName: body.deviceName ?? null,
      enabled: body.enabled ?? true,
      expoPushToken: body.expoPushToken ?? null,
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

devicesRouter.patch('/devices/reminder-pair', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        clientKey: z.string().min(6).max(120),
        enabled: z.boolean().optional(),
        familyId: z.number().int().positive().optional().nullable(),
      })
      .parse(req.body);
    await updateDeviceReminderPreference({
      userId: r.userId,
      clientKey: body.clientKey,
      enabled: body.enabled,
      familyId: body.familyId,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

devicesRouter.delete('/devices/reminder-pair', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const clientKey =
      typeof req.query.clientKey === 'string'
        ? req.query.clientKey
        : typeof (req.body as Record<string, any>)?.clientKey === 'string'
          ? String((req.body as Record<string, any>).clientKey)
          : '';
    if (clientKey.length >= 6) {
      await revokeDeviceReminderByClientKey(r.userId, clientKey);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== PUBLIC DEVICE-SCOPED BACKGROUND REMINDERS ====================
// Strictly read-only/ack-scoped via high-entropy hashed X-Device-Token; zero write/chat/CRUD access.

export const deviceReminderPublicRouter = Router();

let activeDevicePolls = 0;

function getRecommendedPollIntervalMs(): number {
  const envOverride = Number(process.env.POLL_INTERVAL_MS ?? 0);
  if (Number.isFinite(envOverride) && envOverride >= 3_000) {
    return Math.min(30_000, Math.round(envOverride));
  }
  const { totalSockets } = getRealtimeStats();
  if (activeDevicePolls > 120 || totalSockets > 5_000) return 15_000;
  if (activeDevicePolls > 60 || totalSockets > 2_000) return 10_000;
  if (activeDevicePolls > 25 || totalSockets > 500) return 7_000;
  return 4_000;
}

// Per-device token limit avoids shared CGNAT / home Wi-Fi collisions while stopping abusive loops
deviceReminderPublicRouter.use(
  rateLimit({
    windowMs: 60_000,
    max: 90,
    keyPrefix: 'devrem_tok',
    keyFn: (req) => {
      const tok = String(req.header('x-device-token') ?? '').trim();
      return tok.length >= 16 ? tok.slice(-24) : (req.ip ?? 'unknown');
    },
  })
);
deviceReminderPublicRouter.use(rateLimit({ windowMs: 60_000, max: 6_000, keyPrefix: 'devrem_ip' }));

function extractDeviceToken(req: { header: (name: string) => string | undefined }): string {
  return String(req.header('x-device-token') ?? '').trim();
}

deviceReminderPublicRouter.get('/devices/reminders/status', async (req, res, next) => {
  try {
    const dev = await findActiveDeviceByToken(extractDeviceToken(req));
    if (!dev) throw unauthorized('Invalid or disabled device reminder token');
    res.json({
      ok: true,
      userId: dev.userId,
      phoneCode: dev.phoneCode,
      familyId: dev.familyId,
      familyName: dev.familyName,
      userName: dev.userName,
      heartSafeMode: dev.heartConditionSafe,
      soundVolume: dev.soundVolume,
      lastEventId: dev.lastEventId,
      pollIntervalMs: getRecommendedPollIntervalMs(),
      serverTimeMs: Date.now(),
    });
  } catch (err) {
    next(err);
  }
});

deviceReminderPublicRouter.get('/devices/reminders/poll', async (req, res, next) => {
  activeDevicePolls += 1;
  try {
    const dev = await findActiveDeviceByToken(extractDeviceToken(req));
    if (!dev) throw unauthorized('Invalid or disabled device reminder token');
    const unlocked = !dev.familyId || (await isFamilyFeatureUnlocked(dev.familyId, 'backgroundReminders'));
    const afterIdRaw = Number(req.query.afterId ?? 0);
    const afterId = Number.isFinite(afterIdRaw) && afterIdRaw > 0 ? Math.floor(afterIdRaw) : 0;
    const result = await pollDeviceReminderEvents({ device: dev, afterId });
    const events = unlocked
      ? result.events
      : result.events.filter(
        (ev) =>
          ev?.type === 'alert:sos' ||
          ev?.type === 'alert:sos:location' ||
          ev?.type === 'alert:sos:updated' ||
          (ev?.type === 'alert:voice_notice' && ev?.noticeKind === 'CHECKIN_OVERDUE') ||
          ev?.type === 'call:invite' ||
          ev?.type === 'call:status' ||
          ev?.type === 'chat:message'
      );
    res.json({
      ok: true,
      locked: !unlocked,
      serverTimeMs: Date.now(),
      pollIntervalMs: getRecommendedPollIntervalMs(),
      userId: dev.userId,
      phoneCode: dev.phoneCode,
      familyId: dev.familyId,
      familyName: dev.familyName,
      userName: dev.userName,
      heartSafeMode: dev.heartConditionSafe,
      soundVolume: dev.soundVolume,
      latestEventId: result.latestEventId,
      events,
    });
  } catch (err) {
    next(err);
  } finally {
    activeDevicePolls = Math.max(0, activeDevicePolls - 1);
  }
});

deviceReminderPublicRouter.get('/devices/reminders/upcoming', async (req, res, next) => {
  try {
    const dev = await findActiveDeviceByToken(extractDeviceToken(req));
    if (!dev) throw unauthorized('Invalid or disabled device reminder token');
    if (dev.familyId && !(await isFamilyFeatureUnlocked(dev.familyId, 'backgroundReminders'))) {
      res.json({
        ok: true,
        locked: true,
        serverTimeMs: Date.now(),
        familyId: dev.familyId,
        familyName: dev.familyName,
        userName: dev.userName,
        items: [],
      });
      return;
    }
    const items = await listUpcomingSchedulesForDevice(dev);
    res.json({
      ok: true,
      serverTimeMs: Date.now(),
      familyId: dev.familyId,
      familyName: dev.familyName,
      userName: dev.userName,
      items,
    });
  } catch (err) {
    next(err);
  }
});

deviceReminderPublicRouter.post('/devices/reminders/ack', async (req, res, next) => {
  try {
    const dev = await findActiveDeviceByToken(extractDeviceToken(req));
    if (!dev) throw unauthorized('Invalid or disabled device reminder token');
    const body = z.object({ eventId: z.number().int().positive() }).parse(req.body);
    await ackDeviceReminderEvent(dev.id, body.eventId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

deviceReminderPublicRouter.post('/devices/reminders/unpair', async (req, res, next) => {
  try {
    await revokeDeviceReminderByToken(extractDeviceToken(req));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
