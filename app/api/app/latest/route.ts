import { NextResponse } from 'next/server';
import { getLatestAppRelease } from '../../../../lib/app-release';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  const { latestVersion, runtimeVersion, versionCode, apkUrl, releaseNotes } = getLatestAppRelease();

  return NextResponse.json(
    { success: true, latestVersion, runtimeVersion, versionCode, apkUrl, releaseNotes },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
