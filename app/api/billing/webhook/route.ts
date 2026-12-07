import { NextResponse } from 'next/server';
import { fulfillBillingOrder, getBillingOrderByOutTradeNo, verifyTpPayWebhook } from '../../../../lib/billing';

export async function POST(req: Request) {
  const rawBody = await req.text();
  const sig = verifyTpPayWebhook(rawBody, req.headers);
  if (!sig.ok) {
    return NextResponse.json({ ok: false, error: sig.error }, { status: sig.status });
  }

  let payload: {
    eventId?: string;
    eventType?: string;
    outTradeNo?: string;
    amountFen?: number;
    transactionId?: string | null;
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return NextResponse.json({ ok: false, error: 'Malformed JSON body' }, { status: 400 });
  }

  if (payload.eventType !== 'order.paid') {
    return NextResponse.json({ ok: true, ignored: true });
  }
  if (!payload.outTradeNo) {
    return NextResponse.json({ ok: false, error: 'Missing outTradeNo' }, { status: 400 });
  }

  const order = getBillingOrderByOutTradeNo(payload.outTradeNo);
  if (!order) {
    return NextResponse.json({ ok: false, error: 'Order not found' }, { status: 404 });
  }
  if (typeof payload.amountFen !== 'number' || payload.amountFen !== order.amountFen) {
    return NextResponse.json({ ok: false, error: 'Amount mismatch' }, { status: 400 });
  }

  const result = fulfillBillingOrder(
    order.outTradeNo,
    payload.transactionId ?? null,
    payload.eventId ? `webhook:${payload.eventId}` : undefined,
  );
  return NextResponse.json({ ok: true, fulfilled: result.fulfilled });
}
