import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { auth, isAdminEmail } from './auth';
import { hasActiveMembership } from './billing';
import { db } from './db';

export const BILLING_MODES = ['free', 'freemium', 'subscription', 'credits'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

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

export interface SystemConfig {
  billing: BillingConfig;
  platform: PlatformConfig;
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

export const DEFAULT_BILLING_CONFIG: BillingConfig = {
  mode: 'free',
  freeDailyUploadLimit: 5,
  freeDailyMockLimit: 3,
  creditsPerUpload: 1,
  creditsPerMock: 1,
  proMonthlyPriceCny: 19.9,
  proYearlyPriceCny: 168,
  requireLoginForUpload: false,
  requireLoginForMock: false,
  adminBypassBilling: true,
  notice: '',
};

export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  registrationEnabled: true,
  maintenanceMode: false,
  maintenanceMessage: '系统维护中，请稍后再试',
  maxUploadFiles: 30,
  announcement: '',
};

const BILLING_KEY = 'billing_config';
const PLATFORM_KEY = 'platform_config';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampMoney(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
}

export function isBillingMode(value: unknown): value is BillingMode {
  return BILLING_MODES.includes(value as BillingMode);
}

function readSettingJson(key: string): Record<string, unknown> | null {
  try {
    const row = db.prepare<[string], { value: string }>('SELECT value FROM system_settings WHERE key = ?').get(key);
    if (!row) return null;
    const parsed: unknown = JSON.parse(row.value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function getBillingConfig(): BillingConfig {
  const stored = readSettingJson(BILLING_KEY);
  if (!stored) return { ...DEFAULT_BILLING_CONFIG };
  return {
    mode: isBillingMode(stored.mode) ? stored.mode : DEFAULT_BILLING_CONFIG.mode,
    freeDailyUploadLimit: clampInt(stored.freeDailyUploadLimit, DEFAULT_BILLING_CONFIG.freeDailyUploadLimit, 0, 1000),
    freeDailyMockLimit: clampInt(stored.freeDailyMockLimit, DEFAULT_BILLING_CONFIG.freeDailyMockLimit, 0, 1000),
    creditsPerUpload: clampInt(stored.creditsPerUpload, DEFAULT_BILLING_CONFIG.creditsPerUpload, 0, 1000),
    creditsPerMock: clampInt(stored.creditsPerMock, DEFAULT_BILLING_CONFIG.creditsPerMock, 0, 1000),
    proMonthlyPriceCny: clampMoney(stored.proMonthlyPriceCny, DEFAULT_BILLING_CONFIG.proMonthlyPriceCny, 0, 99999),
    proYearlyPriceCny: clampMoney(stored.proYearlyPriceCny, DEFAULT_BILLING_CONFIG.proYearlyPriceCny, 0, 99999),
    requireLoginForUpload: typeof stored.requireLoginForUpload === 'boolean'
      ? stored.requireLoginForUpload
      : DEFAULT_BILLING_CONFIG.requireLoginForUpload,
    requireLoginForMock: typeof stored.requireLoginForMock === 'boolean'
      ? stored.requireLoginForMock
      : DEFAULT_BILLING_CONFIG.requireLoginForMock,
    adminBypassBilling: typeof stored.adminBypassBilling === 'boolean'
      ? stored.adminBypassBilling
      : DEFAULT_BILLING_CONFIG.adminBypassBilling,
    notice: typeof stored.notice === 'string' ? stored.notice.slice(0, 300) : DEFAULT_BILLING_CONFIG.notice,
  };
}

export function getPlatformConfig(): PlatformConfig {
  const stored = readSettingJson(PLATFORM_KEY);
  if (!stored) return { ...DEFAULT_PLATFORM_CONFIG };
  return {
    registrationEnabled: typeof stored.registrationEnabled === 'boolean'
      ? stored.registrationEnabled
      : DEFAULT_PLATFORM_CONFIG.registrationEnabled,
    maintenanceMode: typeof stored.maintenanceMode === 'boolean'
      ? stored.maintenanceMode
      : DEFAULT_PLATFORM_CONFIG.maintenanceMode,
    maintenanceMessage: typeof stored.maintenanceMessage === 'string' && stored.maintenanceMessage.trim()
      ? stored.maintenanceMessage.trim().slice(0, 300)
      : DEFAULT_PLATFORM_CONFIG.maintenanceMessage,
    maxUploadFiles: clampInt(stored.maxUploadFiles, DEFAULT_PLATFORM_CONFIG.maxUploadFiles, 1, 50),
    announcement: typeof stored.announcement === 'string' ? stored.announcement.slice(0, 500) : DEFAULT_PLATFORM_CONFIG.announcement,
  };
}

export function getSystemConfig(): SystemConfig {
  return {
    billing: getBillingConfig(),
    platform: getPlatformConfig(),
  };
}

export function recordAdminAudit(
  admin: { id: string; email: string },
  action: string,
  targetType: string,
  targetId = '',
  detail?: unknown,
): void {
  const serialized = typeof detail === 'string'
    ? detail.slice(0, 2000)
    : detail !== undefined
      ? JSON.stringify(detail).slice(0, 2000)
      : '';
  db.prepare(`
    INSERT INTO admin_audit_logs (id, admin_user_id, admin_email, action, target_type, target_id, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), admin.id, admin.email, action, targetType, targetId, serialized, Date.now());
}

export function listAdminAuditLogs(limit = 50): AdminAuditLog[] {
  const clamped = Math.min(200, Math.max(1, Math.round(limit)));
  return db.prepare<[number], AdminAuditLog>(`
    SELECT id, admin_user_id AS adminUserId, admin_email AS adminEmail, action,
      target_type AS targetType, target_id AS targetId, detail, created_at AS createdAt
    FROM admin_audit_logs
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
  `).all(clamped);
}

export function updateSystemConfig(
  patch: { billing?: Partial<BillingConfig>; platform?: Partial<PlatformConfig> },
  admin: { id: string; email: string },
): SystemConfig {
  const now = Date.now();
  return db.transaction(() => {
    const currentBilling = getBillingConfig();
    const currentPlatform = getPlatformConfig();

    const nextBilling: BillingConfig = patch.billing ? {
      mode: patch.billing.mode !== undefined
        ? (isBillingMode(patch.billing.mode) ? patch.billing.mode : (() => { throw new Error('无效的计费模式'); })())
        : currentBilling.mode,
      freeDailyUploadLimit: patch.billing.freeDailyUploadLimit !== undefined
        ? clampInt(patch.billing.freeDailyUploadLimit, currentBilling.freeDailyUploadLimit, 0, 1000)
        : currentBilling.freeDailyUploadLimit,
      freeDailyMockLimit: patch.billing.freeDailyMockLimit !== undefined
        ? clampInt(patch.billing.freeDailyMockLimit, currentBilling.freeDailyMockLimit, 0, 1000)
        : currentBilling.freeDailyMockLimit,
      creditsPerUpload: patch.billing.creditsPerUpload !== undefined
        ? clampInt(patch.billing.creditsPerUpload, currentBilling.creditsPerUpload, 0, 1000)
        : currentBilling.creditsPerUpload,
      creditsPerMock: patch.billing.creditsPerMock !== undefined
        ? clampInt(patch.billing.creditsPerMock, currentBilling.creditsPerMock, 0, 1000)
        : currentBilling.creditsPerMock,
      proMonthlyPriceCny: patch.billing.proMonthlyPriceCny !== undefined
        ? clampMoney(patch.billing.proMonthlyPriceCny, currentBilling.proMonthlyPriceCny, 0, 99999)
        : currentBilling.proMonthlyPriceCny,
      proYearlyPriceCny: patch.billing.proYearlyPriceCny !== undefined
        ? clampMoney(patch.billing.proYearlyPriceCny, currentBilling.proYearlyPriceCny, 0, 99999)
        : currentBilling.proYearlyPriceCny,
      requireLoginForUpload: typeof patch.billing.requireLoginForUpload === 'boolean'
        ? patch.billing.requireLoginForUpload
        : currentBilling.requireLoginForUpload,
      requireLoginForMock: typeof patch.billing.requireLoginForMock === 'boolean'
        ? patch.billing.requireLoginForMock
        : currentBilling.requireLoginForMock,
      adminBypassBilling: typeof patch.billing.adminBypassBilling === 'boolean'
        ? patch.billing.adminBypassBilling
        : currentBilling.adminBypassBilling,
      notice: typeof patch.billing.notice === 'string'
        ? patch.billing.notice.trim().slice(0, 300)
        : currentBilling.notice,
    } : currentBilling;

    const nextPlatform: PlatformConfig = patch.platform ? {
      registrationEnabled: typeof patch.platform.registrationEnabled === 'boolean'
        ? patch.platform.registrationEnabled
        : currentPlatform.registrationEnabled,
      maintenanceMode: typeof patch.platform.maintenanceMode === 'boolean'
        ? patch.platform.maintenanceMode
        : currentPlatform.maintenanceMode,
      maintenanceMessage: typeof patch.platform.maintenanceMessage === 'string' && patch.platform.maintenanceMessage.trim()
        ? patch.platform.maintenanceMessage.trim().slice(0, 300)
        : currentPlatform.maintenanceMessage,
      maxUploadFiles: patch.platform.maxUploadFiles !== undefined
        ? clampInt(patch.platform.maxUploadFiles, currentPlatform.maxUploadFiles, 1, 50)
        : currentPlatform.maxUploadFiles,
      announcement: typeof patch.platform.announcement === 'string'
        ? patch.platform.announcement.trim().slice(0, 500)
        : currentPlatform.announcement,
    } : currentPlatform;

    const upsert = db.prepare(`
      INSERT INTO system_settings (key, value, updated_at, updated_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET
        value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
    `);
    if (patch.billing) upsert.run(BILLING_KEY, JSON.stringify(nextBilling), now, admin.id);
    if (patch.platform) upsert.run(PLATFORM_KEY, JSON.stringify(nextPlatform), now, admin.id);

    recordAdminAudit(admin, 'settings.update', 'system_settings', 'config', patch);
    return { billing: nextBilling, platform: nextPlatform };
  })();
}

export function isAdminUser(user?: { id?: string; email?: string | null; emailVerified?: boolean | null } | null): boolean {
  if (!user || !user.emailVerified) return false;
  if (isAdminEmail(user.email)) return true;
  if (!user.id) return false;
  const row = db.prepare<[string], { role: string }>('SELECT role FROM user_profiles WHERE user_id = ?').get(user.id);
  return row?.role === 'admin';
}

export async function requireAdmin(req: Request): Promise<
  | { ok: true; user: { id: string; email: string; name: string; emailVerified: boolean } }
  | { ok: false; response: NextResponse }
> {
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  if (!session) {
    return { ok: false, response: NextResponse.json({ success: false, error: '请先登录' }, { status: 401 }) };
  }
  const { id, name, email, emailVerified } = session.user;
  const isCandidateAdmin = isAdminEmail(email)
    || db.prepare<[string], { role: string }>('SELECT role FROM user_profiles WHERE user_id = ?').get(id)?.role === 'admin';
  if (!isCandidateAdmin) {
    return { ok: false, response: NextResponse.json({ success: false, error: '当前账号无管理员权限', email }, { status: 403 }) };
  }
  if (!emailVerified) {
    return { ok: false, response: NextResponse.json({ success: false, error: '管理员账号需验证邮箱', email }, { status: 403 }) };
  }
  if (process.env.NODE_ENV === 'production' && !process.env.BETTER_AUTH_SECRET) {
    return { ok: false, response: NextResponse.json({ success: false, error: '后台需要配置 BETTER_AUTH_SECRET' }, { status: 503 }) };
  }
  return { ok: true, user: { id, name, email, emailVerified } };
}

export function startOfChinaDayMs(nowMs = Date.now()): number {
  const offset = 8 * 60 * 60 * 1000;
  const chinaNow = nowMs + offset;
  const chinaDayStart = chinaNow - (chinaNow % 86_400_000);
  return chinaDayStart - offset;
}

export function recordUsage(userId: string, action: 'upload' | 'mock', creditsSpent = 0): void {
  db.prepare(`
    INSERT INTO usage_logs (id, user_id, action, credits_spent, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(randomUUID(), userId, action, creditsSpent, Date.now());
}

export type BillingSession = Awaited<ReturnType<typeof auth.api.getSession>> | null;

function appendBillingNotice(message: string, notice: string): string {
  const trimmed = notice.trim();
  return trimmed ? `${message}（${trimmed}）` : message;
}

export function enforceBillingAndPlatformGuard(
  session: BillingSession,
  action: 'upload' | 'mock',
  options?: { dryRun?: boolean },
): NextResponse | null {
  const dryRun = options?.dryRun === true;
  const user = session?.user ?? null;
  const adminUser = isAdminUser(user);
  const billing = getBillingConfig();

  if (adminUser && billing.adminBypassBilling) {
    if (!dryRun && user?.id) recordUsage(user.id, action, 0);
    return null;
  }

  const platform = getPlatformConfig();
  if (platform.maintenanceMode && !adminUser) {
    return NextResponse.json(
      { success: false, error: platform.maintenanceMessage || '系统维护中，请稍后再试' },
      { status: 503 },
    );
  }

  const profile = user?.id
    ? db.prepare<[string], { membershipTier: string; membershipExpiresAt: number | null; isBanned: number; credits: number }>(
        'SELECT membership_tier AS membershipTier, membership_expires_at AS membershipExpiresAt, is_banned AS isBanned, credits FROM user_profiles WHERE user_id = ?',
      ).get(user.id)
    : undefined;

  if (profile?.isBanned && !adminUser) {
    return NextResponse.json({ success: false, error: '当前账号已被限制使用，请联系管理员' }, { status: 403 });
  }

  const requireLogin = action === 'upload' ? billing.requireLoginForUpload : billing.requireLoginForMock;
  if (!user && (requireLogin || billing.mode !== 'free')) {
    return NextResponse.json({ success: false, error: '请先登录后再继续操作' }, { status: 401 });
  }

  if (billing.mode === 'free') {
    if (!dryRun && user?.id) recordUsage(user.id, action, 0);
    return null;
  }

  const userId = user!.id;
  const tier = (profile?.membershipTier || 'free').toLowerCase();
  const isPaidMember = hasActiveMembership(tier, profile?.membershipExpiresAt ?? null);

  if (billing.mode === 'subscription') {
    if (!isPaidMember) {
      return NextResponse.json(
        {
          success: false,
          code: 'PAYMENT_REQUIRED',
          pricingUrl: '/pricing',
          error: appendBillingNotice('当前为会员模式，请先开通通票后再使用', billing.notice),
        },
        { status: 402 },
      );
    }
    if (!dryRun) recordUsage(userId, action, 0);
    return null;
  }

  if (billing.mode === 'freemium') {
    if (isPaidMember) {
      if (!dryRun) recordUsage(userId, action, 0);
      return null;
    }
    const limit = action === 'upload' ? billing.freeDailyUploadLimit : billing.freeDailyMockLimit;
    const creditCost = action === 'upload' ? billing.creditsPerUpload : billing.creditsPerMock;
    const dayStart = startOfChinaDayMs();
    return db.transaction(() => {
      const used = db.prepare<[string, string, number], { count: number }>(
        'SELECT COUNT(*) AS count FROM usage_logs WHERE user_id = ? AND action = ? AND created_at >= ?',
      ).get(userId, action, dayStart)?.count ?? 0;
      if (used < limit) {
        if (!dryRun) recordUsage(userId, action, 0);
        return null;
      }

      const creditRow = db.prepare<[string], { credits: number }>(
        'SELECT credits FROM user_profiles WHERE user_id = ?',
      ).get(userId);
      const balance = creditRow?.credits ?? 0;
      if (creditCost > 0 && balance >= creditCost) {
        if (!dryRun) {
          db.prepare('UPDATE user_profiles SET credits = credits - ?, updated_at = ? WHERE user_id = ?')
            .run(creditCost, Date.now(), userId);
          recordUsage(userId, action, creditCost);
        }
        return null;
      }

      return NextResponse.json(
        {
          success: false,
          code: 'PAYMENT_REQUIRED',
          pricingUrl: '/pricing',
          error: appendBillingNotice(`今日免费额度已用完（${limit} 次/天），请开通通票或购买点数包`, billing.notice),
        },
        { status: 402 },
      );
    })();
  }

  // credits mode
  const cost = action === 'upload' ? billing.creditsPerUpload : billing.creditsPerMock;
  return db.transaction(() => {
    const row = db.prepare<[string], { credits: number }>('SELECT credits FROM user_profiles WHERE user_id = ?').get(userId);
    const balance = row?.credits ?? 0;
    if (cost > 0 && balance < cost) {
      return NextResponse.json(
        {
          success: false,
          code: 'PAYMENT_REQUIRED',
          pricingUrl: '/pricing',
          error: appendBillingNotice(`账号点数不足（需 ${cost} 点，当前剩余 ${balance} 点）`, billing.notice),
        },
        { status: 402 },
      );
    }
    if (!dryRun) {
      if (cost > 0) {
        db.prepare('UPDATE user_profiles SET credits = credits - ?, updated_at = ? WHERE user_id = ?').run(cost, Date.now(), userId);
      }
      recordUsage(userId, action, cost);
    }
    return null;
  })();
}
