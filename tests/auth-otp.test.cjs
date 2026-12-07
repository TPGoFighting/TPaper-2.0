const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, beforeEach, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-auth-otp-'));
process.chdir(directory);
const origin = 'http://localhost:3000';
const email = 'student@example.com';
const apiKey = 'test-resend-key';
Object.assign(process.env, {
  NODE_ENV: 'test',
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  GITHUB_CLIENT_ID: 'test-github-id',
  GITHUB_CLIENT_SECRET: 'test-github-secret',
  GOOGLE_CLIENT_ID: 'test-google-id',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
});

after(() => {
  require('../lib/db.ts').db.close();
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  for (const key of ['RESEND_API_KEY', 'RESEND_FROM', 'EMAIL_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']) {
    delete process.env[key];
  }
});

function request(path, body, cookie = '', ip = '192.0.2.1') {
  return new Request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { origin, cookie, 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  });
}

function mockResend(t) {
  process.env.RESEND_API_KEY = apiKey;
  const delivered = new Map();
  t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization === `Bearer ${apiKey}`, true, 'Resend authorization');
    assert.equal(init.headers['Content-Type'], 'application/json');
    const { from, to, subject, html, text } = JSON.parse(init.body);
    assert.equal(from, 'TransPaper <noreply@tpgofighting.top>');
    assert.equal(to.length, 1);
    const code = /^TransPaper 验证码：(\d{6})$/.exec(subject)?.[1];
    assert.ok(code, 'six-digit code in the subject');
    assert.ok(text.includes(code) && html.includes(code), 'matching code in both bodies');
    assert.ok(text.includes('5 分钟') && html.includes('5 分钟'), 'expiry in both bodies');
    delivered.set(to[0], code);
    return Response.json({ id: 'sent' });
  });
  return delivered;
}

function sendOtp(address, ip) {
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  return POST(request('/api/auth/email-otp/send-verification-otp', { email: address, type: 'sign-in' }, '', ip));
}

function signInWithOtp(address, otp) {
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  return POST(request('/api/auth/sign-in/email-otp', { email: address, otp }));
}

test('delivery configuration is read dynamically, preferring Resend over SMTP', () => {
  const { getEmailDeliveryChannel, isEmailDeliveryConfigured } = require('../lib/mailer.ts');
  process.env.RESEND_API_KEY = ' ';
  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_USER = 'sender@example.com';
  assert.equal(getEmailDeliveryChannel(), null);
  assert.equal(isEmailDeliveryConfigured(), false);
  process.env.SMTP_PASS = 'test-password';
  assert.equal(getEmailDeliveryChannel(), 'smtp');
  assert.equal(isEmailDeliveryConfigured(), true);
  process.env.RESEND_API_KEY = apiKey;
  assert.equal(getEmailDeliveryChannel(), 'resend');
  assert.equal(isEmailDeliveryConfigured(), true);
});

test('SMTP delivers through Nodemailer with the configured sender and TLS settings', async (t) => {
  const { sendVerificationOtpEmail } = require('../lib/mailer.ts');
  const smtpPassword = 'test-smtp-password';
  const code = '123456';
  Object.assign(process.env, {
    SMTP_HOST: ' smtp.example.com ',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'sender@example.com',
    SMTP_PASS: smtpPassword,
    SMTP_FROM: 'TransPaper <smtp@example.com>',
    EMAIL_FROM: 'TransPaper <fallback@example.com>',
  });
  const sendMail = t.mock.fn(async (message) => {
    assert.equal(message.from, 'TransPaper <smtp@example.com>');
    assert.equal(message.to, email);
    assert.ok(message.subject.includes(code) && message.text.includes(code) && message.html.includes(code), 'code in the email');
  });
  t.mock.method(require('nodemailer'), 'createTransport', ({ host, port, secure, auth }) => {
    assert.equal(host, 'smtp.example.com');
    assert.equal(port, 587);
    assert.equal(secure, false);
    assert.equal(auth.user, 'sender@example.com');
    assert.equal(auth.pass === smtpPassword, true, 'SMTP authentication');
    return { sendMail };
  });
  await sendVerificationOtpEmail({ email, otp: code, type: 'sign-in' });
  assert.equal(sendMail.mock.callCount(), 1);
});

test('email OTP sends via Resend, rejects a wrong code and creates a verified session', async (t) => {
  const delivered = mockResend(t);
  assert.equal((await sendOtp(email)).status, 200);
  const code = delivered.get(email);
  assert.ok(code, 'code delivered to the requested email');
  const wrong = `${code[0] === '0' ? '1' : '0'}${code.slice(1)}`;
  assert.equal((await signInWithOtp(email, wrong)).status, 400);

  const response = await signInWithOtp(email, code);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie?.includes('session_token='), 'session cookie set');
  const profile = await require('../app/api/me/profile/route.ts').GET(request('/api/me/profile', undefined, cookie.split(';')[0]));
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).profile.email, email);
  const { db } = require('../lib/db.ts');
  assert.equal(db.prepare('SELECT emailVerified FROM user WHERE email = ?').pluck().get(email), 1);
});

