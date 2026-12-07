import { NextResponse } from 'next/server';
import { auth } from '../../../../../lib/auth';
import {
  InvalidPaperIdError,
  MAX_SYNC_BATCH_ITEMS,
  ProgressTooLargeError,
  syncUserPaperProgressBatch,
} from '../../../../../lib/study-sync';

export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const rawItems = body?.items;
  if (!Array.isArray(rawItems) || rawItems.length > MAX_SYNC_BATCH_ITEMS) {
    return NextResponse.json(
      { success: false, error: `items 必须是数组且每次最多 ${MAX_SYNC_BATCH_ITEMS} 条` },
      { status: 400 },
    );
  }

  const normalizedItems = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return NextResponse.json({ success: false, error: '同步条目格式有误' }, { status: 400 });
    }
    const obj = item as Record<string, unknown>;
    normalizedItems.push({
      paperId: typeof obj.paperId === 'string' ? obj.paperId : '',
      progress: obj.progress,
      dirty: obj.dirty === true,
      baseUpdatedAt: typeof obj.baseUpdatedAt === 'number' ? obj.baseUpdatedAt : null,
    });
  }

  try {
    const items = syncUserPaperProgressBatch(session.user.id, normalizedItems);
    return NextResponse.json(
      { success: true, syncedAt: Date.now(), items },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof InvalidPaperIdError) {
      return NextResponse.json({ success: false, error: '试卷 ID 格式有误' }, { status: 400 });
    }
    if (error instanceof ProgressTooLargeError) {
      return NextResponse.json({ success: false, error: '学习进度数据超过 512KB 上限' }, { status: 413 });
    }
    return NextResponse.json({ success: false, error: '同步学习进度失败' }, { status: 500 });
  }
}
