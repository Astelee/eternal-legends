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
  const deadline = Date.now() + 10000;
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

test('local admin page lists accounts and delivers Balens, currencies, and items through the game save', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-data-'));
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
  const pageResponse = await waitForServer(`${adminBase}/admin`, child);
  const page = await pageResponse.text();
  assert.match(page, /Account &amp; currencies/);
  assert.match(page, /Item delivery/);
  assert.match(page, /Admin Coins/);
  assert.match(page, /Admin Coin activity/);
  assert.match(page, /In-game recharge and supported packs spend Admin Coins directly/i);
  assert.doesNotMatch(page, /Local recharge checkout/);
  const css = await fetch(`${adminBase}/admin.css`);
  assert.equal(css.status, 200);
  const js = await fetch(`${adminBase}/admin.js`);
  assert.equal(js.status, 200);
  const jsSource = await js.text();
  assert.match(jsSource, /Featured picks are shown below/);
  assert.doesNotMatch(jsSource, /api\/admin\/purchase/);

  const featuredResponse = await fetch(`${adminBase}/api/admin/items`);
  assert.equal(featuredResponse.status, 200);
  const { items: featuredItems } = await featuredResponse.json();
  assert.ok(featuredItems.some((item) => item.category === 'Consumable'));
  assert.ok(featuredItems.some((item) => item.category === 'Pet'));
  assert.ok(featuredItems.some((item) => item.category === 'Mount'));

  let response = await fetch(`${adminBase}/api/admin/accounts`);
  assert.deepEqual((await response.json()).accounts, []);

  const username = `admintest${Date.now()}`;
  response = await registerAndLogin(gameBase, username);
  assert.equal(response.status, 200);
  const { token, account } = await response.json();

  // Registration intentionally creates an account without a character. This
  // admin integration covers character currency/item delivery, so seed the
  // native character fields instead of treating registration as role creation.
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = ?, sex = ?, job = ?
    WHERE user_id = ?`).run('Admin Test Hero', 80, 1, 1, Number(account.userId));
  gameDb.close();

  response = await fetch(`${adminBase}/api/admin/accounts`);
  const { accounts } = await response.json();
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].accountId, account.userId);
  assert.equal(accounts[0].adminCoins, 0);

  response = await fetch(`${adminBase}/api/admin/characters?accountId=${account.userId}`);
  const { characters } = await response.json();
  assert.equal(characters[0].characterId, account.userId);

  const itemPath = path.join(projectRoot, 'res', 'release', 'config');
  const itemFile = fs.readdirSync(itemPath).find((name) => name.startsWith('t_s_itemtemplate-'));
  const itemRows = JSON.parse(fs.readFileSync(path.join(itemPath, itemFile), 'utf8')).t_s_itemtemplate;
  const template = itemRows.find((row) => Number(row.TemplateId) > 0 && row.TemplateName_en);
  response = await fetch(`${adminBase}/api/admin/items?q=${template.TemplateId}`);
  assert.equal(response.status, 200);
  const searchResult = await response.json();
  assert.ok(searchResult.items.some((item) => item.templateId === Number(template.TemplateId)),
    `search for ${template.TemplateId} returned ${JSON.stringify(searchResult.items.slice(0, 3))}`);

  response = await fetch(`${adminBase}/api/admin/grants`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountId: account.userId,
      characterId: account.userId,
      currencies: { gold: 321, balens: 75, boundBalens: 9, adminCoins: 7 },
      item: { templateId: Number(template.TemplateId), count: 2 },
    }),
  });
  assert.equal(response.status, 200);
  const grant = await response.json();
  assert.equal(grant.rechargeCredited, true);
  assert.equal(grant.grant.item.delivery, 'mail');
  assert.equal(grant.grant.currencies.adminCoins, 7);
  assert.equal(grant.balances.adminCoins, 7);

  response = await fetch(`${gameBase}/api/game/save`, { headers: { Authorization: `Bearer ${token}` } });
  const { state } = await response.json();
  assert.equal(state.gold, 321);
  assert.equal(state.balens, 75);
  assert.equal(state.boundBalens, 9);
  assert.equal(state.rechargedBalens, 75);
  assert.equal(state.vipGp, 75);
  assert.equal(state.vipGrade, 1);
  assert.equal(state.firstCharge, true);
  assert.equal(state.inventory.filter((entry) => Number(entry.templateId) === Number(template.TemplateId)
    && (Number(entry.bagType) || 1) === 1).reduce((sum, entry) => sum + Number(entry.count), 0), 0);
  assert.equal(state.mailbox.at(-1).attachments[0].templateId, Number(template.TemplateId));
  assert.equal(state.mailbox.at(-1).attachments[0].count, 2);

  response = await fetch(`${adminBase}/api/admin/purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId: account.userId, characterId: account.userId }),
  });
  assert.equal(response.status, 404, 'admin purchase checkout is not exposed');

  response = await fetch(`${adminBase}/api/admin/coin-ledger?accountId=${account.userId}`);
  assert.equal(response.status, 200);
  const ledger = await response.json();
  assert.equal(ledger.adminCoins, 7);
  assert.equal(ledger.entries.length, 1);
  assert.deepEqual(ledger.entries.map((entry) => entry.kind), ['grant']);
  assert.deepEqual(ledger.entries.map((entry) => entry.delta), [7]);

});

