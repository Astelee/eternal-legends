'use strict';

// Autostart + game-asset CORS for the Android APK login page
// (https://appassets.androidplatform.net).
//
// The new login app authenticates on its own screen, then navigates to the
// game root with ?autostart=1. When the request carries a valid
// crossAccountSession cookie, the server injects window.__elAutostart into
// the entry page so it enters the game directly (an existing account goes
// to the world; a new account lands on character creation, because the
// client shows it for an empty player list). The server also injects
// window.__elSessionUser whenever the cookie is valid (with or without
// ?autostart=1), so the entry page loads the client already logged in and
// the start screen shows "Iniciar" with the account ID above it. Without a
// valid cookie the client loads without a user and the start screen shows
// the client's native login (Conta/Senha/Começar a Jogar) — there is no
// web login overlay on the page anymore. The start screen IS the login
// (Diego, 2 Jan 2027) — there is no web login form anymore.
//
// A valid app session plus ?autostart=1 enters the game directly; an
// invalid/missing cookie leaves the client's native login on the start
// screen. A forged ?autostart=1 URL can never bypass authentication.
//
// The login page also pre-downloads the game entry scripts for its loading
// screen, so those paths need the same exact-origin CORS headers as the
// auth endpoints (the loader, the libs and the client bundle — not /res/).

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

function sessionCookieFrom(response) {
  const setCookie = response.headers.get('set-cookie') || '';
  const match = setCookie.match(/crossAccountSession=([^;]+)/);
  return match ? `crossAccountSession=${match[1]}` : '';
}

