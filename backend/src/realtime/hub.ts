import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { pool } from '../config/db.js';
import { isFamilyFeatureUnlocked } from '../utils/billing.js';
import {
  deviceCanReceiveEvent,
  findActiveDeviceByToken,
  recordDeviceReminderEvent,
  type ActiveDeviceContext,
} from '../utils/deviceReminders.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { toUtcIso } from '../utils/time.js';
import { verifyAccessToken } from '../utils/tokens.js';

interface ClientMeta {
  kind: 'user';
  userId: number;
  familyIds: number[];
  alive: boolean;
}

interface DeviceClientMeta {
  kind: 'device';
  device: ActiveDeviceContext;
  alive: boolean;
}

type AnySocketMeta = ClientMeta | DeviceClientMeta;

export interface PresenceInfo {
  online: boolean;
  onlineSince: string | null;
  lastSeenAt: string | null;
}

const clientsByUser = new Map<number, Set<WebSocket>>();
const deviceClients = new Set<WebSocket>();
const metaBySocket = new WeakMap<WebSocket, AnySocketMeta>();
const callRouteCache = new Map<
  number,
  { familyId: number; callerId: number; calleeId: number | null; expiresAt: number }
>();
const familyMemberCache = new Map<number, { userIds: number[]; expiresAt: number }>();
const ROUTE_CACHE_TTL_MS = 30_000;
const MAX_ROUTE_CACHE = 10_000;
const MAX_SOCKET_BUFFER_BYTES = 1_048_576;
let wss: WebSocketServer | null = null;
let heartbeat: NodeJS.Timeout | null = null;

export function invalidateFamilyMemberCache(familyId: number): void {
  familyMemberCache.delete(familyId);
}

export function getRealtimeStats(): {
  activeUsers: number;
  deviceSockets: number;
  totalSockets: number;
} {
  return {
    activeUsers: clientsByUser.size,
    deviceSockets: deviceClients.size,
    totalSockets: wss?.clients.size ?? clientsByUser.size + deviceClients.size,
  };
}

async function getUserFamilyIds(userId: number): Promise<number[]> {
  await ensureDoctorLinkSchema().catch(() => {});
  const [rows] = await pool.execute(
    `SELECT DISTINCT family_id FROM family_members WHERE user_id = ? AND status = 'ACTIVE'
     UNION
     SELECT DISTINCT family_id FROM doctors WHERE doctor_user_id = ?`,
    [userId, userId]
  );
  return (rows as Array<{ family_id: number }>).map((r) => Number(r.family_id));
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_SOCKET_BUFFER_BYTES) {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
  }
}

