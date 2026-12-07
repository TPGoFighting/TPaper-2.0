const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, beforeEach, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-backend-'));
process.chdir(directory);
process.env.BETTER_AUTH_URL = 'http://localhost:3000';
delete process.env.BETTER_AUTH_SECRET;
process.env.GITHUB_CLIENT_ID = 'test-id';
process.env.GITHUB_CLIENT_SECRET = 'test-secret';
process.env.GOOGLE_CLIENT_ID = 'test-id';
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_HOST;
process.env.ADMIN_EMAILS = ' , ADMIN@example.com , ops@example.com ';
const origin = process.env.BETTER_AUTH_URL;

after(() => {
  require('../lib/db.ts').db.close();
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  require('../lib/db.ts').db.prepare('DELETE FROM user_feedback').run();
});

function request(path, method = 'GET', body, cookie = '') {
  return new Request(origin + path, {
    method,
    headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function signUp(email) {
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  const response = await POST(request('/api/auth/sign-up/email', 'POST', {
    name: 'Test User', email, password: 'test-password',
  }));
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

test('SQLite initializes all tables with WAL and reuses the connection', () => {
  const { db } = require('../lib/db.ts');
  assert.equal(db.name, join(process.cwd(), 'data', 'tpaper.db'));
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck();
  assert.deepEqual(tables.all(), [
    'account', 'admin_audit_logs', 'alipay_notify_events', 'alipay_refunds', 'billing_orders', 'daily_checkins', 'entitlement_ledger', 'generation_jobs', 'papers_index', 'session', 'system_settings', 'usage_logs', 'user', 'user_feedback', 'user_paper_progress', 'user_profiles', 'verification',
  ]);
  db.prepare('INSERT INTO user_profiles (user_id, updated_at) VALUES (?, ?)').run('fixture', 1);
  const dbPath = require.resolve('../lib/db.ts');
  delete require.cache[dbPath];
  assert.equal(require(dbPath).db, db);
  assert.deepEqual(db.prepare('SELECT * FROM user_profiles WHERE user_id = ?').get('fixture'), {
    user_id: 'fixture', school: '', grade: '', membership_tier: 'free', membership_expires_at: null, role: 'user', is_banned: 0, credits: 0, updated_at: 1,
  });
});

test('Shanghai check-in date and streaks span month boundaries and include unbroken runs through yesterday', () => {
  const { shanghaiDate, summarizeCheckins } = require('../lib/checkin.ts');
  assert.equal(shanghaiDate(new Date('2026-12-31T15:59:59Z')), '2026-12-31');
  assert.equal(shanghaiDate(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
  const dates = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-30', '2026-12-31'];
  const today = '2027-01-01';
  const summary = summarizeCheckins(dates, today);
  assert.equal(summary.todayDate, today);
  assert.equal(summary.streak, 2);
  assert.equal(summary.longestStreak, 3);
  assert.equal(summary.checkedInToday, false);
  assert.equal(summary.weekHistory.length, 7);
  assert.deepEqual(summary.weekHistory.map(({ date, checked }) => [date, checked]), [
    ['2026-12-26', false], ['2026-12-27', false], ['2026-12-28', false],
    ['2026-12-29', false], ['2026-12-30', true], ['2026-12-31', true], ['2027-01-01', false],
  ]);
  assert.equal(summarizeCheckins([today, ...dates], today).streak, 3);
  assert.equal(summarizeCheckins(dates, '2027-01-02').streak, 0);
  assert.equal(summarizeCheckins([], today).longestStreak, 0);
});

test('profiles require a session and update trimmed fields atomically without resetting membership', async () => {
  const { db } = require('../lib/db.ts');
  const profile = require('../app/api/me/profile/route.ts');
  const path = '/api/me/profile';
  assert.equal((await profile.GET(request(path))).status, 401);
  const cookie = await signUp('profile@example.com');
  const before = (await (await profile.GET(request(path, 'GET', undefined, cookie))).json()).profile;
  assert.equal(before.school, '');
  assert.equal(before.membershipTier, 'free');
  assert.equal(before.isAdmin, false);
  assert.equal((await profile.PUT(request(path, 'PUT', { name: '  ', school: '', grade: '' }, cookie))).status, 400);
  const update = { name: '  修改姓名 ', school: ' 南京邮电大学 ', grade: ' 大一 ' };
  const response = await profile.PUT(request(path, 'PUT', update, cookie));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).profile, {
    ...before, name: '修改姓名', school: '南京邮电大学', grade: '大一',
  });
  assert.equal(db.prepare('SELECT name FROM user WHERE id = ?').pluck().get(before.id), '修改姓名');
  db.prepare("UPDATE user_profiles SET membership_tier = 'pro' WHERE user_id = ?").run(before.id);
  const repeat = await profile.PUT(request(path, 'PUT', { ...update, grade: '' }, cookie));
  assert.equal((await repeat.json()).profile.membershipTier, 'pro');
});

test('check-in API is authenticated and repeat submissions record the day once', async () => {
  const route = require('../app/api/me/checkin/route.ts');
  const path = '/api/me/checkin';
  assert.equal((await route.POST(request(path, 'POST'))).status, 401);
  const cookie = await signUp('checkin@example.com');
  const before = await route.GET(request(path, 'GET', undefined, cookie));
  assert.equal((await before.json()).checkin.checkedInToday, false);
  const first = await route.POST(request(path, 'POST', undefined, cookie));
  const second = await route.POST(request(path, 'POST', undefined, cookie));
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.equal(result.checkin.streak, 1);
  assert.equal(result.checkin.checkedInToday, true);
  assert.deepEqual(await second.json(), result);
});

test('check-in POST accepts the last 30 Shanghai calendar days and falls back to today for invalid dates', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2028-02-29T16:00:00Z') });
  const { POST } = require('../app/api/me/checkin/route.ts');
  const path = '/api/me/checkin';
  const cookie = await signUp('backdated-checkin@example.com');

  for (const [date, expectedDates] of [
    ['2028-01-31', ['2028-01-31']],
    ['2028-02-29', ['2028-01-31', '2028-02-29']],
    ['2028-02-30', ['2028-01-31', '2028-02-29', '2028-03-01']],
    ['2028-01-30', ['2028-01-31', '2028-02-29', '2028-03-01']],
    ['2028-03-02', ['2028-01-31', '2028-02-29', '2028-03-01']],
    ['2028-02-1', ['2028-01-31', '2028-02-29', '2028-03-01']],
  ]) {
    const response = await POST(request(path, 'POST', { date }, cookie));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.checkin.todayDate, '2028-03-01');
    assert.deepEqual(result.dates, expectedDates, date);
  }
});

test('rate limiting uses the first proxy IP, isolates buckets, and releases expired requests', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const { checkRateLimit } = require('../lib/rate-limit.ts');
  const forwarded = new Request(origin, { headers: {
    'x-forwarded-for': ' 203.0.113.10 , 198.51.100.2',
    'x-real-ip': '198.51.100.3',
  } });
  const real = new Request(origin, { headers: { 'x-real-ip': '203.0.113.10' } });
  const other = new Request(origin, { headers: { 'x-real-ip': '203.0.113.11' } });

  assert.equal(checkRateLimit(forwarded, 'upload', 2, 10_000), null);
  t.mock.timers.tick(2_500);
  assert.equal(checkRateLimit(real, 'upload', 2, 10_000), null);
  const rejected = checkRateLimit(forwarded, 'upload', 2, 10_000);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get('Retry-After'), '8');
  assert.deepEqual(await rejected.json(), { success: false, error: '请求过于频繁，请稍后再试' });
  assert.equal(checkRateLimit(other, 'upload', 2, 10_000), null);
  assert.equal(checkRateLimit(real, 'grade', 2, 10_000), null);

  t.mock.timers.tick(7_500);
  assert.equal(checkRateLimit(real, 'upload', 2, 10_000), null);
  assert.equal(checkRateLimit(real, 'upload', 2, 10_000).headers.get('Retry-After'), '3');
});

