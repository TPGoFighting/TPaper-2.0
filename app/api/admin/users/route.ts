import { NextResponse } from 'next/server';
import { recordAdminAudit, requireAdmin } from '../../../../lib/admin';
import { listAdminPapers } from '../../../../lib/agent/orchestrator';
import { isAdminEmail } from '../../../../lib/auth';
import { db } from '../../../../lib/db';

const ALLOWED_TIERS = new Set(['free', 'pro', 'vip']);
const ALLOWED_ROLES = new Set(['user', 'admin']);

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const nowIso = new Date().toISOString();
  const paperCounts = new Map<string, number>();
  for (const paper of listAdminPapers()) {
    if (paper.ownerId) {
      paperCounts.set(paper.ownerId, (paperCounts.get(paper.ownerId) ?? 0) + 1);
    }
  }

  const sessionCounts = new Map<string, number>();
  for (const row of db.prepare<[string], { userId: string; c: number }>(
    'SELECT userId, COUNT(*) AS c FROM session WHERE expiresAt > ? GROUP BY userId',
  ).all(nowIso)) {
    sessionCounts.set(row.userId, row.c);
  }

  const rows = db.prepare<[], {
    id: string;
    name: string;
    email: string;
    emailVerified: number;
    createdAt: string;
    school: string | null;
    grade: string | null;
    membershipTier: string | null;
    membershipExpiresAt: number | null;
    role: string | null;
    isBanned: number | null;
    credits: number | null;
  }>(`
    SELECT u.id, u.name, u.email, u.emailVerified, u.createdAt,
      p.school, p.grade, p.membership_tier AS membershipTier,
      p.membership_expires_at AS membershipExpiresAt,
      p.role, p.is_banned AS isBanned, p.credits
    FROM user u
    LEFT JOIN user_profiles p ON p.user_id = u.id
    ORDER BY u.createdAt DESC
  `).all();

  const users = rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: Boolean(row.emailVerified),
    createdAt: row.createdAt,
    school: row.school ?? '',
    grade: row.grade ?? '',
    membershipTier: row.membershipTier ?? 'free',
    membershipExpiresAt: row.membershipExpiresAt ?? null,
    role: row.role === 'admin' || isAdminEmail(row.email) ? 'admin' : 'user',
    isBanned: Boolean(row.isBanned),
    credits: row.credits ?? 0,
    paperCount: paperCounts.get(row.id) ?? 0,
    activeSessions: sessionCounts.get(row.id) ?? 0,
  }));

  return NextResponse.json({ success: true, users }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const body = await req.json().catch(() => null);
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  if (!id) {
    return NextResponse.json({ success: false, error: '缺少用户 id' }, { status: 400 });
  }

  const target = db.prepare<[string], { id: string; email: string }>('SELECT id, email FROM user WHERE id = ?').get(id);
  if (!target) {
    return NextResponse.json({ success: false, error: '用户不存在' }, { status: 404 });
  }

  if (body.role !== undefined && !ALLOWED_ROLES.has(body.role)) {
    return NextResponse.json({ success: false, error: '角色只能是 admin 或 user' }, { status: 400 });
  }
  if (body.membershipTier !== undefined && !ALLOWED_TIERS.has(body.membershipTier)) {
    return NextResponse.json({ success: false, error: '会员等级只能是 free / pro / vip' }, { status: 400 });
  }
  if (id === guard.user.id && body.role === 'user') {
    return NextResponse.json({ success: false, error: '不能降级当前登录的管理员自己' }, { status: 400 });
  }
  if (id === guard.user.id && body.isBanned === true) {
    return NextResponse.json({ success: false, error: '不能封禁当前登录的管理员自己' }, { status: 400 });
  }

  const now = Date.now();
  const updated = db.transaction(() => {
    const existing = db.prepare<[string], {
      school: string;
      grade: string;
      membershipTier: string;
      membershipExpiresAt: number | null;
      role: string;
      isBanned: number;
      credits: number;
    }>('SELECT school, grade, membership_tier AS membershipTier, membership_expires_at AS membershipExpiresAt, role, is_banned AS isBanned, credits FROM user_profiles WHERE user_id = ?').get(id);

    const nextRole = typeof body.role === 'string' ? body.role : (existing?.role ?? 'user');
    const nextTier = typeof body.membershipTier === 'string' ? body.membershipTier : (existing?.membershipTier ?? 'free');
    const nextSchool = typeof body.school === 'string' ? body.school.trim().slice(0, 100) : (existing?.school ?? '');
    const nextGrade = typeof body.grade === 'string' ? body.grade.trim().slice(0, 50) : (existing?.grade ?? '');
    const nextBanned = typeof body.isBanned === 'boolean' ? (body.isBanned ? 1 : 0) : (existing?.isBanned ?? 0);

    let nextExpiresAt = existing?.membershipExpiresAt ?? null;
    if (body.membershipExpiresAt === null) {
      nextExpiresAt = null;
    } else if (typeof body.membershipExpiresAt === 'number' && Number.isFinite(body.membershipExpiresAt)) {
      nextExpiresAt = Math.round(body.membershipExpiresAt);
    } else if (typeof body.grantDays === 'number' && Number.isFinite(body.grantDays) && body.grantDays > 0) {
      const baseMs = nextExpiresAt && nextExpiresAt > now ? nextExpiresAt : now;
      nextExpiresAt = baseMs + Math.round(body.grantDays) * 86_400_000;
    }

    let nextCredits = existing?.credits ?? 0;
    if (body.credits !== undefined && Number.isFinite(Number(body.credits))) {
      nextCredits = Math.max(0, Math.min(1_000_000, Math.round(Number(body.credits))));
    } else if (body.creditDelta !== undefined && Number.isFinite(Number(body.creditDelta))) {
      nextCredits = Math.max(0, Math.min(1_000_000, nextCredits + Math.round(Number(body.creditDelta))));
    }

    db.prepare(`
      INSERT INTO user_profiles (user_id, school, grade, membership_tier, membership_expires_at, role, is_banned, credits, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET
        school = excluded.school,
        grade = excluded.grade,
        membership_tier = excluded.membership_tier,
        membership_expires_at = excluded.membership_expires_at,
        role = excluded.role,
        is_banned = excluded.is_banned,
        credits = excluded.credits,
        updated_at = excluded.updated_at
    `).run(id, nextSchool, nextGrade, nextTier, nextExpiresAt, nextRole, nextBanned, nextCredits, now);

    if (typeof body.name === 'string' && body.name.trim()) {
      db.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?').run(body.name.trim().slice(0, 100), new Date(now).toISOString(), id);
    }
    if (typeof body.emailVerified === 'boolean') {
      db.prepare('UPDATE user SET emailVerified = ?, updatedAt = ? WHERE id = ?').run(body.emailVerified ? 1 : 0, new Date(now).toISOString(), id);
    }
    if (nextBanned === 1) {
      db.prepare('DELETE FROM session WHERE userId = ?').run(id);
    }

    recordAdminAudit(guard.user, 'user.update', 'user', id, body);
    return {
      id,
      role: nextRole,
      membershipTier: nextTier,
      membershipExpiresAt: nextExpiresAt,
      credits: nextCredits,
      isBanned: Boolean(nextBanned),
    };
  })();

  return NextResponse.json({ success: true, user: updated });
}
