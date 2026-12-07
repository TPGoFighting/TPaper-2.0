'use client';

import {
  adminApiJson,
  buttonClass,
  buttonDangerClass,
  controlClass,
  type AdminPaperRow,
  type AdminUserRow,
  type RunAdminAction,
} from './types';

export function PapersTab({
  papers,
  filteredPapers,
  users,
  paperSearch,
  setPaperSearch,
  paperOwnerFilter,
  setPaperOwnerFilter,
  busy,
  runAction,
  openCreatePaper,
  openEditPaper,
}: {
  papers: AdminPaperRow[];
  filteredPapers: AdminPaperRow[];
  users: AdminUserRow[];
  paperSearch: string;
  setPaperSearch: (v: string) => void;
  paperOwnerFilter: string;
  setPaperOwnerFilter: (v: string) => void;
  busy: boolean;
  runAction: RunAdminAction;
  openCreatePaper: () => void;
  openEditPaper: (id: string) => Promise<void>;
}) {
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={controlClass}
            placeholder="搜索标题、学科、学校、ID、所属邮箱…"
            value={paperSearch}
            onChange={(e) => setPaperSearch(e.target.value)}
          />
          <select className={controlClass} value={paperOwnerFilter} onChange={(e) => setPaperOwnerFilter(e.target.value)}>
            <option value="all">全部账号（{papers.length}）</option>
            <option value="unassigned">未归属</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.email}（{u.paperCount}）</option>
            ))}
          </select>
        </div>
        <button type="button" className={buttonClass} onClick={openCreatePaper}>
          + 新建试卷
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border bg-slate-50 text-xs text-slate-600">
            <tr>
              <th className="px-4 py-3">标题 / ID</th>
              <th className="px-3 py-3">学科 / 题数</th>
              <th className="px-3 py-3">等级</th>
              <th className="px-3 py-3">归属账号</th>
              <th className="px-3 py-3">操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredPapers.map((paper) => (
              <tr key={paper.id} className="border-b border-border last:border-0">
                <td className="px-4 py-3">
                  <div className="font-semibold">{paper.title}</div>
                  <div className="text-xs text-slate-500">{paper.id}</div>
                </td>
                <td className="px-3 py-3 text-xs">
                  <div>{paper.subject} · {paper.school}</div>
                  <div className="text-slate-500">{paper.questionCount} 题 · {paper.totalPoints} 分</div>
                </td>
                <td className="px-3 py-3">
                  <select
                    className="rounded border border-border px-2 py-1 text-xs"
                    value={paper.accessTier}
                    disabled={busy}
                    onChange={(e) => void runAction('已更新试卷权限等级', () => adminApiJson(`/api/admin/papers/${encodeURIComponent(paper.id)}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ accessTier: e.target.value }),
                    }))}
                  >
                    <option value="free">free</option>
                    <option value="pro">pro</option>
                    <option value="vip">vip</option>
                  </select>
                </td>
                <td className="px-3 py-3 text-xs">
                  <select
                    className="max-w-[180px] rounded border border-border px-2 py-1 text-xs"
                    value={paper.ownerId ?? ''}
                    disabled={busy}
                    onChange={(e) => void runAction('已更改试卷归属', () => adminApiJson(`/api/admin/papers/${encodeURIComponent(paper.id)}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ ownerId: e.target.value }),
                    }))}
                  >
                    <option value="">未归属</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>{u.email}</option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    <a href={`/p/${encodeURIComponent(paper.id)}`} target="_blank" rel="noreferrer" className={buttonClass}>
                      预览
                    </a>
                    <button type="button" className={buttonClass} onClick={() => void openEditPaper(paper.id)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className={buttonDangerClass}
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`确认删除试卷《${paper.title}》？此操作不可恢复。`)) return;
                        void runAction('已删除试卷', () => adminApiJson(`/api/admin/papers/${encodeURIComponent(paper.id)}`, { method: 'DELETE' }));
                      }}
                    >
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