test('feedback rejects invalid text and saves anonymous or session-attributed submissions with metadata', async () => {
  const { db } = require('../lib/db.ts');
  const { POST } = require('../app/api/feedback/route.ts');
  const path = '/api/feedback';
  assert.equal((await POST(request(path, 'POST', { category: 'bug', content: ' ' }))).status, 400);
  assert.equal((await POST(request(path, 'POST', { category: 'bug', content: 'a'.repeat(4001) }))).status, 400);
  const response = await POST(request(path, 'POST', { category: ' bug ', content: ' example ' }));
  assert.equal(response.status, 200);
  const { id } = await response.json();
  assert.match(id, /^[\da-f-]{36}$/);
  const select = db.prepare('SELECT * FROM user_feedback WHERE id = ?');
  const { user_id, user_email, category, content, status } = select.get(id);
  assert.deepEqual({ user_id, user_email, category, content, status },
    { user_id: null, user_email: null, category: 'bug', content: 'example', status: 'open' });
  const cookie = await signUp('feedback@example.com');
  const signed = await POST(request(path, 'POST', {
    category: 'suggestion', content: 'Add search', contact: 'contact',
    appVersion: '1.2.0', platform: 'Android', deviceModel: 'Pixel',
    userEmail: 'other@example.com',
  }, cookie));
  const row = select.get((await signed.json()).id);
  assert.equal(row.user_email, 'feedback@example.com');
  assert.ok(row.user_id);
  assert.deepEqual([row.contact, row.app_version, row.platform, row.device_model], ['contact', '1.2.0', 'Android', 'Pixel']);
});

