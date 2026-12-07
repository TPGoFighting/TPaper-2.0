import type { Metadata } from 'next';
import { BookOpen, FileText, Flame } from 'lucide-react';
import { DownloadActions } from '@/components/DownloadActions';
import { FooterCTA } from '@/components/FooterCTA';
import { Navbar } from '@/components/Navbar';
import { getLatestAppRelease } from '@/lib/app-release';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  const { latestVersion } = getLatestAppRelease();
  return {
    title: '下载 TransPaper — Android 官方客户端',
    description: `下载 TransPaper v${latestVersion} Android 官方安装包，把纸质试卷变成可作答、可批改的交互式试卷。`,
  };
}

const features = [
  { icon: FileText, label: '交互答题与即时批改' },
  { icon: BookOpen, label: '双语阅读与离线做题' },
  { icon: Flame, label: '每日打卡续火花' },
];

const installSteps = [
  { title: '下载安装包', description: '下载 APK，完成后在浏览器的下载记录或文件管理器中打开。' },
  { title: '允许安装未知来源应用', description: '如系统提示，请在设置中允许当前浏览器或文件管理器安装应用。' },
  { title: '安装并体验', description: '返回安装界面，点击「安装」。安装完成后打开 TransPaper。' },
];

export default function DownloadPage() {
  const release = getLatestAppRelease();

  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />

      <main className="paper-grid flex-1">
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-10 sm:px-6 sm:pb-24 sm:pt-16">
          <section className="grid items-center gap-8 lg:grid-cols-[1.15fr_1fr] lg:gap-12" aria-labelledby="download-title">
            <div className="min-w-0">
              <p className="paper-badge text-ink-secondary">
                v{release.latestVersion} · {release.minAndroid} · GitHub 直链分发
              </p>
              <h1 id="download-title" className="mt-5 font-display text-[clamp(2rem,5vw,3.5rem)] font-extrabold leading-[1.15] tracking-tight">
                <span className="block">下载 TransPaper</span>{' '}
                <span className="block">Android 客户端</span>
              </h1>
              <p className="mb-7 mt-4 max-w-md text-base leading-7 text-ink-secondary sm:text-lg">
                把纸质试卷变成可作答、可批改的交互式试卷，在 Android 手机上随时练习。
              </p>
              <DownloadActions
                apkUrl={release.apkUrl}
                version={release.latestVersion}
                releasePageUrl={release.releasePageUrl}
                apkSha256={release.apkSha256}
              />
              <p className="mt-4 text-xs leading-5 text-ink-secondary sm:text-sm">
                {release.apkSize} · GitHub Releases 节点直连 · 支持覆盖安装
              </p>
            </div>

            <div className="tp-card min-w-0 p-3 sm:p-4">
              <div className="grid place-items-center rounded-xl border border-blue-surface bg-sky-tint px-5 py-5 sm:py-7">
                <picture>
                  <source srcSet="/brand/mascot-phone.webp" type="image/webp" />
                  <img src="/brand/mascot-phone.png" width={465} height={480} alt="TransPaper 吉祥物手持手机" decoding="async" className="h-auto w-40 sm:w-56" />
                </picture>
              </div>
              <ul className="divide-y divide-border px-2 pt-2 sm:px-3">
                {features.map(({ icon: Icon, label }) => (
                  <li key={label} className="flex items-center gap-3 py-3 text-sm font-semibold">
                    <Icon className="size-4 shrink-0 text-blue-accent" aria-hidden="true" />
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <div className="mt-8 grid items-start gap-5 sm:mt-12 lg:grid-cols-2">
            <section className="tp-card p-5 sm:p-7" aria-labelledby="release-highlights">
              <h2 id="release-highlights" className="font-display text-2xl font-bold tracking-tight">v{release.latestVersion} 更新亮点</h2>
              <ul className="mt-4 list-disc space-y-3 pl-5 text-sm leading-6 text-ink-secondary marker:text-blue-accent">
                {release.releaseNotes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            </section>

            <section className="tp-card p-5 sm:p-7" aria-labelledby="install-guide">
              <h2 id="install-guide" className="font-display text-2xl font-bold tracking-tight">3 步完成安装</h2>
              <ol role="list" className="mt-4 space-y-4">
                {installSteps.map(({ title, description }, index) => (
                  <li key={title} className="flex items-start gap-3">
                    <span aria-hidden="true" className="rounded-md bg-blue-surface px-2 py-1 font-mono text-xs font-semibold text-blue-800">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div>
                      <h3 className="text-sm font-bold">{title}</h3>
                      <p className="mt-1 text-sm leading-6 text-ink-secondary">{description}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>
      </main>

      <FooterCTA />
    </div>
  );
}
