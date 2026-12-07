import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import {
  requireFamily,
  requireFamilyOrLinkedDoctor,
  assertMemberOfFamily,
  type FamilyAccess,
} from '../middleware/family.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { assertFamilyCanInviteOrAddMember } from '../utils/billing.js';
import { invalidateFamilyMemberCache } from '../realtime/hub.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { randomBytes } from 'node:crypto';

export const familiesRouter = Router();
familiesRouter.use(requireAuth);

const MAX_MEMBERS = 50_000;

function mapFamily(row: Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    createdAt: row.created_at,
    memberCount: Number(row.member_count ?? 0),
  };
}

function mapMember(row: Record<string, any>) {
  return {
    id: row.id,
    userId: row.user_id,
    role: row.role,
    status: row.status,
    fullName: row.full_name ?? 'Unknown',
    email: row.email,
    phone: row.phone ?? null,
    avatarUrl: row.avatar_url ?? null,
    joinedAt: row.joined_at,
  };
}

function normalizeTimeZone(tz?: string | null): string | null {
  const clean = tz?.trim();
  if (!clean) return null;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: clean });
    return clean;
  } catch {
    return null;
  }
}

/** Create family; creator becomes ADMIN. */
familiesRouter.post('/', async (req, res, next) => {
  try {
    const body = z
      .object({
        name: z.string().min(2).max(120),
        timezone: z.string().max(64).optional(),
      })
      .parse(req.body);
    const resolvedTz = normalizeTimeZone(body.timezone) ?? 'Asia/Kolkata';
    const r = req as unknown as AuthedRequest;
    const familyId = await withTransaction(async (conn) => {
      const [ins] = await conn.execute('INSERT INTO families (name, timezone, created_by) VALUES (?, ?, ?)', [
        body.name,
        resolvedTz,
        r.userId,
      ]);
      const id = Number((ins as { insertId: number }).insertId);
      await conn.execute(
        "INSERT INTO family_members (family_id, user_id, role, status) VALUES (?, ?, 'ADMIN', 'ACTIVE')",
        [id, r.userId]
      );
      await conn.execute(
        'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
        [id, r.userId, 'FAMILY_CREATED', 'family', id]
      );
      return id;
    });
    const [rows] = await pool.execute(
      `SELECT f.*, (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id AND m.status='ACTIVE') AS member_count
       FROM families f WHERE f.id = ?`,
      [familyId]
    );
    res.status(201).json(mapFamily((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

familiesRouter.get('/', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    await ensureDoctorLinkSchema();
    const [[memberRows], [doctorRows]] = await Promise.all([
      pool.execute(
        `SELECT f.id, f.name, f.timezone, f.created_at,
                (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id AND m.status='ACTIVE') AS member_count,
                fm.role AS my_role
         FROM families f
         JOIN family_members fm ON fm.family_id = f.id
         WHERE fm.user_id = ? AND fm.status = 'ACTIVE'
         ORDER BY f.created_at`,
        [r.userId]
      ),
      pool.execute(
        `SELECT f.id, f.name, f.timezone, f.created_at,
                (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id AND m.status='ACTIVE') AS member_count
         FROM doctors d
         JOIN families f ON f.id = d.family_id
         WHERE d.doctor_user_id = ?
         ORDER BY d.id`,
        [r.userId]
      ),
    ]);
    const itemsMap = new Map<number, ReturnType<typeof mapFamily> & { myRole: string }>();
    for (const row of memberRows as Record<string, any>[]) {
      itemsMap.set(Number(row.id), { ...mapFamily(row), myRole: row.my_role });
    }
    for (const row of doctorRows as Record<string, any>[]) {
      const fid = Number(row.id);
      if (!itemsMap.has(fid)) {
        itemsMap.set(fid, { ...mapFamily(row), myRole: 'DOCTOR' });
      }
    }
    res.json({ items: Array.from(itemsMap.values()) });
  } catch (err) {
    next(err);
  }
});

familiesRouter.get('/:familyId', requireFamilyOrLinkedDoctor, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const [[rows], [memberRows]] = await Promise.all([
      pool.execute(
        `SELECT f.id, f.name, f.timezone, f.created_at,
                (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id AND m.status='ACTIVE') AS member_count
         FROM families f WHERE f.id = ?`,
        [fa.familyId]
      ),
      pool.execute(
        `SELECT fm.id, fm.user_id, fm.role, fm.status, fm.joined_at,
                u.email, u.phone, p.full_name, p.avatar_url
         FROM family_members fm
         JOIN users u ON u.id = fm.user_id
         LEFT JOIN user_profiles p ON p.user_id = u.id
         WHERE fm.family_id = ? AND fm.status != 'REMOVED'
         ORDER BY FIELD(fm.role,'ADMIN','CAREGIVER','SENIOR','MEMBER'), fm.joined_at`,
        [fa.familyId]
      ),
    ]);
    const row = (rows as Record<string, any>[])[0];
    if (!row) throw notFound('Family not found');
    res.json({
      ...mapFamily(row),
      myRole: fa.role,
      members: (memberRows as Record<string, any>[]).map(mapMember),
    });
  } catch (err) {
    next(err);
  }
});

/** Update family timezone cleanly (or upgrade legacy UTC default from device). */
familiesRouter.patch('/:familyId/timezone', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const body = z
      .object({
        timezone: z.string().min(2).max(64),
        onlyIfUtc: z.boolean().optional(),
      })
      .parse(req.body);
    const cleanTz = normalizeTimeZone(body.timezone);
    if (!cleanTz) throw badRequest('INVALID_TIMEZONE', 'Unsupported IANA time zone');
    if (body.onlyIfUtc) {
      await pool.execute(
        `UPDATE families SET timezone = ? WHERE id = ? AND (timezone IS NULL OR timezone = '' OR UPPER(timezone) = 'UTC')`,
        [cleanTz, fa.familyId]
      );
    } else {
      await pool.execute('UPDATE families SET timezone = ? WHERE id = ?', [cleanTz, fa.familyId]);
    }
    const [rows] = await pool.execute(
      `SELECT f.id, f.name, f.timezone, f.created_at,
              (SELECT COUNT(*) FROM family_members m WHERE m.family_id = f.id AND m.status='ACTIVE') AS member_count
       FROM families f WHERE f.id = ?`,
      [fa.familyId]
    );
    res.json(mapFamily((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

familiesRouter.get('/:familyId/members', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    const rawLimit = Number(req.query.limit ?? 500);
    const rawOffset = Number(req.query.offset ?? 0);
    const limit = Number.isFinite(rawLimit) ? Math.trunc(Math.min(Math.max(rawLimit, 1), 2000)) : 500;
    const offset = Number.isFinite(rawOffset) ? Math.trunc(Math.max(rawOffset, 0)) : 0;

    const [[countRows], [rows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS total FROM family_members WHERE family_id = ? AND status != 'REMOVED'`,
        [fa.familyId]
      ),
      pool.execute(
        `SELECT fm.id, fm.user_id, fm.role, fm.status, fm.joined_at,
                u.email, u.phone, p.full_name, p.avatar_url
         FROM family_members fm
         JOIN users u ON u.id = fm.user_id
         LEFT JOIN user_profiles p ON p.user_id = u.id
         WHERE fm.family_id = ? AND fm.status != 'REMOVED'
         ORDER BY FIELD(fm.role,'ADMIN','CAREGIVER','SENIOR','MEMBER'), fm.joined_at
         LIMIT ${limit} OFFSET ${offset}`,
        [fa.familyId]
      ),
    ]);
    const total = Number((countRows as Array<{ total: number }>)[0]?.total ?? 0);
    res.json({ items: (rows as Record<string, any>[]).map(mapMember), total, limit, offset });
  } catch (err) {
    next(err);
  }
});

/** Invite: random unguessable token, expiry, limited or bulk uses (enforces 2-member cap unless 5M / 1Y Unlimited plan). */
familiesRouter.post('/:familyId/invites', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    if (fa.role !== 'ADMIN' && fa.role !== 'CAREGIVER') throw forbidden('Only admins/caregivers can invite');
    await assertFamilyCanInviteOrAddMember(fa.familyId);
    const body = z
      .object({
        role: z.enum(['ADMIN', 'CAREGIVER', 'MEMBER', 'SENIOR']).default('MEMBER'),
        email: z.string().email().optional(),
        expiresInHours: z.number().int().min(1).max(720).default(72),
        maxUses: z.number().int().min(1).max(10_000).default(1),
      })
      .parse(req.body);

    const token = randomBytes(24).toString('base64url');
    const [result] = await pool.execute(
      `INSERT INTO family_invites (family_id, token, role, email, invited_by, max_uses, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(6), INTERVAL ? HOUR))`,
      [fa.familyId, token, body.role, body.email ?? null, fa.userId, body.maxUses, body.expiresInHours]
    );
    await pool.execute(
      'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
      [fa.familyId, fa.userId, 'INVITE_CREATED', 'invite', Number((result as { insertId: number }).insertId)]
    );
    const [rows] = await pool.execute('SELECT expires_at FROM family_invites WHERE id = ?', [
      Number((result as { insertId: number }).insertId),
    ]);
    const expiresAt = (rows as Array<{ expires_at: string }>)[0]?.expires_at;
    res.status(201).json({
      token,
      expiresAt,
      url: `carecircle://invite/${token}`, // app deep link
    });
  } catch (err) {
    next(err);
  }
});

function extractInviteToken(raw: string): string {
  const value = raw.trim();
  const inviteMatch = value.match(/(?:^|\/)invite\/([^/?#\s]+)/i);
  if (inviteMatch?.[1]) return inviteMatch[1].trim();
  return value;
}

/** Join family by invite token — enforces 10-member cap transactionally. */
familiesRouter.post('/invites/join', async (req, res, next) => {
  try {
    const body = z.object({ token: z.string().min(10) }).parse(req.body);
    const token = extractInviteToken(body.token);
    const r = req as unknown as AuthedRequest;

    const result = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT * FROM family_invites WHERE token = ? FOR UPDATE`,
        [token]
      );
      const invite = (rows as Record<string, any>[])[0];
      if (!invite) throw notFound('Invite not found');
      if (invite.status !== 'PENDING') throw conflict('INVITE_INVALID', 'This invite is no longer valid');
      if (new Date(String(invite.expires_at) + 'Z') < new Date()) {
        await conn.execute('UPDATE family_invites SET status = ? WHERE id = ?', ['EXPIRED', invite.id]);
        throw conflict('INVITE_EXPIRED', 'This invite has expired');
      }
      if (Number(invite.uses) >= Number(invite.max_uses)) {
        await conn.execute('UPDATE family_invites SET status = ? WHERE id = ?', ['EXPIRED', invite.id]);
        throw conflict('INVITE_USED', 'This invite has already been used');
      }

      const familyId = Number(invite.family_id);
      const [memberRows] = await conn.execute(
        `SELECT id, status FROM family_members WHERE family_id = ? AND user_id = ? FOR UPDATE`,
        [familyId, r.userId]
      );
      const existing = (memberRows as Array<{ id: number; status: string }>)[0];
      if (existing && existing.status === 'ACTIVE') {
        return { familyId, already: true };
      }

      const [countRows] = await conn.execute(
        `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND status = 'ACTIVE' FOR UPDATE`,
        [familyId]
      );
      const activeCount = Number((countRows as Array<{ c: number }>)[0].c);
      await assertFamilyCanInviteOrAddMember(familyId, activeCount);
      if (activeCount >= MAX_MEMBERS) {
        throw conflict('FAMILY_FULL', `A family can have at most ${MAX_MEMBERS} active members`);
      }

      if (existing) {
        await conn.execute(`UPDATE family_members SET status = 'ACTIVE', role = ? WHERE id = ?`, [
          invite.role,
          existing.id,
        ]);
      } else {
        await conn.execute(
          `INSERT INTO family_members (family_id, user_id, role, status) VALUES (?, ?, ?, 'ACTIVE')`,
          [familyId, r.userId, invite.role]
        );
      }
      await conn.execute(
        `UPDATE family_invites SET uses = uses + 1, status = IF(uses + 1 >= max_uses, 'ACCEPTED', status) WHERE id = ?`,
        [invite.id]
      );
      await conn.execute(
        'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
        [familyId, r.userId, 'JOINED_FAMILY', 'family', familyId]
      );
      return { familyId, already: false };
    });

    invalidateFamilyMemberCache(result.familyId);
    const [rows] = await pool.execute('SELECT id, name, timezone, created_at FROM families WHERE id = ?', [
      result.familyId,
    ]);
    res.json(mapFamily((rows as Record<string, any>[])[0]));
  } catch (err) {
    next(err);
  }
});

/** Remove a member (admin only; cannot remove the last active admin). */
familiesRouter.delete('/:familyId/members/:memberId', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    if (fa.role !== 'ADMIN') throw forbidden('Only an admin can remove members');
    const memberId = Number(req.params.memberId);
    if (!Number.isInteger(memberId)) throw badRequest('INVALID_ID', 'Invalid member id');

    await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        'SELECT id, user_id, role FROM family_members WHERE id = ? AND family_id = ? FOR UPDATE',
        [memberId, fa.familyId]
      );
      const member = (rows as Array<{ id: number; user_id: number; role: string }>)[0];
      if (!member) throw notFound('Member not found');
      if (member.role === 'ADMIN') {
        const [countRows] = await conn.execute(
          `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND role = 'ADMIN' AND status = 'ACTIVE'`,
          [fa.familyId]
        );
        if (Number((countRows as Array<{ c: number }>)[0].c) <= 1) {
          throw conflict('LAST_ADMIN', 'Cannot remove the last admin of the family');
        }
      }
      await conn.execute(`UPDATE family_members SET status = 'REMOVED' WHERE id = ?`, [memberId]);
      await conn.execute(
        'INSERT INTO audit_logs (family_id, actor_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
        [fa.familyId, fa.userId, 'MEMBER_REMOVED', 'family_member', memberId]
      );
    });
    invalidateFamilyMemberCache(fa.familyId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Leave family (cannot leave if last admin without transferring — use remove flow). */
familiesRouter.post('/:familyId/leave', requireFamily, async (req, res, next) => {
  try {
    const fa = req as unknown as FamilyAccess;
    await withTransaction(async (conn) => {
      const [countRows] = await conn.execute(
        `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND role = 'ADMIN' AND status = 'ACTIVE'`,
        [fa.familyId]
      );
      const [myRows] = await conn.execute(
        `SELECT id FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'ACTIVE'`,
        [fa.familyId, fa.userId]
      );
      const myId = (myRows as Array<{ id: number }>)[0]?.id;
      if (!myId) throw notFound('Not a member');
      if (fa.role === 'ADMIN' && Number((countRows as Array<{ c: number }>)[0].c) <= 1) {
        throw conflict('LAST_ADMIN', 'You are the last admin — remove or transfer admin first');
      }
      await conn.execute(`UPDATE family_members SET status = 'REMOVED' WHERE id = ?`, [myId]);
    });
    invalidateFamilyMemberCache(fa.familyId);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
