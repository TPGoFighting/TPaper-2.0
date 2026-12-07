'use client';

import {
  adminApiJson,
  buttonClass,
  buttonDangerClass,
  type AdminUserRow,
  type RunAdminAction,
} from './types';

export function UsersTab({
  users,
  adminId,
  busy,
  creditAdjustMap,
  setCreditAdjustMap,
  runAction,
}: {
  users: AdminUserRow[];
  adminId: string;
  busy: boolean;
  creditAdjustMap: Record<string, string>;
  setCreditAdjustMap: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  runAction: RunAdminAction;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-white">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border bg-slate-50 text-xs text-slate-600">
          <tr>
            <th className="px-4 py-3">用户</th>
            <th className="px-3 py-3">角色</th>
            <th className="px-3 py-3">会员等级</th>
            <th className="px-3 py-3">点数</th>
            <th className="px-3 py-3">试卷 / 会话</th>
            <th className="px-3 py-3">状态控制</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className="border-b border-border last:border-0">
              <td className="px-4 py-3">
                <div className="font-semibold">{u.name}</div>
                <div className="text-xs text-slate-500">{u.email}</div>
                <div className="text-xs text-slate-400">
                  {u.emailVerified ? '邮箱已验证' : '未验证'} {u.school ? `· ${u.school}` : ''}
                </div>
              </td>
              <td className="px-3 py-3">
                <select
                  className="rounded border border-border px-2 py-1 text-xs"
                  value={u.role}
                  disabled={busy || u.id === adminId}
                  onChange={(e) => void runAction('已更新角色', () => adminApiJson('/api/admin/users', {
                    method: 'PATCH',
                    body: JSON.stringify({ id: u.id, role: e.target.value }),
                  }))}
                >
                  <option value="user">普通用户</option>
                  <option value="admin">管理员</option>
                </select>
              </td>
              <td className="px-3 py-3">
                <select
                  className="rounded border border-border px-2 py-1 text-xs"
                  value={u.membershipTier}
                  disabled={busy}
                  onChange={(e) => void runAction('已更新会员等级', () => adminApiJson('/api/admin/users', {
                    method: 'PATCH',
                    body: JSON.stringify({ id: u.id, membershipTier: e.target.value }),
                  }))}
                >
                  <option value="free">free</option>
                  <option value="pro">pro</option>
                  <option value="vip">vip</option>
                </select>
              </td>
              <td className="px-3 py-3">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold tabular-nums">{u.credits}</span>
                  <input
                    className="w-16 rounded border border-border px-1.5 py-0.5 text-xs"
                    placeholder="+10"
                    value={creditAdjustMap[u.id] ?? ''}
                    onChange={(e) => setCreditAdjustMap((prev) => ({ ...prev, [u.id]: e.target.value }))}
                  />
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy || !creditAdjustMap[u.id]}
                    onClick={() => {
                      const delta = Number(creditAdjustMap[u.id]);
                      if (!Number.isFinite(delta)) return;
                      void runAction('已调整用户点数', async () => {
                        await adminApiJson('/api/admin/users', {
                          method: 'PATCH',
                          body: JSON.stringify({ id: u.id, creditDelta: delta }),
                        });
                        setCreditAdjustMap((prev) => ({ ...prev, [u.id]: '' }));
                      });
                    }}
                  >
                    调点
                  </button>
                </div>
              </td>
              <td className="px-3 py-3 text-xs tabular-nums">
                {u.paperCount} 卷 / {u.activeSessions} 会话
              </td>
              <td className="px-3 py-3">
                <div className="flex flex-wrap gap-1.5">
                  {!u.emailVerified && (
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void runAction('已验证邮箱', () => adminApiJson('/api/admin/users', {
                        method: 'PATCH',
                        body: JSON.stringify({ id: u.id, emailVerified: true }),
                      }))}
                    >
                      手动验证
                    </button>
                  )}
                  <button
                    type="button"
                    className={u.isBanned ? buttonClass : buttonDangerClass}
                    disabled={busy || u.id === adminId}
                    onClick={() => void runAction(u.isBanned ? '已解封用户' : '已封禁用户', () => adminApiJson('/api/admin/users', {
                      method: 'PATCH',
                      body: JSON.stringify({ id: u.id, isBanned: !u.isBanned }),
                    }))}
                  >
                    {u.isBanned ? '解封' : '封禁'}
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
