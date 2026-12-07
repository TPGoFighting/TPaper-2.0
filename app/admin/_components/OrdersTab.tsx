'use client';

import {
  adminApiJson,
  adminDateFmt,
  buttonClass,
  buttonDangerClass,
  tabBtnClass,
  type AdminBillingOrderRow,
  type RunAdminAction,
} from './types';

export function OrdersTab({
  orders,
  orderFilter,
  setOrderFilter,
  busy,
  runAction,
}: {
  orders: AdminBillingOrderRow[];
  orderFilter: string;
  setOrderFilter: (v: string) => void;
  busy: boolean;
  runAction: RunAdminAction;
}) {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        {([
          { key: 'all', label: `全部 (${orders.length})` },
          { key: 'submitted', label: `待审核 (${orders.filter((o) => o.status === 'submitted').length})` },
          { key: 'pending', label: '待支付' },
          { key: 'paid', label: '已到账' },
        ] as const).map((item) => (
          <button
            key={item.key}
            type="button"
            className={tabBtnClass(orderFilter === item.key)}
            onClick={() => setOrderFilter(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2.5">订单号 / 商品</th>
              <th className="px-3 py-2.5">用户</th>
              <th className="px-3 py-2.5">通道 / 金额</th>
              <th className="px-3 py-2.5">状态 / 付款备注</th>
              <th className="px-3 py-2.5">操作</th>
            </tr>
          </thead>
          <tbody>
            {orders
              .filter((o) => orderFilter === 'all' || o.status === orderFilter)
              .map((o) => (
                <tr key={o.outTradeNo} className="border-b border-border last:border-0">
                  <td className="px-3 py-2.5">
                    <div className="font-mono font-semibold">{o.outTradeNo}</div>
                    <div className="text-slate-500">{o.title}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div>{o.userName || '-'}</div>
                    <div className="text-slate-500">{o.userEmail || o.userId}</div>
                  </td>
                  <td className="px-3 py-2.5 tabular-nums">
                    <div className="font-semibold">¥{(o.amountFen / 100).toFixed(2)}</div>
                    <div className="text-slate-500">{o.provider}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold">{o.status}</div>
                    <div className="text-slate-500">{o.payerNote || adminDateFmt.format(new Date(o.createdAt))}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    {o.status === 'pending' || o.status === 'submitted' ? (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={buttonClass}
                          disabled={busy}
                          onClick={() => void runAction('已审核通过并发放权益', () => adminApiJson('/api/admin/orders', {
                            method: 'POST',
                            body: JSON.stringify({ outTradeNo: o.outTradeNo, action: 'approve' }),
                          }))}
                        >
                          通过发权益
                        </button>
                        <button
                          type="button"
                          className={buttonDangerClass}
                          disabled={busy}
                          onClick={() => void runAction('已驳回订单', () => adminApiJson('/api/admin/orders', {
                            method: 'POST',
                            body: JSON.stringify({ outTradeNo: o.outTradeNo, action: 'reject' }),
                          }))}
                        >
                          驳回
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
