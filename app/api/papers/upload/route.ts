import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard, getPlatformConfig, isAdminUser } from '../../../../lib/admin';
import { auth } from '../../../../lib/auth';
import { isTextExtension, resolveUploadFileName } from '../../../../lib/agent/file-type';
import { createJob, runGenerationPipeline } from '../../../../lib/agent/orchestrator';
import { parseMockConfig, parseUploadMode } from '../../../../lib/agent/mock-options';
import type { UploadedSourceFile } from '../../../../lib/agent/types';
import { checkRateLimit } from '../../../../lib/rate-limit';

const MAX_UPLOAD_FILES = 30;
const MAX_TOTAL_UPLOAD_BYTES = 62.5 * 1024 * 1024;

async function readUploadedFile(file: File, overrideFileName?: string): Promise<UploadedSourceFile> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const { fileName, ext } = resolveUploadFileName(overrideFileName || file.name, bytes, file.type);
  const isText = isTextExtension(ext) || file.type.toLowerCase().includes('text');
  return {
    fileName,
    mimeType: file.type || undefined,
    content: isText ? bytes.toString('utf8') : bytes,
  };
}

export async function POST(req: Request) {
  const rateLimited = checkRateLimit(req, 'papers-upload', 20, 10 * 60_000);
  if (rateLimited) return rateLimited;

  try {
    const isJson = req.headers.get('content-type')?.toLowerCase().includes('application/json');
    const formData = isJson ? undefined : await req.formData();
    const fields = formData ? {
      text: formData.get('text'),
      fileName: formData.get('fileName'),
      force: formData.get('force'),
      mode: formData.get('mode'),
      mockConfig: formData.get('mockConfig'),
    } : await req.json().catch(() => null) ?? {};
    const uploadedEntries = (formData ? [...formData.getAll('files'), ...formData.getAll('file')] : [])
      .filter((entry): entry is File => entry instanceof File && entry.size > 0);
    const textContent = typeof fields.text === 'string' ? fields.text : '';
    const customFileName = typeof fields.fileName === 'string' ? fields.fileName.trim() : '';
    const force = fields.force === true || fields.force === '1';

    if (uploadedEntries.length === 0 && !textContent.trim()) {
      return NextResponse.json(
        { success: false, error: '请上传试卷文件或输入文本内容' },
        { status: 400 },
      );
    }

    let mode;
    let mockOptions;
    try {
      mode = parseUploadMode(fields.mode);
      if (mode !== 'transcribe') {
        mockOptions = parseMockConfig(fields.mockConfig, mode);
      }
    } catch (error: any) {
      return NextResponse.json(
        { success: false, error: error?.message || '生成参数无效' },
        { status: 400 },
      );
    }

    const maxFiles = Math.min(MAX_UPLOAD_FILES, getPlatformConfig().maxUploadFiles);
    const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
    if (uploadedEntries.length > maxFiles && !isAdminUser(session?.user)) {
      return NextResponse.json(
        { success: false, error: `单次最多上传 ${maxFiles} 个文件` },
        { status: 400 },
      );
    }

    const totalFileBytes = uploadedEntries.reduce((sum, file) => sum + file.size, 0);
    if (totalFileBytes > MAX_TOTAL_UPLOAD_BYTES) {
      return NextResponse.json(
        { success: false, error: '上传文件总大小超过 62.5 MiB 限制' },
        { status: 400 },
      );
    }

    const guardBlocked = enforceBillingAndPlatformGuard(session, mode === 'transcribe' ? 'upload' : 'mock');
    if (guardBlocked) return guardBlocked;

    const overrideFileName = uploadedEntries.length === 1 ? customFileName : undefined;
    const sourceFiles = await Promise.all(uploadedEntries.map((file) => readUploadedFile(file, overrideFileName)));
    if (sourceFiles.length > 0 && textContent.trim()) {
      sourceFiles.push({ fileName: '补充文本.txt', content: textContent, mimeType: 'text/plain' });
    }

    const defaultTextName = mode === 'mock-material' ? '学习资料.txt' : '试卷题目.txt';
    const fileName = customFileName || (
      sourceFiles.length === 1
        ? sourceFiles[0].fileName
        : sourceFiles.length > 1
          ? `${sourceFiles[0].fileName.replace(/\.[^.]+$/, '')} 等 ${sourceFiles.length} 个文件`
          : (textContent ? defaultTextName : '试卷文档.pdf')
    );
    const rawContent: string | Buffer = sourceFiles.length === 1
      ? (typeof sourceFiles[0].content === 'string' ? sourceFiles[0].content : Buffer.from(sourceFiles[0].content))
      : textContent;

    const job = createJob(fileName, rawContent, {
      force: force || mode !== 'transcribe',
      mode,
      mockOptions,
      ...(sourceFiles.length ? { sourceFiles } : {}),
      ...(session?.user.id ? { ownerId: session.user.id } : {}),
    });

    // 启动后台 Agent 流水线
    setImmediate(() => {
      void runGenerationPipeline(job.id).catch((err) => {
        console.error(`Upload pipeline error for job ${job.id}:`, err);
      });
    });

    return NextResponse.json({
      success: true,
      jobId: job.id,
      fileName,
      status: job.status,
      message: '试卷已成功上传并启动多模态解析流水线',
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || '文件上传处理失败' },
      { status: 500 }
    );
  }
}
