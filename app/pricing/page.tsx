'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Copy, RefreshCw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Navbar } from '../../components/Navbar';

type ProviderId = 'alipay_web' | 'douyin' | 'wechat_manual' | 'alipay_manual';

interface SkuItem {
  code: string;
  kind: 'pass' | 'credits';
  title: string;
  priceCny: number;
  amountFen: number;
  grantDays: number;
  grantCredits: number;
  grantTier: string;
  badge?: string;
}

interface ProfileInfo {
  id: string;
  name: string;
  email: string;
  membershipTier: string;
  membershipExpiresAt: number | null;
  isPaidMember: boolean;
  credits: number;
  billingMode: string;
  freeRemaining?: { uploads: number; mocks: number };
}

interface OrderItem {
  id: string;
  outTradeNo: string;
  skuCode: string;
  title: string;
  amountFen: number;
  provider: ProviderId;
  status: 'pending' | 'submitted' | 'paid' | 'expired' | 'rejected';
  payerNote: string;
  qrDataUrl?: string | null;
  qrImageUrl?: string | null;
  codeUrl?: string | null;
  payUrl?: string | null;
  paymentHtml?: string | null;
  timeExpire: number;
  paidAt?: number | null;
  createdAt: number;
}

const PROVIDERS: Array<{ id: ProviderId; label: string; tag?: string }> = [
  { id: 'alipay_web', label: '支付宝', tag: '官方' },
  { id: 'douyin', label: '抖音支付', tag: '秒开' },
  { id: 'wechat_manual', label: '微信支付' },
  { id: 'alipay_manual', label: '支付宝' },
];

const STATUS_LABEL: Record<OrderItem['status'], string> = {
  pending: '待支付',
  submitted: '待核验',
  paid: '已到账',
  expired: '已过期',
  rejected: '已驳回',
};

function formatFen(fen: number): string {
  return (fen / 100).toFixed(fen % 100 === 0 ? 0 : 2);
}

function formatDaysLeft(expiresAt: number | null): string {
  if (!expiresAt) return '永久有效';
  const days = Math.max(1, Math.ceil((expiresAt - Date.now()) / 86_400_000));
  return `剩余 ${days} 天`;
}

