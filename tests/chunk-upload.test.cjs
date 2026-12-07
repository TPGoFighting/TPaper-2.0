const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, test } = require('node:test');

const originalCwd = process.cwd();
const jobDirectory = mkdtempSync(join(tmpdir(), 'tpaper-chunk-jobs-'));
process.chdir(jobDirectory);
after(() => {
  process.chdir(originalCwd);
  rmSync(jobDirectory, { recursive: true, force: true });
});

function upload(t) {
  const uploadId = randomUUID();
  const directory = join(tmpdir(), 'tpaper-chunks', uploadId);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { uploadId, directory };
}

function post(endpoint, payload) {
  const { POST } = require(`../app/api/papers/upload/${endpoint}/route.ts`);
  return POST(new Request(`http://localhost/api/papers/upload/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
}

function sendChunk(uploadId, chunkIndex, totalChunks, data) {
  return post('chunk', { uploadId, chunkIndex, totalChunks, dataBase64: data.toString('base64') });
}

test('chunk upload stores decoded bytes and returns the chunk receipt', async (t) => {
  const { uploadId, directory } = upload(t);
  const bytes = Buffer.alloc(128 * 1024, 0xfe);
  const response = await sendChunk(uploadId, 0, 1, bytes);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, uploadId, chunkIndex: 0 });
  assert.deepEqual(readFileSync(join(directory, '0.part')), bytes);
});

test('retry overwrites the same chunk, including when the new bytes are shorter', async (t) => {
  const { uploadId, directory } = upload(t);
  assert.equal((await sendChunk(uploadId, 0, 1, Buffer.from('original'))).status, 200);
  assert.equal((await sendChunk(uploadId, 0, 1, Buffer.from('new'))).status, 200);
  assert.equal(readFileSync(join(directory, '0.part'), 'utf8'), 'new');
});

test('both endpoints reject upload IDs containing path traversal', async () => {
  const uploadId = '../outside-' + randomUUID();
  assert.equal((await sendChunk(uploadId, 0, 1, Buffer.from('test'))).status, 400);
  assert.equal((await post('complete', { uploadId, totalChunks: 1, fileName: 'paper.pdf' })).status, 400);
});

test('chunk upload rejects invalid indices, counts and payloads before writing', async (t) => {
  const { uploadId, directory } = upload(t);
  const valid = { uploadId, chunkIndex: 0, totalChunks: 1, dataBase64: 'YQ==' };
  for (const invalid of [
    { chunkIndex: -1 }, { chunkIndex: 0.5 }, { chunkIndex: 1 },
    { totalChunks: 0 }, { totalChunks: 2001 }, { totalChunks: '1' },
    { dataBase64: '' }, { dataBase64: 'YQ==!' },
    { dataBase64: Buffer.alloc(128 * 1024 + 1).toString('base64') },
  ]) {
    assert.equal((await post('chunk', { ...valid, ...invalid })).status, 400);
  }
  assert.equal(existsSync(directory), false);
});

test('completion joins out-of-order chunks before decoding UTF-8 and starts the created job', async (t) => {
  const { uploadId, directory } = upload(t);
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});
  const text = Buffer.from('试卷');
  assert.equal((await sendChunk(uploadId, 1, 2, text.subarray(2))).status, 200);
  assert.equal((await sendChunk(uploadId, 0, 2, text.subarray(0, 2))).status, 200);

  const fileName = 'paper.md';
  const response = await post('complete', { uploadId, totalChunks: 2, fileName, force: true });
  assert.equal(response.status, 200);
  const receipt = await response.json();
  assert.equal(receipt.success, true);
  assert.equal(receipt.fileName, fileName);
  assert.equal(receipt.status, 'uploaded');
  assert.equal(typeof receipt.message, 'string');
  const job = orchestrator.getJob(receipt.jobId);
  assert.equal(job.fileName, fileName);
  assert.equal(job.rawContent, '试卷');
  assert.equal(job.force, true);
  assert.equal(existsSync(directory), false);

  await new Promise(setImmediate);
  assert.deepEqual(runPipeline.mock.calls.map(call => call.arguments), [[receipt.jobId]]);
});

test('overlapping completion requests create only one binary job', async (t) => {
  const { uploadId, directory } = upload(t);
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});
  assert.equal((await sendChunk(uploadId, 0, 1, Buffer.from([0, 255]))).status, 200);
  const payload = { uploadId, totalChunks: 1, fileName: 'paper.pdf', force: 'true' };
  const responses = await Promise.all([post('complete', payload), post('complete', payload)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 400]);
  const { jobId } = await responses.find(response => response.ok).json();
  const job = orchestrator.getJob(jobId);
  assert.deepEqual(job.rawContent, Buffer.from([0, 255]));
  assert.equal(job.force, false);
  assert.equal(existsSync(directory), false);
  await new Promise(setImmediate);
  assert.equal(runPipeline.mock.callCount(), 1);
});

test('completion rejects missing chunks and removes the partial upload', async (t) => {
  const { uploadId, directory } = upload(t);
  assert.equal((await sendChunk(uploadId, 1, 2, Buffer.from('second'))).status, 200);

  const response = await post('complete', { uploadId, totalChunks: 2, fileName: 'paper.txt' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).success, false);
  assert.equal(existsSync(directory), false);
});

test('multi-file chunk completion reassembles multiple files and cleans up directories', async (t) => {
  const first = upload(t);
  const second = upload(t);
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});

  assert.equal((await sendChunk(first.uploadId, 0, 1, Buffer.from('第一页试题'))).status, 200);
  assert.equal((await sendChunk(second.uploadId, 0, 1, Buffer.from([0x89, 0x50, 0x4e, 0x47]))).status, 200);

  const response = await post('complete', {
    files: [
      { uploadId: first.uploadId, totalChunks: 1, fileName: 'page1.txt', mimeType: 'text/plain' },
      { uploadId: second.uploadId, totalChunks: 1, fileName: 'page2.png', mimeType: 'image/png' },
    ],
    fileName: 'page1 等 2 个文件',
  });
  assert.equal(response.status, 200);
  const receipt = await response.json();
  assert.equal(receipt.success, true);
  assert.equal(receipt.fileName, 'page1 等 2 个文件');

  const job = orchestrator.getJob(receipt.jobId);
  assert.equal(job.sourceFiles.length, 2);
  assert.equal(job.sourceFiles[0].content, '第一页试题');
  assert.deepEqual(job.sourceFiles[1].content, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(existsSync(first.directory), false);
  assert.equal(existsSync(second.directory), false);

  await new Promise(setImmediate);
  assert.deepEqual(runPipeline.mock.calls.map((call) => call.arguments), [[receipt.jobId]]);
});

test('chunk completion preserves UTF-8 HTML source files', async (t) => {
  const htmlUpload = upload(t);
  const orchestrator = require('../lib/agent/orchestrator.ts');
  const runPipeline = t.mock.method(orchestrator, 'runGenerationPipeline', async () => {});

  const html = '<!doctype html><html><body><h1>测试试卷</h1></body></html>';
  assert.equal((await sendChunk(htmlUpload.uploadId, 0, 1, Buffer.from(html))).status, 200);
  const response = await post('complete', {
    uploadId: htmlUpload.uploadId,
    totalChunks: 1,
    fileName: 'paper.html',
    mimeType: 'text/html',
  });
  assert.equal(response.status, 200);
  const { jobId } = await response.json();
  assert.equal(orchestrator.getJob(jobId).rawContent, html);
  await new Promise(setImmediate);
  assert.equal(runPipeline.mock.callCount(), 1);
});
