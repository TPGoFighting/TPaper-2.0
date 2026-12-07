import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../../lib/admin';
import { deleteAdminPaper, getPaperById, updateAdminPaper } from '../../../../../lib/agent/orchestrator';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  const paper = getPaperById(id);
  if (!paper) {
    return NextResponse.json({ success: false, error: `未找到试卷 ${id}` }, { status: 404 });
  }
  return NextResponse.json({ success: true, paper }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 });
  }

  const patch: Parameters<typeof updateAdminPaper>[1] = {};
  if (typeof body.title === 'string') patch.title = body.title;
  if (typeof body.subject === 'string') patch.subject = body.subject;
  if (typeof body.grade === 'string') patch.grade = body.grade;
  if (typeof body.school === 'string') patch.school = body.school;
  if (typeof body.description === 'string') patch.description = body.description;
  if (typeof body.accessTier === 'string') patch.accessTier = body.accessTier;
  if (body.ownerId !== undefined) patch.ownerId = typeof body.ownerId === 'string' ? body.ownerId : '';
  if (body.durationMinutes !== undefined && Number.isFinite(Number(body.durationMinutes))) {
    patch.durationMinutes = Number(body.durationMinutes);
  }
  if (body.totalPoints !== undefined && Number.isFinite(Number(body.totalPoints))) {
    patch.totalPoints = Number(body.totalPoints);
  }
  if (Array.isArray(body.questions)) {
    patch.questions = body.questions;
  }

  const updated = updateAdminPaper(id, patch);
  if (!updated) {
    return NextResponse.json({ success: false, error: `未找到可编辑的试卷 ${id}` }, { status: 404 });
  }
  recordAdminAudit(guard.user, 'paper.update', 'paper', id, { fields: Object.keys(patch) });
  return NextResponse.json({ success: true, paper: updated });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  const removed = deleteAdminPaper(id);
  if (!removed) {
    return NextResponse.json({ success: false, error: `未找到可删除的试卷 ${id}` }, { status: 404 });
  }
  recordAdminAudit(guard.user, 'paper.delete', 'paper', id);
  return NextResponse.json({ success: true, id });
}
