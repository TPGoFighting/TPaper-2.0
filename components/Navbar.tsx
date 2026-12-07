'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

interface NavbarProps {
  onOpenDemo?: () => void;
}

interface PublicPlatformInfo {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  announcement: string;
}

interface Profile {
  name: string;
  email: string;
  isAdmin: boolean;
}

const links = [
  { href: '/#before-after', label: '核心能力' },
  { href: '/#how-it-works', label: '工作流' },
  { href: '/study', label: '学习记录' },
  { href: '/pricing', label: '会员' },
  { href: '/download', label: '下载 App' },
];

export function Navbar({ onOpenDemo }: NavbarProps) {
  const [platformInfo, setPlatformInfo] = useState<PublicPlatformInfo | null>(null);
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [signOutState, setSignOutState] = useState<'idle' | 'pending' | 'failed'>('idle');

  useEffect(() => {
    let active = true;
    fetch('/api/platform/public', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicPlatformInfo | null) => {
        if (active && data) setPlatformInfo(data);
      })
      .catch(() => {});
    fetch('/api/me/profile', { credentials: 'include', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((data: { profile: Profile } | null) => {
        if (active) setProfile(data?.profile ?? null);
      });
    return () => {
      active = false;
    };
  }, []);

  async function signOut() {
    setSignOutState('pending');
    try {
      const res = await fetch('/api/auth/sign-out', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) throw new Error();
      setProfile(null);
      setSignOutState('idle');
    } catch {
      setSignOutState('failed');
    }
  }

  const bannerText = platformInfo?.maintenanceMode
    ? (platformInfo.maintenanceMessage || '系统维护中，请稍后再试')
    : platformInfo?.announcement?.trim();
  const accountName = profile?.name.trim() || profile?.email;

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-200 bg-white/90 backdrop-blur-md">
      {bannerText ? (
        <div
          className={`w-full px-4 py-1.5 text-center text-xs font-medium ${
            platformInfo?.maintenanceMode
              ? 'bg-amber-500 text-slate-950'
              : 'bg-slate-900 text-white'
          }`}
        >
          {bannerText}
        </div>
      ) : null}
      <div className="mx-auto grid max-w-6xl grid-cols-[1fr_auto] items-center px-4 md:h-16 md:grid-cols-[1fr_auto_1fr] md:gap-6 md:px-6">
        <Link href="/" className="col-start-1 row-start-1 flex h-14 w-fit items-center gap-2">
          <picture>
            <source srcSet="/brand/tp-logo.webp" type="image/webp" />
            <img src="/brand/tp-logo.png" alt="" width={32} height={32} loading="lazy" decoding="async" className="size-8 object-contain" />
          </picture>
          <span className="font-display text-xl font-bold tracking-tight text-ink">tpaper</span>
        </Link>

        <nav aria-label="主导航" className="col-span-2 col-start-1 row-start-2 flex h-10 items-stretch justify-center gap-4 md:col-span-1 md:col-start-2 md:row-start-1 md:h-full md:gap-6">
          {links.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              className="relative flex items-center whitespace-nowrap text-sm font-semibold text-ink-secondary after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:origin-left after:scale-x-0 after:bg-blue-border after:content-[''] hover:text-ink hover:after:scale-x-100 focus-visible:after:scale-x-100 motion-safe:after:transition-transform motion-safe:after:duration-150"
            >
              {label}
            </Link>
          ))}
        </nav>

        <div className="col-start-2 row-start-1 flex items-center gap-2 justify-self-end md:col-start-3">
          {onOpenDemo ? (
            <button type="button" onClick={onOpenDemo}
              className="btn-primary group whitespace-nowrap px-3.5 py-2 text-sm md:px-4">
              立即试做
              <ArrowRight aria-hidden="true" className="size-4 motion-safe:transition-transform motion-safe:duration-150 motion-safe:group-hover:translate-x-0.5" />
            </button>
          ) : (
            <Link href="/" className="btn-primary whitespace-nowrap px-3.5 py-2 text-sm md:px-4">
              体验网页版
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          )}
          {profile ? (
            <div className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold">
              {profile.isAdmin ? (
                <Link href="/admin" title={accountName} className="max-w-12 truncate hover:text-blue-accent md:max-w-20 lg:max-w-28">{accountName}</Link>
              ) : (
                <span title={accountName} className="max-w-12 truncate md:max-w-20 lg:max-w-28">{accountName}</span>
              )}
              <button type="button" onClick={signOut} disabled={signOutState === 'pending'} className="text-ink-secondary hover:text-blue-accent">
                {signOutState === 'failed' ? '重试退出' : '退出'}
              </button>
            </div>
          ) : profile === null ? (
            <Link href="/login" className="btn-secondary whitespace-nowrap px-3 py-2 text-sm">登录</Link>
          ) : null}
        </div>
      </div>
    </header>
  );
}
