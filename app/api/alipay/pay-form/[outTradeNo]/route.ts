import { isAdminUser } from '../../../../../lib/admin';
import {
  createAlipayPagePayForm,
  isAlipayConfigured,
  resolveAlipayNotifyUrl,
  resolveAlipayReturnUrl,
  verifyAlipayPayFormToken,
} from '../../../../../lib/alipay';
import { auth } from '../../../../../lib/auth';
import { getBillingOrderByOutTradeNo } from '../../../../../lib/billing';

export async function GET(
  req: Request,
  context: { params: Promise<{ outTradeNo: string }> },
) {
  const { outTradeNo } = await context.params;
  const url = new URL(req.url);
  const hasSignedToken = verifyAlipayPayFormToken(
    outTradeNo,
    url.searchParams.get('exp'),
    url.searchParams.get('sig'),
  );

  const session = hasSignedToken
    ? null
    : await auth.api.getSession({ headers: req.headers });

  if (!hasSignedToken && !session) {
    return new Response('请先登录', { status: 401, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (!isAlipayConfigured()) {
    return new Response('支付宝配置未就绪', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const order = getBillingOrderByOutTradeNo(outTradeNo);
  if (!order) {
    return new Response('订单不存在', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (!hasSignedToken && session && order.userId !== session.user.id && !isAdminUser(session.user)) {
    return new Response('无权访问此订单', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (order.provider !== 'alipay_web') {
    return new Response('订单支付方式不匹配', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (order.status !== 'pending') {
    return new Response('当前订单状态不可发起支付', { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }

  const { formHtml } = createAlipayPagePayForm({
    outTradeNo: order.outTradeNo,
    totalAmountFen: order.amountFen,
    subject: `TransPaper ${order.title}`,
    returnUrl: resolveAlipayReturnUrl(req),
    notifyUrl: resolveAlipayNotifyUrl(),
  });

  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" /><title>正在前往支付宝收银台</title></head><body>${formHtml}</body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}
