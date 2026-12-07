import { NextResponse } from 'next/server';
import { isAdminUser } from '../../../../lib/admin';
import { auth } from '../../../../lib/auth';
import { getPaperById, hasLegacyCustomPaperHtml } from '../../../../lib/agent/orchestrator';
import { resolvePaperWithHtml } from '../../../../lib/paper-resolver';
import { SAMPLE_PAPERS } from '../../../../lib/sample-papers';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const url = new URL(req.url);
  const paper = getPaperById(id) || SAMPLE_PAPERS[id];
  if (!paper) return NextResponse.json({ success: false, error: `未找到试卷 ${id}` }, { status: 404 });
  if (paper.ownerId) {
    const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
    if (session?.user.id !== paper.ownerId && !isAdminUser(session?.user)) {
      return NextResponse.json({ success: false, error: `未找到试卷 ${id}` }, { status: 404 });
    }
  }
  if (url.searchParams.get('slim') === '1' && paper.questions?.length && !hasLegacyCustomPaperHtml(id)) {
    return NextResponse.json({ success: true, paper }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const resolved = resolvePaperWithHtml(id, url.origin)!;
  return NextResponse.json({ success: true, ...resolved }, { headers: { 'Cache-Control': 'private, no-store' } });
}
