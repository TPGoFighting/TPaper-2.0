import { processAlipayNotification } from '../../../../lib/alipay';

export async function POST(req: Request) {
  let rawBody = '';
  try {
    rawBody = await req.text();
  } catch {
    return new Response('fail', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  if (!rawBody.trim()) {
    return new Response('fail', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const search = new URLSearchParams(rawBody);
  const params: Record<string, string> = {};
  for (const [key, value] of search.entries()) {
    params[key] = value;
  }

  try {
    const result = processAlipayNotification(params);
    if (!result.ok) {
      const { sign: _omittedSign, ...safeParams } = params;
      console.warn('[alipay-notify] rejected:', result.reason, {
        out_trade_no: safeParams.out_trade_no,
        notify_id: safeParams.notify_id,
        trade_status: safeParams.trade_status,
      });
    }
    return new Response(result.responseText, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  } catch {
    return new Response('fail', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}
