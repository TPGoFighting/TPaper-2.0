import { NextResponse } from 'next/server';
import { getSystemConfig, requireAdmin, updateSystemConfig } from '../../../../lib/admin';

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  return NextResponse.json({ success: true, ...getSystemConfig() }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 });
  }

  try {
    const updated = updateSystemConfig({
      ...(body.billing && typeof body.billing === 'object' ? { billing: body.billing } : {}),
      ...(body.platform && typeof body.platform === 'object' ? { platform: body.platform } : {}),
    }, guard.user);
    return NextResponse.json({ success: true, ...updated });
  } catch (error) {
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : '更新配置失败' },
      { status: 400 },
    );
  }
}
