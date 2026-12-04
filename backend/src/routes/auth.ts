import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pool, withTransaction } from '../config/db.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  signAccessToken,
  newRefreshToken,
  hashToken,
  refreshExpiryDate,
} from '../utils/tokens.js';
import { badRequest, conflict, unauthorized, notFound, paymentRequired } from '../utils/errors.js';
import { decodeValidatedImage, EXT_TO_IMAGE_MIME } from '../utils/images.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { broadcastToFamily } from '../realtime/hub.js';
import { resolveUserEntitlement } from '../utils/billing.js';
import { ensureCareModuleSchema } from '../utils/careModuleSchema.js';
import { linkUserToMatchingDoctors } from '../utils/doctorLink.js';

export const authRouter = Router();

const AVATAR_ROOT = path.resolve(process.cwd(), 'storage', 'avatars');
const AVATAR_URL_PREFIX = '/api/v1/auth/avatars/';
const AVATAR_FILE_RE = /^\d+-[0-9a-f-]{36}\.(jpg|jpeg|png|webp|gif|bmp|tiff|heic|heif|avif)$/i;

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(5).max(20).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  keyPrefix: 'auth',
  keyFn: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return email ? `${req.ip ?? 'u'}:${email}` : (req.ip ?? 'unknown');
  },
});
const refreshLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5000, keyPrefix: 'refresh' });

interface UserRow {
  id: number;
  email: string;
  phone: string | null;
  password_hash: string;
  role: string;
  status: string;
  locale: string;
  timezone: string;
  easy_mode?: number;
  tts_enabled?: number;
  heart_condition_safe?: number;
  heart_safety_answered?: number;
  sound_volume?: number;
  full_name?: string | null;
  avatar_url?: string | null;
}

async function loadUserBy(by: 'email' | 'id', value: string | number): Promise<UserRow | undefined> {
  await ensureCareModuleSchema();
  const column = by === 'id' ? 'u.id' : 'u.email';
  const [rows] = await pool.execute(
    `SELECT u.id, u.email, u.phone, u.password_hash, u.role, u.status, u.locale, u.timezone,
            p.full_name, p.avatar_url, p.easy_mode, p.tts_enabled,
            p.heart_condition_safe, p.heart_safety_answered, p.sound_volume
     FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id
     WHERE ${column} = ?`,
    [value]
  );
  return (rows as UserRow[])[0];
}

function loadUserWithProfile(email: string): Promise<UserRow | undefined> {
  return loadUserBy('email', email);
}

async function deleteAvatarFile(avatarUrl: string | null | undefined): Promise<void> {
  if (!avatarUrl || !avatarUrl.startsWith(AVATAR_URL_PREFIX)) return;
  const fileName = avatarUrl.slice(AVATAR_URL_PREFIX.length);
  if (!AVATAR_FILE_RE.test(fileName)) return;
  try {
    await unlink(path.join(AVATAR_ROOT, fileName));
  } catch {
    /* file already gone */
  }
}

function publicUser(u: UserRow) {
  return {
    id: u.id,
    email: u.email,
    phone: u.phone,
    role: u.role === 'admin' ? ('admin' as const) : ('user' as const),
    fullName: u.full_name ?? null,
    avatarUrl: u.avatar_url ?? null,
    locale: u.locale,
    timezone: u.timezone,
    easyMode: Boolean(u.easy_mode ?? 0),
    ttsEnabled: Boolean(u.tts_enabled ?? 1),
    heartConditionSafe: Boolean(u.heart_condition_safe ?? 0),
    heartSafetyAnswered: Boolean(u.heart_safety_answered ?? 0),
    soundVolume: u.sound_volume === null || u.sound_volume === undefined ? (u.heart_condition_safe ? 0 : 100) : Math.max(0, Math.min(100, Number(u.sound_volume))),
  };
}

async function syncDoctorLinksAndNotify(user: UserRow): Promise<void> {
  const familyIds = await linkUserToMatchingDoctors({
    userId: user.id,
    email: user.email,
    phone: user.phone,
  });
  for (const fid of familyIds) {
    await broadcastToFamily(fid, {
      type: 'doctor:linked',
      familyId: fid,
      doctorUserId: user.id,
      fullName: user.full_name ?? null,
    }).catch(() => {});
  }
}

async function emitProfileUpdatedToFamilies(user: ReturnType<typeof publicUser>): Promise<void> {
  const [rows] = await pool.execute(
    `SELECT DISTINCT family_id FROM family_members WHERE user_id = ? AND status = 'ACTIVE'
     UNION
     SELECT DISTINCT family_id FROM doctors WHERE doctor_user_id = ?`,
    [user.id, user.id]
  );
  for (const row of rows as Array<{ family_id: number }>) {
    const familyId = Number(row.family_id);
    await broadcastToFamily(familyId, {
      type: 'profile:updated',
      familyId,
      userId: user.id,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
    });
  }
}

