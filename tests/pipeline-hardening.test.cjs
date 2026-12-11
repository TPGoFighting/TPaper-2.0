const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'tpaper-pipeline-test-'));
process.chdir(directory);
after(() => {
  process.chdir(originalCwd);
  rmSync(directory, { recursive: true, force: true });
});

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const gradeRequest = { question: '解释死锁的必要条件。', answer: '循环等待。', points: 5 };
const gradeResult = { score: 3, feedback: '遗漏三个条件', strengths: [], missingPoints: [], confidence: 'high' };

function post(route, payload) {
  const { POST } = require(`../app/api/papers/${route}/route.ts`);
  return POST(new Request(`http://localhost/api/papers/${route}`, {
    method: 'POST',
    ...(payload instanceof FormData
      ? { body: payload }
      : { headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(payload) }),
  }));
}

function uploadIdFor(t) {
  const uploadId = randomUUID();
  t.after(() => rmSync(join(tmpdir(), 'tpaper-chunks', uploadId), { recursive: true, force: true }));
  return uploadId;
}

function stubPipeline(t) {
  const orchestrator = require('../lib/agent/orchestrator.ts');
  t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});
  t.after(() => new Promise(setImmediate));
  return orchestrator.getJob;
}

function setupProviders(t, overrides = {}) {
  for (const [key, value] of Object.entries({
    TPAPER_ENGINE: 'qwen',
    QWEN_API_KEY: 'test-qwen',
    QWEN_BASE_URL: 'https://qwen.example/v1',
    QWEN_MODEL: 'qwen-plus',
    QWEN_GRADING_MODEL: '',
    ANTIGRAVITY_API_KEY: 'test-antigravity',
    ANTIGRAVITY_API_BASE_URL: 'https://antigravity.example/v1',
    ANTIGRAVITY_API_PROTOCOL: 'messages',
    ANTIGRAVITY_API_MODEL: 'test-model',
    ...overrides,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function antigravityJson(value) {
  return Response.json({ content: [{ type: 'text', text: JSON.stringify(value) }] });
}

function qwenContent(content) {
  return Response.json({ choices: [{ message: { content } }] });
}

test('sniffs document and image bytes and normalizes misleading upload names', () => {
  const { sniffExtensionFromBytes, resolveUploadFileName } = require('../lib/agent/file-type.ts');
  for (const [bytes, expected] of [
    [Buffer.from('%PDF-1.7'), '.pdf'],
    [Buffer.from('ffd8ff', 'hex'), '.jpg'],
    [pngSignature, '.png'],
    [Buffer.from('RIFF0000WEBP'), '.webp'],
    [Buffer.from('0000ftypheic'), '.heic'],
    [Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('word/document.xml')]), '.docx'],
    [Buffer.from('<!DOCTYPE html><html>试卷</html>'), '.html'],
    [Buffer.from('第一题：请作答'), '.txt'],
  ]) {
    assert.equal(sniffExtensionFromBytes(bytes), expected);
    assert.deepEqual(resolveUploadFileName('upload.bin', bytes), { fileName: 'upload' + expected, ext: expected });
  }
  assert.deepEqual(resolveUploadFileName('page.jpg', pngSignature), { fileName: 'page.png', ext: '.png' });
  assert.deepEqual(resolveUploadFileName('scan.bin', Buffer.from([0]), 'image/heif; x=1'), {
    fileName: 'scan.heif', ext: '.heif',
  });
});

test('JSON uploads preserve text, filename, and force', async (t) => {
  const getJob = stubPipeline(t);
  const text = '第一题：JSON 文本上传';
  const response = await post('upload', { text, fileName: '试卷.txt', mode: 'transcribe', force: true });
  assert.equal(response.status, 200);
  const job = getJob((await response.json()).jobId);
  assert.equal(job.rawContent, text);
  assert.equal(job.fileName, '试卷.txt');
  assert.equal(job.force, true);
});

test('JSON mock uploads accept a structured mockConfig', async (t) => {
  const getJob = stubPipeline(t);
  const response = await post('upload', {
    text: '模拟卷学习资料', mode: 'mock-material', mockConfig: { difficulty: 'hard', scale: 'quiz' },
  });
  assert.equal(response.status, 200);
  const job = getJob((await response.json()).jobId);
  assert.equal(job.mode, 'mock-material');
  assert.equal(job.mockOptions.difficulty, 'hard');
});

test('single multipart file uses the custom name for its source', async (t) => {
  const getJob = stubPipeline(t);
  const form = new FormData();
  form.set('file', new File([pngSignature], 'upload.bin', { type: 'application/octet-stream' }));
  form.set('fileName', '真实试卷.png');
  const response = await post('upload', form);
  assert.equal(response.status, 200);
  const job = getJob((await response.json()).jobId);
  assert.equal(job.sourceFiles[0].fileName, '真实试卷.png');
  assert.deepEqual(job.rawContent, pngSignature);
});

test('empty JSON and multipart submissions return the upload validation error', async () => {
  const form = new FormData();
  form.set('file', new File([], 'empty.txt', { type: 'text/plain' }));
  for (const payload of [{ text: '  ' }, form]) {
    const response = await post('upload', payload);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { success: false, error: '请上传试卷文件或输入文本内容' });
  }
});

test('mock chunk requests use mock billing in dry-run mode', async (t) => {
  const admin = require('../lib/admin.ts');
  const guard = t.mock.method(admin, 'enforceBillingAndPlatformGuard', (_session, action) =>
    action === 'upload' ? Response.json({ success: false }, { status: 401 }) : null);
  for (const mode of ['mock-material', 'mock-paper']) {
    const response = await post('upload/chunk', {
      uploadId: uploadIdFor(t), mode, totalChunks: 1, chunkIndex: 0, dataBase64: 'YQ==',
    });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(guard.mock.calls.map(({ arguments: [, action, options] }) => [action, options.dryRun]), [
    ['mock', true], ['mock', true],
  ]);
});

test('single chunk completion preserves normalized source metadata and legacy rawContent', async (t) => {
  const getJob = stubPipeline(t);
  const uploadId = uploadIdFor(t);
  const data = Buffer.from('复原 UTF-8 试卷');
  assert.equal((await post('upload/chunk', {
    uploadId, chunkIndex: 0, totalChunks: 1, dataBase64: data.toString('base64'),
  })).status, 200);

  const response = await post('upload/complete', {
    uploadId, totalChunks: 1, fileName: 'paper.bin', mimeType: 'text/plain',
  });
  assert.equal(response.status, 200);
  const job = getJob((await response.json()).jobId);
  assert.equal(job.rawContent, '复原 UTF-8 试卷');
  assert.deepEqual(job.sourceFiles, [{ fileName: 'paper.txt', mimeType: 'text/plain', content: '复原 UTF-8 试卷' }]);
});

test('single-file jobs preserve cache hits for uploads created before source metadata was stored', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_DISABLE_BACKGROUND_ENRICH: '1', TPAPER_ENGINE: 'antigravity-api' });
  const { createJob, runGenerationPipeline } = require('../lib/agent/orchestrator.ts');
  const content = '用例：已经生成过的单文件试卷';
  const fetchMock = t.mock.method(global, 'fetch', async () => antigravityJson({
    title: '缓存试卷', questions: [{ question: '第一题的答案是什么？', correctAnswer: '甲' }],
  }));
  const oldJob = await runGenerationPipeline(createJob('paper.txt', content).id);
  assert.equal(oldJob.status, 'ready', oldJob.error);

  const newJob = await runGenerationPipeline(createJob('paper.txt', content, {
    sourceFiles: [{ fileName: 'paper.txt', content, mimeType: 'text/plain' }],
  }).id);
  assert.equal(newJob.status, 'ready', newJob.error);
  assert.equal(newJob.paperId, oldJob.paperId);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('empty assembled chunks return the specific 400 response', async (t) => {
  const uploadId = uploadIdFor(t);
  const dir = join(tmpdir(), 'tpaper-chunks', uploadId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '0.part'), '');
  const response = await post('upload/complete', {
    uploadId, totalChunks: 1, fileName: 'empty.pdf',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { success: false, error: '上传的文件内容为空，请重新选择' });
});

test('binary text and Markdown intake extracts UTF-8 as one page', async () => {
  const { intakeDocument } = require('../lib/agent/document-intake.ts');
  for (const [filename, bytes] of [
    ['paper.txt', Buffer.from('第一题\n答案甲')],
    ['paper.md', new Uint8Array(Buffer.from('第一题\n答案甲'))],
  ]) {
    const doc = await intakeDocument(filename, bytes);
    assert.equal(doc.sourceType, 'text');
    assert.equal(doc.extractedText, '第一题\n答案甲');
    assert.deepEqual(doc.pages, [{ pageNumber: 1, text: '第一题\n答案甲' }]);
    assert.equal(doc.metadata.totalPages, 1);
  }
});

test('DOCX intake extracts paragraph text from an extensionless binary source', async () => {
  const { intakeDocuments } = require('../lib/agent/document-intake.ts');
  const docx = execFileSync('python3', ['-c', `
import io, sys, zipfile
data = io.BytesIO()
with zipfile.ZipFile(data, 'w') as doc:
    doc.writestr('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第一段试题</w:t></w:r></w:p><w:p><w:r><w:t>第二段答案</w:t></w:r></w:p></w:body></w:document>')
sys.stdout.buffer.write(data.getvalue())
`]);
  const doc = await intakeDocuments('paper', [{
    fileName: 'upload.bin', content: docx,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }]);
  assert.equal(doc.sourceType, 'docx');
  assert.equal(doc.extractedText, '第一段试题\n第二段答案');
  assert.deepEqual(doc.pages, [{ pageNumber: 1, text: '第一段试题\n第二段答案' }]);
});

test('scanned PDF intake falls back to rendered JPEGs when screenshots fail or contain no image URLs', async (t) => {
  const { PDFParse } = require('pdf-parse');
  const extractUtils = require('../lib/agent/paper-extract-utils.ts');
  const { intakeDocument } = require('../lib/agent/document-intake.ts');
  const jpeg = Buffer.from('ffd8ff', 'hex');
  t.mock.method(console, 'warn', () => {});
  t.mock.method(PDFParse.prototype, 'getText', async () => ({ text: '', pages: [{ text: '' }] }));
  let attempt = 0;
  t.mock.method(PDFParse.prototype, 'getScreenshot', async () => {
    if (++attempt === 1) throw new Error('screenshot renderer unavailable');
    return { pages: [{ pageNumber: 1 }] };
  });
  t.mock.method(extractUtils, 'renderAntigravityPdfPages', async (_input, outputDir) => {
    const file = join(outputDir, 'page-01.jpg');
    writeFileSync(file, jpeg);
    return [file];
  });
  for (let index = 0; index < 2; index++) {
    const doc = await intakeDocument('scan.bin', Buffer.from('%PDF-1.7'));
    assert.equal(doc.pages[0].imageUrl, 'data:image/jpeg;base64,/9j/');
  }
  assert.equal(attempt, 2);
});

test('image intake uses the byte format in the vision data URL', async () => {
  const { intakeDocument } = require('../lib/agent/document-intake.ts');
  const doc = await intakeDocument('scan.jpg', pngSignature);
  assert.equal(doc.sourceType, 'image');
  assert.equal(doc.pages[0].imageUrl, 'data:image/png;base64,iVBORw0KGgo=');
});

test('Antigravity receives the real image format for a generic single upload and mixed uploads', async (t) => {
  setupProviders(t);
  const { extractAntigravityApiManifest } = require('../lib/agent/antigravity-api-runner.ts');
  const mediaTypes = [];
  t.mock.method(global, 'fetch', async (_url, init) => {
    const [{ content }] = JSON.parse(init.body).messages;
    const image = content.find((block) => block.type === 'image');
    if (image) mediaTypes.push(image.source.media_type);
    return antigravityJson({
      title: '试卷', questions: [{ question: '第一题的答案是什么？', correctAnswer: '甲' }],
    });
  });
  const image = { fileName: 'upload.bin', content: pngSignature, mimeType: 'image/jpeg' };
  for (const sourceFiles of [[image], [{ ...image, fileName: 'wrong.jpg' }, { fileName: 'notes.txt', content: '补充试题' }]]) {
    const paper = await extractAntigravityApiManifest({ fileName: '试卷', sourceFiles, onProgress() {} });
    assert.ok(paper.questions.length);
  }
  assert.deepEqual(mediaTypes, ['image/png', 'image/png']);
});

test('model output limits and invalid extraction results are eligible for upstream fallback', () => {
  const { isUpstreamUnavailableError, MaxTokensMessagesError } = require('../lib/agent/llm-transport.ts');
  for (const error of [
    new MaxTokensMessagesError(), 'MaxTokensMessagesError', '未返回有效的试卷 JSON',
    'SSE 响应体为空', '缺少 questions 数组',
  ]) assert.equal(isUpstreamUnavailableError(error), true);
  assert.equal(isUpstreamUnavailableError(new Error('深度解析质量校验未通过')), false);
});

test('strict enrichment retries with a depth reminder even when both model names match', async (t) => {
  setupProviders(t, {
    ANTIGRAVITY_API_ENRICH_MODEL: 'test-model',
    ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL: 'test-model',
  });
  const { normalizeAntigravityPaper } = require('../lib/agent/antigravity-runner.ts');
  const { enrichPaperExplanations } = require('../lib/agent/paper-enricher.ts');
  const paper = normalizeAntigravityPaper({
    title: '代数试卷', questions: [{ question: '第一题', correctAnswer: '1' }],
  });
  const explanation = '【考查知识点】代数与恒等变形的基本性质与运算规则详解【逐步推理】① 首先审清题目给出的条件并写出关系式；② 将目标表达式按恒等变形展开化简并逐项合并；③ 代入检验核心等价关系，确认最终数值精确等于 $1$。【常见错误】容易忽略符号变化或未验算边界取值导致中间计算出现偏差。【结论】综合上述完整推导与验算步骤，本题最终结果确定为 $1$。';
  let attempts = 0;
  t.mock.method(global, 'fetch', async (_url, init) => {
    const { system } = JSON.parse(init.body);
    if (++attempts === 2) assert.match(system, /重试.*【考查知识点】【逐步推理】【常见错误】【结论】/);
    return antigravityJson({ items: [{ id: 1, correctAnswer: '1', explanation: attempts === 1 ? '过短' : explanation }] });
  });
  const result = await enrichPaperExplanations(paper, () => {}, { strict: true });
  assert.equal(result.stats.enriched, 1);
  assert.equal(attempts, 2);
});

test('configured Antigravity engine grades first and caps input without splitting Unicode characters', async (t) => {
  setupProviders(t, { TPAPER_ENGINE: 'antigravity-api' });
  const { gradeSubjectiveAnswer } = require('../lib/llm/grading.ts');
  const urls = [];
  let request;
  t.mock.method(global, 'fetch', async (url, init) => {
    urls.push(String(url));
    request = JSON.parse(init.body);
    return antigravityJson(gradeResult);
  });
  assert.deepEqual(await gradeSubjectiveAnswer({
    ...gradeRequest,
    question: '题'.repeat(7999) + '😀',
    answer: '答'.repeat(6500), referenceAnswer: ['甲'.repeat(6500)], explanation: '解'.repeat(6500),
  }), gradeResult);
  assert.deepEqual(urls, ['https://antigravity.example/v1/messages']);
  assert.equal(request.max_tokens, 1200);
  const payload = JSON.parse(request.messages[0].content);
  assert.equal(payload.question, '题'.repeat(7999));
  assert.equal(payload.studentAnswer.length, 6000);
  assert.equal(payload.referenceAnswer.length, 6000);
  assert.equal(payload.explanation.length, 6000);
});

test('Qwen billing rejection skips retry and fails over to Antigravity', async (t) => {
  setupProviders(t);
  const urls = [];
  t.mock.method(global, 'fetch', async (url) => {
    urls.push(String(url));
    return String(url).includes('qwen.example')
      ? Response.json({ code: 'Arrearage' }, { status: 400 })
      : antigravityJson(gradeResult);
  });
  const response = await post('grade', gradeRequest);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, grade: gradeResult });
  assert.deepEqual(urls, ['https://qwen.example/v1/chat/completions', 'https://antigravity.example/v1/messages']);
});

