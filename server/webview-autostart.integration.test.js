'use strict';

// Autostart + game-asset CORS for the Android APK login page
// (https://appassets.androidplatform.net).
//
// The new login app authenticates on its own screen, then navigates to the
// game root with ?autostart=1. When the request carries a valid
// crossAccountSession cookie, the server injects window.__elAutostart into
// the entry page so it skips the old login gate and enters the game
// directly (an existing account goes to the world; a new account lands on
// character creation, because the client shows it for an empty player
// list). Without a valid cookie the normal gate is served, so the web and
// game-APK login flows are unchanged.
//
// The old login screen itself is DELETED (Dec 31): the entry page no longer
// renders the username/password form at all. With a valid session (cookie
// autostart, or a remembered Bearer token) the page enters the game
// directly; without one it shows a notice directing the player to the
// Eternal Legends Login app. A forged ?autostart=1 without a session only
// shows the notice, never the game.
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

test('WebView autostart: valid session skips the old login gate, others do not', {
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

    // ?autostart=1 with a valid session cookie injects the flag.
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
    assert.equal(
      autostart.headers.get('cache-control'), 'no-store',
      'autostart page is not cached',
    );
    // The old login form is deleted: it never renders, even with a session.
    assert.doesNotMatch(autostartHtml, /id="account-username"/,
      'no username field in the autostart page');
    assert.doesNotMatch(autostartHtml, /Entrar no Reino/,
      'no old submit button in the autostart page');
    assert.doesNotMatch(autostartHtml, /Bem-vindo de volta/,
      'no old welcome title in the autostart page');

    // ?autostart=1 without a cookie shows the app notice (no flag, no form).
    const noCookie = await fetch(`${baseUrl}/?autostart=1`);
    assert.equal(noCookie.status, 200, 'autostart without a cookie still loads the page');
    const noCookieHtml = await noCookie.text();
    assert.doesNotMatch(noCookieHtml, /window\.__elAutostart=/,
      'no flag without a session cookie');
    assert.doesNotMatch(noCookieHtml, /id="account-username"/,
      'no username field without a session');
    assert.doesNotMatch(noCookieHtml, /Entrar no Reino/,
      'no old submit button without a session');
    assert.match(noCookieHtml, /Entre pelo aplicativo/,
      'app notice is shown without a session');
    assert.match(noCookieHtml, /Baixar o aplicativo de login/,
      'app download link is shown without a session');

    // ?autostart=1 with a bogus cookie shows the app notice (no flag, no form).
    const bogus = await fetch(`${baseUrl}/?autostart=1`, {
      headers: { cookie: 'crossAccountSession=does-not-exist' },
    });
    assert.equal(bogus.status, 200, 'autostart with a bogus cookie still loads the page');
    const bogusHtml = await bogus.text();
    assert.doesNotMatch(bogusHtml, /window\.__elAutostart=/,
      'no flag for a bogus session cookie');
    assert.doesNotMatch(bogusHtml, /id="account-username"/,
      'no username field for a bogus session');
    assert.match(bogusHtml, /Entre pelo aplicativo/,
      'app notice is shown for a bogus session');

    // Plain game root with a valid cookie serves the page without the flag
    // (only the explicit ?autostart=1 handoff injects it) and without the
    // old form: the app notice is shown instead.
    const plain = await fetch(`${baseUrl}/`, { headers: { cookie } });
    assert.equal(plain.status, 200, 'plain game root loads');
    const plainHtml = await plain.text();
    assert.doesNotMatch(plainHtml, /window\.__elAutostart=/,
      'no flag without ?autostart=1');
    assert.doesNotMatch(plainHtml, /id="account-username"/,
      'no username field on the plain game root');
    assert.match(plainHtml, /Entre pelo aplicativo/,
      'app notice is shown on the plain game root');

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
