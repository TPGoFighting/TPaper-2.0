const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-exam-report-'));
process.chdir(directory);

const keys = ['ANTIGRAVITY_API_KEY', 'QWEN_API_KEY'];
const savedKeys = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
for (const key of keys) delete process.env[key];

after(() => {
  require('../lib/db.ts').getScopedDb().close();
  for (const key of keys) {
    if (savedKeys[key] !== undefined) process.env[key] = savedKeys[key];
  }
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

const sampleIds = ['calculus-midterm', 'physics-mechanics'];

function postJson(post, endpoint, body) {
  return post(new Request(`http://localhost/api/papers/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

test('prediction delta distinguishes exact, over, under and missing estimates', () => {
  const { computePredictionDelta } = require('../lib/exam-report.ts');
  for (const [prediction, status, delta] of [[80, 'exact', 0], [86.5, 'over', 6.5], [72, 'under', -8]]) {
    const result = computePredictionDelta(prediction, 80);
    assert.equal(result.status, status);
    assert.equal(result.delta, delta);
  }
  assert.equal(computePredictionDelta(undefined, 80), null);
});

test('exam snapshot ranks missed points and distinguishes lucky guesses from missed guesses', () => {
  const { buildExamReportSnapshot } = require('../lib/exam-report.ts');
  const snapshot = buildExamReportSnapshot({
    durationSec: 120,
    questions: [
      { id: 1, type: 'single-choice', points: 3, earned: 0, guessed: true },
      { id: 2, type: 'long-answer', points: 12, earned: 4, annotations: [
        { color: 'blue', label: '知识点', text: '核对定义' },
        { color: 'red', label: '易错陷阱', text: '先确认积分上下限' },
      ] },
      { id: 3, type: 'single-choice', points: 5, earned: 5, guessed: true },
    ],
  });
  assert.deepEqual(snapshot.wrongQuestions.map(({ id, lost }) => [id, lost]), [[2, 8], [1, 3]]);
  assert.equal(snapshot.wrongQuestions[0].trap, '先确认积分上下限');
  assert.deepEqual(snapshot.luckyGuesses.map(({ id }) => id), [3]);
  assert.equal(snapshot.guessedWrongCount, 1);
});

test('weak types require three consecutive results below 60% in cross-paper date order', () => {
  const { detectWeakTypeStreaks } = require('../lib/exam-report.ts');
  const attempt = (day, earned, paperId) => ({
    date: `2026-12-0${day}T08:00:00.000Z`, paperId,
    typeStats: { 'fill-blank': { earned, total: 10, count: 2 } },
  });
  const oldest = attempt(1, 4, sampleIds[0]);
  const middle = attempt(2, 5, sampleIds[1]);
  const latest = attempt(3, 3, sampleIds[0]);
  assert.deepEqual(detectWeakTypeStreaks([latest, oldest]), []);
  const [alert, ...rest] = detectWeakTypeStreaks([latest, oldest, middle]);
  assert.deepEqual(rest, []);
  assert.deepEqual([alert.type, alert.streak, alert.latestRate], ['fill-blank', 3, 0.3]);
  assert.deepEqual(detectWeakTypeStreaks([latest, oldest, middle, attempt(4, 6, sampleIds[1])]), []);
});

test('review counter includes only due papers with unresolved mistakes', () => {
  const { countDueReviewPapers } = require('../lib/exam-report.ts');
  assert.equal(countDueReviewPapers([
    { wrongCount: 2, reviewDueAt: 90 }, { wrongCount: 1, reviewDueAt: 100 },
    { wrongCount: 1, reviewDueAt: 101 }, { wrongCount: 0, reviewDueAt: 90 }, { wrongCount: 2 },
  ], 100), 2);
});

const attempt = { score: 70, total: 100, durationSec: 300, date: '2026-12-07T08:00:00.000Z' };
const diagnosis = { summary: '需要复盘', actions: ['重做错题'], traps: [], generatedAt: '2026-12-07T08:05:00.000Z' };

test('progress merge keeps the original prediction and attaches a diagnosis to the same attempt', () => {
  const { mergePaperProgress, sanitizePaperProgress } = require('../lib/study-sync.ts');
  const recorded = sanitizePaperProgress({ history: [{ ...attempt, predictedScore: 80 }] }, 100);
  const diagnosed = sanitizePaperProgress({ history: [{ ...attempt, predictedScore: 95, aiDiagnosis: diagnosis }] }, 200);
  assert.deepEqual(mergePaperProgress(recorded, diagnosed).history, [{ ...attempt, predictedScore: 80, aiDiagnosis: diagnosis }]);
});

test('progress upsert in replace mode keeps the recorded prediction', () => {
  const { getScopedDb } = require('../lib/db.ts');
  const { upsertUserPaperProgress } = require('../lib/study-sync.ts');
  getScopedDb().prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, 0, 0)')
    .run('student', 'Student', 'exam-report@example.com');
  const replace = (history) => upsertUserPaperProgress('student', sampleIds[0], { history }, { mode: 'replace' }).progress;
  replace([{ ...attempt, predictedScore: 80 }]);
  assert.deepEqual(replace([{ ...attempt, predictedScore: 95, aiDiagnosis: diagnosis }]).history, [
    { ...attempt, predictedScore: 80, aiDiagnosis: diagnosis },
  ]);
  assert.equal(replace([attempt]).history[0].predictedScore, 80);
});

test('offline merge clears stale wrong IDs and records a later miss again', () => {
  const { mergePaperProgress, sanitizePaperProgress } = require('../lib/study-sync.ts');
  const stale = sanitizePaperProgress({ wrongIds: [2, 4] }, 100);
  const resolved = sanitizePaperProgress({ resolvedWrongIds: [2] }, 200);
  const merged = mergePaperProgress(resolved, stale);
  assert.deepEqual(merged.wrongIds, [4]);
  assert.deepEqual(merged.resolvedWrongIds, [2]);
  const missedAgain = mergePaperProgress(merged, sanitizePaperProgress({ wrongIds: [2] }, 300));
  assert.deepEqual(missedAgain.wrongIds, [2, 4]);
  assert.deepEqual(missedAgain.resolvedWrongIds ?? [], []);
});

function assertWeights(rubric) {
  assert.equal(rubric.typeMix.reduce((sum, item) => sum + item.count, 0), rubric.questionCount);
  assert.equal(rubric.typeMix.reduce((sum, item) => sum + item.weightPercent, 0), 100);
  assert.equal(rubric.sectionWeights.reduce((sum, item) => sum + item.weightPercent, 0), 100);
  assert.equal(Object.values(rubric.difficultyMix).reduce((sum, value) => sum + value, 0), 100);
}

test('deterministic rubric averages sample paper sizes and balances counts and weights', () => {
  const { SAMPLE_PAPERS } = require('../lib/sample-papers.ts');
  const { extractDeterministicRubric } = require('../lib/agent/exam-rubric.ts');
  const papers = sampleIds.map((id) => SAMPLE_PAPERS[id]);
  const rubric = extractDeterministicRubric(papers, '关注公式');
  assert.deepEqual(rubric.sourcePaperIds, sampleIds);
  assert.equal(rubric.questionCount, Math.round((papers[0].questions.length + papers[1].questions.length) / 2));
  assert.equal(rubric.durationMinutes, Math.round((papers[0].durationMinutes + papers[1].durationMinutes) / 2));
  assert.equal(rubric.totalPoints, Math.round((papers[0].totalPoints + papers[1].totalPoints) / 2));
  assert.ok(rubric.styleNotes.some((note) => note.includes('关注公式')));
  assertWeights(rubric);
});

test('rubric route validates reference IDs and serves an offline rubric', async () => {
  const { POST } = require('../app/api/papers/rubric/route.ts');
  const post = (sourcePaperIds, note) => postJson(POST, 'rubric', { sourcePaperIds, note });
  assert.equal((await post([sampleIds[0]])).status, 400);
  assert.equal((await post(['a', 'b', 'c', 'd', 'e', 'f'])).status, 400);
  assert.equal((await post([sampleIds[0], ` ${sampleIds[0]} `])).status, 400);
  assert.equal((await post([sampleIds[0], '../bad'])).status, 400);
  assert.equal((await post([sampleIds[0], 'toString'])).status, 404);
  assert.equal((await post(sampleIds, 42)).status, 400);
  const response = await post(sampleIds, '  关注推导  ');
  assert.equal(response.status, 200, await response.clone().text());
  const { success, source, rubric } = await response.json();
  assert.equal(success, true);
  assert.equal(source, 'heuristic');
  assert.equal(rubric.note, '关注推导');
  assertWeights(rubric);
});

test('diagnose route rejects invalid inputs and returns an offline diagnosis', async () => {
  const { POST } = require('../app/api/papers/diagnose/route.ts');
  const post = (body) => postJson(POST, 'diagnose', body);
  const result = { paperTitle: '微积分', score: 70, total: 100 };
  for (const invalid of [null, { ...result, paperTitle: ' ' }, { ...result, score: -1 },
    { ...result, total: 0 }, { ...result, wrongItems: {} }, { ...result, guessedCorrectItems: 'invalid' }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  const response = await post({ ...result, wrongItems: [
    { id: 1, type: 'long-answer', question: '求导', points: 15, earned: 5, traps: ['漏写定义域'] },
  ] });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.source, 'heuristic');
  assert.match(body.diagnosis.summary, /70\/100/);
  assert.equal(body.diagnosis.actions.length, 3);
  assert.equal(body.diagnosis.traps[0], '第 1 题：漏写定义域');
});

test('diagnose route sanitizes an AI diagnosis and falls back on malformed JSON', async (t) => {
  const { POST } = require('../app/api/papers/diagnose/route.ts');
  const env = require('../lib/env.ts');
  const client = require('../lib/llm/client.ts');
  t.mock.method(env, 'getLlmEnv', () => ({ qwenApiKey: 'test' }));
  const replies = ['{"summary": "非法 JSON",}', JSON.stringify({
    summary: '  审题失分较多。  ', actions: [' 核对定义域 ', '复核单位', '重做错题'], traps: [' 漏看符号 '],
  })];
  const call = t.mock.method(client, 'callQwenLLM', async () => replies.shift());
  const post = () => postJson(POST, 'diagnose', { paperTitle: '微积分', score: 70, total: 100 });
  const fallback = await post();
  assert.equal(fallback.status, 200);
  assert.equal((await fallback.json()).source, 'heuristic');
  assert.equal(call.mock.callCount(), 1);

  const response = await post();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.source, 'ai');
  assert.equal(body.diagnosis.summary, '审题失分较多。');
  assert.deepEqual(body.diagnosis.actions, ['核对定义域', '复核单位', '重做错题']);
  assert.deepEqual(body.diagnosis.traps, ['漏看符号']);
  assert.equal(call.mock.callCount(), 2);
});

const validRubric = {
  sourcePaperIds: sampleIds, sourceTitles: [' 卷一 ', '卷二'], subject: ' 数学 ', grade: '大学',
  questionCount: 2, totalPoints: 10, durationMinutes: 35,
  typeMix: [{ type: 'fill-blank', count: 2, pointsEach: 5, weightPercent: 100 }],
  sectionWeights: [{ title: ' 填空题 ', weightPercent: 100, sampleTopics: [' 导数 '] }],
  difficultyMix: { easy: 1, medium: 2, hard: 1 }, styleNotes: [' 重视基本概念 '], note: ' 重点是导数 ',
};

test('mock route validates every multi-paper reference, including rubric-only references', async () => {
  const { POST } = require('../app/api/papers/mock/route.ts');
  const post = (body) => postJson(POST, 'mock', body);
  assert.equal((await post({ sourcePaperIds: [sampleIds[0], 'missing-paper'] })).status, 404);
  assert.equal((await post({ sourcePaperId: sampleIds[0], sourcePaperIds: [sampleIds[1], 'toString'] })).status, 404);
  assert.equal((await post({ sourcePaperId: sampleIds[0], examRubric: { ...validRubric,
    sourcePaperIds: [sampleIds[0], 'missing-paper'],
  } })).status, 404);
});

test('multi-paper mock uses the first reference and rubric targets in the blueprint', async (t) => {
  const { POST } = require('../app/api/papers/mock/route.ts');
  const { getJob, getPaperById } = require('../lib/agent/orchestrator.ts');
  const { SAMPLE_PAPERS } = require('../lib/sample-papers.ts');
  const client = require('../lib/llm/client.ts');
  const previousEngine = process.env.TPAPER_ENGINE;
  process.env.TPAPER_ENGINE = 'qwen';
  t.after(() => {
    if (previousEngine === undefined) delete process.env.TPAPER_ENGINE;
    else process.env.TPAPER_ENGINE = previousEngine;
  });

  let blueprintContext;
  t.mock.method(client, 'callQwenLLM', async ([system, user]) => {
    if (system.content.includes('items 题量与题型结构严格遵循 scaleGuide')) {
      blueprintContext = JSON.parse(user.content);
      return JSON.stringify({ durationMinutes: 90, items: [
        { slot: 1, section: '填空题', type: 'fill-blank', points: 5, topic: '导数' },
        { slot: 2, section: '填空题', type: 'fill-blank', points: 5, topic: '极限' },
      ] });
    }
    return JSON.stringify({ questions: [
      { type: 'fill-blank', question: '函数 f(x) = x³ 在 x = 2 处的导数为 ____。', points: 5, correctAnswer: '12' },
      { type: 'fill-blank', question: '等比数列首项为 4，公比为 1/2，其极限为 ____。', points: 5, correctAnswer: '0' },
    ] });
  });

  const response = await postJson(POST, 'mock', { sourcePaperIds: sampleIds, examRubric: validRubric });
  assert.equal(response.status, 200, await response.clone().text());
  const { jobId, fileName } = await response.json();
  assert.equal(fileName, '数学（2卷考情预测卷）');
  for (let i = 0; i < 40 && !['ready', 'failed'].includes(getJob(jobId)?.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const job = getJob(jobId);
  assert.equal(job.status, 'ready', job.error);
  assert.equal(blueprintContext.sourcePaper.title, SAMPLE_PAPERS[sampleIds[0]].title);
  assert.equal(blueprintContext.additionalSourcePapers[0].id, sampleIds[1]);
  assert.deepEqual(blueprintContext.examRubric.difficultyMix, { easy: 25, medium: 50, hard: 25 });
  assert.deepEqual([blueprintContext.targetQuestionCount, blueprintContext.targetTotalPoints, blueprintContext.targetDurationMinutes], [2, 10, 35]);
  const paper = getPaperById(job.paperId);
  assert.equal(paper.sourcePaperId, sampleIds[0]);
  assert.equal(paper.title, '数学（多卷考情预测卷）');
  assert.equal(paper.durationMinutes, 35);
});

test('mock configuration sanitizes rubric fields and rejects malformed references or rubric values', () => {
  const { parseExamRubric, parseMockConfig } = require('../lib/agent/mock-options.ts');
  assert.deepEqual(parseMockConfig({}, 'mock-paper'), { mode: 'mock-paper' });
  assert.equal(parseExamRubric(undefined), undefined);
  const config = parseMockConfig({ sourcePaperIds: [` ${sampleIds[0]} `, ...sampleIds], examRubric: validRubric }, 'mock-paper');
  assert.deepEqual(config.sourcePaperIds, sampleIds);
  assert.deepEqual(config.examRubric, {
    ...validRubric, sourceTitles: ['卷一', '卷二'], subject: '数学', note: '重点是导数',
    sectionWeights: [{ title: '填空题', weightPercent: 100, sampleTopics: ['导数'] }],
    difficultyMix: { easy: 25, medium: 50, hard: 25 }, styleNotes: ['重视基本概念'],
  });
  for (const sourcePaperIds of [[], ['../bad'], [null], ['a', 'b', 'c', 'd', 'e', 'f']]) {
    assert.throws(() => parseMockConfig({ sourcePaperIds }, 'mock-paper'), /试卷编号/);
  }
  for (const examRubric of [null, { ...validRubric, questionCount: 51 }, { ...validRubric, durationMinutes: 9 },
    { ...validRubric, typeMix: [{ type: 'essay', count: 2, pointsEach: 5, weightPercent: 100 }] }]) {
    assert.throws(() => parseMockConfig({ examRubric }, 'mock-paper'), /考情/);
  }
});
