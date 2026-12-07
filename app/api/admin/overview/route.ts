import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { getSystemConfig, listAdminAuditLogs, requireAdmin, startOfChinaDayMs } from '../../../../lib/admin';
import { listAdminJobs, listAdminPapers } from '../../../../lib/agent/orchestrator';
import { db } from '../../../../lib/db';
import { getEmailDeliveryChannel } from '../../../../lib/mailer';
import { getAuthProviders } from '../../../../lib/auth';

function listOtaSummary() {
  const otaDir = join(process.cwd(), 'data', 'ota');
  if (!existsSync(otaDir)) return [];
  const rows: Array<{ runtimeVersion: string; platforms: string[] }> = [];
  for (const entry of readdirSync(otaDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const platforms = readdirSync(join(otaDir, entry.name), { withFileTypes: true })
      .filter((p) => p.isDirectory())
      .map((p) => p.name);
    rows.push({ runtimeVersion: entry.name, platforms });
  }
  return rows.sort((a, b) => b.runtimeVersion.localeCompare(a.runtimeVersion));
}

export async function GET(req: Request) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;

  const papers = listAdminPapers();
  const jobs = listAdminJobs(200);
  const nowIso = new Date().toISOString();
  const dayStart = startOfChinaDayMs();
  const { github, google } = getAuthProviders();

  const userStats = db.prepare<[], { total: number; verified: number }>(
    'SELECT COUNT(*) AS total, COUNT(CASE WHEN emailVerified = 1 THEN 1 END) AS verified FROM user',
  ).get()!;
  const bannedCount = db.prepare<[], { c: number }>(
    'SELECT COUNT(*) AS c FROM user_profiles WHERE is_banned = 1',
  ).get()?.c ?? 0;
  const nowMs = Date.now();
  const paidCount = db.prepare<[number], { c: number }>(
    "SELECT COUNT(*) AS c FROM user_profiles WHERE membership_tier IN ('pro', 'vip') AND (membership_expires_at IS NULL OR membership_expires_at > ?)",
  ).get(nowMs)?.c ?? 0;
  const pendingManualOrders = db.prepare<[], { c: number }>(
    "SELECT COUNT(*) AS c FROM billing_orders WHERE status = 'submitted'",
  ).get()?.c ?? 0;
  const activeSessions = db.prepare<[string], { c: number }>(
    'SELECT COUNT(*) AS c FROM session WHERE expiresAt > ?',
  ).get(nowIso)?.c ?? 0;
  const feedbackStats = db.prepare<[], { total: number; open: number; in_progress: number; resolved: number }>(`
    SELECT COUNT(*) AS total,
      COUNT(CASE WHEN status = 'open' THEN 1 END) AS open,
      COUNT(CASE WHEN status = 'in_progress' THEN 1 END) AS in_progress,
      COUNT(CASE WHEN status = 'resolved' THEN 1 END) AS resolved
    FROM user_feedback
  `).get()!;
  const todayUsage = db.prepare<[number], { uploads: number; mocks: number; credits: number }>(`
    SELECT
      COUNT(CASE WHEN action = 'upload' THEN 1 END) AS uploads,
      COUNT(CASE WHEN action = 'mock' THEN 1 END) AS mocks,
      COALESCE(SUM(credits_spent), 0) AS credits
    FROM usage_logs
    WHERE created_at >= ?
  `).get(dayStart)!;

  return NextResponse.json({
    success: true,
    admin: guard.user,
    kpis: {
      usersTotal: userStats.total,
      usersVerified: userStats.verified,
      usersBanned: bannedCount,
      paidMembers: paidCount,
      pendingManualOrders,
      activeSessions,
      papersTotal: papers.length,
      jobsTotal: jobs.length,
      jobsRunning: jobs.filter((j) => j.status !== 'ready' && j.status !== 'failed').length,
      jobsFailed: jobs.filter((j) => j.status === 'failed').length,
      feedback: feedbackStats,
      todayUsage,
    },
    config: getSystemConfig(),
    authChannels: { emailOtpChannel: getEmailDeliveryChannel(), github, google },
    ota: listOtaSummary(),
    recentAudits: listAdminAuditLogs(20),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
