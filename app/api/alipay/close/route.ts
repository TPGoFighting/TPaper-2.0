import { NextResponse } from 'next/server';
import { isAdminUser } from '../../../../lib/admin';
import { closeAlipayTrade, isAlipayConfigured, syncAlipayOrderStatus } from '../../../../lib/alipay';
import { auth } from '../../../../lib/auth';
import { getBillingOrderByOutTradeNo } from '../../../../lib/billing';
import { db } from '../../../../lib/db';

export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }
  if (!isAlipayConfigured()) {
    return NextResponse.json({ success: false, error: '支付宝配置未就绪' }, { status: 503 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const outTradeNo = typeof body?.outTradeNo === 'string'
    ? body.outTradeNo.trim()
    : typeof body?.out_trade_no === 'string' ? body.out_trade_no.trim() : '';

  if (!outTradeNo) {
    return NextResponse.json({ success: false, error: '缺少订单号' }, { status: 400 });
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return NextResponse.json({ success: false, error: '订单不存在' }, { status: 404 });
  }
  if (order.userId !== session.user.id && !isAdminUser(session.user)) {
    return NextResponse.json({ success: false, error: '无权操作此订单' }, { status: 403 });
  }
  if (order.provider !== 'alipay_web') {
    return NextResponse.json({ success: false, error: '仅支持关闭支付宝网页支付订单' }, { status: 400 });
  }
  if (order.status === 'paid') {
    return NextResponse.json({ success: false, error: '已支付订单不可关闭' }, { status: 409 });
  }

  // Verify with Alipay before closing in case payment just completed
  const synced = await syncAlipayOrderStatus(outTradeNo, { forceQuery: true });
  if (synced.order?.status === 'paid') {
    return NextResponse.json({ success: false, error: '订单已支付完成，无需关闭', order: synced.order }, { status: 409 });
  }

  try {
    const closeRes = await closeAlipayTrade({ outTradeNo });
    if (closeRes.ok || closeRes.subCode === 'ACQ.TRADE_NOT_EXIST') {
      db.prepare(
        "UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE out_trade_no = ? AND status = 'pending'",
      ).run(Date.now(), outTradeNo);
    }
    return NextResponse.json({
      success: closeRes.ok || closeRes.subCode === 'ACQ.TRADE_NOT_EXIST',
      close: closeRes,
      order: getBillingOrderByOutTradeNo(outTradeNo),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : '关闭交易失败' },
      { status: 502 },
    );
  }
}