test('an OTP admin session can see channel status and sign out', async (t) => {
  const delivered = mockResend(t);
  const { DEFAULT_ADMIN_EMAIL } = require('../lib/auth.ts');
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  const { GET } = require('../app/api/admin/overview/route.ts');
  const overviewPath = '/api/admin/overview';
  assert.equal((await GET(request(overviewPath))).status, 401);

  const ip = '192.0.2.3';
  assert.equal((await sendOtp(DEFAULT_ADMIN_EMAIL, ip)).status, 200);
  const code = delivered.get(DEFAULT_ADMIN_EMAIL);
  assert.ok(code, 'code delivered to the administrator');
  const login = await signInWithOtp(DEFAULT_ADMIN_EMAIL, code);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const overview = await GET(request(overviewPath, undefined, cookie));
  assert.equal(overview.status, 200);
  assert.deepEqual((await overview.json()).authChannels, { emailOtpChannel: 'resend', github: true, google: true });

  assert.equal((await POST(request('/api/auth/sign-out', {}, cookie))).status, 200);
  assert.equal((await GET(request(overviewPath, undefined, cookie))).status, 401);
});

test('closed registration refuses new OTP sign-ups and still sends to existing users', async (t) => {
  const delivered = mockResend(t);
  const { db } = require('../lib/db.ts');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
    .run('existing-user', 'Existing', 'existing@example.com', now, now);
  db.prepare('INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('platform_config', JSON.stringify({ registrationEnabled: false }), Date.now());
  t.after(() => db.prepare("DELETE FROM system_settings WHERE key = 'platform_config'").run());

  const denied = await sendOtp('new@example.com');
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).message, '当前暂未开放新用户注册');
  assert.equal(delivered.size, 0);
  assert.equal((await sendOtp('EXISTING@example.com')).status, 200);
  assert.ok(delivered.has('existing@example.com'));
});

test('unconfigured OTP returns 503 and the send route caps requests per IP', async () => {
  const ip = '192.0.2.2';
  for (let i = 0; i < 10; i++) {
    assert.equal((await sendOtp('unavailable@example.com', ip)).status, 503);
  }
  const limited = await sendOtp('unavailable@example.com', ip);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
});

test('mail delivery errors reach the client without provider response details', async (t) => {
  process.env.RESEND_API_KEY = apiKey;
  t.mock.method(global, 'fetch', async () => Response.json({ internal: apiKey }, { status: 401 }));
  const response = await sendOtp('failure@example.com');
  assert.equal(response.status, 502);
  assert.equal((await response.json()).message, '验证码发送失败，请稍后重试');
});

test('provider discovery reflects env changes after auth initialization', async (t) => {
  const { auth, getAuthProviders, authProviders } = require('../lib/auth.ts');
  const route = require('../app/api/auth/providers/route.ts');
  assert.equal(route.dynamic, 'force-dynamic');
  assert.equal(authProviders.github, true);
  assert.deepEqual((await auth.$context).trustedProviders, ['google', 'github']);
  assert.equal(auth.options.account.accountLinking.enabled, true);

  const googleSecret = process.env.GOOGLE_CLIENT_SECRET;
  t.after(() => { process.env.GOOGLE_CLIENT_SECRET = googleSecret; });
  delete process.env.GOOGLE_CLIENT_SECRET;
  const disabled = { email: true, emailOtp: false, github: true, google: false };
  assert.deepEqual(getAuthProviders(), disabled);
  assert.deepEqual(await route.GET().json(), { success: true, providers: disabled });

  process.env.GOOGLE_CLIENT_SECRET = googleSecret;
  process.env.RESEND_API_KEY = apiKey;
  const enabled = { ...disabled, emailOtp: true, google: true };
  assert.deepEqual(getAuthProviders(), enabled);
  assert.deepEqual(await route.GET().json(), { success: true, providers: enabled });
});

test('GitHub and Google OAuth link to an existing verified account', async (t) => {
  const address = 'link@example.com';
  const { db } = require('../lib/db.ts');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
    .run('link-user', 'Linked User', address, now, now);
  const { GET, POST } = require('../app/api/auth/[...all]/route.ts');
  const googleClaims = Buffer.from(JSON.stringify({ sub: 'google-user', email: address, email_verified: true, name: 'Linked User' })).toString('base64url');
  const responses = {
    'https://github.com/login/oauth/access_token': { access_token: 'mock-github-token', token_type: 'bearer' },
    'https://api.github.com/user': { id: 123, email: address, name: 'Linked User' },
    'https://api.github.com/user/emails': [{ email: address, primary: true, verified: true }],
    'https://oauth2.googleapis.com/token': { access_token: 'mock-google-token', token_type: 'bearer', id_token: `e30.${googleClaims}.test` },
  };
  t.mock.method(global, 'fetch', async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.ok(Object.hasOwn(responses, url), 'expected mocked OAuth request');
    return Response.json(responses[url]);
  });

  for (const [provider, host] of [['github', 'github.com'], ['google', 'accounts.google.com']]) {
    const start = await POST(request('/api/auth/sign-in/social', { provider, callbackURL: '/', disableRedirect: true }));
    assert.equal(start.status, 200);
    const authorization = new URL((await start.json()).url);
    assert.equal(authorization.hostname, host);
    const state = authorization.searchParams.get('state');
    assert.ok(state);
    const cookie = start.headers.getSetCookie().map((header) => header.split(';')[0]).join('; ');
    const callback = await GET(request(`/api/auth/callback/${provider}?code=test&state=${encodeURIComponent(state)}`, undefined, cookie));
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/');
    assert.equal(db.prepare('SELECT userId FROM account WHERE providerId = ?').pluck().get(provider), 'link-user');
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM user WHERE email = ?').pluck().get(address), 1);
});
