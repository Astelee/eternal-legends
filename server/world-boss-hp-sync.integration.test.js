'use strict';

// World Boss HP sync (U_C_SYNC_BOSS_HP, 4174) — Diego 2026-12-30 ~21:03 -03:
// he entered the waiting place and there was no boss HP bar (and no boss
// to see — the dragon stands far up-right in the fog from the entry node,
// so the bar is the only boss indicator from the spawn). Root cause: the
// server NEVER sent 4174, the only packet the client uses to populate the
// waiting-room boss model (curHp/totalHp, bossState, wound ranking,
// arriveWorldBoss). The 127 node list was fine (500302 is sent) and the
// 4381 timer load cannot hide the boss. The sync must arrive AFTER the
// client loads the boss map — __syncBossHpHandler ignores it while the
// client's current map is still the city — so it is sent on the scene
// report (5035 state 4), never in the entry burst, and again after every
// finished fight so the bar tracks the shared pool.
//
// The pool total is the Bloodfang hero's Live (3,000,000: one enemy hero,
// tempId 2002, no soldiers — proven by an entry probe), i.e. the same
// total the first fight creates, so the sync and the fight agree.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { registerAndLogin, TEST_PASSWORD } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function encryptPacket(input, key) {
  const output = Buffer.alloc(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (index === 0) output[index] = input[index] ^ key[0];
    else {
      const previous = output[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      output[index] = ((input[index] ^ key[index % 8]) + previous) & 0xff;
    }
  }
  return output;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      const previous = encrypted[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      plain[index] = (encrypted[index] - previous ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodeGamePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(calculateChecksum(packet), 4);
  return encryptPacket(packet, key);
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated server exited before health check');
    try { const response = await fetch(`${baseUrl}/health`); if (response.ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('isolated server did not become healthy');
}

// Dex's equipped set from the Dec 28 Railway backup (inventory-23.json):
// Transcendent Fire Wolf (Lv. 80 Legendary), all +160, plus the two
// finished artifacts. Attack sums to 45,580 before gems/passives.
const DEX_EQUIPMENT = [
  { templateId: 2019201, pos: 0 },
  { templateId: 2019203, pos: 1 },
  { templateId: 2019204, pos: 2 },
  { templateId: 2019206, pos: 3 },
  { templateId: 2019217, pos: 4 },
  { templateId: 2019227, pos: 5 },
  { templateId: 2019218, pos: 6 },
  { templateId: 2019228, pos: 7 },
  { templateId: 1170010, pos: 12 },
  { templateId: 1180010, pos: 13 },
];

async function startServer(t, label, fixedNow) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const clockPath = path.join(tempRoot, 'world-boss-manual-test-clock.cjs');
  fs.writeFileSync(clockPath, [
    'const NativeDate = Date;',
    `const fixedNow = NativeDate.parse('${fixedNow}');`,
    'global.Date = class TestDate extends NativeDate {',
    '  constructor(...args) { super(...(args.length ? args : [fixedNow])); }',
    '  static now() { return fixedNow; }',
    '};',
  ].join('\n'));
  const child = spawn(process.execPath, ['--require', clockPath,
    path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, adminBase, port, dataDir, databasePath, child };
}

class Client {
  constructor(name, port) {
    this.name = name;
    this.port = port;
    this.received = [];
    this.sock = null;
  }

  async connect(userId) {
    this.userId = userId;
    this.sock = new WebSocket(`ws://127.0.0.1:${this.port}/ws/game`);
    this.sock.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      this.sock.addEventListener('open', resolve, { once: true });
      this.sock.addEventListener('error', reject, { once: true });
    });
    this.rxKey = DEFAULT_KEY.slice();
    this.sock.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), this.rxKey);
        this.received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20), at: Date.now() });
      } catch {}
    });
    this.txKey = DEFAULT_KEY.slice();
    this.clientId = 17;
    this.send(20001, gameProto.player.LoginReqMsg, { playerId: userId, ekeys: DEFAULT_KEY });
    this.txKey = DEFAULT_KEY.slice();
    await this.waitFor('gateway login (3)', (packets) => packets.some((p) => p.code === 3));
  }

  disconnect() {
    try { this.sock.close(); } catch {}
    this.sock = null;
  }

  send(code, proto, payload) {
    this.sock.send(encodeGamePacket(code, this.clientId, Buffer.from(proto.encode(payload).finish()), this.txKey));
  }

  async waitFor(label, predicate, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(this.received)) return;
      await sleep(50);
    }
    throw new Error(`${this.name}: timeout waiting for ${label}; last codes: ${this.received.slice(-15).map((p) => p.code).join(',')}`);
  }

  count(code, from = 0) {
    return this.received.slice(from).filter((p) => p.code === code).length;
  }

  findSince(from, code) { return this.received.slice(from).find((p) => p.code === code); }
}

