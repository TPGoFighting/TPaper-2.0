import { NextResponse } from 'next/server';
import { requireAdmin } from '../../../../lib/admin';
import { isAlipayConfigured, queryAlipayRefund } from '../../../../lib/alipay';

async function handleRefundQuery(req: Request, outTradeNo: string, tradeNo: string, outRequestNo: string) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  if (!isAlipayConfigured()) {
    return NextResponse.json({ success: false, error: '支付宝配置未就绪' }, { status: 503 });
  }
  if (!outRequestNo.trim() || (!outTradeNo.trim() && !tradeNo.trim())) {
    return NextResponse.json({ success: false, error: '缺少退款查询参数' }, { status: 400 });
  }

  try {
    const result = await queryAlipayRefund({ outTradeNo, tradeNo, outRequestNo });
    return NextResponse.json({ success: result.ok, refund: result }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : '退款查询失败' },
      { status: 400 },
    );
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const outTradeNo = url.searchParams.get('outTradeNo') || url.searchParams.get('out_trade_no') || '';
  const tradeNo = url.searchParams.get('tradeNo') || url.searchParams.get('trade_no') || '';
  const outRequestNo = url.searchParams.get('outRequestNo') || url.searchParams.get('out_request_no') || '';
  return handleRefundQuery(req, outTradeNo, tradeNo, outRequestNo);
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const outTradeNo = typeof body?.outTradeNo === 'string'
    ? body.outTradeNo
    : typeof body?.out_trade_no === 'string' ? body.out_trade_no : '';
  const tradeNo = typeof body?.tradeNo === 'string'
    ? body.tradeNo
    : typeof body?.trade_no === 'string' ? body.trade_no : '';
  const outRequestNo = typeof body?.outRequestNo === 'string'
    ? body.outRequestNo
    : typeof body?.out_request_no === 'string' ? body.out_request_no : '';
  return handleRefundQuery(req, outTradeNo, tradeNo, outRequestNo);
}