async function issueTokens(userId: number, email: string) {
  const accessToken = signAccessToken({ sub: userId, email });
  const { token, hash } = newRefreshToken();
  await pool.execute(
    'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
    [userId, hash, refreshExpiryDate()]
  );
  return { accessToken, refreshToken: token };
}

authRouter.post('/register', authLimiter, async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const existing = await loadUserWithProfile(body.email);
    if (existing) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');

    const [result] = await pool.execute(
      `INSERT INTO users (email, phone, password_hash, timezone, locale, first_seen_at, last_login_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [body.email, body.phone ?? null, hashPassword(body.password), 'Asia/Kolkata', 'en']
    );
    const userId = Number((result as { insertId: number }).insertId);
    await pool.execute('INSERT INTO user_profiles (user_id, full_name) VALUES (?, ?)', [
      userId,
      body.fullName,
    ]);
    const user = await loadUserWithProfile(body.email);
    await syncDoctorLinksAndNotify(user!).catch(() => {});
    const tokens = await issueTokens(userId, body.email);
    res.status(201).json({ user: publicUser(user!), ...tokens });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authLimiter, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const user = await loadUserWithProfile(body.email);
    // Same message whether the user exists or not (no account enumeration).
    if (!user || !verifyPassword(body.password, user.password_hash)) {
      throw unauthorized('Invalid email or password');
    }
    if (user.status !== 'active') throw unauthorized('This account is not active');
    await pool
      .execute(
        'UPDATE users SET first_seen_at = COALESCE(first_seen_at, UTC_TIMESTAMP()), last_login_at = UTC_TIMESTAMP() WHERE id = ?',
        [user.id]
      )
      .catch(() => {});
    await syncDoctorLinksAndNotify(user).catch(() => {});

    // If user is a linked member of an expired family plan (not organizer/buyer), lock login and instruct upgrade
    if (user.role !== 'admin') {
      const ent = await resolveUserEntitlement(user.id, null);
      if (ent.planStatus === 'EXPIRED' && ent.familyId != null && !ent.isFamilyBuyerOrAdmin) {
        const who = ent.familyBuyerName ? ` (${ent.familyBuyerName})` : '';
        throw paymentRequired(
          `Your plan has expired (${ent.planName}). Ask your family head${who} to upgrade, or choose a plan to unlock all members.`,
          {
            code: 'PLAN_EXPIRED',
            planStatus: ent.planStatus,
            planName: ent.planName,
            familyName: ent.familyName,
            organizerName: ent.familyBuyerName,
          }
        );
      }
    }

    const tokens = await issueTokens(user.id, user.email);
    res.json({ user: publicUser(user), ...tokens });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', refreshLimiter, async (req, res, next) => {
  try {
    const schema = z.object({ refreshToken: z.string().min(10) });
    const { refreshToken } = schema.parse(req.body);
    const tokenHash = hashToken(refreshToken);

    const outcome = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at, rt.replaced_by,
                TIMESTAMPDIFF(SECOND, rt.revoked_at, NOW(6)) AS revoked_ago_sec,
                u.email, u.status
         FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
         WHERE rt.token_hash = ? FOR UPDATE`,
        [tokenHash]
      );
      const row = (rows as Array<{
        id: number;
        user_id: number;
        expires_at: string;
        revoked_at: string | null;
        replaced_by: number | null;
        revoked_ago_sec: number | null;
        email: string;
        status: string;
      }>)[0];
      if (!row) throw unauthorized('Invalid refresh token');

      let rotateSourceId = row.id;
      if (row.revoked_at) {
        // Grace window (<= 15s) for rapid F5 reloads / multi-tab refresh races before client storage updates
        const inGrace =
          row.revoked_ago_sec !== null &&
          row.revoked_ago_sec >= 0 &&
          row.revoked_ago_sec <= 15 &&
          row.replaced_by !== null;
        if (inGrace) {
          const [repRows] = await conn.execute(
            `SELECT id, expires_at, revoked_at FROM refresh_tokens WHERE id = ? FOR UPDATE`,
            [row.replaced_by]
          );
          const rep = (repRows as Array<{ id: number; expires_at: string; revoked_at: string | null }>)[0];
          const repExp = rep ? new Date(String(rep.expires_at).replace(' ', 'T') + 'Z') : null;
          if (rep && !rep.revoked_at && repExp && repExp > new Date()) {
            rotateSourceId = rep.id;
          } else {
            throw unauthorized('Refresh token recently rotated');
          }
        } else {
          // Stale token reuse -> revoke the chain for this user
          await conn.execute('UPDATE refresh_tokens SET revoked_at = NOW(6) WHERE user_id = ? AND revoked_at IS NULL', [
            row.user_id,
          ]);
          throw unauthorized('Refresh token reuse detected, session revoked');
        }
      }

      const expDate = new Date(String(row.expires_at).replace(' ', 'T') + 'Z');
      if (Number.isNaN(expDate.getTime()) || expDate < new Date()) throw unauthorized('Refresh token expired');
      if (row.status !== 'active') throw unauthorized('Account is not active');

      const accessToken = signAccessToken({ sub: row.user_id, email: row.email });
      const { token, hash } = newRefreshToken();
      const [ins] = await conn.execute(
        'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)',
        [row.user_id, hash, refreshExpiryDate()]
      );
      await conn.execute('UPDATE refresh_tokens SET revoked_at = NOW(6), replaced_by = ? WHERE id = ?', [
        Number((ins as { insertId: number }).insertId),
        rotateSourceId,
      ]);
      return { accessToken, refreshToken: token };
    });
    res.json(outcome);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const schema = z.object({ refreshToken: z.string().min(10).optional() });
    const body = schema.parse(req.body);
    if (body.refreshToken) {
      await pool.execute(
        'UPDATE refresh_tokens SET revoked_at = NOW(6) WHERE token_hash = ? AND revoked_at IS NULL',
        [hashToken(body.refreshToken)]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const user = await loadUserBy('id', r.userId);
    if (!user) throw notFound('User not found');
    await syncDoctorLinksAndNotify(user).catch(() => {});
    res.json({ user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

/** Update profile details & preferences (name, email, phone, easy mode, tts, locale). */
authRouter.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fullName: z.string().trim().min(2).max(120).optional(),
      email: z.string().trim().email().max(255).optional(),
      phone: z.union([z.string().trim().min(5).max(20), z.literal('')]).nullable().optional(),
      locale: z.enum(['en', 'te']).optional(),
      easyMode: z.boolean().optional(),
      ttsEnabled: z.boolean().optional(),
      heartConditionSafe: z.boolean().optional(),
      heartSafetyAnswered: z.boolean().optional(),
      soundVolume: z.number().int().min(0).max(100).optional(),
      timezone: z.string().max(64).optional(),
    });
    const body = schema.parse(req.body);
    const r = req as unknown as AuthedRequest;
    const current = await loadUserBy('id', r.userId);
    if (!current) throw notFound('User not found');

    if (body.email !== undefined && body.email.toLowerCase() !== current.email.toLowerCase()) {
      const [dup] = await pool.execute('SELECT id FROM users WHERE email = ? AND id != ?', [body.email, r.userId]);
      if ((dup as unknown[]).length > 0) {
        throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
      }
      await pool.execute('UPDATE users SET email = ? WHERE id = ?', [body.email, r.userId]);
    }
    if (body.phone !== undefined) {
      const nextPhone = body.phone && body.phone.trim() ? body.phone.trim() : null;
      await pool.execute('UPDATE users SET phone = ? WHERE id = ?', [nextPhone, r.userId]);
    }
    if (body.locale) await pool.execute('UPDATE users SET locale = ? WHERE id = ?', [body.locale, r.userId]);
    if (body.timezone) await pool.execute('UPDATE users SET timezone = ? WHERE id = ?', [body.timezone, r.userId]);

    if (
      body.fullName !== undefined ||
      body.easyMode !== undefined ||
      body.ttsEnabled !== undefined ||
      body.heartConditionSafe !== undefined ||
      body.heartSafetyAnswered !== undefined ||
      body.soundVolume !== undefined
    ) {
      let nextVolume: number | null =
        body.soundVolume === undefined ? null : Math.max(0, Math.min(100, Math.round(body.soundVolume)));
      if (body.heartConditionSafe === true && nextVolume === null) {
        nextVolume = 0;
      } else if (body.heartConditionSafe === false && nextVolume === null && Number(current.sound_volume ?? 100) === 0) {
        nextVolume = 100;
      }
      const nextAnswered: number | null =
        body.heartSafetyAnswered !== undefined
          ? body.heartSafetyAnswered
            ? 1
            : 0
          : body.heartConditionSafe !== undefined
            ? 1
            : null;
      await pool.execute('INSERT IGNORE INTO user_profiles (user_id, full_name) VALUES (?, ?)', [
        r.userId,
        body.fullName ?? current.full_name ?? 'User',
      ]);
      await pool.execute(
        `UPDATE user_profiles
         SET full_name = COALESCE(?, full_name),
             easy_mode = COALESCE(?, easy_mode),
             tts_enabled = COALESCE(?, tts_enabled),
             heart_condition_safe = COALESCE(?, heart_condition_safe),
             heart_safety_answered = COALESCE(?, heart_safety_answered),
             sound_volume = COALESCE(?, sound_volume)
         WHERE user_id = ?`,
        [
          body.fullName ?? null,
          body.easyMode === undefined ? null : body.easyMode ? 1 : 0,
          body.ttsEnabled === undefined ? null : body.ttsEnabled ? 1 : 0,
          body.heartConditionSafe === undefined ? null : body.heartConditionSafe ? 1 : 0,
          nextAnswered,
          nextVolume,
          r.userId,
        ]
      );
    }

    const user = await loadUserBy('id', r.userId);
    if (body.email !== undefined || body.phone !== undefined) {
      await syncDoctorLinksAndNotify(user!).catch(() => {});
    }
    const pub = publicUser(user!);
    void emitProfileUpdatedToFamilies(pub).catch(() => {});
    res.json({ user: pub });
  } catch (err) {
    next(err);
  }
});

