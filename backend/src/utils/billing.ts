import type mysql from 'mysql2/promise';
import { pool, withTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { broadcastToFamily } from '../realtime/hub.js';
import {
  DEFAULT_BILLING_SETTINGS,
  DEFAULT_FEATURE_LOCKS,
  type AppBillingSettings,
  type FeatureLockMap,
} from './billingSchema.js';
import { paymentRequired } from './errors.js';
import { toUtcIso, utcDateTimeStr } from './time.js';

export type SubscriptionPlan = {
  id: number;
  code: string;
  name: string;
  description: string | null;
  durationDays: number;
  priceInr: number;
  originalPriceInr: number | null;
  offerLabel: string | null;
  maxMembers: number | null;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string | null;
};

export type ActiveFamilySub = {
  id: number;
  familyId: number;
  planCode: string;
  planName: string;
  amountInr: number;
  durationDays: number;
  status: 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'GRANTED';
  startsAt: string;
  expiresAt: string;
  paidByName?: string | null;
};

export interface UserEntitlement {
  serverTime: string;
  userId: number;
  role: 'user' | 'admin';
  familyId: number | null;
  familyName: string | null;
  planStatus: 'ADMIN' | 'PAID' | 'TRIAL' | 'EXPIRED';
  planCode: string | null;
  planName: string;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  trialStartedAt: string;
  trialEndsAt: string;
  trialDays: number;
  trialMaxMembers: number;
  maxMembers: number | null;
  activeMemberCount: number;
  canAddMoreMembers: boolean;
  isFamilyBuyerOrAdmin: boolean;
  familyBuyerName: string | null;
  feedbackPromptDays: number;
  hasFullAccess: boolean;
  features: FeatureLockMap;
  locks: FeatureLockMap;
  offerBannerText: string;
  razorpayConfigured: boolean;
  hasSubmittedFeedback: boolean;
  shouldAskFeedback: boolean;
}

const FEATURE_LABELS: Record<keyof FeatureLockMap, string> = {
  voiceReminders: 'Voice Reminders',
  languageSwitch: 'Language Switch',
  pdfExport: 'PDF Report Download',
  backgroundReminders: 'Background & Logged-Out Reminders',
  chatText: 'Family Chat',
  chatMedia: 'Chat Image, Video, Audio & PDF Upload',
  chatCalls: 'In-App Voice & Video Calls',
};

function parseUtcDate(value: unknown): Date | null {
  const iso = toUtcIso(value);
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface RazorpayConfigResolved {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  configured: boolean;
  mode: 'LIVE' | 'TEST' | 'UNCONFIGURED';
  source: 'admin' | 'env' | 'none';
}

export interface PublicGatewayStatus {
  configured: boolean;
  keyId: string;
  hasKeySecret: boolean;
  hasWebhookSecret: boolean;
  mode: 'LIVE' | 'TEST' | 'UNCONFIGURED';
  source: 'admin' | 'env' | 'none';
}

const CACHE_TTL_MS = 30_000;
const EXPIRY_SWEEP_INTERVAL_MS = 15_000;

let billingConfigCache: { value: AppBillingSettings; expiresAt: number } | null = null;
let razorpayConfigCache: { value: RazorpayConfigResolved; expiresAt: number } | null = null;
let plansCacheAll: { value: SubscriptionPlan[]; expiresAt: number } | null = null;
let lastExpirySweepAt = 0;

export function invalidateBillingCaches(): void {
  billingConfigCache = null;
  razorpayConfigCache = null;
  plansCacheAll = null;
}

export async function getRazorpayConfig(): Promise<RazorpayConfigResolved> {
  const now = Date.now();
  if (razorpayConfigCache && now < razorpayConfigCache.expiresAt) {
    return razorpayConfigCache.value;
  }
  const [rows] = await pool.execute('SELECT setting_val FROM app_settings WHERE setting_key = ?', [
    'razorpay_config',
  ]);
  const raw = (rows as Array<{ setting_val: string }>)[0]?.setting_val;
  let stored: { keyId?: string; keySecret?: string; webhookSecret?: string } = {};
  if (raw) {
    try {
      stored = JSON.parse(raw) as { keyId?: string; keySecret?: string; webhookSecret?: string };
    } catch {
      stored = {};
    }
  }

  const adminKeyId = typeof stored.keyId === 'string' ? stored.keyId.trim() : '';
  const adminSecret = typeof stored.keySecret === 'string' ? stored.keySecret.trim() : '';
  const adminWebhook = typeof stored.webhookSecret === 'string' ? stored.webhookSecret.trim() : '';

  const keyId = adminKeyId || env.razorpay.keyId;
  const keySecret = adminSecret || env.razorpay.keySecret;
  const webhookSecret = adminWebhook;
  const configured = Boolean(keyId && keySecret);
  const mode: RazorpayConfigResolved['mode'] = !configured
    ? 'UNCONFIGURED'
    : keyId.startsWith('rzp_live_')
      ? 'LIVE'
      : 'TEST';
  const source: RazorpayConfigResolved['source'] =
    adminKeyId || adminSecret ? 'admin' : configured ? 'env' : 'none';

  const resolved: RazorpayConfigResolved = { keyId, keySecret, webhookSecret, configured, mode, source };
  razorpayConfigCache = { value: resolved, expiresAt: now + CACHE_TTL_MS };
  return resolved;
}

export async function getPublicGatewayStatus(): Promise<PublicGatewayStatus> {
  const cfg = await getRazorpayConfig();
  return {
    configured: cfg.configured,
    keyId: cfg.keyId,
    hasKeySecret: Boolean(cfg.keySecret),
    hasWebhookSecret: Boolean(cfg.webhookSecret),
    mode: cfg.mode,
    source: cfg.source,
  };
}

export async function saveRazorpayConfig(next: {
  keyId?: string;
  keySecret?: string;
  webhookSecret?: string;
  clearOverrides?: boolean;
}): Promise<PublicGatewayStatus> {
  invalidateBillingCaches();
  if (next.clearOverrides) {
    await pool.execute('DELETE FROM app_settings WHERE setting_key = ?', ['razorpay_config']);
    return getPublicGatewayStatus();
  }
  const [rows] = await pool.execute('SELECT setting_val FROM app_settings WHERE setting_key = ?', [
    'razorpay_config',
  ]);
  let current: { keyId?: string; keySecret?: string; webhookSecret?: string } = {};
  const raw = (rows as Array<{ setting_val: string }>)[0]?.setting_val;
  if (raw) {
    try {
      current = JSON.parse(raw) as typeof current;
    } catch {
      current = {};
    }
  }
  const merged = {
    keyId: next.keyId !== undefined ? next.keyId.trim() : (current.keyId ?? ''),
    keySecret:
      next.keySecret !== undefined && next.keySecret.trim().length > 0
        ? next.keySecret.trim()
        : (current.keySecret ?? ''),
    webhookSecret:
      next.webhookSecret !== undefined ? next.webhookSecret.trim() : (current.webhookSecret ?? ''),
  };
  await pool.execute(
    `INSERT INTO app_settings (setting_key, setting_val) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_val = VALUES(setting_val)`,
    ['razorpay_config', JSON.stringify(merged)]
  );
  invalidateBillingCaches();
  return getPublicGatewayStatus();
}

export async function getBillingConfig(): Promise<AppBillingSettings> {
  const now = Date.now();
  if (billingConfigCache && now < billingConfigCache.expiresAt) {
    return billingConfigCache.value;
  }
  const [rows] = await pool.execute('SELECT setting_val FROM app_settings WHERE setting_key = ?', [
    'billing_config',
  ]);
  const raw = (rows as Array<{ setting_val: string }>)[0]?.setting_val;
  if (!raw) {
    const def = { ...DEFAULT_BILLING_SETTINGS, locks: { ...DEFAULT_FEATURE_LOCKS } };
    billingConfigCache = { value: def, expiresAt: now + CACHE_TTL_MS };
    return def;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AppBillingSettings>;
    const resolved: AppBillingSettings = {
      trialDays: Number.isFinite(Number(parsed.trialDays)) ? Math.max(0, Number(parsed.trialDays)) : 7,
      trialMaxMembers: Number.isFinite(Number(parsed.trialMaxMembers))
        ? Math.max(1, Number(parsed.trialMaxMembers))
        : 2,
      feedbackPromptDays: Number.isFinite(Number(parsed.feedbackPromptDays))
        ? Math.max(0, Number(parsed.feedbackPromptDays))
        : 4,
      offerBannerText: typeof parsed.offerBannerText === 'string' ? parsed.offerBannerText : '',
      locks: {
        ...DEFAULT_FEATURE_LOCKS,
        ...(parsed.locks ?? {}),
      },
    };
    billingConfigCache = { value: resolved, expiresAt: now + CACHE_TTL_MS };
    return resolved;
  } catch {
    return { ...DEFAULT_BILLING_SETTINGS, locks: { ...DEFAULT_FEATURE_LOCKS } };
  }
}

export async function saveBillingConfig(next: AppBillingSettings): Promise<AppBillingSettings> {
  const clean: AppBillingSettings = {
    trialDays: Math.max(0, Math.min(365, Math.round(next.trialDays))),
    trialMaxMembers: Math.max(1, Math.min(100, Math.round(next.trialMaxMembers || 2))),
    feedbackPromptDays: Math.max(0, Math.min(365, Math.round(next.feedbackPromptDays))),
    offerBannerText: (next.offerBannerText ?? '').trim().slice(0, 220),
    locks: { ...DEFAULT_FEATURE_LOCKS, ...next.locks },
  };
  await pool.execute(
    `INSERT INTO app_settings (setting_key, setting_val) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE setting_val = VALUES(setting_val)`,
    ['billing_config', JSON.stringify(clean)]
  );
  invalidateBillingCaches();
  return clean;
}

export async function listSubscriptionPlans(includeInactive = false): Promise<SubscriptionPlan[]> {
  const now = Date.now();
  if (!plansCacheAll || now >= plansCacheAll.expiresAt) {
    const [rows] = await pool.execute(
      `SELECT * FROM subscription_plans ORDER BY sort_order ASC, id ASC`
    );
    const mapped = (rows as Record<string, any>[]).map((r) => ({
      id: Number(r.id),
      code: String(r.code),
      name: String(r.name),
      description: r.description ? String(r.description) : null,
      durationDays: Number(r.duration_days),
      priceInr: Number(r.price_inr),
      originalPriceInr: r.original_price_inr != null ? Number(r.original_price_inr) : null,
      offerLabel: r.offer_label ? String(r.offer_label) : null,
      maxMembers: r.max_members != null ? Number(r.max_members) : null,
      isActive: Boolean(r.is_active),
      sortOrder: Number(r.sort_order),
      updatedAt: toUtcIso(r.updated_at),
    }));
    plansCacheAll = { value: mapped, expiresAt: now + CACHE_TTL_MS };
  }
  return includeInactive ? plansCacheAll.value : plansCacheAll.value.filter((p) => p.isActive);
}

/** Auto-lock any subscription or 7-day trial whose expiry date has passed and notify family clients. */
export async function expireDueSubscriptions(force = false): Promise<number[]> {
  const nowMs = Date.now();
  if (!force && nowMs - lastExpirySweepAt < EXPIRY_SWEEP_INTERVAL_MS) {
    return [];
  }
  lastExpirySweepAt = nowMs;

  const nowStr = utcDateTimeStr(new Date(nowMs));
  const notifiedSet = new Set<number>();

  const [rows] = await pool.execute(
    `SELECT DISTINCT family_id FROM family_subscriptions
     WHERE status IN ('ACTIVE', 'GRANTED') AND expires_at <= ?
     LIMIT 1000`,
    [nowStr]
  );
  const fids = (rows as Array<{ family_id: number }>).map((r) => Number(r.family_id));
  if (fids.length > 0) {
    await pool.execute(
      `UPDATE family_subscriptions SET status = 'EXPIRED'
       WHERE status IN ('ACTIVE', 'GRANTED') AND expires_at <= ?`,
      [nowStr]
    );
    for (const fid of fids) notifiedSet.add(fid);
  }

  // Also broadcast once when a family's 7-day free trial completes (bounded batch safe for 10k+ families)
  try {
    const cfg = await getBillingConfig();
    const cutoffStr = utcDateTimeStr(new Date(nowMs - cfg.trialDays * 86_400_000));
    const [trialExpRows] = await pool.execute(
      `SELECT f.id FROM families f
       WHERE f.trial_expired_notified_at IS NULL
         AND f.created_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM family_subscriptions fs
           WHERE fs.family_id = f.id AND fs.status IN ('ACTIVE', 'GRANTED') AND fs.expires_at > ?
         )
       LIMIT 500`,
      [cutoffStr, nowStr]
    );
    const trialFids = (trialExpRows as Array<{ id: number }>).map((r) => Number(r.id));
    if (trialFids.length > 0) {
      await pool.execute(
        `UPDATE families SET trial_expired_notified_at = UTC_TIMESTAMP()
         WHERE id IN (${trialFids.map(() => '?').join(',')})`,
        trialFids
      );
      for (const fid of trialFids) notifiedSet.add(fid);
    }
  } catch {
    /* ignore before column exists */
  }

  for (const fid of notifiedSet) {
    await broadcastToFamily(fid, { type: 'billing:updated', familyId: fid }).catch(() => {});
  }
  return Array.from(notifiedSet);
}

export async function isFamilyFeatureUnlocked(familyId: number, feature: keyof FeatureLockMap): Promise<boolean> {
  await expireDueSubscriptions();
  const cfg = await getBillingConfig();
  if (!cfg.locks[feature]) return true;

  const nowStr = utcDateTimeStr(new Date());
  const [subRows] = await pool.execute(
    `SELECT id FROM family_subscriptions
     WHERE family_id = ? AND status IN ('ACTIVE', 'GRANTED') AND expires_at > ?
     LIMIT 1`,
    [familyId, nowStr]
  );
  if ((subRows as unknown[]).length > 0) return true;

  const [famRows] = await pool.execute('SELECT created_at FROM families WHERE id = ?', [familyId]);
  const famCreated = parseUtcDate((famRows as Array<{ created_at: string }>)[0]?.created_at);
  if (!famCreated) return false;
  const trialEndMs = famCreated.getTime() + cfg.trialDays * 86_400_000;
  return Date.now() < trialEndMs;
}

export interface FamilyPlanSummary {
  planStatus: 'PAID' | 'TRIAL' | 'EXPIRED';
  planCode: string | null;
  planName: string;
  planStartedAt: string | null;
  planExpiresAt: string | null;
  trialStartedAt: string;
  trialEndsAt: string;
  maxMembers: number | null;
  hasPlanOrTrialAccess: boolean;
}

/** Shared single-family plan/trial resolver reused by both user entitlements and Admin family views. */
export async function resolveFamilyPlanSummary(
  familyId: number | null,
  trialAnchorInput: Date | string | null | undefined,
  cfg: AppBillingSettings,
  now: Date = new Date()
): Promise<FamilyPlanSummary> {
  const nowMs = now.getTime();
  const nowStr = utcDateTimeStr(now);
  const trialAnchor =
    trialAnchorInput instanceof Date ? trialAnchorInput : parseUtcDate(trialAnchorInput) ?? now;

  let activeSub: Record<string, any> | null = null;
  let lastExpiredSub: Record<string, any> | null = null;
  if (familyId) {
    const [subRows] = await pool.execute(
      `SELECT fs.*, sp.id AS matched_plan_id, sp.max_members AS plan_max_members
       FROM family_subscriptions fs
       LEFT JOIN subscription_plans sp ON (sp.id = fs.plan_id OR sp.code = fs.plan_code)
       WHERE fs.family_id = ? AND fs.status IN ('ACTIVE', 'GRANTED') AND fs.expires_at > ?
       ORDER BY fs.expires_at DESC LIMIT 1`,
      [familyId, nowStr]
    );
    activeSub = (subRows as Record<string, any>[])[0] ?? null;
    if (!activeSub) {
      const [expRows] = await pool.execute(
        `SELECT * FROM family_subscriptions
         WHERE family_id = ? AND status = 'EXPIRED'
         ORDER BY expires_at DESC LIMIT 1`,
        [familyId]
      );
      lastExpiredSub = (expRows as Record<string, any>[])[0] ?? null;
    }
  }

  const trialEndsDate = new Date(trialAnchor.getTime() + cfg.trialDays * 86_400_000);
  const inTrial = !activeSub && !lastExpiredSub && trialEndsDate.getTime() > nowMs;

  let planStatus: FamilyPlanSummary['planStatus'] = 'EXPIRED';
  let planCode: string | null = null;
  let planName = 'Free Plan (Trial Ended)';
  let planStartedAt: string | null = null;
  let planExpiresAt: string | null = null;
  let maxMembers: number | null = cfg.trialMaxMembers;

  if (activeSub) {
    planStatus = 'PAID';
    planCode = String(activeSub.plan_code);
    planName = String(activeSub.plan_name);
    planStartedAt = toUtcIso(activeSub.starts_at);
    planExpiresAt = toUtcIso(activeSub.expires_at);
    if (activeSub.matched_plan_id != null) {
      maxMembers = activeSub.plan_max_members != null ? Number(activeSub.plan_max_members) : null;
    } else {
      const dur = Number(activeSub.duration_days ?? 30);
      const amt = Number(activeSub.amount_inr ?? 0);
      maxMembers = dur >= 150 || amt >= 1500 ? null : amt >= 650 ? 8 : 4;
    }
  } else if (inTrial) {
    planStatus = 'TRIAL';
    planCode = 'TRIAL_7D';
    planName = `${cfg.trialDays}-Day Free Trial`;
    planStartedAt = trialAnchor.toISOString();
    planExpiresAt = trialEndsDate.toISOString();
    maxMembers = cfg.trialMaxMembers;
  } else if (lastExpiredSub) {
    planStatus = 'EXPIRED';
    planCode = String(lastExpiredSub.plan_code);
    planName = `${String(lastExpiredSub.plan_name)} (Expired)`;
    planStartedAt = toUtcIso(lastExpiredSub.starts_at);
    planExpiresAt = toUtcIso(lastExpiredSub.expires_at);
    maxMembers = cfg.trialMaxMembers;
  }

  return {
    planStatus,
    planCode,
    planName,
    planStartedAt,
    planExpiresAt,
    trialStartedAt: trialAnchor.toISOString(),
    trialEndsAt: trialEndsDate.toISOString(),
    maxMembers,
    hasPlanOrTrialAccess: Boolean(activeSub) || inTrial,
  };
}

/** Enforce plan member limit (e.g. max 4 on ₹340 1-Month plan) unless the family holds ₹650 (3M), ₹1500 (1Y), or an Unlimited plan. */
export async function assertFamilyCanInviteOrAddMember(
  familyId: number,
  activeCountOverride?: number
): Promise<void> {
  await expireDueSubscriptions();
  const cfg = await getBillingConfig();
  const [famRows] = await pool.execute('SELECT created_at FROM families WHERE id = ?', [familyId]);
  const famCreated = (famRows as Array<{ created_at: string }>)[0]?.created_at ?? null;
  const plan = await resolveFamilyPlanSummary(familyId, famCreated, cfg, new Date());

  if (plan.maxMembers == null) return; // Unlimited (₹650 3M / ₹1500 1Y plans)

  let activeCount = activeCountOverride;
  if (activeCount === undefined) {
    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND status = 'ACTIVE'`,
      [familyId]
    );
    activeCount = Number((countRows as Array<{ c: number }>)[0]?.c ?? 0);
  }

  if (activeCount >= plan.maxMembers) {
    throw paymentRequired(
      `Your ${plan.planName} allows up to ${plan.maxMembers} linked family members. Upgrade to ₹650 (8 members), ₹1500 (5 Months Unlimited), or ₹2500 (1 Year Unlimited).`,
      {
        code: 'MEMBER_LIMIT_REACHED',
        maxMembers: plan.maxMembers,
        activeCount,
        planStatus: plan.planStatus,
      }
    );
  }
}

export async function resolveUserEntitlement(
  userId: number,
  explicitFamilyId?: number | null
): Promise<UserEntitlement> {
  await expireDueSubscriptions();
  const cfg = await getBillingConfig();
  const now = new Date();
  const nowMs = now.getTime();

  const [userRows] = await pool.execute(
    `SELECT id, role, created_at, first_seen_at, feedback_prompted_at FROM users WHERE id = ?`,
    [userId]
  );
  const u = (userRows as Record<string, any>[])[0];
  const role: 'user' | 'admin' = u?.role === 'admin' ? 'admin' : 'user';
  const firstSeenDate = parseUtcDate(u?.first_seen_at) ?? parseUtcDate(u?.created_at) ?? now;
  const feedbackPromptedAt = parseUtcDate(u?.feedback_prompted_at);

  const [fbRows] = await pool.execute('SELECT id FROM app_feedback WHERE user_id = ? LIMIT 1', [userId]);
  const hasSubmittedFeedback = (fbRows as unknown[]).length > 0;

  // Find active family (preferring explicitFamilyId when member)
  const [memRows] = await pool.execute(
    `SELECT f.id, f.name, f.created_at
     FROM family_members fm JOIN families f ON f.id = fm.family_id
     WHERE fm.user_id = ? AND fm.status = 'ACTIVE'
     UNION
     SELECT DISTINCT f.id, f.name, f.created_at
     FROM doctors d JOIN families f ON f.id = d.family_id
     WHERE d.doctor_user_id = ?`,
    [userId, userId]
  );
  const families = (memRows as Array<{ id: number; name: string; created_at: string }>).map((f) => ({
    id: Number(f.id),
    name: String(f.name),
    createdAt: parseUtcDate(f.created_at) ?? firstSeenDate,
  }));

  const targetFam =
    (explicitFamilyId ? families.find((f) => f.id === explicitFamilyId) : undefined) ?? families[0] ?? null;

  let activeMemberCount = 0;
  let isFamilyBuyerOrAdmin = true;
  let familyBuyerName: string | null = null;
  if (targetFam) {
    const [[cntRows], [ownerRows]] = await Promise.all([
      pool.execute(
        `SELECT COUNT(*) AS c FROM family_members WHERE family_id = ? AND status = 'ACTIVE'`,
        [targetFam.id]
      ),
      pool.execute(
        `SELECT
           (SELECT fm.role FROM family_members fm WHERE fm.family_id = ? AND fm.user_id = ? AND fm.status = 'ACTIVE' LIMIT 1) AS my_role,
           (SELECT fs.paid_by_user_id FROM family_subscriptions fs WHERE fs.family_id = ? ORDER BY fs.id DESC LIMIT 1) AS buyer_id,
           (SELECT COALESCE(bp.full_name, bu.email) FROM family_subscriptions fs2
            JOIN users bu ON bu.id = fs2.paid_by_user_id
            LEFT JOIN user_profiles bp ON bp.user_id = bu.id
            WHERE fs2.family_id = ? AND fs2.paid_by_user_id IS NOT NULL ORDER BY fs2.id DESC LIMIT 1) AS buyer_name,
           (SELECT COALESCE(ap.full_name, au.email) FROM family_members fm2
            JOIN users au ON au.id = fm2.user_id
            LEFT JOIN user_profiles ap ON ap.user_id = au.id
            WHERE fm2.family_id = ? AND fm2.role = 'ADMIN' AND fm2.status = 'ACTIVE' ORDER BY fm2.id ASC LIMIT 1) AS admin_name`,
        [targetFam.id, userId, targetFam.id, targetFam.id, targetFam.id]
      ),
    ]);
    activeMemberCount = Number((cntRows as Array<{ c: number }>)[0]?.c ?? 0);
    const own = (ownerRows as Record<string, any>[])[0];
    if (own) {
      const buyerId = own.buyer_id != null ? Number(own.buyer_id) : null;
      const myRole = own.my_role ? String(own.my_role) : null;
      isFamilyBuyerOrAdmin = myRole === 'ADMIN' || (buyerId != null && buyerId === userId);
      familyBuyerName = own.buyer_name
        ? String(own.buyer_name)
        : own.admin_name
          ? String(own.admin_name)
          : null;
    }
  }

  const famPlan = await resolveFamilyPlanSummary(
    targetFam?.id ?? null,
    targetFam ? targetFam.createdAt : firstSeenDate,
    cfg,
    now
  );

  const isAdmin = role === 'admin';
  const hasFullAccess = isAdmin || famPlan.hasPlanOrTrialAccess;

  const features: FeatureLockMap = {
    voiceReminders: hasFullAccess || !cfg.locks.voiceReminders,
    languageSwitch: hasFullAccess || !cfg.locks.languageSwitch,
    pdfExport: hasFullAccess || !cfg.locks.pdfExport,
    backgroundReminders: hasFullAccess || !cfg.locks.backgroundReminders,
    chatText: hasFullAccess || !cfg.locks.chatText,
    chatMedia: hasFullAccess || !cfg.locks.chatMedia,
    chatCalls: hasFullAccess || !cfg.locks.chatCalls,
  };

  const planStatus: UserEntitlement['planStatus'] = isAdmin ? 'ADMIN' : famPlan.planStatus;
  const planCode = isAdmin ? null : famPlan.planCode;
  const planName = isAdmin ? 'Admin Full Access' : famPlan.planName;
  const planStartedAt = isAdmin ? null : famPlan.planStartedAt;
  const planExpiresAt = isAdmin ? null : famPlan.planExpiresAt;
  const maxMembers = isAdmin ? null : famPlan.maxMembers;
  const canAddMoreMembers = isAdmin || maxMembers == null || activeMemberCount < maxMembers;

  const shouldAskFeedback =
    !isAdmin &&
    !hasSubmittedFeedback &&
    !feedbackPromptedAt &&
    nowMs - firstSeenDate.getTime() >= cfg.feedbackPromptDays * 86_400_000;

  const rzpCfg = await getRazorpayConfig();

  return {
    serverTime: now.toISOString(),
    userId,
    role,
    familyId: targetFam?.id ?? null,
    familyName: targetFam?.name ?? null,
    planStatus,
    planCode,
    planName,
    planStartedAt,
    planExpiresAt,
    trialStartedAt: famPlan.trialStartedAt,
    trialEndsAt: famPlan.trialEndsAt,
    trialDays: cfg.trialDays,
    trialMaxMembers: cfg.trialMaxMembers,
    maxMembers,
    activeMemberCount,
    canAddMoreMembers,
    isFamilyBuyerOrAdmin: isAdmin || isFamilyBuyerOrAdmin,
    familyBuyerName,
    feedbackPromptDays: cfg.feedbackPromptDays,
    hasFullAccess,
    features,
    locks: cfg.locks,
    offerBannerText: cfg.offerBannerText,
    razorpayConfigured: rzpCfg.configured,
    hasSubmittedFeedback,
    shouldAskFeedback,
  };
}

export async function requireUserFeature(
  userId: number,
  familyId: number | null | undefined,
  feature: keyof FeatureLockMap
): Promise<UserEntitlement> {
  const ent = await resolveUserEntitlement(userId, familyId);
  if (!ent.features[feature]) {
    throw paymentRequired(
      `${FEATURE_LABELS[feature]} requires an active subscription plan after the ${ent.trialDays}-day free trial.`,
      { feature, planStatus: ent.planStatus, expiresAt: ent.planExpiresAt }
    );
  }
  return ent;
}

export async function activateFamilySubscriptionTx(
  conn: mysql.PoolConnection,
  params: {
    familyId: number;
    planId: number | null;
    planCode: string;
    planName: string;
    paidByUserId: number | null;
    amountInr: number;
    durationDays: number;
    status: 'ACTIVE' | 'GRANTED';
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    notes?: string | null;
  }
): Promise<{ startsAt: string; expiresAt: string }> {
  const now = new Date();
  const nowStr = utcDateTimeStr(now);
  const [existingRows] = await conn.execute(
    `SELECT expires_at FROM family_subscriptions
     WHERE family_id = ? AND status IN ('ACTIVE', 'GRANTED') AND expires_at > ?
     ORDER BY expires_at DESC LIMIT 1`,
    [params.familyId, nowStr]
  );
  const currentExp = parseUtcDate((existingRows as Array<{ expires_at: string }>)[0]?.expires_at);
  const baseStart = currentExp && currentExp.getTime() > now.getTime() ? currentExp : now;
  const expiresDate = new Date(baseStart.getTime() + params.durationDays * 86_400_000);
  const startsStr = utcDateTimeStr(now);
  const expiresStr = utcDateTimeStr(expiresDate);

  // Mark older overlapping active rows superseded cleanly if extending
  await conn.execute(
    `UPDATE family_subscriptions SET status = 'EXPIRED'
     WHERE family_id = ? AND status IN ('ACTIVE', 'GRANTED')`,
    [params.familyId]
  );

  await conn.execute(
    `INSERT INTO family_subscriptions
     (family_id, plan_id, plan_code, plan_name, paid_by_user_id, amount_inr, duration_days, status, starts_at, expires_at, razorpay_order_id, razorpay_payment_id, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.familyId,
      params.planId,
      params.planCode,
      params.planName,
      params.paidByUserId,
      params.amountInr,
      params.durationDays,
      params.status,
      startsStr,
      expiresStr,
      params.razorpayOrderId ?? null,
      params.razorpayPaymentId ?? null,
      params.notes ?? null,
    ]
  );

  return { startsAt: now.toISOString(), expiresAt: expiresDate.toISOString() };
}

export async function activateFamilySubscription(
  params: Parameters<typeof activateFamilySubscriptionTx>[1]
): Promise<{ startsAt: string; expiresAt: string }> {
  const res = await withTransaction((conn) => activateFamilySubscriptionTx(conn, params));
  await broadcastToFamily(params.familyId, { type: 'billing:updated', familyId: params.familyId }).catch(() => {});
  return res;
}
