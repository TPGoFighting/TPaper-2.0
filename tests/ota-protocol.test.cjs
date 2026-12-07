const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { GET: getManifest } = require('../app/api/ota/manifest/route');
const { GET: getAsset } = require('../app/api/ota/assets/route');

function extractMultipartJson(rawText, contentType) {
  const match = contentType.match(/boundary=([^\s;]+)/i);
  assert.ok(match, `Missing boundary in ${contentType}`);
  const boundary = match[1];
  const parts = rawText.split(`--${boundary}`);
  const bodyPart = parts.find((part) => part.includes('Content-Disposition:'));
  assert.ok(bodyPart, 'Missing multipart body part');
  const splitIndex = bodyPart.indexOf('\r\n\r\n');
  assert.ok(splitIndex >= 0, 'Missing CRLF header/body separator');
  const headers = bodyPart.slice(0, splitIndex);
  const jsonText = bodyPart.slice(splitIndex + 4).replace(/\r\n$/, '');
  return { headers, json: JSON.parse(jsonText) };
}

test('OTA manifest returns noUpdateAvailable when no release exists', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-ota-empty-'));
  const prev = process.env.TPAPER_OTA_DIR;
  process.env.TPAPER_OTA_DIR = tmpDir;

  try {
    const req = new Request('http://127.0.0.1:8093/api/ota/manifest', {
      headers: {
        'expo-protocol-version': '1',
        'expo-platform': 'android',
        'expo-runtime-version': '1.1.0',
      },
    });
    const res = await getManifest(req);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('expo-protocol-version'), '1');
    assert.equal(res.headers.get('expo-sfv-version'), '0');
    const parsed = extractMultipartJson(await res.text(), res.headers.get('content-type'));
    assert.match(parsed.headers, /name="directive"/);
    assert.deepEqual(parsed.json, { type: 'noUpdateAvailable' });
  } finally {
    if (prev === undefined) delete process.env.TPAPER_OTA_DIR;
    else process.env.TPAPER_OTA_DIR = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OTA manifest serves valid base64url hashes, handles current-update-id, and assets endpoint blocks traversal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-ota-release-'));
  const releaseDir = path.join(tmpDir, '1.1.0', 'android', '1700000001');
  fs.mkdirSync(path.join(releaseDir, '_expo', 'static', 'js', 'android'), { recursive: true });
  fs.mkdirSync(path.join(releaseDir, 'assets'), { recursive: true });

  const bundleRel = '_expo/static/js/android/entry-test.hbc';
  const assetRel = 'assets/icon.png';
  fs.writeFileSync(path.join(releaseDir, bundleRel), Buffer.from('hermes-bytecode-mock'));
  fs.writeFileSync(path.join(releaseDir, assetRel), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  fs.writeFileSync(
    path.join(releaseDir, 'metadata.json'),
    JSON.stringify({
      version: 0,
      bundler: 'metro',
      fileMetadata: {
        android: {
          bundle: bundleRel,
          assets: [{ path: assetRel, ext: 'png' }],
        },
      },
    }),
  );
  fs.writeFileSync(path.join(releaseDir, 'expoConfig.json'), JSON.stringify({ name: 'TPaper', slug: 'tpaper' }));

  const prev = process.env.TPAPER_OTA_DIR;
  process.env.TPAPER_OTA_DIR = tmpDir;

  try {
    const req = new Request('http://127.0.0.1:8093/api/ota/manifest', {
      headers: {
        'expo-protocol-version': '1',
        'expo-platform': 'android',
        'expo-runtime-version': '1.1.0',
      },
    });
    const res = await getManifest(req);
    assert.equal(res.status, 200);
    const { headers, json } = extractMultipartJson(await res.text(), res.headers.get('content-type'));
    assert.match(headers, /name="manifest"/);
    assert.match(json.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(json.runtimeVersion, '1.1.0');
    assert.equal(json.launchAsset.contentType, 'application/javascript');
    assert.ok(!/[+/=]/.test(json.launchAsset.hash), 'hash must be base64url without padding');
    assert.ok(json.launchAsset.url.startsWith('https://tpaper.tpgofighting.top/api/ota/assets?'));
    assert.equal(json.assets.length, 1);
    assert.equal(json.assets[0].contentType, 'image/png');
    assert.equal(json.extra.expoClient.slug, 'tpaper');

    // Same update id -> noUpdateAvailable
    const sameReq = new Request('http://127.0.0.1:8093/api/ota/manifest', {
      headers: {
        'expo-protocol-version': '1',
        'expo-platform': 'android',
        'expo-runtime-version': '1.1.0',
        'expo-current-update-id': json.id,
      },
    });
    const sameRes = await getManifest(sameReq);
    const sameParsed = extractMultipartJson(await sameRes.text(), sameRes.headers.get('content-type'));
    assert.deepEqual(sameParsed.json, { type: 'noUpdateAvailable' });

    // Fetch bundle asset
    const assetUrl = new URL(json.launchAsset.url);
    const assetRes = await getAsset(new Request(`http://127.0.0.1:8093${assetUrl.pathname}${assetUrl.search}`));
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get('content-type'), 'application/javascript');
    assert.equal(Buffer.from(await assetRes.arrayBuffer()).toString('utf8'), 'hermes-bytecode-mock');

    // Path traversal blocked
    const badRes = await getAsset(
      new Request('http://127.0.0.1:8093/api/ota/assets?runtimeVersion=1.1.0&platform=android&release=1700000001&asset=../../etc/passwd'),
    );
    assert.equal(badRes.status, 400);
  } finally {
    if (prev === undefined) delete process.env.TPAPER_OTA_DIR;
    else process.env.TPAPER_OTA_DIR = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OTA manifest scopes update UUIDs per runtimeVersion even with identical metadata', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpaper-ota-scope-'));
  const bundleRel = '_expo/static/js/android/entry-shared.hbc';
  const metadata = JSON.stringify({
    version: 0,
    bundler: 'metro',
    fileMetadata: {
      android: { bundle: bundleRel, assets: [] },
    },
  });

  for (const [rv, relId] of [['1.3.0', '1700000001'], ['1.4.0', '1700000002']]) {
    const dir = path.join(tmpDir, rv, 'android', relId);
    fs.mkdirSync(path.join(dir, '_expo', 'static', 'js', 'android'), { recursive: true });
    fs.writeFileSync(path.join(dir, bundleRel), Buffer.from('same-hbc-bundle'));
    fs.writeFileSync(path.join(dir, 'metadata.json'), metadata);
  }

  const prev = process.env.TPAPER_OTA_DIR;
  process.env.TPAPER_OTA_DIR = tmpDir;

  try {
    const fetchManifest = async (rv, currentId) => {
      const headers = {
        'expo-protocol-version': '1',
        'expo-platform': 'android',
        'expo-runtime-version': rv,
        ...(currentId ? { 'expo-current-update-id': currentId } : {}),
      };
      const res = await getManifest(new Request('http://127.0.0.1:8093/api/ota/manifest', { headers }));
      assert.equal(res.status, 200);
      return extractMultipartJson(await res.text(), res.headers.get('content-type')).json;
    };

    const m130 = await fetchManifest('1.3.0');
    const m140 = await fetchManifest('1.4.0');
    assert.notEqual(m130.id, m140.id, 'different runtimeVersions must never collide on update UUID');

    // Device previously on 1.3.0 upgrade -> still receives 1.4.0 manifest
    const m140From130 = await fetchManifest('1.4.0', m130.id);
    assert.equal(m140From130.id, m140.id);

    // Device now on 1.4.0 update -> noUpdateAvailable
    const m140Same = await fetchManifest('1.4.0', m140.id);
    assert.deepEqual(m140Same, { type: 'noUpdateAvailable' });
  } finally {
    if (prev === undefined) delete process.env.TPAPER_OTA_DIR;
    else process.env.TPAPER_OTA_DIR = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
