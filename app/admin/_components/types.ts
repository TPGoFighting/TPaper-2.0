import type { EmailDeliveryChannel } from '../../../lib/mailer';

export type BillingMode = 'free' | 'freemium' | 'subscription' | 'credits';

export interface BillingConfig {
  mode: BillingMode;
  freeDailyUploadLimit: number;
  freeDailyMockLimit: number;
  creditsPerUpload: number;
  creditsPerMock: number;
  proMonthlyPriceCny: number;
  proYearlyPriceCny: number;
  requireLoginForUpload: boolean;
  requireLoginForMock: boolean;
  adminBypassBilling: boolean;
  notice: string;
}

export interface PlatformConfig {
  registrationEnabled: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  maxUploadFiles: number;
  announcement: string;
}

export interface AdminAuditLog {
  id: string;
  adminUserId: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string;
  createdAt: number;
}

export interface OverviewPayload {
  admin: { id: string; email: string; name: string };
  kpis: {
    usersTotal: number;
    usersVerified: number;
    usersBanned: number;
    paidMembers: number;
    pendingManualOrders?: number;
    activeSessions: number;
    papersTotal: number;
    jobsTotal: number;
    jobsRunning: number;
    jobsFailed: number;
    feedback: { total: number; open: number; in_progress: number; resolved: number };
    todayUsage: { uploads: number; mocks: number; credits: number };
  };
  config: { billing: BillingConfig; platform: PlatformConfig };
  authChannels: { emailOtpChannel: EmailDeliveryChannel; github: boolean; google: boolean };
  ota: Array<{ runtimeVersion: string; platforms: string[] }>;
  recentAudits: AdminAuditLog[];
}

export interface AdminPaperRow {
  id: string;
  title: string;
  subject: string;
  grade: string;
  school: string;
  totalPoints: number;
  durationMinutes: number;
  questionCount: number;
  accessTier: string;
  ownerId: string | null;
  ownerEmail: string | null;
  ownerName: string | null;
  generationKind?: string;
  hasCustomHtml: boolean;
  updatedAt: number;
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
  school: string;
  grade: string;
  membershipTier: 'free' | 'pro' | 'vip';
  membershipExpiresAt?: number | null;
  role: 'admin' | 'user';
  isBanned: boolean;
  credits: number;
  paperCount: number;
  activeSessions: number;
}

export interface AdminJobRow {
  id: string;
  ownerId: string | null;
  fileName: string;
  status: string;
  engine: string | null;
  mode: string;
  progressPercent: number;
  paperId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminBillingOrderRow {
  id: string;
  outTradeNo: string;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  skuCode: string;
  title: string;
  amountFen: number;
  provider: string;
  status: string;
  payerNote: string;
  transactionId: string | null;
  paidAt: number | null;
  createdAt: number;
}

export interface EditingPaperDraft {
  mode: 'create' | 'edit';
  id: string;
  title: string;
  subject: string;
  grade: string;
  school: string;
  accessTier: string;
  ownerId: string;
  durationMinutes: string;
  totalPoints: string;
  description: string;
  questionsJson: string;
}

export type AdminTab = 'overview' | 'papers' | 'users' | 'billing' | 'orders' | 'feedback' | 'jobs';

export const ADMIN_TABS: readonly { key: AdminTab; label: string }[] = [
  { key: 'overview', label: '总览' },
  { key: 'papers', label: '试卷管理' },
  { key: 'users', label: '用户与权限' },
  { key: 'billing', label: '计费与配置' },
  { key: 'orders', label: '订单审核' },
  { key: 'feedback', label: '反馈中心' },
  { key: 'jobs', label: '任务与审计' },
];

export const BILLING_MODE_CARDS: readonly { mode: BillingMode; title: string; summary: string }[] = [
  { mode: 'free', title: '完全免费', summary: '所有账号不限次数，仅记录使用日志' },
  { mode: 'freemium', title: '免费额度 + 会员', summary: '普通用户受每日免费次数限制，Pro/VIP 不限' },
  { mode: 'subscription', title: '纯订阅会员制', summary: '仅 Pro/VIP 会员可上传转录或出模拟卷' },
  { mode: 'credits', title: '按次点数计费', summary: '每次上传或出卷扣减账号点数，余额不足拦截' },
];

export const controlClass = 'rounded-lg border border-border bg-white px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-accent';
export const buttonClass = 'rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-semibold hover:border-blue-border hover:bg-sky-tint disabled:opacity-50';
export const buttonDangerClass = 'rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50';
export const tabBtnClass = (active: boolean) =>
  `rounded-lg border px-3.5 py-2 text-sm font-semibold transition ${active ? 'border-blue-border bg-sky-tint text-blue-accent' : 'border-border bg-white hover:bg-slate-50'}`;

export const adminDateFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export async function adminApiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    cache: 'no-store',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(json?.error || json?.message || `请求失败 (${res.status})`) as Error & { status?: number; email?: string };
    err.status = res.status;
    err.email = json?.email;
    throw err;
  }
  return json as T;
}

export type RunAdminAction = (message: string, fn: () => Promise<void>) => Promise<void>;