test('grading endpoint accepts a zero-point question and preserves qualitative feedback', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_KEY: '' });
  const modelGrade = { ...gradeResult, strengths: ['指出循环等待'], missingPoints: ['遗漏互斥条件'] };
  t.mock.method(global, 'fetch', async () => qwenContent(JSON.stringify(modelGrade)));

  const response = await post('grade', { ...gradeRequest, points: 0 });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, grade: { ...modelGrade, score: 0 } });
});

test('grading endpoint rejects invalid scores and empty questions or answers', async () => {
  for (const invalid of [
    { points: -1 }, { points: 101 }, { points: NaN }, { points: 'NaN' }, { points: undefined }, { points: '' },
    { question: '' }, { answer: '   ' },
  ]) {
    const response = await post('grade', { ...gradeRequest, ...invalid });
    assert.equal(response.status, 400, JSON.stringify(invalid));
    assert.equal((await response.json()).success, false);
  }
});

test('the grader asks for detailed feedback and a score of zero on unscored practice', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_KEY: '' });
  const { gradeSubjectiveAnswer } = require('../lib/llm/grading.ts');
  let messages;
  t.mock.method(global, 'fetch', async (_url, init) => {
    ({ messages } = JSON.parse(init.body));
    return qwenContent(JSON.stringify(gradeResult));
  });

  assert.deepEqual(await gradeSubjectiveAnswer({ ...gradeRequest, points: 0 }), { ...gradeResult, score: 0 });
  assert.equal(JSON.parse(messages[1].content).maxPoints, 0);
  assert.match(messages[0].content, /不计分.*练习题.*满分 0 分/);
  assert.match(messages[0].content, /score 必须为 0/);
  assert.match(messages[0].content, /详细.*feedback.*strengths.*missingPoints/);
});

