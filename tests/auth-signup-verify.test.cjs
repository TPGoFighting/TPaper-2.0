const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-signup-verify-'));
process.chdir(directory);
const origin = 'http://localhost:3000';
const apiKey = 'test-resend-key';

Object.assign(process.env, {
  NODE_ENV: 'test',
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  RESEND_API_KEY: apiKey,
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

function request(path, body, cookie = '') {
  return new Request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { origin, cookie, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.55' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('email sign-up requires 6-digit email OTP verification before creating a session', async (t) => {
  const email = 'new-student@example.com';
  const password = 'StrongPassword123!';
  const delivered = new Map();

  t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    const { to, subject } = JSON.parse(init.body);
    const code = /^TransPaper 注册验证码：(\d{6})$/.exec(subject)?.[1];
    assert.ok(code, `expected registration OTP subject, got: ${subject}`);
    delivered.set(to[0], code);
    return Response.json({ id: 'sent' });
  });

  const { POST } = require('../app/api/auth/[...all]/route.ts');
  const { db } = require('../lib/db.ts');

  // 1. Sign up: user created unverified, no session issued, OTP sent
  const signUpRes = await POST(request('/api/auth/sign-up/email', {
    name: '新同学',
    email,
    password,
  }));
  assert.equal(signUpRes.status, 200);
  const signUpJson = await signUpRes.json();
  assert.equal(signUpJson.token, null);
  assert.ok(!signUpRes.headers.get('set-cookie')?.includes('session_token='));
  assert.equal(db.prepare('SELECT emailVerified FROM user WHERE email = ?').pluck().get(email), 0);
  const firstOtp = delivered.get(email);
  assert.ok(firstOtp, 'sign-up should send 6-digit registration OTP');

  // 2. Password sign-in before verification is rejected with 403 EMAIL_NOT_VERIFIED and resends OTP
  const preVerifyLogin = await POST(request('/api/auth/sign-in/email', { email, password }));
  assert.equal(preVerifyLogin.status, 403);
  const preVerifyJson = await preVerifyLogin.json();
  assert.equal(preVerifyJson.code, 'EMAIL_NOT_VERIFIED');
  const latestOtp = delivered.get(email);
  assert.ok(latestOtp);

  // 3. Wrong OTP fails with 400
  const wrongOtp = `${latestOtp[0] === '0' ? '1' : '0'}${latestOtp.slice(1)}`;
  const wrongRes = await POST(request('/api/auth/email-otp/verify-email', { email, otp: wrongOtp }));
  assert.equal(wrongRes.status, 400);

  // 4. Correct OTP verifies user and returns valid session cookie
  const verifyRes = await POST(request('/api/auth/email-otp/verify-email', { email, otp: latestOtp }));
  assert.equal(verifyRes.status, 200);
  const cookie = verifyRes.headers.get('set-cookie');
  assert.ok(cookie?.includes('session_token='), 'verification should establish session');
  assert.equal(db.prepare('SELECT emailVerified FROM user WHERE email = ?').pluck().get(email), 1);

  const profileRes = await require('../app/api/me/profile/route.ts').GET(
    request('/api/me/profile', undefined, cookie.split(';')[0]),
  );
  assert.equal(profileRes.status, 200);
  assert.equal((await profileRes.json()).profile.email, email);
});

test('new user can register cleanly via Google and GitHub OAuth', async (t) => {
  const { GET, POST } = require('../app/api/auth/[...all]/route.ts');
  const { db } = require('../lib/db.ts');
  const googleEmail = 'oauth-google@example.com';
  const githubEmail = 'oauth-github@example.com';
  const googleClaims = Buffer.from(JSON.stringify({
    sub: 'g-sub-new',
    email: googleEmail,
    email_verified: true,
    name: 'Google New User',
  })).toString('base64url');

  const responses = {
    'https://oauth2.googleapis.com/token': { access_token: 'g-tok', token_type: 'bearer', id_token: `e30.${googleClaims}.sig` },
    'https://github.com/login/oauth/access_token': { access_token: 'gh-tok', token_type: 'bearer' },
    'https://api.github.com/user': { id: 9988, email: githubEmail, name: 'GitHub New User' },
    'https://api.github.com/user/emails': [{ email: githubEmail, primary: true, verified: true }],
  };

  t.mock.method(global, 'fetch', async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.ok(Object.hasOwn(responses, url), `unexpected fetch URL: ${url}`);
    return Response.json(responses[url]);
  });

  for (const [provider, email] of [['google', googleEmail], ['github', githubEmail]]) {
    const start = await POST(request('/api/auth/sign-in/social', { provider, callbackURL: '/', disableRedirect: true }));
    assert.equal(start.status, 200);
    const state = new URL((await start.json()).url).searchParams.get('state');
    const cookie = start.headers.getSetCookie().map((h) => h.split(';')[0]).join('; ');
    const cb = await GET(request(`/api/auth/callback/${provider}?code=mock&state=${encodeURIComponent(state)}`, undefined, cookie));
    assert.equal(cb.status, 302);
    assert.equal(db.prepare('SELECT emailVerified FROM user WHERE email = ?').pluck().get(email), 1);
  }
});
