import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import vm from 'node:vm';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    keep: { type: 'boolean' },
    cookie: { type: 'string' },
    email: { type: 'string' },
    password: { type: 'string' },
  },
});
const baseUrl = new URL(values.url ?? process.env.TPAPER_CANARY_URL ?? 'https://tpaper.tpgofighting.top');
const runId = randomUUID();
const fileName = 'tpaper-canary-' + runId + '.txt';
const fixture = [
  'Calculus and English Reading Comprehension',
  'Canary reference ' + runId,
  '',
  'Calculus',
  String.raw`1. For $f(x)=\frac{x^2-1}{x-1}$ with $x\ne 1$, find $\lim_{x\to 1} f(x)$ and illustrate the removable discontinuity on the graph.`,
  '',
  'English Reading Comprehension',
  'Passage A',
  'The town library extended its evening hours so that people who work during the day could borrow books after work.',
  '',
  '2. Why did the library stay open later?',
  'A. To serve people who work during the day.',
  'B. To reduce the number of borrowed books.',
  'C. To move its reading classes to the morning.',
  'D. To close over the weekend.',
].join('\n');

const safeId = /^[a-z0-9][a-z0-9_-]{0,179}$/i;
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
// Match the same Unicode ranges as lib/emoji.ts.
const emoji = /[#*0-9]\uFE0F?\u20E3|[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}]/u;
const mathSpan = /(?<!\\)(\$\$?)(?!\$)(?:\\\$|[^$])*?(?<!\\)\1(?!\$)|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g;

let sessionCookie = (values.cookie ?? process.env.TPAPER_CANARY_COOKIE ?? '').trim();

async function ensureSessionCookie() {
  if (sessionCookie) return sessionCookie;
  const email = (values.email ?? process.env.TPAPER_CANARY_EMAIL ?? '').trim();
  const password = values.password ?? process.env.TPAPER_CANARY_PASSWORD ?? '';
  if (!email || !password) return '';
  const res = await fetch(new URL('/api/auth/sign-in/email', baseUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: baseUrl.origin,
      'User-Agent': 'TPaper-Canary/1.0',
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(res.ok, `/api/auth/sign-in/email failed (${res.status})`);
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  sessionCookie = setCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  assert.ok(sessionCookie.includes('session_token='), 'Auth did not return a session cookie');
  return sessionCookie;
}

async function request(path, options) {
  const headers = new Headers(options?.headers);
  headers.set('User-Agent', 'TPaper-Canary/1.0');
  headers.set('Origin', baseUrl.origin);
  if (sessionCookie) headers.set('Cookie', sessionCookie);
  const response = await fetch(new URL(path, baseUrl), {
    ...options,
    headers,
    cache: 'no-store',
  });
  assert.ok(response.ok, path + ' returned HTTP ' + response.status);
  const result = await response.json();
  assert.ok(result.success, path + ' failed: ' + (result.error ?? 'unknown error'));
  return result;
}

async function poll(path, seconds, readResult) {
  const signal = AbortSignal.timeout(seconds * 1000);
  try {
    for (;;) {
      const result = readResult(await request(path, { signal }));
      signal.throwIfAborted();
      if (result !== undefined) return result;
      await delay(1000, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) throw new Error(path + ' exceeded ' + seconds + ' seconds', { cause: error });
    throw error;
  }
}

function checkQuality(paper, html) {
  assert.equal(typeof html, 'string', 'Paper HTML is missing');
  assert.equal(paper.questions?.length, 2, 'Expected one Calculus and one English question');
  for (const question of paper.questions) {
    const fields = [
      question.question, question.formula, question.correctAnswer, question.explanation,
      ...(question.options ?? []).flatMap(({ key, text }) => [key, text]),
    ];
    for (const value of fields.flat()) {
      if (typeof value === 'string') {
        assert.doesNotMatch(value, /[\x08\x0c\x0d\x09]/, 'Control character in question ' + question.id);
      }
    }
    if (question.type !== 'single-choice' && question.type !== 'multiple-choice') {
      for (const answer of [question.correctAnswer].flat()) {
        assert.ok(hasText(answer), 'Missing answer for question ' + question.id);
        assert.doesNotMatch(answer.replace(mathSpan, ''), /\\[a-zA-Z]+/, 'Bare LaTeX in answer ' + question.id);
      }
    }
    const exp = (question.explanation ?? '').trim();
    assert.doesNotMatch(exp, /初版解析|根据题目考查核心概念与专业知识分析得出/, 'Stub explanation in question ' + question.id);
    const sectionsMatch = /^【考查知识点】([\s\S]*?)【逐步推理】([\s\S]*?)【常见错误】([\s\S]*?)【结论】([\s\S]*)$/.exec(exp);
    assert.ok(sectionsMatch, 'Missing 4-part structured explanation in question ' + question.id);
    const parts = sectionsMatch.slice(1).map((part) => part.replace(/\s+/g, ''));
    assert.ok(parts.every((part) => part.length >= 8), 'Too-short explanation section in question ' + question.id);
    assert.ok(parts[1].length >= 30, 'Step-by-step reasoning too short in question ' + question.id);
    assert.ok(exp.replace(/\s+/g, '').length >= 160, 'Explanation total length < 160 in question ' + question.id);
    assert.ok(Array.isArray(question.annotations) && question.annotations.length >= 2, 'Missing tri-color annotations in question ' + question.id);
    assert.ok(question.annotations.every((ann) => hasText(ann?.text) && ['orange', 'blue', 'red'].includes(ann?.color)), 'Invalid annotation in question ' + question.id);
  }
  assert.match(html, /【考查知识点】/, 'Rendered HTML missing knowledge section');
  assert.match(html, /【逐步推理】/, 'Rendered HTML missing reasoning section');
  const inlineScripts = [...html.matchAll(/<script(?![^>]*src=)([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(inlineScripts.length > 0, 'Missing inline script in rendered HTML');
  for (const match of inlineScripts) {
    if (!match[1].includes('application/json')) {
      assert.doesNotThrow(() => new vm.Script(match[2], { filename: 'canary-paper.js' }), 'Invalid inline JS in rendered HTML');
    }
  }
  assert.doesNotMatch(JSON.stringify(paper), emoji, 'Emoji in manifest');
  const decodedHtml = html.replace(/&#(x[\da-f]+|\d+);?/gi, (entity, value) => {
    const codePoint = /^x/i.test(value) ? Number.parseInt(value.slice(1), 16) : Number(value);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
  assert.doesNotMatch(decodedHtml, emoji, 'Emoji in HTML');

  const [calculus, reading] = paper.questions;
  assert.ok(hasText(calculus.answerFigure), 'Missing Calculus answerFigure');
  const figure = paper.figures?.[calculus.answerFigure];
  const svg = typeof figure === 'string' ? figure : figure?.svg;
  assert.ok(hasText(svg) && /^<svg\b[^>]*>[\s\S]+<\/svg>$/i.test(svg.trim()), 'Invalid Calculus SVG');
  assert.match(html, /<figure\b[^>]*\bclass="[^"]*\bfigure-card\b/, 'Missing rendered figure-card');

  assert.ok(hasText(reading.passageId), 'Missing English passageId');
  const passage = paper.passages?.[reading.passageId];
  const passageText = typeof passage === 'string' ? passage : passage?.content;
  assert.ok(hasText(passageText), 'Missing English passage text');
  const highlights = reading.passageHighlights;
  assert.ok(Array.isArray(highlights) && highlights.length > 0 && highlights.every((highlight) =>
    hasText(highlight?.quote) && hasText(highlight?.note)), 'Missing English highlight quote or note');
  assert.match(html, /<mark class="tp-hl\b/, 'Missing rendered passage highlight');
}

function cleanup(jobId, paperId) {
  if (values.keep || !jobId || !paperId) return;
  const papers = join('data', 'papers');
  const paperDir = join(papers, paperId);
  if (!existsSync(paperDir)) return;
  const jobDir = join('data', 'jobs', jobId);
  const statusPath = join(jobDir, 'status.json');
  if (!existsSync(statusPath)) return;
  const localJob = JSON.parse(readFileSync(statusPath, 'utf8'));
  if (localJob.fileName !== fileName || localJob.paperId !== paperId) return;

  const indexPath = join(papers, '.hash-index.json');
  if (existsSync(indexPath)) {
    const index = JSON.parse(readFileSync(indexPath, 'utf8'));
    const hash = createHash('sha256').update(fixture).digest('hex');
    if (index[hash] === paperId) {
      delete index[hash];
      const tempPath = indexPath + '.' + runId + '.tmp';
      try {
        writeFileSync(tempPath, JSON.stringify(index), { flag: 'wx' });
        renameSync(tempPath, indexPath);
      } finally {
        rmSync(tempPath, { force: true });
      }
    }
  }
  rmSync(paperDir, { recursive: true, force: true });
  rmSync(jobDir, { recursive: true, force: true });
}

let jobId;
let paperId;
try {
  await ensureSessionCookie();
  const form = new FormData();
  form.set('file', new Blob([fixture], { type: 'text/plain' }), fileName);
  const upload = await request('/api/papers/upload', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  assert.ok(typeof upload.jobId === 'string' && safeId.test(upload.jobId), 'Upload returned an invalid job ID');
  jobId = upload.jobId;
  const job = await poll('/api/papers/status/' + jobId, 150, ({ job }) => {
    assert.ok(job, 'Missing job status');
    assert.notEqual(job.status, 'failed', job.error ?? 'Paper generation failed');
    return job.status === 'ready' ? job : undefined;
  });
  assert.ok(typeof job.paperId === 'string' && safeId.test(job.paperId), 'Ready job returned an invalid paper ID');
  paperId = job.paperId;
  const { paper, html } = await request('/api/papers/' + paperId, { signal: AbortSignal.timeout(15_000) });
  assert.equal(paper?.id, paperId, 'Unexpected paper in response');
  assert.notEqual(paper?.enriching, true, 'Paper must finish deep enrichment before job reports ready');
  checkQuality(paper, html);
  console.log('Canary passed for paper ' + paperId + ' (immediate ready depth & inline JS verified)');
} catch (error) {
  console.error('Canary failed: ' + error.message);
  process.exitCode = 1;
} finally {
  try {
    if (!values.keep && paperId && sessionCookie) {
      await fetch(new URL('/api/admin/papers/' + encodeURIComponent(paperId), baseUrl), {
        method: 'DELETE',
        headers: { Cookie: sessionCookie, Origin: baseUrl.origin, 'User-Agent': 'TPaper-Canary/1.0' },
        signal: AbortSignal.timeout(15_000),
      }).catch(() => {});
    }
    cleanup(jobId, paperId);
  } catch (error) {
    console.error('Canary cleanup failed: ' + error.message);
    process.exitCode = 1;
  }
}
