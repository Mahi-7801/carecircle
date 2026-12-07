import { Router } from 'express';
import type mysql from 'mysql2/promise';
import { z } from 'zod';
import { pool, withTransaction } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import {
  assertMemberOfFamily,
  assertMemberOrLinkedDoctor,
  requireFamily,
  requireFamilyOrLinkedDoctor,
  type FamilyAccess,
} from '../middleware/family.js';
import { broadcastToFamily, broadcastToFamilyAndDoctors, broadcastToPairedDevices, publishReminderEvent } from '../realtime/hub.js';
import { ensureDoctorLinkSchema, linkDoctorRecord } from '../utils/doctorLink.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { formatTimeLabel, toUtcIso, tzCalendarParts, tzNowParts, utcDateTimeStr, zonedDateTimeToUtc } from '../utils/time.js';
import { triggerAppointmentReminderCheck, triggerOutboxSend } from '../workers/index.js';
import { emitAppointmentChatAlert, emitInsertedChatMessages, insertSosChatMessagesInTx, type SosChatDelivery } from './chat.js';

export const checkInsRouter = Router();
checkInsRouter.use(requireAuth);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/);

const PERIOD_LABELS: Record<'MORNING' | 'AFTERNOON' | 'NIGHT', string> = {
  MORNING: 'Morning',
  AFTERNOON: 'Afternoon',
  NIGHT: 'Evening / Night',
};

const DAILY_SLOTS: Array<{ period: 'MORNING' | 'AFTERNOON' | 'NIGHT'; time: string }> = [
  { period: 'MORNING', time: '09:00:00' },
  { period: 'AFTERNOON', time: '14:00:00' },
  { period: 'NIGHT', time: '21:00:00' },
];

export function mapCheckIn(r: Record<string, any>) {
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    userId: Number(r.user_id),
    fullName: r.full_name ?? 'Family member',
    avatarUrl: r.avatar_url ?? null,
    period: r.period as 'MORNING' | 'AFTERNOON' | 'NIGHT',
    expectedAt: toUtcIso(r.expected_at),
    response: r.response ?? null,
    note: r.note ?? null,
    status: r.status,
    respondedAt: toUtcIso(r.responded_at),
  };
}

function mapEmergency(e: Record<string, any>) {
  return {
    id: Number(e.id),
    familyId: Number(e.family_id),
    familyName: e.family_name ?? undefined,
    userId: Number(e.user_id),
    triggeredByName: e.full_name ?? 'Family member',
    fullName: e.full_name ?? 'Family member',
    type: e.type,
    status: e.status,
    message: e.message ?? null,
    latitude: e.latitude !== null && e.latitude !== undefined ? Number(e.latitude) : null,
    longitude: e.longitude !== null && e.longitude !== undefined ? Number(e.longitude) : null,
    locationShared: Boolean(e.location_shared),
    locationAddress: e.location_address ? String(e.location_address) : null,
    locationUpdatedAt: toUtcIso(e.location_updated_at),
    createdAt: toUtcIso(e.created_at),
    ackBy: e.ack_by ? Number(e.ack_by) : null,
    ackAt: toUtcIso(e.ack_at),
    resolvedAt: toUtcIso(e.resolved_at),
  };
}

let emergencyColsPromise: Promise<void> | null = null;
async function ensureEmergencyLocationColumns(): Promise<void> {
  if (!emergencyColsPromise) {
    emergencyColsPromise = (async () => {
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
          /* ignore concurrent alteration */
        }
      }
    })().catch(() => {
      emergencyColsPromise = null;
    });
  }
  return emergencyColsPromise;
}

const geoCache = new Map<string, { address: string | null; expiresAt: number }>();

async function resolveAddressFromCoords(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
  provided?: string | null
): Promise<string | null> {
  const cleanProvided = provided?.trim();
  if (cleanProvided) return cleanProvided.slice(0, 255);
  if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }
  const cacheKey = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
  const cached = geoCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.address;

  let resolved: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  }, 2200);
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(latitude))}&lon=${encodeURIComponent(String(longitude))}&zoom=16&addressdetails=1`,
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'CareCircleEmergencyApp/1.0',
        },
      }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        name?: string;
        display_name?: string;
        address?: Record<string, string | undefined>;
      };
      const a = data.address;
      if (a) {
        const parts: string[] = [];
        for (const cand of [
          a.neighbourhood || a.suburb || a.residential || a.road || data.name,
          a.city_district || a.town || a.city || a.village,
          a.state,
        ]) {
          const clean = cand?.trim();
          if (clean && !parts.some((p) => p.toLowerCase() === clean.toLowerCase())) {
            parts.push(clean);
          }
          if (parts.length >= 3) break;
        }
        if (parts.length > 0) resolved = parts.join(', ').slice(0, 255);
      }
      if (!resolved && data.display_name) {
        resolved = data.display_name.split(',').slice(0, 3).join(', ').trim().slice(0, 255) || null;
      }
    }
  } catch {
    /* non-blocking offline/network reverse geocode fallback */
  } finally {
    clearTimeout(timer);
  }

  if (!resolved) {
    const bdcCtrl = new AbortController();
    const bdcTimer = setTimeout(() => {
      try {
        bdcCtrl.abort();
      } catch {
        /* ignore */
      }
    }, 2000);
    try {
      const bdcRes = await fetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(String(latitude))}&longitude=${encodeURIComponent(String(longitude))}&localityLanguage=en`,
        { signal: bdcCtrl.signal, headers: { Accept: 'application/json' } }
      );
      if (bdcRes.ok) {
        const bdc = (await bdcRes.json()) as {
          locality?: string;
          city?: string;
          principalSubdivision?: string;
        };
        const parts: string[] = [];
        for (const cand of [bdc.locality, bdc.city, bdc.principalSubdivision]) {
          const clean = cand?.trim();
          if (clean && !parts.some((p) => p.toLowerCase() === clean.toLowerCase())) {
            parts.push(clean);
          }
          if (parts.length >= 3) break;
        }
        if (parts.length > 0) resolved = parts.join(', ').slice(0, 255);
      }
    } catch {
      /* ignore secondary geocode failure */
    } finally {
      clearTimeout(bdcTimer);
    }
  }

  if (geoCache.size > 2000) geoCache.clear();
  geoCache.set(cacheKey, { address: resolved, expiresAt: Date.now() + 10 * 60_000 });
  return resolved;
}

