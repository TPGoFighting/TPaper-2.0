import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import { isAlipayConfigured, refundAlipayTrade, yuanStringToFen } from '../../../../lib/alipay';

export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  if (!isAlipayConfigured()) {
    return NextResponse.json({ success: false, error: '支付宝配置未就绪' }, { status: 503 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const outTradeNo = typeof body?.outTradeNo === 'string'
    ? body.outTradeNo.trim()
    : typeof body?.out_trade_no === 'string' ? body.out_trade_no.trim() : '';
  const tradeNo = typeof body?.tradeNo === 'string'
    ? body.tradeNo.trim()
    : typeof body?.trade_no === 'string' ? body.trade_no.trim() : undefined;
  const outRequestNo = typeof body?.outRequestNo === 'string'
    ? body.outRequestNo.trim()
    : typeof body?.out_request_no === 'string' ? body.out_request_no.trim() : undefined;
  const refundReason = typeof body?.refundReason === 'string'
    ? body.refundReason.trim()
    : typeof body?.refund_reason === 'string' ? body.refund_reason.trim() : undefined;

  let refundAmountFen: number | null = null;
  if (typeof body?.refundAmountFen === 'number' && Number.isInteger(body.refundAmountFen)) {
    refundAmountFen = body.refundAmountFen;
  } else if (body?.refundAmount !== undefined || body?.refund_amount !== undefined) {
    refundAmountFen = yuanStringToFen(body?.refundAmount ?? body?.refund_amount);
  }

  if (!outTradeNo || !refundAmountFen || refundAmountFen <= 0) {
    return NextResponse.json({ success: false, error: '退款参数无效' }, { status: 400 });
  }

  try {
    const result = await refundAlipayTrade({
      outTradeNo,
      tradeNo,
      refundAmountFen,
      outRequestNo,
      refundReason,
    });

    recordAdminAudit(guard.user, 'alipay.refund', outTradeNo, JSON.stringify({
      outRequestNo: result.outRequestNo,
      refundAmountFen,
      status: result.status,
      code: result.code,
    }));

    return NextResponse.json({ success: result.ok, refund: result }, {
      status: result.ok ? 200 : 400,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : '退款失败' },
      { status: 400 },
    );
  }
}
