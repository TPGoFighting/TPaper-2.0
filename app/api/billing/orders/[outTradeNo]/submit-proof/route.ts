import { NextResponse } from 'next/server';
import { auth } from '../../../../../../lib/auth';
import { getBillingOrderByOutTradeNo, isTpPayConfigured, tpPayRequest } from '../../../../../../lib/billing';
import { db } from '../../../../../../lib/db';

export async function POST(
  req: Request,
  context: { params: Promise<{ outTradeNo: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const { outTradeNo } = await context.params;
  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return NextResponse.json({ success: false, error: '订单不存在' }, { status: 404 });
  }
  if (order.userId !== session.user.id) {
    return NextResponse.json({ success: false, error: '无权操作此订单' }, { status: 403 });
  }
  if (order.provider !== 'wechat_manual' && order.provider !== 'alipay_manual') {
    return NextResponse.json({ success: false, error: '当前支付方式无需提交手工核验凭证' }, { status: 400 });
  }
  if (order.status === 'paid' || order.status === 'rejected' || order.status === 'expired') {
    return NextResponse.json({ success: false, error: '当前订单状态不可提交凭证' }, { status: 409 });
  }

  const body = (await req.json().catch(() => null)) as { payerNote?: unknown } | null;
  const payerNote = typeof body?.payerNote === 'string' ? body.payerNote.trim().slice(0, 120) : '';
  if (!payerNote) {
    return NextResponse.json({ success: false, error: '请填写付款备注或转账单号后 4 位' }, { status: 400 });
  }

  if (isTpPayConfigured()) {
    const gw = await tpPayRequest<{ ok?: boolean; error?: string }>(
      'POST',
      `/api/v1/orders/${encodeURIComponent(outTradeNo)}/submit-proof`,
      { payerNote },
    );
    if (!gw.ok || !gw.data.ok) {
      return NextResponse.json(
        { success: false, error: gw.data.error || '提交核验失败，请稍后重试' },
        { status: gw.status >= 400 ? gw.status : 502 },
      );
    }
  }

  db.prepare(
    `UPDATE billing_orders
     SET status = 'submitted', payer_note = ?, updated_at = ?
     WHERE out_trade_no = ? AND status IN ('pending', 'submitted')`,
  ).run(payerNote, Date.now(), outTradeNo);

  return NextResponse.json({
    success: true,
    order: getBillingOrderByOutTradeNo(outTradeNo),
  });
}
