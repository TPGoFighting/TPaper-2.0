import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard } from '../../../../../lib/admin';
import { auth } from '../../../../../lib/auth';
import { chunkDirectory, isChunkCount, isUploadId } from '../chunks';

const maxChunkBytes = 128 * 1024;
const maxBase64Length = Math.ceil(maxChunkBytes / 3) * 4;

export async function POST(req: Request) {
  const body = await req.json().catch(() => null) ?? {};
  const action = body.mode === 'mock-material' || body.mode === 'mock-paper' ? 'mock' : 'upload';
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  const guardBlocked = enforceBillingAndPlatformGuard(session, action, { dryRun: true });
  if (guardBlocked) return guardBlocked;

  const { uploadId, chunkIndex, totalChunks, dataBase64 } = body;
  if (!isUploadId(uploadId) || !isChunkCount(totalChunks)
    || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return NextResponse.json({ success: false, error: '上传标识或分片序号无效' }, { status: 400 });
  }

  if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length > maxBase64Length) {
    return NextResponse.json({ success: false, error: '分片内容无效或超过 128 KiB' }, { status: 400 });
  }
  const data = Buffer.from(dataBase64, 'base64');
  const canonicalBase64 = data.toString('base64');
  if (!data.length || data.length > maxChunkBytes
    || (dataBase64 !== canonicalBase64 && dataBase64 !== canonicalBase64.replace(/=+$/, ''))) {
    return NextResponse.json({ success: false, error: '分片内容无效或超过 128 KiB' }, { status: 400 });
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
