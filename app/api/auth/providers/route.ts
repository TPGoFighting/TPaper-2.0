import { NextResponse } from 'next/server';
import { getAuthProviders } from '../../../../lib/auth';

export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json({ success: true, providers: getAuthProviders() });
}