async function seedWorldBossArcher(baseUrl, databasePath, username) {
  const registration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: TEST_PASSWORD }),
  });
  assert.ok(registration.ok || registration.status === 409,
    `registration failed (${registration.status}): ${await registration.text()}`);
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const account = loginBody.account;
  assert.ok(account);
  const profile = await fetch(`${baseUrl}/api/profile`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${loginBody.token}`,
    },
    body: JSON.stringify({ job: 2, grade: 160 }),
  });
  assert.equal(profile.status, 200);
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.heroRage = 100;
    gameState.weary = 200;
    gameState.autoFightMode = 1;
    gameState.inventory = DEX_EQUIPMENT.map((entry, index) => ({
      id: 9000 + index,
      templateId: entry.templateId,
      count: 1,
      bagType: 4,
      objectId: account.userId,
      pos: entry.pos,
      strengthenGrade: 160,
    }));
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
  } finally {
    db.close();
  }
  return account.userId;
}

function globalChatTexts(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 83)
    .map((p) => gameProto.chat.ChatChannelMsg.decode(p.body))
    .filter((msg) => Number(msg.channel) === 10)
    .map((msg) => String(msg.encodeMsg || ''));
}

function nodeIds(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 127)
    .flatMap((p) => gameProto.campaign.CampaignNodeListMsg.decode(p.body).node)
    .map((node) => Number(node.nodeId));
}

async function adminGet(adminBase, pathSuffix) {
  const response = await fetch(`${adminBase}${pathSuffix}`);
  if (response.status !== 200) {
    throw new Error(`GET ${pathSuffix} failed (${response.status}): ${await response.text()}`);
  }
  return response.json();
}

async function adminPost(adminBase, pathSuffix, body) {
  const response = await fetch(`${adminBase}${pathSuffix}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status !== 200) {
    throw new Error(`POST ${pathSuffix} failed (${response.status}): ${await response.text()}`);
  }
  return response.json();
}

function hpSyncs(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 4174)
    .map((p) => gameProto.simple.WorldBossInfoMsg.decode(p.body));
}

function worldBossReports(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 4203)
    .map((p) => gameProto.campaign.WorldBossReportMsg.decode(p.body));
}

test('world boss hp sync: scene report in a manual opening sends a full-pool 4174, invincible while waiting', {
  timeout: 120000,
}, async (t) => {
  // 22:24 UTC: outside both windows; the manual opening is the only way in.
  const server = await startServer(t, 'wb-hp-sync-manual', '2026-12-03T22:24:00Z');
  const username = `wb-hp-sync-${Date.now()}`;
  const userId = await seedWorldBossArcher(server.baseUrl, server.databasePath, username);
  const client = new Client('world-boss-hp-sync', server.port);
  try {
    await client.connect(userId);
    const opened = await adminPost(server.adminBase, '/api/admin/world-boss/open',
      { bossId: 5003, durationMinutes: 60 });
    assert.equal(opened.ok, true);
    assert.equal(opened.campaignId, 5003);

    // Enter: the waiting place carries the boss node, and NO 4174 yet —
    // the client has not loaded the boss map, so an entry-time sync
    // would be dropped by __syncBossHpHandler's map guard.
    const enterAt = client.received.length;
    client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5003 });
    await client.waitFor('world boss node list (127)',
      () => nodeIds(client, enterAt).length > 0, 20000);
    assert.ok(nodeIds(client, enterAt).includes(500302),
      'boss node 500302 in the waiting place');
    await sleep(2000);
    assert.equal(client.count(4174, enterAt), 0,
      'entry sends no HP sync (4174) — the client has not loaded the map yet');

    // The client reports the boss-map scene (5035 state 4): now the sync
    // arrives, with the shared pool full and the boss invincible (the
    // attack releases 5 minutes after the manual opening).
    const sceneAt = client.received.length;
    client.send(5035, gameProto.player.LoginStateMsg, { playerId: userId, state: 4 });
    await client.waitFor('world boss hp sync (4174)',
      () => hpSyncs(client, sceneAt).length > 0, 20000);
    const sync = hpSyncs(client, sceneAt)[0];
    assert.equal(Number(sync.campaignId), 5003);
    assert.equal(Number(sync.totalHp), 3000000,
      'pool total is the Bloodfang hero Live (3,000,000)');
    assert.equal(Number(sync.curHp), 3000000, 'pool is full in a fresh opening');
    assert.equal(Number(sync.bossState), 0, 'invincible while the 5-minute wait runs');
    assert.equal(Number(sync.myWound), 0, 'no damage dealt yet');
    assert.equal(Number(sync.grades), 6, 'boss hero grade from Heros 2002,6');
    assert.equal(Number(sync.totalNum), 0, 'no damage dealers yet');
    assert.deepEqual([...(sync.woundInfo || [])], [], 'empty wound ranking in a fresh opening');
    assert.equal(client.count(134, sceneAt), 0,
      'scene-state report (5035 state 4) sends no orphan recovery (134)');
  } finally {
    client.disconnect();
  }
});

