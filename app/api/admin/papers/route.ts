import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import { createAdminPaper, listAdminPapers } from '../../../../lib/agent/orchestrator';
import { db } from '../../../../lib/db';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const owners = new Map<string, { email: string; name: string }>();
  for (const row of db.prepare<[], { id: string; email: string; name: string }>('SELECT id, email, name FROM user').all()) {
    owners.set(row.id, { email: row.email, name: row.name });
  }

  const papers = listAdminPapers().map((paper) => {
    const owner = paper.ownerId ? owners.get(paper.ownerId) : undefined;
    return {
      ...paper,
      ownerEmail: owner?.email ?? null,
      ownerName: owner?.name ?? null,
    };
  });

  return NextResponse.json({ success: true, papers }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title) {
    return NextResponse.json({ success: false, error: '试卷标题不能为空' }, { status: 400 });
  }

  const ownerId = typeof body.ownerId === 'string' && body.ownerId.trim() ? body.ownerId.trim() : guard.user.id;
  const created = createAdminPaper({
    id: typeof body.id === 'string' ? body.id : undefined,
    title,
    subject: typeof body.subject === 'string' ? body.subject : undefined,
    grade: typeof body.grade === 'string' ? body.grade : undefined,
    school: typeof body.school === 'string' ? body.school : undefined,
    description: typeof body.description === 'string' ? body.description : undefined,
    durationMinutes: typeof body.durationMinutes === 'number' ? body.durationMinutes : Number(body.durationMinutes),
    totalPoints: typeof body.totalPoints === 'number' ? body.totalPoints : Number(body.totalPoints),
    accessTier: typeof body.accessTier === 'string' ? body.accessTier : undefined,
    questions: Array.isArray(body.questions) ? body.questions : [],
  }, ownerId);

  recordAdminAudit(guard.user, 'paper.create', 'paper', created.id, { title: created.title, ownerId });
  return NextResponse.json({ success: true, paper: created }, { status: 201 });
}
