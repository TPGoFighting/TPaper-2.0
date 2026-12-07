import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  createAlipayPagePayForm,
  createAlipayPayFormUrl,
  generateAlipayOutTradeNo,
  isAlipayConfigured,
  resolveAlipayNotifyUrl,
  resolveAlipayReturnUrl,
} from '../../../../lib/alipay';
import { auth } from '../../../../lib/auth';
import {
  getBillingSku,
  isTpPayConfigured,
  tpPayRequest,
  type PaymentProviderId,
} from '../../../../lib/billing';
import { db } from '../../../../lib/db';

const ALLOWED_PROVIDERS = new Set<PaymentProviderId>(['alipay_web', 'douyin', 'wechat_manual', 'alipay_manual']);

interface GatewayOrderPayload {
  outTradeNo: string;
  status: string;
  qrDataUrl?: string | null;
  qrImageUrl?: string | null;
  codeUrl?: string | null;
  timeExpire: number;
}

export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const orders = db
    .prepare<[string], Record<string, unknown>>(`
      SELECT id, out_trade_no AS outTradeNo, sku_code AS skuCode, title,
        amount_fen AS amountFen, provider, status, grant_days AS grantDays,
        grant_credits AS grantCredits, grant_tier AS grantTier,
        payer_note AS payerNote, time_expire AS timeExpire,
        paid_at AS paidAt, created_at AS createdAt
      FROM billing_orders
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT 20
    `)
    .all(session.user.id);

  return NextResponse.json({ success: true, orders }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as { skuCode?: unknown; provider?: unknown } | null;
  const skuCode = typeof body?.skuCode === 'string' ? body.skuCode.trim() : '';
  const provider = typeof body?.provider === 'string' ? (body.provider.trim() as PaymentProviderId) : ('' as PaymentProviderId);

  const sku = getBillingSku(skuCode);
  if (!sku) {
    return NextResponse.json({ success: false, error: '无效的商品套餐' }, { status: 400 });
  }
  if (!ALLOWED_PROVIDERS.has(provider)) {
    return NextResponse.json({ success: false, error: '不支持的支付方式' }, { status: 400 });
  }

  const orderId = randomUUID();
  const now = Date.now();

  if (provider === 'alipay_web') {
    if (!isAlipayConfigured()) {
      return NextResponse.json({ success: false, error: '支付宝网页支付暂未配置' }, { status: 503 });
    }
    const outTradeNo = generateAlipayOutTradeNo();
    const timeExpire = now + 1800 * 1000;
    const { formHtml } = createAlipayPagePayForm({
      outTradeNo,
      totalAmountFen: sku.amountFen,
      subject: `TransPaper ${sku.title}`,
      returnUrl: resolveAlipayReturnUrl(req),
      notifyUrl: resolveAlipayNotifyUrl(),
    });

    db.prepare(`
      INSERT INTO billing_orders (
        id, out_trade_no, user_id, sku_code, title, amount_fen, provider,
        status, grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId,
      outTradeNo,
      session.user.id,
      sku.code,
      sku.title,
      sku.amountFen,
      provider,
      'pending',
      sku.grantDays,
      sku.grantCredits,
      sku.grantTier,
      timeExpire,
      now,
      now,
    );

    return NextResponse.json({
      success: true,
      order: {
        id: orderId,
        outTradeNo,
        skuCode: sku.code,
        title: sku.title,
        amountFen: sku.amountFen,
        provider,
        status: 'pending',
        grantDays: sku.grantDays,
        grantCredits: sku.grantCredits,
        grantTier: sku.grantTier,
        payerNote: '',
        payUrl: createAlipayPayFormUrl(outTradeNo),
        paymentHtml: formHtml,
        timeExpire,
        createdAt: now,
      },
    });
  }

  if (!isTpPayConfigured()) {
    return NextResponse.json({ success: false, error: '收银服务暂未配置' }, { status: 503 });
  }
  const gw = await tpPayRequest<{ ok?: boolean; error?: string; order?: GatewayOrderPayload }>(
    'POST',
    '/api/v1/orders',
    {
      externalOrderId: orderId,
      userId: session.user.id,
      skuCode: sku.code,
      title: `TransPaper ${sku.title}`,
      amountFen: sku.amountFen,
      provider,
      expiresInSeconds: 1800,
    },
  );

  if (!gw.ok || !gw.data.ok || !gw.data.order) {
    return NextResponse.json(
      { success: false, error: gw.data.error || '创建支付订单失败，请稍后重试' },
      { status: gw.status >= 400 ? gw.status : 502 },
    );
  }

  const gwOrder = gw.data.order;
  db.prepare(`
    INSERT INTO billing_orders (
      id, out_trade_no, user_id, sku_code, title, amount_fen, provider,
      status, grant_days, grant_credits, grant_tier, time_expire, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    orderId,
    gwOrder.outTradeNo,
    session.user.id,
    sku.code,
    sku.title,
    sku.amountFen,
    provider,
    gwOrder.status || 'pending',
    sku.grantDays,
    sku.grantCredits,
    sku.grantTier,
    gwOrder.timeExpire || now + 1800 * 1000,
    now,
    now,
  );

  return NextResponse.json({
    success: true,
    order: {
      id: orderId,
      outTradeNo: gwOrder.outTradeNo,
      skuCode: sku.code,
      title: sku.title,
      amountFen: sku.amountFen,
      provider,
      status: gwOrder.status || 'pending',
      grantDays: sku.grantDays,
      grantCredits: sku.grantCredits,
      grantTier: sku.grantTier,
      payerNote: '',
      qrDataUrl: gwOrder.qrDataUrl ?? null,
      qrImageUrl: gwOrder.qrImageUrl ?? null,
      codeUrl: gwOrder.codeUrl ?? null,
      timeExpire: gwOrder.timeExpire,
      createdAt: now,
    },
  });
}