async function loadMappedEmergency(eventId: number) {
  const [rows] = await pool.execute(
    `SELECT e.*, p.full_name, f.name AS family_name
     FROM emergency_events e
     JOIN families f ON f.id = e.family_id
     LEFT JOIN user_profiles p ON p.user_id = e.user_id
     WHERE e.id = ?`,
    [eventId]
  );
  const row = (rows as Record<string, any>[])[0];
  return row ? mapEmergency(row) : null;
}

/** Resolve `[startUtc, endUtc)` and calendar date string in the family's timezone. */
export async function getFamilyDayWindow(familyId: number, dateOverride?: string): Promise<{
  familyTz: string;
  localDate: string;
  startUtc: Date;
  endUtc: Date;
}> {
  const [famRows] = await pool.execute(`SELECT timezone FROM families WHERE id = ?`, [familyId]);
  const familyTz = (famRows as Array<{ timezone?: string | null }>)[0]?.timezone ?? 'Asia/Kolkata';
  let localDate = dateOverride;
  if (!localDate) {
    const parts = tzCalendarParts(new Date(), familyTz);
    const pad = (n: number) => String(n).padStart(2, '0');
    localDate = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  }
  const startUtc = zonedDateTimeToUtc(localDate, '00:00:00', familyTz);
  const endUtc = new Date(startUtc.getTime() + 24 * 3600_000);
  return { familyTz, localDate, startUtc, endUtc };
}

/** Idempotently ensure today's Morning/Afternoon/Evening check-in slots exist for EVERY active family member. */
export async function ensureTodayCheckInsForFamily(familyId: number, fallbackUserId?: number): Promise<void> {
  const [{ familyTz, localDate, startUtc, endUtc }, [memberRows]] = await Promise.all([
    getFamilyDayWindow(familyId),
    pool.execute(
      `SELECT user_id FROM family_members
       WHERE family_id = ? AND status = 'ACTIVE'
       ORDER BY FIELD(role, 'SENIOR', 'ADMIN', 'CAREGIVER', 'MEMBER'), joined_at`,
      [familyId]
    ),
  ]);
  const memberIds = (memberRows as Array<{ user_id: number }>).map((r) => Number(r.user_id));
  if (memberIds.length === 0 && fallbackUserId) {
    memberIds.push(fallbackUserId);
  } else if (fallbackUserId && !memberIds.includes(fallbackUserId)) {
    memberIds.push(fallbackUserId);
  }
  if (memberIds.length === 0) return;

  const [existingRows] = await pool.execute(
    `SELECT user_id, period FROM check_ins WHERE family_id = ? AND expected_at >= ? AND expected_at < ?`,
    [familyId, utcDateTimeStr(startUtc), utcDateTimeStr(endUtc)]
  );
  const existingKeys = new Set(
    (existingRows as Array<{ user_id: number; period: string }>).map((r) => `${Number(r.user_id)}:${String(r.period)}`)
  );

  for (const uid of memberIds) {
    for (const slot of DAILY_SLOTS) {
      if (existingKeys.has(`${uid}:${slot.period}`)) continue;
      const expectedUtc = zonedDateTimeToUtc(localDate, slot.time, familyTz);
      await pool.execute(
        `INSERT IGNORE INTO check_ins (family_id, user_id, period, expected_at) VALUES (?, ?, ?, ?)`,
        [familyId, uid, slot.period, utcDateTimeStr(expectedUtc)]
      );
    }
  }
}

async function emitCheckInUpdated(familyId: number, checkIn: ReturnType<typeof mapCheckIn>): Promise<void> {
  await broadcastToFamily(familyId, {
    type: 'checkin:updated',
    familyId,
    checkIn,
  }).catch(() => { });
}

checkInsRouter.post('/families/:familyId/check-ins', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({ period: z.enum(['MORNING', 'AFTERNOON', 'NIGHT']), expectedAt: isoDate, userId: z.number().int().optional() })
      .parse(req.body);
    const targetUser = body.userId ?? fa.userId;
    await assertMemberOfFamily(targetUser, fa.familyId);
    const { familyTz } = await getFamilyDayWindow(fa.familyId);
    const [datePart, rawTime = '09:00:00'] = body.expectedAt.split(/[T ]/);
    const timePart = /^\d{2}:\d{2}$/.test(rawTime) ? `${rawTime}:00` : rawTime;
    const expectedUtcStr = utcDateTimeStr(zonedDateTimeToUtc(datePart, timePart, familyTz));

    try {
      const [result] = await pool.execute(
        `INSERT INTO check_ins (family_id, user_id, period, expected_at) VALUES (?, ?, ?, ?)`,
        [fa.familyId, targetUser, body.period, expectedUtcStr]
      );
      const [rows] = await pool.execute(
        `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
         LEFT JOIN user_profiles p ON p.user_id = c.user_id WHERE c.id = ?`,
        [Number((result as { insertId: number }).insertId)]
      );
      const created = mapCheckIn((rows as Record<string, any>[])[0]);
      void emitCheckInUpdated(fa.familyId, created);
      res.status(201).json(created);
    } catch (e) {
      if ((e as { errno?: number }).errno === 1062) {
        throw conflict('EXISTS', 'A check-in already exists for that time');
      }
      throw e;
    }
  } catch (err) {
    next(err);
  }
});

