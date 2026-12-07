import { NextResponse } from 'next/server';
import { resolvePaperWithHtml } from '../../../../../lib/paper-resolver';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const resolved = resolvePaperWithHtml(id, new URL(req.url).origin);
  if (!resolved) {
    return new NextResponse(`未找到试卷 ${id}`, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  return new NextResponse(resolved.html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
