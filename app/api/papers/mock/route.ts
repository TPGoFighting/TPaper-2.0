import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard } from '../../../../lib/admin';
import { auth } from '../../../../lib/auth';
import { createJob, getPaperById, runGenerationPipeline } from '../../../../lib/agent/orchestrator';
import { parseMockConfig } from '../../../../lib/agent/mock-options';
import { checkRateLimit } from '../../../../lib/rate-limit';

export async function POST(req: Request) {
  const rateLimited = checkRateLimit(req, 'papers-mock', 20, 10 * 60_000);
  if (rateLimited) return rateLimited;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 });
    }

    const primaryId = typeof body.sourcePaperId === 'string' ? body.sourcePaperId.trim() : '';
    if (!primaryId && (body.sourcePaperId !== undefined || body.sourcePaperIds === undefined)) {
      return NextResponse.json({ success: false, error: '缺少参考试卷编号 sourcePaperId' }, { status: 400 });
    }

    const primaryPaper = primaryId ? getPaperById(primaryId) : undefined;
    if (primaryId && !primaryPaper) {
      return NextResponse.json({ success: false, error: `未找到参考试卷 ${primaryId}` }, { status: 404 });
    }

    let mockOptions;
    try {
      mockOptions = parseMockConfig(body, 'mock-paper');
    } catch (error: any) {
      return NextResponse.json({ success: false, error: error?.message || '模拟卷配置无效' }, { status: 400 });
    }
    const sourcePaperId = primaryId || mockOptions.sourcePaperIds?.[0];
    if (!sourcePaperId) {
      return NextResponse.json({ success: false, error: '缺少参考试卷编号 sourcePaperId' }, { status: 400 });
    }
    const sourcePaper = primaryPaper ?? getPaperById(sourcePaperId);
    if (!sourcePaper) {
      return NextResponse.json({ success: false, error: `未找到参考试卷 ${sourcePaperId}` }, { status: 404 });
    }
    const extraIds = new Set([...(mockOptions.sourcePaperIds ?? []), ...(mockOptions.examRubric?.sourcePaperIds ?? [])]);
    extraIds.delete(sourcePaperId);
    for (const id of extraIds) {
      if (!getPaperById(id)) {
        return NextResponse.json({ success: false, error: `未找到参考试卷 ${id}` }, { status: 404 });
      }
    }
    mockOptions.sourcePaperId = sourcePaperId;

    const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
    const guardBlocked = enforceBillingAndPlatformGuard(session, 'mock');
    if (guardBlocked) return guardBlocked;

    const isWrongReview = Boolean(mockOptions.wrongQuestionIds?.length);
    const sourceCount = Math.max(mockOptions.sourcePaperIds?.length ?? 0, mockOptions.examRubric?.sourcePaperIds.length ?? 0);
    const fileName = sourceCount >= 2
      ? `${mockOptions.examRubric?.subject || sourcePaper.subject || sourcePaper.title}（${sourceCount}卷考情预测卷）`
      : `${sourcePaper.title}${isWrongReview ? '（错题变式卷）' : '（模拟卷）'}`;
    const job = createJob(fileName, undefined, {
      force: true,
      mode: 'mock-paper',
      mockOptions,
      ...(session?.user.id ? { ownerId: session.user.id } : {}),
    });

    setImmediate(() => {
      void runGenerationPipeline(job.id).catch((err) => {
        console.error(`Mock paper pipeline error for job ${job.id}:`, err);
      });
    });

    return NextResponse.json({
      success: true,
      jobId: job.id,
      fileName,
      status: job.status,
      message: '已启动模拟试卷生成流水线',
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || '启动模拟卷生成失败' },
      { status: 500 },
    );
  }
}