checkInsRouter.get('/families/:familyId/check-ins', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    await ensureTodayCheckInsForFamily(fa.familyId, fa.userId);
    const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '1970-01-01';
    const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '2999-12-31';
    let rows: Record<string, any>[];
    if (from > '1970-01-02' && to < '2999-12-30') {
      const [{ familyTz }] = await Promise.all([getFamilyDayWindow(fa.familyId)]);
      const startUtc = zonedDateTimeToUtc(from, '00:00:00', familyTz);
      const endUtc = new Date(zonedDateTimeToUtc(to, '00:00:00', familyTz).getTime() + 24 * 3600_000);
      const [r] = await pool.execute(
        `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
         LEFT JOIN user_profiles p ON p.user_id = c.user_id
         WHERE c.family_id = ? AND c.expected_at >= ? AND c.expected_at < ?
         ORDER BY c.expected_at DESC, c.id DESC LIMIT 300`,
        [fa.familyId, utcDateTimeStr(startUtc), utcDateTimeStr(endUtc)]
      );
      rows = r as Record<string, any>[];
    } else {
      const [r] = await pool.execute(
        `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
         LEFT JOIN user_profiles p ON p.user_id = c.user_id
         WHERE c.family_id = ? AND DATE(c.expected_at) BETWEEN ? AND ?
         ORDER BY c.expected_at DESC, c.id DESC LIMIT 300`,
        [fa.familyId, from, to]
      );
      rows = r as Record<string, any>[];
    }
    res.json({ items: rows.map(mapCheckIn) });
  } catch (err) {
    next(err);
  }
});

function formatSosChatText(
  rawMessage?: string | null,
  latitude?: number | null,
  longitude?: number | null,
  locationShared?: boolean,
  locationAddress?: string | null
): string {
  const clean = rawMessage?.trim();
  const base = !clean
    ? '🚨 SOS: I need help!'
    : clean.toLowerCase().includes('i need help')
      ? clean.startsWith('🚨')
        ? clean
        : `🚨 SOS: ${clean}`
      : `🚨 SOS: I need help! — ${clean}`;
  if (locationShared && latitude != null && longitude != null) {
    const latStr = Number(latitude).toFixed(5);
    const lngStr = Number(longitude).toFixed(5);
    const areaBit = locationAddress?.trim() ? `${locationAddress.trim()} · ` : '';
    if (!base.includes('maps.google.com') && !base.includes('Location:')) {
      return `${base}\n📍 Live Location: ${areaBit}https://maps.google.com/?q=${latStr},${lngStr}`;
    }
  }
  return base;
}

async function createSosWithChatInTx(
  conn: mysql.PoolConnection,
  params: {
    familyId: number;
    senderId: number;
    type?: 'SOS' | 'FALL' | 'MEDICAL' | 'OTHER';
    eventMessage: string | null;
    chatMessage?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    locationShared?: boolean;
    locationAddress?: string | null;
    outboxTitle?: string;
    outboxBody?: string;
    extraPayload?: Record<string, unknown>;
  }
): Promise<{ emergencyId: number; chatDeliveries: SosChatDelivery[] }> {
  await ensureEmergencyLocationColumns();
  const hasCoords = Boolean(params.locationShared && params.latitude != null && params.longitude != null);
  const [sosRes] = await conn.execute(
    `INSERT INTO emergency_events (family_id, user_id, type, status, message, latitude, longitude, location_shared, location_address, location_updated_at, created_at)
     VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6))`,
    [
      params.familyId,
      params.senderId,
      params.type ?? 'SOS',
      params.eventMessage ? params.eventMessage.slice(0, 500) : null,
      hasCoords ? (params.latitude ?? null) : null,
      hasCoords ? (params.longitude ?? null) : null,
      hasCoords ? 1 : 0,
      hasCoords ? (params.locationAddress?.trim().slice(0, 255) || null) : null,
      hasCoords ? utcDateTimeStr(new Date()) : null,
    ]
  );
  const emergencyId = Number((sosRes as { insertId: number }).insertId);

  await conn.execute(
    `INSERT INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
     VALUES (?, 'SOS_ALERT', ?, ?, ?, ?)`,
    [
      params.familyId,
      params.outboxTitle ?? 'SOS emergency alert',
      params.outboxBody ?? params.eventMessage ?? 'I need help!',
      JSON.stringify({ eventId: emergencyId, locationAddress: params.locationAddress ?? null, ...(params.extraPayload ?? {}) }),
      `sos:${emergencyId}`,
    ]
  );

  const chatDeliveries = await insertSosChatMessagesInTx(
    conn,
    params.familyId,
    params.senderId,
    formatSosChatText(
      params.chatMessage ?? params.eventMessage,
      params.latitude,
      params.longitude,
      params.locationShared,
      params.locationAddress
    )
  );
  return { emergencyId, chatDeliveries };
}

async function broadcastSosAndChat(
  familyId: number,
  senderId: number,
  emergencyId: number,
  chatDeliveries: SosChatDelivery[]
) {
  const emergencyEvent = await loadMappedEmergency(emergencyId);
  if (emergencyEvent) {
    await publishReminderEvent({
      familyId,
      excludeUserId: senderId,
      eventType: 'alert:sos',
      emergencyId,
      payload: { type: 'alert:sos', familyId, event: emergencyEvent },
    }).catch(() => { });
  }
  await emitInsertedChatMessages(familyId, senderId, chatDeliveries);
  void triggerOutboxSend().catch(() => { });
  return emergencyEvent;
}

