import { NextResponse } from 'next/server';
import { auth } from '../../../lib/auth';
import { listUserPapers } from '../../../lib/agent/orchestrator';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers }).catch(() => null);
  return NextResponse.json({ success: true, papers: listUserPapers(session?.user.id ?? null) });
}
