const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const testDir = mkdtempSync(join(tmpdir(), 'tpaper-mock-exam-'));
process.chdir(testDir);

after(() => {
  process.chdir(originalCwd);
  rmSync(testDir, { recursive: true, force: true });
});

function withMockEnv(t, overrides = {}) {
  const keys = [
    'TPAPER_ENGINE',
    'ANTIGRAVITY_API_KEY',
    'ANTIGRAVITY_API_CONCURRENCY',
    'ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH',
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.TPAPER_ENGINE = 'antigravity-api';
  process.env.ANTIGRAVITY_API_KEY = 'test-key';
  process.env.ANTIGRAVITY_API_CONCURRENCY = '2';
  process.env.ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH = '1';
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

function messagesJson(payload) {
  return new Response(
    JSON.stringify({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

test('POST /api/papers/mock validates input and rejects missing or unknown sourcePaperId', async () => {
  const { POST } = require('../app/api/papers/mock/route.ts');
  const postJson = (body) => POST(new Request('http://localhost/api/papers/mock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));

  assert.equal((await postJson({})).status, 400);
  assert.equal((await postJson({ sourcePaperId: 'no-such-paper-id' })).status, 404);
  assert.equal((await postJson({ sourcePaperId: 'calculus-midterm', difficulty: 'impossible' })).status, 400);
  assert.equal((await postJson({ sourcePaperId: 'calculus-midterm', scale: 'huge' })).status, 400);
  assert.equal((await postJson({ sourcePaperId: 'calculus-midterm', wrongQuestionIds: [0] })).status, 400);
});

test('POST /api/papers/mock generates variant mock paper, prevents verbatim copying, and filters wrongQuestionIds', async (t) => {
  withMockEnv(t);
  const { SAMPLE_PAPERS } = require('../lib/sample-papers.ts');
  const { getJob, getPaperById, listAllPapers, runGenerationPipeline } = require('../lib/agent/orchestrator.ts');
  const { POST } = require('../app/api/papers/mock/route.ts');

  const sourcePaper = SAMPLE_PAPERS['calculus-midterm'];
  const firstSourceStem = sourcePaper.questions[0].question;
  const blueprintContexts = [];
  let antiCopyRetried = false;

  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const req = JSON.parse(body);
    const system = String(req.system || '');
    const userText = String(req.messages?.[0]?.content || '');
    const payload = JSON.parse(userText);

    if (system.includes('items 题量与题型结构严格遵循 scaleGuide')) {
      blueprintContexts.push(payload);
      return messagesJson({
        title: '微积分期中变式模拟卷',
        subject: '微积分',
        grade: '大学本科',
        durationMinutes: 45,
        items: [
          { slot: 1, section: '一、选择题', type: 'single-choice', points: 5, topic: '极限', difficulty: 'hard', instruction: '出变式题', sourceQuestionId: 1 },
          { slot: 2, section: '一、选择题', type: 'single-choice', points: 5, topic: '导数', difficulty: 'hard', instruction: '出变式题', sourceQuestionId: 3 },
        ],
      });
    }

    if (payload.antiCopyWarning) {
      antiCopyRetried = true;
      return messagesJson({
        questions: [{
          id: 1,
          section: '一、选择题',
          type: 'single-choice',
          question: '求函数 $f(x) = \\frac{\\sin(3x)}{x}$ 当 $x \\to 0$ 时的极限值。',
          options: [
            { key: 'A', text: '1' },
            { key: 'B', text: '2' },
            { key: 'C', text: '3' },
            { key: 'D', text: '0' },
          ],
          correctAnswer: 'C',
          points: 5,
          explanation: '利用重要极限可得结果为 3。',
        }],
      });
    }

    // First attempt deliberately copies the first source question stem to trigger anti-copy regeneration.
    return messagesJson({
      questions: [
        {
          id: 1,
          section: '一、选择题',
          type: 'single-choice',
          question: firstSourceStem,
          options: [
            { key: 'A', text: '0' },
            { key: 'B', text: '1' },
            { key: 'C', text: '2' },
            { key: 'D', text: '3' },
          ],
          correctAnswer: 'B',
          points: 5,
          explanation: '极限基础题。',
        },
        {
          id: 2,
          section: '一、选择题',
          type: 'single-choice',
          question: '已知 $g(x) = e^{2x} + x^3$，求 $g\'(0)$ 的值。',
          options: [
            { key: 'A', text: '1' },
            { key: 'B', text: '2' },
            { key: 'C', text: '3' },
            { key: 'D', text: '4' },
          ],
          correctAnswer: 'B',
          points: 7,
          explanation: '求导并代入 x=0。',
        },
      ],
    });
  });

  const res = await POST(new Request('http://localhost/api/papers/mock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourcePaperId: 'calculus-midterm',
      difficulty: 'hard',
      scale: 'quiz',
      wrongQuestionIds: [1, 3],
      focusNote: '重点强化极限与导数',
    }),
  }));
  assert.equal(res.status, 200);
  const receipt = await res.json();
  assert.equal(receipt.success, true);

  // Wait for background pipeline triggered by setImmediate
  await new Promise(setImmediate);
  for (let i = 0; i < 40; i++) {
    const job = getJob(receipt.jobId);
    if (job?.status === 'ready' || job?.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 20));
  }

  const job = getJob(receipt.jobId);
  assert.equal(job.status, 'ready', job.error);
  assert.equal(job.mode, 'mock-paper');
  assert.equal(antiCopyRetried, true);
  assert.equal(blueprintContexts[0].isWrongReview, true);
  assert.deepEqual(blueprintContexts[0].sourcePaper.questions.map((q) => q.id), [1, 3]);

  const paper = getPaperById(job.paperId);
  assert.equal(paper.generationKind, 'mock-paper');
  assert.equal(paper.sourcePaperId, 'calculus-midterm');
  assert.equal(paper.difficulty, 'hard');
  assert.equal(paper.totalPoints, 12);
  assert.notEqual(paper.questions[0].question, firstSourceStem);

  const summary = listAllPapers().find((item) => item.id === paper.id);
  assert.equal(summary.generationKind, 'mock-paper');
  assert.equal(summary.sourcePaperId, 'calculus-midterm');
  assert.equal(summary.difficulty, 'hard');
  assert.equal(typeof runGenerationPipeline, 'function');
});

test('mock-material upload and chunked complete bypass SHA-256 dedup and produce distinct mock papers', async (t) => {
  withMockEnv(t);
  const { getJob, getPaperById } = require('../lib/agent/orchestrator.ts');
  const { POST: uploadPost } = require('../app/api/papers/upload/route.ts');
  const { POST: chunkPost } = require('../app/api/papers/upload/chunk/route.ts');
  const { POST: completePost } = require('../app/api/papers/upload/complete/route.ts');

  let round = 0;
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const req = JSON.parse(body);
    const system = String(req.system || '');
    if (system.includes('items 题量与题型结构严格遵循 scaleGuide')) {
      round++;
      return messagesJson({
        title: `操作系统复习模拟卷 #${round}`,
        subject: '操作系统',
        grade: '大学计算机',
        durationMinutes: 45,
        items: [
          { slot: 1, section: '一、选择题', type: 'single-choice', points: 10, topic: '进程调度', difficulty: 'standard', instruction: '考查时间片轮转' },
        ],
      });
    }
    return messagesJson({
      questions: [{
        id: 1,
        section: '一、选择题',
        type: 'single-choice',
        question: `第 ${round} 套：在时间片轮转调度算法中，时间片过大会退化为哪种算法？`,
        options: [
          { key: 'A', text: '先来先服务 (FCFS)' },
          { key: 'B', text: '最短作业优先 (SJF)' },
          { key: 'C', text: '最高响应比优先' },
          { key: 'D', text: '多级反馈队列' },
        ],
        correctAnswer: 'A',
        points: 10,
        explanation: '时间片大于所有进程运行时间时等价于 FCFS。',
      }],
    });
  });

  const materialText = '操作系统笔记：进程调度包括 FCFS、SJF、时间片轮转 RR 与死锁预防。';
  const form = new FormData();
  form.append('text', materialText);
  form.append('fileName', 'os-notes.txt');
  form.append('mode', 'mock-material');
  form.append('mockConfig', JSON.stringify({ difficulty: 'standard', scale: 'quiz', focusNote: '进程调度' }));

  const res1 = await uploadPost(new Request('http://localhost/api/papers/upload', { method: 'POST', body: form }));
  assert.equal(res1.status, 200);
  const { jobId: jobId1 } = await res1.json();

  const uploadId = randomUUID();
  t.after(() => rmSync(join(tmpdir(), 'tpaper-chunks', uploadId), { recursive: true, force: true }));
  await chunkPost(new Request('http://localhost/api/papers/upload/chunk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uploadId,
      chunkIndex: 0,
      totalChunks: 1,
      dataBase64: Buffer.from(materialText, 'utf8').toString('base64'),
    }),
  }));
  const res2 = await completePost(new Request('http://localhost/api/papers/upload/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uploadId,
      totalChunks: 1,
      fileName: 'os-notes.txt',
      mode: 'mock-material',
      mockConfig: { difficulty: 'standard', scale: 'quiz' },
    }),
  }));
  assert.equal(res2.status, 200);
  const { jobId: jobId2 } = await res2.json();

  for (let i = 0; i < 60; i++) {
    const j1 = getJob(jobId1);
    const j2 = getJob(jobId2);
    if (j1?.status === 'ready' && j2?.status === 'ready') break;
    await new Promise((r) => setTimeout(r, 20));
  }

  const job1 = getJob(jobId1);
  const job2 = getJob(jobId2);
  assert.equal(job1.status, 'ready', job1.error);
  assert.equal(job2.status, 'ready', job2.error);
  assert.notEqual(job1.paperId, job2.paperId);
  assert.equal(getPaperById(job1.paperId).generationKind, 'mock-material');
  assert.equal(getPaperById(job2.paperId).generationKind, 'mock-material');
});

