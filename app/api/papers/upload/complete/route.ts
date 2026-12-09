import { randomUUID } from 'node:crypto';
import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard } from '../../../../../lib/admin';
import { auth } from '../../../../../lib/auth';
import { isTextExtension, resolveUploadFileName } from '../../../../../lib/agent/file-type';
import { createJob, runGenerationPipeline } from '../../../../../lib/agent/orchestrator';
import { parseMockConfig, parseUploadMode } from '../../../../../lib/agent/mock-options';
import type { UploadedSourceFile } from '../../../../../lib/agent/types';
import { chunkDirectory, isChunkCount, isUploadId } from '../chunks';

const MAX_UPLOAD_FILES = 30;
const MAX_TOTAL_UPLOAD_BYTES = 62.5 * 1024 * 1024;

class EmptyUploadError extends Error {}

type ChunkFileEntry = {
  uploadId: string;
  totalChunks: number;
  fileName: string;
  mimeType?: string;
};

function validateChunkEntry(entry: unknown): entry is ChunkFileEntry {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const rec = entry as Record<string, unknown>;
  return isUploadId(rec.uploadId)
    && isChunkCount(rec.totalChunks)
    && typeof rec.fileName === 'string'
    && rec.fileName.trim().length > 0
    && (rec.mimeType === undefined || typeof rec.mimeType === 'string');
}

async function assembleChunks(entry: ChunkFileEntry): Promise<{ file: UploadedSourceFile; byteLength: number }> {
  const directory = chunkDirectory(entry.uploadId);
  const completingDirectory = `${directory}.${randomUUID()}.completing`;
  // Claim the upload so overlapping completion requests cannot consume it twice.
  await rename(directory, completingDirectory);
  const chunks: Buffer[] = [];
  try {
    for (let index = 0; index < entry.totalChunks; index++) {
      chunks.push(await readFile(join(completingDirectory, `${index}.part`)));
    }
  } finally {
    await rm(completingDirectory, { recursive: true, force: true });
  }
  const data = Buffer.concat(chunks);
  if (!data.byteLength) throw new EmptyUploadError('上传的文件内容为空，请重新选择');

  const { fileName, ext } = resolveUploadFileName(entry.fileName.trim(), data, entry.mimeType);
  const isText = isTextExtension(ext) || Boolean(entry.mimeType?.toLowerCase().includes('text'));
  return {
    file: {
      fileName,
      mimeType: entry.mimeType,
      content: isText ? data.toString('utf8') : data,
    },
    byteLength: data.byteLength,
  };
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null) ?? {};
  const { uploadId, totalChunks, fileName, mimeType, files: rawFiles, force, mode: rawMode, mockConfig } = body;

  const isMultiFile = Array.isArray(rawFiles);
  let entries: ChunkFileEntry[];
  if (isMultiFile) {
    if (rawFiles.length < 1 || rawFiles.length > MAX_UPLOAD_FILES || !rawFiles.every(validateChunkEntry)) {
      return NextResponse.json({ success: false, error: '多文件分片清单无效或超出数量限制' }, { status: 400 });
    }
    const uniqueIds = new Set(rawFiles.map((item) => item.uploadId));
    if (uniqueIds.size !== rawFiles.length) {
      return NextResponse.json({ success: false, error: '多文件分片包含重复的上传标识' }, { status: 400 });
    }
    if (fileName !== undefined && (typeof fileName !== 'string' || !fileName.trim())) {
      return NextResponse.json({ success: false, error: '上传文件名无效' }, { status: 400 });
    }
    entries = rawFiles;
  } else {
    const single = { uploadId, totalChunks, fileName, mimeType };
    if (!validateChunkEntry(single)) {
      return NextResponse.json({ success: false, error: '上传标识、分片数量或文件信息无效' }, { status: 400 });
    }
    entries = [single];
  }

  let mode;
  let mockOptions;
  try {
    mode = parseUploadMode(rawMode);
    if (mode !== 'transcribe') {
      mockOptions = parseMockConfig(mockConfig, mode);
    }
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || '生成参数无效' }, { status: 400 });
  }

  try {
    const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
    const guardBlocked = enforceBillingAndPlatformGuard(session, mode === 'transcribe' ? 'upload' : 'mock');
    if (guardBlocked) return guardBlocked;

    let totalBytes = 0;
    const sourceFiles: UploadedSourceFile[] = [];
    for (const entry of entries) {
      const assembled = await assembleChunks(entry);
      totalBytes += assembled.byteLength;
      if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
        return NextResponse.json({ success: false, error: '上传文件总大小超过 62.5 MiB 限制' }, { status: 400 });
      }
      sourceFiles.push(assembled.file);
    }

    const customName = typeof fileName === 'string' && fileName.trim() ? fileName.trim() : undefined;
    const jobFileName = customName || (
      sourceFiles.length === 1
        ? sourceFiles[0].fileName
        : `${sourceFiles[0].fileName.replace(/\.[^.]+$/, '')} 等 ${sourceFiles.length} 个文件`
    );
    const job = createJob(jobFileName, sourceFiles.length === 1 ? sourceFiles[0].content : undefined, {
      force: force === true || mode !== 'transcribe',
      mode,
      mockOptions,
      ...(sourceFiles.length ? { sourceFiles } : {}),
      ...(session?.user.id ? { ownerId: session.user.id } : {}),
    });

    setImmediate(() => {
      void runGenerationPipeline(job.id).catch((error) => {
        console.error(`Upload pipeline error for job ${job.id}:`, error);
      });
    });

    return NextResponse.json({
      success: true,
      jobId: job.id,
      fileName: jobFileName,
      status: job.status,
      message: '试卷已成功上传并启动多模态解析流水线',
    });
  } catch (error) {
    if (error instanceof EmptyUploadError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return NextResponse.json({ success: false, error: '上传分片缺失，请重新上传' }, { status: 400 });
    }
    console.error('Failed to complete chunked upload:', error);
    return NextResponse.json({ success: false, error: '文件上传处理失败' }, { status: 500 });
  }
}
