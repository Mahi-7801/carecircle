import express, { Router } from 'express';
import type mysql from 'mysql2/promise';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import {
  assertMemberOrLinkedDoctor,
  requireFamilyOrLinkedDoctor,
  type FamilyAccess,
} from '../middleware/family.js';
import { broadcastToUsers, getFamilyPresence, publishReminderEvent } from '../realtime/hub.js';
import { triggerOutboxSend } from '../workers/index.js';
import { requireUserFeature } from '../utils/billing.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { badRequest, notFound, unauthorized } from '../utils/errors.js';
import { decodeValidatedImage, MAX_IMAGE_BYTES } from '../utils/images.js';
import { EXT_TO_ALL_MIME, MAX_MEDIA_BYTES, resolveStoredFilePath, saveMediaAsset, type MediaKind } from '../utils/mediaStorage.js';
import { toUtcIso } from '../utils/time.js';
import { verifyAccessToken } from '../utils/tokens.js';

export const chatPublicRouter = Router();
export const chatRouter = Router();
chatRouter.use(requireAuth);

const CHAT_MEDIA_PREFIX = '/api/v1/chat/media/';
const CHAT_FILE_RE = /^(\d+)-[0-9a-f-]{36}\.([a-z0-9]{2,8})$/i;

function mapMessage(r: Record<string, any>) {
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    senderId: Number(r.sender_id),
    recipientId: r.recipient_id ? Number(r.recipient_id) : null,
    senderName: r.sender_name ?? 'Member',
    senderAvatarUrl: r.sender_avatar_url ?? null,
    kind: r.kind,
    body: r.body ?? null,
    mediaUrl: r.media_key ? `${CHAT_MEDIA_PREFIX}${r.media_key}` : null,
    mediaKey: r.media_key ?? null,
    mediaName: r.media_name ?? null,
    mediaMime: r.media_mime ?? null,
    mediaSize: r.media_size ? Number(r.media_size) : null,
    durationSec: r.duration_sec !== null && r.duration_sec !== undefined ? Number(r.duration_sec) : null,
    createdAt: toUtcIso(r.created_at),
  };
}

function mapCall(r: Record<string, any>) {
  return {
    id: Number(r.id),
    familyId: Number(r.family_id),
    familyName: r.family_name ?? undefined,
    callerId: Number(r.caller_id),
    callerName: r.caller_name ?? 'Member',
    callerAvatarUrl: r.caller_avatar_url ?? null,
    calleeId: r.callee_id ? Number(r.callee_id) : null,
    calleeName: r.callee_name ?? null,
    callType: r.call_type as 'VIDEO' | 'AUDIO',
    status: r.status as 'RINGING' | 'ACTIVE' | 'ENDED' | 'DECLINED' | 'MISSED',
    startedAt: toUtcIso(r.started_at),
    answeredAt: toUtcIso(r.answered_at),
    endedAt: toUtcIso(r.ended_at),
  };
}

async function loadMessageById(id: number) {
  const [rows] = await pool.execute(
    `SELECT cm.*, up.full_name AS sender_name, up.avatar_url AS sender_avatar_url
     FROM chat_messages cm
     LEFT JOIN user_profiles up ON up.user_id = cm.sender_id
     WHERE cm.id = ?`,
    [id]
  );
  const row = (rows as Record<string, any>[])[0];
  return row ? mapMessage(row) : null;
}

async function loadCallById(id: number) {
  const [rows] = await pool.execute(
    `SELECT cc.*, f.name AS family_name,
            cp.full_name AS caller_name, cp.avatar_url AS caller_avatar_url,
            rp.full_name AS callee_name
     FROM chat_calls cc
     JOIN families f ON f.id = cc.family_id
     LEFT JOIN user_profiles cp ON cp.user_id = cc.caller_id
     LEFT JOIN user_profiles rp ON rp.user_id = cc.callee_id
     WHERE cc.id = ?`,
    [id]
  );
  const row = (rows as Record<string, any>[])[0];
  return row ? mapCall(row) : null;
}

