'use client';

import {
  adminApiJson,
  adminDateFmt,
  buttonDangerClass,
  type AdminAuditLog,
  type AdminJobRow,
  type RunAdminAction,
} from './types';

export function JobsTab({
  jobs,
  audits,
  busy,
  runAction,
}: {
  jobs: AdminJobRow[];
  audits: AdminAuditLog[];
  busy: boolean;
  runAction: RunAdminAction;
}) {
  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">解析与生成任务（{jobs.length}）</h2>
          <button
            type="button"
            className={buttonDangerClass}
            disabled={busy}
            onClick={() => void runAction('已清理失败任务', () => adminApiJson('/api/admin/jobs?pruneFailed=1', { method: 'DELETE' }))}
          >
            一键清理失败任务
          </button>
        </div>
        <div className="overflow-x-auto rounded-xl border border-border bg-white">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5">任务 / 文件</th>
                <th className="px-3 py-2.5">状态 / 进度</th>
                <th className="px-3 py-2.5">试卷 / 错误</th>
                <th className="px-3 py-2.5">操作</th>
              </tr>
            </thead>
            <tbody>
              {jobs.slice(0, 60).map((job) => (
                <tr key={job.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2.5">
                    <div className="font-semibold">{job.fileName}</div>
                    <div className="text-slate-500">{job.id} · {job.mode} · {job.engine || '-'}</div>
                  </td>
                  <td className="px-3 py-2.5 tabular-nums">
                    <div>{job.status} ({job.progressPercent}%)</div>
                    <div className="text-slate-500">{adminDateFmt.format(new Date(job.updatedAt || job.createdAt))}</div>
                  </td>
                  <td className="max-w-xs px-3 py-2.5">
                    {job.paperId && <div className="text-blue-700">{job.paperId}</div>}
                    {job.error && <div className="truncate text-red-700">{job.error}</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      className={buttonDangerClass}
                      disabled={busy}
                      onClick={() => void runAction('已删除任务', () => adminApiJson(`/api/admin/jobs?id=${encodeURIComponent(job.id)}`, { method: 'DELETE' }))}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-white p-5">
        <h2 className="mb-3 text-lg font-bold">审计日志（最近 {audits.length} 条）</h2>
        <div className="grid gap-2 text-xs">
          {audits.map((log) => (
            <div key={log.id} className="border-b border-border pb-2 last:border-0">
              <div className="flex flex-wrap justify-between gap-2">
                <span><strong>{log.action}</strong> · {log.targetType} {log.targetId} · {log.adminEmail}</span>
                <span className="text-slate-500">{adminDateFmt.format(new Date(log.createdAt))}</span>
              </div>
              {log.detail && <div className="mt-0.5 truncate text-slate-500">{log.detail}</div>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
