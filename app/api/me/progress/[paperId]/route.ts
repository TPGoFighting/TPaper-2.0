import { NextResponse } from 'next/server';
import { auth } from '../../../../../lib/auth';
import {
  getUserPaperProgress,
  InvalidPaperIdError,
  ProgressTooLargeError,
  upsertUserPaperProgress,
} from '../../../../../lib/study-sync';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ paperId: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const { paperId } = await params;
  try {
    const item = getUserPaperProgress(session.user.id, paperId);
    return NextResponse.json(
      { success: true, paperId: item?.paperId ?? paperId, item },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof InvalidPaperIdError) {
      return NextResponse.json({ success: false, error: '试卷 ID 格式有误' }, { status: 400 });
    }
    return NextResponse.json({ success: false, error: '读取学习进度失败' }, { status: 500 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ paperId: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const { paperId } = await params;
  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || body.progress === undefined) {
    return NextResponse.json({ success: false, error: '缺少 progress 数据' }, { status: 400 });
  }

  const mode = body.mode === 'merge' ? 'merge' : 'replace';
  const baseUpdatedAt = typeof body.baseUpdatedAt === 'number' ? body.baseUpdatedAt : null;

  try {
    const item = upsertUserPaperProgress(session.user.id, paperId, body.progress, { mode, baseUpdatedAt });
    return NextResponse.json(
      { success: true, paperId: item.paperId, item },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof InvalidPaperIdError) {
      return NextResponse.json({ success: false, error: '试卷 ID 格式有误' }, { status: 400 });
    }
    if (error instanceof ProgressTooLargeError) {
      return NextResponse.json({ success: false, error: '学习进度数据超过 512KB 上限' }, { status: 413 });
    }
    return NextResponse.json({ success: false, error: '保存学习进度失败' }, { status: 500 });
  }
}
