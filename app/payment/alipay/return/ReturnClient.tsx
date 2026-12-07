'use client';

import Link from 'next/link';
import { Check, Clock, RefreshCw, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

type VerifyState =
  | { kind: 'neutral' }
  | { kind: 'checking'; outTradeNo: string }
  | { kind: 'paid'; outTradeNo: string; title: string; amountFen: number }
  | { kind: 'pending'; outTradeNo: string; title: string; amountFen: number }
  | { kind: 'closed'; outTradeNo: string; title: string }
  | { kind: 'unauthenticated'; outTradeNo: string }
  | { kind: 'error'; outTradeNo: string; message: string };

function formatFen(fen: number): string {
  return (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2);
}

export function AlipayReturnClient({
  outTradeNo,
  tradeNo,
}: {
  outTradeNo: string;
  tradeNo: string;
}) {
  const [state, setState] = useState<VerifyState>(() =>
    outTradeNo ? { kind: 'checking', outTradeNo } : { kind: 'neutral' },
  );

  const verifyOrder = useCallback(async () => {
    if (!outTradeNo) {
      setState({ kind: 'neutral' });
      return;
    }

    setState({ kind: 'checking', outTradeNo });
    try {
      const qs = new URLSearchParams({ outTradeNo });
      if (tradeNo) qs.set('tradeNo', tradeNo);

      const res = await fetch(`/api/alipay/query?${qs.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
      });

      if (res.status === 401) {
        setState({ kind: 'unauthenticated', outTradeNo });
        return;
      }

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setState({
          kind: 'error',
          outTradeNo,
          message: json?.error || '未能确认订单状态',
        });
        return;
      }

      const title = json.order?.title || '会员通票 / 点数';
      const amountFen = typeof json.order?.amountFen === 'number' ? json.order.amountFen : 0;

      if (json.status === 'paid') {
        setState({ kind: 'paid', outTradeNo, title, amountFen });
      } else if (json.status === 'closed') {
        setState({ kind: 'closed', outTradeNo, title });
      } else {
        setState({ kind: 'pending', outTradeNo, title, amountFen });
      }
    } catch {
      setState({
        kind: 'error',
        outTradeNo,
        message: '查询网络异常，请稍后重试',
      });
    }
  }, [outTradeNo, tradeNo]);

  useEffect(() => {
    if (!outTradeNo) return;
    void verifyOrder();
  }, [outTradeNo, verifyOrder]);

  return (
    <main className="mx-auto flex max-w-xl flex-col items-center px-4 py-16 text-center">
      <div className="w-full rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        {state.kind === 'neutral' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              <Clock className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">支付宝支付回跳页</h1>
            <p className="mt-2 text-sm text-slate-500">未检测到订单参数，请返回套餐页查看订单或发起支付。</p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/pricing" className="btn-primary px-5 py-2.5 text-sm">返回套餐页</Link>
              <Link href="/" className="btn-secondary px-5 py-2.5 text-sm">回到首页</Link>
            </div>
          </>
        ) : state.kind === 'checking' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-blue-50 text-blue-600">
              <RefreshCw className="size-6 animate-spin" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">正在确认支付结果</h1>
            <p className="mt-2 font-mono text-xs text-slate-500">{state.outTradeNo}</p>
          </>
        ) : state.kind === 'paid' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <Check className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">已到账</h1>
            <p className="mt-1 text-sm text-slate-600">{state.title} · ¥{formatFen(state.amountFen)}</p>
            <p className="mt-2 font-mono text-xs text-slate-400">{state.outTradeNo}</p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/" className="btn-primary px-5 py-2.5 text-sm">开始使用</Link>
              <Link href="/pricing" className="btn-secondary px-5 py-2.5 text-sm">查看订单</Link>
            </div>
          </>
        ) : state.kind === 'closed' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              <XCircle className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">交易已关闭</h1>
            <p className="mt-1 text-sm text-slate-500">{state.title}</p>
            <p className="mt-2 font-mono text-xs text-slate-400">{state.outTradeNo}</p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href="/pricing" className="btn-primary px-5 py-2.5 text-sm">重新下单</Link>
            </div>
          </>
        ) : state.kind === 'unauthenticated' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-amber-100 text-amber-700">
              <Clock className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">请先登录后核验订单</h1>
            <p className="mt-2 font-mono text-xs text-slate-500">{state.outTradeNo}</p>
            <div className="mt-6 flex justify-center gap-3">
              <Link href={`/login?next=${encodeURIComponent(`/payment/alipay/return?out_trade_no=${state.outTradeNo}`)}`} className="btn-primary px-5 py-2.5 text-sm">
                登录账号
              </Link>
            </div>
          </>
        ) : state.kind === 'pending' ? (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-blue-50 text-blue-600">
              <Clock className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">待确认支付结果</h1>
            <p className="mt-1 text-sm text-slate-600">{state.title} · ¥{formatFen(state.amountFen)}</p>
            <p className="mt-2 font-mono text-xs text-slate-400">{state.outTradeNo}</p>
            <div className="mt-6 flex justify-center gap-3">
              <button type="button" onClick={() => void verifyOrder()} className="btn-primary px-5 py-2.5 text-sm">
                刷新查询
              </button>
              <Link href="/pricing" className="btn-secondary px-5 py-2.5 text-sm">返回套餐页</Link>
            </div>
          </>
        ) : (
          <>
            <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-red-100 text-red-700">
              <XCircle className="size-6" />
            </div>
            <h1 className="font-display text-xl font-bold text-slate-900">订单状态暂未确认</h1>
            <p className="mt-1 text-sm text-slate-500">{state.message}</p>
            <div className="mt-6 flex justify-center gap-3">
              <button type="button" onClick={() => void verifyOrder()} className="btn-primary px-5 py-2.5 text-sm">
                重试查询
              </button>
              <Link href="/pricing" className="btn-secondary px-5 py-2.5 text-sm">返回套餐页</Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
