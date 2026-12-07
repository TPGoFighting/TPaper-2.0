import { existsSync, readFileSync } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { AlipaySdk } from 'alipay-sdk';
import { fulfillBillingOrder, getBillingOrderByOutTradeNo, type BillingOrderRow } from './billing';
import { db } from './db';

const CONFIRMED_PROJECT_ROOT = '/Users/tyler/code/tpaper';
const DEFAULT_SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const DEFAULT_PROD_GATEWAY = 'https://openapi.alipay.com/gateway.do';

export type AlipayTradeMappedStatus = 'paid' | 'pending' | 'closed' | 'unknown';

export interface AlipayRuntimeConfig {
  mode: 'sandbox' | 'production';
  appId: string;
  privateKey: string;
  alipayPublicKey: string;
  keyType: 'PKCS1' | 'PKCS8';
  gateway: string;
  sellerId?: string;
  sellerEmail?: string;
  notifyUrl?: string;
  returnUrl?: string;
  configPath?: string;
}

interface SandboxFileShape {
  appIds?: Array<{
    appId?: string;
    appPrivatePkcsKey?: string;
    alipayPublicKey?: string;
    pid?: string;
    uid?: string;
  }>;
}

export interface AlipayClientLike {
  pageExec(
    method: string,
    httpMethod: 'GET' | 'POST',
    bizParams: {
      returnUrl?: string;
      notifyUrl?: string;
      bizContent: Record<string, unknown>;
    },
  ): string;
  exec(method: string, params?: { bizContent?: Record<string, unknown> }): Promise<Record<string, any>>;
  checkNotifySignV2(postData: Record<string, string>): boolean;
}

export function resolveSandboxConfigPath(): string {
  const explicit = process.env.ALIPAY_SANDBOX_CONFIG_PATH?.trim();
  if (explicit) return explicit;
  const appRoot = process.env.TPAPER_APP_ROOT?.trim() || CONFIRMED_PROJECT_ROOT;
  return path.join(appRoot, '.alipay-sandbox.json');
}

function normalizeHttpUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function getAlipayConfig(): AlipayRuntimeConfig {
  const rawMode = process.env.ALIPAY_MODE?.trim().toLowerCase();
  const forceSandbox = rawMode === 'sandbox';
  const forceProduction = rawMode === 'production';
  const prodAppId = process.env.ALIPAY_APP_ID?.trim() || '';
  const prodPrivateKey = process.env.ALIPAY_PRIVATE_KEY?.trim() || '';
  const prodPublicKey = process.env.ALIPAY_PUBLIC_KEY?.trim() || '';

  if (forceProduction && (!prodAppId || !prodPrivateKey || !prodPublicKey)) {
    throw new Error('支付宝生产环境配置不完整');
  }

  if (!forceSandbox && prodAppId && prodPrivateKey && prodPublicKey) {
    const rawKeyType = process.env.ALIPAY_KEY_TYPE?.trim().toUpperCase();
    return {
      mode: 'production',
      appId: prodAppId,
      privateKey: prodPrivateKey,
      alipayPublicKey: prodPublicKey,
      keyType: rawKeyType === 'PKCS8' ? 'PKCS8' : 'PKCS1',
      gateway: process.env.ALIPAY_GATEWAY?.trim() || DEFAULT_PROD_GATEWAY,
      sellerId: process.env.ALIPAY_SELLER_ID?.trim() || undefined,
      sellerEmail: process.env.ALIPAY_SELLER_EMAIL?.trim() || undefined,
      notifyUrl: normalizeHttpUrl(process.env.ALIPAY_NOTIFY_URL),
      returnUrl: normalizeHttpUrl(process.env.ALIPAY_RETURN_URL),
    };
  }

  const sandboxPath = resolveSandboxConfigPath();
  if (!existsSync(sandboxPath)) {
    throw new Error('支付宝支付配置未就绪');
  }

  let parsed: SandboxFileShape;
  try {
    parsed = JSON.parse(readFileSync(sandboxPath, 'utf8')) as SandboxFileShape;
  } catch {
    throw new Error('支付宝沙箱配置文件格式无效');
  }

  const app = parsed.appIds?.[0];
  const appId = app?.appId?.trim() || '';
  const privateKey = app?.appPrivatePkcsKey?.trim() || '';
  const alipayPublicKey = app?.alipayPublicKey?.trim() || '';
  if (!appId || !privateKey || !alipayPublicKey) {
    throw new Error('支付宝沙箱配置缺少必要应用字段');
  }

  return {
    mode: 'sandbox',
    appId,
    privateKey,
    alipayPublicKey,
    keyType: 'PKCS1',
    gateway: process.env.ALIPAY_GATEWAY?.trim() || DEFAULT_SANDBOX_GATEWAY,
    sellerId: (app?.pid || app?.uid || '').trim() || undefined,
    sellerEmail: process.env.ALIPAY_SELLER_EMAIL?.trim() || undefined,
    notifyUrl: normalizeHttpUrl(process.env.ALIPAY_NOTIFY_URL),
    returnUrl: normalizeHttpUrl(process.env.ALIPAY_RETURN_URL),
    configPath: sandboxPath,
  };
}

