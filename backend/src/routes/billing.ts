import { Router, type Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { pool, withTransaction } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { broadcastToFamily } from '../realtime/hub.js';
import {
  activateFamilySubscriptionTx,
  getRazorpayConfig,
  listSubscriptionPlans,
  resolveUserEntitlement,
} from '../utils/billing.js';
import { ApiError, badRequest, forbidden, notFound } from '../utils/errors.js';
import { toUtcIso } from '../utils/time.js';

export const billingPublicRouter = Router();
export const billingRouter = Router();
billingRouter.use(requireAuth);

async function resolvePayingFamilyId(userId: number, requestedFamilyId?: number | null): Promise<number> {
  if (requestedFamilyId) {
    const [rows] = await pool.execute(
      `SELECT family_id FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'ACTIVE' LIMIT 1`,
      [requestedFamilyId, userId]
    );
    if ((rows as unknown[]).length === 0) {
      throw forbidden('You must be an active member of this family to manage its plan');
    }
    return requestedFamilyId;
  }

  const [rows] = await pool.execute(
    `SELECT family_id FROM family_members WHERE user_id = ? AND status = 'ACTIVE' ORDER BY id ASC LIMIT 1`,
    [userId]
  );
  const fid = Number((rows as Array<{ family_id: number }>)[0]?.family_id ?? 0);
  if (!fid) {
    throw badRequest('NO_FAMILY', 'Create or join a family first before activating a family plan');
  }
  return fid;
}

/** Shared atomic idempotent order completion used by signature verify, real-time status polling, and webhooks. */
async function completePaymentOrder(params: {
  orderId: string;
  paymentId: string;
  signature?: string | null;
  expectedUserId?: number;
}): Promise<number> {
  const targetFamilyId = await withTransaction(async (conn) => {
    const [ordRows] = await conn.execute(
      'SELECT * FROM payment_orders WHERE razorpay_order_id = ? FOR UPDATE',
      [params.orderId]
    );
    const ord = (ordRows as Record<string, any>[])[0];
    if (!ord) throw notFound('Payment order not found');

    const fid = Number(ord.family_id);
    if (params.expectedUserId && Number(ord.user_id) !== params.expectedUserId) {
      const [mem] = await conn.execute(
        `SELECT id FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'ACTIVE'`,
        [fid, params.expectedUserId]
      );
      if ((mem as unknown[]).length === 0) throw forbidden('Order does not belong to your family');
    }

    if (ord.status === 'PAID') {
      return fid;
    }

    const [planRows] = await conn.execute('SELECT * FROM subscription_plans WHERE id = ?', [Number(ord.plan_id)]);
    const plan = (planRows as Record<string, any>[])[0];
    const durationDays = Number(plan?.duration_days ?? 30);
    const planName = String(plan?.name ?? ord.plan_code);

    await conn.execute(
      `UPDATE payment_orders
       SET status = 'PAID', razorpay_payment_id = ?, razorpay_signature = COALESCE(?, razorpay_signature), paid_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [params.paymentId, params.signature ?? null, Number(ord.id)]
    );

    await activateFamilySubscriptionTx(conn, {
      familyId: fid,
      planId: Number(ord.plan_id),
      planCode: String(ord.plan_code),
      planName,
      paidByUserId: Number(ord.user_id),
      amountInr: Number(ord.amount_paise) / 100,
      durationDays,
      status: 'ACTIVE',
      razorpayOrderId: params.orderId,
      razorpayPaymentId: params.paymentId,
    });

    return fid;
  });

  await broadcastToFamily(targetFamilyId, { type: 'billing:updated', familyId: targetFamilyId }).catch(() => {});
  return targetFamilyId;
}

/** Public Razorpay webhook receiver so payments made in external UPI/browser apps unlock in real time. */
billingPublicRouter.post('/billing/razorpay/webhook', async (req, res, next) => {
  try {
    const rzpCfg = await getRazorpayConfig();
    if (!rzpCfg.configured) {
      res.status(200).json({ ok: true, ignored: 'gateway_not_configured' });
      return;
    }

    const sigHeader = req.headers['x-razorpay-signature'];
    const signature = typeof sigHeader === 'string' ? sigHeader.trim() : '';
    if (rzpCfg.webhookSecret) {
      if (!signature) throw badRequest('MISSING_WEBHOOK_SIGNATURE', 'Missing Razorpay webhook signature');
      const rawBuf = (req as Request & { rawBody?: Buffer }).rawBody;
      const payloadForHmac = rawBuf ? rawBuf : Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
      const expectedHex = createHmac('sha256', rzpCfg.webhookSecret).update(payloadForHmac).digest('hex');
      const actualBuf = Buffer.from(signature.toLowerCase(), 'utf8');
      const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
      if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        throw badRequest('INVALID_WEBHOOK_SIGNATURE', 'Invalid Razorpay webhook signature');
      }
    }

    const evt = (req.body ?? {}) as Record<string, any>;
    const eventName = String(evt.event ?? '');
    const payEntity = evt.payload?.payment?.entity as Record<string, any> | undefined;
    const ordEntity = evt.payload?.order?.entity as Record<string, any> | undefined;
    const linkEntity = evt.payload?.payment_link?.entity as Record<string, any> | undefined;

    if (eventName === 'payment.captured' || eventName === 'order.paid' || eventName === 'payment_link.paid') {
      const paymentId = String(payEntity?.id ?? '');
      let orderId = String(payEntity?.order_id ?? ordEntity?.id ?? linkEntity?.order_id ?? '');

      if (!orderId && linkEntity?.id) {
        const [rows] = await pool.execute(
          'SELECT razorpay_order_id FROM payment_orders WHERE payment_link_id = ? LIMIT 1',
          [String(linkEntity.id)]
        );
        orderId = String((rows as Array<{ razorpay_order_id: string }>)[0]?.razorpay_order_id ?? '');
      }

      if (orderId && paymentId) {
        await completePaymentOrder({ orderId, paymentId, signature: signature || null }).catch(() => {});
      }
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Current family entitlement, available plans with live admin offers/prices, and recent payment history. */
billingRouter.get('/billing/status', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const rawFid = Number(req.query.familyId ?? 0);
    const familyId = Number.isFinite(rawFid) && rawFid > 0 ? rawFid : null;

    const [entitlement, plans] = await Promise.all([
      resolveUserEntitlement(r.userId, familyId),
      listSubscriptionPlans(false),
    ]);

    let paymentHistory: Array<Record<string, any>> = [];
    if (entitlement.familyId) {
      const [histRows] = await pool.execute(
        `SELECT fs.id, fs.plan_code, fs.plan_name, fs.amount_inr, fs.duration_days, fs.status,
                fs.starts_at, fs.expires_at, fs.razorpay_payment_id, fs.created_at,
                p.full_name AS paid_by_name
         FROM family_subscriptions fs
         LEFT JOIN user_profiles p ON p.user_id = fs.paid_by_user_id
         WHERE fs.family_id = ?
         ORDER BY fs.id DESC LIMIT 12`,
        [entitlement.familyId]
      );
      paymentHistory = (histRows as Record<string, any>[]).map((h) => ({
        id: Number(h.id),
        planCode: String(h.plan_code),
        planName: String(h.plan_name),
        amountInr: Number(h.amount_inr),
        durationDays: Number(h.duration_days),
        status: String(h.status),
        startsAt: toUtcIso(h.starts_at),
        expiresAt: toUtcIso(h.expires_at),
        razorpayPaymentId: h.razorpay_payment_id ? String(h.razorpay_payment_id) : null,
        paidByName: h.paid_by_name ? String(h.paid_by_name) : null,
        createdAt: toUtcIso(h.created_at),
      }));
    }

    res.json({ entitlement, plans, paymentHistory });
  } catch (err) {
    next(err);
  }
});

/** One-time 4-day post-install feedback submission -> stored for Admin Panel -> Feedback. */
billingRouter.post('/billing/feedback', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const body = z
      .object({
        rating: z.number().int().min(1).max(5),
        category: z.string().trim().min(1).max(60).default('GENERAL'),
        comment: z.string().trim().max(1500).optional(),
        familyId: z.number().int().positive().nullable().optional(),
      })
      .parse(req.body);

    const ent = await resolveUserEntitlement(r.userId, body.familyId ?? null);
    await withTransaction(async (conn) => {
      await conn.execute(
        `INSERT INTO app_feedback (user_id, family_id, rating, category, comment, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'NEW', UTC_TIMESTAMP(), UTC_TIMESTAMP())
         ON DUPLICATE KEY UPDATE
           family_id = VALUES(family_id),
           rating = VALUES(rating),
           category = VALUES(category),
           comment = VALUES(comment),
           updated_at = UTC_TIMESTAMP()`,
        [r.userId, ent.familyId, body.rating, body.category, body.comment ?? null]
      );
      await conn.execute('UPDATE users SET feedback_prompted_at = UTC_TIMESTAMP() WHERE id = ?', [r.userId]);
    });

    const updated = await resolveUserEntitlement(r.userId, ent.familyId);
    res.status(201).json({ ok: true, entitlement: updated });
  } catch (err) {
    next(err);
  }
});

/** Dismiss the one-time feedback prompt permanently for this user. */
billingRouter.post('/billing/feedback/dismiss', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    await pool.execute(
      'UPDATE users SET feedback_prompted_at = COALESCE(feedback_prompted_at, UTC_TIMESTAMP()) WHERE id = ?',
      [r.userId]
    );
    const updated = await resolveUserEntitlement(r.userId, null);
    res.json({ ok: true, entitlement: updated });
  } catch (err) {
    next(err);
  }
});

/** Create a real-time Razorpay order + hosted Payment Link URL for Web, Expo Go, UPI apps & native WebView. */
billingRouter.post('/billing/razorpay/order', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const rzpCfg = await getRazorpayConfig();
    if (!rzpCfg.configured) {
      throw new ApiError(
        503,
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        'Razorpay API keys are not configured yet. Admin can enter Key ID & Secret in Admin Panel -> Payments or backend/.env.'
      );
    }

    const body = z
      .object({
        planId: z.number().int().positive().optional(),
        planCode: z.string().min(1).max(40).optional(),
        familyId: z.number().int().positive().nullable().optional(),
      })
      .refine((b) => Boolean(b.planId || b.planCode), { message: 'planId or planCode is required' })
      .parse(req.body);

    const familyId = await resolvePayingFamilyId(r.userId, body.familyId ?? null);
    const [planRows] = await pool.execute(
      body.planId
        ? 'SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1'
        : 'SELECT * FROM subscription_plans WHERE code = ? AND is_active = 1',
      [body.planId ?? body.planCode ?? '']
    );
    const plan = (planRows as Record<string, any>[])[0];
    if (!plan) throw notFound('Selected subscription plan not found');

    const [userRows] = await pool.execute(
      `SELECT u.email, u.phone, p.full_name FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id WHERE u.id = ?`,
      [r.userId]
    );
    const uInfo = (userRows as Record<string, any>[])[0] ?? {};

    const amountPaise = Math.max(100, Math.round(Number(plan.price_inr) * 100));
    const receipt = `cc_f${familyId}_${String(plan.code)}_${Date.now()}`.slice(0, 40);
    const basicAuth = Buffer.from(`${rzpCfg.keyId}:${rzpCfg.keySecret}`).toString('base64');

    const rzpResp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          familyId: String(familyId),
          userId: String(r.userId),
          planCode: String(plan.code),
        },
      }),
    });

    if (!rzpResp.ok) {
      const errText = await rzpResp.text().catch(() => '');
      throw new ApiError(
        502,
        'RAZORPAY_ORDER_FAILED',
        `Razorpay order creation failed (${rzpResp.status}). Check your Razorpay Key ID & Secret.`,
        { details: errText.slice(0, 300) }
      );
    }

    const rzpOrder = (await rzpResp.json()) as { id: string; amount: number; currency: string };

    // Also create a hosted Payment Link so Expo Go / browser / UPI apps can complete checkout seamlessly
    let paymentLinkId: string | null = null;
    let checkoutUrl: string | null = null;
    try {
      const linkResp = await fetch('https://api.razorpay.com/v1/payment_links', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: rzpOrder.currency ?? 'INR',
          accept_partial: false,
          reference_id: receipt,
          description: `CareCircle · ${String(plan.name)} (${Number(plan.duration_days)} days)`,
          customer: {
            name: uInfo.full_name ? String(uInfo.full_name) : 'CareCircle User',
            email: uInfo.email ? String(uInfo.email) : undefined,
            contact: uInfo.phone ? String(uInfo.phone) : undefined,
          },
          notes: {
            familyId: String(familyId),
            userId: String(r.userId),
            planCode: String(plan.code),
            razorpayOrderId: rzpOrder.id,
          },
        }),
      });
      if (linkResp.ok) {
        const linkData = (await linkResp.json()) as { id?: string; short_url?: string };
        paymentLinkId = linkData.id ?? null;
        checkoutUrl = linkData.short_url ?? null;
      }
    } catch {
      // Non-fatal: WebView & Web JS SDK still work via razorpayOrderId
    }

    await pool.execute(
      `INSERT INTO payment_orders (family_id, user_id, plan_id, plan_code, amount_paise, currency, razorpay_order_id, payment_link_id, checkout_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED')`,
      [
        familyId,
        r.userId,
        Number(plan.id),
        String(plan.code),
        amountPaise,
        rzpOrder.currency ?? 'INR',
        rzpOrder.id,
        paymentLinkId,
        checkoutUrl,
      ]
    );

    res.status(201).json({
      keyId: rzpCfg.keyId,
      mode: rzpCfg.mode,
      orderId: rzpOrder.id,
      paymentLinkId,
      checkoutUrl,
      amountPaise,
      currency: rzpOrder.currency ?? 'INR',
      familyId,
      plan: {
        id: Number(plan.id),
        code: String(plan.code),
        name: String(plan.name),
        durationDays: Number(plan.duration_days),
        priceInr: Number(plan.price_inr),
      },
      prefill: {
        name: uInfo.full_name ? String(uInfo.full_name) : 'CareCircle User',
        email: uInfo.email ? String(uInfo.email) : undefined,
        contact: uInfo.phone ? String(uInfo.phone) : undefined,
      },
    });
  } catch (err) {
    next(err);
  }
});

/** Real-time Razorpay order status poll (checks DB + queries Razorpay live for captured/paid status). */
billingRouter.get('/billing/razorpay/status/:orderId', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const orderId = String(req.params.orderId ?? '').trim();
    if (!orderId) throw badRequest('MISSING_ORDER_ID', 'orderId is required');

    const [ordRows] = await pool.execute('SELECT * FROM payment_orders WHERE razorpay_order_id = ? LIMIT 1', [
      orderId,
    ]);
    const ord = (ordRows as Record<string, any>[])[0];
    if (!ord) throw notFound('Payment order not found');

    const fid = Number(ord.family_id);
    if (Number(ord.user_id) !== r.userId) {
      const [mem] = await pool.execute(
        `SELECT id FROM family_members WHERE family_id = ? AND user_id = ? AND status = 'ACTIVE'`,
        [fid, r.userId]
      );
      if ((mem as unknown[]).length === 0) throw forbidden('Order does not belong to your family');
    }

    if (ord.status === 'PAID') {
      const entitlement = await resolveUserEntitlement(r.userId, fid);
      res.json({ ok: true, status: 'PAID', entitlement });
      return;
    }

    const rzpCfg = await getRazorpayConfig();
    if (rzpCfg.configured && ord.status === 'CREATED') {
      const basicAuth = Buffer.from(`${rzpCfg.keyId}:${rzpCfg.keySecret}`).toString('base64');

      // 1) Check payments directly on the Razorpay order
      try {
        const pResp = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, {
          headers: { Authorization: `Basic ${basicAuth}` },
        });
        if (pResp.ok) {
          const pData = (await pResp.json()) as { items?: Array<{ id: string; status: string }> };
          const paid = (pData.items ?? []).find((p) => p.status === 'captured' || p.status === 'authorized');
          if (paid?.id) {
            await completePaymentOrder({ orderId, paymentId: paid.id, expectedUserId: r.userId });
            const entitlement = await resolveUserEntitlement(r.userId, fid);
            res.json({ ok: true, status: 'PAID', entitlement });
            return;
          }
        }
      } catch {
        /* ignore transient Razorpay poll errors */
      }

      // 2) Check hosted payment link if created alongside the order
      if (ord.payment_link_id) {
        try {
          const lResp = await fetch(
            `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(String(ord.payment_link_id))}`,
            { headers: { Authorization: `Basic ${basicAuth}` } }
          );
          if (lResp.ok) {
            const lData = (await lResp.json()) as {
              status?: string;
              payments?: Array<{ payment_id?: string; status?: string }>;
            };
            if (lData.status === 'paid') {
              const pid =
                lData.payments?.find((p) => p.payment_id)?.payment_id ?? `plink_${String(ord.payment_link_id)}`;
              await completePaymentOrder({ orderId, paymentId: pid, expectedUserId: r.userId });
              const entitlement = await resolveUserEntitlement(r.userId, fid);
              res.json({ ok: true, status: 'PAID', entitlement });
              return;
            }
          }
        } catch {
          /* ignore transient Razorpay poll errors */
        }
      }
    }

    res.json({ ok: true, status: String(ord.status) });
  } catch (err) {
    next(err);
  }
});

