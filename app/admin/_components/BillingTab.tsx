'use client';

import {
  BILLING_MODE_CARDS,
  adminApiJson,
  controlClass,
  type BillingConfig,
  type OverviewPayload,
  type PlatformConfig,
  type RunAdminAction,
} from './types';

export function BillingTab({
  overview,
  billingDraft,
  setBillingDraft,
  platformDraft,
  setPlatformDraft,
  busy,
  runAction,
}: {
  overview: OverviewPayload;
  billingDraft: BillingConfig;
  setBillingDraft: React.Dispatch<React.SetStateAction<BillingConfig | null>>;
  platformDraft: PlatformConfig;
  setPlatformDraft: React.Dispatch<React.SetStateAction<PlatformConfig | null>>;
  busy: boolean;
  runAction: RunAdminAction;
}) {
  return (
    <form
      className="grid gap-6 rounded-xl border border-border bg-white p-6"
      onSubmit={(e) => {
        e.preventDefault();
        void runAction('已保存计费与平台配置', () => adminApiJson('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({ billing: billingDraft, platform: platformDraft }),
        }));
      }}
    >
      <div className="flex min-w-0 gap-2 overflow-x-auto whitespace-nowrap">
        <span className="paper-badge">
          邮件验证码：{overview.authChannels.emailOtpChannel === 'resend' ? 'Resend' : overview.authChannels.emailOtpChannel === 'smtp' ? 'SMTP' : '未配置'}
        </span>
        <span className="paper-badge">GitHub OAuth {overview.authChannels.github ? '已配置' : '未配置'}</span>
        <span className="paper-badge">Google OAuth {overview.authChannels.google ? '已配置' : '未配置'}</span>
      </div>
      <div>
        <h2 className="mb-3 text-lg font-bold">计费模式</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {BILLING_MODE_CARDS.map((card) => {
            const selected = billingDraft.mode === card.mode;
            return (
              <button
                key={card.mode}
                type="button"
                onClick={() => setBillingDraft({ ...billingDraft, mode: card.mode })}
                className={`rounded-xl border p-3.5 text-left transition ${selected ? 'border-blue-border bg-sky-tint' : 'border-border bg-white hover:bg-slate-50'}`}
              >
                <div className="font-bold">{card.title}</div>
                <div className="mt-1 text-xs text-slate-600">{card.summary}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <label className="grid gap-1 text-sm font-medium">
          免费用户每日上传上限
          <input type="number" min={0} className={controlClass} value={billingDraft.freeDailyUploadLimit}
            onChange={(e) => setBillingDraft({ ...billingDraft, freeDailyUploadLimit: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          免费用户每日模拟卷上限
          <input type="number" min={0} className={controlClass} value={billingDraft.freeDailyMockLimit}
            onChange={(e) => setBillingDraft({ ...billingDraft, freeDailyMockLimit: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          每次上传消耗点数
          <input type="number" min={0} className={controlClass} value={billingDraft.creditsPerUpload}
            onChange={(e) => setBillingDraft({ ...billingDraft, creditsPerUpload: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          每次出卷消耗点数
          <input type="number" min={0} className={controlClass} value={billingDraft.creditsPerMock}
            onChange={(e) => setBillingDraft({ ...billingDraft, creditsPerMock: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Pro 月费定价（元）
          <input type="number" step="0.1" min={0} className={controlClass} value={billingDraft.proMonthlyPriceCny}
            onChange={(e) => setBillingDraft({ ...billingDraft, proMonthlyPriceCny: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Pro 年费定价（元）
          <input type="number" step="0.1" min={0} className={controlClass} value={billingDraft.proYearlyPriceCny}
            onChange={(e) => setBillingDraft({ ...billingDraft, proYearlyPriceCny: Number(e.target.value) })} />
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={billingDraft.requireLoginForUpload}
            onChange={(e) => setBillingDraft({ ...billingDraft, requireLoginForUpload: e.target.checked })} />
          要求登录后才能上传解析试卷
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={billingDraft.requireLoginForMock}
            onChange={(e) => setBillingDraft({ ...billingDraft, requireLoginForMock: e.target.checked })} />
          要求登录后才能生成模拟卷
        </label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" checked={billingDraft.adminBypassBilling}
            onChange={(e) => setBillingDraft({ ...billingDraft, adminBypassBilling: e.target.checked })} />
          管理员免计费豁免
        </label>
      </div>

      <label className="grid gap-1 text-sm font-medium">
        计费说明文案
        <input className={controlClass} value={billingDraft.notice} placeholder="例如：当前内测阶段限免开放"
          onChange={(e) => setBillingDraft({ ...billingDraft, notice: e.target.value })} />
      </label>

      <hr className="border-border" />

      <h2 className="text-lg font-bold">平台全局设置</h2>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={platformDraft.registrationEnabled}
            onChange={(e) => setPlatformDraft({ ...platformDraft, registrationEnabled: e.target.checked })} />
          允许新用户注册
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={platformDraft.maintenanceMode}
            onChange={(e) => setPlatformDraft({ ...platformDraft, maintenanceMode: e.target.checked })} />
          开启维护模式（拦截普通用户生成）
        </label>
        <label className="grid gap-1 text-sm font-medium">
          单次最多上传文件数
          <input type="number" min={1} max={50} className={controlClass} value={platformDraft.maxUploadFiles}
            onChange={(e) => setPlatformDraft({ ...platformDraft, maxUploadFiles: Number(e.target.value) })} />
        </label>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1 text-sm font-medium">
          维护提示语
          <input className={controlClass} value={platformDraft.maintenanceMessage}
            onChange={(e) => setPlatformDraft({ ...platformDraft, maintenanceMessage: e.target.value })} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          全站公告
          <input className={controlClass} value={platformDraft.announcement}
            onChange={(e) => setPlatformDraft({ ...platformDraft, announcement: e.target.value })} />
        </label>
      </div>

      <div>
        <button type="submit" disabled={busy} className="btn-primary disabled:opacity-50">
          {busy ? '保存中…' : '保存全部配置'}
        </button>
      </div>
    </form>
  );
}