test('admin allowlist trims and folds case and both feedback methods enforce the session and admin gate', async () => {
  const { db } = require('../lib/db.ts');
  const { isAdminEmail } = require('../lib/auth.ts');
  const admin = require('../app/api/admin/feedback/route.ts');
  const path = '/api/admin/feedback';
  assert.equal(isAdminEmail(' Admin@Example.com '), true);
  assert.equal(isAdminEmail('min@example.com'), false);
  assert.equal(isAdminEmail(null), false);
  assert.equal((await admin.GET(request(path))).status, 401);
  assert.equal((await admin.PATCH(request(path, 'PATCH', {}))).status, 401);
  const ordinary = await signUp('ordinary@example.com');
  const forbidden = await admin.GET(request(path, 'GET', undefined, ordinary));
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { success: false, error: '当前账号无管理员权限', email: 'ordinary@example.com' });
  assert.equal((await admin.PATCH(request(path, 'PATCH', {}, ordinary))).status, 403);

  const insert = db.prepare('INSERT INTO user_feedback (id, category, content, device_model, created_at) VALUES (?, ?, ?, ?, ?)');
  insert.run('older', 'bug', 'Example', '', 1);
  insert.run('newer', 'suggestion', 'Add search', 'Pixel', 2);
  const cookie = await signUp('admin@example.com');
  assert.equal((await admin.GET(request(path, 'GET', undefined, cookie))).status, 403);
  db.prepare('UPDATE user SET emailVerified = 1 WHERE email = ?').run('admin@example.com');
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  const login = await POST(request('/api/auth/sign-in/email', 'POST', {
    email: 'admin@example.com', password: 'test-password',
  }));
  assert.equal(login.status, 200, await login.clone().text());
  const adminCookie = login.headers.get('set-cookie').split(';')[0];
  const all = await admin.GET(request(path, 'GET', undefined, adminCookie));
  assert.equal(all.status, 200);
  assert.deepEqual((await all.json()).feedback.map((item) => item.id), ['newer', 'older']);
  const filter = await admin.GET(request(path + '?status=open&category=suggestion', 'GET', undefined, adminCookie));
  assert.equal(filter.status, 200);
  const { feedback, summary, categories } = await filter.json();
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].deviceModel, 'Pixel');
  assert.deepEqual(summary, { total: 2, open: 2, in_progress: 0, resolved: 0 });
  assert.deepEqual(categories, ['bug', 'suggestion']);
  const id = feedback[0].id;
  assert.equal((await admin.PATCH(request(path, 'PATCH', { id, status: 'invalid' }, adminCookie))).status, 400);
  assert.equal((await admin.PATCH(request(path, 'PATCH', { id: 'missing', status: 'resolved' }, adminCookie))).status, 404);
  assert.equal((await admin.PATCH(request(path, 'PATCH', { id, status: 'resolved' }, adminCookie))).status, 200);
  const refreshed = await admin.GET(request(path + '?status=resolved', 'GET', undefined, adminCookie));
  assert.equal((await refreshed.json()).feedback[0].id, id);
});

test('auth discovery only advertises configured providers and the public dev secret disables email verification', async () => {
  const providers = await require('../app/api/auth/providers/route.ts').GET();
  assert.deepEqual(await providers.json(), {
    success: true, providers: { email: true, emailOtp: false, github: true, google: false },
  });
  const { GET } = require('../app/api/auth/[...all]/route.ts');
  assert.equal((await GET(request('/api/auth/verify-email?token=unused'))).status, 404);
});