async function submitCheckInResponse(params: {
  checkInId: number;
  familyId: number;
  actorUserId: number;
  response: 'FINE' | 'NEEDS_HELP';
  note?: string;
  latitude?: number | null;
  longitude?: number | null;
  locationShared?: boolean;
  locationAddress?: string | null;
}) {
  const { checkInId, familyId, actorUserId, response, note, latitude, longitude, locationShared, locationAddress } = params;
  const cleanNote = note?.trim() || undefined;
  const hasCoords = Boolean(response === 'NEEDS_HELP' && locationShared && latitude != null && longitude != null);
  const resolvedAddress = hasCoords
    ? await resolveAddressFromCoords(latitude, longitude, locationAddress)
    : null;

  const sosResult = await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE check_ins SET response = ?, note = ?, status = 'SUBMITTED', responded_at = UTC_TIMESTAMP() WHERE id = ?`,
      [response, cleanNote ?? null, checkInId]
    );
    if (response !== 'NEEDS_HELP') return null;

    const [[ciRows], [actorRows]] = await Promise.all([
      conn.execute(
        `SELECT c.user_id, c.period, p.full_name FROM check_ins c
         LEFT JOIN user_profiles p ON p.user_id = c.user_id WHERE c.id = ?`,
        [checkInId]
      ),
      conn.execute(`SELECT full_name FROM user_profiles WHERE user_id = ?`, [actorUserId]),
    ]);
    const ciInfo = (ciRows as Array<{ user_id: number; period: 'MORNING' | 'AFTERNOON' | 'NIGHT'; full_name?: string | null }>)[0];
    const ownerId = Number(ciInfo?.user_id ?? actorUserId);
    const ownerName = ciInfo?.full_name ?? 'Family member';
    const actorName = (actorRows as Array<{ full_name?: string | null }>)[0]?.full_name ?? 'Family member';
    const periodWord = PERIOD_LABELS[ciInfo?.period ?? 'MORNING'];
    const baseMsg =
      actorUserId === ownerId
        ? `${ownerName} needs urgent help (${periodWord} Check-in)`
        : `${actorName} reported ${ownerName} needs urgent help (${periodWord} Check-in)`;
    const sosMsg = cleanNote ? `${baseMsg}: ${cleanNote}` : `${baseMsg}!`;

    return createSosWithChatInTx(conn, {
      familyId,
      senderId: actorUserId,
      type: 'SOS',
      eventMessage: sosMsg,
      chatMessage: sosMsg,
      latitude: hasCoords ? latitude : null,
      longitude: hasCoords ? longitude : null,
      locationShared: hasCoords,
      locationAddress: resolvedAddress,
      outboxTitle: 'Emergency Help Requested',
      outboxBody: hasCoords
        ? `${sosMsg} Location: ${resolvedAddress ? `${resolvedAddress} — ` : ''}https://maps.google.com/?q=${Number(latitude).toFixed(5)},${Number(longitude).toFixed(5)}`
        : sosMsg,
      extraPayload: { checkInId },
    });
  });

  const [updated] = await pool.execute(
    `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
     LEFT JOIN user_profiles p ON p.user_id = c.user_id WHERE c.id = ?`,
    [checkInId]
  );
  const mappedCheckIn = mapCheckIn((updated as Record<string, any>[])[0]);
  void emitCheckInUpdated(familyId, mappedCheckIn);

  if (sosResult) {
    await broadcastSosAndChat(familyId, actorUserId, sosResult.emergencyId, sosResult.chatDeliveries);
  }
  return mappedCheckIn;
}

const optionalLatSchema = z.preprocess((v) => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= -90 && n <= 90 ? n : undefined;
}, z.number().min(-90).max(90).optional());

const optionalLngSchema = z.preprocess((v) => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= -180 && n <= 180 ? n : undefined;
}, z.number().min(-180).max(180).optional());

const boolishSchema = z.preprocess((v) => v === true || v === 1 || v === '1' || v === 'true', z.boolean());

checkInsRouter.post('/families/:familyId/check-ins/quick', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        period: z.enum(['MORNING', 'AFTERNOON', 'NIGHT']),
        response: z.enum(['FINE', 'NEEDS_HELP']),
        note: z.string().max(500).nullish(),
        latitude: optionalLatSchema,
        longitude: optionalLngSchema,
        locationShared: boolishSchema,
        locationAddress: z.string().nullish().transform((v) => (typeof v === 'string' ? v.trim().slice(0, 255) : null)),
      })
      .parse(req.body);

    await ensureTodayCheckInsForFamily(fa.familyId, fa.userId);
    const { familyTz, localDate, startUtc, endUtc } = await getFamilyDayWindow(fa.familyId);

    const [rows] = await pool.execute(
      `SELECT c.*, p.full_name, p.avatar_url FROM check_ins c
       LEFT JOIN user_profiles p ON p.user_id = c.user_id
       WHERE c.family_id = ? AND c.user_id = ? AND c.period = ? AND c.expected_at >= ? AND c.expected_at < ?
       ORDER BY c.expected_at DESC LIMIT 1`,
      [fa.familyId, fa.userId, body.period, utcDateTimeStr(startUtc), utcDateTimeStr(endUtc)]
    );
    const existing = (rows as Record<string, any>[])[0];
    let checkInId = existing ? Number(existing.id) : 0;

    if (existing && existing.status === 'SUBMITTED') {
      if (existing.response === body.response && !body.note?.trim()) {
        res.json(mapCheckIn(existing));
        return;
      }
      // Allow escalating from FINE to NEEDS_HELP via quick shortcut even after morning/afternoon tap.
      if (body.response !== 'NEEDS_HELP') {
        res.json(mapCheckIn(existing));
        return;
      }
    }

    if (!checkInId) {
      const slotTime = DAILY_SLOTS.find((s) => s.period === body.period)?.time ?? '09:00:00';
      const expectedStr = utcDateTimeStr(zonedDateTimeToUtc(localDate, slotTime, familyTz));
      await pool.execute(
        `INSERT IGNORE INTO check_ins (family_id, user_id, period, expected_at) VALUES (?, ?, ?, ?)`,
        [fa.familyId, fa.userId, body.period, expectedStr]
      );
      const [createdRows] = await pool.execute(
        `SELECT id FROM check_ins WHERE family_id = ? AND user_id = ? AND expected_at = ? LIMIT 1`,
        [fa.familyId, fa.userId, expectedStr]
      );
      checkInId = Number((createdRows as Array<{ id: number }>)[0]?.id ?? 0);
      if (!checkInId) {
        const [ins] = await pool.execute(
          `INSERT INTO check_ins (family_id, user_id, period, expected_at) VALUES (?, ?, ?, ?)`,
          [fa.familyId, fa.userId, body.period, utcDateTimeStr(new Date())]
        );
        checkInId = Number((ins as { insertId: number }).insertId);
      }
    }

    const mapped = await submitCheckInResponse({
      checkInId,
      familyId: fa.familyId,
      actorUserId: fa.userId,
      response: body.response,
      note: body.note ?? undefined,
      latitude: body.latitude,
      longitude: body.longitude,
      locationShared: body.locationShared,
      locationAddress: body.locationAddress ?? undefined,
    });
    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