/** Verify Razorpay checkout signature via HMAC-SHA256 and unlock whole-family features immediately. */
billingRouter.post('/billing/razorpay/verify', async (req, res, next) => {
  try {
    const r = req as unknown as AuthedRequest;
    const rzpCfg = await getRazorpayConfig();
    if (!rzpCfg.keySecret) {
      throw new ApiError(503, 'PAYMENT_GATEWAY_NOT_CONFIGURED', 'Razorpay secret is not configured');
    }

    const body = z
      .object({
        razorpay_order_id: z.string().min(5).max(120),
        razorpay_payment_id: z.string().min(5).max(120),
        razorpay_signature: z.string().min(10).max(255),
      })
      .parse(req.body);

    const expectedHex = createHmac('sha256', rzpCfg.keySecret)
      .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
      .digest('hex');

    const actualBuf = Buffer.from(body.razorpay_signature.toLowerCase(), 'utf8');
    const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      await pool
        .execute(`UPDATE payment_orders SET status = 'FAILED' WHERE razorpay_order_id = ? AND status = 'CREATED'`, [
          body.razorpay_order_id,
        ])
        .catch(() => {});
      throw badRequest('INVALID_PAYMENT_SIGNATURE', 'Razorpay signature verification failed');
    }

    const targetFamilyId = await completePaymentOrder({
      orderId: body.razorpay_order_id,
      paymentId: body.razorpay_payment_id,
      signature: body.razorpay_signature,
      expectedUserId: r.userId,
    });

    const entitlement = await resolveUserEntitlement(r.userId, targetFamilyId);
    res.json({ ok: true, entitlement });
  } catch (err) {
    next(err);
  }
});