/** Upload or replace the signed-in user's profile avatar image. */
authRouter.post('/me/avatar', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      fileName: z.string().min(1).max(255).optional(),
      mimeType: z.string().max(120).optional(),
      base64: z.string().min(16),
    });
    const body = schema.parse(req.body);
    const r = req as unknown as AuthedRequest;
    const current = await loadUserBy('id', r.userId);
    if (!current) throw notFound('User not found');

    const { buffer, ext } = decodeValidatedImage(body.base64);
    await mkdir(AVATAR_ROOT, { recursive: true });
    const fileName = `${r.userId}-${randomUUID()}.${ext}`;
    await writeFile(path.join(AVATAR_ROOT, fileName), buffer, { mode: 0o644 });

    const nextUrl = `${AVATAR_URL_PREFIX}${fileName}`;
    await pool.execute(
      `INSERT INTO user_profiles (user_id, full_name, avatar_url)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE avatar_url = VALUES(avatar_url)`,
      [r.userId, current.full_name ?? 'User', nextUrl]
    );
    await deleteAvatarFile(current.avatar_url);

    const updated = await loadUserBy('id', r.userId);
    const pub = publicUser(updated!);
    void emitProfileUpdatedToFamilies(pub).catch(() => {});
    res.json({ user: pub });
  } catch (err) {
    next(err);
  }
});