export function isUserOnline(userId: number): boolean {
  const set = clientsByUser.get(userId);
  if (!set) return false;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

export async function getFamilyPresence(familyId: number): Promise<{
  onlineUserIds: number[];
  presence: Record<number, PresenceInfo>;
}> {
  const memberIds = await getCachedFamilyMembers(familyId);
  if (memberIds.length === 0) return { onlineUserIds: [], presence: {} };

  const onlineUserIds: number[] = [];
  const presence: Record<number, PresenceInfo> = {};

  // Fast in-memory check first; only query user_presence DB for bounded family sizes
  if (memberIds.length > 200) {
    for (const uid of memberIds) {
      const live = isUserOnline(uid);
      if (live) onlineUserIds.push(uid);
      presence[uid] = { online: live, onlineSince: null, lastSeenAt: null };
    }
    return { onlineUserIds, presence };
  }

  const [rows] = await pool.execute(
    `SELECT user_id, is_online, online_since, last_seen_at
     FROM user_presence
     WHERE user_id IN (${memberIds.map(() => '?').join(',')})`,
    memberIds
  );
  const byId = new Map<number, Record<string, any>>();
  for (const r of rows as Record<string, any>[]) byId.set(Number(r.user_id), r);

  for (const uid of memberIds) {
    const r = byId.get(uid);
    const liveOnline = isUserOnline(uid);
    if (liveOnline) onlineUserIds.push(uid);
    presence[uid] = {
      online: liveOnline,
      onlineSince: r ? toUtcIso(r.online_since) : null,
      lastSeenAt: r ? toUtcIso(r.last_seen_at) : null,
    };
  }
  return { onlineUserIds, presence };
}

export async function getOnlineFamilyUserIds(familyId: number): Promise<number[]> {
  const { onlineUserIds } = await getFamilyPresence(familyId);
  return onlineUserIds;
}

/** Broadcast an event to every connected user across the platform (e.g. plan/offer price updates). */
export function broadcastToAllUsers(payload: unknown): void {
  const encoded = typeof payload === 'string' ? payload : JSON.stringify(payload);
  for (const sockets of clientsByUser.values()) {
    for (const ws of sockets) {
      sendJson(ws, encoded);
    }
  }
}

/** Broadcast an event to every online user in `targetUserIds`. */
export function broadcastToUsers(targetUserIds: number[], payload: unknown): void {
  const encoded = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const seen = new Set<number>();
  for (const uid of targetUserIds) {
    if (seen.has(uid)) continue;
    seen.add(uid);
    const sockets = clientsByUser.get(uid);
    if (!sockets) continue;
    for (const ws of sockets) {
      sendJson(ws, encoded);
    }
  }
}

/** Broadcast an event to every online active member of a family (uses 30s member cache for 10k scale). */
export async function broadcastToFamily(familyId: number, payload: unknown, excludeUserId?: number): Promise<void> {
  const cached = await getCachedFamilyMembers(familyId);
  const targets = excludeUserId ? cached.filter((uid) => uid !== excludeUserId) : cached;
  broadcastToUsers(targets, payload);
}

/** Broadcast an event to active family members AND any linked doctors of that family. */
export async function broadcastToFamilyAndDoctors(
  familyId: number,
  payload: unknown,
  excludeUserId?: number
): Promise<void> {
  const cached = await getCachedFamilyMembers(familyId);
  const targets = excludeUserId ? cached.filter((uid) => uid !== excludeUserId) : cached;
  broadcastToUsers(targets, payload);
}

/** Broadcast an event strictly to open paired-device sockets authorized for this family/doctor. */
export function broadcastToPairedDevices(params: {
  familyId: number;
  doctorUserId?: number | null;
  targetUserIds?: number[];
  excludeUserId?: number | null;
  payload: Record<string, any>;
}): void {
  for (const ws of deviceClients) {
    const meta = metaBySocket.get(ws);
    if (!meta || meta.kind !== 'device') continue;
    if (
      deviceCanReceiveEvent(meta.device, {
        familyId: params.familyId,
        doctorUserId: params.doctorUserId,
        targetUserIds: params.targetUserIds,
        excludeUserId: params.excludeUserId,
      })
    ) {
      sendJson(ws, params.payload);
    }
  }
}

/**
 * Record an alert/status/call/chat event for polling/background devices AND push simultaneously
 * to both logged-in user WebSockets and logged-out/paired device WebSockets.
 */
export async function publishReminderEvent(params: {
  familyId: number;
  doctorUserId?: number | null;
  targetUserIds?: number[];
  excludeUserId?: number | null;
  includeExcludeOnUserWs?: boolean;
  eventType: string;
  occurrenceId?: number | null;
  appointmentId?: number | null;
  emergencyId?: number | null;
  callId?: number | null;
  payload: Record<string, any>;
}): Promise<number | null> {
  let targetIds = params.targetUserIds ? [...params.targetUserIds] : undefined;
  if (!targetIds) {
    const [rows] = await pool.execute(
      `SELECT user_id FROM family_members WHERE family_id = ? AND status = 'ACTIVE'`,
      [params.familyId]
    );
    targetIds = (rows as Array<{ user_id: number }>).map((r) => Number(r.user_id));
    if (params.doctorUserId != null && !targetIds.includes(Number(params.doctorUserId))) {
      targetIds.push(Number(params.doctorUserId));
    } else if (params.eventType === 'chat:message' || params.eventType === 'call:invite' || params.eventType === 'call:status') {
      const [docRows] = await pool.execute(
        `SELECT doctor_user_id FROM doctors WHERE family_id = ? AND doctor_user_id IS NOT NULL`,
        [params.familyId]
      );
      for (const d of docRows as Array<{ doctor_user_id: number | null }>) {
        if (d.doctor_user_id != null && !targetIds.includes(Number(d.doctor_user_id))) {
          targetIds.push(Number(d.doctor_user_id));
        }
      }
    }
  }

  const wsTargetIds =
    params.excludeUserId != null && !params.includeExcludeOnUserWs
      ? targetIds.filter((id) => id !== Number(params.excludeUserId))
      : targetIds;

  const isAlwaysDelivered =
    params.eventType === 'alert:sos' ||
    params.eventType === 'alert:sos:location' ||
    params.eventType === 'alert:sos:updated' ||
    params.eventType === 'alert:medicine' ||
    params.eventType === 'alert:medicine:updated' ||
    params.eventType === 'alert:handled' ||
    params.eventType === 'alert:appointment' ||
    params.eventType === 'alert:appointment:updated' ||
    params.eventType === 'alert:voice_notice' ||
    params.eventType === 'schedule:sync' ||
    params.eventType === 'call:invite' ||
    params.eventType === 'call:status' ||
    params.eventType === 'chat:message';
  const bgAllowed =
    isAlwaysDelivered || (await isFamilyFeatureUnlocked(params.familyId, 'backgroundReminders').catch(() => true));
  let eventId: number | null = null;
  const restrictedTargetId =
    params.targetUserIds && params.targetUserIds.length === 1 ? Number(params.targetUserIds[0]) : null;
  if (bgAllowed) {
    try {
      eventId = await recordDeviceReminderEvent({
        familyId: params.familyId,
        doctorUserId: params.doctorUserId ?? null,
        targetUserId: restrictedTargetId,
        excludeUserId: params.excludeUserId ?? null,
        eventType: params.eventType,
        occurrenceId: params.occurrenceId ?? null,
        appointmentId: params.appointmentId ?? null,
        emergencyId: params.emergencyId ?? null,
        callId: params.callId ?? null,
        payload: params.payload,
      });
    } catch (err) {
      console.error('[deviceReminder:record]', (err as Error)?.message ?? err);
    }
  }

  broadcastToUsers(wsTargetIds, params.payload);
  if (bgAllowed) {
    broadcastToPairedDevices({
      familyId: params.familyId,
      doctorUserId: params.doctorUserId ?? null,
      targetUserIds: params.targetUserIds,
      excludeUserId: params.excludeUserId ?? null,
      payload: eventId != null ? { ...params.payload, eventId } : params.payload,
    });
  }
  return eventId;
}

async function markPresenceOnline(userId: number): Promise<void> {
  await pool.execute(
    `INSERT INTO user_presence (user_id, is_online, online_since, last_seen_at)
     VALUES (?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       online_since = IF(is_online = 0 OR online_since IS NULL, UTC_TIMESTAMP(), online_since),
       is_online = 1,
       last_seen_at = UTC_TIMESTAMP()`,
    [userId]
  );
}

async function markPresenceOffline(userId: number): Promise<void> {
  await pool.execute(
    `INSERT INTO user_presence (user_id, is_online, online_since, last_seen_at)
     VALUES (?, 0, NULL, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       is_online = 0,
       last_seen_at = UTC_TIMESTAMP()`,
    [userId]
  );
}

async function broadcastPresenceForFamilies(familyIds: number[]): Promise<void> {
  for (const fid of familyIds) {
    const { onlineUserIds, presence } = await getFamilyPresence(fid);
    await broadcastToFamilyAndDoctors(fid, { type: 'presence', familyId: fid, onlineUserIds, presence });
  }
}

async function getCallRoute(
  callId: number
): Promise<{ familyId: number; callerId: number; calleeId: number | null } | null> {
  const now = Date.now();
  const cached = callRouteCache.get(callId);
  if (cached && now < cached.expiresAt) {
    return cached;
  }
  const [callRows] = await pool.execute(
    `SELECT id, family_id, caller_id, callee_id FROM chat_calls WHERE id = ?`,
    [callId]
  );
  const call = (callRows as Array<Record<string, any>>)[0];
  if (!call) return null;

  const entry = {
    familyId: Number(call.family_id),
    callerId: Number(call.caller_id),
    calleeId: call.callee_id ? Number(call.callee_id) : null,
    expiresAt: now + ROUTE_CACHE_TTL_MS,
  };
  if (callRouteCache.size > MAX_ROUTE_CACHE) callRouteCache.clear();
  callRouteCache.set(callId, entry);
  return entry;
}

async function getCachedFamilyMembers(familyId: number): Promise<number[]> {
  const now = Date.now();
  const cached = familyMemberCache.get(familyId);
  if (cached && now < cached.expiresAt) {
    return cached.userIds;
  }
  await ensureDoctorLinkSchema().catch(() => {});
  const [rows] = await pool.execute(
    `SELECT user_id FROM family_members WHERE family_id = ? AND status = 'ACTIVE'
     UNION
     SELECT doctor_user_id AS user_id FROM doctors WHERE family_id = ? AND doctor_user_id IS NOT NULL`,
    [familyId, familyId]
  );
  const userIds = (rows as Array<{ user_id: number }>).map((r) => Number(r.user_id));
  if (familyMemberCache.size > MAX_ROUTE_CACHE) familyMemberCache.clear();
  familyMemberCache.set(familyId, { userIds, expiresAt: now + ROUTE_CACHE_TTL_MS });
  return userIds;
}

async function handleClientMessage(ws: WebSocket, meta: ClientMeta, rawText: string): Promise<void> {
  let msg: Record<string, any>;
  try {
    msg = JSON.parse(rawText) as Record<string, any>;
  } catch {
    return;
  }

  if (msg.type === 'call:signal' || msg.type === 'call:voice' || msg.type === 'call:stream') {
    const callId = Number(msg.callId);
    if (!Number.isFinite(callId) || callId <= 0) return;

    const call = await getCallRoute(callId);
    if (!call) return;

    const familyId = call.familyId;
    if (!meta.familyIds.includes(familyId)) {
      meta.familyIds = await getUserFamilyIds(meta.userId);
      if (!meta.familyIds.includes(familyId)) return;
    }

    const targetId = msg.targetUserId ? Number(msg.targetUserId) : null;
    const envelope = { ...msg, fromUserId: meta.userId, callId, familyId };

    if (targetId && targetId !== meta.userId) {
      broadcastToUsers([targetId], envelope);
    } else if (call.calleeId) {
      const otherId = call.callerId === meta.userId ? call.calleeId : call.callerId;
      broadcastToUsers([otherId], envelope);
    } else {
      const members = await getCachedFamilyMembers(familyId);
      broadcastToUsers(
        members.filter((uid) => uid !== meta.userId),
        envelope
      );
    }
    return;
  }

  if (msg.type === 'ping') {
    sendJson(ws, { type: 'pong', ts: Date.now() });
  }
}

/** Attach built-in WebSocket hub at `/ws` onto the main HTTP server. */
export function attachRealtimeServer(server: Server): void {
  wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const urlStr = req.url ?? '/';
    const url = new URL(urlStr, 'http://localhost');
    if (url.pathname !== '/ws' && url.pathname !== '/api/v1/ws') {
      socket.destroy();
      return;
    }

    const token = url.searchParams.get('token') ?? '';
    const deviceToken = (url.searchParams.get('deviceToken') ?? String(req.headers['x-device-token'] ?? '')).trim();

    if (!token && deviceToken) {
      void findActiveDeviceByToken(deviceToken)
        .then((devCtx) => {
          if (!devCtx) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
          }
          wss!.handleUpgrade(req, socket, head, (ws) => {
            const meta: DeviceClientMeta = { kind: 'device', device: devCtx, alive: true };
            metaBySocket.set(ws, meta);
            deviceClients.add(ws);

            sendJson(ws, {
              type: 'device:connected',
              userId: devCtx.userId,
              familyId: devCtx.familyId,
              familyIds: devCtx.allFamilyIds,
            });

            ws.on('pong', () => {
              meta.alive = true;
            });

            ws.on('message', (data) => {
              try {
                const parsed = JSON.parse(data.toString()) as { type?: string };
                if (parsed.type === 'ping') {
                  sendJson(ws, { type: 'pong', ts: Date.now() });
                }
              } catch {
                /* read-only device reminder socket */
              }
            });

            ws.on('close', () => {
              deviceClients.delete(ws);
            });
          });
        })
        .catch(() => {
          socket.destroy();
        });
      return;
    }

    let userId: number;
    try {
      userId = verifyAccessToken(token).sub;
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss!.handleUpgrade(req, socket, head, async (ws) => {
      const familyIds = await getUserFamilyIds(userId).catch(() => []);
      const meta: ClientMeta = { kind: 'user', userId, familyIds, alive: true };
      metaBySocket.set(ws, meta);

      let set = clientsByUser.get(userId);
      if (!set) {
        set = new Set();
        clientsByUser.set(userId, set);
      }
      set.add(ws);

      await markPresenceOnline(userId).catch(() => { });
      sendJson(ws, { type: 'connected', userId, familyIds });
      void broadcastPresenceForFamilies(familyIds).catch(() => { });

      ws.on('pong', () => {
        meta.alive = true;
      });

      ws.on('message', (data) => {
        void handleClientMessage(ws, meta, data.toString()).catch(() => { });
      });

      ws.on('close', () => {
        const s = clientsByUser.get(userId);
        if (s) {
          s.delete(ws);
          if (s.size === 0) {
            clientsByUser.delete(userId);
            void markPresenceOffline(userId)
              .catch(() => { })
              .finally(() => {
                void broadcastPresenceForFamilies(meta.familyIds).catch(() => { });
              });
          }
        }
      });
    });
  });

  heartbeat = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      const meta = metaBySocket.get(ws);
      if (!meta) continue;
      if (!meta.alive) {
        ws.terminate();
        continue;
      }
      meta.alive = false;
      ws.ping();
    }
  }, 25_000);
}

export function stopRealtimeServer(): void {
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
  if (wss) {
    wss.close();
    wss = null;
  }
  clientsByUser.clear();
  deviceClients.clear();
  callRouteCache.clear();
  familyMemberCache.clear();
}