test('Qwen retries malformed grading JSON once and sends the question in the user message', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_KEY: '' });
  let attempts = 0;
  t.mock.method(global, 'fetch', async (_url, init) => {
    const { messages, response_format: format } = JSON.parse(init.body);
    assert.deepEqual(format, { type: 'json_object' });
    assert.equal(JSON.parse(messages[1].content).question, gradeRequest.question);
    return qwenContent(++attempts === 1 ? '无法评分' : JSON.stringify(gradeResult));
  });
  const response = await post('grade', gradeRequest);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, grade: gradeResult });
  assert.equal(attempts, 2);
});

test('Qwen grading times out a stalled response body and retries', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_KEY: '', QWEN_GRADING_TIMEOUT_MS: '30' });
  const { gradeSubjectiveAnswer } = require('../lib/llm/grading.ts');
  let attempts = 0;
  let bodyAborted = false;
  t.mock.method(global, 'fetch', async (_url, { signal }) => {
    if (++attempts > 1) return qwenContent(JSON.stringify(gradeResult));
    return {
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('test body timeout was ignored')), 150);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          bodyAborted = true;
          reject(signal.reason);
        }, { once: true });
      }),
    };
  });
  assert.deepEqual(await gradeSubjectiveAnswer(gradeRequest), gradeResult);
  assert.equal(bodyAborted, true);
  assert.equal(attempts, 2);
});

