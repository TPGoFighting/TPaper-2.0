import { NextResponse } from 'next/server';
import { extractExamRubric } from '../../../../lib/agent/exam-rubric';
import { parseSourcePaperIds } from '../../../../lib/agent/mock-options';
import { getPaperById } from '../../../../lib/agent/orchestrator';
import { checkRateLimit } from '../../../../lib/rate-limit';
import type { Paper } from '../../../../lib/types/paper';

export async function POST(req: Request) {
  const rateLimited = checkRateLimit(req, 'papers-rubric', 20, 10 * 60_000);
  if (rateLimited) return rateLimited;

  const body = await req.json().catch(() => null);
  let sourcePaperIds: string[];
  let note: string | undefined;
  try {
    sourcePaperIds = parseSourcePaperIds(body?.sourcePaperIds);
    if (sourcePaperIds.length < 2 || sourcePaperIds.length !== body.sourcePaperIds.length) {
      throw new Error('请选择 2 到 5 份不同的参考试卷');
    }
    if (body.note !== undefined) {
      if (typeof body.note !== 'string') throw new Error('补充要求必须是文本');
      note = body.note.trim().slice(0, 300);
    }
  } catch (error) {
    return NextResponse.json({ success: false, error: (error as Error).message }, { status: 400 });
  }

  const papers: Paper[] = [];
  for (const id of sourcePaperIds) {
    const paper = getPaperById(id);
    if (!paper) return NextResponse.json({ success: false, error: `未找到参考试卷 ${id}` }, { status: 404 });
    papers.push(paper);
  }

  const result = await extractExamRubric(papers, note);
  return NextResponse.json({ success: true, ...result });
}
