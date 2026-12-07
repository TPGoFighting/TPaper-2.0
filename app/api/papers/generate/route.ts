import { NextResponse } from 'next/server';
import { enforceBillingAndPlatformGuard, getPlatformConfig, isAdminUser } from '@/lib/admin';
import { auth } from '@/lib/auth';
import { createJob, runGenerationPipeline } from '@/lib/agent/orchestrator';
import { checkRateLimit } from '@/lib/rate-limit';
import { SAMPLE_PAPERS } from '@/lib/sample-papers';

export async function POST(req: Request) {
  const rateLimited = checkRateLimit(req, 'papers-generate', 20, 10 * 60_000);
  if (rateLimited) return rateLimited;

  try {
    const body = await req.json().catch(() => ({}));
    const fileName = body.fileName || '高考物理力学强化.docx';
    const requestedPaperId = typeof body.paperId === 'string' && SAMPLE_PAPERS[body.paperId]
      ? body.paperId
      : undefined;

    const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
    if (!requestedPaperId) {
      const guardBlocked = enforceBillingAndPlatformGuard(session, 'upload');
      if (guardBlocked) return guardBlocked;
    } else {
      const platform = getPlatformConfig();
      if (platform.maintenanceMode && !isAdminUser(session?.user)) {
        return NextResponse.json(
          { success: false, error: platform.maintenanceMessage || '系统维护中，请稍后再试' },
          { status: 503 },
        );
      }
    }

    const job = createJob(
      fileName,
      undefined,
      requestedPaperId || (session?.user.id ? { ownerId: session.user.id } : undefined),
    );

    // 触发后台异步 Agent 流水线
    runGenerationPipeline(job.id).catch((err) => {
      console.error(`Job ${job.id} pipeline error:`, err);
    });

    return NextResponse.json({
      success: true,
      jobId: job.id,
      status: job.status,
      message: 'Agent 生成流水线已启动',
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error.message || '启动生成失败' },
      { status: 500 }
    );
  }
}
