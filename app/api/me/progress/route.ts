import { NextResponse } from 'next/server';
import { auth } from '../../../../lib/auth';
import { listUserPaperProgress } from '../../../../lib/study-sync';

export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const items = listUserPaperProgress(session.user.id);
  return NextResponse.json(
    { success: true, items },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}
