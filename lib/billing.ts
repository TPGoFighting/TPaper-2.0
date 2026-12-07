import crypto, { randomUUID } from 'node:crypto';
import { getBillingConfig, startOfChinaDayMs } from './admin';
import { db } from './db';

export type PaymentProviderId = 'alipay_web' | 'douyin' | 'wechat_manual' | 'alipay_manual';
export type BillingOrderStatus = 'pending' | 'submitted' | 'paid' | 'expired' | 'rejected';

export interface BillingSku {
  code: 'pass_7d' | 'pass_30d' | 'pass_365d' | 'credits_15';
  kind: 'pass' | 'credits';
  title: string;
  priceCny: number;
  amountFen: number;
  grantDays: number;
  grantCredits: number;
  grantTier: '' | 'pro' | 'vip';
  badge?: string;
}

export interface BillingOrderRow {
  id: string;
  outTradeNo: string;
  userId: string;
  skuCode: string;
  title: string;
  amountFen: number;
  provider: PaymentProviderId;
  status: BillingOrderStatus;
  grantDays: number;
  grantCredits: number;
  grantTier: string;
  payerNote: string;
  transactionId: string | null;
  timeExpire: number;
  paidAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export function getBillingSkus(): BillingSku[] {
  const cfg = getBillingConfig();
  const monthly = cfg.proMonthlyPriceCny > 0 ? cfg.proMonthlyPriceCny : 19.9;
  const yearly = cfg.proYearlyPriceCny > 0 ? cfg.proYearlyPriceCny : 168;

  return [
    {
      code: 'pass_7d',
      kind: 'pass',
      title: '7 天冲刺卡',
      priceCny: 9.9,
      amountFen: 990,
      grantDays: 7,
      grantCredits: 0,
      grantTier: 'pro',
    },
    {
      code: 'pass_30d',
      kind: 'pass',
      title: '30 天月度通票',
      priceCny: monthly,
      amountFen: Math.round(monthly * 100),
      grantDays: 30,
      grantCredits: 0,
      grantTier: 'pro',
      badge: '推荐',
    },
    {
      code: 'pass_365d',
      kind: 'pass',
      title: '365 天年度通票',
      priceCny: yearly,
      amountFen: Math.round(yearly * 100),
      grantDays: 365,
      grantCredits: 0,
      grantTier: 'vip',
      badge: '省 30%',
    },
    {
      code: 'credits_15',
      kind: 'credits',
      title: '15 次点数包',
      priceCny: 12.9,
      amountFen: 1290,
      grantDays: 0,
      grantCredits: 15,
      grantTier: '',
      badge: '不过期',
    },
  ];
}

export function getBillingSku(code: string): BillingSku | null {
  return getBillingSkus().find((sku) => sku.code === code) ?? null;
}

export function hasActiveMembership(
  tier: string | null | undefined,
  membershipExpiresAt: number | null | undefined,
  nowMs = Date.now(),
): boolean {
  const normalized = (tier || 'free').toLowerCase();
  if (normalized !== 'pro' && normalized !== 'vip') return false;
  if (membershipExpiresAt === null || membershipExpiresAt === undefined) return true;
  return membershipExpiresAt > nowMs;
}

export function getTodayFreeRemaining(
  userId: string,
  billing = getBillingConfig(),
): { uploads: number; mocks: number } {
  const dayStart = startOfChinaDayMs();
  const row = db
    .prepare<[string, number], { uploads: number; mocks: number }>(`
      SELECT
        COUNT(CASE WHEN action = 'upload' THEN 1 END) AS uploads,
        COUNT(CASE WHEN action = 'mock' THEN 1 END) AS mocks
      FROM usage_logs
      WHERE user_id = ? AND created_at >= ?
    `)
    .get(userId, dayStart);
  return {
    uploads: Math.max(0, billing.freeDailyUploadLimit - (row?.uploads ?? 0)),
    mocks: Math.max(0, billing.freeDailyMockLimit - (row?.mocks ?? 0)),
  };
}

export function getBillingOrderByOutTradeNo(outTradeNo: string): BillingOrderRow | null {
  const row = db
    .prepare<[string], BillingOrderRow>(`
      SELECT id, out_trade_no AS outTradeNo, user_id AS userId, sku_code AS skuCode,
        title, amount_fen AS amountFen, provider, status,
        grant_days AS grantDays, grant_credits AS grantCredits, grant_tier AS grantTier,
        payer_note AS payerNote, transaction_id AS transactionId,
        time_expire AS timeExpire, paid_at AS paidAt,
        created_at AS createdAt, updated_at AS updatedAt
      FROM billing_orders
      WHERE out_trade_no = ?
    `)
    .get(outTradeNo);
  return row ?? null;
}

/** Atomically marks an order paid and grants either stacked pass duration or credits. */
export function fulfillBillingOrder(
  outTradeNo: string,
  transactionId?: string | null,
  note?: string,
): { fulfilled: boolean; order: BillingOrderRow | null } {
  const now = Date.now();
  return db.transaction(() => {
    const updated = db
      .prepare(
        `UPDATE billing_orders
         SET status = 'paid',
             paid_at = COALESCE(paid_at, ?),
             transaction_id = COALESCE(?, transaction_id),
             updated_at = ?
         WHERE out_trade_no = ? AND status IN ('pending', 'submitted')`,
      )
      .run(now, transactionId ?? null, now, outTradeNo);

    const order = getBillingOrderByOutTradeNo(outTradeNo);
    if (!order) return { fulfilled: false, order: null };
    if (updated.changes === 0) return { fulfilled: false, order };

    db.prepare(
      `INSERT OR IGNORE INTO user_profiles (
        user_id, school, grade, membership_tier, membership_expires_at, role, is_banned, credits, updated_at
      ) VALUES (?, '', '', 'free', NULL, 'user', 0, 0, ?)`,
    ).run(order.userId, now);

    const profile = db
      .prepare<[string], { membershipTier: string; membershipExpiresAt: number | null; credits: number }>(
        'SELECT membership_tier AS membershipTier, membership_expires_at AS membershipExpiresAt, credits FROM user_profiles WHERE user_id = ?',
      )
      .get(order.userId)!;

    if (order.grantDays > 0) {
      const currentExpiry = profile.membershipExpiresAt && profile.membershipExpiresAt > now ? profile.membershipExpiresAt : now;
      const nextExpiry = currentExpiry + order.grantDays * 86_400_000;
      const currentActiveVip = hasActiveMembership(profile.membershipTier, profile.membershipExpiresAt, now)
        && profile.membershipTier.toLowerCase() === 'vip';
      const nextTier = currentActiveVip ? 'vip' : (order.grantTier || 'pro');
      db.prepare(
        'UPDATE user_profiles SET membership_tier = ?, membership_expires_at = ?, updated_at = ? WHERE user_id = ?',
      ).run(nextTier, nextExpiry, now, order.userId);
    }

    if (order.grantCredits > 0) {
      db.prepare(
        'UPDATE user_profiles SET credits = credits + ?, updated_at = ? WHERE user_id = ?',
      ).run(order.grantCredits, now, order.userId);
    }

    db.prepare(
      `INSERT OR IGNORE INTO entitlement_ledger (
        id, user_id, source_type, source_id, grant_days, grant_credits, note, created_at
      ) VALUES (?, ?, 'order', ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      order.userId,
      order.id,
      order.grantDays,
      order.grantCredits,
      note || `${order.provider}:${order.outTradeNo}`,
      now,
    );

    return { fulfilled: true, order };
  })();
}

function getTpPayClientConfig() {
  const internalUrl = process.env.TP_PAY_INTERNAL_URL?.trim();
  const baseUrl = (internalUrl || process.env.TP_PAY_BASE_URL?.trim() || '').replace(/\/+$/, '');
  const appId = process.env.TP_PAY_APP_ID?.trim() || 'tpaper';
  const secret = process.env.TP_PAY_APP_SECRET?.trim() || '';
  return { baseUrl, appId, secret };
}

export function isTpPayConfigured(): boolean {
  const cfg = getTpPayClientConfig();
  return Boolean(cfg.baseUrl && cfg.appId && cfg.secret);
}

export function computeTpPayRequestSignature(
  secret: string,
  timestamp: string,
  method: string,
  pathWithQuery: string,
  rawBody: string,
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}\n${method.toUpperCase()}\n${pathWithQuery}\n${rawBody}`)
    .digest('hex');
}

export async function tpPayRequest<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  pathWithQuery: string,
  bodyObj?: unknown,
): Promise<{ ok: boolean; status: number; data: T }> {
  const cfg = getTpPayClientConfig();
  if (!cfg.baseUrl || !cfg.secret) {
    throw new Error('支付网关未配置 (TP_PAY_BASE_URL / TP_PAY_APP_SECRET)');
  }
  const rawBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const timestamp = String(Date.now());
  const signature = computeTpPayRequestSignature(cfg.secret, timestamp, method, pathWithQuery, rawBody);

  const response = await fetch(`${cfg.baseUrl}${pathWithQuery}`, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      'X-App-Id': cfg.appId,
      'X-Timestamp': timestamp,
      'X-Signature': signature,
      ...(rawBody ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(rawBody ? { body: rawBody } : {}),
  });

  const data = (await response.json().catch(() => ({}))) as T;
  return { ok: response.ok, status: response.status, data };
}

export async function fetchGatewayProviders(): Promise<{
  douyin: boolean;
  wechat_manual: boolean;
  alipay_manual: boolean;
}> {
  const cfg = getTpPayClientConfig();
  if (!cfg.baseUrl) {
    return { douyin: false, wechat_manual: false, alipay_manual: false };
  }
  try {
    const res = await fetch(`${cfg.baseUrl}/health`, {
      signal: AbortSignal.timeout(3_000),
      cache: 'no-store',
    });
    if (!res.ok) return { douyin: false, wechat_manual: false, alipay_manual: false };
    const json = (await res.json()) as { providers?: Record<string, boolean> };
    return {
      douyin: Boolean(json.providers?.douyin),
      wechat_manual: Boolean(json.providers?.wechat_manual),
      alipay_manual: Boolean(json.providers?.alipay_manual),
    };
  } catch {
    return { douyin: false, wechat_manual: false, alipay_manual: false };
  }
}

export function verifyTpPayWebhook(
  rawBody: string,
  headers: Headers,
  nowMs = Date.now(),
): { ok: true } | { ok: false; status: number; error: string } {
  const cfg = getTpPayClientConfig();
  if (!cfg.secret) return { ok: false, status: 503, error: 'Missing TP_PAY_APP_SECRET' };

  const timestamp = (headers.get('x-tppay-timestamp') ?? '').trim();
  const signature = (headers.get('x-tppay-signature') ?? '').trim().toLowerCase();
  if (!timestamp || !signature) {
    return { ok: false, status: 401, error: 'Missing webhook signature headers' };
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 5 * 60 * 1000) {
    return { ok: false, status: 401, error: 'Expired webhook timestamp' };
  }

  const expected = crypto
    .createHmac('sha256', cfg.secret)
    .update(`${timestamp}\n${rawBody}`)
    .digest('hex');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, status: 401, error: 'Invalid webhook signature' };
  }
  return { ok: true };
}