test('admin stars endpoint reads, grants and maxes Cosmos through the live server', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-stars-'));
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

  const username = `admstars${Date.now()}`;
  const response = await registerAndLogin(gameBase, username);
  assert.equal(response.status, 200);
  const { account } = await response.json();
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = ?, sex = ?, job = ?
    WHERE user_id = ?`).run('Admin Stars Hero', 160, 1, 1, Number(account.userId));
  gameDb.close();

  const starsUrl = `${adminBase}/api/admin/stars?accountId=${account.userId}&characterId=${account.userId}`;
  let starsResponse = await fetch(starsUrl);
  assert.equal(starsResponse.status, 200);
  let summary = await starsResponse.json();
  assert.equal(summary.ok, true);
  assert.equal(summary.starpoint, 0);
  assert.deepEqual(summary.stars, []);

  const postStars = async (body) => {
    const res = await fetch(`${adminBase}/api/admin/stars`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: account.userId, characterId: account.userId, ...body }),
    });
    return { status: res.status, body: await res.json() };
  };

  let result = await postStars({ action: 'grant-points', points: 250000 });
  assert.equal(result.status, 200);
  assert.equal(result.body.starpoint, 250000);

  result = await postStars({ action: 'grant-items', templateId: 6, count: 3 });
  assert.equal(result.status, 200);
  assert.equal(result.body.granted.length, 3);
  assert.ok(result.body.granted.every((star) => star.templateId === 6 && star.grade === 1
    && star.name === 'Astral energy'));

  result = await postStars({ action: 'grant-items', templateId: 202, count: 1 });
  assert.equal(result.status, 200);
  const brutalityId = result.body.granted[0].id;
  assert.equal(result.body.granted[0].name, 'Brutality');

  result = await postStars({ action: 'set-grade', starId: brutalityId, grade: 10 });
  assert.equal(result.status, 200);
  assert.equal(result.body.star.grade, 10);
  assert.equal(result.body.star.gp, 0);

  result = await postStars({ action: 'grant-items', templateId: 206, count: 1 });
  assert.equal(result.status, 200);
  const p6Id = result.body.granted[0].id;

  result = await postStars({ action: 'max-all' });
  assert.equal(result.status, 200);
  // Brutality (P2) was already maxed at 10; the P6 star rises to 20.
  assert.deepEqual(result.body.alreadyMax.map((star) => star.id), [brutalityId]);
  assert.deepEqual(result.body.maxed.map((star) => [star.id, star.gradeAfter]), [[p6Id, 20]]);
  assert.deepEqual(result.body.skipped.map((star) => star.id).sort(), [result.body.stars
    .filter((star) => star.templateId === 6).map((star) => star.id)].flat().sort());
  assert.ok(result.body.skipped.every((star) => star.reason === 'star-material'));

  // The mutations survived saveAccount: a fresh read shows them.
  starsResponse = await fetch(starsUrl);
  summary = await starsResponse.json();
  assert.equal(summary.starpoint, 250000);
  assert.equal(summary.stars.find((star) => star.id === brutalityId).grade, 10);
  assert.equal(summary.stars.find((star) => star.id === p6Id).grade, 20);
  assert.equal(summary.stars.filter((star) => star.templateId === 6).length, 3);

  result = await postStars({ action: 'grant-items', templateId: 999999, count: 1 });
  assert.equal(result.status, 400);
  assert.equal(result.body.reason, 'unknown-star-template');

  result = await postStars({ action: 'grant-points', points: 0 });
  assert.equal(result.status, 400);
  assert.equal(result.body.reason, 'invalid-star-point-quantity');

  result = await postStars({ action: 'explode' });
  assert.equal(result.status, 400);

  result = await postStars({ action: 'set-grade', starId: brutalityId, grade: 11 });
  assert.equal(result.status, 400);
  assert.equal(result.body.reason, 'invalid-star-grade');
});

test('admin sylphs endpoint reads, grants and maxes pets through the live server', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-admin-sylphs-'));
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

  const username = `admsylphs${Date.now()}`;
  const response = await registerAndLogin(gameBase, username);
  assert.equal(response.status, 200);
  const { account } = await response.json();
  const gameDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  gameDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = ?, sex = ?, job = ?
    WHERE user_id = ?`).run('Admin Sylph Hero', 160, 1, 1, Number(account.userId));
  gameDb.close();

  const sylphsUrl = `${adminBase}/api/admin/sylphs?accountId=${account.userId}&characterId=${account.userId}`;
  let sylphsResponse = await fetch(sylphsUrl);
  assert.equal(sylphsResponse.status, 200);
  let summary = await sylphsResponse.json();
  assert.equal(summary.ok, true);
  assert.equal(summary.petCount, 0);
  assert.equal(summary.capacity, 10);
  assert.equal(summary.missingTargets.length, 12);

  const postSylphs = async (body) => {
    const res = await fetch(`${adminBase}/api/admin/sylphs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: account.userId, characterId: account.userId, ...body }),
    });
    return { status: res.status, body: await res.json() };
  };

  let result = await postSylphs({ action: 'grant-all' });
  assert.equal(result.status, 200);
  assert.equal(result.body.granted.length, 12);
  assert.equal(result.body.updated.length, 0);
  assert.equal(result.body.capacity, 20);
  assert.equal(result.body.materialsError, null);
  assert.equal(result.body.pets.length, 12);
  const thor = result.body.pets.find((pet) => pet.templateId === 103408);
  assert.equal(thor.name, 'Thor');
  assert.equal(thor.grade, 160);
  assert.equal(thor.quality, 36);
  assert.equal(thor.fightingCapacity > 10000, true);
  assert.equal(thor.gear.length, 6);
  assert.ok(thor.gear.every((piece) => piece.strengthenGrade === 90));
  assert.equal(thor.artifacts.length, 4);
  assert.deepEqual(
    thor.artifacts.map((artifact) => artifact.templateId).sort((a, b) => a - b),
    [1209633, 1209638, 1209644, 1209649],
  );

  // The mutations survived saveAccount: a fresh read shows them.
  sylphsResponse = await fetch(sylphsUrl);
  summary = await sylphsResponse.json();
  assert.equal(summary.petCount, 12);
  assert.equal(summary.capacity, 20);
  assert.deepEqual(summary.missingTargets, []);

  result = await postSylphs({ action: 'grant-all' });
  assert.equal(result.status, 200);
  assert.equal(result.body.granted.length, 0);
  assert.equal(result.body.updated.length, 12);

  result = await postSylphs({ action: 'max-all' });
  assert.equal(result.status, 200);
  assert.equal(result.body.maxed.length, 0);
  assert.equal(result.body.alreadyMax.length, 12);

  result = await postSylphs({ action: 'explode' });
  assert.equal(result.status, 400);
});