/** Remove the signed-in user's profile avatar image. */
authRouter.delete('/me/avatar', requireAuth, async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const current = await loadUserBy('id', r.userId);
    if (!current) throw notFound('User not found');

    await pool.execute('UPDATE user_profiles SET avatar_url = NULL WHERE user_id = ?', [r.userId]);
    await deleteAvatarFile(current.avatar_url);

    const updated = await loadUserBy('id', r.userId);
    const pub = publicUser(updated!);
    void emitProfileUpdatedToFamilies(pub).catch(() => {});
    res.json({ user: pub });
  } catch (err) {
    next(err);
  }
});

/** Serve a stored profile avatar image by safe UUID filename. */
authRouter.get('/avatars/:file', async (req, res, next) => {
  try {
    const file = String(req.params.file ?? '');
    if (!AVATAR_FILE_RE.test(file)) throw notFound('Avatar not found');
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = EXT_TO_IMAGE_MIME[ext] ?? 'application/octet-stream';
    const bytes = await readFile(path.join(AVATAR_ROOT, file)).catch(() => null);
    if (!bytes) throw notFound('Avatar not found');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(bytes);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/forgot-password', authLimiter, async (req, res, next) => {
  try {
    const schema = z.object({ email: z.string().email() });
    const { email } = schema.parse(req.body);
    const user = await loadUserWithProfile(email);
    // Always respond the same to avoid revealing whether an account exists.
    if (user) {
      const { token, hash } = newRefreshToken();
      await pool.execute(
        `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(6), INTERVAL 30 MINUTE))`,
        [user.id, hash]
      );
      // Dev mode: no mail service configured — log a reset token for local testing.
      console.log(`[password-reset] token for ${email}: ${token}`);
    }
    res.json({ ok: true, message: 'If an account exists for that email, a reset link has been sent.' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/reset-password', authLimiter, async (req, res, next) => {
  try {
    const schema = z.object({ token: z.string().min(10), password: z.string().min(8).max(128) });
    const body = schema.parse(req.body);
    const tokenHash = hashToken(body.token);
    const [rows] = await pool.execute(
      `SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?`,
      [tokenHash]
    );
    const row = (rows as Array<{ id: number; user_id: number; expires_at: string; revoked_at: string | null }>)[0];
    if (!row || row.revoked_at || new Date(row.expires_at + 'Z') < new Date()) {
      throw badRequest('INVALID_TOKEN', 'Reset token is invalid or expired');
    }
    await pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(body.password), row.user_id]);
    await pool.execute('UPDATE refresh_tokens SET revoked_at = NOW(6) WHERE user_id = ? AND revoked_at IS NULL', [row.user_id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
