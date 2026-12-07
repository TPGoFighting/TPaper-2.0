import { NextResponse } from 'next/server';
import { isAdminUser } from '../../../../lib/admin';
import { isAlipayConfigured, syncAlipayOrderStatus } from '../../../../lib/alipay';
import { auth } from '../../../../lib/auth';
import { getBillingOrderByOutTradeNo } from '../../../../lib/billing';
import { db } from '../../../../lib/db';

function findOutTradeNo(outTradeNo: string, tradeNo: string): string {
  if (outTradeNo) return outTradeNo;
  if (!tradeNo) return '';
  const row = db
    .prepare<[string], { out_trade_no: string }>(
      'SELECT out_trade_no FROM billing_orders WHERE transaction_id = ? LIMIT 1',
    )
    .get(tradeNo);
  return row?.out_trade_no ?? '';
}

async function handleQuery(req: Request, outTradeNoInput: string, tradeNoInput: string) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }
  if (!isAlipayConfigured()) {
    return NextResponse.json({ success: false, error: '支付宝配置未就绪' }, { status: 503 });
  }

  const outTradeNo = findOutTradeNo(outTradeNoInput.trim(), tradeNoInput.trim());
  if (!outTradeNo) {
    return NextResponse.json({ success: false, error: '缺少订单号' }, { status: 400 });
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return NextResponse.json({ success: false, error: '订单不存在' }, { status: 404 });
  }
  if (order.userId !== session.user.id && !isAdminUser(session.user)) {
    return NextResponse.json({ success: false, error: '无权查询此订单' }, { status: 403 });
  }

  const { order: updatedOrder, query } = await syncAlipayOrderStatus(outTradeNo, {
    tradeNo: tradeNoInput.trim() || undefined,
    forceQuery: true,
  });

  const resolvedOrder = updatedOrder ?? order;
  const mappedStatus = resolvedOrder.status === 'paid'
    ? 'paid'
    : (query?.status ?? (resolvedOrder.status === 'expired' ? 'closed' : 'pending'));

  return NextResponse.json(
    {
      success: true,
      status: mappedStatus,
      tradeStatus: query?.rawTradeStatus || (resolvedOrder.status === 'paid' ? 'TRADE_SUCCESS' : ''),
      code: query?.code || '',
      subCode: query?.subCode || '',
      subMsg: query?.subMsg || '',
      order: resolvedOrder,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const outTradeNo = url.searchParams.get('outTradeNo') || url.searchParams.get('out_trade_no') || '';
  const tradeNo = url.searchParams.get('tradeNo') || url.searchParams.get('trade_no') || '';
  return handleQuery(req, outTradeNo, tradeNo);
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const outTradeNo = typeof body?.outTradeNo === 'string'
    ? body.outTradeNo
    : typeof body?.out_trade_no === 'string' ? body.out_trade_no : '';
  const tradeNo = typeof body?.tradeNo === 'string'
    ? body.tradeNo
    : typeof body?.trade_no === 'string' ? body.trade_no : '';
  return handleQuery(req, outTradeNo, tradeNo);
}
