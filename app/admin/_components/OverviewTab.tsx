'use client';

import { BILLING_MODE_CARDS, adminDateFmt, type OverviewPayload } from './types';

export function OverviewTab({ overview }: { overview: OverviewPayload }) {
  return (
    <div className="grid gap-6">
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: '注册用户 / 已验证', value: `${overview.kpis.usersTotal} / ${overview.kpis.usersVerified}` },
          { label: '有效会员 / 活跃会话', value: `${overview.kpis.paidMembers} / ${overview.kpis.activeSessions}` },
          { label: '全平台试卷数', value: String(overview.kpis.papersTotal) },
          { label: '待处理反馈 / 总数', value: `${overview.kpis.feedback.open} / ${overview.kpis.feedback.total}` },
          { label: '生成任务（运行/失败/总数）', value: `${overview.kpis.jobsRunning} / ${overview.kpis.jobsFailed} / ${overview.kpis.jobsTotal}` },
          { label: '今日上传 / 模拟出题', value: `${overview.kpis.todayUsage.uploads} / ${overview.kpis.todayUsage.mocks}` },
          { label: '当前计费模式', value: BILLING_MODE_CARDS.find((c) => c.mode === overview.config.billing.mode)?.title ?? overview.config.billing.mode },
          { label: '站点状态', value: overview.config.platform.maintenanceMode ? '维护中' : '正常运行' },
        ].map((card) => (
          <div key={card.label} className="rounded-xl border border-border bg-white p-4">
            <div className="text-xs text-slate-500">{card.label}</div>
            <div className="mt-1.5 text-xl font-bold tabular-nums">{card.value}</div>
          </div>
        ))}
      </section>

      <section className="rounded-xl border border-border bg-white p-5">
        <h2 className="mb-3 text-base font-bold">OTA 热更新通道</h2>
        {overview.ota.length === 0 ? (
          <p className="text-sm text-slate-500">暂无线上 OTA 包</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {overview.ota.map((row) => (
              <span key={row.runtimeVersion} className="rounded-full border border-border px-3 py-1 text-xs font-medium">
                v{row.runtimeVersion} · {row.platforms.join(', ') || 'none'}
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-white p-5">
        <h2 className="mb-3 text-base font-bold">最近管理员操作记录</h2>
        {overview.recentAudits.length === 0 ? (
          <p className="text-sm text-slate-500">暂无审计日志</p>
        ) : (
          <div className="grid gap-2">
            {overview.recentAudits.slice(0, 10).map((log) => (
              <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-xs">
                <span>
                  <strong>{log.action}</strong> · {log.targetType} {log.targetId ? `(${log.targetId})` : ''}
                </span>
                <span className="text-slate-500">{adminDateFmt.format(new Date(log.createdAt))}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