export function isAlipayConfigured(): boolean {
  try {
    getAlipayConfig();
    return true;
  } catch {
    return false;
  }
}

export function createAlipaySdkClient(config: AlipayRuntimeConfig): AlipaySdk {
  return new AlipaySdk({
    appId: config.appId,
    privateKey: config.privateKey,
    alipayPublicKey: config.alipayPublicKey,
    keyType: config.keyType,
    signType: 'RSA2',
    gateway: config.gateway,
    camelcase: false,
  });
}

export function fenToYuanString(amountFen: number): string {
  if (!Number.isInteger(amountFen) || amountFen < 0) {
    throw new Error('无效的分金额');
  }
  const yuan = Math.floor(amountFen / 100);
  const fen = amountFen % 100;
  return `${yuan}.${String(fen).padStart(2, '0')}`;
}

export function yuanStringToFen(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const yuan = Number(match[1]);
  const fen = Number((match[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null;
  const total = yuan * 100 + fen;
  return Number.isSafeInteger(total) ? total : null;
}

export function generateAlipayOutTradeNo(): string {
  return `TP${Date.now()}${randomBytes(4).toString('hex').toUpperCase()}`;
}

function getPayFormSigningSecret(): string {
  return process.env.BETTER_AUTH_SECRET?.trim() || 'tpaper-dev-fallback-secret-change-in-prod-32chars';
}

function signPayFormPayload(outTradeNo: string, exp: number): string {
  return createHmac('sha256', getPayFormSigningSecret())
    .update(`alipay-pay-form\n${outTradeNo}\n${exp}`)
    .digest('hex');
}

export function createAlipayPayFormUrl(outTradeNo: string, ttlMs = 15 * 60 * 1000): string {
  const exp = Date.now() + ttlMs;
  const sig = signPayFormPayload(outTradeNo, exp);
  return `/api/alipay/pay-form/${encodeURIComponent(outTradeNo)}?exp=${exp}&sig=${sig}`;
}

export function verifyAlipayPayFormToken(
  outTradeNo: string,
  expRaw: string | null,
  sigRaw: string | null,
  nowMs = Date.now(),
): boolean {
  const exp = Number(expRaw);
  const sig = sigRaw?.trim().toLowerCase() || '';
  if (!outTradeNo || !Number.isSafeInteger(exp) || exp < nowMs || !sig) return false;
  const expected = signPayFormPayload(outTradeNo, exp);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  return sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
}

export function resolveAlipayReturnUrl(req?: Request): string {
  const configured = normalizeHttpUrl(process.env.ALIPAY_RETURN_URL);
  if (configured) return configured;

  if (req) {
    const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const fwdHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    const host = fwdHost || req.headers.get('host')?.trim();
    if (host) {
      const proto = fwdProto || (host.startsWith('127.0.0.1') || host.startsWith('localhost') ? 'http' : 'https');
      return `${proto}://${host}/payment/alipay/return`;
    }
    try {
      const reqUrl = new URL(req.url);
      return `${reqUrl.origin}/payment/alipay/return`;
    } catch {}
  }

  return 'http://127.0.0.1:3000/payment/alipay/return';
}

export function resolveAlipayNotifyUrl(): string | undefined {
  return normalizeHttpUrl(process.env.ALIPAY_NOTIFY_URL);
}

export function createAlipayPagePayForm(
  params: {
    outTradeNo: string;
    totalAmountFen: number;
    subject: string;
    returnUrl: string;
    notifyUrl?: string;
  },
  client?: AlipayClientLike,
): { formHtml: string; returnUrl: string; notifyUrl: string | null } {
  const config = getAlipayConfig();
  const sdk = client ?? createAlipaySdkClient(config);
  const requestOptions: {
    returnUrl?: string;
    notifyUrl?: string;
    bizContent: Record<string, unknown>;
  } = {
    returnUrl: params.returnUrl,
    bizContent: {
      out_trade_no: params.outTradeNo,
      total_amount: fenToYuanString(params.totalAmountFen),
      subject: params.subject.slice(0, 128),
      product_code: 'FAST_INSTANT_TRADE_PAY',
    },
  };

  const notifyUrl = normalizeHttpUrl(params.notifyUrl);
  if (notifyUrl) {
    requestOptions.notifyUrl = notifyUrl;
  }

  const formHtml = sdk.pageExec('alipay.trade.page.pay', 'POST', requestOptions);
  return {
    formHtml,
    returnUrl: params.returnUrl,
    notifyUrl: notifyUrl ?? null,
  };
}

export function mapAlipayTradeStatus(rawStatus: unknown): AlipayTradeMappedStatus {
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
  if (status === 'TRADE_SUCCESS' || status === 'TRADE_FINISHED') return 'paid';
  if (status === 'WAIT_BUYER_PAY') return 'pending';
  if (status === 'TRADE_CLOSED') return 'closed';
  return 'unknown';
}

export interface AlipayTradeQueryResult {
  ok: boolean;
  code: string;
  subCode?: string;
  subMsg?: string;
  status: AlipayTradeMappedStatus;
  rawTradeStatus: string;
  outTradeNo: string;
  tradeNo: string;
  totalAmountFen: number | null;
}

export async function queryAlipayTrade(
  params: { outTradeNo?: string; tradeNo?: string },
  client?: AlipayClientLike,
): Promise<AlipayTradeQueryResult> {
  const outTradeNo = params.outTradeNo?.trim() || '';
  const tradeNo = params.tradeNo?.trim() || '';
  if (!outTradeNo && !tradeNo) {
    throw new Error('缺少 outTradeNo 或 tradeNo');
  }

  const sdk = client ?? createAlipaySdkClient(getAlipayConfig());
  const bizContent: Record<string, unknown> = tradeNo
    ? { trade_no: tradeNo }
    : { out_trade_no: outTradeNo };

  let raw: Record<string, any>;
  try {
    raw = await sdk.exec('alipay.trade.query', { bizContent });
  } catch (err) {
    return {
      ok: false,
      code: 'SDK_ERROR',
      subMsg: err instanceof Error ? err.message : '查询请求失败',
      status: 'unknown',
      rawTradeStatus: '',
      outTradeNo,
      tradeNo,
      totalAmountFen: null,
    };
  }

  const code = String(raw?.code || '');
  const rawTradeStatus = String(raw?.trade_status ?? raw?.tradeStatus ?? '');
  const status = code === '10000' ? mapAlipayTradeStatus(rawTradeStatus) : 'unknown';

  return {
    ok: code === '10000',
    code,
    subCode: raw?.sub_code ?? raw?.subCode,
    subMsg: raw?.sub_msg ?? raw?.subMsg,
    status,
    rawTradeStatus,
    outTradeNo: String(raw?.out_trade_no ?? raw?.outTradeNo ?? outTradeNo),
    tradeNo: String(raw?.trade_no ?? raw?.tradeNo ?? tradeNo),
    totalAmountFen: yuanStringToFen(raw?.total_amount ?? raw?.totalAmount),
  };
}

export async function syncAlipayOrderStatus(
  outTradeNo: string,
  options?: { tradeNo?: string; forceQuery?: boolean; client?: AlipayClientLike },
): Promise<{ order: BillingOrderRow | null; query: AlipayTradeQueryResult | null }> {
  let order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) return { order: null, query: null };

  if (order.status !== 'pending' && !options?.forceQuery) {
    return { order, query: null };
  }

  const query = await queryAlipayTrade(
    { outTradeNo, tradeNo: options?.tradeNo || order.transactionId || undefined },
    options?.client,
  );

  if (query.status === 'paid') {
    const outMatches = !query.outTradeNo || query.outTradeNo === order.outTradeNo;
    if (outMatches && query.totalAmountFen === order.amountFen) {
      const fulfilled = fulfillBillingOrder(order.outTradeNo, query.tradeNo || null, 'alipay_query');
      if (fulfilled.order) order = fulfilled.order;
    }
  } else if (query.status === 'closed' && order.status === 'pending') {
    db.prepare(
      "UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE out_trade_no = ? AND status IN ('pending', 'submitted')",
    ).run(Date.now(), order.outTradeNo);
    order = getBillingOrderByOutTradeNo(outTradeNo) ?? order;
  }

  return { order, query };
}

export async function closeAlipayTrade(
  params: { outTradeNo?: string; tradeNo?: string },
  client?: AlipayClientLike,
): Promise<{ ok: boolean; code: string; subCode?: string; subMsg?: string; outTradeNo: string; tradeNo: string }> {
  const outTradeNo = params.outTradeNo?.trim() || '';
  const tradeNo = params.tradeNo?.trim() || '';
  if (!outTradeNo && !tradeNo) {
    throw new Error('缺少 outTradeNo 或 tradeNo');
  }

  const sdk = client ?? createAlipaySdkClient(getAlipayConfig());
  const bizContent: Record<string, unknown> = tradeNo
    ? { trade_no: tradeNo }
    : { out_trade_no: outTradeNo };

  const raw = await sdk.exec('alipay.trade.close', { bizContent });
  return {
    ok: String(raw?.code || '') === '10000',
    code: String(raw?.code || ''),
    subCode: raw?.sub_code ?? raw?.subCode,
    subMsg: raw?.sub_msg ?? raw?.subMsg,
    outTradeNo: String(raw?.out_trade_no ?? raw?.outTradeNo ?? outTradeNo),
    tradeNo: String(raw?.trade_no ?? raw?.tradeNo ?? tradeNo),
  };
}

export interface AlipayRefundResult {
  ok: boolean;
  code: string;
  subCode?: string;
  subMsg?: string;
  outTradeNo: string;
  tradeNo: string;
  outRequestNo: string;
  refundAmountFen: number;
  fundChange: string;
  status: 'succeeded' | 'pending' | 'failed';
}

export async function refundAlipayTrade(
  params: {
    outTradeNo: string;
    tradeNo?: string;
    refundAmountFen: number;
    outRequestNo?: string;
    refundReason?: string;
  },
  client?: AlipayClientLike,
): Promise<AlipayRefundResult> {
  const outTradeNo = params.outTradeNo.trim();
  const refundAmountFen = params.refundAmountFen;
  if (!outTradeNo || !Number.isInteger(refundAmountFen) || refundAmountFen <= 0) {
    throw new Error('退款参数无效');
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    throw new Error('订单不存在');
  }
  if (order.status !== 'paid') {
    throw new Error('仅已支付订单支持退款');
  }

  const outRequestNo = params.outRequestNo?.trim()
    || `RF${Date.now()}${randomBytes(4).toString('hex').toUpperCase()}`;
  const reason = params.refundReason?.trim().slice(0, 128) || '用户申请退款';
  const tradeNo = (params.tradeNo?.trim() || order.transactionId || '').trim();
  const now = Date.now();

  const existing = db
    .prepare<[string], { out_trade_no: string; refund_amount_fen: number; status: string }>(
      'SELECT out_trade_no, refund_amount_fen, status FROM alipay_refunds WHERE out_request_no = ?',
    )
    .get(outRequestNo);

  if (existing) {
    if (existing.out_trade_no !== outTradeNo || existing.refund_amount_fen !== refundAmountFen) {
      throw new Error('重试退款必须复用原退款单号和原退款金额');
    }
    if (existing.status === 'succeeded') {
      return {
        ok: true,
        code: '10000',
        outTradeNo,
        tradeNo,
        outRequestNo,
        refundAmountFen,
        fundChange: 'Y',
        status: 'succeeded',
      };
    }
  } else {
    const refundedRow = db
      .prepare<[string], { total: number }>(
        "SELECT COALESCE(SUM(refund_amount_fen), 0) AS total FROM alipay_refunds WHERE out_trade_no = ? AND status IN ('pending', 'succeeded')",
      )
      .get(outTradeNo);
    const cumulativeFen = refundedRow?.total ?? 0;
    if (cumulativeFen + refundAmountFen > order.amountFen) {
      throw new Error('累计退款金额超过原订单实付金额');
    }

    db.prepare(`
      INSERT INTO alipay_refunds (
        out_request_no, out_trade_no, trade_no, refund_amount_fen, status, refund_reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(outRequestNo, outTradeNo, tradeNo, refundAmountFen, reason, now, now);
  }

  const sdk = client ?? createAlipaySdkClient(getAlipayConfig());
  const bizContent: Record<string, unknown> = {
    ...(tradeNo ? { trade_no: tradeNo } : { out_trade_no: outTradeNo }),
    refund_amount: fenToYuanString(refundAmountFen),
    refund_reason: reason,
    out_request_no: outRequestNo,
  };

  const raw = await sdk.exec('alipay.trade.refund', { bizContent });
  const code = String(raw?.code || '');
  const fundChange = String(raw?.fund_change ?? raw?.fundChange ?? '');
  const returnedTradeNo = String(raw?.trade_no ?? raw?.tradeNo ?? tradeNo);

  let status: 'succeeded' | 'pending' | 'failed' = 'pending';
  if (code === '10000') {
    status = fundChange === 'Y' ? 'succeeded' : 'pending';
  } else if (code === '40004') {
    status = 'failed';
  }

  db.prepare(
    'UPDATE alipay_refunds SET trade_no = COALESCE(NULLIF(?, \'\'), trade_no), status = ?, updated_at = ? WHERE out_request_no = ?',
  ).run(returnedTradeNo, status, Date.now(), outRequestNo);

  return {
    ok: code === '10000',
    code,
    subCode: raw?.sub_code ?? raw?.subCode,
    subMsg: raw?.sub_msg ?? raw?.subMsg,
    outTradeNo,
    tradeNo: returnedTradeNo,
    outRequestNo,
    refundAmountFen,
    fundChange,
    status,
  };
}

export async function queryAlipayRefund(
  params: { outTradeNo?: string; tradeNo?: string; outRequestNo: string },
  client?: AlipayClientLike,
): Promise<{
  ok: boolean;
  code: string;
  subCode?: string;
  subMsg?: string;
  refundStatus: string;
  succeeded: boolean;
  outTradeNo: string;
  tradeNo: string;
  outRequestNo: string;
  refundAmountFen: number | null;
}> {
  const outTradeNo = params.outTradeNo?.trim() || '';
  const tradeNo = params.tradeNo?.trim() || '';
  const outRequestNo = params.outRequestNo.trim();
  if (!outRequestNo || (!outTradeNo && !tradeNo)) {
    throw new Error('缺少 outRequestNo 或订单号');
  }

  const sdk = client ?? createAlipaySdkClient(getAlipayConfig());
  const bizContent: Record<string, unknown> = {
    ...(tradeNo ? { trade_no: tradeNo } : { out_trade_no: outTradeNo }),
    out_request_no: outRequestNo,
  };

  const raw = await sdk.exec('alipay.trade.fastpay.refund.query', { bizContent });
  const code = String(raw?.code || '');
  const refundStatus = String(raw?.refund_status ?? raw?.refundStatus ?? '');
  const succeeded = code === '10000' && refundStatus === 'REFUND_SUCCESS';

  if (succeeded) {
    db.prepare(
      'UPDATE alipay_refunds SET status = \'succeeded\', updated_at = ? WHERE out_request_no = ?',
    ).run(Date.now(), outRequestNo);
  }

  return {
    ok: code === '10000',
    code,
    subCode: raw?.sub_code ?? raw?.subCode,
    subMsg: raw?.sub_msg ?? raw?.subMsg,
    refundStatus,
    succeeded,
    outTradeNo: String(raw?.out_trade_no ?? raw?.outTradeNo ?? outTradeNo),
    tradeNo: String(raw?.trade_no ?? raw?.tradeNo ?? tradeNo),
    outRequestNo: String(raw?.out_request_no ?? raw?.outRequestNo ?? outRequestNo),
    refundAmountFen: yuanStringToFen(raw?.refund_amount ?? raw?.refundAmount),
  };
}

function expectedSellerMatches(
  config: AlipayRuntimeConfig,
  sellerId: string | undefined,
  sellerEmail: string | undefined,
): boolean {
  if (!config.sellerId && !config.sellerEmail) return true;
  return Boolean(
    (config.sellerId && sellerId === config.sellerId)
    || (config.sellerEmail && sellerEmail === config.sellerEmail),
  );
}

export function processAlipayNotification(
  params: Record<string, string>,
  options?: { config?: AlipayRuntimeConfig; client?: AlipayClientLike },
): { ok: boolean; responseText: 'success' | 'fail'; reason?: string; fulfilled?: boolean } {
  const notifyId = params.notify_id?.trim() || '';
  const appId = params.app_id?.trim() || '';
  const outTradeNo = params.out_trade_no?.trim() || '';
  const tradeStatus = params.trade_status?.trim() || '';
  const tradeNo = params.trade_no?.trim() || '';

  if (!notifyId || !appId || !outTradeNo || !params.sign) {
    return { ok: false, responseText: 'fail', reason: 'missing_required_params' };
  }

  let config: AlipayRuntimeConfig;
  try {
    config = options?.config ?? getAlipayConfig();
  } catch {
    return { ok: false, responseText: 'fail', reason: 'config_unavailable' };
  }

  if (appId !== config.appId) {
    return { ok: false, responseText: 'fail', reason: 'app_id_mismatch' };
  }

  const sdk = options?.client ?? createAlipaySdkClient(config);
  let signValid = false;
  try {
    signValid = Boolean(sdk.checkNotifySignV2(params));
  } catch {
    signValid = false;
  }
  if (!signValid) {
    return { ok: false, responseText: 'fail', reason: 'invalid_signature' };
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order || order.outTradeNo !== outTradeNo) {
    return { ok: false, responseText: 'fail', reason: 'order_not_found' };
  }

  const notifiedFen = yuanStringToFen(params.total_amount);
  if (notifiedFen === null || notifiedFen !== order.amountFen) {
    return { ok: false, responseText: 'fail', reason: 'amount_mismatch' };
  }

  if (!expectedSellerMatches(config, params.seller_id, params.seller_email)) {
    return { ok: false, responseText: 'fail', reason: 'seller_mismatch' };
  }

  const isRefundOrSubEvent = Boolean(params.out_biz_no || params.gmt_refund || params.refund_fee);
  const eventType = isRefundOrSubEvent ? 'refund_or_biz_event' : (params.notify_type || 'trade_status_sync');

  const inserted = db
    .prepare(`
      INSERT OR IGNORE INTO alipay_notify_events (
        notify_id, out_trade_no, trade_no, trade_status, event_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(notifyId, outTradeNo, tradeNo, tradeStatus, eventType, Date.now());

  if (inserted.changes === 0) {
    return { ok: true, responseText: 'success', reason: 'duplicate_notify', fulfilled: false };
  }

  if (!isRefundOrSubEvent && (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED')) {
    const res = fulfillBillingOrder(outTradeNo, tradeNo || null, `alipay_notify:${notifyId}`);
    return { ok: true, responseText: 'success', fulfilled: res.fulfilled };
  }

  if (!isRefundOrSubEvent && tradeStatus === 'TRADE_CLOSED') {
    db.prepare(
      "UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE out_trade_no = ? AND status IN ('pending', 'submitted')",
    ).run(Date.now(), outTradeNo);
  }

  return { ok: true, responseText: 'success', fulfilled: false };
}