checkInsRouter.post('/check-ins/:checkInId/respond', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        response: z.enum(['FINE', 'NEEDS_HELP']),
        note: z.string().max(500).nullish(),
        latitude: optionalLatSchema,
        longitude: optionalLngSchema,
        locationShared: boolishSchema,
        locationAddress: z.string().nullish().transform((v) => (typeof v === 'string' ? v.trim().slice(0, 255) : null)),
      })
      .parse(req.body);
    const id = Number(req.params.checkInId);
    const [rows] = await pool.execute('SELECT * FROM check_ins WHERE id = ?', [id]);
    const ci = (rows as Record<string, any>[])[0];
    if (!ci) throw notFound('Check-in not found');
    await assertMemberOfFamily(r.userId, Number(ci.family_id));
    if (ci.status === 'SUBMITTED') throw conflict('ALREADY_SUBMITTED', 'This check-in was already answered');

    const mappedCheckIn = await submitCheckInResponse({
      checkInId: id,
      familyId: Number(ci.family_id),
      actorUserId: r.userId,
      response: body.response,
      note: body.note ?? undefined,
      latitude: body.latitude,
      longitude: body.longitude,
      locationShared: body.locationShared,
      locationAddress: body.locationAddress ?? undefined,
    });
    res.json(mappedCheckIn);
  } catch (err) {
    next(err);
  }
});

// ==================== EMERGENCY / SOS ====================

export const emergencyRouter = Router();
emergencyRouter.use(requireAuth);

emergencyRouter.post('/families/:familyId/emergency', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        type: z.enum(['SOS', 'FALL', 'MEDICAL', 'OTHER']).nullish().transform((v) => v ?? 'SOS'),
        message: z.string().nullish().transform((v) => (typeof v === 'string' ? v.trim().slice(0, 500) : null)),
        latitude: optionalLatSchema,
        longitude: optionalLngSchema,
        locationShared: boolishSchema,
        locationAddress: z.string().nullish().transform((v) => (typeof v === 'string' ? v.trim().slice(0, 255) : null)),
      })
      .parse(req.body);

    const hasCoords = Boolean(body.locationShared && body.latitude != null && body.longitude != null);
    const resolvedAddress = hasCoords
      ? await resolveAddressFromCoords(body.latitude, body.longitude, body.locationAddress)
      : null;

    const sosResult = await withTransaction((conn) =>
      createSosWithChatInTx(conn, {
        familyId: fa.familyId,
        senderId: fa.userId,
        type: body.type,
        eventMessage: body.message?.trim() || 'I need help! (Emergency SOS)',
        chatMessage: body.message ?? undefined,
        latitude: hasCoords ? body.latitude : null,
        longitude: hasCoords ? body.longitude : null,
        locationShared: hasCoords,
        locationAddress: resolvedAddress,
        outboxTitle: 'SOS emergency alert',
        outboxBody: hasCoords
          ? `${body.message?.trim() || 'I need help!'} Location: ${resolvedAddress ? `${resolvedAddress} — ` : ''}https://maps.google.com/?q=${body.latitude!.toFixed(5)},${body.longitude!.toFixed(5)}`
          : body.message?.trim() || 'A family member triggered SOS: I need help!',
      })
    );
    const event = (await broadcastSosAndChat(
      fa.familyId,
      fa.userId,
      sosResult.emergencyId,
      sosResult.chatDeliveries
    ))!;
    res.status(201).json(event);
  } catch (err) {
    next(err);
  }
});

emergencyRouter.get('/families/:familyId/emergency', requireFamily, async (req, res, next) => {
  try {
    await ensureEmergencyLocationColumns();
    const fa = req as unknown as FamilyAccess;
    const [rows] = await pool.execute(
      `SELECT e.*, p.full_name, f.name AS family_name
       FROM emergency_events e
       JOIN families f ON f.id = e.family_id
       LEFT JOIN user_profiles p ON p.user_id = e.user_id
       WHERE e.family_id = ? ORDER BY e.created_at DESC LIMIT 100`,
      [fa.familyId]
    );
    res.json({ items: (rows as Record<string, any>[]).map(mapEmergency) });
  } catch (err) {
    next(err);
  }
});

async function loadEvent(eventId: number, userId: number) {
  await ensureEmergencyLocationColumns();
  const [rows] = await pool.execute('SELECT * FROM emergency_events WHERE id = ?', [eventId]);
  const ev = (rows as Record<string, any>[])[0];
  if (!ev) throw notFound('Emergency event not found');
  await assertMemberOfFamily(userId, Number(ev.family_id));
  return ev;
}

emergencyRouter.post('/emergency/:eventId/location', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
        locationAddress: z.string().nullish().transform((v) => (typeof v === 'string' ? v.trim().slice(0, 255) : null)),
      })
      .parse(req.body);
    if (Math.abs(body.latitude) < 0.00001 && Math.abs(body.longitude) < 0.00001) {
      throw badRequest('INVALID_LOCATION', 'Real-time GPS coordinates are required');
    }
    const ev = await loadEvent(Number(req.params.eventId), r.userId);
    if (Number(ev.user_id) !== r.userId) {
      throw forbidden('Only the SOS sender can update live location');
    }
    if (ev.status === 'RESOLVED' || ev.status === 'FALSE_ALARM') {
      throw conflict('ALREADY_CLOSED', 'This SOS alert is already resolved');
    }

    const resolvedAddress = await resolveAddressFromCoords(body.latitude, body.longitude, body.locationAddress);
    await pool.execute(
      `UPDATE emergency_events
       SET latitude = ?, longitude = ?, location_shared = 1,
           location_address = COALESCE(?, location_address),
           location_updated_at = UTC_TIMESTAMP(6)
       WHERE id = ?`,
      [body.latitude, body.longitude, resolvedAddress, ev.id]
    );
    const mapped = (await loadMappedEmergency(Number(ev.id)))!;
    await publishReminderEvent({
      familyId: Number(ev.family_id),
      excludeUserId: r.userId,
      eventType: 'alert:sos:location',
      emergencyId: Number(ev.id),
      payload: { type: 'alert:sos:location', familyId: Number(ev.family_id), event: mapped },
    }).catch(() => { });
    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

