import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard } from '../../../../../lib/admin';
import { resolveUploadSession } from '../../../../../lib/upload-token';
import { chunkDirectory, isChunkCount, isUploadId } from '../chunks';

const maxChunkBytes = 512 * 1024;
const maxBase64Length = Math.ceil(maxChunkBytes / 3) * 4;

function parseChunkInteger(value: string | null) {
  return value !== null && /^\d+$/.test(value) ? Number(value) : NaN;
}

export async function POST(req: Request) {
  const query = req.headers.get('content-type')?.toLowerCase().startsWith('application/octet-stream')
    ? new URL(req.url).searchParams
    : null;
  const body = query ? null : await req.json().catch(() => null) ?? {};
  const mode = query ? query.get('mode') : body.mode;
  const action = mode === 'mock-material' || mode === 'mock-paper' ? 'mock' : 'upload';
  const session = await resolveUploadSession(req);
  const guardBlocked = enforceBillingAndPlatformGuard(session, action, { dryRun: true });
  if (guardBlocked) return guardBlocked;

  const uploadId = query ? query.get('uploadId') : body.uploadId;
  const chunkIndex = query ? parseChunkInteger(query.get('chunkIndex')) : body.chunkIndex;
  const totalChunks = query ? parseChunkInteger(query.get('totalChunks')) : body.totalChunks;
  if (!isUploadId(uploadId) || !isChunkCount(totalChunks)
    || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return NextResponse.json({ success: false, error: '上传标识或分片序号无效' }, { status: 400 });
  }

  let data: Buffer | undefined;
  if (query) {
    data = Buffer.from(await req.arrayBuffer());
  } else {
    const { dataBase64 } = body;
    if (typeof dataBase64 === 'string' && dataBase64 && dataBase64.length <= maxBase64Length) {
      const decoded = Buffer.from(dataBase64, 'base64');
      const canonicalBase64 = decoded.toString('base64');
      if (dataBase64 === canonicalBase64 || dataBase64 === canonicalBase64.replace(/=+$/, '')) {
        data = decoded;
      }
    }
  }
  if (!data?.length || data.length > maxChunkBytes) {
    return NextResponse.json({ success: false, error: '分片内容无效或超过 512 KiB' }, { status: 400 });
  }

  const directory = chunkDirectory(uploadId);
  const partPath = join(directory, `${chunkIndex}.part`);
  const tempPath = `${partPath}.${randomUUID()}.tmp`;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(tempPath, data, { flag: 'wx' });
      // Publish the entire chunk at once, even when retry requests overlap.
      await rename(tempPath, partPath);
    } finally {
      await rm(tempPath, { force: true });
    }
    return NextResponse.json({ success: true, uploadId, chunkIndex });
  } catch (error) {
    console.error('Failed to store upload chunk:', error);
    return NextResponse.json({ success: false, error: '分片保存失败' }, { status: 500 });
  }
}
