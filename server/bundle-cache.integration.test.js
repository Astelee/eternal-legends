'use strict';

// Regression test for the patched client bundle cache (slow entry /
// "Reconectar" / slow loading of everything):
//
// Patching the 11 MB 4.2 client bundle runs ~20 string patches over the
// whole file (~3 s of blocked event loop per request, measured on the
// Termux phone) and the bundle is served with `no-store`, so every game
// entry re-patched it and froze the server for ~3 s: asset requests and
// WebSocket heartbeats stalled behind it. The patched output is now
// cached in memory and rebuilt only when the bundle source or any
// server-side .js file changed on disk (mtime).
//
// This test spawns an isolated server (protocol 4.2.0.0, assets 4.2.1.0,
// the live configuration) and proves:
//   1. the first bundle load returns the fully patched bundle;
//   2. the second load returns byte-identical content and is fast
//      (served from the cache, not re-patched);
//   3. a /health request issued while the cached bundle is being served
//      answers fast, i.e. the cached load does NOT block the event loop;
//   4. touching a patch file invalidates the cache (the next load
//      re-patches and still returns identical bytes).

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { clientBundlePath } = require('./client-asset-compatibility');

const BUNDLE_PATH = clientBundlePath('4.2.1.0');

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${getOutput()}`);
}

async function timedGet(url) {
  const started = Date.now();
  const response = await fetch(url);
  const buf = Buffer.from(await response.arrayBuffer());
  return {
    ms: Date.now() - started,
    status: response.status,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    body: buf,
  };
}

test('patched client bundle is cached: repeat loads are fast and do not block the event loop', async (t) => {
  const tempRoot = createTestWorkspace(t, 'bundle-cache');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.1.0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const cleanup = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  // Touching a patch file below must restore its exact mtime afterwards,
  // so the repo is left untouched.
  const patchFile = path.join(__dirname, 'fashion-client-patch.js');
  const originalStat = fs.statSync(patchFile);
  const restorePatchMtime = () => {
    fs.utimesSync(patchFile, originalStat.atime, originalStat.mtime);
  };

  try {
    await waitForHealth(baseUrl, child, () => output);

    // 1. Cold load: patches the bundle (slow, seconds on this VM).
    const cold = await timedGet(`${baseUrl}${BUNDLE_PATH}`);
    assert.equal(cold.status, 200, `cold bundle load should be 200, got ${cold.status}: ${output}`);
    assert.ok(cold.bytes > 10_000_000, `patched bundle should be ~11 MB, got ${cold.bytes}`);
    // The patched bundle must contain the local patches (spot check:
    // the auto-enter patch marker is not in the raw upstream bundle).
    assert.ok(
      cold.body.includes('__elAutoEnterTick'),
      'cold bundle should contain the local auto-enter patch',
    );

    // 2. Warm load: byte-identical and fast (cache hit, no re-patch).
    const warm = await timedGet(`${baseUrl}${BUNDLE_PATH}`);
    assert.equal(warm.status, 200);
    assert.equal(warm.bytes, cold.bytes, 'cached bundle must have the same length');
    assert.equal(warm.sha256, cold.sha256, 'cached bundle must be byte-identical to the patched bundle');
    assert.ok(
      warm.ms < cold.ms,
      `cached load (${warm.ms}ms) should be faster than the cold patched load (${cold.ms}ms)`,
    );
    assert.ok(warm.ms < 1500, `cached load should answer in well under 1.5 s, took ${warm.ms}ms`);

    // 3. A /health request issued while the cached bundle is being
    // served must answer fast: the cached load must not block the
    // event loop the way the ~3 s patching did.
    const bundlePromise = timedGet(`${baseUrl}${BUNDLE_PATH}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const healthDuring = await timedGet(`${baseUrl}/health`);
    const bundleDuring = await bundlePromise;
    assert.equal(bundleDuring.sha256, cold.sha256, 'bundle served during the health check must be identical');
    assert.ok(
      healthDuring.ms < 1000,
      `health during a cached bundle load should answer in <1 s, took ${healthDuring.ms}ms`,
    );

    // 4. Touching a patch file invalidates the cache: the next load
    // re-patches (slower than a cache hit) but returns identical bytes.
    // (Bump the mtime past every other file so the fingerprint changes.)
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(patchFile, future, future);
    try {
      const afterTouch = await timedGet(`${baseUrl}${BUNDLE_PATH}`);
      assert.equal(afterTouch.status, 200);
      assert.equal(afterTouch.sha256, cold.sha256, 're-patched bundle must be identical when only the mtime changed');
      assert.ok(
        afterTouch.ms > warm.ms,
        `load after a patch-file touch (${afterTouch.ms}ms) should re-patch and be slower than the cache hit (${warm.ms}ms)`,
      );
      // And the load after that is cached again.
      const warmAgain = await timedGet(`${baseUrl}${BUNDLE_PATH}`);
      assert.equal(warmAgain.sha256, cold.sha256);
      assert.ok(warmAgain.ms < 1500, `load after re-patch should be cached again, took ${warmAgain.ms}ms`);
    } finally {
      restorePatchMtime();
    }
  } finally {
    restorePatchMtime();
    await cleanup();
  }
});