test('mock exam generator falls back to Qwen when Antigravity API returns HTTP 503', async (t) => {
  withMockEnv(t, { QWEN_API_KEY: 'test-qwen-key', ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH: '0' });
  t.after(() => {
    delete process.env.QWEN_API_KEY;
  });
  const { SAMPLE_PAPERS } = require('../lib/sample-papers.ts');
  const { runMockExamPipeline } = require('../lib/agent/mock-exam-generator.ts');

  let qwenCalls = 0;
  t.mock.method(global, 'fetch', async (url, { body }) => {
    if (String(url).includes('/antigravity/')) {
      return new Response(JSON.stringify({ error: { message: 'No available accounts' } }), { status: 503 });
    }
    qwenCalls++;
    const req = JSON.parse(body);
    const system = String(req.messages?.[0]?.content || '');
    const content = system.includes('items 题量与题型结构严格遵循 scaleGuide')
      ? JSON.stringify({
          title: '微积分备用通道模拟卷',
          subject: '微积分',
          grade: '大学本科',
          durationMinutes: 45,
          items: [
            { slot: 1, section: '一、选择题', type: 'single-choice', points: 5, topic: '极限', difficulty: 'standard', instruction: '出变式题' },
          ],
        })
      : JSON.stringify({
          questions: [{
            id: 1,
            section: '一、选择题',
            type: 'single-choice',
            question: '计算极限 $\\lim_{x \\to 0} \\frac{\\tan(2x)}{x}$ 的值。',
            options: [
              { key: 'A', text: '1' },
              { key: 'B', text: '2' },
              { key: 'C', text: '0' },
              { key: 'D', text: '不存在' },
            ],
            correctAnswer: 'B',
            points: 5,
            explanation: '利用等价无穷小可得结果为 2。',
          }],
        });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const result = await runMockExamPipeline({
    jobId: 'job_fallback_test',
    fileName: '微积分模拟卷',
    sourcePaper: SAMPLE_PAPERS['calculus-midterm'],
    mockOptions: { mode: 'mock-paper', sourcePaperId: 'calculus-midterm', scale: 'quiz' },
    onProgress() {},
  });
  assert.equal(qwenCalls, 2);
  assert.equal(result.manifest.generationKind, 'mock-paper');
  assert.equal(result.manifest.enriching, false);
  assert.equal(result.manifest.questions.length, 1);
});

test('POST /api/papers/upload accepts multi-file uploads and material/custom mock rules end-to-end', async (t) => {
  withMockEnv(t);
  const { getJob, getPaperById, runGenerationPipeline } = require('../lib/agent/orchestrator.ts');
  const { POST: uploadPost } = require('../app/api/papers/upload/route.ts');

  const blueprintContexts = [];
  const batchPayloads = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const req = JSON.parse(body);
    const system = String(req.system || '');
    const userContent = req.messages?.[0]?.content;
    const userText = typeof userContent === 'string'
      ? userContent
      : userContent.map((b) => (b.type === 'text' ? b.text : '[image]')).join('\n');

    if (system.includes('你是经验丰富的学科命题专家') || userText.includes('materialOutline')) {
      blueprintContexts.push(JSON.parse(userText));
      return messagesJson({
        title: '操作系统多资料模拟卷',
        subject: '操作系统',
        grade: '大学本科',
        durationMinutes: 60,
        items: [
          { slot: 1, section: '一、选择题', type: 'single-choice', points: 5, topic: '进程调度', difficulty: 'standard', instruction: '考察调度算法' },
          { slot: 2, section: '一、选择题', type: 'single-choice', points: 5, topic: '死锁条件', difficulty: 'standard', instruction: '考察死锁四条件' },
        ],
      });
    }
    if (userText.includes('资料文件：')) {
      return messagesJson({
        examRules: ['单选题 2 题，每题 5 分'],
        topics: [{ name: '操作系统进程管理', keyPoints: ['进程状态', '死锁条件'] }],
      });
    }
    batchPayloads.push(JSON.parse(userText));
    return messagesJson({
      questions: [
        {
          id: 1,
          section: '一、选择题',
          type: 'single-choice',
          question: '进程在等待 I/O 完成时通常处于哪种状态？',
          options: ['就绪态', '运行态', '阻塞态', '创建态'].map((text, idx) => ({ key: 'ABCD'[idx], text })),
          correctAnswer: 'C',
          points: 5,
          explanation: '等待事件完成时进入阻塞态。',
        },
        {
          id: 2,
          section: '一、选择题',
          type: 'single-choice',
          question: '以下哪项不属于产生死锁的四个必要条件？',
          options: ['互斥条件', '请求与保持', '可剥夺调度', '循环等待'].map((text, idx) => ({ key: 'ABCD'[idx], text })),
          correctAnswer: 'C',
          points: 5,
          explanation: '死锁需要不可剥夺条件。',
        },
      ],
    });
  });

  const form = new FormData();
  form.append('files', new File([Buffer.from('第1章 进程控制\n' + '核心概念 '.repeat(900))], 'ch1.txt', { type: 'text/plain' }));
  form.append('files', new File([Buffer.from('考核标准：单选题 2 题\n' + '死锁条件 '.repeat(900))], 'ch2.md', { type: 'text/markdown' }));
  form.append('mode', 'mock-material');
  form.append('mockConfig', JSON.stringify({
    difficulty: 'standard',
    scale: 'custom',
    customQuestionCount: 2,
    customSpec: '仅出2道单选题',
  }));

  const res = await uploadPost(new Request('http://localhost/api/papers/upload', { method: 'POST', body: form }));
  assert.equal(res.status, 200);
  const receipt = await res.json();
  assert.equal(receipt.success, true);

  await runGenerationPipeline(receipt.jobId);
  const job = getJob(receipt.jobId);
  assert.equal(job.status, 'ready', job.error);
  assert.equal(blueprintContexts[0].scale, 'custom');
  assert.equal(blueprintContexts[0].customQuestionCount, 2);
  assert.equal(blueprintContexts[0].customSpec, '仅出2道单选题');
  assert.match(blueprintContexts[0].materialOutline, /examRules/);
  assert.equal(batchPayloads[0].customSpec, '仅出2道单选题');
  assert.equal(getPaperById(job.paperId).questions.length, 2);

  // Reject invalid customQuestionCount
  const badForm = new FormData();
  badForm.append('text', '测试资料');
  badForm.append('mode', 'mock-material');
  badForm.append('mockConfig', JSON.stringify({ scale: 'custom', customQuestionCount: 99 }));
  assert.equal((await uploadPost(new Request('http://localhost/api/papers/upload', { method: 'POST', body: badForm }))).status, 400);
});

