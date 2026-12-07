'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent, type MouseEvent } from 'react';
import { GitHubLogo, GoogleLogo } from '../../components/SocialBrandIcons';
import { type FeedbackItem, type FeedbackStatus } from '../../lib/feedback';
import { BillingTab } from './_components/BillingTab';
import { FeedbackTab } from './_components/FeedbackTab';
import { JobsTab } from './_components/JobsTab';
import { OrdersTab } from './_components/OrdersTab';
import { OverviewTab } from './_components/OverviewTab';
import { PapersTab } from './_components/PapersTab';
import { UsersTab } from './_components/UsersTab';
import {
  ADMIN_TABS,
  adminApiJson,
  buttonClass,
  controlClass,
  tabBtnClass,
  type AdminAuditLog,
  type AdminBillingOrderRow,
  type AdminJobRow,
  type AdminPaperRow,
  type AdminTab,
  type AdminUserRow,
  type BillingConfig,
  type EditingPaperDraft,
  type OverviewPayload,
  type PlatformConfig,
} from './_components/types';

type Gate =
  | { status: 'loading' }
  | { status: 'login' }
  | { status: 'forbidden'; email: string; error: string }
  | { status: 'ready' }
  | { status: 'failed' };

export default function AdminDashboardPage() {
  const [gate, setGate] = useState<Gate>({ status: 'loading' });
  const [tab, setTab] = useState<AdminTab>('overview');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [enabledProviders, setEnabledProviders] = useState({ emailOtp: false, github: false, google: false });
  const [useOtp, setUseOtp] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [papers, setPapers] = useState<AdminPaperRow[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [feedback, setFeedback] = useState<FeedbackItem[]>([]);
  const [orders, setOrders] = useState<AdminBillingOrderRow[]>([]);
  const [orderFilter, setOrderFilter] = useState('all');
  const [jobs, setJobs] = useState<AdminJobRow[]>([]);
  const [audits, setAudits] = useState<AdminAuditLog[]>([]);

  const [billingDraft, setBillingDraft] = useState<BillingConfig | null>(null);
  const [platformDraft, setPlatformDraft] = useState<PlatformConfig | null>(null);
  const [paperSearch, setPaperSearch] = useState('');
  const [paperOwnerFilter, setPaperOwnerFilter] = useState('all');
  const [editingPaper, setEditingPaper] = useState<EditingPaperDraft | null>(null);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackStatus | 'all'>('all');
  const [creditAdjustMap, setCreditAdjustMap] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    try {
      const ov = await adminApiJson<OverviewPayload>('/api/admin/overview');
      setOverview(ov);
      setBillingDraft(ov.config.billing);
      setPlatformDraft(ov.config.platform);
      setAudits(ov.recentAudits);
      const [pRes, uRes, fRes, jRes, aRes, oRes] = await Promise.all([
        adminApiJson<{ papers: AdminPaperRow[] }>('/api/admin/papers'),
        adminApiJson<{ users: AdminUserRow[] }>('/api/admin/users'),
        adminApiJson<{ feedback: FeedbackItem[] }>('/api/admin/feedback'),
        adminApiJson<{ jobs: AdminJobRow[] }>('/api/admin/jobs?limit=120'),
        adminApiJson<{ logs: AdminAuditLog[] }>('/api/admin/audit?limit=100'),
        adminApiJson<{ orders: AdminBillingOrderRow[] }>('/api/admin/orders?limit=100'),
      ]);
      setPapers(pRes.papers);
      setUsers(uRes.users);
      setFeedback(fRes.feedback);
      setJobs(jRes.jobs);
      setAudits(aRes.logs);
      setOrders(oRes.orders ?? []);
      setGate({ status: 'ready' });
    } catch (cause: any) {
      if (cause?.status === 401) setGate({ status: 'login' });
      else if (cause?.status === 403) setGate({ status: 'forbidden', email: cause.email || '', error: cause.message });
      else setGate({ status: 'failed' });
    }
  }, []);

  useEffect(() => {
    void loadAll();
    fetch('/api/auth/providers', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.providers) setEnabledProviders(d.providers); })
      .catch(() => {});
  }, [loadAll]);

  async function runAction(message: string, fn: () => Promise<void>) {
    setBusy(true);
    setToast(null);
    try {
      await fn();
      await loadAll();
      setToast({ type: 'ok', text: message });
    } catch (cause) {
      setToast({ type: 'err', text: cause instanceof Error ? cause.message : '操作失败' });
    } finally {
      setBusy(false);
    }
  }

  function handleLogin(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email') || '').trim();
    void runAction('登录成功', async () => {
      await adminApiJson(useOtp ? '/api/auth/sign-in/email-otp' : '/api/auth/sign-in/email', {
        method: 'POST',
        body: JSON.stringify(useOtp
          ? { email, otp: String(form.get('otp') || '') }
          : { email, password: String(form.get('password') || '') }),
      });
    });
  }

  async function handleSendOtp(e: MouseEvent<HTMLButtonElement>) {
    const email = e.currentTarget.form?.elements.namedItem('email') as HTMLInputElement | null;
    if (!email?.reportValidity()) return;
    setSendingOtp(true);
    setToast(null);
    try {
      await adminApiJson('/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        body: JSON.stringify({ email: email.value.trim(), type: 'sign-in' }),
      });
      setToast({ type: 'ok', text: '验证码已发送' });
    } catch (cause) {
      setToast({ type: 'err', text: cause instanceof Error ? cause.message : '验证码发送失败' });
    } finally {
      setSendingOtp(false);
    }
  }

  function handleSocialLogin(provider: 'github' | 'google') {
    void runAction('跳转第三方登录', async () => {
      const res = await adminApiJson<{ url?: string }>('/api/auth/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider, callbackURL: '/admin', disableRedirect: true }),
      });
      if (!res.url) throw new Error('无法发起第三方登录');
      window.location.assign(res.url);
    });
  }

  function handleSignOut() {
    void runAction('已退出登录', async () => {
      await adminApiJson('/api/auth/sign-out', { method: 'POST', body: '{}' });
      setGate({ status: 'login' });
    });
  }

  async function openEditPaper(id: string) {
    setBusy(true);
    try {
      const res = await adminApiJson<{ paper: any }>(`/api/admin/papers/${encodeURIComponent(id)}`);
      const p = res.paper;
      setEditingPaper({
        mode: 'edit',
        id: p.id,
        title: p.title || '',
        subject: p.subject || '',
        grade: p.grade || '',
        school: p.school || '',
        accessTier: p.accessTier || 'free',
        ownerId: p.ownerId || '',
        durationMinutes: String(p.durationMinutes ?? 90),
        totalPoints: String(p.totalPoints ?? 0),
        description: p.description || '',
        questionsJson: JSON.stringify(p.questions ?? [], null, 2),
      });
    } catch (cause) {
      setToast({ type: 'err', text: cause instanceof Error ? cause.message : '加载试卷详情失败' });
    } finally {
      setBusy(false);
    }
  }

  function openCreatePaper() {
    setEditingPaper({
      mode: 'create',
      id: '',
      title: '',
      subject: '综合',
      grade: '通用',
      school: '',
      accessTier: 'free',
      ownerId: overview?.admin.id || '',
      durationMinutes: '90',
      totalPoints: '0',
      description: '',
      questionsJson: '[]',
    });
  }

  function submitPaperModal(e: FormEvent) {
    e.preventDefault();
    if (!editingPaper) return;
    let parsedQuestions: unknown;
    try {
      parsedQuestions = JSON.parse(editingPaper.questionsJson || '[]');
      if (!Array.isArray(parsedQuestions)) throw new Error('questions 必须是 JSON 数组');
    } catch (cause) {
      setToast({ type: 'err', text: `题目 JSON 无效：${cause instanceof Error ? cause.message : ''}` });
      return;
    }
    const payload = {
      ...(editingPaper.mode === 'create' && editingPaper.id.trim() ? { id: editingPaper.id.trim() } : {}),
      title: editingPaper.title.trim(),
      subject: editingPaper.subject.trim(),
      grade: editingPaper.grade.trim(),
      school: editingPaper.school.trim(),
      accessTier: editingPaper.accessTier,
      ownerId: editingPaper.ownerId,
      durationMinutes: Number(editingPaper.durationMinutes) || 90,
      totalPoints: Number(editingPaper.totalPoints) || 0,
      description: editingPaper.description.trim(),
      questions: parsedQuestions,
    };
    const isCreate = editingPaper.mode === 'create';
    const targetId = editingPaper.id;
    void runAction(isCreate ? '已创建试卷' : '已保存试卷修改', async () => {
      if (isCreate) {
        await adminApiJson('/api/admin/papers', { method: 'POST', body: JSON.stringify(payload) });
      } else {
        await adminApiJson(`/api/admin/papers/${encodeURIComponent(targetId)}`, { method: 'PATCH', body: JSON.stringify(payload) });
      }
      setEditingPaper(null);
    });
  }

  const filteredPapers = useMemo(() => {
    const q = paperSearch.trim().toLowerCase();
    return papers.filter((p) => {
      if (paperOwnerFilter === 'unassigned' && p.ownerId) return false;
      if (paperOwnerFilter !== 'all' && paperOwnerFilter !== 'unassigned' && p.ownerId !== paperOwnerFilter) return false;
      if (!q) return true;
      return [p.title, p.subject, p.school, p.id, p.ownerEmail].some((v) => v?.toLowerCase().includes(q));
    });
  }, [paperOwnerFilter, paperSearch, papers]);

  const filteredFeedback = useMemo(
    () => feedback.filter((item) => feedbackFilter === 'all' || item.status === feedbackFilter),
    [feedback, feedbackFilter],
  );

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 pb-20 pt-8 sm:px-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-5">
        <div>
          <div className="text-sm font-bold tracking-tight">TransPaper</div>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">平台管理后台</h1>
          {gate.status === 'ready' && overview && (
            <p className="mt-1 text-xs text-slate-500">管理员：{overview.admin.email}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/" className={buttonClass}>返回首页</a>
          {gate.status === 'ready' && (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void runAction('已刷新后台数据', loadAll)}>
              刷新数据
            </button>
          )}
          {(gate.status === 'ready' || gate.status === 'forbidden') && (
            <button type="button" className={buttonClass} disabled={busy} onClick={handleSignOut}>
              退出登录
            </button>
          )}
        </div>
      </header>

      {toast && (
        <div
          role={toast.type === 'err' ? 'alert' : 'status'}
          className={`mb-5 rounded-xl border px-4 py-3 text-sm ${
            toast.type === 'err' ? 'border-red-200 bg-red-50 text-red-700' : 'border-blue-200 bg-sky-tint text-slate-900'
          }`}
        >
          {toast.text}
        </div>
      )}

      {gate.status === 'loading' && <p className="text-sm text-slate-500">正在加载管理后台…</p>}
      {gate.status === 'failed' && (
        <button type="button" className={buttonClass} onClick={() => void loadAll()}>加载失败，点击重试</button>
      )}

      {gate.status === 'login' && (
        <section className="mx-auto mt-10 max-w-sm rounded-2xl border border-border bg-white p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-bold">管理员登录</h2>
            {enabledProviders.emailOtp && (
              <button type="button" className={buttonClass} disabled={busy || sendingOtp}
                onClick={() => { setUseOtp(!useOtp); setToast(null); }}>
                {useOtp ? '使用密码' : '使用验证码'}
              </button>
            )}
          </div>
          <form onSubmit={handleLogin} className="grid gap-4">
            <label className="grid gap-1.5 text-sm font-semibold">
              邮箱
              <input className={controlClass} name="email" type="email" defaultValue="a2897378856@gmail.com" required />
            </label>
            {useOtp ? (
              <div className="flex items-end gap-2">
                <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-semibold">
                  验证码
                  <input className={`${controlClass} min-w-0`} name="otp" inputMode="numeric" autoComplete="one-time-code"
                    pattern="[0-9]{6}" maxLength={6} required />
                </label>
                <button type="button" className={`${buttonClass} shrink-0 py-2`} disabled={busy || sendingOtp} onClick={handleSendOtp}>
                  {sendingOtp ? '发送中…' : '获取验证码'}
                </button>
              </div>
            ) : (
              <label className="grid gap-1.5 text-sm font-semibold">
                密码
                <input className={controlClass} name="password" type="password" autoComplete="current-password" required />
              </label>
            )}
            <button type="submit" disabled={busy || sendingOtp} className="btn-primary disabled:opacity-50">
              {busy ? '登录中…' : '登录管理后台'}
            </button>
          </form>
          {(enabledProviders.github || enabledProviders.google) && (
            <div className="mt-5 grid gap-2 border-t border-border pt-4">
              {enabledProviders.google && (
                <button type="button" className={`${buttonClass} flex items-center justify-center gap-2`} disabled={busy || sendingOtp} onClick={() => handleSocialLogin('google')}>
                  <GoogleLogo />
                  使用 Google 登录
                </button>
              )}
              {enabledProviders.github && (
                <button type="button" className={`${buttonClass} flex items-center justify-center gap-2`} disabled={busy || sendingOtp} onClick={() => handleSocialLogin('github')}>
                  <GitHubLogo />
                  使用 GitHub 登录
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {gate.status === 'forbidden' && (
        <section className="mx-auto mt-10 max-w-md rounded-2xl border border-border bg-white p-6">
          <h2 className="mb-2 text-lg font-bold">无管理员权限</h2>
          <p className="text-sm text-slate-600">{gate.email}：{gate.error}</p>
        </section>
      )}

      {gate.status === 'ready' && overview && (
        <>
          <nav className="mb-6 flex flex-wrap gap-2">
            {ADMIN_TABS.map((item) => (
              <button key={item.key} type="button" className={tabBtnClass(tab === item.key)} onClick={() => setTab(item.key)}>
                {item.label}
              </button>
            ))}
          </nav>

          {tab === 'overview' && <OverviewTab overview={overview} />}
          {tab === 'papers' && (
            <PapersTab
              papers={papers}
              filteredPapers={filteredPapers}
              users={users}
              paperSearch={paperSearch}
              setPaperSearch={setPaperSearch}
              paperOwnerFilter={paperOwnerFilter}
              setPaperOwnerFilter={setPaperOwnerFilter}
              busy={busy}
              runAction={runAction}
              openCreatePaper={openCreatePaper}
              openEditPaper={openEditPaper}
            />
          )}
          {tab === 'users' && (
            <UsersTab
              users={users}
              adminId={overview.admin.id}
              busy={busy}
              creditAdjustMap={creditAdjustMap}
              setCreditAdjustMap={setCreditAdjustMap}
              runAction={runAction}
            />
          )}
          {tab === 'billing' && billingDraft && platformDraft && (
            <BillingTab
              overview={overview}
              billingDraft={billingDraft}
              setBillingDraft={setBillingDraft}
              platformDraft={platformDraft}
              setPlatformDraft={setPlatformDraft}
              busy={busy}
              runAction={runAction}
            />
          )}
          {tab === 'orders' && (
            <OrdersTab
              orders={orders}
              orderFilter={orderFilter}
              setOrderFilter={setOrderFilter}
              busy={busy}
              runAction={runAction}
            />
          )}
          {tab === 'feedback' && (
            <FeedbackTab
              feedback={feedback}
              filteredFeedback={filteredFeedback}
              feedbackFilter={feedbackFilter}
              setFeedbackFilter={setFeedbackFilter}
              busy={busy}
              runAction={runAction}
            />
          )}
          {tab === 'jobs' && <JobsTab jobs={jobs} audits={audits} busy={busy} runAction={runAction} />}
        </>
      )}

      {editingPaper && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={submitPaperModal} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="mb-4 text-lg font-bold">{editingPaper.mode === 'create' ? '新建试卷' : `编辑试卷：${editingPaper.id}`}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {editingPaper.mode === 'create' && (
                <label className="grid gap-1 text-xs font-semibold sm:col-span-2">
                  试卷 ID（选填，留空自动生成）
                  <input className={controlClass} value={editingPaper.id}
                    onChange={(e) => setEditingPaper({ ...editingPaper, id: e.target.value })} />
                </label>
              )}
              <label className="grid gap-1 text-xs font-semibold sm:col-span-2">
                标题
                <input className={controlClass} required value={editingPaper.title}
                  onChange={(e) => setEditingPaper({ ...editingPaper, title: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                学科
                <input className={controlClass} value={editingPaper.subject}
                  onChange={(e) => setEditingPaper({ ...editingPaper, subject: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                学校
                <input className={controlClass} value={editingPaper.school}
                  onChange={(e) => setEditingPaper({ ...editingPaper, school: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                年级 / 适用对象
                <input className={controlClass} value={editingPaper.grade}
                  onChange={(e) => setEditingPaper({ ...editingPaper, grade: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                权限等级
                <select className={controlClass} value={editingPaper.accessTier}
                  onChange={(e) => setEditingPaper({ ...editingPaper, accessTier: e.target.value })}>
                  <option value="free">free</option>
                  <option value="pro">pro</option>
                  <option value="vip">vip</option>
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                时长（分钟）
                <input type="number" className={controlClass} value={editingPaper.durationMinutes}
                  onChange={(e) => setEditingPaper({ ...editingPaper, durationMinutes: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                总分
                <input type="number" className={controlClass} value={editingPaper.totalPoints}
                  onChange={(e) => setEditingPaper({ ...editingPaper, totalPoints: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold sm:col-span-2">
                归属账号
                <select className={controlClass} value={editingPaper.ownerId}
                  onChange={(e) => setEditingPaper({ ...editingPaper, ownerId: e.target.value })}>
                  <option value="">未归属</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.email} ({u.name})</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold sm:col-span-2">
                简介
                <input className={controlClass} value={editingPaper.description}
                  onChange={(e) => setEditingPaper({ ...editingPaper, description: e.target.value })} />
              </label>
              <label className="grid gap-1 text-xs font-semibold sm:col-span-2">
                题目 JSON 数组
                <textarea rows={8} className={`${controlClass} font-mono text-xs`} value={editingPaper.questionsJson}
                  onChange={(e) => setEditingPaper({ ...editingPaper, questionsJson: e.target.value })} />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className={buttonClass} onClick={() => setEditingPaper(null)}>取消</button>
              <button type="submit" disabled={busy} className="btn-primary disabled:opacity-50">保存</button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
