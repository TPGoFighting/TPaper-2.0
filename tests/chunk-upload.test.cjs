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

function binaryChunkRequest(params, body) {
  const url = new URL('http://localhost/api/papers/upload/chunk');
  url.search = new URLSearchParams(params).toString();
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'Application/Octet-Stream; charset=binary' },
    body,
  });
}

test('legacy JSON chunk upload stores 512 KiB of decoded bytes and returns the chunk receipt', async (t) => {
  const { uploadId, directory } = upload(t);
  const bytes = Buffer.alloc(512 * 1024, 0xfe);
  const response = await sendChunk(uploadId, 0, 1, bytes);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, uploadId, chunkIndex: 0 });
  assert.deepEqual(readFileSync(join(directory, '0.part')), bytes);
});

test('binary chunk upload stores 512 KiB byte-for-byte and returns the chunk receipt', async (t) => {
  const { POST } = require('../app/api/papers/upload/chunk/route.ts');
  const { uploadId, directory } = upload(t);
  const bytes = Buffer.alloc(512 * 1024, 0xfe);
  bytes[0] = 0;
  bytes[1] = 255;
  const response = await POST(binaryChunkRequest({ uploadId, chunkIndex: 1, totalChunks: 2 }, bytes));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, uploadId, chunkIndex: 1 });
  assert.deepEqual(readFileSync(join(directory, '1.part')), bytes);
});

test('binary chunk upload rejects invalid query parameters before reading the body', async (t) => {
  const { POST } = require('../app/api/papers/upload/chunk/route.ts');
  const { uploadId, directory } = upload(t);
  const valid = { uploadId, chunkIndex: '0', totalChunks: '1' };
  for (const invalid of [
    { uploadId: '../outside' }, { uploadId: '' },
    { chunkIndex: '' }, { chunkIndex: '-1' }, { chunkIndex: '0.0' }, { chunkIndex: '0x0' }, { chunkIndex: '1' },
    { totalChunks: '' }, { totalChunks: ' 1' }, { totalChunks: '1e0' }, { totalChunks: '0' }, { totalChunks: '2001' },
  ]) {
    const request = binaryChunkRequest({ ...valid, ...invalid }, Buffer.from([1]));
    assert.equal((await POST(request)).status, 400, JSON.stringify(invalid));
    assert.equal(request.bodyUsed, false);
  }
  for (const key of Object.keys(valid)) {
    const params = { ...valid };
    delete params[key];
    const request = binaryChunkRequest(params, Buffer.from([1]));
    assert.equal((await POST(request)).status, 400, `missing ${key}`);
    assert.equal(request.bodyUsed, false);
  }
  assert.equal(existsSync(directory), false);
});

test('binary chunk upload rejects empty and oversized bodies without writing', async (t) => {
  const { POST } = require('../app/api/papers/upload/chunk/route.ts');
  const { uploadId, directory } = upload(t);
  for (const size of [0, 512 * 1024 + 1]) {
    const response = await POST(binaryChunkRequest({ uploadId, chunkIndex: 0, totalChunks: 1 }, Buffer.alloc(size)));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /512 KiB/);
  }
  assert.equal(existsSync(directory), false);
});

test('binary chunk upload applies login and maintenance guards before validating or reading the request', async (t) => {
  const { POST } = require('../app/api/papers/upload/chunk/route.ts');
  const { db } = require('../lib/db.ts');
  const { uploadId, directory } = upload(t);
  const set = db.prepare('INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)');
  t.after(() => db.prepare('DELETE FROM system_settings WHERE key IN (?, ?)').run('billing_config', 'platform_config'));
  set.run('billing_config', JSON.stringify({ requireLoginForMock: true }), Date.now());
  for (const mode of ['mock-material', 'mock-paper']) {
    const request = binaryChunkRequest({ uploadId, mode }, Buffer.from([1]));
    assert.equal((await POST(request)).status, 401);
    assert.equal(request.bodyUsed, false);
  }

  set.run('platform_config', JSON.stringify({ maintenanceMode: true }), Date.now());
  const request = binaryChunkRequest({ uploadId, chunkIndex: 0, totalChunks: 1 }, Buffer.from([1]));
  assert.equal((await POST(request)).status, 503);
  assert.equal(request.bodyUsed, false);
  assert.equal(existsSync(directory), false);
});

test('retry overwrites the same chunk, including when the new bytes are shorter', async (t) => {
  const { uploadId, directory } = upload(t);
  assert.equal((await sendChunk(uploadId, 0, 1, Buffer.from('original'))).status, 200);
  assert.equal((await post('chunk', { uploadId, chunkIndex: 0, totalChunks: 1, dataBase64: 'bmV3AA' })).status, 200);
  assert.deepEqual(readFileSync(join(directory, '0.part')), Buffer.from([0x6e, 0x65, 0x77, 0]));
  const { POST } = require('../app/api/papers/upload/chunk/route.ts');
  assert.equal((await POST(binaryChunkRequest({ uploadId, chunkIndex: 0, totalChunks: 1 }, Buffer.from('new')))).status, 200);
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
    { dataBase64: '' }, { dataBase64: 'YQ==!' }, { dataBase64: 'YR==' },
    { dataBase64: Buffer.alloc(512 * 1024 + 1).toString('base64') },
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
