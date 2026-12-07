import { expo } from '@better-auth/expo';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins';
import { db } from './db';
import { getAuthEnv, getPublicOrigin } from './env';
import { isEmailDeliveryConfigured, sendVerificationOtpEmail } from './mailer';

const authBaseUrl = getAuthEnv().baseUrl;
const trustedOrigins = [...new Set([
  'tpaper://',
  authBaseUrl,
  getPublicOrigin(),
  'https://transpaper.space',
  'https://tpaper.tpgofighting.top',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'exp://',
].filter(Boolean))];

const authSecret = process.env.BETTER_AUTH_SECRET;
const githubId = process.env.GITHUB_CLIENT_ID;
const githubSecret = process.env.GITHUB_CLIENT_SECRET;
const googleId = process.env.GOOGLE_CLIENT_ID;
const googleSecret = process.env.GOOGLE_CLIENT_SECRET;
const github = githubId && githubSecret ? { clientId: githubId, clientSecret: githubSecret } : undefined;
const google = googleId && googleSecret ? { clientId: googleId, clientSecret: googleSecret } : undefined;

export function getAuthProviders() {
  return {
    email: true,
    emailOtp: isEmailDeliveryConfigured(),
    github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
    google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  };
}

export const authProviders = getAuthProviders();

export const DEFAULT_ADMIN_EMAIL = 'a2897378856@gmail.com';

export function isRegistrationEnabled(): boolean {
  try {
    const row = db.prepare<[string], { value: string }>('SELECT value FROM system_settings WHERE key = ?')
      .get('platform_config');
    if (!row?.value) return true;
    const parsed = JSON.parse(row.value) as { registrationEnabled?: unknown };
    return parsed.registrationEnabled !== false;
  } catch {
    return true;
  }
}

const requireEmailVerification = isEmailDeliveryConfigured();

export const auth = betterAuth({
  database: db,
  baseURL: authBaseUrl,
  secret: authSecret || 'tpaper-dev-fallback-secret-change-in-prod-32chars',
  // A public development secret cannot establish ownership of an email address.
  disabledPaths: authSecret ? [] : ['/verify-email'],
  emailAndPassword: { enabled: true, requireEmailVerification },
  emailVerification: {
    autoSignInAfterVerification: true,
    sendOnSignUp: true,
    sendOnSignIn: true,
  },
  account: { accountLinking: { enabled: true, trustedProviders: ['google', 'github'] } },
  socialProviders: {
    ...(github && { github }),
    ...(google && { google }),
  },
  advanced: {
    ipAddress: {
      ipAddressHeaders: ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'],
    },
  },
  plugins: [expo(), emailOTP({
    otpLength: 6,
    expiresIn: 300,
    allowedAttempts: 5,
    disableSignUp: false,
    overrideDefaultEmailVerification: true,
    sendVerificationOnSignUp: true,
    storeOTP: 'hashed',
    sendVerificationOTP: async ({ email, otp, type }) => {
      if (type === 'sign-in' && !isRegistrationEnabled() && !isAdminEmail(email)) {
        const user = db.prepare('SELECT id FROM user WHERE lower(email) = lower(?)').get(email);
        if (!user) throw new APIError('FORBIDDEN', { message: '当前暂未开放新用户注册' });
      }
      if (!isEmailDeliveryConfigured()) {
        throw new APIError('SERVICE_UNAVAILABLE', { message: '尚未配置邮件验证码发信服务' });
      }
      await sendVerificationOtpEmail({ email, otp, type }).catch((err) => {
        console.error('[auth-otp] email delivery failed:', err instanceof Error ? err.message : 'unknown');
        throw new APIError('BAD_GATEWAY', { message: '验证码发送失败，请稍后重试' });
      });
    },
  })],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (
        ctx.path !== '/email-otp/send-verification-otp'
        && ctx.path !== '/sign-up/email'
        && ctx.path !== '/sign-in/email'
      ) return;
      // Better Auth's background helper swallows delivery errors by default.
      return {
        context: {
          context: {
            async runInBackgroundOrAwait(delivery: unknown) {
              await delivery;
            },
          },
        },
      };
    }),
  },
  trustedOrigins,
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          if (!isRegistrationEnabled() && !isAdminEmail(user?.email)) {
            throw new APIError('FORBIDDEN', { message: '当前暂未开放新用户注册' });
          }
        },
      },
    },
  },
});

export function isAdminEmail(email?: string | null): boolean {
  const normalized = email?.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === DEFAULT_ADMIN_EMAIL) return true;
  return Boolean(process.env.ADMIN_EMAILS?.split(',').some(
    (entry) => entry.trim().toLowerCase() === normalized,
  ));
}
