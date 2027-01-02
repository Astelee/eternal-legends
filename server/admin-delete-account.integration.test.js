'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const { registerAndLogin, TEST_PASSWORD } = require('./test-auth');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Admin delete test server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

test('admin account delete removes realm + global rows and protects account 23', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-delete-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const projectRoot = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: projectRoot,
    env: {
      ...process.env,
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
    },
    windowsHide: true,
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 4000))]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const gameBase = `http://127.0.0.1:${gamePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  await waitForServer(`${adminBase}/admin`, child);
  const json = async (url, init) => {
    const response = await fetch(url, init);
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const postJson = (url, payload) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  // Two registered accounts: one with a character, one login-only.
  let response = await registerAndLogin(gameBase, 'delete-victim-one');
  assert.equal(response.status, 200);
  const victimOne = (await response.json()).account;
  response = await fetch(`${gameBase}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'delete-victim-two', password: TEST_PASSWORD }),
  });
  assert.equal(response.status, 201);
  const victimTwo = (await response.json()).account;

  // The list endpoint enumerates every account, including login-only ones.
  let listed = await json(`${adminBase}/api/admin/accounts/list`);
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.body.accounts.map((entry) => entry.username).sort(),
    ['delete-victim-one', 'delete-victim-two'],
  );

  // Delete by id.
  let deleted = await json(
    `${adminBase}/api/admin/accounts/delete`,
    postJson(`${adminBase}/api/admin/accounts/delete`, { accountId: victimOne.userId }),
  );
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deletedUserId, victimOne.userId);
  assert.equal(deleted.body.username, 'delete-victim-one');
  assert.ok(deleted.body.backupPath);
  assert.ok(fs.existsSync(path.join(dataDir, 'account-deletion-backups',
    path.basename(deleted.body.backupPath))));

  // The deleted account can no longer log in (its global row is gone).
  response = await fetch(`${gameBase}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'delete-victim-one', password: TEST_PASSWORD }),
  });
  assert.equal(response.status, 401);

  // Delete by username.
  deleted = await json(
    `${adminBase}/api/admin/accounts/delete`,
    postJson(`${adminBase}/api/admin/accounts/delete`, { username: 'delete-victim-two' }),
  );
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.username, 'delete-victim-two');

  listed = await json(`${adminBase}/api/admin/accounts/list`);
  assert.deepEqual(listed.body.accounts, []);

  // Unknown account -> 404; missing input -> 400.
  deleted = await json(
    `${adminBase}/api/admin/accounts/delete`,
    postJson(`${adminBase}/api/admin/accounts/delete`, { accountId: 99999 }),
  );
  assert.equal(deleted.status, 404);
  deleted = await json(
    `${adminBase}/api/admin/accounts/delete`,
    postJson(`${adminBase}/api/admin/accounts/delete`, {}),
  );
  assert.equal(deleted.status, 400);

  // Account 23 is protected even when the row exists.
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`INSERT INTO accounts
    (user_id, username, nick_name, has_character, created_at, game_state)
    VALUES (23, 'Wisadex', 'Dex', 1, ?, '{}')`).run(Date.now());
  gameDb.close();
  deleted = await json(
    `${adminBase}/api/admin/accounts/delete`,
    postJson(`${adminBase}/api/admin/accounts/delete`, { accountId: 23 }),
  );
  assert.equal(deleted.status, 403);
  assert.equal(deleted.body.code, 'account-protected');
  listed = await json(`${adminBase}/api/admin/accounts/list`);
  assert.equal(listed.body.accounts.length, 1);
  assert.equal(listed.body.accounts[0].userId, 23);
  assert.equal(listed.body.accounts[0].protected, true);
});
