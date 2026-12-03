import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db.js';
import { requireAdmin, requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { broadcastToAllUsers, broadcastToFamily } from '../realtime/hub.js';
import {
  activateFamilySubscription,
  expireDueSubscriptions,
  getBillingConfig,
  getPublicGatewayStatus,
  invalidateBillingCaches,
  listSubscriptionPlans,
  saveBillingConfig,
  saveRazorpayConfig,
} from '../utils/billing.js';
import { badRequest, notFound } from '../utils/errors.js';
import { toUtcIso, utcDateTimeStr } from '../utils/time.js';
import { fetchDailyReportRangeData } from './dashboard.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildLastNDays(days: number): Array<{ date: string; label: string }> {
  const out: Array<{ date: string; label: string }> = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    const date = d.toISOString().slice(0, 10);
    const label = `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]}`;
    out.push({ date, label });
  }
  return out;
}

/** Platform-wide admin KPIs, revenue, plans, feature locks, counts, and chart series (SQL-aggregated for 10k+ scale). */
adminRouter.get('/admin/overview', async (_req, res, next) => {
  try {
    await expireDueSubscriptions(true);
    const config = await getBillingConfig();
    const now = new Date();
    const nowStr = utcDateTimeStr(now);
    const trialCutoffStr = utcDateTimeStr(new Date(now.getTime() - config.trialDays * 86_400_000));
    const daysMeta = buildLastNDays(7);
    const sevenDaysStartStr = `${daysMeta[0].date} 00:00:00`;

    const [
      [userStats],
      [famAggRows],
      [revStats],
      [fbStats],
      [careStats],
      [userDailyRows],
      [famDailyRows],
      [revDailyRows],
      [planBreakRows],
      [ratingRows],
      [adhRows],
      plans,
      gateway,
    ] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS totalUsers,
                SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeUsers,
                SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS adminUsers
         FROM users`
      ),
      pool.execute(
        `SELECT COUNT(*) AS totalFamilies,
                COALESCE(SUM(CASE WHEN EXISTS (
                  SELECT 1 FROM family_subscriptions fs
                  WHERE fs.family_id = f.id AND fs.status IN ('ACTIVE','GRANTED') AND fs.expires_at > ?
                ) THEN 1 ELSE 0 END), 0) AS paidFamilies,
                COALESCE(SUM(CASE WHEN NOT EXISTS (
                  SELECT 1 FROM family_subscriptions fs
                  WHERE fs.family_id = f.id AND fs.status IN ('ACTIVE','GRANTED') AND fs.expires_at > ?
                ) AND NOT EXISTS (
                  SELECT 1 FROM family_subscriptions fs2
                  WHERE fs2.family_id = f.id AND fs2.status = 'EXPIRED'
                ) AND f.created_at > ? THEN 1 ELSE 0 END), 0) AS trialFamilies
         FROM families f`,
        [nowStr, nowStr, trialCutoffStr]
      ),
      pool.execute(
        `SELECT COALESCE(SUM(CASE WHEN status IN ('ACTIVE','GRANTED','EXPIRED') AND amount_inr > 0 THEN amount_inr ELSE 0 END), 0) AS totalRevenue,
                COUNT(CASE WHEN amount_inr > 0 THEN 1 ELSE NULL END) AS paidOrders
         FROM family_subscriptions`
      ),
      pool.execute(
        `SELECT COUNT(*) AS totalFeedback,
                COALESCE(AVG(rating), 0) AS avgRating,
                SUM(CASE WHEN status = 'NEW' THEN 1 ELSE 0 END) AS newFeedback
         FROM app_feedback`
      ),
      pool.execute(
        `SELECT
           (SELECT COUNT(*) FROM medicines WHERE status = 'ACTIVE') AS activeMedicines,
           (SELECT COUNT(*) FROM family_alerts WHERE status IN ('PENDING','ESCALATED','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED')) AS openAlerts,
           (SELECT COUNT(*) FROM emergency_events WHERE status = 'ACTIVE') AS activeSos`
      ),
      pool.execute(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS d, COUNT(*) AS c
         FROM users WHERE created_at >= ? GROUP BY d`,
        [sevenDaysStartStr]
      ),
      pool.execute(
        `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS d, COUNT(*) AS c
         FROM families WHERE created_at >= ? GROUP BY d`,
        [sevenDaysStartStr]
      ),
      pool.execute(
        `SELECT DATE_FORMAT(COALESCE(starts_at, created_at), '%Y-%m-%d') AS d,
                COUNT(CASE WHEN amount_inr > 0 THEN 1 ELSE NULL END) AS orders,
                COALESCE(SUM(CASE WHEN status IN ('ACTIVE','GRANTED','EXPIRED') AND amount_inr > 0 THEN amount_inr ELSE 0 END), 0) AS rev
         FROM family_subscriptions WHERE created_at >= ? GROUP BY d`,
        [sevenDaysStartStr]
      ),
      pool.execute(
        `SELECT plan_code, MAX(plan_name) AS plan_name,
                COUNT(*) AS subscriptions,
                COALESCE(SUM(CASE WHEN amount_inr > 0 THEN amount_inr ELSE 0 END), 0) AS revenueInr
         FROM family_subscriptions
         WHERE status IN ('ACTIVE','GRANTED','EXPIRED')
         GROUP BY plan_code
         ORDER BY revenueInr DESC, subscriptions DESC
         LIMIT 8`
      ),
      pool.execute(`SELECT rating, COUNT(*) AS c FROM app_feedback GROUP BY rating`),
      pool.execute(
        `SELECT status, COUNT(*) AS c FROM medicine_logs WHERE logged_at >= ? GROUP BY status`,
        [sevenDaysStartStr]
      ),
      listSubscriptionPlans(true),
      getPublicGatewayStatus(),
    ]);

    const u = (userStats as Record<string, any>[])[0] ?? {};
    const famAgg = (famAggRows as Record<string, any>[])[0] ?? {};
    const rev = (revStats as Record<string, any>[])[0] ?? {};
    const fb = (fbStats as Record<string, any>[])[0] ?? {};
    const care = (careStats as Record<string, any>[])[0] ?? {};

    const totalFamilies = Number(famAgg.totalFamilies ?? 0);
    const paidFamilies = Number(famAgg.paidFamilies ?? 0);
    const trialFamilies = Number(famAgg.trialFamilies ?? 0);
    const expiredFamilies = Math.max(0, totalFamilies - paidFamilies - trialFamilies);

    const userDayMap = new Map<string, number>();
    for (const r of userDailyRows as Array<{ d: string; c: number }>) {
      userDayMap.set(String(r.d), Number(r.c ?? 0));
    }
    const famDayMap = new Map<string, number>();
    for (const r of famDailyRows as Array<{ d: string; c: number }>) {
      famDayMap.set(String(r.d), Number(r.c ?? 0));
    }
    const revDayMap = new Map<string, { orders: number; rev: number }>();
    for (const r of revDailyRows as Array<{ d: string; orders: number; rev: number }>) {
      revDayMap.set(String(r.d), { orders: Number(r.orders ?? 0), rev: Number(r.rev ?? 0) });
    }

    const dailySeries = daysMeta.map((d) => ({
      date: d.date,
      label: d.label,
      newUsers: userDayMap.get(d.date) ?? 0,
      newFamilies: famDayMap.get(d.date) ?? 0,
      revenueInr: revDayMap.get(d.date)?.rev ?? 0,
      paidOrders: revDayMap.get(d.date)?.orders ?? 0,
    }));

    const planBreakdown = (planBreakRows as Record<string, any>[]).map((r) => ({
      planCode: String(r.plan_code),
      planName: String(r.plan_name ?? r.plan_code),
      subscriptions: Number(r.subscriptions ?? 0),
      revenueInr: Number(r.revenueInr ?? 0),
    }));

    const ratingMap = new Map<number, number>();
    for (const r of ratingRows as Array<{ rating: number; c: number }>) {
      ratingMap.set(Number(r.rating), Number(r.c ?? 0));
    }
    const ratingBreakdown = [5, 4, 3, 2, 1].map((stars) => ({
      rating: stars,
      count: ratingMap.get(stars) ?? 0,
    }));

    const adhMap = new Map<string, number>();
    for (const r of adhRows as Array<{ status: string; c: number }>) {
      adhMap.set(String(r.status), Number(r.c ?? 0));
    }

    res.json({
      stats: {
        totalUsers: Number(u.totalUsers ?? 0),
        activeUsers: Number(u.activeUsers ?? 0),
        totalFamilies,
        paidFamilies,
        trialFamilies,
        expiredFamilies,
        totalRevenueInr: Number(rev.totalRevenue ?? 0),
        paidOrders: Number(rev.paidOrders ?? 0),
        totalFeedback: Number(fb.totalFeedback ?? 0),
        avgRating: Number(Number(fb.avgRating ?? 0).toFixed(1)),
        newFeedback: Number(fb.newFeedback ?? 0),
        activeMedicines: Number(care.activeMedicines ?? 0),
        openAlerts: Number(care.openAlerts ?? 0),
        activeSos: Number(care.activeSos ?? 0),
      },
      charts: {
        dailySeries,
        planBreakdown,
        ratingBreakdown,
        adherence: {
          taken: adhMap.get('TAKEN') ?? 0,
          skipped: adhMap.get('SKIPPED') ?? 0,
          missed: adhMap.get('MISSED') ?? 0,
        },
      },
      config,
      plans,
      gateway,
    });
  } catch (err) {
    next(err);
  }
});

