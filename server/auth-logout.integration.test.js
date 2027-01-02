'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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

async function postJson(url, body, token) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
}

test('logout revokes only the current bearer session and preserves character data', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-auth-logout-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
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
    const firstLogin = await registerAndLogin(baseUrl, 'logout-test-account');
    assert.equal(firstLogin.status, 200);
    const first = await firstLogin.json();
    const secondLogin = await registerAndLogin(baseUrl, 'logout-test-account');
    assert.equal(secondLogin.status, 200);
    const second = await secondLogin.json();
    assert.notEqual(first.token, second.token);

    const beforeLogout = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${first.token}` },
    });
    assert.equal(beforeLogout.status, 200);
    const logout = await postJson(`${baseUrl}/api/auth/logout`, {}, first.token);
    assert.equal(logout.status, 200);
    assert.deepEqual(await logout.json(), { ok: true });

    const revoked = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${first.token}` },
    });
    assert.equal(revoked.status, 401);
    const otherSession = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${second.token}` },
    });
    assert.equal(otherSession.status, 200, 'logging out does not revoke another login session');

    // APK/WebView fallback: logout must also work when only the HttpOnly
    // cross-account cookie is available (no bearer Authorization header).
    const secondCookie = String(secondLogin.headers.get('set-cookie') || '').split(';', 1)[0];
    assert.match(secondCookie, /^crossAccountSession=.+$/, 'login creates the global session cookie');
    const cookieOnlyLogout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: secondCookie },
    });
    assert.equal(cookieOnlyLogout.status, 200, 'cookie-only logout succeeds');
    assert.deepEqual(await cookieOnlyLogout.json(), { ok: true });
    assert.match(String(cookieOnlyLogout.headers.get('set-cookie') || ''), /Max-Age=0/, 'logout expires the global session cookie');
    const cookieRevoked = await fetch(`${baseUrl}/api/profile`, {
      headers: { authorization: `Bearer ${second.token}` },
    });
    assert.equal(cookieRevoked.status, 401, 'cookie-only logout revokes the second account session');

    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const account = database.prepare('SELECT user_id FROM accounts WHERE username = ?').get('logout-test-account');
      assert.ok(account, 'logout preserves the account and its game save');
      const sessions = database.prepare('SELECT token FROM sessions WHERE user_id = ?').all(account.user_id);
      assert.deepEqual(sessions.map((row) => row.token), [], 'both logout paths revoke their sessions');
      const logoutEvent = database.prepare("SELECT details_json FROM events WHERE name = 'account-logout'").get();
      assert.deepEqual(JSON.parse(logoutEvent.details_json), { userId: Number(account.user_id) });
    } finally {
      database.close();
    }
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
