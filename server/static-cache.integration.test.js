'use strict';

// Static-asset caching + the entry loader's bundle cache-buster
// (Diego, 2 Jan 2027 — the game stuck on "45 KB/S 0/1" / "64 KB/S
// Carregando 2/12 16%").
//
// Every static .js/.zip/.json was served with `no-store`, so the WebView
// re-downloaded the whole boot payload on EVERY app open — the 12 MB
// config zip, the ~5 MB of libs, the UI files — even though their names
// already carry a content hash. On Diego's 45–64 KB/s connection that is
// 8–10 minutes of loading on every boot. Content-addressed files must be
// immutable for a year; the manifest/entry files (version.zip, the
// loaders) and the patched bundle keep no-store.
//
// The entry loader also gets the localBuild bump: the client loads
// 'index.js' (startLocalGame), and only /gameindex.js was bumped, so the
// client's bundle URL stayed pinned at localBuild=61 and the whole
// cache-buster mechanism was defeated for the real entry path.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { GAMEINDEX_LOCAL_BUILD } = require('./gameindex-local-build-patch');

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become healthy: ${getOutput()}`);
}

test('static cache: hashed boot files immutable, manifest/bundle no-store, both loaders bumped', {
  timeout: 60000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-static-cache-'));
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

  try {
    await waitForHealth(baseUrl, child, () => output);

    // Both entry loaders carry the current bundle cache-buster — the
    // client loads /index.js, so bumping only /gameindex.js left the
    // client's bundle URL pinned at localBuild=61.
    for (const loader of ['/index.js', '/gameindex.js']) {
      const response = await fetch(`${baseUrl}${loader}`);
      assert.equal(response.status, 200, `${loader} loads`);
      const body = await response.text();
      assert.ok(
        body.includes(`bundle_release-6476d7123a.js?localBuild=${GAMEINDEX_LOCAL_BUILD}`),
        `${loader} pins the bundle at localBuild=${GAMEINDEX_LOCAL_BUILD}`,
      );
      assert.ok(!body.includes('localBuild=61'), `${loader} no longer pins localBuild=61`);
    }

    // Content-addressed boot files: immutable for a year, so a repeat
    // boot on a slow connection reuses them instead of re-downloading.
    for (const asset of [
      '/res/release/config-55df4180c6.zip',
      '/libs/laya-14c709d9c8.core.js',
    ]) {
      const response = await fetch(`${baseUrl}${asset}`);
      assert.equal(response.status, 200, `${asset} loads`);
      assert.equal(
        response.headers.get('cache-control'),
        'public, max-age=31536000, immutable',
        `${asset} is immutable`,
      );
      if (response.body) await response.body.cancel().catch(() => {});
    }

    // The manifest and the patched bundle stay no-store.
    for (const asset of ['/version.zip', '/js/bundle_release-6476d7123a.js']) {
      const response = await fetch(`${baseUrl}${asset}`);
      assert.equal(response.status, 200, `${asset} loads`);
      assert.equal(
        response.headers.get('cache-control'),
        'no-store',
        `${asset} stays no-store`,
      );
      if (response.body) await response.body.cancel().catch(() => {});
    }
  } finally {
    child.kill('SIGTERM');
  }
});
