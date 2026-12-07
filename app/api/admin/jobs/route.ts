import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import { deleteAdminJob, listAdminJobs } from '../../../../lib/agent/orchestrator';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const limit = Number(new URL(req.url).searchParams.get('limit') || '100');
  const jobs = listAdminJobs(Number.isFinite(limit) ? limit : 100);
  return NextResponse.json({ success: true, jobs }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function DELETE(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const pruneFailed = params.get('pruneFailed') === '1';
  if (pruneFailed) {
    const failed = listAdminJobs(500).filter((j) => j.status === 'failed');
    let deleted = 0;
    for (const job of failed) {
      if (deleteAdminJob(job.id)) deleted++;
    }
    recordAdminAudit(guard.user, 'jobs.pruneFailed', 'job', '', { deleted });
    return NextResponse.json({ success: true, deleted });
  }

  const id = params.get('id')?.trim() || '';
  if (!id) {
    return NextResponse.json({ success: false, error: '缺少任务 id' }, { status: 400 });
  }
  const removed = deleteAdminJob(id);
  if (!removed) {
    return NextResponse.json({ success: false, error: '任务不存在' }, { status: 404 });
  }
  recordAdminAudit(guard.user, 'job.delete', 'job', id);
  return NextResponse.json({ success: true, id });
}