test('WebView autostart: valid session enters directly, others get the start-screen login', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-webview-autostart-'));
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
      // The live server runs the 4.2 client; without these the test server
      // defaults to 4.1.12 and the 4.2.1.0 client bundle is not served.
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.1.0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', resolve));

  try {
    await waitForHealth(baseUrl, child, () => output);

    // A fresh account (no character yet) logs in from the WebView origin.
    const username = 'webview-autostart-new';
    const login = await registerAndLogin(baseUrl, username);
    assert.equal(login.status, 200, 'fresh account login succeeds');
    const cookie = sessionCookieFrom(login);
    assert.ok(cookie.startsWith('crossAccountSession='), 'login sets the session cookie');
    const profile = await login.json();
    assert.equal(profile.account.hasCharacter, false, 'fresh account has no character yet');

    // ?autostart=1 with a valid session cookie injects the flag and the
    // session user (so the client loads already logged in).
    const autostart = await fetch(`${baseUrl}/?autostart=1`, {
      headers: { cookie },
    });
    assert.equal(autostart.status, 200, 'autostart page loads');
    const autostartHtml = await autostart.text();
    assert.match(
      autostartHtml,
      new RegExp(`window\\.__elAutostart=\\{"user":"${username}"\\}`),
      'autostart flag is injected with the account name',
    );
    assert.match(
      autostartHtml,
      new RegExp(`window\\.__elSessionUser=\\{"user":"${username}","userId":\\d+\\}`),
      'session user is injected with the account name and realm id',
    );
    assert.equal(
      autostart.headers.get('cache-control'), 'no-store',
      'autostart page is not cached',
    );
    // No web login screen anywhere in the entry page: the login is the
    // client's native one (Conta/Senha/Começar a Jogar) on the start
    // screen; the client loads directly on entry.
    assert.doesNotMatch(autostartHtml, /id="start-login-overlay"/,
      'no login overlay in the entry page');
    assert.doesNotMatch(autostartHtml, /id="start-login-username"/,
      'no login overlay username field in the entry page');
    assert.doesNotMatch(autostartHtml, /Entrar no Reino/,
      'no overlay login action in the entry page');
    assert.doesNotMatch(autostartHtml, /id="account-form"/,
      'no web login form in the entry page');

    // ?autostart=1 without a cookie loads the client without a user; the
    // start screen shows the client's native login (no web overlay).
    const noCookie = await fetch(`${baseUrl}/?autostart=1`);
    assert.equal(noCookie.status, 200, 'autostart without a cookie still loads the page');
    const noCookieHtml = await noCookie.text();
    assert.doesNotMatch(noCookieHtml, /window\.__elAutostart=/,
      'no flag without a session cookie');
    assert.doesNotMatch(noCookieHtml, /window\.__elSessionUser=/,
      'no session user without a session cookie');
    assert.doesNotMatch(noCookieHtml, /id="start-login-overlay"/,
      'no login overlay without a session');
    assert.doesNotMatch(noCookieHtml, /Entrar no Reino/,
      'no overlay login action without a session');
    assert.doesNotMatch(noCookieHtml, /Baixar o aplicativo de login/,
      'no external login-app download is required');

    // ?autostart=1 with a bogus cookie loads the client without a user
    // (native login on the start screen, no web overlay).
    const bogus = await fetch(`${baseUrl}/?autostart=1`, {
      headers: { cookie: 'crossAccountSession=does-not-exist' },
    });
    assert.equal(bogus.status, 200, 'autostart with a bogus cookie still loads the page');
    const bogusHtml = await bogus.text();
    assert.doesNotMatch(bogusHtml, /window\.__elAutostart=/,
      'no flag for a bogus session cookie');
    assert.doesNotMatch(bogusHtml, /window\.__elSessionUser=/,
      'no session user for a bogus session cookie');
    assert.doesNotMatch(bogusHtml, /id="start-login-overlay"/,
      'no login overlay for a bogus session');
    assert.doesNotMatch(bogusHtml, /Entrar no Reino/,
      'no overlay login action for a bogus session');

    // Plain game root with a valid cookie injects the session user (so the
    // client loads already logged in) but no autostart flag; only the
    // explicit handoff enters the game directly.
    const plain = await fetch(`${baseUrl}/`, { headers: { cookie } });
    assert.equal(plain.status, 200, 'plain game root loads');
    const plainHtml = await plain.text();
    assert.doesNotMatch(plainHtml, /window\.__elAutostart=/,
      'no flag without ?autostart=1');
    assert.match(
      plainHtml,
      new RegExp(`window\\.__elSessionUser=\\{"user":"${username}","userId":\\d+\\}`),
      'session user is injected on the plain game root with a valid cookie',
    );
    assert.doesNotMatch(plainHtml, /id="start-login-overlay"/,
      'no login overlay in the plain game root');

    // CORS on the game entry scripts for the WebView origin.
    for (const asset of ['/index.js', '/gameindex.js', '/libs/laya-14c709d9c8.core.js']) {
      const response = await fetch(`${baseUrl}${asset}`, {
        headers: { origin: WEBVIEW_ORIGIN },
      });
      assert.equal(response.status, 200, `${asset} loads`);
      assert.equal(
        response.headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN,
        `${asset} has the WebView CORS origin`,
      );
      assert.equal(
        response.headers.get('access-control-allow-credentials'), 'true',
        `${asset} allows credentials`,
      );
      await response.text();
    }
    // The client bundle gets the CORS headers too (headers only; the body
    // is ~11 MB and is not needed here).
    const bundle = await fetch(`${baseUrl}/js/bundle_release-6476d7123a.js`, {
      headers: { origin: WEBVIEW_ORIGIN },
    });
    assert.equal(bundle.status, 200, 'client bundle loads');
    assert.equal(
      bundle.headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN,
      'client bundle has the WebView CORS origin',
    );
    if (bundle.body) await bundle.body.cancel().catch(() => {});

    // Preflight to a game entry script answers 204 with CORS headers.
    const preflight = await fetch(`${baseUrl}/index.js`, {
      method: 'OPTIONS',
      headers: {
        origin: WEBVIEW_ORIGIN,
        'access-control-request-method': 'GET',
      },
    });
    assert.equal(preflight.status, 204, 'preflight to /index.js answers 204');
    assert.equal(
      preflight.headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN,
      'preflight has the WebView CORS origin',
    );

    // No CORS headers without an Origin, from another origin, or on a
    // path that is not opened (siteConfig stays same-origin only).
    const noOrigin = await fetch(`${baseUrl}/index.js`);
    assert.equal(noOrigin.headers.get('access-control-allow-origin'), null,
      'no CORS headers without an Origin');
    await noOrigin.text();
    const otherOrigin = await fetch(`${baseUrl}/index.js`, {
      headers: { origin: 'https://example.com' },
    });
    assert.equal(otherOrigin.headers.get('access-control-allow-origin'), null,
      'no CORS headers for another origin');
    await otherOrigin.text();
    const notOpened = await fetch(`${baseUrl}/siteConfig.json`, {
      headers: { origin: WEBVIEW_ORIGIN },
    });
    assert.equal(notOpened.status, 200, 'siteConfig still loads');
    assert.equal(notOpened.headers.get('access-control-allow-origin'), null,
      'siteConfig is not opened to the WebView origin');
    await notOpened.text();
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