export default function PricingPage() {
  const router = useRouter();
  const [skus, setSkus] = useState<SkuItem[]>([]);
  const [availability, setAvailability] = useState<Record<ProviderId, boolean>>({
    alipay_web: true,
    douyin: true,
    wechat_manual: true,
    alipay_manual: true,
  });
  const [selectedSku, setSelectedSku] = useState<string>('pass_30d');
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>('alipay_web');
  const [profile, setProfile] = useState<ProfileInfo | null | undefined>(undefined);
  const [orders, setOrders] = useState<OrderItem[]>([]);
  const [activeOrder, setActiveOrder] = useState<OrderItem | null>(null);
  const [payerNote, setPayerNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadAccountAndOrders = useCallback(async () => {
    const [pRes, oRes] = await Promise.all([
      fetch('/api/me/profile', { credentials: 'include', cache: 'no-store' }),
      fetch('/api/billing/orders', { credentials: 'include', cache: 'no-store' }),
    ]);
    if (pRes.status === 401) {
      setProfile(null);
      setOrders([]);
      return;
    }
    if (pRes.ok) {
      const pJson = await pRes.json();
      setProfile(pJson.profile ?? null);
    }
    if (oRes.ok) {
      const oJson = await oRes.json();
      setOrders(Array.isArray(oJson.orders) ? oJson.orders : []);
    }
  }, []);

  useEffect(() => {
    fetch('/api/billing/plans', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.skus) setSkus(d.skus);
        if (d?.providers) {
          setAvailability(d.providers);
          const list = d.providers.alipay_web
            ? PROVIDERS.filter((p) => p.id !== 'alipay_manual')
            : PROVIDERS.filter((p) => p.id !== 'alipay_web');
          const firstEnabled = list.find((p) => d.providers[p.id]);
          if (firstEnabled) setSelectedProvider(firstEnabled.id);
        }
      })
      .catch(() => {});
    void loadAccountAndOrders();
  }, [loadAccountAndOrders]);

  useEffect(() => {
    if (!activeOrder) return;
    if (activeOrder.status !== 'pending' && activeOrder.status !== 'submitted') return;

    const intervalMs = activeOrder.provider === 'douyin' || activeOrder.provider === 'alipay_web' ? 2500 : 5000;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/billing/orders/${encodeURIComponent(activeOrder.outTradeNo)}`, {
          credentials: 'include',
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!json.order) return;
        setActiveOrder(json.order);
        if (json.order.status === 'paid') {
          void loadAccountAndOrders();
        }
      } catch {}
    }, intervalMs);

    return () => clearInterval(timer);
  }, [activeOrder, loadAccountAndOrders]);

  async function handleCheckout() {
    setError('');
    if (profile === null) {
      router.push('/login?next=/pricing');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/billing/orders', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuCode: selectedSku, provider: selectedProvider }),
      });
      if (res.status === 401) {
        router.push('/login?next=/pricing');
        return;
      }
      const json = await res.json();
      if (!res.ok || !json.success || !json.order) {
        throw new Error(json.error || '下单失败，请稍后重试');
      }
      setActiveOrder(json.order);
      setPayerNote('');
      void loadAccountAndOrders();
      if (json.order.provider === 'alipay_web' && json.order.paymentHtml) {
        const container = document.createElement('div');
        container.innerHTML = json.order.paymentHtml;
        container.style.position = 'fixed';
        container.style.top = '0';
        container.style.left = '0';
        container.style.width = '100%';
        container.style.height = '100%';
        container.style.zIndex = '9999';
        container.style.background = 'white';
        document.body.appendChild(container);
        const form = container.querySelector('form');
        if (form) form.submit();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '下单失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitProof() {
    if (!activeOrder || !payerNote.trim()) {
      setError('请填写付款备注或转账单号后 4 位');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const res = await fetch(`/api/billing/orders/${encodeURIComponent(activeOrder.outTradeNo)}/submit-proof`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payerNote: payerNote.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.order) {
        throw new Error(json.error || '提交核验失败');
      }
      setActiveOrder({ ...activeOrder, ...json.order });
      void loadAccountAndOrders();
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交核验失败');
    } finally {
      setBusy(false);
    }
  }

  async function copyTradeNo(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  }

  const visibleProviders = availability.alipay_web
    ? PROVIDERS.filter((p) => p.id !== 'alipay_manual')
    : PROVIDERS.filter((p) => p.id !== 'alipay_web');

  const currentSku = skus.find((s) => s.code === selectedSku) ?? null;

  return (
    <div className="min-h-screen bg-slate-50 text-ink">
      <Navbar />
      <main className="mx-auto max-w-5xl px-4 py-10 md:px-6">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">通票与点数</h1>

          {profile ? (
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              <span className={`rounded-full px-3 py-1 ${profile.isPaidMember ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-700'}`}>
                {profile.isPaidMember
                  ? `${profile.membershipTier.toUpperCase()} · ${formatDaysLeft(profile.membershipExpiresAt)}`
                  : '免费版'}
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 tabular-nums">
                点数 {profile.credits}
              </span>
              {!profile.isPaidMember && profile.freeRemaining ? (
                <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-500 tabular-nums">
                  今日免费 {profile.freeRemaining.uploads}/{profile.freeRemaining.mocks}
                </span>
              ) : null}
            </div>
          ) : profile === null ? (
            <Link href="/login?next=/pricing" className="btn-secondary px-4 py-2 text-sm">登录账号</Link>
          ) : null}
        </div>

        <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr]">
          <section className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-2">
              {skus.map((sku) => {
                const active = sku.code === selectedSku;
                return (
                  <button
                    key={sku.code}
                    type="button"
                    onClick={() => setSelectedSku(sku.code)}
                    className={`flex flex-col justify-between rounded-2xl border p-5 text-left transition ${
                      active
                        ? 'border-blue-600 bg-white shadow-sm ring-2 ring-blue-100'
                        : 'border-slate-200 bg-white hover:border-blue-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base font-bold text-slate-900">{sku.title}</span>
                      {sku.badge ? (
                        <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                          {sku.badge}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-4 flex items-baseline justify-between">
                      <span className="font-display text-3xl font-bold text-slate-900 tabular-nums">
                        ¥{sku.priceCny}
                      </span>
                      <span className="text-xs font-medium text-slate-500">
                        {sku.grantDays > 0 ? `${sku.grantDays} 天无限` : `${sku.grantCredits} 次`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-3 text-sm font-semibold text-slate-900">支付方式</div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {visibleProviders.map((p) => {
                  const enabled = availability[p.id] !== false;
                  const active = selectedProvider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={!enabled}
                      onClick={() => setSelectedProvider(p.id)}
                      className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2.5 text-sm font-semibold transition disabled:opacity-40 ${
                        active
                          ? 'border-blue-600 bg-blue-50/70 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className="whitespace-nowrap">{p.label}</span>
                      {p.tag ? (
                        <span className="shrink-0 whitespace-nowrap rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                          {p.tag}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {error ? <p role="alert" className="mt-3 text-sm text-red-600">{error}</p> : null}

              <button
                type="button"
                disabled={busy || !currentSku}
                onClick={handleCheckout}
                className="btn-primary mt-5 w-full justify-center py-3 text-sm font-semibold disabled:opacity-50"
              >
                {busy
                  ? '正在创建订单…'
                  : currentSku
                    ? `立即支付 ¥${currentSku.priceCny}`
                    : '加载中…'}
              </button>
            </div>
          </section>

          <aside className="rounded-2xl border border-slate-200 bg-white p-6">
            {!activeOrder ? (
              <div className="flex h-full min-h-64 flex-col items-center justify-center text-center text-slate-400">
                <Sparkles className="mb-3 size-8 text-blue-500/70" />
                <p className="text-sm font-medium text-slate-600">
                  {selectedProvider === 'alipay_web'
                    ? '选择套餐后前往支付宝完成支付'
                    : '选择套餐与支付方式后生成收款码'}
                </p>
              </div>
            ) : activeOrder.status === 'paid' ? (
              <div className="flex h-full min-h-64 flex-col items-center justify-center text-center">
                <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                  <Check className="size-6" />
                </div>
                <p className="text-lg font-bold text-slate-900">已到账</p>
                <p className="mt-1 text-sm text-slate-500">{activeOrder.title}</p>
                <Link href="/" className="btn-primary mt-6 px-6 py-2.5 text-sm">开始转换试卷</Link>
              </div>
            ) : (
              <div className="flex flex-col items-center text-center">
                <div className="mb-2 flex w-full items-center justify-between text-xs font-semibold">
                  <span className="text-slate-500">{activeOrder.title}</span>
                  <span className={`rounded-full px-2.5 py-0.5 ${
                    activeOrder.status === 'submitted'
                      ? 'bg-amber-100 text-amber-800'
                      : activeOrder.status === 'expired' || activeOrder.status === 'rejected'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-blue-50 text-blue-700'
                  }`}>
                    {STATUS_LABEL[activeOrder.status]}
                  </span>
                </div>

                <div className="my-2 font-display text-3xl font-bold text-slate-900 tabular-nums">
                  ¥{formatFen(activeOrder.amountFen)}
                </div>

                {activeOrder.qrDataUrl || activeOrder.qrImageUrl ? (
                  <img
                    src={activeOrder.qrDataUrl || activeOrder.qrImageUrl || ''}
                    alt="收款二维码"
                    className="my-3 size-56 rounded-xl border border-slate-200 object-contain p-2"
                  />
                ) : null}

                <button
                  type="button"
                  onClick={() => void copyTradeNo(activeOrder.outTradeNo)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1 font-mono text-xs text-slate-600 hover:bg-slate-200"
                >
                  <span>{activeOrder.outTradeNo}</span>
                  {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
                </button>

                {activeOrder.provider === 'alipay_web' ? (
                  <div className="mt-5 w-full space-y-3">
                    <a
                      href={activeOrder.payUrl || `/api/alipay/pay-form/${encodeURIComponent(activeOrder.outTradeNo)}`}
                      className="btn-primary inline-flex w-full items-center justify-center py-2.5 text-sm font-semibold"
                    >
                      前往支付宝收银台
                    </a>
                    <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
                      <RefreshCw className="size-3.5 animate-spin" />
                      <span>等待支付宝支付结果确认</span>
                    </div>
                  </div>
                ) : activeOrder.provider === 'douyin' ? (
                  <div className="mt-4 flex items-center gap-1.5 text-xs text-slate-500">
                    <RefreshCw className="size-3.5 animate-spin" />
                    <span>抖音 App 扫码付款后自动秒开</span>
                  </div>
                ) : activeOrder.status === 'submitted' ? (
                  <div className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
                    核验已提交（{activeOrder.payerNote}），审核通过后自动到账
                  </div>
                ) : (
                  <div className="mt-4 w-full space-y-2.5">
                    <input
                      type="text"
                      value={payerNote}
                      onChange={(e) => setPayerNote(e.target.value)}
                      placeholder="填写付款昵称或转账单号后 4 位"
                      maxLength={80}
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-blue-500"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleSubmitProof}
                      className="btn-primary w-full justify-center py-2.5 text-sm disabled:opacity-50"
                    >
                      {busy ? '提交中…' : '我已付款，提交核验'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>

        {orders.length > 0 ? (
          <section className="mt-10 rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-900">最近订单</h2>
            <div className="divide-y divide-slate-100">
              {orders.slice(0, 8).map((item) => (
                <div key={item.outTradeNo} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div className="flex items-center gap-2.5">
                    <span className="font-medium text-slate-900">{item.title}</span>
                    <span className="font-mono text-xs text-slate-400">{item.outTradeNo}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold tabular-nums">¥{formatFen(item.amountFen)}</span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {STATUS_LABEL[item.status]}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
