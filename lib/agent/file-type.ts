import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { IMAGE_MEDIA_TYPES, type ImageMediaType } from './llm-transport';
import { spawnAsync } from './paper-extract-utils';

const SUPPORTED_EXTENSIONS = new Set([
  '.pdf', '.docx', '.txt', '.md', '.html', '.htm',
  '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.bmp', '.gif',
]);

const CONVERTIBLE_IMAGE_EXTENSIONS = new Set(['.heic', '.heif', '.bmp', '.gif']);

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/bmp': '.bmp',
  'image/x-ms-bmp': '.bmp',
  'image/gif': '.gif',
  'text/html': '.html',
  'application/xhtml+xml': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
};

const MAX_DIRECT_IMAGE_BYTES = 3 * 1024 * 1024;

export function isImageExtension(ext: string): boolean {
  const lower = ext.toLowerCase();
  return Boolean(IMAGE_MEDIA_TYPES[lower]) || CONVERTIBLE_IMAGE_EXTENSIONS.has(lower);
}

export function isTextExtension(ext: string): boolean {
  const lower = ext.toLowerCase();
  return lower === '.txt' || lower === '.md' || lower === '.html' || lower === '.htm';
}

export function extensionFromMimeType(mimeType?: string | null): string | undefined {
  if (!mimeType) return undefined;
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase();
  if (!normalized) return undefined;
  return MIME_TO_EXT[normalized];
}

export function sniffExtensionFromBytes(bytes: Buffer): string | undefined {
  if (!bytes.length) return undefined;

  const head = bytes.subarray(0, Math.min(bytes.length, 1024));
  if (head.includes(Buffer.from('%PDF-'))) return '.pdf';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return '.png';
  if (
    bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) return '.webp';
  if (bytes.length >= 6) {
    const gif = bytes.subarray(0, 6).toString('ascii');
    if (gif === 'GIF87a' || gif === 'GIF89a') return '.gif';
  }
  if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) return '.bmp';
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii').toLowerCase();
    if (/^(?:heic|heix|hevc|hevx|mif1|msf1|heim|heis|hevm|hevs)$/.test(brand)) return '.heic';
  }
  if (
    bytes.length >= 4
    && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  ) {
    if (bytes.includes(Buffer.from('word/document.xml'))) return '.docx';
  }

  // Fallback UTF-8 text / HTML detection for buffers without binary signatures.
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  let controlCount = 0;
  for (const byte of sample) {
    if (byte === 0) return undefined;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) controlCount++;
  }
  if (sample.length > 0 && controlCount / sample.length <= 0.02) {
    const preview = sample.toString('utf8').trimStart().toLowerCase();
    if (preview) {
      if (preview.startsWith('<!doctype html') || preview.startsWith('<html')) return '.html';
      return '.txt';
    }
  }
  return undefined;
}

export function resolveUploadFileName(
  fileName: string,
  content?: string | Buffer | Uint8Array,
  mimeType?: string | null,
): { fileName: string; ext: string } {
  const trimmed = (fileName || '').trim() || '试卷文档';
  const rawExt = extname(trimmed).toLowerCase();
  const bytes = content === undefined
    ? undefined
    : typeof content === 'string'
      ? undefined
      : (Buffer.isBuffer(content) ? content : Buffer.from(content));

  const sniffed = bytes
    ? sniffExtensionFromBytes(bytes)
    : typeof content === 'string' && content.trim()
      ? (/^\s*(?:<!doctype\s+html|<html\b)/i.test(content) ? '.html' : '.txt')
      : undefined;
  const fromMime = extensionFromMimeType(mimeType);

  // If bytes reveal an actual image format that differs from the claimed image extension
  // (e.g. PNG bytes named .jpg), prefer the real image format so Vision APIs accept it.
  if (sniffed && isImageExtension(sniffed) && isImageExtension(rawExt)) {
    const canonicalRaw = rawExt === '.jpeg' ? '.jpg' : rawExt;
    if (canonicalRaw !== sniffed) {
      const stem = trimmed.slice(0, trimmed.length - rawExt.length) || '试卷图片';
      return { fileName: `${stem}${sniffed}`, ext: sniffed };
    }
  }

  if (SUPPORTED_EXTENSIONS.has(rawExt)) {
    return { fileName: trimmed, ext: rawExt };
  }

  const resolvedExt = sniffed || fromMime;
  if (!resolvedExt) {
    return { fileName: trimmed, ext: rawExt };
  }

  // Replace generic/unknown extensions like .bin or append when extensionless.
  const stem = rawExt && rawExt.length <= 10
    ? trimmed.slice(0, trimmed.length - rawExt.length)
    : trimmed;
  return {
    fileName: `${stem || '试卷文档'}${resolvedExt}`,
    ext: resolvedExt,
  };
}

export async function normalizeImageForLlm(
  bytes: Buffer,
  ext: string,
): Promise<{ bytes: Buffer; mediaType: ImageMediaType }> {
  const lower = ext.toLowerCase();
  const sniffed = sniffExtensionFromBytes(bytes);
  const effectiveExt = sniffed && isImageExtension(sniffed) ? sniffed : lower;
  const directMediaType = IMAGE_MEDIA_TYPES[effectiveExt];

  if (directMediaType && bytes.byteLength <= MAX_DIRECT_IMAGE_BYTES) {
    return { bytes, mediaType: directMediaType };
  }

  const directory = await mkdtemp(join(tmpdir(), 'tpaper-img-norm-'));
  const inputPath = join(directory, `input${effectiveExt || '.img'}`);
  const outputPath = join(directory, 'normalized.jpg');
  try {
    await writeFile(inputPath, bytes);
    const pyScript = `import sys
from PIL import Image, ImageOps
img = Image.open(sys.argv[1])
img = ImageOps.exif_transpose(img)
if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
    bg = Image.new('RGB', img.size, (255, 255, 255))
    rgba = img.convert('RGBA')
    bg.paste(rgba, mask=rgba.split()[-1])
    img = bg
elif img.mode != 'RGB':
    img = img.convert('RGB')
img.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
img.save(sys.argv[2], format='JPEG', quality=88, optimize=True)`;
    const pyResult = await spawnAsync('python3', ['-c', pyScript, inputPath, outputPath], {
      cwd: directory,
      timeout: 20_000,
    });
    if (pyResult.status === 0) {
      const converted = await readFile(outputPath).catch(() => undefined);
      if (converted?.length) return { bytes: converted, mediaType: 'image/jpeg' };
    }

    const convertResult = await spawnAsync(
      'convert',
      [inputPath, '-auto-orient', '-background', 'white', '-alpha', 'remove', '-resize', '2048x2048>', '-quality', '88', `jpeg:${outputPath}`],
      { cwd: directory, timeout: 20_000 },
    );
    if (convertResult.status === 0) {
      const converted = await readFile(outputPath).catch(() => undefined);
      if (converted?.length) return { bytes: converted, mediaType: 'image/jpeg' };
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  if (directMediaType) {
    return { bytes, mediaType: directMediaType };
  }
  throw new Error(`图片格式（${effectiveExt || '未知'}）暂无法识别，请转换为 JPG 或 PNG 后上传`);
}
