'use strict';

// World Boss manual open (admin on-demand, Diego's request,
// 2026-12-30 ~19:24 -03): the boss only opens on its fixed schedule, so
// testing the entry flow outside a window was impossible without waiting
// for the next one. POST /api/admin/world-boss/open must open the boss
// right now — outside the window — and the opening must behave exactly
// like a scheduled one: the state packet shows it open, entering lands
// in the waiting place and leaves the player there (no auto-path, no
// fight started by the server), the attack countdown runs from the admin
// call, and closing it returns the schedule to normal.
//
// The server clock is mocked to 2026-12-04T02:00:00Z (23:00 Brasília
// Dec 3): outside both windows (morning ended 12:35, evening ended
// 22:05 Brasília). Battle delays are sped up via env so the hero's
// fights finish in seconds.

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

test('world boss manual open: admin opens the night boss outside the window, entry lands in the waiting place, close returns the schedule to normal', {
  timeout: 180000,
}, async (t) => {
  // 23:00 Brasília Dec 3 (02:00 UTC Dec 4): outside both windows
  // (morning ended 12:35, evening 22:05 Brasília).
  const fixedNowMs = Date.parse('2026-12-04T02:00:00Z');
  const server = await startServer(t, 'world-boss-manual', '2026-12-04T02:00:00Z');
  const username = `world-boss-manual-${Date.now()}`;
  const userId = await seedWorldBossArcher(server.baseUrl, server.databasePath, username);

  // Before opening: both bosses are closed on the schedule.
  let status = await adminGet(server.adminBase, '/api/admin/world-boss');
  assert.equal(status.ok, true);
  const before = Object.fromEntries(status.bosses.map((boss) => [boss.campaignId, boss]));
  assert.equal(before[5001].state, 2, 'morning boss is after its window');
  assert.equal(before[5003].state, 2, 'evening boss is after its window');
  assert.equal(before[5001].manual, null);
  assert.equal(before[5003].manual, null);
  assert.equal(before[5003].scheduledState, 'after');

  const client = new Client('world-boss-manual', server.port);
  try {
    await client.connect(userId);

    // Open the night boss on demand (POST). The countdown starts at the
    // admin call: the attack releases 5 minutes later (23:05 Brasília).
    const opened = await adminPost(server.adminBase, '/api/admin/world-boss/open',
      { bossId: 5003, durationMinutes: 60 });
    assert.equal(opened.ok, true);
    assert.equal(opened.opened, true);
    assert.equal(opened.campaignId, 5003);
    assert.equal(opened.state, 0, 'the boss reads as open right after the admin call');
    assert.equal(opened.scheduledState, 'after', 'the schedule itself still says after');
    assert.equal(opened.scheduleUnchanged, true);
    assert.ok(opened.manual, 'the manual opening is in the response');
    assert.equal(opened.manual.openAtMs, fixedNowMs);
    assert.equal(opened.manual.stopAtMs, fixedNowMs + 3600000);
    assert.equal(opened.manual.attackUnlockAtMs, fixedNowMs + 300000);
    assert.equal(opened.manual.secondsToAttackUnlock, 300);
    assert.equal(opened.attackUnlockAt, new Date(fixedNowMs + 300000).toISOString());
    assert.equal(opened.closesAt, new Date(fixedNowMs + 3600000).toISOString());

    // The state packet (8271) shows the night boss open.
    const stateAt = client.received.length;
    client.send(8271, gameProto.player.LoginReqMsg, { playerId: userId });
    await client.waitFor('world boss state (4182)',
      () => client.findSince(stateAt, 4182), 20000);
    const statePacket = gameProto.campaign.WorldBossStateMsg
      .decode(client.findSince(stateAt, 4182).body);
    const night = statePacket.worldBossInfo.find((entry) => Number(entry.campaignId) === 5003);
    assert.ok(night, 'state packet lists the night boss');
    assert.equal(Number(night.state), 0, 'night boss state is open (0)');

    // The schedule announcement fires on the 30 s ticker: the "abriu"
    // warning must arrive on the open chat, naming the boss.
    await client.waitFor('world boss opened announcement on the global chat',
      () => globalChatTexts(client).some((text) => /abriu/.test(text)), 45000);
    assert.ok(globalChatTexts(client).some((text) => /Presa Sanguínea/.test(text)),
      'the opened announcement names the boss');

    // Enter the boss: the waiting place is the boss map itself, and the
    // player STAYS there — no auto-path (129), no fight started by the
    // server (157) — even though the manual opening is live. The attack
    // is not released yet (frozen clock: 5 minutes to go), so the entry
    // tells the player to wait in the waiting place.
    const enterAt = client.received.length;
    client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5003 });
    await client.waitFor('world boss node list (127)',
      () => nodeIds(client, enterAt).length > 0, 20000);
    const nodes = nodeIds(client, enterAt);
    // Entry sends a fresh info-load (WorldBossInfoLoadMsg) FIRST — before
    // the scene handoff — with the window remaining from the manual
    // opening (60 min at the frozen clock), so the waiting-room timer
    // counts down from it instead of reading 00:00:00 (Diego 2026-12-30:
    // the timer was zeroed from the start because it was computed from
    // the scheduled StopTime, already past, or from a load asked before
    // the opening). The load MUST arrive on 4381 (U_C_WORLDBOSS_LOAD):
    // that is the opcode the client dispatches to __worldBossLoadHandler
    // — a 4171 alone never reaches the handler.
    const entryPackets = client.received.slice(enterAt);
    const infoLoad = entryPackets.find((p) => p.code === 4381);
    assert.ok(infoLoad, 'entry sends a fresh WorldBossInfoLoadMsg on 4381 (U_C_WORLDBOSS_LOAD)');
    const info = gameProto.campaign.WorldBossInfoLoadMsg.decode(infoLoad.body);
    assert.equal(Number(info.campaignId), 5003);
    assert.equal(Number(info.leftTime), 3600,
      'the 4381 leftTime is the manual window remaining (60 min)');
    assert.ok(entryPackets.indexOf(infoLoad) < entryPackets.findIndex((p) => p.code === 127),
      'the fresh 4381 arrives before the node list (127)');
    assert.ok(entryPackets.some((p) => p.code === 4171),
      'entry still sends the historical 4171 as well');
    // Night boss nodes: 500301 entry, 500302 the boss (BattleType 12,
    // Heros 2002,6) — the 5001 campaign uses 500101/500102 instead.
    assert.ok(nodes.includes(500301), `entry node 500301 in the waiting place: ${nodes.join(',')}`);
    assert.ok(nodes.includes(500302), `boss node 500302 in the waiting place: ${nodes.join(',')}`);
    await sleep(2500);
    assert.equal(client.count(129, enterAt), 0, 'entry sends no auto-path (129) to the boss node');
    assert.equal(client.count(157, enterAt), 0, 'entry starts no fight by itself (157)');
    const entryChats = client.received.slice(enterAt).filter((p) => p.code === 111)
      .map((p) => gameProto.chat.ChatChannelMsg.decode(p.body).encodeMsg || '');
    assert.ok(entryChats.some((text) => /liberado em 5 minutos/.test(text)),
      `entry tells the player the attack releases in 5 minutes: ${entryChats.join(' | ')}`);
    // Reporting the map scene (5035 state 4) must not bounce the player
    // out of the waiting place.
    const sceneAt = client.received.length;
    client.send(5035, gameProto.player.LoginStateMsg, { playerId: userId, state: 4 });
    await sleep(2000);
    assert.equal(client.count(134, sceneAt), 0,
      'scene-state report (5035 state 4) sends no orphan recovery (134)');

    // The GET alias opens a boss too (so it can be opened from a browser
    // link): open the morning boss, then close it again.
    const openedByGet = await adminGet(server.adminBase,
      '/api/admin/world-boss/open?bossId=5001&durationMinutes=30');
    assert.equal(openedByGet.ok, true);
    assert.equal(openedByGet.campaignId, 5001);
    assert.equal(openedByGet.state, 0);
    assert.equal(openedByGet.manual.durationMinutes, 30);
    const closedMorning = await adminPost(server.adminBase, '/api/admin/world-boss/close',
      { bossId: 5001 });
    assert.equal(closedMorning.ok, true);
    assert.equal(closedMorning.closed, true);
    assert.equal(closedMorning.state, 2, 'the morning boss is after its window again');

    // Invalid boss ids are rejected, not opened.
    const badBoss = await fetch(`${server.adminBase}/api/admin/world-boss/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bossId: 5002 }),
    });
    assert.equal(badBoss.status, 400);

    // Close the night boss: the schedule takes over again — state 2,
    // no manual opening — and the morning boss was never touched.
    const closed = await adminPost(server.adminBase, '/api/admin/world-boss/close',
      { bossId: 5003 });
    assert.equal(closed.ok, true);
    assert.equal(closed.closed, true);
    assert.equal(closed.state, 2);
    assert.equal(closed.manual, null);
    status = await adminGet(server.adminBase, '/api/admin/world-boss');
    const after = Object.fromEntries(status.bosses.map((boss) => [boss.campaignId, boss]));
    assert.equal(after[5001].state, 2);
    assert.equal(after[5003].state, 2);
    assert.equal(after[5001].manual, null);
    assert.equal(after[5003].manual, null);
    assert.equal(after[5003].scheduledState, 'after');
  } finally {
    client.disconnect();
  }
});