/** Manage users & combined family groups (batch SQL lookup + server-side search & pagination for 10k+ scale). */
adminRouter.get('/admin/users', async (req, res, next) => {
  try {
    await expireDueSubscriptions();
    const cfg = await getBillingConfig();
    const now = new Date();
    const nowStr = utcDateTimeStr(now);
    const nowMs = now.getTime();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const qLower = q.toLowerCase();
    const filter = typeof req.query.filter === 'string' ? req.query.filter.toUpperCase() : 'ALL';
    const rawLimit = Number(req.query.limit ?? 100);
    const rawPage = Number(req.query.page ?? 1);
    const limit = Number.isFinite(rawLimit) ? Math.trunc(Math.min(Math.max(rawLimit, 1), 250)) : 100;
    const page = Number.isFinite(rawPage) ? Math.trunc(Math.max(rawPage, 1)) : 1;
    const offset = (page - 1) * limit;

    const userWhereParts: string[] = [];
    const userParams: Array<string | number> = [];
    if (filter === 'SUSPENDED') {
      userWhereParts.push(`u.status != 'active'`);
    }
    if (q) {
      const like = `%${q}%`;
      userWhereParts.push(`(u.email LIKE ? OR u.phone LIKE ? OR p.full_name LIKE ?)`);
      userParams.push(like, like, like);
    }
    const userWhereSql = userWhereParts.length > 0 ? `WHERE ${userWhereParts.join(' AND ')}` : '';

    const famWhereParts: string[] = [];
    const famParams: Array<string | number> = [];
    if (q) {
      const like = `%${q}%`;
      const maybeId = /^\d+$/.test(q) ? Number(q) : -1;
      famWhereParts.push(
        `(f.name LIKE ? OR f.id = ? OR cu.email LIKE ? OR cp.full_name LIKE ? OR EXISTS (
          SELECT 1 FROM family_members fm2
          JOIN users u2 ON u2.id = fm2.user_id
          LEFT JOIN user_profiles p2 ON p2.user_id = u2.id
          WHERE fm2.family_id = f.id AND fm2.status = 'ACTIVE'
            AND (u2.email LIKE ? OR u2.phone LIKE ? OR p2.full_name LIKE ?)
        ))`
      );
      famParams.push(like, maybeId, like, like, like, like, like);
    }
    const famWhereSql = famWhereParts.length > 0 ? `WHERE ${famWhereParts.join(' AND ')}` : '';

    const [[totURows], [totFRows], [rows], [famRows]] = await Promise.all([
      pool.execute(`SELECT COUNT(*) AS c FROM users`),
      pool.execute(`SELECT COUNT(*) AS c FROM families`),
      pool.execute(
        `SELECT u.id, u.email, u.phone, u.role, u.status, u.locale, u.first_seen_at, u.created_at,
                p.full_name, p.avatar_url
         FROM users u
         LEFT JOIN user_profiles p ON p.user_id = u.id
         ${userWhereSql}
         ORDER BY u.id DESC
         LIMIT ${limit} OFFSET ${offset}`,
        userParams
      ),
      pool.execute(
        `SELECT f.id, f.name, f.timezone, f.created_by, f.created_at,
                cu.email AS creator_email, cp.full_name AS creator_name,
                (SELECT COUNT(*) FROM family_members fm WHERE fm.family_id = f.id AND fm.status = 'ACTIVE') AS active_member_count
         FROM families f
         LEFT JOIN users cu ON cu.id = f.created_by
         LEFT JOIN user_profiles cp ON cp.user_id = f.created_by
         ${famWhereSql}
         ORDER BY f.id DESC
         LIMIT ${limit} OFFSET ${offset}`,
        famParams
      ),
    ]);

    const totalUsersCount = Number((totURows as Array<{ c: number }>)[0]?.c ?? 0);
    const totalFamiliesCount = Number((totFRows as Array<{ c: number }>)[0]?.c ?? 0);

    const userRows = rows as Record<string, any>[];
    const famRowList = famRows as Array<{
      id: number;
      name: string;
      timezone: string;
      created_by: number;
      created_at: string;
      creator_email: string | null;
      creator_name: string | null;
      active_member_count: number;
    }>;

    const userIds = userRows.map((u) => Number(u.id));
    const pageFamIds = famRowList.map((f) => Number(f.id));

    // Fetch feedback ratings & family memberships strictly for visible users/families (no full-table scan)
    const feedbackMap = new Map<number, number>();
    const userFamiliesMap = new Map<
      number,
      { familyId: number; familyName: string; familyCreatedAt: string | null; memberRole: string; joinedAt: string | null }[]
    >();

    const allRelevantFamIdSet = new Set<number>(pageFamIds);

    if (userIds.length > 0) {
      const uidPh = userIds.map(() => '?').join(',');
      const [[fbRows], [uMemRows], [uDocRows]] = await Promise.all([
        pool.execute(`SELECT user_id, rating FROM app_feedback WHERE user_id IN (${uidPh})`, userIds),
        pool.execute(
          `SELECT fm.family_id, fm.user_id, fm.role AS member_role, fm.joined_at, f.name AS family_name, f.created_at AS fam_created_at
           FROM family_members fm
           JOIN families f ON f.id = fm.family_id
           WHERE fm.user_id IN (${uidPh}) AND fm.status = 'ACTIVE'
           ORDER BY fm.id ASC`,
          userIds
        ),
        pool.execute(
          `SELECT d.family_id, d.doctor_user_id AS user_id, d.created_at AS joined_at, f.name AS family_name, f.created_at AS fam_created_at
           FROM doctors d
           JOIN families f ON f.id = d.family_id
           WHERE d.doctor_user_id IN (${uidPh})`,
          userIds
        ),
      ]);

      for (const fb of fbRows as Array<{ user_id: number; rating: number }>) {
        feedbackMap.set(Number(fb.user_id), Number(fb.rating));
      }
      const addUserFam = (uid: number, fid: number, fname: string, fcreated: string | null, role: string, joinedRaw: unknown) => {
        allRelevantFamIdSet.add(fid);
        const list = userFamiliesMap.get(uid) ?? [];
        if (!list.some((x) => x.familyId === fid)) {
          list.push({
            familyId: fid,
            familyName: fname,
            familyCreatedAt: toUtcIso(fcreated),
            memberRole: role,
            joinedAt: toUtcIso(joinedRaw),
          });
          userFamiliesMap.set(uid, list);
        }
      };
      for (const m of uMemRows as Record<string, any>[]) {
        addUserFam(Number(m.user_id), Number(m.family_id), String(m.family_name), m.fam_created_at ?? null, String(m.member_role), m.joined_at);
      }
      for (const d of uDocRows as Record<string, any>[]) {
        addUserFam(Number(d.user_id), Number(d.family_id), String(d.family_name), d.fam_created_at ?? null, 'DOCTOR', d.joined_at);
      }
    }

    // Batch-fetch subscriptions for all visible/linked families AND up to 25 preview members per page family
    const allFamIds = Array.from(allRelevantFamIdSet);
    const activeSubByFam = new Map<number, Record<string, any>>();
    const expiredSubByFam = new Map<number, Record<string, any>>();
    const familyMembersMap = new Map<
      number,
      {
        userId: number;
        email: string;
        phone: string | null;
        fullName: string;
        avatarUrl: string | null;
        status: string;
        accountRole: 'user' | 'admin';
        memberRole: string;
        joinedAt: string | null;
        feedbackRating: number | null;
      }[]
    >();

    if (allFamIds.length > 0) {
      const fidPh = allFamIds.map(() => '?').join(',');
      const [subRows] = await pool.execute(
        `SELECT fs.*, sp.id AS matched_plan_id, sp.max_members AS plan_max_members,
                bp.full_name AS paid_by_name, bu.email AS paid_by_email
         FROM family_subscriptions fs
         LEFT JOIN subscription_plans sp ON (sp.id = fs.plan_id OR sp.code = fs.plan_code)
         LEFT JOIN users bu ON bu.id = fs.paid_by_user_id
         LEFT JOIN user_profiles bp ON bp.user_id = fs.paid_by_user_id
         WHERE fs.family_id IN (${fidPh}) AND fs.status IN ('ACTIVE','GRANTED','EXPIRED')
         ORDER BY fs.expires_at DESC`,
        allFamIds
      );
      for (const s of subRows as Record<string, any>[]) {
        const fid = Number(s.family_id);
        const isActiveSub = (s.status === 'ACTIVE' || s.status === 'GRANTED') && String(s.expires_at) > nowStr;
        if (isActiveSub) {
          if (!activeSubByFam.has(fid)) activeSubByFam.set(fid, s);
        } else if (s.status === 'EXPIRED') {
          if (!expiredSubByFam.has(fid)) expiredSubByFam.set(fid, s);
        }
      }
    }

    if (pageFamIds.length > 0) {
      const pFidPh = pageFamIds.map(() => '?').join(',');
      // Window-free cap: fetch ordered rows bounded cleanly so a 10k-member family won't OOM admin UI
      const maxPreviewRows = Math.min(pageFamIds.length * 25, 2500);
      const [[famMemRows], [famDocRows]] = await Promise.all([
        pool.execute(
          `SELECT fm.family_id, fm.user_id, fm.role AS member_role, fm.joined_at,
                  u.email, u.phone, u.role AS account_role, u.status AS user_status,
                  p.full_name, p.avatar_url, fb.rating AS feedback_rating
           FROM family_members fm
           JOIN users u ON u.id = fm.user_id
           LEFT JOIN user_profiles p ON p.user_id = u.id
           LEFT JOIN app_feedback fb ON fb.user_id = u.id
           WHERE fm.family_id IN (${pFidPh}) AND fm.status = 'ACTIVE'
           ORDER BY fm.family_id ASC, FIELD(fm.role, 'ADMIN', 'CAREGIVER', 'MEMBER', 'SENIOR'), fm.id ASC
           LIMIT ${maxPreviewRows}`,
          pageFamIds
        ),
        pool.execute(
          `SELECT d.family_id, d.doctor_user_id AS user_id, d.created_at AS joined_at,
                  u.email, u.phone, u.role AS account_role, u.status AS user_status,
                  p.full_name, p.avatar_url, fb.rating AS feedback_rating
           FROM doctors d
           JOIN users u ON u.id = d.doctor_user_id
           LEFT JOIN user_profiles p ON p.user_id = u.id
           LEFT JOIN app_feedback fb ON fb.user_id = u.id
           WHERE d.family_id IN (${pFidPh}) AND d.doctor_user_id IS NOT NULL`,
          pageFamIds
        ),
      ]);

      const pushFamMember = (row: Record<string, any>, memberRole: string) => {
        const fid = Number(row.family_id);
        const uid = Number(row.user_id);
        const list = familyMembersMap.get(fid) ?? [];
        if (list.length >= 25 || list.some((m) => m.userId === uid)) return;
        list.push({
          userId: uid,
          email: String(row.email),
          phone: row.phone ? String(row.phone) : null,
          fullName: row.full_name ? String(row.full_name) : 'User',
          avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
          status: String(row.user_status),
          accountRole: row.account_role === 'admin' ? 'admin' : 'user',
          memberRole,
          joinedAt: toUtcIso(row.joined_at),
          feedbackRating: row.feedback_rating != null ? Number(row.feedback_rating) : null,
        });
        familyMembersMap.set(fid, list);
      };

      for (const m of famMemRows as Record<string, any>[]) pushFamMember(m, String(m.member_role));
      for (const d of famDocRows as Record<string, any>[]) pushFamMember(d, 'DOCTOR');
    }

    const resolveSummaryBatch = (fid: number | null, anchorRaw: unknown) => {
      const anchorIso = toUtcIso(anchorRaw) ?? now.toISOString();
      const anchorMs = new Date(anchorIso).getTime();
      const trialEndMs = anchorMs + cfg.trialDays * 86_400_000;
      const activeSub = fid ? activeSubByFam.get(fid) : undefined;
      const expiredSub = fid ? expiredSubByFam.get(fid) : undefined;

      if (activeSub) {
        const maxM =
          activeSub.matched_plan_id != null
            ? activeSub.plan_max_members != null
              ? Number(activeSub.plan_max_members)
              : null
            : Number(activeSub.duration_days ?? 30) >= 150 || Number(activeSub.amount_inr ?? 0) >= 1500
              ? null
              : Number(activeSub.amount_inr ?? 0) >= 650
                ? 8
                : 4;
        return {
          planStatus: 'PAID' as const,
          planCode: String(activeSub.plan_code),
          planName: String(activeSub.plan_name),
          planStartedAt: toUtcIso(activeSub.starts_at),
          planExpiresAt: toUtcIso(activeSub.expires_at),
          trialEndsAt: new Date(trialEndMs).toISOString(),
          maxMembers: maxM,
          planPriceInr: Number(activeSub.amount_inr ?? 0),
          paidByUserId: activeSub.paid_by_user_id != null ? Number(activeSub.paid_by_user_id) : null,
          paidByName: activeSub.paid_by_name
            ? String(activeSub.paid_by_name)
            : activeSub.paid_by_email
              ? String(activeSub.paid_by_email)
              : null,
        };
      }
      if (!expiredSub && trialEndMs > nowMs) {
        return {
          planStatus: 'TRIAL' as const,
          planCode: 'TRIAL_7D',
          planName: `${cfg.trialDays}-Day Free Trial`,
          planStartedAt: anchorIso,
          planExpiresAt: new Date(trialEndMs).toISOString(),
          trialEndsAt: new Date(trialEndMs).toISOString(),
          maxMembers: cfg.trialMaxMembers,
          planPriceInr: 0,
          paidByUserId: null,
          paidByName: null,
        };
      }
      return {
        planStatus: 'EXPIRED' as const,
        planCode: expiredSub ? String(expiredSub.plan_code) : null,
        planName: expiredSub ? `${String(expiredSub.plan_name)} (Expired)` : 'Free Plan (Trial Ended)',
        planStartedAt: expiredSub ? toUtcIso(expiredSub.starts_at) : null,
        planExpiresAt: expiredSub ? toUtcIso(expiredSub.expires_at) : null,
        trialEndsAt: new Date(trialEndMs).toISOString(),
        maxMembers: cfg.trialMaxMembers,
        planPriceInr: expiredSub ? Number(expiredSub.amount_inr ?? 0) : 0,
        paidByUserId: expiredSub?.paid_by_user_id != null ? Number(expiredSub.paid_by_user_id) : null,
        paidByName: expiredSub?.paid_by_name
          ? String(expiredSub.paid_by_name)
          : expiredSub?.paid_by_email
            ? String(expiredSub.paid_by_email)
            : null,
      };
    };

    const items = userRows.map((u) => {
      const uid = Number(u.id);
      const isAdmin = u.role === 'admin';
      const fams = userFamiliesMap.get(uid) ?? [];
      const primaryFam = fams[0] ?? null;
      const famSummary = resolveSummaryBatch(
        primaryFam?.familyId ?? null,
        primaryFam?.familyCreatedAt ?? u.first_seen_at ?? u.created_at
      );
      return {
        id: uid,
        email: String(u.email),
        phone: u.phone ? String(u.phone) : null,
        role: isAdmin ? ('admin' as const) : ('user' as const),
        status: String(u.status),
        locale: String(u.locale),
        fullName: u.full_name ? String(u.full_name) : 'User',
        avatarUrl: u.avatar_url ? String(u.avatar_url) : null,
        firstSeenAt: toUtcIso(u.first_seen_at),
        createdAt: toUtcIso(u.created_at),
        familyId: primaryFam?.familyId ?? null,
        familyName: primaryFam?.familyName ?? null,
        families: fams.map(({ familyId, familyName, memberRole, joinedAt }) => ({
          familyId,
          familyName,
          memberRole,
          joinedAt,
        })),
        planStatus: isAdmin ? ('ADMIN' as const) : famSummary.planStatus,
        planCode: isAdmin ? null : famSummary.planCode,
        planName: isAdmin ? 'Admin Full Access' : famSummary.planName,
        planStartedAt: isAdmin ? null : famSummary.planStartedAt,
        planExpiresAt: isAdmin ? null : famSummary.planExpiresAt,
        trialEndsAt: famSummary.trialEndsAt,
        feedbackRating: feedbackMap.get(uid) ?? null,
      };
    });

    const familyGroupsAll = famRowList.map((f) => {
      const fid = Number(f.id);
      const summary = resolveSummaryBatch(fid, f.created_at);
      const members = familyMembersMap.get(fid) ?? [];
      const primaryAdmin = members.find((m) => m.memberRole === 'ADMIN') ?? members[0];
      const ownerName =
        summary.paidByName ??
        (f.creator_name ? String(f.creator_name) : null) ??
        primaryAdmin?.fullName ??
        String(f.name);
      const ownerEmail = (f.creator_email ? String(f.creator_email) : null) ?? primaryAdmin?.email ?? null;
      return {
        id: fid,
        name: String(f.name),
        timezone: String(f.timezone),
        createdAt: toUtcIso(f.created_at),
        ownerUserId: summary.paidByUserId ?? (f.created_by ? Number(f.created_by) : primaryAdmin?.userId ?? null),
        ownerName,
        ownerEmail,
        ...summary,
        memberCount: Math.max(Number(f.active_member_count ?? 0), members.length),
        members,
      };
    });

    const filtered = items.filter((item) => {
      if (filter === 'SUSPENDED') return item.status !== 'active';
      if (filter !== 'ALL' && item.planStatus !== filter) return false;
      if (!qLower) return true;
      return (
        item.email.toLowerCase().includes(qLower) ||
        item.fullName.toLowerCase().includes(qLower) ||
        (item.phone ?? '').toLowerCase().includes(qLower) ||
        (item.familyName ?? '').toLowerCase().includes(qLower)
      );
    });

    const filteredGroups = familyGroupsAll.filter((fg) => {
      if (filter === 'SUSPENDED') return fg.members.some((m) => m.status !== 'active');
      if (filter !== 'ALL' && fg.planStatus !== filter) return false;
      return true;
    });

    res.json({
      items: filtered,
      total: totalUsersCount,
      totalUsersCount,
      totalFamiliesCount,
      familyGroups: filteredGroups,
      page,
      limit,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/admin/users/:userId/status', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const targetId = Number(req.params.userId);
    const body = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body);
    if (targetId === r.userId && body.status === 'suspended') {
      throw badRequest('CANNOT_SUSPEND_SELF', 'You cannot suspend your own admin account');
    }
    const [result] = await pool.execute('UPDATE users SET status = ? WHERE id = ?', [body.status, targetId]);
    if ((result as { affectedRows: number }).affectedRows === 0) throw notFound('User not found');
    res.json({ ok: true, id: targetId, status: body.status });
  } catch (err) {
    next(err);
  }
});

/** Admin manual subscription control: grant/extend a plan for a family or lock/expire immediately. */
adminRouter.post('/admin/families/:familyId/subscription', async (req, res, next) => {
  try {
    const familyId = Number(req.params.familyId);
    const [famRows] = await pool.execute('SELECT id FROM families WHERE id = ?', [familyId]);
    if ((famRows as unknown[]).length === 0) throw notFound('Family not found');

    const body = z
      .object({
        action: z.enum(['GRANT', 'EXPIRE']),
        planId: z.number().int().positive().optional(),
        durationDays: z.number().int().min(1).max(1095).optional(),
        planName: z.string().trim().min(2).max(100).optional(),
        notes: z.string().trim().max(300).optional(),
      })
      .parse(req.body);

    if (body.action === 'EXPIRE') {
      await pool.execute(
        `UPDATE family_subscriptions SET status = 'EXPIRED', expires_at = UTC_TIMESTAMP()
         WHERE family_id = ? AND status IN ('ACTIVE', 'GRANTED')`,
        [familyId]
      );
      await broadcastToFamily(familyId, { type: 'billing:updated', familyId }).catch(() => {});
      res.json({ ok: true, action: 'EXPIRE', familyId });
      return;
    }

    let planCode = 'ADMIN_CUSTOM';
    let planName = body.planName ?? 'Admin Granted Plan';
    let durationDays = body.durationDays ?? 30;
    let planId: number | null = null;
    if (body.planId) {
      const [planRows] = await pool.execute('SELECT * FROM subscription_plans WHERE id = ?', [body.planId]);
      const p = (planRows as Record<string, any>[])[0];
      if (!p) throw notFound('Plan not found');
      planId = Number(p.id);
      planCode = String(p.code);
      planName = String(p.name);
      durationDays = body.durationDays ?? Number(p.duration_days);
    }

    const dates = await activateFamilySubscription({
      familyId,
      planId,
      planCode,
      planName,
      paidByUserId: null,
      amountInr: 0,
      durationDays,
      status: 'GRANTED',
      notes: body.notes ?? 'Activated by Admin',
    });

    res.status(201).json({ ok: true, action: 'GRANT', familyId, ...dates });
  } catch (err) {
    next(err);
  }
});

/** List & dynamically edit subscription plan prices, offers, durations, and active flags. */
adminRouter.get('/admin/plans', async (_req, res, next) => {
  try {
    res.json({ plans: await listSubscriptionPlans(true), config: await getBillingConfig() });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/admin/plans/:planId', async (req, res, next) => {
  try {
    const planId = Number(req.params.planId);
    const body = z
      .object({
        name: z.string().trim().min(2).max(100).optional(),
        description: z.string().trim().max(300).nullable().optional(),
        durationDays: z.number().int().min(1).max(1095).optional(),
        priceInr: z.number().min(1).max(100000).optional(),
        originalPriceInr: z.number().min(1).max(200000).nullable().optional(),
        offerLabel: z.string().trim().max(80).nullable().optional(),
        maxMembers: z.number().int().min(1).max(100_000).nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const [existing] = await pool.execute('SELECT * FROM subscription_plans WHERE id = ?', [planId]);
    const row = (existing as Record<string, any>[])[0];
    if (!row) throw notFound('Plan not found');

    await pool.execute(
      `UPDATE subscription_plans
       SET name = ?, description = ?, duration_days = ?, price_inr = ?, original_price_inr = ?, offer_label = ?, max_members = ?, is_active = ?
       WHERE id = ?`,
      [
        body.name ?? row.name,
        body.description !== undefined ? body.description : row.description,
        body.durationDays ?? row.duration_days,
        body.priceInr ?? row.price_inr,
        body.originalPriceInr !== undefined ? body.originalPriceInr : row.original_price_inr,
        body.offerLabel !== undefined ? body.offerLabel : row.offer_label,
        body.maxMembers !== undefined ? body.maxMembers : row.max_members,
        body.isActive !== undefined ? (body.isActive ? 1 : 0) : row.is_active,
        planId,
      ]
    );

    invalidateBillingCaches();
    const plans = await listSubscriptionPlans(true);
    broadcastToAllUsers({ type: 'plans:updated' });
    res.json({ plans });
  } catch (err) {
    next(err);
  }
});

/** Create a new subscription plan dynamically from Admin Panel. */
adminRouter.post('/admin/plans', async (req, res, next) => {
  try {
    const body = z
      .object({
        code: z.string().trim().min(2).max(40).optional(),
        name: z.string().trim().min(2).max(100),
        description: z.string().trim().max(300).nullable().optional(),
        durationDays: z.number().int().min(1).max(1095),
        priceInr: z.number().min(1).max(100000),
        originalPriceInr: z.number().min(1).max(200000).nullable().optional(),
        offerLabel: z.string().trim().max(80).nullable().optional(),
        maxMembers: z.number().int().min(1).max(100_000).nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const code = (
      body.code?.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_') ||
      `PLAN_${body.durationDays}D_${Date.now().toString().slice(-4)}`
    ).slice(0, 40);

    await pool.execute(
      `INSERT INTO subscription_plans
         (code, name, description, duration_days, price_inr, original_price_inr, offer_label, max_members, is_active, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 99)`,
      [
        code,
        body.name,
        body.description ?? null,
        body.durationDays,
        body.priceInr,
        body.originalPriceInr ?? null,
        body.offerLabel ?? null,
        body.maxMembers !== undefined
          ? body.maxMembers
          : body.durationDays >= 150
            ? null
            : body.priceInr >= 650
              ? 8
              : 4,
        body.isActive === false ? 0 : 1,
      ]
    );

    invalidateBillingCaches();
    const plans = await listSubscriptionPlans(true);
    broadcastToAllUsers({ type: 'plans:updated' });
    res.status(201).json({ plans });
  } catch (err) {
    next(err);
  }
});

/** Admin toggles trial/feedback days, member limits, offer banner text, and feature lock switches. */
adminRouter.patch('/admin/config', async (req, res, next) => {
  try {
    const current = await getBillingConfig();
    const body = z
      .object({
        trialDays: z.number().int().min(0).max(365).optional(),
        trialMaxMembers: z.number().int().min(1).max(100).optional(),
        feedbackPromptDays: z.number().int().min(0).max(365).optional(),
        offerBannerText: z.string().max(220).optional(),
        locks: z
          .object({
            voiceReminders: z.boolean().optional(),
            languageSwitch: z.boolean().optional(),
            pdfExport: z.boolean().optional(),
            backgroundReminders: z.boolean().optional(),
            chatText: z.boolean().optional(),
            chatMedia: z.boolean().optional(),
            chatCalls: z.boolean().optional(),
          })
          .optional(),
      })
      .parse(req.body);

    const saved = await saveBillingConfig({
      trialDays: body.trialDays ?? current.trialDays,
      trialMaxMembers: body.trialMaxMembers ?? current.trialMaxMembers,
      feedbackPromptDays: body.feedbackPromptDays ?? current.feedbackPromptDays,
      offerBannerText: body.offerBannerText !== undefined ? body.offerBannerText : current.offerBannerText,
      locks: {
        ...current.locks,
        ...(body.locks ?? {}),
      },
    });
    broadcastToAllUsers({ type: 'plans:updated' });
    res.json({ config: saved });
  } catch (err) {
    next(err);
  }
});

/** View and manage all app user feedback submitted after the 4-day prompt. */
adminRouter.get('/admin/feedback', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const [rows] = await pool.execute(
      `SELECT fb.*, u.email, u.phone, p.full_name, f.name AS family_name
       FROM app_feedback fb
       JOIN users u ON u.id = fb.user_id
       LEFT JOIN user_profiles p ON p.user_id = fb.user_id
       LEFT JOIN families f ON f.id = fb.family_id
       ORDER BY fb.created_at DESC LIMIT 200`
    );

    const items = (rows as Record<string, any>[])
      .filter((r) => status === 'ALL' || String(r.status).toUpperCase() === status)
      .map((r) => ({
        id: Number(r.id),
        userId: Number(r.user_id),
        familyId: r.family_id != null ? Number(r.family_id) : null,
        familyName: r.family_name ? String(r.family_name) : null,
        fullName: r.full_name ? String(r.full_name) : 'User',
        email: String(r.email),
        phone: r.phone ? String(r.phone) : null,
        rating: Number(r.rating),
        category: String(r.category),
        comment: r.comment ? String(r.comment) : null,
        status: String(r.status) as 'NEW' | 'REVIEWED' | 'RESOLVED',
        adminNote: r.admin_note ? String(r.admin_note) : null,
        createdAt: toUtcIso(r.created_at),
      }));

    res.json({ items, total: items.length });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/admin/feedback/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const body = z
      .object({
        status: z.enum(['NEW', 'REVIEWED', 'RESOLVED']).optional(),
        adminNote: z.string().trim().max(500).nullable().optional(),
      })
      .parse(req.body);

    const [existing] = await pool.execute('SELECT * FROM app_feedback WHERE id = ?', [id]);
    const row = (existing as Record<string, any>[])[0];
    if (!row) throw notFound('Feedback item not found');

    await pool.execute(
      `UPDATE app_feedback SET status = ?, admin_note = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?`,
      [
        body.status ?? row.status,
        body.adminNote !== undefined ? body.adminNote : row.admin_note,
        id,
      ]
    );
    res.json({ ok: true, id, status: body.status ?? row.status });
  } catch (err) {
    next(err);
  }
});

/** View & configure live Razorpay Payment Gateway credentials directly from Admin Panel. */
adminRouter.get('/admin/gateway', async (_req, res, next) => {
  try {
    res.json({ gateway: await getPublicGatewayStatus() });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/admin/gateway', async (req, res, next) => {
  try {
    const body = z
      .object({
        keyId: z.string().trim().max(120).optional(),
        keySecret: z.string().trim().max(200).optional(),
        webhookSecret: z.string().trim().max(200).optional(),
        clearOverrides: z.boolean().optional(),
      })
      .parse(req.body);

    const gateway = await saveRazorpayConfig(body);
    broadcastToAllUsers({ type: 'plans:updated' });
    res.json({ gateway });
  } catch (err) {
    next(err);
  }
});

/** Payment/subscription transactions, live Razorpay orders, & per-family care reports list for Admin. */
adminRouter.get('/admin/reports', async (_req, res, next) => {
  try {
    await expireDueSubscriptions();
    const [[payments], [orders], [families]] = await Promise.all([
      pool.execute(
        `SELECT fs.id, fs.family_id, f.name AS family_name, fs.plan_code, fs.plan_name,
                fs.amount_inr, fs.duration_days, fs.status, fs.starts_at, fs.expires_at,
                fs.razorpay_order_id, fs.razorpay_payment_id, fs.notes, fs.created_at,
                p.full_name AS paid_by_name, u.email AS paid_by_email
         FROM family_subscriptions fs
         JOIN families f ON f.id = fs.family_id
         LEFT JOIN users u ON u.id = fs.paid_by_user_id
         LEFT JOIN user_profiles p ON p.user_id = fs.paid_by_user_id
         ORDER BY fs.id DESC LIMIT 100`
      ),
      pool.execute(
        `SELECT po.id, po.family_id, f.name AS family_name, po.user_id, po.plan_code,
                po.amount_paise, po.currency, po.razorpay_order_id, po.razorpay_payment_id,
                po.payment_link_id, po.checkout_url, po.status, po.paid_at, po.created_at,
                p.full_name AS user_name, u.email AS user_email
         FROM payment_orders po
         JOIN families f ON f.id = po.family_id
         LEFT JOIN users u ON u.id = po.user_id
         LEFT JOIN user_profiles p ON p.user_id = po.user_id
         ORDER BY po.id DESC LIMIT 100`
      ),
      pool.execute(
        `SELECT f.id, f.name, f.timezone, f.created_at,
                (SELECT COUNT(*) FROM family_members fm WHERE fm.family_id = f.id AND fm.status = 'ACTIVE') AS member_count,
                (SELECT COUNT(*) FROM medicines m WHERE m.family_id = f.id AND m.status = 'ACTIVE') AS medicine_count,
                (SELECT COUNT(*) FROM family_alerts fa WHERE fa.family_id = f.id AND fa.status IN ('PENDING','ESCALATED','ACCEPTED','CALL_PENDING','FOLLOW_UP_REQUIRED')) AS open_alerts
         FROM families f
         ORDER BY f.id DESC LIMIT 100`
      ),
    ]);

    res.json({
      payments: (payments as Record<string, any>[]).map((r) => ({
        id: Number(r.id),
        familyId: Number(r.family_id),
        familyName: String(r.family_name),
        planCode: String(r.plan_code),
        planName: String(r.plan_name),
        amountInr: Number(r.amount_inr),
        durationDays: Number(r.duration_days),
        status: String(r.status),
        startsAt: toUtcIso(r.starts_at),
        expiresAt: toUtcIso(r.expires_at),
        razorpayPaymentId: r.razorpay_payment_id ? String(r.razorpay_payment_id) : null,
        notes: r.notes ? String(r.notes) : null,
        paidByName: r.paid_by_name ? String(r.paid_by_name) : 'Admin',
        paidByEmail: r.paid_by_email ? String(r.paid_by_email) : null,
        createdAt: toUtcIso(r.created_at),
      })),
      orders: (orders as Record<string, any>[]).map((o) => ({
        id: Number(o.id),
        familyId: Number(o.family_id),
        familyName: String(o.family_name),
        userId: Number(o.user_id),
        userName: o.user_name ? String(o.user_name) : 'User',
        userEmail: o.user_email ? String(o.user_email) : null,
        planCode: String(o.plan_code),
        amountInr: Number(o.amount_paise) / 100,
        currency: String(o.currency ?? 'INR'),
        razorpayOrderId: String(o.razorpay_order_id),
        razorpayPaymentId: o.razorpay_payment_id ? String(o.razorpay_payment_id) : null,
        paymentLinkId: o.payment_link_id ? String(o.payment_link_id) : null,
        checkoutUrl: o.checkout_url ? String(o.checkout_url) : null,
        status: String(o.status),
        paidAt: toUtcIso(o.paid_at),
        createdAt: toUtcIso(o.created_at),
      })),
      families: (families as Record<string, any>[]).map((f) => ({
        id: Number(f.id),
        name: String(f.name),
        timezone: String(f.timezone),
        memberCount: Number(f.member_count ?? 0),
        medicineCount: Number(f.medicine_count ?? 0),
        openAlerts: Number(f.open_alerts ?? 0),
        createdAt: toUtcIso(f.created_at),
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** Admin inspection of any family's daily report JSON. */
adminRouter.get('/admin/families/:familyId/daily-report', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const fid = Number(req.params.familyId);
    const [fam] = await pool.execute('SELECT id FROM families WHERE id = ?', [fid]);
    if ((fam as unknown[]).length === 0) throw notFound('Family not found');
    const data = await fetchDailyReportRangeData(fid, r.userId, req.query.startDate ?? req.query.date, req.query.endDate);
    res.json({ familyName: data.familyName, ...data.report });
  } catch (err) {
    next(err);
  }
});
