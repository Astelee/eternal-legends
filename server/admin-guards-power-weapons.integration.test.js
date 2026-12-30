'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Admin test server exited with code ${child.exitCode}.`);
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

test('guards and mighty weapons admin routes read and max through the live server', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-guards-'));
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

  const username = `guardtest${Date.now()}`;
  let response = await registerAndLogin(gameBase, username);
  assert.equal(response.status, 200);
  const { account } = await response.json();

  // Seed the native character fields like the admin integration test does.
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = ?, sex = ?, job = ?
    WHERE user_id = ?`).run('Guard Test Hero', 160, 1, 1, Number(account.userId));
  gameDb.close();

  const accountId = account.userId;
  const query = `accountId=${accountId}&characterId=${accountId}&realmId=ragezone`;

  // Guards: fresh account, none activated yet — but the summary lists
  // all 7 templates so the caller can see what is still to activate.
  response = await fetch(`${adminBase}/api/admin/guards?${query}`);
  assert.equal(response.status, 200);
  let guards = await response.json();
  assert.equal(guards.ok, true);
  assert.equal(guards.guards.length, 7);
  assert.equal(guards.totalGuards, 7);
  assert.equal(guards.activatedGuards, 0);
  assert.equal(guards.maxedGuards, 0);
  assert.equal(guards.guards[3].guardId, 4);
  assert.equal(guards.guards[3].name, 'Mago da Condenação Divina');
  assert.equal(guards.guards[3].guardName, '');
  assert.equal(guards.guards[3].isMaxed, false);

  // Weapons: fresh account, none activated yet.
  response = await fetch(`${adminBase}/api/admin/power-weapons?${query}`);
  assert.equal(response.status, 200);
  let weapons = await response.json();
  assert.equal(weapons.ok, true);
  assert.equal(weapons.weapons.length, 4);
  assert.equal(weapons.totalWeapons, 4);
  assert.equal(weapons.maxedWeapons, 0);
  assert.equal(weapons.forge.drawPoint, 0);
  assert.equal(weapons.forge.chestReady, false);

  // Max all guards through the route.
  response = await fetch(`${adminBase}/api/admin/guards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, characterId: accountId, realmId: 'ragezone', action: 'max-all' }),
  });
  assert.equal(response.status, 200);
  const guardResult = await response.json();
  assert.equal(guardResult.ok, true);
  assert.equal(guardResult.changed.length, 7);
  assert.deepEqual(guardResult.activated.sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(guardResult.guards.length, 7);
  assert.ok(guardResult.guards.every((guard) => guard.guardStar === 5 && guard.guardStage === 4
    && guard.talentLv === 30 && guard.skills.length === 11 && guard.fighting > 0),
    'every guard maxed with real computed fighting');

  // A second max-all through the route changes nothing.
  response = await fetch(`${adminBase}/api/admin/guards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, characterId: accountId, realmId: 'ragezone', action: 'max-all' }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).changed, []);

  // Max all mighty weapons through the route.
  response = await fetch(`${adminBase}/api/admin/power-weapons`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, characterId: accountId, realmId: 'ragezone', action: 'max-all' }),
  });
  assert.equal(response.status, 200);
  const weaponResult = await response.json();
  assert.equal(weaponResult.ok, true);
  assert.equal(weaponResult.changed.length, 4);
  assert.equal(weaponResult.granted.common, 200000);
  assert.equal(weaponResult.granted.advanced, 200000);
  assert.equal(weaponResult.forge.drawPoint, 50);
  assert.equal(weaponResult.forge.chestReady, true);

  // Re-read: guards and weapons stay maxed, and the forge chest stays ready.
  response = await fetch(`${adminBase}/api/admin/guards?${query}`);
  guards = await response.json();
  assert.equal(guards.maxedGuards, 7);
  assert.equal(guards.activatedGuards, 7);
  assert.ok(guards.guards.every((guard) => guard.fighting > 0));
  response = await fetch(`${adminBase}/api/admin/power-weapons?${query}`);
  weapons = await response.json();
  assert.equal(weapons.maxedWeapons, 4);
  assert.ok(weapons.weapons.every((weapon) => weapon.star === 5 && weapon.level === 350 && weapon.skillLevel === 5));
  assert.equal(weapons.forge.drawPoint, 50);
  assert.equal(weapons.forge.chestReady, true);
  assert.equal(weapons.forge.materialCommon, 200000);
  assert.equal(weapons.forge.materialAdvanced, 200000);

  // Unknown actions are rejected without changing anything.
  response = await fetch(`${adminBase}/api/admin/guards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, characterId: accountId, realmId: 'ragezone', action: 'explode' }),
  });
  assert.equal(response.status, 400);
});
