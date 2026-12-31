'use strict';

// CORS + session-cookie behaviour for the Android APK login page, which runs
// at https://appassets.androidplatform.net (WebViewAssetLoader) and calls
// POST /api/auth/login cross-site. Without the exact-origin CORS headers the
// fetch is blocked, and without SameSite=None; Secure the WebView will not
// store the crossAccountSession cookie that hands the login off to the game
// (read back on /ws/login).

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

const WEBVIEW_ORIGIN = 'https://appassets.androidplatform.net';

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
  const deadline = Date.now() + 12000;
  let lastError = 'server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

function assertWebViewCors(response, message) {
  assert.equal(response.headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN, message);
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true', message);
  assert.match(response.headers.get('access-control-allow-methods') || '', /POST/, message);
  assert.match(response.headers.get('access-control-allow-methods') || '', /OPTIONS/, message);
  assert.match(response.headers.get('access-control-allow-headers') || '', /Content-Type/, message);
  assert.match(response.headers.get('access-control-allow-headers') || '', /Authorization/, message);
}

test('WebView app origin: CORS preflight + SameSite=None login cookie, web login unchanged', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-webview-cors-'));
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', resolve));

  try {
    await waitForHealth(baseUrl, child, () => output);

    // Preflight from the WebView origin answers 204 with the CORS headers.
    const preflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        origin: WEBVIEW_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'Content-Type',
      },
    });
    assert.equal(preflight.status, 204, 'preflight answers 204');
    assertWebViewCors(preflight, 'preflight CORS headers');

    // Preflight on register and profile from the same origin also works.
    for (const pathname of ['/api/auth/register', '/api/profile']) {
      const response = await fetch(`${baseUrl}${pathname}`, {
        method: 'OPTIONS',
        headers: {
          origin: WEBVIEW_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'Content-Type',
        },
      });
      assert.equal(response.status, 204, `preflight ${pathname} answers 204`);
      assertWebViewCors(response, `preflight ${pathname} CORS headers`);
    }

    // Preflight without an Origin keeps the old behaviour (404, no CORS).
    const noOriginPreflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'Content-Type',
      },
    });
    assert.equal(noOriginPreflight.status, 404, 'preflight without Origin still 404s');
    assert.equal(noOriginPreflight.headers.get('access-control-allow-origin'), null);

    // Preflight from an unrelated origin gets no CORS headers.
    const otherPreflight = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://example.com',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'Content-Type',
      },
    });
    assert.equal(otherPreflight.status, 404, 'preflight from another origin still 404s');
    assert.equal(otherPreflight.headers.get('access-control-allow-origin'), null);

    // Login from the WebView origin: CORS headers + SameSite=None; Secure.
    const username = 'webview-cors-account';
    const registered = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: WEBVIEW_ORIGIN },
      body: JSON.stringify({ username, password: 'webview-cors-pass' }),
    });
    assert.equal(registered.status, 201, 'register from WebView origin succeeds');
    assertWebViewCors(registered, 'register CORS headers');

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: WEBVIEW_ORIGIN },
      body: JSON.stringify({ username, password: 'webview-cors-pass' }),
    });
    assert.equal(login.status, 200, 'login from WebView origin succeeds');
    assertWebViewCors(login, 'login CORS headers');
    const setCookie = login.headers.get('set-cookie') || '';
    assert.match(setCookie, /crossAccountSession=[^;]+; Path=\/; HttpOnly; SameSite=None; Max-Age=\d+; Secure/,
      `login cookie is SameSite=None; Secure, got: ${setCookie}`);

    // Plain web login (no Origin): no CORS headers, cookie stays Lax.
    const webLogin = await registerAndLogin(baseUrl, 'webview-cors-web');
    assert.equal(webLogin.status, 200, 'web login still succeeds');
    assert.equal(webLogin.headers.get('access-control-allow-origin'), null, 'web login has no CORS headers');
    const webCookie = webLogin.headers.get('set-cookie') || '';
    assert.match(webCookie, /SameSite=Lax/, `web login cookie stays Lax, got: ${webCookie}`);
    assert.doesNotMatch(webCookie, /SameSite=None/, 'web login cookie is not SameSite=None');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