async function emitMessage(
  familyId: number,
  senderId: number,
  recipientId: number | null,
  msg: ReturnType<typeof mapMessage>,
  opts?: { notifyPush?: boolean }
): Promise<void> {
  const payload = { type: 'chat:message', familyId, message: msg };
  if (recipientId) {
    broadcastToUsers([senderId], payload);
    await publishReminderEvent({
      familyId,
      targetUserIds: [recipientId],
      excludeUserId: senderId,
      eventType: 'chat:message',
      payload,
    });
  } else {
    await publishReminderEvent({
      familyId,
      excludeUserId: senderId,
      includeExcludeOnUserWs: true,
      eventType: 'chat:message',
      payload,
    });
  }

  if (opts?.notifyPush !== false) {
    const preview =
      msg.kind === 'TEXT'
        ? (msg.body || 'New message')
        : msg.kind === 'IMAGE'
          ? 'Sent a photo'
          : msg.kind === 'VIDEO'
            ? 'Sent a video'
            : msg.kind === 'AUDIO'
              ? 'Sent a voice message'
              : msg.kind === 'DOCUMENT'
                ? (msg.mediaName || 'Sent a document')
                : (msg.body || 'New message');
    await pool
      .execute(
        `INSERT IGNORE INTO notification_outbox
           (family_id, user_id, kind, title, body, payload_json, idempotency_key)
         VALUES (?, ?, 'CHAT_MESSAGE', ?, ?, ?, ?)`,
        [
          familyId,
          recipientId ?? null,
          String(msg.senderName || 'CareCircle').slice(0, 180),
          preview.slice(0, 400),
          JSON.stringify({
            type: 'chat:message',
            familyId,
            messageId: msg.id,
            senderId,
            senderName: msg.senderName,
            kind: msg.kind,
            excludeUserId: senderId,
            includeDoctors: recipientId == null,
            peerId: recipientId ? senderId : 0,
            route: `/chat/${recipientId ? senderId : 0}`,
          }),
          `chat-msg-${msg.id}`,
        ]
      )
      .catch(() => {});
    void triggerOutboxSend().catch(() => {});
  }
}

/**
 * Post an automatic appointment alert into both Family Group Chat and (when linked)
 * the Doctor's Direct Chat Box so both the doctor and family see the alert message.
 */
export async function emitAppointmentChatAlert(params: {
  familyId: number;
  senderId: number;
  doctorUserId: number | null;
  groupBody: string;
  doctorBody: string;
}): Promise<void> {
  const postOne = async (senderId: number, recipientId: number | null, bodyText: string) => {
    const [ins] = await pool.execute(
      `INSERT INTO chat_messages (family_id, sender_id, recipient_id, kind, body, created_at)
       VALUES (?, ?, ?, 'TEXT', ?, UTC_TIMESTAMP())`,
      [params.familyId, senderId, recipientId, bodyText.slice(0, 2000)]
    );
    const id = Number((ins as { insertId: number }).insertId);
    const msg = await loadMessageById(id);
    if (msg) {
      await emitMessage(params.familyId, senderId, recipientId, msg, { notifyPush: false }).catch(() => {});
    }
  };

  await postOne(params.senderId, null, params.groupBody);

  if (params.doctorUserId && params.doctorUserId !== params.senderId) {
    await postOne(params.senderId, params.doctorUserId, params.doctorBody);
  } else if (params.doctorUserId && params.doctorUserId === params.senderId) {
    const [mRows] = await pool.execute(
      `SELECT user_id FROM family_members WHERE family_id = ? AND status = 'ACTIVE' AND user_id != ? LIMIT 1`,
      [params.familyId, params.doctorUserId]
    );
    const famUserId = (mRows as Array<{ user_id: number }>)[0]?.user_id;
    if (famUserId) {
      await postOne(Number(famUserId), params.doctorUserId, params.doctorBody);
    }
  }
}

/**
 * Post a family group chat update (text + optional image/document/audio/video attachment)
 * so every linked member sees the update and optional file right in the Chat Box.
 */
