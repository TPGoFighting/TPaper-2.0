const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-upload-token-'));
process.chdir(directory);
const origin = 'http://localhost:3000';
const uploadOrigin = 'https://up.transpaper.space:8443';
Object.assign(process.env, {
  NODE_ENV: 'test',
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: 'test-better-auth-secret-for-upload-token',
  TPAPER_UPLOAD_ORIGIN: ` ${uploadOrigin}/// `,
  RESEND_API_KEY: 'test-resend-key',
  SMTP_HOST: '',
});

after(() => {
  require('../lib/db.ts').db.close();
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

const user = { id: 'upload-user', email: 'upload@example.test', emailVerified: true };

function uploadRequest(path, body, headers = {}) {
  return new Request(`${origin}/api/papers/upload${path}`, {
    method: 'POST',
    headers: { ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body instanceof Uint8Array || body instanceof FormData
      ? body
      : JSON.stringify(body),
  });
}

function setSetting(t, key, value) {
  const { db } = require('../lib/db.ts');
  db.prepare('INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run(key, JSON.stringify(value), Date.now());
  t.after(() => db.prepare('DELETE FROM system_settings WHERE key = ?').run(key));
}

function tamper(token) {
  const [payload, sig] = token.split('.');
  return `${payload}.${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
}

async function signUp(t) {
  const { auth } = require('../lib/auth.ts');
  const email = `${randomUUID()}@example.test`;
  let otp;
  const mail = t.mock.method(global, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://api.resend.com/emails');
    otp = /\d{6}/.exec(JSON.parse(body).subject)?.[0];
    return Response.json({ id: 'sent' });
  });
  const authRequest = (path, body) => new Request(`${origin}/api/auth/${path}`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const signup = await auth.handler(authRequest('sign-up/email', {
    name: 'Upload test user', email, password: 'StrongPassword123!',
  }));
  assert.equal(signup.status, 200);
  assert.ok(otp);
  mail.mock.restore();
  const response = await auth.handler(authRequest('email-otp/verify-email', { email, otp }));
  assert.equal(response.status, 200);
  const { user } = await response.json();
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  assert.match(cookie, /session_token=/);
  return { user, cookie };
}

test('upload tokens round-trip the identity and expire at exactly 15 minutes', (t) => {
  const { signUploadToken, verifyUploadToken } = require('../lib/upload-token.ts');
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const token = signUploadToken(user);
  assert.match(token, /^[\w-]+\.[\w-]+$/);
  const [payload, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
    uid: user.id, email: user.email, emailVerified: true, exp: now + 900_000,
  });
  assert.equal(signature, createHmac('sha256', process.env.BETTER_AUTH_SECRET).update(payload).digest('base64url'));
  assert.deepEqual(verifyUploadToken(token), { user });
  clock.mock.mockImplementation(() => now + 899_999);
  assert.deepEqual(verifyUploadToken(token), { user });
  clock.mock.mockImplementation(() => now + 900_000);
  assert.equal(verifyUploadToken(token), null);
});

test('upload token verification rejects a tampered signature and malformed encoding', () => {
  const { signUploadToken, verifyUploadToken } = require('../lib/upload-token.ts');
  const token = signUploadToken(user);
  for (const invalid of [tamper(token), '', 'a.b', `${token}=`, `${token}.extra`]) {
    assert.equal(verifyUploadToken(invalid), null);
  }
});

test('production token signing requires a configured secret', (t) => {
  const { signUploadToken, verifyUploadToken, getDirectUploadOrigin } = require('../lib/upload-token.ts');
  const token = signUploadToken(user);
  t.mock.property(process, 'env', {
    ...process.env, NODE_ENV: 'production', BETTER_AUTH_SECRET: '',
    TPAPER_UPLOAD_TOKEN_SECRET: '', TPAPER_UPLOAD_ORIGIN: '',
  });
  assert.equal(signUploadToken(user), null);
  assert.equal(verifyUploadToken(token), null);
  assert.equal(getDirectUploadOrigin(), uploadOrigin);

  process.env.TPAPER_UPLOAD_TOKEN_SECRET = 'test-fallback-upload-token-secret';
  assert.deepEqual(verifyUploadToken(signUploadToken(user)), { user });
  process.env.NODE_ENV = 'test';
  process.env.TPAPER_UPLOAD_TOKEN_SECRET = '';
  assert.deepEqual(verifyUploadToken(signUploadToken(user)), { user });
  assert.equal(getDirectUploadOrigin(), '');
});

test('upload session resolution prefers the real cookie and falls back to Bearer', async (t) => {
  const { signUploadToken, resolveUploadSession } = require('../lib/upload-token.ts');
  const member = await signUp(t);
  const authorization = `Bearer ${signUploadToken(user)}`;
  const session = await resolveUploadSession(uploadRequest('', {}, { cookie: member.cookie, authorization }));
  assert.equal(session.user.id, member.user.id);
  assert.deepEqual(await resolveUploadSession(uploadRequest('', {}, { authorization })), { user });
});

test('a cookie issues a token that authenticates binary chunks and completion without cookies', async (t) => {
  const tokenRoute = require('../app/api/papers/upload/token/route.ts');
  const chunkRoute = require('../app/api/papers/upload/chunk/route.ts');
  const completeRoute = require('../app/api/papers/upload/complete/route.ts');
  const { chunkDirectory } = require('../app/api/papers/upload/chunks.ts');
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const { db } = require('../lib/db.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});
  const member = await signUp(t);
  setSetting(t, 'billing_config', { requireLoginForUpload: true, mode: 'freemium', freeDailyUploadLimit: 1 });
  const uploadId = randomUUID();
  t.after(() => rmSync(chunkDirectory(uploadId), { recursive: true, force: true }));

  const ticket = await tokenRoute.POST(uploadRequest('/token', {}, { cookie: member.cookie }));
  assert.equal(ticket.status, 200);
  const { success, uploadBaseUrl, token } = await ticket.json();
  assert.equal(success, true);
  assert.equal(uploadBaseUrl, uploadOrigin);
  assert.ok(token);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM usage_logs WHERE user_id = ?').get(member.user.id).count, 0);

  const authorization = `Bearer ${token}`;
  const bytes = Buffer.from([0, 255, 1, 254]);
  for (const chunkIndex of [0, 1]) {
    const query = new URLSearchParams({ uploadId, chunkIndex, totalChunks: 2 });
    const response = await chunkRoute.POST(uploadRequest(`/chunk?${query}`, bytes.subarray(2 * chunkIndex, 2 * chunkIndex + 2), {
      authorization,
      'Content-Type': 'application/octet-stream',
    }));
    assert.equal(response.status, 200);
  }
  const response = await completeRoute.POST(uploadRequest('/complete', {
    uploadId, totalChunks: 2, fileName: 'bearer.pdf',
  }, { authorization }));
  assert.equal(response.status, 200);
  const { jobId } = await response.json();
  const job = orchestrator.getJob(jobId);
  assert.equal(job.ownerId, member.user.id);
  assert.deepEqual(job.rawContent, bytes);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM usage_logs WHERE user_id = ?').get(member.user.id).count, 1);
  await new Promise(setImmediate);
  assert.deepEqual(runPipeline.mock.calls.map((call) => call.arguments), [[jobId]]);
});

test('invalid and expired Bearer tokens are rejected by chunk and completion when login is required', async (t) => {
  const { signUploadToken } = require('../lib/upload-token.ts');
  const chunkRoute = require('../app/api/papers/upload/chunk/route.ts');
  const completeRoute = require('../app/api/papers/upload/complete/route.ts');
  setSetting(t, 'billing_config', { requireLoginForUpload: true });
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now - 900_000);
  const expired = signUploadToken(user);
  clock.mock.restore();
  const uploadId = randomUUID();

  for (const token of [tamper(signUploadToken(user)), expired]) {
    const authorization = `Bearer ${token}`;
    const chunk = await chunkRoute.POST(uploadRequest(`/chunk?uploadId=${uploadId}&chunkIndex=0&totalChunks=1`, Buffer.from([1]), {
      authorization,
      'Content-Type': 'application/octet-stream',
    }));
    assert.equal(chunk.status, 401);
    const complete = await completeRoute.POST(uploadRequest('/complete', {
      uploadId, totalChunks: 1, fileName: 'bearer.pdf',
    }, { authorization }));
    assert.equal(complete.status, 401);
  }
});

test('token route checks the right action and keeps anonymous uploads on the main origin', async (t) => {
  const { signUploadToken } = require('../lib/upload-token.ts');
  const { POST } = require('../app/api/papers/upload/token/route.ts');
  setSetting(t, 'billing_config', { requireLoginForMock: true });
  const upload = await POST(uploadRequest('/token'));
  assert.equal(upload.status, 200);
  assert.deepEqual(await upload.json(), { success: true, uploadBaseUrl: '' });
  for (const mode of ['mock-material', 'mock-paper']) {
    const mock = await POST(uploadRequest('/token', { mode }, { authorization: `Bearer ${signUploadToken(user)}` }));
    assert.equal(mock.status, 401);
  }
});

test('token route returns the structured payment guard response', async (t) => {
  const { POST } = require('../app/api/papers/upload/token/route.ts');
  const { cookie } = await signUp(t);
  setSetting(t, 'billing_config', { mode: 'subscription' });
  const response = await POST(uploadRequest('/token', { mode: 'mock-paper' }, { cookie }));
  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, 'PAYMENT_REQUIRED');
});

test('token route returns 403 for a banned user', async (t) => {
  const { POST } = require('../app/api/papers/upload/token/route.ts');
  const { db } = require('../lib/db.ts');
  const { user, cookie } = await signUp(t);
  db.prepare('INSERT INTO user_profiles (user_id, is_banned, updated_at) VALUES (?, 1, ?)')
    .run(user.id, Date.now());
  const response = await POST(uploadRequest('/token', {}, { cookie }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).success, false);
});

test('token route returns 503 during platform maintenance', async (t) => {
  const { POST } = require('../app/api/papers/upload/token/route.ts');
  setSetting(t, 'platform_config', { maintenanceMode: true });
  const response = await POST(uploadRequest('/token', {}));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).success, false);
});

test('an authenticated token request stays on the main origin when production signing is unavailable', async (t) => {
  const { POST } = require('../app/api/papers/upload/token/route.ts');
  const { cookie } = await signUp(t);
  t.mock.property(process, 'env', {
    ...process.env, NODE_ENV: 'production', BETTER_AUTH_SECRET: '', TPAPER_UPLOAD_TOKEN_SECRET: '',
  });
  const response = await POST(uploadRequest('/token', {}, { cookie }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, uploadBaseUrl: '' });
});

test('direct multipart upload uses the Bearer identity without a cookie', async (t) => {
  const { signUploadToken } = require('../lib/upload-token.ts');
  const { POST } = require('../app/api/papers/upload/route.ts');
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});
  setSetting(t, 'billing_config', { requireLoginForUpload: true });
  const form = new FormData();
  const bytes = Buffer.from([0, 128, 255]);
  form.set('file', new File([bytes], 'direct.pdf', { type: 'application/pdf' }));

  const response = await POST(uploadRequest('', form, { authorization: `Bearer ${signUploadToken(user)}` }));
  assert.equal(response.status, 200);
  const { jobId } = await response.json();
  const job = orchestrator.getJob(jobId);
  assert.equal(job.ownerId, user.id);
  assert.deepEqual(job.rawContent, bytes);
  await new Promise(setImmediate);
  assert.equal(runPipeline.mock.callCount(), 1);
});