test('grading returns retryable 503 when neither configured provider can grade', async (t) => {
  setupProviders(t);
  t.mock.method(global, 'fetch', async () => new Response(null, { status: 403 }));
  const response = await post('grade', gradeRequest);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).retryable, true);
});

test('grading returns non-retryable 503 when neither provider has a key', async (t) => {
  setupProviders(t, { ANTIGRAVITY_API_KEY: ' ', QWEN_API_KEY: ' ' });
  const response = await post('grade', gradeRequest);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.retryable, false);
  assert.match(body.error, /ANTIGRAVITY_API_KEY.*QWEN_API_KEY/);
});

test('exam JSON fails over from Qwen to Antigravity', async (t) => {
  setupProviders(t);
  const { requestExamJson } = require('../lib/agent/exam-rubric.ts');
  const urls = [];
  const result = { summary: '优先练习边界条件' };
  t.mock.method(global, 'fetch', async (url) => {
    urls.push(String(url));
    return String(url).includes('qwen.example')
      ? Response.json({ code: 'Arrearage' }, { status: 400 })
      : antigravityJson(result);
  });
  assert.deepEqual(await requestExamJson('输出诊断 JSON', { score: 3 }, 1000), result);
  assert.deepEqual(urls, ['https://qwen.example/v1/chat/completions', 'https://antigravity.example/v1/messages']);
});

