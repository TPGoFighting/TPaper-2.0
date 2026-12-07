import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import {
  fulfillBillingOrder,
  getBillingOrderByOutTradeNo,
  isTpPayConfigured,
  tpPayRequest,
} from '../../../../lib/billing';
import { db } from '../../../../lib/db';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const url = new URL(req.url);
  const status = url.searchParams.get('status')?.trim() || '';
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 80));

  const sql = `
    SELECT o.id, o.out_trade_no AS outTradeNo, o.user_id AS userId,
      u.name AS userName, u.email AS userEmail,
      o.sku_code AS skuCode, o.title, o.amount_fen AS amountFen,
      o.provider, o.status, o.grant_days AS grantDays,
      o.grant_credits AS grantCredits, o.grant_tier AS grantTier,
      o.payer_note AS payerNote, o.transaction_id AS transactionId,
      o.time_expire AS timeExpire, o.paid_at AS paidAt,
      o.created_at AS createdAt, o.updated_at AS updatedAt
    FROM billing_orders o
    LEFT JOIN user u ON u.id = o.user_id
    ${status ? 'WHERE o.status = ?' : ''}
    ORDER BY o.created_at DESC
    LIMIT ?
  `;
  const orders = status
    ? db.prepare<[string, number], Record<string, unknown>>(sql).all(status, limit)
    : db.prepare<[number], Record<string, unknown>>(sql).all(limit);

  return NextResponse.json({ success: true, orders }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const body = (await req.json().catch(() => null)) as {
    outTradeNo?: unknown;
    action?: unknown;
    note?: unknown;
  } | null;

  const outTradeNo = typeof body?.outTradeNo === 'string' ? body.outTradeNo.trim() : '';
  const action = body?.action === 'approve' || body?.action === 'reject' ? body.action : null;
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 120) : '';

  if (!outTradeNo || !action) {
    return NextResponse.json({ success: false, error: '参数错误' }, { status: 400 });
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return NextResponse.json({ success: false, error: '订单不存在' }, { status: 404 });
  }

  if (isTpPayConfigured()) {
    const gw = await tpPayRequest<{ ok?: boolean; error?: string }>(
      'POST',
      `/api/v1/admin/orders/${encodeURIComponent(outTradeNo)}/${action}`,
      { note },
    ).catch((err) => ({
      ok: false,
      status: 502,
      data: { error: err instanceof Error ? err.message : '网关调用失败' },
    }));
    if (!gw.ok) {
      return NextResponse.json(
        { success: false, error: gw.data.error || '收银台订单操作失败' },
        { status: gw.status >= 400 ? gw.status : 502 },
      );
    }
  }

  if (action === 'approve') {
    const res = fulfillBillingOrder(outTradeNo, note || 'admin_approved', `admin:${guard.user.id}`);
    recordAdminAudit(guard.user, 'order.approve', 'billing_order', outTradeNo, {
      userId: order.userId,
      skuCode: order.skuCode,
      fulfilled: res.fulfilled,
    });
    return NextResponse.json({ success: true, fulfilled: res.fulfilled, order: res.order });
  }

  db.prepare(
    "UPDATE billing_orders SET status = 'rejected', updated_at = ? WHERE out_trade_no = ? AND status IN ('pending', 'submitted')",
  ).run(Date.now(), outTradeNo);
  recordAdminAudit(guard.user, 'order.reject', 'billing_order', outTradeNo, { note });
  return NextResponse.json({ success: true, order: getBillingOrderByOutTradeNo(outTradeNo) });
}
