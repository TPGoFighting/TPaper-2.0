import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BillingSession } from './admin';
import { auth } from './auth';

const tokenTtlMs = 15 * 60 * 1000;

type UploadUser = { id: string; email: string; emailVerified: boolean };

function getUploadTokenSecret() {
  return process.env.BETTER_AUTH_SECRET || process.env.TPAPER_UPLOAD_TOKEN_SECRET
    || (process.env.NODE_ENV === 'production' ? '' : 'tpaper-upload-token-dev-secret');
}

export function signUploadToken({ id, email, emailVerified }: UploadUser): string | null {
  const secret = getUploadTokenSecret();
  if (!secret) return null;

  const payload = Buffer.from(JSON.stringify({ uid: id, email, emailVerified, exp: Date.now() + tokenTtlMs }))
    .toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyUploadToken(token: string): { user: UploadUser } | null {
  const secret = getUploadTokenSecret();
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!secret || !match) return null;

  const [, payload, sig] = match;
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;

  try {
    const { uid, email, emailVerified, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof uid !== 'string' || typeof email !== 'string' || typeof emailVerified !== 'boolean'
      || !Number.isFinite(exp) || exp <= Date.now()) return null;
    return { user: { id: uid, email, emailVerified } };
  } catch {
    return null;
  }
}

export async function resolveUploadSession(req: Request): Promise<BillingSession> {
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  if (session) return session;

  const token = /^Bearer (\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  return token ? verifyUploadToken(token) as BillingSession : null;
}

export function getDirectUploadOrigin() {
  const origin = process.env.TPAPER_UPLOAD_ORIGIN?.trim();
  return origin
    ? origin.replace(/\/+$/, '')
    : process.env.NODE_ENV === 'production' ? 'https://up.transpaper.space:8443' : '';
}
