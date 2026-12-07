import { NextResponse } from 'next/server';
import {
  buildManifestPayload,
  buildMultipartResponse,
  getLatestReleaseId,
  isValidPlatform,
  isValidRuntimeVersion,
  resolvePublicOrigin,
} from '../../../../lib/ota/updates';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const platform = req.headers.get('expo-platform') || url.searchParams.get('platform');
  const runtimeVersion =
    req.headers.get('expo-runtime-version') || url.searchParams.get('runtimeVersion');
  const currentUpdateId = req.headers.get('expo-current-update-id')?.trim();

  if (!isValidPlatform(platform)) {
    return NextResponse.json(
      { success: false, error: 'Invalid or missing expo-platform' },
      { status: 400 },
    );
  }
  if (!isValidRuntimeVersion(runtimeVersion)) {
    return NextResponse.json(
      { success: false, error: 'Invalid or missing expo-runtime-version' },
      { status: 400 },
    );
  }

  const releaseId = getLatestReleaseId(runtimeVersion, platform);
  if (!releaseId) {
    return buildMultipartResponse('directive', { type: 'noUpdateAvailable' });
  }

  try {
    const manifest = buildManifestPayload({
      runtimeVersion,
      platform,
      releaseId,
      origin: resolvePublicOrigin(req),
    });

    if (currentUpdateId && currentUpdateId.toLowerCase() === manifest.id.toLowerCase()) {
      return buildMultipartResponse('directive', { type: 'noUpdateAvailable' });
    }

    return buildMultipartResponse('manifest', manifest);
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to build OTA manifest' },
      { status: 500 },
    );
  }
}