test('exam JSON falls back to a fenced Qwen response when primary Antigravity fails', async (t) => {
  setupProviders(t, { TPAPER_ENGINE: 'antigravity-api' });
  const { requestExamJson } = require('../lib/agent/exam-rubric.ts');
  const urls = [];
  t.mock.method(global, 'fetch', async (url) => {
    urls.push(String(url));
    return String(url).includes('antigravity.example')
      ? new Response(null, { status: 403 })
      : qwenContent('```json\n{"summary":"复习证据归纳"}\n```');
  });
  assert.deepEqual(await requestExamJson('输出诊断 JSON', { score: 3 }, 1000), { summary: '复习证据归纳' });
  assert.deepEqual(urls, ['https://antigravity.example/v1/messages', 'https://qwen.example/v1/chat/completions']);
});

test('grade bridge retries one transient response and delivers the grade', async (t) => {
  const { handleGradeBridgeRequest } = require('../components/paper-bridge.ts');
  let attempts = 0;
  t.mock.method(global, 'fetch', async () => ++attempts === 1
    ? new Response('upstream unavailable', { status: 502 })
    : Response.json({ success: true, grade: gradeResult }));
  const events = [];
  await handleGradeBridgeRequest({ postMessage: (msg) => events.push(msg) }, {
    id: 1, payload: gradeRequest,
  }, new AbortController().signal);
  assert.equal(attempts, 2);
  assert.deepEqual(events, [{ type: 'TPAPER_GRADE_RESULT', id: 1, result: { success: true, grade: gradeResult } }]);
});

test('grade bridge abort during backoff prevents another fetch and a stale iframe message', async (t) => {
  const { handleGradeBridgeRequest } = require('../components/paper-bridge.ts');
  const controller = new AbortController();
  const fetchMock = t.mock.method(global, 'fetch', async () => {
    setTimeout(() => controller.abort(), 20);
    throw new TypeError('Failed to fetch');
  });
  const events = [];
  await handleGradeBridgeRequest({ postMessage: (msg) => events.push(msg) }, {
    id: 2, payload: gradeRequest,
  }, controller.signal);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(events, []);
});