test('HTML upload extracts structured text, ignores CSS/JS noise, and works for transcribe and mock-material', async (t) => {
  withMockEnv(t);
  const { extractHtmlDocumentText } = require('../lib/agent/document-intake.ts');
  const { getJob, getPaperById, runGenerationPipeline } = require('../lib/agent/orchestrator.ts');
  const { POST: uploadPost } = require('../app/api/papers/upload/route.ts');

  const sampleHtml = `<!doctype html><html><head><title>WinUI 3 模拟讲义</title><style>body{color:red}</style><script>alert(1)</script></head>
  <body><h1>第 1 题</h1><p>声明 TextBlock：&lt;TextBlock Text=&quot;Hi&quot;/&gt;</p>
  <pre><code>&lt;StackPanel&gt;\n  &lt;Button Content="OK"/&gt;\n&lt;/StackPanel&gt;</code></pre>
  <table><tr><th>控件</th><th>事件</th></tr><tr><td>Button</td><td>Click</td></tr></table></body></html>`;
  const extracted = extractHtmlDocumentText(sampleHtml);
  assert.match(extracted, /WinUI 3 模拟讲义/);
  assert.match(extracted, /<TextBlock Text="Hi"\/>/);
  assert.match(extracted, /```\n<StackPanel>/);
  assert.match(extracted, /Button \| Click/);
  assert.doesNotMatch(extracted, /color:red|alert\(1\)/);

  const tpaperHtml = `<script id="tpaper-data" type="application/json">{"title":"导出的 HTML 试卷","subject":"高数","questions":[{"id":1,"section":"一、选择题","question":"求极限","correctAnswer":"A","explanation":"解析"}]}</script>`;
  const extractedManifest = extractHtmlDocumentText(tpaperHtml);
  assert.match(extractedManifest, /导出的 HTML 试卷/);
  assert.match(extractedManifest, /参考答案：A/);

  const seenTexts = [];
  t.mock.method(global, 'fetch', async (_url, { body }) => {
    const req = JSON.parse(body);
    const system = String(req.system || '');
    const userContent = req.messages?.[0]?.content;
    const userText = typeof userContent === 'string'
      ? userContent
      : userContent.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    seenTexts.push(userText);

    if (system.includes('你是经验丰富的学科命题专家') || userText.includes('materialOutline')) {
      return messagesJson({
        title: 'HTML 资料模拟卷',
        subject: 'WinUI 3',
        grade: '大学本科',
        durationMinutes: 45,
        items: [{ slot: 1, section: '一、选择题', type: 'single-choice', points: 5, topic: '控件事件', difficulty: 'standard', instruction: '考察 Button.Click' }],
      });
    }
    return messagesJson({
      title: 'HTML 转录试卷',
      subject: 'WinUI 3',
      questions: [{
        id: 1,
        section: '一、选择题',
        type: 'single-choice',
        question: 'WinUI 3 中按钮点击事件的名称是？',
        options: ['Click', 'Tap', 'Press', 'Submit'].map((text, idx) => ({ key: 'ABCD'[idx], text })),
        correctAnswer: 'A',
        points: 5,
        explanation: 'Button 控件触发 Click 事件。',
      }],
    });
  });

  // 1. Transcribe .html
  const transcribeForm = new FormData();
  transcribeForm.append('files', new File([Buffer.from(sampleHtml)], 'exam.html', { type: 'text/html' }));
  const trRes = await uploadPost(new Request('http://localhost/api/papers/upload', { method: 'POST', body: transcribeForm }));
  assert.equal(trRes.status, 200);
  const trReceipt = await trRes.json();
  await runGenerationPipeline(trReceipt.jobId);
  assert.equal(getJob(trReceipt.jobId).status, 'ready', getJob(trReceipt.jobId).error);
  assert.ok(seenTexts.some((tText) => tText.includes('Button | Click') && !tText.includes('color:red')));

  // 2. Mock material .htm
  const mockForm = new FormData();
  mockForm.append('files', new File([Buffer.from(sampleHtml)], 'notes.htm', { type: 'text/html' }));
  mockForm.append('mode', 'mock-material');
  mockForm.append('mockConfig', JSON.stringify({ difficulty: 'standard', scale: 'material' }));
  const mockRes = await uploadPost(new Request('http://localhost/api/papers/upload', { method: 'POST', body: mockForm }));
  assert.equal(mockRes.status, 200);
  const mockReceipt = await mockRes.json();
  await runGenerationPipeline(mockReceipt.jobId);
  const mockJob = getJob(mockReceipt.jobId);
  assert.equal(mockJob.status, 'ready', mockJob.error);
  assert.equal(getPaperById(mockJob.paperId).questions.length, 1);
});
