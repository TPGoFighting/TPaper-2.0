import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import { db } from '../../../../lib/db';
import { isFeedbackStatus, type FeedbackItem, type FeedbackList, type FeedbackSummary } from '../../../../lib/feedback';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const params = new URL(req.url).searchParams;
  const status = params.get('status')?.trim();
  const category = params.get('category')?.trim();
  if (status && !isFeedbackStatus(status)) {
    return NextResponse.json({ success: false, error: '反馈状态无效' }, { status: 400 });
  }

  const filters: string[] = [];
  const values: string[] = [];
  if (status) {
    filters.push('status = ?');
    values.push(status);
  }
  if (category) {
    filters.push('category = ?');
    values.push(category);
  }

  const result = db.transaction((): FeedbackList => {
    const feedback = db.prepare<string[], FeedbackItem>(`
      SELECT id, user_id AS userId, user_email AS userEmail, category, content, contact,
        app_version AS appVersion, platform, device_model AS deviceModel, status, created_at AS createdAt
      FROM user_feedback
      ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
      ORDER BY created_at DESC, rowid DESC
    `).all(...values);
    const summary = db.prepare<[], FeedbackSummary>(`
      SELECT COUNT(*) AS total,
        COUNT(CASE WHEN status = 'open' THEN 1 END) AS open,
        COUNT(CASE WHEN status = 'in_progress' THEN 1 END) AS in_progress,
        COUNT(CASE WHEN status = 'resolved' THEN 1 END) AS resolved
      FROM user_feedback
    `).get()!;
    const categories = db.prepare<[], { category: string }>(
      'SELECT DISTINCT category FROM user_feedback ORDER BY category',
    ).all().map((row) => row.category);
    return { success: true, feedback, summary, categories };
  })();

  return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  const status = body?.status;
  if (!id || !isFeedbackStatus(status)) {
    return NextResponse.json({ success: false, error: '反馈 ID 或状态无效' }, { status: 400 });
  }

  const result = db.prepare('UPDATE user_feedback SET status = ? WHERE id = ?').run(status, id);
  if (!result.changes) {
    return NextResponse.json({ success: false, error: '反馈不存在' }, { status: 404 });
  }
  recordAdminAudit(guard.user, 'feedback.update', 'feedback', id, { status });
  return NextResponse.json({ success: true, id, status });
}

export async function DELETE(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const id = new URL(req.url).searchParams.get('id')?.trim() || '';
  if (!id) {
    return NextResponse.json({ success: false, error: '缺少反馈 id' }, { status: 400 });
  }
  const result = db.prepare('DELETE FROM user_feedback WHERE id = ?').run(id);
  if (!result.changes) {
    return NextResponse.json({ success: false, error: '反馈不存在' }, { status: 404 });
  }
  recordAdminAudit(guard.user, 'feedback.delete', 'feedback', id);
  return NextResponse.json({ success: true, id });
}
