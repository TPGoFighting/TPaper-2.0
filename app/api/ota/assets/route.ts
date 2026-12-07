import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  getMimeType,
  getOtaRootDir,
  isValidPlatform,
  isValidReleaseId,
  isValidRuntimeVersion,
  resolveSafeSubpath,
} from '../../../../lib/ota/updates';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const runtimeVersion = url.searchParams.get('runtimeVersion');
  const platform = url.searchParams.get('platform');
  const release = url.searchParams.get('release');
  const asset = url.searchParams.get('asset');

  if (!isValidRuntimeVersion(runtimeVersion) || !isValidPlatform(platform) || !isValidReleaseId(release)) {
    return NextResponse.json({ success: false, error: 'Invalid OTA asset parameters' }, { status: 400 });
  }

  const releaseDir = path.join(getOtaRootDir(), runtimeVersion, platform, release);
  const assetFile = asset ? resolveSafeSubpath(releaseDir, asset) : null;
  if (!assetFile) {
    return NextResponse.json({ success: false, error: 'Invalid asset path' }, { status: 400 });
  }
  if (!fs.existsSync(assetFile) || !fs.statSync(assetFile).isFile()) {
    return NextResponse.json({ success: false, error: 'Asset not found' }, { status: 404 });
  }

  const bytes = fs.readFileSync(assetFile);
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': getMimeType(path.extname(assetFile)),
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
