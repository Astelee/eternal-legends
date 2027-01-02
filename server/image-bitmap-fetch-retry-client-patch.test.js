'use strict';

// Retry the image/atlas fetch in the client's ImageBitmap loader patch
// (server/image-bitmap-fetch-retry-client-patch.js).
//
// Diego, 2 Jan 2027: the game froze at 5% of the boot loading screen with
// "TypeError: Failed to fetch" and a "TENTAR DE NOVO" button, and the
// retry froze again at the same 5%. The boot's first images/atlases load
// through the ImageBitmap loader patch, which fetched each image with a
// single window.fetch() and no retry — and Laya's own loader uses XHR, so
// a raw "TypeError: Failed to fetch" can only come from that patch. On a
// flaky 45–64 KB/s connection one dropped fetch killed the boot.
//
// Besides the string-level checks (the patch is present, idempotent and
// the bundle stays valid JS), this file runs the patched loader function
// for real: it is extracted from the patched bundle and executed against
// a fake window.fetch. That is how the reported defect is reproduced —
// the old function fetched exactly once and threw on the first network
// blip — and how the retry is verified.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  patchImageBitmapFetchRetryClientBundle,
  IMAGE_BITMAP_FETCH_ORIGINAL,
  IMAGE_BITMAP_FETCH_PATCHED,
} = require('./image-bitmap-fetch-retry-client-patch');
const { applyPersistentClientFixes } = require('./persistent-client-fixes');

const BUNDLE_PATH = path.join(
  __dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06',
  'files', 'js', 'bundle_release-6476d7123a.js',
);

// Run the patched loader function with a fake window. setTimeout is stubbed
// to record the backoff delays and fire immediately, so the test does not
// wait out the real 1 s / 2 s / 4 s / 8 s delays.
async function runPatchedLoader(fetchMock) {
  const delays = [];
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms) => {
    delays.push(ms);
    fn();
    return 0;
  };
  try {
    const factory = new Function('window', `${IMAGE_BITMAP_FETCH_PATCHED}; return n;`);
    const fakeWindow = {
      fetch: fetchMock,
      createImageBitmap: async (blob) => ({ bitmapFrom: blob }),
    };
    const loadImage = factory(fakeWindow);
    const result = await loadImage('https://example.invalid/atlas.png');
    return { result, delays, calls: fetchMock.calls };
  } finally {
    global.setTimeout = realSetTimeout;
  }
}

function failingFetch(timesToFail) {
  const mock = async () => {
    mock.calls += 1;
    if (mock.calls <= timesToFail) throw new TypeError('Failed to fetch');
    return { ok: true, blob: async () => ({ fakeBlob: true }) };
  };
  mock.calls = 0;
  return mock;
}

test('image-bitmap fetch retry patch applies to the 4.2 bundle', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  assert.ok(source.includes(IMAGE_BITMAP_FETCH_ORIGINAL), 'live bundle should contain the single-shot fetch');
  const patched = patchImageBitmapFetchRetryClientBundle(source);
  assert.notEqual(patched, source, 'patch should change the bundle');
  assert.ok(patched.includes(IMAGE_BITMAP_FETCH_PATCHED), 'patched bundle should contain the retrying fetch');
  assert.ok(!patched.includes(IMAGE_BITMAP_FETCH_ORIGINAL), 'patched bundle should not keep the single-shot fetch');
  // The patch must be idempotent: applying it twice is a no-op the second time.
  assert.equal(patchImageBitmapFetchRetryClientBundle(patched), patched);
});

test('full 4.2 persistent chain with fetch retry still parses', () => {
  const source = fs.readFileSync(BUNDLE_PATH, 'utf8');
  const patched = applyPersistentClientFixes(source, '4.2');
  assert.doesNotThrow(() => new vm.Script(patched), 'patched bundle must still parse');
  assert.ok(
    patched.includes(IMAGE_BITMAP_FETCH_PATCHED),
    'full chain should include the retrying image fetch',
  );
});

test('loader retries a transient fetch failure and succeeds', async () => {
  const fetchMock = failingFetch(2);
  const { result, delays, calls } = await runPatchedLoader(fetchMock);
  assert.deepEqual(result, { bitmapFrom: { fakeBlob: true } }, 'should return the decoded bitmap');
  assert.equal(calls, 3, 'should fetch 3 times (2 failures + 1 success)');
  assert.deepEqual(delays, [1000, 2000], 'should back off 1 s then 2 s between retries');
});

test('loader gives up after 5 attempts and rethrows the fetch error', async () => {
  const fetchMock = failingFetch(99);
  await assert.rejects(
    runPatchedLoader(fetchMock),
    (error) => error instanceof TypeError && error.message === 'Failed to fetch',
    'should rethrow the original fetch TypeError after exhausting retries',
  );
  assert.equal(fetchMock.calls, 5, 'should fetch 5 times before giving up');
});

test('loader does not retry a deterministic HTTP error', async () => {
  const fetchMock = async () => {
    fetchMock.calls += 1;
    return { ok: false, status: 404, blob: async () => ({}) };
  };
  fetchMock.calls = 0;
  await assert.rejects(
    runPatchedLoader(fetchMock),
    (error) => error instanceof Error && error.message === 'HTTP 404',
    'should throw the HTTP error immediately',
  );
  assert.equal(fetchMock.calls, 1, 'should fetch exactly once for an HTTP error');
});

test('loader fetches once when the network is healthy', async () => {
  const fetchMock = failingFetch(0);
  const { result, delays, calls } = await runPatchedLoader(fetchMock);
  assert.deepEqual(result, { bitmapFrom: { fakeBlob: true } }, 'should return the decoded bitmap');
  assert.equal(calls, 1, 'should fetch exactly once on a healthy network');
  assert.deepEqual(delays, [], 'should not wait at all on a healthy network');
});
