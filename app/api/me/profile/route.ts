import { NextResponse } from 'next/server';
import { getBillingConfig, isAdminUser } from '../../../../lib/admin';
import { auth } from '../../../../lib/auth';
import { getTodayFreeRemaining, hasActiveMembership } from '../../../../lib/billing';
import { db } from '../../../../lib/db';

type User = typeof auth.$Infer.Session.user;

function profileResponse(user: User) {
  const fields = db.prepare<[string], {
    school: string;
    grade: string;
    membershipTier: string;
    membershipExpiresAt: number | null;
    role: string;
    isBanned: number;
    credits: number;
  }>(
    'SELECT school, grade, membership_tier AS membershipTier, membership_expires_at AS membershipExpiresAt, role, is_banned AS isBanned, credits FROM user_profiles WHERE user_id = ?',
  ).get(user.id);

  const billing = getBillingConfig();
  const membershipTier = fields?.membershipTier ?? 'free';
  const membershipExpiresAt = fields?.membershipExpiresAt ?? null;
  const isPaidMember = hasActiveMembership(membershipTier, membershipExpiresAt);

  return NextResponse.json({
    success: true,
    profile: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      school: fields?.school ?? '',
      grade: fields?.grade ?? '',
      membershipTier: isPaidMember ? membershipTier : 'free',
      membershipExpiresAt,
      isPaidMember,
      role: isAdminUser(user) ? 'admin' : (fields?.role ?? 'user'),
      isBanned: Boolean(fields?.isBanned),
      credits: fields?.credits ?? 0,
      isAdmin: isAdminUser(user),
      billingMode: billing.mode,
      freeRemaining: getTodayFreeRemaining(user.id, billing),
    },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }
  return profileResponse(session.user);
}

export async function PUT(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) {
    return NextResponse.json({ success: false, error: '请先登录' }, { status: 401 });
  }

  const body: Record<string, unknown> | null = await req.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const school = typeof body?.school === 'string' ? body.school.trim() : null;
  const grade = typeof body?.grade === 'string' ? body.grade.trim() : null;
  if (!name || name.length > 100 || school === null || school.length > 100 || grade === null || grade.length > 50) {
    return NextResponse.json({ success: false, error: '姓名、学校或年级格式有误' }, { status: 400 });
  }

  const now = new Date();
  return db.transaction(() => {
    db.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?')
      .run(name, now.toISOString(), session.user.id);
    db.prepare(`
      INSERT INTO user_profiles (user_id, school, grade, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET
        school = excluded.school, grade = excluded.grade, updated_at = excluded.updated_at
    `).run(session.user.id, school, grade, now.getTime());
    return profileResponse({ ...session.user, name });
  })();
}
