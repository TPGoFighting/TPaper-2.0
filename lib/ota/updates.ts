import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type OtaPlatform = 'android' | 'ios';

interface ExportAsset {
  path: string;
  ext: string;
}

interface ExportPlatformMetadata {
  bundle: string;
  assets?: ExportAsset[];
}

interface ExportMetadata {
  fileMetadata?: Partial<Record<OtaPlatform, ExportPlatformMetadata>>;
}

export interface ManifestAsset {
  hash: string;
  key: string;
  fileExtension: string;
  contentType: string;
  url: string;
}

export interface ExpoUpdateManifest {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  launchAsset: ManifestAsset;
  assets: ManifestAsset[];
  metadata: Record<string, unknown>;
  extra: {
    expoClient?: Record<string, unknown>;
  };
}

const MIME_TYPES: Record<string, string> = {
  js: 'application/javascript',
  hbc: 'application/javascript',
  bundle: 'application/javascript',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  json: 'application/json',
};

export function getOtaRootDir(): string {
  return path.resolve(process.env.TPAPER_OTA_DIR || path.join(process.cwd(), 'data', 'ota'));
}

export function isValidRuntimeVersion(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(value) && value !== '.' && value !== '..';
}

export function isValidPlatform(value: string | null | undefined): value is OtaPlatform {
  return value === 'android' || value === 'ios';
}

export function isValidReleaseId(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9]+$/.test(value);
}

export function resolveSafeSubpath(baseDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    return null;
  }
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, relativePath);
  if (!resolved.startsWith(base + path.sep)) {
    return null;
  }
  return resolved;
}

export function getMimeType(extOrName: string): string {
  const clean = extOrName.replace(/^\./, '').toLowerCase();
  return MIME_TYPES[clean] || 'application/octet-stream';
}

export function sha256Base64Url(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('base64url');
}

export function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function md5Hex(buffer: Buffer): string {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

export function sha256ToUuid(hex: string): string {
  const clean = hex.toLowerCase().slice(0, 32);
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20, 32)}`;
}

export function resolvePublicOrigin(req: Request): string {
  const envOrigin = process.env.TPAPER_PUBLIC_ORIGIN?.trim();
  if (envOrigin) {
    return envOrigin.replace(/\/+$/, '');
  }
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.get('host')?.split(',')[0]?.trim() || '';
  if (!host || /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    return 'https://transpaper.space';
  }
  const cfVisitor = req.headers.get('cf-visitor') || '';
  const proto =
    cfVisitor.includes('"https"') || host === 'transpaper.space' || host.endsWith('.transpaper.space') || host.endsWith('.tpgofighting.top')
      ? 'https'
      : req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  return `${proto}://${host}`;
}

export function getLatestReleaseId(runtimeVersion: string, platform: OtaPlatform): string | null {
  const platformDir = path.join(getOtaRootDir(), runtimeVersion, platform);
  if (!fs.existsSync(platformDir)) return null;

  const candidates = fs
    .readdirSync(platformDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isValidReleaseId(entry.name))
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(platformDir, name, 'metadata.json')))
    .sort((a, b) => Number(b) - Number(a) || b.localeCompare(a));

  return candidates[0] ?? null;
}

function buildAssetUrl(
  origin: string,
  runtimeVersion: string,
  platform: OtaPlatform,
  releaseId: string,
  assetPath: string,
): string {
  const params = new URLSearchParams({
    runtimeVersion,
    platform,
    release: releaseId,
    asset: assetPath,
  });
  return `${origin}/api/ota/assets?${params.toString()}`;
}

export function buildManifestPayload({
  runtimeVersion,
  platform,
  releaseId,
  origin,
}: {
  runtimeVersion: string;
  platform: OtaPlatform;
  releaseId: string;
  origin: string;
}): ExpoUpdateManifest {
  const releaseDir = path.join(getOtaRootDir(), runtimeVersion, platform, releaseId);
  const metadataPath = path.join(releaseDir, 'metadata.json');
  const metadataRaw = fs.readFileSync(metadataPath);
  const metadataJson = JSON.parse(metadataRaw.toString('utf8')) as ExportMetadata;
  const platformMeta = metadataJson.fileMetadata?.[platform];
  if (!platformMeta?.bundle) {
    throw new Error(`Missing ${platform} bundle entry in metadata.json`);
  }

  const bundleFile = resolveSafeSubpath(releaseDir, platformMeta.bundle);
  if (!bundleFile || !fs.existsSync(bundleFile)) {
    throw new Error(`Missing launchAsset bundle at ${platformMeta.bundle}`);
  }
  const bundleBytes = fs.readFileSync(bundleFile);
  const bundleExt = path.extname(platformMeta.bundle) || '.bundle';

  const launchAsset: ManifestAsset = {
    hash: sha256Base64Url(bundleBytes),
    key: md5Hex(bundleBytes),
    fileExtension: bundleExt.startsWith('.') ? bundleExt : `.${bundleExt}`,
    contentType: 'application/javascript',
    url: buildAssetUrl(origin, runtimeVersion, platform, releaseId, platformMeta.bundle),
  };

  const assets: ManifestAsset[] = (platformMeta.assets ?? []).map((item) => {
    const assetFile = resolveSafeSubpath(releaseDir, item.path);
    if (!assetFile || !fs.existsSync(assetFile)) {
      throw new Error(`Missing asset file at ${item.path}`);
    }
    const bytes = fs.readFileSync(assetFile);
    const cleanExt = item.ext.replace(/^\./, '');
    return {
      hash: sha256Base64Url(bytes),
      key: md5Hex(bytes),
      fileExtension: cleanExt ? `.${cleanExt}` : '.bin',
      contentType: getMimeType(cleanExt),
      url: buildAssetUrl(origin, runtimeVersion, platform, releaseId, item.path),
    };
  });

  let expoClient: Record<string, unknown> | undefined;
  const expoConfigPath = path.join(releaseDir, 'expoConfig.json');
  if (fs.existsSync(expoConfigPath)) {
    expoClient = JSON.parse(fs.readFileSync(expoConfigPath, 'utf8')) as Record<string, unknown>;
  }

  const manifestIdentity = Buffer.concat([
    Buffer.from(`${runtimeVersion}\0${platform}\0${releaseId}\0`, 'utf8'),
    metadataRaw,
  ]);

  return {
    id: sha256ToUuid(sha256Hex(manifestIdentity)),
    createdAt: fs.statSync(metadataPath).mtime.toISOString(),
    runtimeVersion,
    launchAsset,
    assets,
    metadata: {},
    extra: expoClient ? { expoClient } : {},
  };
}

export function buildMultipartResponse(partName: 'manifest' | 'directive', jsonPayload: object): Response {
  const boundary = `tpaper-ota-${crypto.randomBytes(12).toString('hex')}`;
  const jsonBody = JSON.stringify(jsonPayload);
  const body = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="${partName}"`,
    'Content-Type: application/json; charset=utf-8',
    '',
    jsonBody,
    `--${boundary}--`,
    '',
  ].join('\r\n');

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': `multipart/mixed; boundary=${boundary}`,
      'expo-protocol-version': '1',
      'expo-sfv-version': '0',
      'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate',
    },
  });
}
