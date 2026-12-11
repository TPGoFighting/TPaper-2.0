import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard } from '../../../../../lib/admin';
import { auth } from '../../../../../lib/auth';
import { getDirectUploadOrigin, signUploadToken } from '../../../../../lib/upload-token';

export async function POST(req: Request) {
  const { mode } = await req.json().catch(() => null) ?? {};
  const action = mode === 'mock-material' || mode === 'mock-paper' ? 'mock' : 'upload';
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  const guardBlocked = enforceBillingAndPlatformGuard(session, action, { dryRun: true });
  if (guardBlocked) return guardBlocked;

  let uploadBaseUrl = getDirectUploadOrigin();
  const token = uploadBaseUrl && session?.user ? signUploadToken(session.user) : null;
  if (!token) uploadBaseUrl = '';

  return NextResponse.json({ success: true, uploadBaseUrl, ...(token ? { token } : {}) });
}
