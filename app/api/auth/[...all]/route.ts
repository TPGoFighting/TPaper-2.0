import { toNextJsHandler } from 'better-auth/next-js';
import { NextResponse } from 'next/server';
import { auth, isAdminEmail, isRegistrationEnabled } from '../../../../lib/auth';
import { checkRateLimit } from '../../../../lib/rate-limit';

const handler = toNextJsHandler(auth);

export const GET = handler.GET;

export async function POST(req: Request) {
  const pathname = new URL(req.url).pathname;
  if (pathname.endsWith('/email-otp/send-verification-otp')) {
    const rateLimited = checkRateLimit(req, 'auth-email-otp', 10, 10 * 60_000);
    if (rateLimited) return rateLimited;
  }
  if (pathname.includes('/sign-up/') && !isRegistrationEnabled()) {
    const body = await req.clone().json().catch(() => null) as { email?: string } | null;
    if (!isAdminEmail(body?.email)) {
      return NextResponse.json(
        { message: '当前暂未开放新用户注册', error: '当前暂未开放新用户注册' },
        { status: 403 },
      );
    }
  }
  return handler.POST(req);
}
