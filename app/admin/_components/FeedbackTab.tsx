'use client';

import { feedbackStatuses, type FeedbackItem, type FeedbackStatus } from '../../../lib/feedback';
import { adminApiJson, adminDateFmt, buttonClass, buttonDangerClass, tabBtnClass, type RunAdminAction } from './types';

const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  open: '待处理',
  in_progress: '处理中',
  resolved: '已解决',
};

export function FeedbackTab({
  feedback,
  filteredFeedback,
  feedbackFilter,
  setFeedbackFilter,
  busy,
  runAction,
}: {
  feedback: FeedbackItem[];
  filteredFeedback: FeedbackItem[];
  feedbackFilter: FeedbackStatus | 'all';
  setFeedbackFilter: (v: FeedbackStatus | 'all') => void;
  busy: boolean;
  runAction: RunAdminAction;
}) {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2">
        {(['all', ...feedbackStatuses] as const).map((status) => (
          <button
            key={status}
            type="button"
            className={tabBtnClass(feedbackFilter === status)}
            onClick={() => setFeedbackFilter(status)}
          >
            {status === 'all' ? `全部 (${feedback.length})` : FEEDBACK_STATUS_LABELS[status]}
          </button>
        ))}
      </div>
      {filteredFeedback.length === 0 ? (
        <p className="rounded-xl border border-border bg-white p-6 text-sm text-slate-500">暂无反馈记录</p>
      ) : (
        <div className="grid gap-3">
          {filteredFeedback.map((item) => (
            <article key={item.id} className="rounded-xl border border-border bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>
                  <strong>{item.category}</strong> · {item.userEmail || '匿名访客'} · {item.platform} {item.appVersion}
                </span>
                <span>{adminDateFmt.format(new Date(item.createdAt))} · {FEEDBACK_STATUS_LABELS[item.status]}</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap text-sm">{item.content}</p>
              {item.contact && <p className="mt-1 text-xs text-slate-500">联系方式：{item.contact}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {feedbackStatuses.filter((s) => s !== item.status).map((nextStatus) => (
                  <button
                    key={nextStatus}
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => void runAction('已更新反馈状态', () => adminApiJson('/api/admin/feedback', {
                      method: 'PATCH',
                      body: JSON.stringify({ id: item.id, status: nextStatus }),
                    }))}
                  >
                    标记为{FEEDBACK_STATUS_LABELS[nextStatus]}
                  </button>
                ))}
                <button
                  type="button"
                  className={buttonDangerClass}
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm('确认删除该条反馈？')) return;
                    void runAction('已删除反馈', () => adminApiJson(`/api/admin/feedback?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' }));
                  }}
                >
                  删除
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
