const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('Admin permissions, paper CRUD, billing modes, user control, and audit logs work end-to-end', async () => {
  const prevCwd = process.cwd();
  const prevSecret = process.env.BETTER_AUTH_SECRET;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-admin-test-'));
  process.chdir(tmpDir);
  delete process.env.BETTER_AUTH_SECRET;

  try {
    const { db } = require('../lib/db');
    const { auth, DEFAULT_ADMIN_EMAIL, isAdminEmail, isRegistrationEnabled } = require('../lib/auth');
    const {
      isAdminUser,
      getBillingConfig,
      getPlatformConfig,
      updateSystemConfig,
      enforceBillingAndPlatformGuard,
      listAdminAuditLogs,
    } = require('../lib/admin');
    const {
      createAdminPaper,
      listAdminPapers,
      listUserPapers,
      updateAdminPaper,
      deleteAdminPaper,
    } = require('../lib/agent/orchestrator');

    assert.equal(isAdminEmail(DEFAULT_ADMIN_EMAIL), true);
    assert.equal(isAdminEmail('USER@example.com'), false);

    // Seed verified admin and regular user
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    db.prepare(
      'INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('admin-1', 'Admin TP', DEFAULT_ADMIN_EMAIL, 1, nowIso, nowIso);
    db.prepare(
      'INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('user-1', 'Student', 'student@example.com', 1, nowIso, nowIso);

    const adminUser = { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL, emailVerified: true };
    const normalUser = { id: 'user-1', email: 'student@example.com', emailVerified: true };
    const unverifiedAdmin = { id: 'admin-2', email: DEFAULT_ADMIN_EMAIL, emailVerified: false };

    assert.equal(isAdminUser(adminUser), true);
    assert.equal(isAdminUser(normalUser), false);
    assert.equal(isAdminUser(unverifiedAdmin), false);

    // Paper CRUD + ownership isolation
    const created = createAdminPaper({
      title: '管理员测试试卷',
      subject: '高等数学',
      school: '南京邮电大学',
      durationMinutes: 120,
      totalPoints: 100,
    }, 'admin-1');
    assert.equal(created.ownerId, 'admin-1');
    assert.equal(listUserPapers('admin-1').length, 1);
    assert.equal(listUserPapers('user-1').length, 0);
    assert.equal(listAdminPapers().length, 1);

    // Reassign owner & update tier
    const updated = updateAdminPaper(created.id, { ownerId: 'user-1', accessTier: 'pro', title: '调整归属后试卷' });
    assert.equal(updated.ownerId, 'user-1');
    assert.equal(updated.accessTier, 'pro');
    assert.equal(listUserPapers('user-1').length, 1);
    assert.equal(listUserPapers('admin-1').length, 0);

    // Default free mode allows normal user
    assert.equal(getBillingConfig().mode, 'free');
    const studentSession = { user: { id: 'user-1', email: 'student@example.com', emailVerified: true } };
    const adminSession = { user: { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL, emailVerified: true } };
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'upload'), null);

    // Subscription mode blocks free user (402), allows admin, allows pro user
    updateSystemConfig({ billing: { mode: 'subscription' } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    const subBlocked = enforceBillingAndPlatformGuard(studentSession, 'mock');
    assert.equal(subBlocked?.status, 402);
    assert.equal(enforceBillingAndPlatformGuard(adminSession, 'mock'), null);

    db.prepare(`
      INSERT INTO user_profiles (user_id, school, grade, membership_tier, role, is_banned, credits, updated_at)
      VALUES (?, '', '', 'pro', 'user', 0, 5, ?)
    `).run('user-1', nowMs);
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'mock'), null);

    // Freemium mode daily limit on free user (zero credits first, then verify credits fallback)
    db.prepare('UPDATE user_profiles SET membership_tier = ?, credits = 0 WHERE user_id = ?').run('free', 'user-1');
    db.prepare('DELETE FROM usage_logs').run();
    updateSystemConfig({ billing: { mode: 'freemium', freeDailyMockLimit: 1 } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'mock'), null);
    const quotaBlocked = enforceBillingAndPlatformGuard(studentSession, 'mock');
    assert.equal(quotaBlocked?.status, 402);

    db.prepare('UPDATE user_profiles SET credits = 1 WHERE user_id = ?').run('user-1');
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'mock'), null);
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'mock')?.status, 402);

    // Credits mode atomic deduction & exhaustion block
    db.prepare('UPDATE user_profiles SET credits = 2 WHERE user_id = ?').run('user-1');
    updateSystemConfig({ billing: { mode: 'credits', creditsPerUpload: 2 } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'upload'), null);
    const remaining = db.prepare('SELECT credits FROM user_profiles WHERE user_id = ?').get('user-1');
    assert.equal(remaining.credits, 0);
    const creditBlocked = enforceBillingAndPlatformGuard(studentSession, 'upload');
    assert.equal(creditBlocked?.status, 402);

    // Ban blocks user cleanly
    db.prepare('UPDATE user_profiles SET is_banned = 1 WHERE user_id = ?').run('user-1');
    updateSystemConfig({ billing: { mode: 'free' } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    const banBlocked = enforceBillingAndPlatformGuard(studentSession, 'upload');
    assert.equal(banBlocked?.status, 403);
    db.prepare('UPDATE user_profiles SET is_banned = 0 WHERE user_id = ?').run('user-1');

    // Maintenance mode blocks normal user with 503, bypasses admin
    updateSystemConfig({ platform: { maintenanceMode: true, maintenanceMessage: '停机升级中' } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    assert.equal(getPlatformConfig().maintenanceMode, true);
    const maintBlocked = enforceBillingAndPlatformGuard(studentSession, 'upload');
    assert.equal(maintBlocked?.status, 503);
    assert.equal(enforceBillingAndPlatformGuard(adminSession, 'upload'), null);
    updateSystemConfig({ platform: { maintenanceMode: false } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });

    // adminBypassBilling: false blocks free admin with 402 + custom notice, still allows admin during maintenance
    db.prepare(`
      INSERT INTO user_profiles (user_id, school, grade, membership_tier, role, is_banned, credits, updated_at)
      VALUES (?, '', '', 'free', 'admin', 0, 0, ?)
      ON CONFLICT(user_id) DO UPDATE SET membership_tier = 'free', credits = 0
    `).run('admin-1', nowMs);
    updateSystemConfig({
      billing: { mode: 'subscription', adminBypassBilling: false, notice: '付费后可开启' },
      platform: { maintenanceMode: true },
    }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    const adminSubBlocked = enforceBillingAndPlatformGuard(adminSession, 'mock');
    assert.equal(adminSubBlocked?.status, 402);
    const adminSubBody = await adminSubBlocked.json();
    assert.match(adminSubBody.error, /付费后可开启/);

    // dryRun checks credits/usage without deducting or recording
    updateSystemConfig({
      billing: { mode: 'credits', creditsPerUpload: 2, adminBypassBilling: true, notice: '' },
      platform: { maintenanceMode: false },
    }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    db.prepare('UPDATE user_profiles SET credits = 2 WHERE user_id = ?').run('user-1');
    const beforeUsage = db.prepare('SELECT COUNT(*) AS count FROM usage_logs').get().count;
    assert.equal(enforceBillingAndPlatformGuard(studentSession, 'upload', { dryRun: true }), null);
    assert.equal(db.prepare('SELECT credits FROM user_profiles WHERE user_id = ?').get('user-1').credits, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM usage_logs').get().count, beforeUsage);
    updateSystemConfig({ billing: { mode: 'free', creditsPerUpload: 1 } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });

    // Registration toggle reflects in isRegistrationEnabled()
    assert.equal(isRegistrationEnabled(), true);
    updateSystemConfig({ platform: { registrationEnabled: false } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    assert.equal(isRegistrationEnabled(), false);
    updateSystemConfig({ platform: { registrationEnabled: true } }, { id: 'admin-1', email: DEFAULT_ADMIN_EMAIL });
    assert.equal(isRegistrationEnabled(), true);

    // Generated standalone HTML inline scripts compile cleanly
    const { SAMPLE_PAPERS } = require('../lib/sample-papers');
    const { generateStandaloneTestHtml } = require('../lib/html-generator');
    const samplePaper = Object.values(SAMPLE_PAPERS)[0];
    const html = generateStandaloneTestHtml(samplePaper);
    const inlineScripts = [...html.matchAll(/<script(?![^>]*src=)([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.ok(inlineScripts.length > 0);
    for (const match of inlineScripts) {
      if (match[1].includes('application/json')) {
        assert.doesNotThrow(() => JSON.parse(match[2]));
      } else {
        assert.doesNotThrow(() => new vm.Script(match[2], { filename: 'paper-inline.js' }));
      }
    }

    // HTTP route handlers reject unauthenticated access
    const { GET: overviewGet } = require('../app/api/admin/overview/route');
    const unauthRes = await overviewGet(new Request('http://127.0.0.1:8093/api/admin/overview'));
    assert.equal(unauthRes.status, 401);

    // Audit logs recorded config updates
    const audits = listAdminAuditLogs(20);
    assert.ok(audits.some((a) => a.action === 'settings.update'));

    // Delete paper cleans up disk
    assert.equal(deleteAdminPaper(created.id), true);
    assert.equal(listAdminPapers().length, 0);
    void auth;
  } finally {
    process.chdir(prevCwd);
    if (prevSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = prevSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