test('world boss hp sync: scheduled opening sends a released 4174, and a fight drops the pool', {
  timeout: 180000,
}, async (t) => {
  // 11:45 Brasília (14:45 UTC): inside the morning window (11:30-12:35,
  // 65 minutes); the attack released at 11:35, so the boss is vulnerable.
  const server = await startServer(t, 'wb-hp-sync-fight', '2026-12-03T14:45:00Z');
  const username = `wb-hp-fight-${Date.now()}`;
  const userId = await seedWorldBossArcher(server.baseUrl, server.databasePath, username);
  const client = new Client('world-boss-hp-fight', server.port);
  try {
    await client.connect(userId);
    const enterAt = client.received.length;
    client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
    await client.waitFor('world boss node list (127)',
      () => nodeIds(client, enterAt).length > 0, 20000);
    assert.ok(nodeIds(client, enterAt).includes(500102),
      'boss node 500102 in the waiting place');
    const sceneAt = client.received.length;
    client.send(5035, gameProto.player.LoginStateMsg, { playerId: userId, state: 4 });
    await client.waitFor('world boss hp sync (4174)',
      () => hpSyncs(client, sceneAt).length > 0, 20000);
    const sync = hpSyncs(client, sceneAt)[0];
    assert.equal(Number(sync.campaignId), 5001);
    assert.equal(Number(sync.totalHp), 3000000);
    assert.equal(Number(sync.curHp), 3000000, 'pool is full before any fight');
    assert.equal(Number(sync.bossState), 1, 'vulnerable once the attack is released');

    // Attack by clicking the boss node: the finished fight deals damage
    // to the shared pool, and everyone in the map gets a fresh 4174
    // with the lowered HP and this player's wound.
    client.send(8255, gameProto.campaign.CampaignNodeMsg, { campDataId: 500102 });
    await client.waitFor('world boss battle starts on node click (157)',
      () => client.findSince(enterAt, 157), 20000);
    const prepare = gameProto.battle.BattlePrepareMsg
      .decode(client.findSince(enterAt, 157).body);
    assert.ok(prepare.battleId, 'BattlePrepareMsg carries a battleId');
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    const reportsBefore = worldBossReports(client).length;
    await client.waitFor('world boss report (4203)',
      () => worldBossReports(client).length > reportsBefore, 90000);
    const report = worldBossReports(client)[worldBossReports(client).length - 1];
    assert.ok(Number(report.totalWound) > 0, 'the fight dealt damage');
    const afterFightAt = client.received.length;
    await client.waitFor('world boss hp sync after the fight (4174)',
      () => hpSyncs(client, afterFightAt).length > 0
        || hpSyncs(client, sceneAt).some((s) => Number(s.curHp) < 3000000), 30000);
    const after = hpSyncs(client, sceneAt)
      .find((s) => Number(s.curHp) < 3000000);
    assert.ok(after, 'a 4174 after the fight shows the lowered pool');
    assert.equal(Number(after.campaignId), 5001);
    assert.equal(Number(after.totalHp), 3000000, 'pool total is unchanged by damage');
    assert.ok(Number(after.curHp) < 3000000, `pool dropped: ${Number(after.curHp)}`);
    assert.equal(Number(after.curHp), 3000000 - Number(report.totalWound),
      'pool HP is the total minus this player damage');
    assert.equal(Number(after.myWound), Number(report.totalWound),
      'myWound is this player damage in the opening');
    assert.equal(Number(after.totalNum), 1, 'one damage dealer');
    assert.equal((after.woundInfo || []).length, 1, 'one wound entry');
    assert.equal(Number(after.woundInfo[0].userId), userId);
    assert.equal(Number(after.woundInfo[0].wound), Number(report.totalWound));
  } finally {
    client.disconnect();
  }
});
