import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { auth } from '../../../lib/auth';
import { db } from '../../../lib/db';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function POST(req: Request) {
  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const category = text(body?.category);
  const content = text(body?.content) || text(body?.description);
  if (!category || !content || category.length > 4000 || content.length > 4000) {
    return NextResponse.json({ success: false, error: '请填写反馈类别和内容，限 4000 字符' }, { status: 400 });
  }

  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  const id = randomUUID();
  db.prepare(`
    INSERT INTO user_feedback (
      id, user_id, user_email, category, content, contact, app_version, platform, device_model, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, session?.user.id ?? null, session?.user.email ?? null, category, content, text(body?.contact),
    text(body?.appVersion), text(body?.platform), text(body?.deviceModel), Date.now(),
  );

  return NextResponse.json({ success: true, id });
}
