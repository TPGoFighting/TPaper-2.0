import { NextResponse } from 'next/server';
import { gradeSubjectiveAnswer } from '../../../../lib/llm/grading';
import { checkRateLimit } from '../../../../lib/rate-limit';

export async function POST(req: Request) {
  const rateLimited = checkRateLimit(req, 'papers-grade', 60, 10 * 60_000);
  if (rateLimited) return rateLimited;

  const body = await req.json().catch(() => null);
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  const answer = typeof body?.answer === 'string' ? body.answer.trim() : '';
  const rawPoints = body?.points;
  const points = typeof rawPoints === 'string' && rawPoints.trim() ? Number(rawPoints) : rawPoints;

  if (!question || !answer || !Number.isFinite(points) || points < 0 || points > 100) {
    return NextResponse.json(
      { success: false, error: '评分请求缺少题目、答案或有效分值' },
      { status: 400 }
    );
  }

  try {
    const grade = await gradeSubjectiveAnswer({
      question,
      answer,
      referenceAnswer: body.referenceAnswer,
      explanation: body.explanation,
      points,
    });
    return NextResponse.json({ success: true, grade });
  } catch (error: any) {
    const message = error?.message || '大模型评分失败';
    const retryable = !/QWEN_API_KEY|ANTIGRAVITY_API_KEY/.test(message);
    return NextResponse.json({ success: false, error: message, retryable }, { status: 503 });
  }
}
