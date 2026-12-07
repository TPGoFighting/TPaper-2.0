import { NextResponse } from 'next/server';
import { listAdminAuditLogs, requireAdmin } from '../../../../lib/admin';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const limit = Number(new URL(req.url).searchParams.get('limit') || '100');
  const logs = listAdminAuditLogs(Number.isFinite(limit) ? limit : 100);
  return NextResponse.json({ success: true, logs }, { headers: { 'Cache-Control': 'private, no-store' } });
}