export async function emitFamilyGroupChatMessage(params: {
  familyId: number;
  senderId: number;
  bodyText: string;
  kind?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
  mediaKey?: string | null;
  mediaName?: string | null;
  mediaMime?: string | null;
  mediaSize?: number | null;
}): Promise<ReturnType<typeof mapMessage> | null> {
  const kind = params.kind ?? (params.mediaKey ? 'IMAGE' : 'TEXT');
  const [ins] = await pool.execute(
    `INSERT INTO chat_messages (family_id, sender_id, recipient_id, kind, body, media_key, media_name, media_mime, media_size, created_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
    [
      params.familyId,
      params.senderId,
      kind,
      params.bodyText.slice(0, 2000),
      params.mediaKey ?? null,
      params.mediaName ?? null,
      params.mediaMime ?? null,
      params.mediaSize ?? null,
    ]
  );
  const id = Number((ins as { insertId: number }).insertId);
  await pool.execute(
    `INSERT INTO chat_reads (family_id, user_id, peer_id, last_read_id, updated_at) VALUES (?, ?, 0, ?, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id)), updated_at = UTC_TIMESTAMP()`,
    [params.familyId, params.senderId, id]
  );
  const msg = await loadMessageById(id);
  if (msg) {
    await emitMessage(params.familyId, params.senderId, null, msg, { notifyPush: false }).catch(() => {});
  }
  return msg;
}

/**
 * Post a medicine alert handling update (text + optional proof screenshot image)
 * into Family Group Chat so every member sees the proof and status right away.
 */
export async function emitMedicineHandledChatMessage(params: {
  familyId: number;
  senderId: number;
  bodyText: string;
  mediaKey?: string | null;
  mediaName?: string | null;
  mediaMime?: string | null;
  mediaSize?: number | null;
}): Promise<ReturnType<typeof mapMessage> | null> {
  return emitFamilyGroupChatMessage(params);
}

export type SosChatDelivery = { recipientId: number | null; messageId: number };

/** Insert an SOS "I need help" alert into Family Group Chat and every member's direct thread. */
export async function insertSosChatMessagesInTx(
  conn: mysql.PoolConnection,
  familyId: number,
  senderId: number,
  bodyText: string
): Promise<SosChatDelivery[]> {
  const deliveries: SosChatDelivery[] = [];

  const insertAndTrack = async (recipientId: number | null) => {
    const [ins] = await conn.execute(
      `INSERT INTO chat_messages (family_id, sender_id, recipient_id, kind, body, created_at)
       VALUES (?, ?, ?, 'TEXT', ?, UTC_TIMESTAMP())`,
      [familyId, senderId, recipientId, bodyText.slice(0, 2000)]
    );
    const msgId = Number((ins as { insertId: number }).insertId);
    await conn.execute(
      `INSERT INTO chat_reads (family_id, user_id, peer_id, last_read_id, updated_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id)), updated_at = UTC_TIMESTAMP()`,
      [familyId, senderId, recipientId ?? 0, msgId]
    );
    deliveries.push({ recipientId, messageId: msgId });
  };

  await insertAndTrack(null);

  const [members] = await conn.execute(
    `SELECT user_id FROM family_members WHERE family_id = ? AND status = 'ACTIVE' AND user_id != ?`,
    [familyId, senderId]
  );
  for (const m of members as Array<{ user_id: number }>) {
    await insertAndTrack(Number(m.user_id));
  }
  return deliveries;
}

/** Broadcast newly inserted SOS chat messages over WebSocket after transaction commit. */
export async function emitInsertedChatMessages(
  familyId: number,
  senderId: number,
  deliveries: SosChatDelivery[]
): Promise<void> {
  for (const d of deliveries) {
    const msg = await loadMessageById(d.messageId);
    if (msg) {
      await emitMessage(familyId, senderId, d.recipientId, msg).catch(() => {});
    }
  }
}

// ---------- Protected media stream (mounted BEFORE requireAuth sub-routers) ----------

chatPublicRouter.get('/chat/media/:file', async (req, res, next) => {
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

    const file = String(req.params.file ?? '');
    const match = CHAT_FILE_RE.exec(file);
    if (!match) throw badRequest('INVALID_FILE', 'Invalid chat media filename');

    const familyId = Number(match[1]);
    await assertMemberOrLinkedDoctor(userId, familyId);

    const diskPath = await resolveStoredFilePath(file);
    if (!diskPath) {
      next(notFound('Media file not found'));
      return;
    }

    const ext = match[2].toLowerCase();
    const mime = EXT_TO_ALL_MIME[ext] ?? 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(diskPath, (err) => {
      if (err && !res.headersSent) next(notFound('Media file not found'));
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Inbox & presence ----------

chatRouter.get('/families/:familyId/chat/inbox', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    await ensureDoctorLinkSchema();

    await pool.execute(
      `UPDATE chat_calls SET status = 'MISSED', ended_at = UTC_TIMESTAMP()
       WHERE family_id = ? AND status = 'RINGING' AND started_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 90 SECOND)`,
      [fa.familyId]
    );

    const [[familyRows], [memberRows], [doctorRows], [groupLastRows], [readRows], [dmRows], [callRows], [sosRows], presenceData] = await Promise.all([
      pool.execute(`SELECT id, name FROM families WHERE id = ?`, [fa.familyId]),
      pool.execute(
        `SELECT fm.user_id, fm.role, u.phone, up.full_name, up.avatar_url
         FROM family_members fm
         JOIN users u ON u.id = fm.user_id
         LEFT JOIN user_profiles up ON up.user_id = fm.user_id
         WHERE fm.family_id = ? AND fm.status = 'ACTIVE' AND fm.user_id != ?
         ORDER BY FIELD(fm.role,'SENIOR','ADMIN','CAREGIVER','MEMBER'), up.full_name`,
        [fa.familyId, fa.userId]
      ),
      pool.execute(
        `SELECT d.id AS doctor_id, d.name, d.specialty, d.hospital, d.phone, d.doctor_user_id,
                up.avatar_url
         FROM doctors d
         LEFT JOIN user_profiles up ON up.user_id = d.doctor_user_id
         WHERE d.family_id = ? AND d.doctor_user_id IS NOT NULL AND d.doctor_user_id != ?
         ORDER BY d.name`,
        [fa.familyId, fa.userId]
      ),
      pool.execute(
        `SELECT cm.*, up.full_name AS sender_name, up.avatar_url AS sender_avatar_url
         FROM chat_messages cm
         LEFT JOIN user_profiles up ON up.user_id = cm.sender_id
         WHERE cm.family_id = ? AND cm.recipient_id IS NULL
         ORDER BY cm.id DESC LIMIT 1`,
        [fa.familyId]
      ),
      pool.execute(
        `SELECT peer_id, last_read_id FROM chat_reads WHERE family_id = ? AND user_id = ?`,
        [fa.familyId, fa.userId]
      ),
      pool.execute(
        `SELECT cm.*, up.full_name AS sender_name, up.avatar_url AS sender_avatar_url
         FROM chat_messages cm
         LEFT JOIN user_profiles up ON up.user_id = cm.sender_id
         WHERE cm.family_id = ? AND (cm.sender_id = ? OR cm.recipient_id = ?) AND cm.recipient_id IS NOT NULL
         ORDER BY cm.id DESC LIMIT 200`,
        [fa.familyId, fa.userId, fa.userId]
      ),
      pool.execute(
        `SELECT cc.*, f.name AS family_name,
                cp.full_name AS caller_name, cp.avatar_url AS caller_avatar_url,
                rp.full_name AS callee_name
         FROM chat_calls cc
         JOIN families f ON f.id = cc.family_id
         LEFT JOIN user_profiles cp ON cp.user_id = cc.caller_id
         LEFT JOIN user_profiles rp ON rp.user_id = cc.callee_id
         WHERE cc.family_id = ? AND cc.status IN ('RINGING','ACTIVE')
           AND (cc.callee_id IS NULL OR cc.callee_id = ? OR cc.caller_id = ?)
         ORDER BY cc.id DESC LIMIT 5`,
        [fa.familyId, fa.userId, fa.userId]
      ),
      fa.role === 'DOCTOR'
        ? Promise.resolve([[]])
        : pool.execute(
            `SELECT e.*, p.full_name, f.name AS family_name
             FROM emergency_events e
             JOIN families f ON f.id = e.family_id
             LEFT JOIN user_profiles p ON p.user_id = e.user_id
             WHERE e.family_id = ? AND e.status IN ('ACTIVE','ACKNOWLEDGED')
               AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 6 HOUR)
             ORDER BY e.id DESC LIMIT 5`,
            [fa.familyId]
          ),
      getFamilyPresence(fa.familyId),
    ]);

    const readMap = new Map<number, number>();
    for (const r of readRows as Array<{ peer_id: number; last_read_id: number }>) {
      readMap.set(Number(r.peer_id), Number(r.last_read_id));
    }

    const groupReadId = readMap.get(0) ?? 0;
    const [groupUnreadRows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM chat_messages
       WHERE family_id = ? AND recipient_id IS NULL AND sender_id != ? AND id > ?`,
      [fa.familyId, fa.userId, groupReadId]
    );
    const groupUnread = Number((groupUnreadRows as Array<{ c: number }>)[0]?.c ?? 0);
    const groupLastRaw = (groupLastRows as Record<string, any>[])[0];

    const dmLatestByPeer = new Map<number, ReturnType<typeof mapMessage>>();
    const dmUnreadByPeer = new Map<number, number>();
    for (const row of dmRows as Record<string, any>[]) {
      const sId = Number(row.sender_id);
      const rId = Number(row.recipient_id);
      const peer = sId === fa.userId ? rId : sId;
      if (!dmLatestByPeer.has(peer)) {
        dmLatestByPeer.set(peer, mapMessage(row));
      }
      if (sId === peer && Number(row.id) > (readMap.get(peer) ?? 0)) {
        dmUnreadByPeer.set(peer, (dmUnreadByPeer.get(peer) ?? 0) + 1);
      }
    }

    const memberThreads = (memberRows as Record<string, any>[]).map((m) => {
      const peerId = Number(m.user_id);
      const pres = presenceData.presence[peerId];
      return {
        peerId,
        fullName: m.full_name ?? 'Member',
        role: m.role,
        isDoctor: false,
        doctorId: null as number | null,
        specialty: null as string | null,
        hospital: null as string | null,
        phone: m.phone ?? null,
        avatarUrl: m.avatar_url ?? null,
        online: pres?.online ?? false,
        onlineSince: pres?.onlineSince ?? null,
        lastSeenAt: pres?.lastSeenAt ?? null,
        lastMessage: dmLatestByPeer.get(peerId) ?? null,
        unreadCount: dmUnreadByPeer.get(peerId) ?? 0,
      };
    });

    const seenPeerIds = new Set(memberThreads.map((t) => t.peerId));
    for (const doc of doctorRows as Record<string, any>[]) {
      const peerId = Number(doc.doctor_user_id);
      if (!peerId || seenPeerIds.has(peerId)) continue;
      seenPeerIds.add(peerId);
      const pres = presenceData.presence[peerId];
      memberThreads.push({
        peerId,
        fullName: doc.name ?? 'Doctor',
        role: 'DOCTOR',
        isDoctor: true,
        doctorId: Number(doc.doctor_id),
        specialty: doc.specialty ?? null,
        hospital: doc.hospital ?? null,
        phone: doc.phone ?? null,
        avatarUrl: doc.avatar_url ?? null,
        online: pres?.online ?? false,
        onlineSince: pres?.onlineSince ?? null,
        lastSeenAt: pres?.lastSeenAt ?? null,
        lastMessage: dmLatestByPeer.get(peerId) ?? null,
        unreadCount: dmUnreadByPeer.get(peerId) ?? 0,
      });
    }

    const threads = memberThreads;

    const totalUnread = groupUnread + threads.reduce((sum, item) => sum + item.unreadCount, 0);
    const family = (familyRows as Array<{ id: number; name: string }>)[0];

    res.json({
      onlineUserIds: presenceData.onlineUserIds,
      presence: presenceData.presence,
      totalUnread,
      group: {
        peerId: 0,
        title: family?.name ?? 'Family Chat',
        lastMessage: groupLastRaw ? mapMessage(groupLastRaw) : null,
        unreadCount: groupUnread,
      },
      threads,
      activeCalls: (callRows as Record<string, any>[]).map(mapCall),
      activeSos: (sosRows as Record<string, any>[]).map((e) => ({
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
        ackAt: toUtcIso(e.ack_at),
        resolvedAt: toUtcIso(e.resolved_at),
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ---------- Messages ----------

chatRouter.get('/families/:familyId/chat/messages', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const peerId = Number(req.query.peerId ?? 0);
    const afterId = Math.max(0, Number(req.query.afterId ?? 0) || 0);
    const limit = Math.min(100, Math.max(10, Number(req.query.limit ?? 60) || 60));

    let rows: unknown;
    if (peerId > 0) {
      await assertMemberOrLinkedDoctor(peerId, fa.familyId);
      [rows] = await pool.execute(
        `SELECT cm.*, up.full_name AS sender_name, up.avatar_url AS sender_avatar_url
         FROM chat_messages cm
         LEFT JOIN user_profiles up ON up.user_id = cm.sender_id
         WHERE cm.family_id = ? AND cm.id > ?
           AND ((cm.sender_id = ? AND cm.recipient_id = ?) OR (cm.sender_id = ? AND cm.recipient_id = ?))
         ORDER BY cm.id DESC LIMIT ${limit}`,
        [fa.familyId, afterId, fa.userId, peerId, peerId, fa.userId]
      );
    } else {
      [rows] = await pool.execute(
        `SELECT cm.*, up.full_name AS sender_name, up.avatar_url AS sender_avatar_url
         FROM chat_messages cm
         LEFT JOIN user_profiles up ON up.user_id = cm.sender_id
         WHERE cm.family_id = ? AND cm.recipient_id IS NULL AND cm.id > ?
         ORDER BY cm.id DESC LIMIT ${limit}`,
        [fa.familyId, afterId]
      );
    }

    const items = (rows as Record<string, any>[]).map(mapMessage).reverse();
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/families/:familyId/chat/messages', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        recipientId: z.number().int().positive().nullable().optional(),
        kind: z.enum(['TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT']).default('TEXT'),
        body: z.string().max(2000).nullable().optional(),
        mediaKey: z.string().max(255).nullable().optional(),
        mediaName: z.string().max(255).nullable().optional(),
        mediaMime: z.string().max(120).nullable().optional(),
        mediaSize: z.number().int().nonnegative().nullable().optional(),
        durationSec: z.number().int().nonnegative().max(3600).nullable().optional(),
      })
      .parse(req.body);

    const text = body.body?.trim() ?? null;
    if (body.kind === 'TEXT' && !text) {
      throw badRequest('EMPTY_MESSAGE', 'Message text cannot be empty');
    }
    if (body.kind !== 'TEXT' && !body.mediaKey) {
      throw badRequest('MEDIA_REQUIRED', 'Media attachment key is required');
    }
    await requireUserFeature(fa.userId, fa.familyId, body.kind === 'TEXT' ? 'chatText' : 'chatMedia');

    const recipientId = body.recipientId ?? null;
    if (recipientId) {
      await assertMemberOrLinkedDoctor(recipientId, fa.familyId);
    }

    const [ins] = await pool.execute(
      `INSERT INTO chat_messages (family_id, sender_id, recipient_id, kind, body, media_key, media_name, media_mime, media_size, duration_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [
        fa.familyId,
        fa.userId,
        recipientId,
        body.kind,
        text,
        body.mediaKey ?? null,
        body.mediaName ?? null,
        body.mediaMime ?? null,
        body.mediaSize ?? null,
        body.durationSec ?? null,
      ]
    );
    const id = Number((ins as { insertId: number }).insertId);
    const peerKey = recipientId ?? 0;

    await pool.execute(
      `INSERT INTO chat_reads (family_id, user_id, peer_id, last_read_id, updated_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id)), updated_at = UTC_TIMESTAMP()`,
      [fa.familyId, fa.userId, peerKey, id]
    );

    const msg = (await loadMessageById(id))!;
    await emitMessage(fa.familyId, fa.userId, recipientId, msg);
    res.status(201).json({ message: msg });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/families/:familyId/chat/read', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        peerId: z.number().int().min(0).default(0),
        lastReadId: z.number().int().nonnegative(),
      })
      .parse(req.body);

    await pool.execute(
      `INSERT INTO chat_reads (family_id, user_id, peer_id, last_read_id, updated_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id)), updated_at = UTC_TIMESTAMP()`,
      [fa.familyId, fa.userId, body.peerId, body.lastReadId]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------- Media & document uploads (organized into chat/, chat_doc/, chat_videos_audio/) ----------

chatRouter.post('/families/:familyId/chat/media', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    await requireUserFeature(fa.userId, fa.familyId, 'chatMedia');
    const body = z
      .object({
        kind: z.enum(['IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT']),
        fileName: z.string().min(1).max(200),
        mimeType: z.string().min(1).max(120),
        base64: z.string().min(4),
      })
      .parse(req.body);

    let buffer: Buffer;
    let resolvedMime = body.mimeType;
    if (body.kind === 'IMAGE') {
      const img = decodeValidatedImage(body.base64, MAX_IMAGE_BYTES);
      buffer = img.buffer;
      resolvedMime = img.mimeType;
    } else {
      const cleanB64 = body.base64.replace(/^data:[^;]+;base64,/i, '').trim();
      buffer = Buffer.from(cleanB64, 'base64');
    }

    const saved = await saveMediaAsset({
      familyId: fa.familyId,
      kind: body.kind,
      fileName: body.fileName,
      mimeType: resolvedMime,
      buffer,
    });
    res.status(201).json({
      mediaKey: saved.mediaKey,
      mediaUrl: `${CHAT_MEDIA_PREFIX}${saved.mediaKey}`,
      mediaMime: saved.mimeType,
      mediaName: saved.fileName,
      mediaSize: saved.sizeBytes,
      folder: saved.folder,
      kind: saved.kind,
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.post(
  '/families/:familyId/chat/upload',
  requireFamilyOrLinkedDoctor,
  express.raw({ type: '*/*', limit: '25mb' }),
  async (req, res, next) => {
    try {
      const fa = req as unknown as FamilyAccess;
      await requireUserFeature(fa.userId, fa.familyId, 'chatMedia');
      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buffer.length > MAX_MEDIA_BYTES) {
        throw badRequest('MEDIA_TOO_LARGE', 'File must be 25 MB or smaller');
      }
      const kindHeader = String(req.headers['x-media-kind'] ?? req.query.kind ?? '').toUpperCase();
      const explicitKind = (['IMAGE', 'VIDEO', 'AUDIO', 'DOCUMENT'].includes(kindHeader)
        ? kindHeader
        : undefined) as MediaKind | undefined;
      const rawName = String(req.headers['x-file-name'] ?? req.query.name ?? `file-${Date.now()}`);
      const fileName = decodeURIComponent(rawName);
      const mimeType = String(req.headers['x-file-type'] ?? req.query.mime ?? req.headers['content-type'] ?? '');

      const saved = await saveMediaAsset({
        familyId: fa.familyId,
        kind: explicitKind,
        fileName,
        mimeType,
        buffer,
      });
      res.status(201).json({
        mediaKey: saved.mediaKey,
        mediaUrl: `${CHAT_MEDIA_PREFIX}${saved.mediaKey}`,
        mediaMime: saved.mimeType,
        mediaName: saved.fileName,
        mediaSize: saved.sizeBytes,
        folder: saved.folder,
        kind: saved.kind,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ---------- Built-in audio & video calls ----------

chatRouter.post('/families/:familyId/calls', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    await requireUserFeature(fa.userId, fa.familyId, 'chatCalls');
    const body = z
      .object({
        calleeId: z.number().int().positive().nullable().optional(),
        callType: z.enum(['VIDEO', 'AUDIO']).default('VIDEO'),
      })
      .parse(req.body);

    const calleeId = body.calleeId ?? null;
    if (calleeId) {
      if (calleeId === fa.userId) throw badRequest('INVALID_CALLEE', 'Cannot call yourself');
      await assertMemberOrLinkedDoctor(calleeId, fa.familyId);
    }

    await pool.execute(
      `UPDATE chat_calls SET status = 'MISSED', ended_at = UTC_TIMESTAMP()
       WHERE family_id = ? AND caller_id = ? AND status = 'RINGING'`,
      [fa.familyId, fa.userId]
    );

    const [ins] = await pool.execute(
      `INSERT INTO chat_calls (family_id, caller_id, callee_id, call_type, status, started_at)
       VALUES (?, ?, ?, ?, 'RINGING', UTC_TIMESTAMP())`,
      [fa.familyId, fa.userId, calleeId, body.callType]
    );
    const callId = Number((ins as { insertId: number }).insertId);
    const call = (await loadCallById(callId))!;

    const event = { type: 'call:invite', familyId: fa.familyId, call };
    await publishReminderEvent({
      familyId: fa.familyId,
      targetUserIds: calleeId ? [calleeId] : undefined,
      excludeUserId: fa.userId,
      eventType: 'call:invite',
      callId: call.id,
      payload: event,
    });
    const callKindLabel = call.callType === 'VIDEO' ? 'Video Call' : 'Voice Call';
    await pool
      .execute(
        `INSERT IGNORE INTO notification_outbox
           (family_id, user_id, kind, title, body, payload_json, idempotency_key)
         VALUES (?, ?, 'CALL_INCOMING', ?, ?, ?, ?)`,
        [
          fa.familyId,
          calleeId ?? null,
          `Incoming ${callKindLabel}`,
          `${call.callerName} is calling you on CareCircle`,
          JSON.stringify({
            type: 'call:invite',
            kind: 'CALL_INCOMING',
            familyId: fa.familyId,
            callId: call.id,
            callType: call.callType,
            callerId: call.callerId,
            callerName: call.callerName,
            excludeUserId: fa.userId,
            includeDoctors: calleeId == null,
            route: `/call/${call.id}`,
          }),
          `call-inv-${call.id}`,
        ]
      )
      .catch(() => {});
    void triggerOutboxSend().catch(() => {});

    res.status(201).json({ call });
  } catch (err) {
    next(err);
  }
});

interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

function getWebRtcIceServers(): IceServerConfig[] {
  const rawJson = (process.env.WEBRTC_ICE_SERVERS_JSON ?? '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as IceServerConfig[];
      }
    } catch {
      /* fall through to defaults */
    }
  }
  const servers: IceServerConfig[] = [...DEFAULT_STUN_SERVERS];
  const turnUrl = (process.env.TURN_URL ?? '').trim();
  if (turnUrl) {
    const entry: IceServerConfig = { urls: turnUrl };
    if (process.env.TURN_USERNAME?.trim()) entry.username = process.env.TURN_USERNAME.trim();
    if (process.env.TURN_CREDENTIAL?.trim()) entry.credential = process.env.TURN_CREDENTIAL.trim();
    servers.push(entry);
  }
  return servers;
}

async function loadAuthorizedCall(callId: number, userId: number) {
  const call = await loadCallById(callId);
  if (!call) throw notFound('Call not found');
  await assertMemberOrLinkedDoctor(userId, call.familyId);
  return call;
}

chatRouter.get('/calls/:callId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const call = await loadAuthorizedCall(Number(req.params.callId), r.userId);
    res.json({ call, iceServers: getWebRtcIceServers() });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/calls/:callId/accept', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const call = await loadAuthorizedCall(Number(req.params.callId), r.userId);
    if (call.status === 'RINGING') {
      await pool.execute(
        `UPDATE chat_calls SET status = 'ACTIVE', answered_at = UTC_TIMESTAMP() WHERE id = ?`,
        [call.id]
      );
    }
    const updated = (await loadCallById(call.id))!;
    const payload = { type: 'call:status', familyId: updated.familyId, call: updated, actorId: r.userId };
    if (updated.calleeId) {
      broadcastToUsers([updated.callerId], payload);
    }
    await publishReminderEvent({
      familyId: updated.familyId,
      targetUserIds: updated.calleeId ? [updated.calleeId] : undefined,
      eventType: 'call:status',
      callId: updated.id,
      payload,
    });
    res.json({ call: updated });
  } catch (err) {
    next(err);
  }
});

async function finishCall(callId: number, actorId: number, targetStatus: 'DECLINED' | 'ENDED') {
  const existing = await loadAuthorizedCall(callId, actorId);
  if (existing.status === 'ENDED' || existing.status === 'DECLINED' || existing.status === 'MISSED') {
    return existing;
  }

  const finalStatus = existing.status === 'ACTIVE' ? 'ENDED' : targetStatus;
  await pool.execute(
    `UPDATE chat_calls SET status = ?, ended_at = UTC_TIMESTAMP() WHERE id = ?`,
    [finalStatus, callId]
  );
  const updated = (await loadCallById(callId))!;

  let durationLabel = '';
  if (updated.answeredAt && updated.endedAt) {
    const sec = Math.max(0, Math.round((new Date(updated.endedAt).getTime() - new Date(updated.answeredAt).getTime()) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    durationLabel = ` · ${mm}:${ss}`;
  }
  const summary =
    finalStatus === 'DECLINED'
      ? `${updated.callType === 'VIDEO' ? 'Video' : 'Audio'} call declined`
      : updated.answeredAt
        ? `${updated.callType === 'VIDEO' ? 'Video' : 'Audio'} call${durationLabel}`
        : `Missed ${updated.callType === 'VIDEO' ? 'video' : 'audio'} call`;

  const [msgIns] = await pool.execute(
    `INSERT INTO chat_messages (family_id, sender_id, recipient_id, kind, body, created_at)
     VALUES (?, ?, ?, 'CALL', ?, UTC_TIMESTAMP())`,
    [updated.familyId, updated.callerId, updated.calleeId ?? null, summary]
  );
  const msg = await loadMessageById(Number((msgIns as { insertId: number }).insertId));

  const statusPayload = { type: 'call:status', familyId: updated.familyId, call: updated, actorId };
  if (updated.calleeId) {
    broadcastToUsers([updated.callerId], statusPayload);
  }
  await publishReminderEvent({
    familyId: updated.familyId,
    targetUserIds: updated.calleeId ? [updated.calleeId] : undefined,
    eventType: 'call:status',
    callId: updated.id,
    payload: statusPayload,
  });
  if (msg) {
    await emitMessage(updated.familyId, updated.callerId, updated.calleeId ?? null, msg, { notifyPush: false });
  }
  return updated;
}

chatRouter.post('/calls/:callId/reject', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const call = await finishCall(Number(req.params.callId), r.userId, 'DECLINED');
    res.json({ call });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/calls/:callId/end', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const call = await finishCall(Number(req.params.callId), r.userId, 'ENDED');
    res.json({ call });
  } catch (err) {
    next(err);
  }
});