emergencyRouter.post('/emergency/:eventId/ack', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const ev = await loadEvent(Number(req.params.eventId), r.userId);
    if (ev.status !== 'ACTIVE') throw conflict('NOT_ACTIVE', 'This event is no longer active');
    await pool.execute(
      `UPDATE emergency_events SET status = 'ACKNOWLEDGED', ack_by = ?, ack_at = UTC_TIMESTAMP(6) WHERE id = ?`,
      [r.userId, ev.id]
    );
    const mapped = (await loadMappedEmergency(Number(ev.id)))!;
    await publishReminderEvent({
      familyId: Number(ev.family_id),
      eventType: 'alert:sos:updated',
      emergencyId: Number(ev.id),
      payload: { type: 'alert:sos:updated', familyId: Number(ev.family_id), event: mapped },
    }).catch(() => { });
    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

emergencyRouter.post('/emergency/:eventId/resolve', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z.object({ status: z.enum(['RESOLVED', 'FALSE_ALARM']) }).parse(req.body);
    const ev = await loadEvent(Number(req.params.eventId), r.userId);
    await pool.execute(
      `UPDATE emergency_events SET status = ?, resolved_at = UTC_TIMESTAMP(6) WHERE id = ?`,
      [body.status, ev.id]
    );
    const mapped = (await loadMappedEmergency(Number(ev.id)))!;
    await publishReminderEvent({
      familyId: Number(ev.family_id),
      eventType: 'alert:sos:updated',
      emergencyId: Number(ev.id),
      payload: { type: 'alert:sos:updated', familyId: Number(ev.family_id), event: mapped },
    }).catch(() => { });
    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

// ==================== DOCTORS ====================

export const doctorsRouter = Router();
doctorsRouter.use(requireAuth);

const doctorSchema = z.object({
  name: z.string().min(1).max(120),
  specialty: z.string().max(120).optional(),
  hospital: z.string().max(160).optional(),
  phone: z.string().max(20).optional(),
  email: z.union([z.string().email().max(255), z.literal('')]).optional(),
  notes: z.string().max(500).optional(),
});

function mapDoctor(r: Record<string, any>) {
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    name: r.name,
    specialty: r.specialty ?? null,
    hospital: r.hospital ?? null,
    phone: r.phone ?? null,
    email: r.email ?? null,
    doctorUserId: r.doctor_user_id ? Number(r.doctor_user_id) : null,
    linked: Boolean(r.doctor_user_id),
    avatarUrl: r.avatar_url ?? null,
    notes: r.notes ?? null,
    createdAt: r.created_at,
  };
}

async function fetchDoctorById(doctorId: number) {
  await ensureDoctorLinkSchema();
  const [rows] = await pool.execute(
    `SELECT d.*, up.avatar_url
     FROM doctors d
     LEFT JOIN user_profiles up ON up.user_id = d.doctor_user_id
     WHERE d.id = ?`,
    [doctorId]
  );
  const row = (rows as Record<string, any>[])[0];
  return row ? mapDoctor(row) : null;
}

doctorsRouter.post('/families/:familyId/doctors', requireFamily, async (req, res, next) => {
  try {
    await ensureDoctorLinkSchema();
    const fa = req as unknown as FamilyAccess;
    const body = doctorSchema.parse(req.body);
    const cleanEmail = body.email?.trim() || null;
    const cleanPhone = body.phone?.trim() || null;
    const [result] = await pool.execute(
      `INSERT INTO doctors (family_id, name, specialty, hospital, phone, email, notes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        fa.familyId,
        body.name.trim(),
        body.specialty?.trim() || null,
        body.hospital?.trim() || null,
        cleanPhone,
        cleanEmail,
        body.notes?.trim() || null,
      ]
    );
    const doctorId = Number((result as { insertId: number }).insertId);
    const linkedUserId = await linkDoctorRecord(doctorId).catch(() => null);
    if (linkedUserId) {
      await broadcastToFamily(fa.familyId, {
        type: 'doctor:linked',
        familyId: fa.familyId,
        doctorUserId: linkedUserId,
      }).catch(() => { });
    }
    const created = await fetchDoctorById(doctorId);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

doctorsRouter.get('/families/:familyId/doctors', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    await ensureDoctorLinkSchema();
    const fa = req as unknown as FamilyAccess;
    const [rows] = await pool.execute(
      `SELECT d.*, up.avatar_url
       FROM doctors d
       LEFT JOIN user_profiles up ON up.user_id = d.doctor_user_id
       WHERE d.family_id = ?
       ORDER BY d.name`,
      [fa.familyId]
    );
    res.json({ items: (rows as Record<string, any>[]).map(mapDoctor) });
  } catch (err) {
    next(err);
  }
});

async function loadDoctor(id: number, userId: number) {
  await ensureDoctorLinkSchema();
  const [rows] = await pool.execute('SELECT * FROM doctors WHERE id = ?', [id]);
  const doc = (rows as Record<string, any>[])[0];
  if (!doc) throw notFound('Doctor not found');
  await assertMemberOfFamily(userId, Number(doc.family_id));
  return doc;
}

doctorsRouter.patch('/doctors/:doctorId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const doc = await loadDoctor(Number(req.params.doctorId), r.userId);
    const body = doctorSchema.partial().parse(req.body);
    const map: Record<string, string> = {
      name: 'name',
      specialty: 'specialty',
      hospital: 'hospital',
      phone: 'phone',
      email: 'email',
      notes: 'notes',
    };
    const sets: string[] = [];
    const values: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      if ((body as Record<string, any>)[k] !== undefined) {
        const raw = (body as Record<string, any>)[k];
        sets.push(`${col} = ?`);
        values.push(typeof raw === 'string' ? raw.trim() || null : raw);
      }
    }
    if (sets.length === 0) {
      res.json(await fetchDoctorById(Number(doc.id)));
      return;
    }
    values.push(doc.id);
    await pool.execute(`UPDATE doctors SET ${sets.join(', ')} WHERE id = ?`, values);
    const linkedUserId = await linkDoctorRecord(Number(doc.id)).catch(() => null);
    if (linkedUserId) {
      await broadcastToFamily(Number(doc.family_id), {
        type: 'doctor:linked',
        familyId: Number(doc.family_id),
        doctorUserId: linkedUserId,
      }).catch(() => { });
    }
    res.json(await fetchDoctorById(Number(doc.id)));
  } catch (err) {
    next(err);
  }
});

doctorsRouter.delete('/doctors/:doctorId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const doc = await loadDoctor(Number(req.params.doctorId), r.userId);
    await pool.execute('DELETE FROM doctors WHERE id = ?', [doc.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== APPOINTMENTS ====================

export const appointmentsRouter = Router();
appointmentsRouter.use(requireAuth);

const apptSchema = z.object({
  doctorId: z.number().int().optional(),
  doctorName: z.string().max(120).optional(),
  hospital: z.string().max(160).optional(),
  appointmentAt: isoDate,
  reason: z.string().max(300).optional(),
  notes: z.string().max(500).optional(),
  remindBeforeMin: z.number().int().min(0).max(10080).optional(),
});

function mapAppt(r: Record<string, any>) {
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    doctorId: r.doctor_id ? Number(r.doctor_id) : null,
    doctorName: r.doctor_name ?? r.doc_name ?? null,
    doctorPhone: r.doctor_phone ?? null,
    doctorUserId: r.doctor_user_id ? Number(r.doctor_user_id) : null,
    specialty: r.specialty ?? null,
    hospital: r.hospital ?? r.doc_hospital ?? null,
    appointmentAt: r.appointment_at,
    reason: r.reason ?? null,
    notes: r.notes ?? null,
    status: r.status,
    remindBeforeMin: Number(r.remind_before_min ?? 0),
  };
}

async function fetchApptById(id: number) {
  await ensureDoctorLinkSchema();
  const [rows] = await pool.execute(
    `SELECT a.*, d.name AS doc_name, d.phone AS doctor_phone, d.doctor_user_id,
            d.specialty, d.hospital AS doc_hospital
     FROM appointments a
     LEFT JOIN doctors d ON d.id = a.doctor_id
     WHERE a.id = ?`,
    [id]
  );
  const row = (rows as Record<string, any>[])[0];
  return row ? mapAppt(row) : null;
}

appointmentsRouter.post('/families/:familyId/appointments', requireFamily, async (req, res, next) => {
  try {
    await ensureDoctorLinkSchema();
    const fa = req as unknown as FamilyAccess;
    const body = apptSchema.parse(req.body);
    let docName = body.doctorName?.trim() || null;
    let hosp = body.hospital?.trim() || null;
    if (body.doctorId) {
      const [docRows] = await pool.execute(
        `SELECT id, name, hospital FROM doctors WHERE id = ? AND family_id = ?`,
        [body.doctorId, fa.familyId]
      );
      const doc = (docRows as Array<{ id: number; name: string; hospital: string | null }>)[0];
      if (!doc) throw notFound('Doctor not found in this family');
      if (!docName) docName = doc.name;
      if (!hosp && doc.hospital) hosp = doc.hospital;
    }

    const formattedWhen = body.appointmentAt.replace('T', ' ').replace(/(\d{2}:\d{2})(?::\d{2})?$/, '$1:00');
    const [result] = await pool.execute(
      `INSERT INTO appointments (family_id, doctor_id, doctor_name, hospital, appointment_at, reason, notes, remind_before_min, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fa.familyId,
        body.doctorId ?? null,
        docName,
        hosp,
        formattedWhen,
        body.reason?.trim() || null,
        body.notes?.trim() || null,
        body.remindBeforeMin ?? 0,
        fa.userId,
      ]
    );
    const id = Number((result as { insertId: number }).insertId);
    const created = (await fetchApptById(id))!;
    void broadcastToFamilyAndDoctors(fa.familyId, {
      type: 'alert:appointment:updated',
      familyId: fa.familyId,
      appointmentId: id,
    }).catch(() => { });
    broadcastToPairedDevices({
      familyId: fa.familyId,
      doctorUserId: created.doctorUserId ?? null,
      payload: { type: 'schedule:sync', familyId: fa.familyId },
    });
    void broadcastToFamily(fa.familyId, { type: 'schedule:sync', familyId: fa.familyId }).catch(() => {});

    // Notify & voice-announce to all linked family members right when scheduled (unless immediately due right now)
    try {
      const [metaRows] = await pool.execute(
        `SELECT f.name AS family_name, f.timezone AS family_tz, up.full_name AS actor_name
         FROM families f
         LEFT JOIN user_profiles up ON up.user_id = ?
         WHERE f.id = ?`,
        [fa.userId, fa.familyId]
      );
      const meta = (metaRows as Record<string, any>[])[0] ?? {};
      const familyName = String(meta.family_name ?? 'CareCircle Family');
      const familyTz = (meta.family_tz as string | null) ?? 'Asia/Kolkata';
      const actorName = String(meta.actor_name ?? 'Family member');
      const datePart = formattedWhen.slice(0, 10);
      const timePart = formattedWhen.slice(11, 19);
      const timeLabel = formatTimeLabel(timePart);
      const apptUtc = zonedDateTimeToUtc(datePart, timePart, familyTz);
      const diffMs = Date.now() - apptUtc.getTime();
      const dueImmediately = diffMs >= 0 && diffMs <= 15 * 60_000;

      if (!dueImmediately) {
        const docLabel = created.doctorName ?? docName ?? 'Doctor';
        const hospPart = created.hospital ? ` (${created.hospital})` : '';
        const reasonPart = created.reason ? ` — ${created.reason}` : '';
        const groupBody = `📅 Appointment Scheduled (${datePart} · ${timeLabel}): ${actorName} scheduled an appointment with ${docLabel}${hospPart}${reasonPart}.`;
        const doctorBody = `📅 Appointment Scheduled (${datePart} · ${timeLabel}): ${familyName} scheduled an appointment with you${reasonPart}.`;
        await emitAppointmentChatAlert({
          familyId: fa.familyId,
          senderId: fa.userId,
          doctorUserId: created.doctorUserId ?? null,
          groupBody,
          doctorBody,
        }).catch(() => { });

        await pool.execute(
          `INSERT IGNORE INTO notification_outbox (family_id, kind, title, body, payload_json, idempotency_key)
           VALUES (?, 'APPOINTMENT_SCHEDULED', ?, ?, ?, ?)`,
          [
            fa.familyId,
            `Appointment Scheduled — ${docLabel}`,
            groupBody,
            JSON.stringify({ appointmentId: id, doctorId: created.doctorId ?? null }),
            `appt:${id}:scheduled`,
          ]
        ).catch(() => { });

        const spokenText = `${actorName} scheduled an appointment for ${familyName} with ${docLabel}${created.hospital ? ` at ${created.hospital}` : ''} on ${datePart} at ${timeLabel}${created.reason ? `. Reason: ${created.reason}` : ''}.`;
        await publishReminderEvent({
          familyId: fa.familyId,
          doctorUserId: created.doctorUserId ?? null,
          eventType: 'alert:voice_notice',
          appointmentId: id,
          payload: {
            type: 'alert:voice_notice',
            familyId: fa.familyId,
            noticeKind: 'APPOINTMENT_CREATED',
            title: `Appointment Scheduled · ${docLabel}`,
            body: `${actorName} scheduled ${datePart} · ${timeLabel}${hospPart}`,
            spokenText,
            actorName,
            familyName,
            doctorName: docLabel,
            hospital: created.hospital ?? null,
            reason: created.reason ?? null,
            dateStr: datePart,
            timeLabel,
            route: '/appointments',
          },
        }).catch(() => { });
      }
    } catch (err) {
      console.error('[appointment:notify]', (err as Error)?.message ?? err);
    }

    await triggerAppointmentReminderCheck().catch((err) => console.error('[appointment]', err?.message ?? err));
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.get('/families/:familyId/appointments', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    await ensureDoctorLinkSchema();
    const fa = req as unknown as FamilyAccess;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const [rows] = status
      ? await pool.execute(
        `SELECT a.*, d.name AS doc_name, d.phone AS doctor_phone, d.doctor_user_id,
                  d.specialty, d.hospital AS doc_hospital
           FROM appointments a
           LEFT JOIN doctors d ON d.id = a.doctor_id
           WHERE a.family_id = ? AND a.status = ?
           ORDER BY a.appointment_at DESC LIMIT 200`,
        [fa.familyId, status]
      )
      : await pool.execute(
        `SELECT a.*, d.name AS doc_name, d.phone AS doctor_phone, d.doctor_user_id,
                  d.specialty, d.hospital AS doc_hospital
           FROM appointments a
           LEFT JOIN doctors d ON d.id = a.doctor_id
           WHERE a.family_id = ?
           ORDER BY a.appointment_at DESC LIMIT 200`,
        [fa.familyId]
      );
    res.json({ items: (rows as Record<string, any>[]).map(mapAppt) });
  } catch (err) {
    next(err);
  }
});

async function loadAppt(id: number, userId: number, allowDoctor = false) {
  await ensureDoctorLinkSchema();
  const [rows] = await pool.execute('SELECT * FROM appointments WHERE id = ?', [id]);
  const appt = (rows as Record<string, any>[])[0];
  if (!appt) throw notFound('Appointment not found');
  await assertMemberOrLinkedDoctor(userId, Number(appt.family_id));
  if (!allowDoctor) {
    await assertMemberOfFamily(userId, Number(appt.family_id));
  }
  return appt;
}

appointmentsRouter.patch('/appointments/:appointmentId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const appt = await loadAppt(Number(req.params.appointmentId), r.userId, true);
    const body = apptSchema
      .partial()
      .extend({ status: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED', 'MISSED']).optional() })
      .parse(req.body);
    const map: Record<string, string> = {
      doctorId: 'doctor_id',
      doctorName: 'doctor_name',
      hospital: 'hospital',
      appointmentAt: 'appointment_at',
      reason: 'reason',
      notes: 'notes',
      remindBeforeMin: 'remind_before_min',
      status: 'status',
    };
    const sets: string[] = [];
    const values: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      if ((body as Record<string, any>)[k] !== undefined) {
        let v = (body as Record<string, any>)[k];
        if (k === 'appointmentAt') v = String(v).replace('T', ' ').replace(/(\d{2}:\d{2})(?::\d{2})?$/, '$1:00');
        sets.push(`${col} = ?`);
        values.push(v);
      }
    }
    if (body.appointmentAt !== undefined || body.status === 'SCHEDULED' || body.remindBeforeMin !== undefined) {
      sets.push('early_notified_at = NULL', 'due_notified_at = NULL');
    }
    if (sets.length === 0) {
      res.json(await fetchApptById(Number(appt.id)));
      return;
    }
    values.push(appt.id);
    await pool.execute(`UPDATE appointments SET ${sets.join(', ')} WHERE id = ?`, values);
    const updated = (await fetchApptById(Number(appt.id)))!;
    void publishReminderEvent({
      familyId: Number(appt.family_id),
      doctorUserId: updated.doctorUserId ?? null,
      eventType: 'alert:appointment:updated',
      appointmentId: Number(appt.id),
      payload: {
        type: 'alert:appointment:updated',
        familyId: Number(appt.family_id),
        appointmentId: Number(appt.id),
        status: updated.status,
      },
    }).catch(() => { });
    if (updated.status === 'SCHEDULED') {
      await triggerAppointmentReminderCheck().catch((err) => console.error('[appointment]', err?.message ?? err));
    }
    broadcastToPairedDevices({
      familyId: Number(appt.family_id),
      doctorUserId: updated.doctorUserId ?? null,
      payload: { type: 'schedule:sync', familyId: Number(appt.family_id) },
    });
    void broadcastToFamily(Number(appt.family_id), { type: 'schedule:sync', familyId: Number(appt.family_id) }).catch(() => {});
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

appointmentsRouter.delete('/appointments/:appointmentId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const appt = await loadAppt(Number(req.params.appointmentId), r.userId, false);
    const existing = await fetchApptById(Number(appt.id)).catch(() => null);
    await pool.execute('DELETE FROM appointments WHERE id = ?', [appt.id]);
    void publishReminderEvent({
      familyId: Number(appt.family_id),
      doctorUserId: existing?.doctorUserId ?? null,
      eventType: 'alert:appointment:updated',
      appointmentId: Number(appt.id),
      payload: {
        type: 'alert:appointment:updated',
        familyId: Number(appt.family_id),
        appointmentId: Number(appt.id),
        status: 'CANCELLED',
      },
    }).catch(() => { });
    void broadcastToFamily(Number(appt.family_id), { type: 'schedule:sync', familyId: Number(appt.family_id) }).catch(() => {});
    broadcastToPairedDevices({
      familyId: Number(appt.family_id),
      doctorUserId: existing?.doctorUserId ?? null,
      payload: { type: 'schedule:sync', familyId: Number(appt.family_id) },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
