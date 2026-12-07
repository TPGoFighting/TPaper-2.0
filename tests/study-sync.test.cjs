const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, beforeEach, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-study-sync-'));
process.chdir(directory);
process.env.BETTER_AUTH_URL = 'http://localhost:3000';
delete process.env.BETTER_AUTH_SECRET;
const origin = process.env.BETTER_AUTH_URL;

after(() => {
  require('../lib/db.ts').getScopedDb().close();
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  const db = require('../lib/db.ts').getScopedDb();
  db.prepare('DELETE FROM user_paper_progress').run();
  db.prepare('DELETE FROM session').run();
  db.prepare('DELETE FROM account').run();
  db.prepare('DELETE FROM user').run();
});

function request(path, method = 'GET', body, cookie = '') {
  return new Request(origin + path, {
    method,
    headers: { origin, cookie, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function signUp(email) {
  const { POST } = require('../app/api/auth/[...all]/route.ts');
  const response = await POST(request('/api/auth/sign-up/email', 'POST', {
    name: 'Sync Tester', email, password: 'test-password',
  }));
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

test('progress sync endpoints reject unauthenticated requests with 401', async () => {
  const listRoute = require('../app/api/me/progress/route.ts');
  const itemRoute = require('../app/api/me/progress/[paperId]/route.ts');
  const syncRoute = require('../app/api/me/progress/sync/route.ts');

  const res1 = await listRoute.GET(request('/api/me/progress'));
  assert.equal(res1.status, 401);

  const res2 = await itemRoute.GET(request('/api/me/progress/calculus-midterm'), {
    params: Promise.resolve({ paperId: 'calculus-midterm' }),
  });
  assert.equal(res2.status, 401);

  const res3 = await syncRoute.POST(request('/api/me/progress/sync', 'POST', { items: [] }));
  assert.equal(res3.status, 401);
});

test('single paper PUT/GET validation, replace semantics, and size guard', async () => {
  const cookie = await signUp('single@example.com');
  const itemRoute = require('../app/api/me/progress/[paperId]/route.ts');

  const invalidRes = await itemRoute.GET(request('/api/me/progress/bad..slash', 'GET', undefined, cookie), {
    params: Promise.resolve({ paperId: '../bad' }),
  });
  assert.equal(invalidRes.status, 400);

  const hugeRes = await itemRoute.PUT(
    request('/api/me/progress/calculus-midterm', 'PUT', {
      progress: {
        answers: { 1: 'x'.repeat(600 * 1024) },
      },
    }, cookie),
    { params: Promise.resolve({ paperId: 'calculus-midterm' }) },
  );
  assert.equal(hugeRes.status, 413);

  const put1 = await itemRoute.PUT(
    request('/api/me/progress/calculus-midterm', 'PUT', {
      progress: {
        answers: { 1: 'A', 2: 'B' },
        drafts: { 3: 'step 1' },
        starred: [2, 5],
        wrongIds: [2],
        history: [{ score: 85, total: 100, durationSec: 900, date: '2026-12-07T08:00:00.000Z' }],
      },
      mode: 'replace',
    }, cookie),
    { params: Promise.resolve({ paperId: 'calculus-midterm' }) },
  );
  assert.equal(put1.status, 200);
  const body1 = await put1.json();
  assert.equal(body1.success, true);
  assert.deepEqual(body1.item.summary, {
    answered: 2,
    wrong: 1,
    starred: 2,
    lastExamAt: Date.parse('2026-12-07T08:00:00.000Z'),
  });

  // Unstar & clear wrong item with matching baseUpdatedAt should stick.
  const put2 = await itemRoute.PUT(
    request('/api/me/progress/calculus-midterm', 'PUT', {
      progress: {
        answers: { 1: 'A', 2: 'C' },
        drafts: { 3: 'step 1' },
        starred: [5],
        wrongIds: [],
        history: [{ score: 85, total: 100, durationSec: 900, date: '2026-12-07T08:00:00.000Z' }],
      },
      mode: 'replace',
      baseUpdatedAt: body1.item.updatedAt,
    }, cookie),
    { params: Promise.resolve({ paperId: 'calculus-midterm' }) },
  );
  assert.equal(put2.status, 200);
  const body2 = await put2.json();
  assert.deepEqual(body2.item.progress.starred, [5]);
  assert.deepEqual(body2.item.progress.wrongIds, []);
  assert.equal(body2.item.progress.answers['2'], 'C');
});

test('concurrent offline edits merge cleanly and preserve webState + session + history', async () => {
  const cookie = await signUp('merge@example.com');
  const itemRoute = require('../app/api/me/progress/[paperId]/route.ts');
  const syncRoute = require('../app/api/me/progress/sync/route.ts');

  const initialPut = await itemRoute.PUT(
    request('/api/me/progress/os-exam-b', 'PUT', {
      progress: {
        answers: { 1: 'A', 2: 'B' },
        starred: [1],
        wrongIds: [2],
        history: [{ score: 60, total: 100, durationSec: 600, date: '2026-12-06T10:00:00.000Z' }],
        webState: { mode: 'practice', lang: 'bi', exam: { 1: 'A' }, startedAt: 12345 },
        updatedAt: 1000,
      },
    }, cookie),
    { params: Promise.resolve({ paperId: 'os-exam-b' }) },
  );
  const initialBody = await initialPut.json();
  const staleBase = initialBody.item.updatedAt - 10;

  const syncRes = await syncRoute.POST(
    request('/api/me/progress/sync', 'POST', {
      items: [
        {
          paperId: 'os-exam-b',
          dirty: true,
          baseUpdatedAt: staleBase,
          progress: {
            answers: { 2: 'D', 3: 'C' },
            starred: [4],
            wrongIds: [3],
            history: [{ score: 92, total: 100, durationSec: 720, date: '2026-12-07T09:00:00.000Z' }],
            session: { practiceGrades: { 5: { score: 8, feedback: 'good' } } },
            updatedAt: initialBody.item.updatedAt + 5000,
          },
        },
      ],
    }, cookie),
  );
  assert.equal(syncRes.status, 200);
  const syncBody = await syncRes.json();
  assert.equal(syncBody.items.length, 1);
  const merged = syncBody.items[0].progress;
  assert.deepEqual(merged.answers, { 1: 'A', 2: 'D', 3: 'C' });
  assert.deepEqual(merged.starred, [1, 4]);
  assert.deepEqual(merged.wrongIds, [2, 3]);
  assert.equal(merged.history.length, 2);
  assert.equal(merged.webState.lang, 'bi');
  assert.equal(merged.session.practiceGrades['5'].score, 8);
});

test('accounts are strictly isolated from each other', async () => {
  const cookieA = await signUp('usera@example.com');
  const cookieB = await signUp('userb@example.com');
  const listRoute = require('../app/api/me/progress/route.ts');
  const itemRoute = require('../app/api/me/progress/[paperId]/route.ts');

  await itemRoute.PUT(
    request('/api/me/progress/physics-mechanics', 'PUT', {
      progress: { answers: { 1: 'A' }, wrongIds: [1] },
    }, cookieA),
    { params: Promise.resolve({ paperId: 'physics-mechanics' }) },
  );

  const listB = await (await listRoute.GET(request('/api/me/progress', 'GET', undefined, cookieB))).json();
  assert.equal(listB.items.length, 0);

  const getB = await (
    await itemRoute.GET(request('/api/me/progress/physics-mechanics', 'GET', undefined, cookieB), {
      params: Promise.resolve({ paperId: 'physics-mechanics' }),
    })
  ).json();
  assert.equal(getB.item, null);
});

test('webStateJsonToCanonical and canonicalToWebStateJson round-trip without losing extra fields', () => {
  const { webStateJsonToCanonical, canonicalToWebStateJson } = require('../lib/web-progress-bridge.ts');
  const base = {
    answers: { 1: 'A' },
    drafts: {},
    starred: [1],
    wrongIds: [],
    history: [{ score: 90, total: 100, durationSec: 500, date: '2026-12-07T01:00:00.000Z' }],
    lastPracticeQuestionId: 3,
    session: { practiceGrades: { 4: { score: 9, feedback: 'nice' } } },
    updatedAt: 100,
  };

  const webJson = JSON.stringify({
    mode: 'exam',
    lang: 'en',
    practice: { 1: 'B', 2: 'C' },
    exam: { 1: 'D' },
    drafts: { 2: 'note' },
    stars: [2],
    wrong: [1],
    startedAt: 99999,
    result: { score: 10 },
  });

  const canonical = webStateJsonToCanonical(webJson, base, 500);
  assert.deepEqual(canonical.answers, { 1: 'B', 2: 'C' });
  assert.deepEqual(canonical.history, base.history);
  assert.equal(canonical.lastPracticeQuestionId, 3);
  assert.deepEqual(canonical.session, base.session);

  const roundTrip = JSON.parse(canonicalToWebStateJson(canonical));
  assert.equal(roundTrip.mode, 'exam');
  assert.equal(roundTrip.lang, 'en');
  assert.deepEqual(roundTrip.practice, { 1: 'B', 2: 'C' });
  assert.deepEqual(roundTrip.exam, { 1: 'D' });
  assert.deepEqual(roundTrip.stars, [2]);
  assert.deepEqual(roundTrip.wrong, [1]);
});
