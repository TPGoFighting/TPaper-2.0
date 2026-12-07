'use client';

import { Suspense, useEffect, useState, type FormEvent, type MouseEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Navbar } from '@/components/Navbar';
import { GitHubLogo, GoogleLogo } from '@/components/SocialBrandIcons';

const modes = [
  { id: 'otp', label: '验证码' },
  { id: 'password', label: '密码登录' },
  { id: 'register', label: '邮箱注册' },
] as const;

type Mode = typeof modes[number]['id'];
type SocialProvider = 'github' | 'google';
type Providers = { emailOtp: boolean; github: boolean; google: boolean };

const input = 'w-full min-w-0 rounded-xl border border-border bg-surface px-3.5 py-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-accent';

function safeNextPath(raw: string | null): string {
  return raw?.startsWith('/') && !raw.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(raw) ? raw : '/';
}

class AuthRequestError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function postAuth(path: string, body: Record<string, string | boolean>) {
  const response = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new AuthRequestError(data?.message || data?.error || '请求失败，请重试', data?.code);
  return data;
}

function LoginForm() {
  const next = safeNextPath(useSearchParams().get('next'));
  const [mode, setMode] = useState<Mode>('otp');
  const [providers, setProviders] = useState<Providers | null>(null);
  const [busy, setBusy] = useState<'submit' | 'otp' | SocialProvider | null>(null);
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [message, setMessage] = useState('');
  const [seconds, setSeconds] = useState(0);
  const coolingDown = seconds > 0;

  useEffect(() => {
    fetch('/api/auth/providers', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((data) => setProviders(data?.providers ?? { emailOtp: false, github: false, google: false }));
  }, []);

  useEffect(() => {
    if (!coolingDown) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      setSeconds(Math.max(0, 60 - Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [coolingDown]);

  async function run(action: NonNullable<typeof busy>, work: () => Promise<void>) {
    setBusy(action);
    setMessage('');
    setNotice('');
    try {
      await work();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '请求失败，请重试');
    } finally {
      setBusy(null);
    }
  }

  function sendOtp(event: MouseEvent<HTMLButtonElement>) {
    if (pendingVerifyEmail) {
      void run('otp', async () => {
        await postAuth('email-otp/send-verification-otp', { email: pendingVerifyEmail, type: 'email-verification' });
        setSeconds(60);
        setNotice('验证码已重新发送至您的邮箱。');
      });
      return;
    }
    const email = event.currentTarget.form?.elements.namedItem('email') as HTMLInputElement | null;
    if (!email?.reportValidity()) return;
    void run('otp', async () => {
      await postAuth('email-otp/send-verification-otp', { email: email.value.trim(), type: 'sign-in' });
      setSeconds(60);
      setNotice('验证码已发送，请查收邮件。');
    });
  }

  function submitVerifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !pendingVerifyEmail) return;
    const otp = String(new FormData(event.currentTarget).get('otp') ?? '').trim();
    void run('submit', async () => {
      await postAuth('email-otp/verify-email', { email: pendingVerifyEmail, otp });
      window.location.assign(next);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (mode === 'otp' && !providers?.emailOtp)) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const confirmPassword = String(form.get('confirmPassword') ?? '');

    if (mode === 'register' && password !== confirmPassword) {
      setMessage('两次输入的密码不一致');
      return;
    }

    void run('submit', async () => {
      if (mode === 'otp') {
        await postAuth('sign-in/email-otp', { email, otp: String(form.get('otp') ?? '') });
        window.location.assign(next);
        return;
      }
      if (mode === 'register') {
        const res = await postAuth('sign-up/email', {
          name: String(form.get('name') ?? '').trim(),
          email,
          password,
        });
        if (!res?.token) {
          setPendingVerifyEmail(email);
          setSeconds(60);
          setNotice('验证码已发送至邮箱，请输入 6 位验证码完成注册。');
          return;
        }
        window.location.assign(next);
        return;
      }
      try {
        await postAuth('sign-in/email', { email, password });
        window.location.assign(next);
      } catch (err) {
        if (err instanceof AuthRequestError && err.code === 'EMAIL_NOT_VERIFIED') {
          setPendingVerifyEmail(email);
          setSeconds(60);
          setNotice('邮箱尚未验证，已发送 6 位验证码至您的邮箱。');
          return;
        }
        throw err;
      }
    });
  }

  function socialLogin(provider: SocialProvider) {
    void run(provider, async () => {
      const data = await postAuth('sign-in/social', { provider, callbackURL: next, disableRedirect: true });
      if (!data?.url) throw new Error('无法发起第三方登录');
      window.location.assign(data.url);
    });
  }

  if (pendingVerifyEmail) {
    return (
      <section className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-tp-card sm:p-8" aria-labelledby="verify-title">
        <h1 id="verify-title" className="mb-2 font-display text-2xl font-bold tracking-tight">验证邮箱</h1>
        <p className="mb-5 text-sm text-ink-secondary">{pendingVerifyEmail}</p>
        <form onSubmit={submitVerifyEmail}>
          <fieldset disabled={busy !== null} className="grid min-w-0 gap-4">
            <div className="flex items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-semibold">
                邮箱验证码
                <input className={input} name="otp" inputMode="numeric" autoComplete="one-time-code"
                  pattern="[0-9]{6}" maxLength={6} required />
              </label>
              <button type="button" className="btn-secondary shrink-0 px-3 py-2.5 text-sm disabled:cursor-default disabled:opacity-50"
                disabled={coolingDown} onClick={sendOtp}>
                {busy === 'otp' ? '发送中…' : coolingDown ? `${seconds} 秒后重发` : '重新发送'}
              </button>
            </div>
            <button type="submit" className="btn-primary text-sm">
              {busy === 'submit' ? '验证中…' : '验证邮箱并登录'}
            </button>
            <button type="button" className="btn-secondary text-sm" onClick={() => {
              setPendingVerifyEmail(null);
              setNotice('');
              setMessage('');
            }}>
              返回修改
            </button>
          </fieldset>
        </form>
        {notice && <p role="status" className="mt-4 text-sm text-blue-accent">{notice}</p>}
        {message && <p role="alert" className="mt-4 text-sm text-semantic-red">{message}</p>}
      </section>
    );
  }

  const socialAction = mode === 'register' ? '注册' : '登录';

  return (
    <section className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-tp-card sm:p-8" aria-labelledby="login-title">
      <h1 id="login-title" className="mb-5 font-display text-2xl font-bold tracking-tight">登录 TransPaper</h1>
      <div role="group" aria-label="登录方式" className="mb-5 grid grid-cols-3 gap-1 rounded-xl bg-surface-subtle p-1">
        {modes.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={mode === id} disabled={busy !== null}
            onClick={() => { setMode(id); setMessage(''); setNotice(''); }}
            className={`rounded-lg px-1.5 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-blue-accent ${mode === id ? 'bg-surface text-ink shadow-tp-card' : 'text-ink-secondary hover:text-ink'}`}>
            {label}
          </button>
        ))}
      </div>

      <form onSubmit={submit}>
        <fieldset disabled={busy !== null} className="grid min-w-0 gap-4">
          {mode === 'register' && (
            <label className="grid gap-1.5 text-sm font-semibold">
              姓名
              <input className={input} name="name" autoComplete="name" required />
            </label>
          )}
          <label className="grid gap-1.5 text-sm font-semibold">
            邮箱
            <input className={input} name="email" type="email" autoComplete="email" required />
          </label>
          {mode === 'otp' ? (
            <div className="flex items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-semibold">
                验证码
                <input className={input} name="otp" inputMode="numeric" autoComplete="one-time-code"
                  pattern="[0-9]{6}" maxLength={6} disabled={!providers?.emailOtp} required />
              </label>
              <button type="button" className="btn-secondary shrink-0 px-3 py-2.5 text-sm disabled:cursor-default disabled:opacity-50"
                disabled={!providers?.emailOtp || coolingDown} onClick={sendOtp}>
                {busy === 'otp' ? '发送中…' : coolingDown ? `${seconds} 秒后重发` : '获取验证码'}
              </button>
            </div>
          ) : (
            <>
              <label className="grid gap-1.5 text-sm font-semibold">
                密码
                <input key={mode} className={input} name="password" type="password" required
                  minLength={mode === 'register' ? 8 : undefined}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
              </label>
              {mode === 'register' && (
                <label className="grid gap-1.5 text-sm font-semibold">
                  确认密码
                  <input className={input} name="confirmPassword" type="password" required
                    minLength={8} autoComplete="new-password" />
                </label>
              )}
            </>
          )}
          {mode === 'otp' && !providers?.emailOtp && (
            <p className="text-sm text-ink-secondary" role="status">{providers ? '邮箱验证码暂不可用' : '正在加载登录方式…'}</p>
          )}
          <button type="submit" className="btn-primary text-sm disabled:cursor-default disabled:opacity-50"
            disabled={mode === 'otp' && !providers?.emailOtp}>
            {busy === 'submit' ? '处理中…' : mode === 'otp' ? '登录 / 注册' : mode === 'register' ? '注册并验证邮箱' : '登录'}
          </button>
        </fieldset>
      </form>

      {(providers?.google || providers?.github) && (
        <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-5">
          {providers.google && (
            <button type="button" disabled={busy !== null} onClick={() => socialLogin('google')}
              className="btn-secondary inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap px-3 py-2.5 text-sm disabled:opacity-50">
              <GoogleLogo />
              {busy === 'google' ? '跳转中…' : `使用 Google ${socialAction}`}
            </button>
          )}
          {providers.github && (
            <button type="button" disabled={busy !== null} onClick={() => socialLogin('github')}
              className="btn-secondary inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap px-3 py-2.5 text-sm disabled:opacity-50">
              <GitHubLogo />
              {busy === 'github' ? '跳转中…' : `使用 GitHub ${socialAction}`}
            </button>
          )}
        </div>
      )}
      {notice && <p role="status" className="mt-4 text-sm text-blue-accent">{notice}</p>}
      {message && <p role="alert" className="mt-4 text-sm text-semantic-red">{message}</p>}
    </section>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <Navbar />
      <main className="flex flex-1 items-start justify-center px-4 py-12 sm:py-20">
        <Suspense>
          <LoginForm />
        </Suspense>
      </main>
    </div>
  );
}
