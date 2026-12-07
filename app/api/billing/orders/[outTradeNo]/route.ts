import { NextResponse } from 'next/server';
import { isAdminUser } from '../../../../../lib/admin';
import { isAlipayConfigured, syncAlipayOrderStatus } from '../../../../../lib/alipay';
import { auth } from '../../../../../lib/auth';
import {
  fulfillBillingOrder,
  getBillingOrderByOutTradeNo,
  isTpPayConfigured,
  tpPayRequest,
} from '../../../../../lib/billing';
import { db } from '../../../../../lib/db';

interface GatewayOrderPayload {
  status: string;
  qrDataUrl?: string | null;
  qrImageUrl?: string | null;
  codeUrl?: string | null;
  transactionId?: string | null;
  payerNote?: string;
  timeExpire?: number;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ outTradeNo: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const { outTradeNo } = await context.params;
  let order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return NextResponse.json({ success: false, error: '订单不存在' }, { status: 404 });
  }
  if (order.userId !== session.user.id && !isAdminUser(session.user)) {
    return NextResponse.json({ success: false, error: '无权查看此订单' }, { status: 403 });
  }

  let qrDataUrl: string | null = null;
  let qrImageUrl: string | null = null;
  let codeUrl: string | null = null;

  if (order.provider === 'alipay_web' && order.status === 'pending' && isAlipayConfigured()) {
    const synced = await syncAlipayOrderStatus(outTradeNo, { forceQuery: true }).catch(() => null);
    if (synced?.order) order = synced.order;
  } else if ((order.status === 'pending' || order.status === 'submitted') && isTpPayConfigured()) {
    const gw = await tpPayRequest<{ ok?: boolean; order?: GatewayOrderPayload }>(
      'GET',
      `/api/v1/orders/${encodeURIComponent(outTradeNo)}`,
    ).catch(() => null);

    const gwOrder = gw?.ok && gw.data.ok ? gw.data.order : undefined;
    if (gwOrder) {
      qrDataUrl = gwOrder.qrDataUrl ?? null;
      qrImageUrl = gwOrder.qrImageUrl ?? null;
      codeUrl = gwOrder.codeUrl ?? null;

      if (gwOrder.status === 'paid') {
        const fulfilled = fulfillBillingOrder(outTradeNo, gwOrder.transactionId ?? null, 'gateway_poll');
        if (fulfilled.order) order = fulfilled.order;
      } else if (gwOrder.status === 'expired' || gwOrder.status === 'rejected') {
        db.prepare(
          "UPDATE billing_orders SET status = ?, updated_at = ? WHERE out_trade_no = ? AND status IN ('pending', 'submitted')",
        ).run(gwOrder.status, Date.now(), outTradeNo);
        order = getBillingOrderByOutTradeNo(outTradeNo) ?? order;
      }
    }
  }

  return NextResponse.json(
    {
      success: true,
      order: {
        ...order,
        qrDataUrl,
        qrImageUrl,
        codeUrl,
      },
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
