'use strict';

// King Tower (Torre dos Reis) end-to-end: enter Easy, see exactly one boss
// NPC (the 5 stacked floors are the reported bug), fight the floor-1 bot
// defender, win the Shadow Soul reward, claim it (daily reward is spent on
// claim, not on the roll), and see floor 2 unlock. Also covers the
// difficulty gate: Normal needs Easy cleared first.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const fs = require('node:fs');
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
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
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

async function startServer(t, label) {
  const tempRoot = createTestWorkspace(t, label);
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
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, databasePath, child };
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

  findSince(from, code) { return this.received.slice(from).find((p) => p.code === code); }
}

async function seedKingTowerArcher(baseUrl, databasePath, username) {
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

function nodeIds(packets) {
  return packets.filter((packet) => packet.code === 127)
    .flatMap((packet) => gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node)
    .map((node) => Number(node.nodeId));
}

test('King Tower Easy: one visible floor, bot defender battle, Shadow Soul reward', { timeout: 240000 }, async (t) => {
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-easy');
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-${Date.now()}`);
  const client = new Client('king-tower', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  // Difficulty gate: Normal is locked until Easy is cleared.
  let mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8202 });
  await client.waitFor('Normal entry rejection (126)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 126));
  const gateMessage = gameProto.campaign.CampaignNotifyMsg.decode(
    client.findSince(mark, 126).body,
  );
  assert.match(String(gateMessage.body || ''), /Clear Tower of Kings \(Easy\) first\./);

  // Enter Easy: preload, then enter. Only the entry node and floor 1 are
  // visible — the other 4 floors share the same position and must stay
  // hidden until their turn (this is the reported stacked-NPC bug).
  mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));
  await client.waitFor('tower info (4900)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 4900));
  const entryNodes = nodeIds(client.received.slice(mark));
  assert.deepEqual([...new Set(entryNodes)].sort((a, b) => a - b), [820001, 820002],
    'only the entry node and floor 1 are visible on entry');
  const entryInfo = gameProto.campaign.KingTowerInfoMsg.decode(
    client.findSince(mark, 4900).body,
  );
  assert.equal(Number(entryInfo.campaignId), 8200);
  assert.equal(Number(entryInfo.currentStep), 1);
  assert.equal(Number(entryInfo.enterCount), 1);
  assert.equal(Number(entryInfo.currentIndex), 0);
  assert.equal(Number(entryInfo.maxIndex), 0);
  assert.equal(Number(entryInfo.rewardCount), 0);

  const fightFloor = async (nodeId, expected) => {
    const before = client.received.length;
    client.send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 8200,
      armyId: userId,
      routes: [{ x: 1589, y: 669 }],
      userId: [userId],
      serverName: 'Local Realm',
    });
    await sleep(5000);
    if (!client.received.slice(before).some((packet) => packet.code === 157)) {
      client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
    }
    await client.waitFor(`floor ${nodeId} battle start (157)`, (packets) => packets.slice(before)
      .some((packet) => packet.code === 157));
    const prepare = gameProto.battle.BattlePrepareMsg.decode(
      client.findSince(before, 157).body,
    );
    assert.equal(Number(prepare.battleType), 290, 'King Tower battle type');
    assert.equal(Number(prepare.mapTempId), 8200);
    const enemy = (prepare.heros || []).find((hero) => Number(hero.side) === 2);
    assert.ok(enemy, 'defender hero is in the battle payload');
    assert.equal(String(enemy.nickName), "Shadow-King's Soul");
    assert.equal(Number(enemy.type), 1, 'defender renders as a player hero');
    assert.equal(Number(enemy.grade), expected.grade);
    assert.equal(Number(enemy.hp), expected.live);
    assert.equal(Number(enemy.maxHp), expected.live);
    client.send(10020, gameProto.battle.AttackModeMsg, {
      battleId: prepare.battleId,
      armyId: userId,
      serverName: 'Local Realm',
      mode: 1,
    });
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await client.waitFor(`floor ${nodeId} battle report (4103)`, (packets) => packets.slice(before)
      .some((packet) => packet.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)));
    const report = gameProto.battle.BattleReportMsg.decode(
      client.received.slice(before).find((packet) => packet.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)).body,
    );
    assert.equal(Number(report.battleResult), 1, `floor ${nodeId} is winnable`);
    const souls = (report.baseItem || []).find((item) => Number(item.templateId) === 2131001);
    assert.ok(souls, 'Shadow Souls are in the victory loot');
    assert.equal(Number(souls.count), 3, 'Easy pays 3 Shadow Souls per floor');
    // The 4900 info packet follows the report in the same finish flow, so
    // it is captured in this window too (never after a later mark).
    await client.waitFor(`floor ${nodeId} tower info (4900)`, (packets) => packets.slice(before)
      .some((packet) => packet.code === 4900));
    const info = gameProto.campaign.KingTowerInfoMsg.decode(
      client.findSince(before, 4900).body,
    );
    return { report, info, before };
  };

  // Floor 1: the weakest Easy bot (OrderId 12, Mage, 117,516 HP).
  const floorOne = await fightFloor(820002, { grade: 72, live: 117516 });
  const floorOneReport = floorOne.report;
  assert.ok(String(floorOneReport.signId || '').length > 0, 'loot has a claim signId');
  assert.equal(Number(floorOne.info.currentIndex), 1);
  assert.equal(Number(floorOne.info.maxIndex), 1);
  assert.equal(Number(floorOne.info.rewardCount), 3);
  const afterFloorOneNodes = nodeIds(client.received.slice(floorOne.before));
  assert.ok(afterFloorOneNodes.includes(820003), 'floor 2 unlocks after floor 1');
  assert.ok(!afterFloorOneNodes.includes(820002), 'floor 1 disappears after its clear');
  // No auto-path target after a tower floor: the next floor shares the same
  // position, so auto-path would chain the next battle instantly.
  assert.ok(!client.received.slice(floorOne.before).some((packet) => packet.code === 129),
    'no auto-path target is sent after a King Tower floor clear');

  // Claim the floor-1 loot: the daily reward is spent on claim, and the
  // Shadow Souls land in the bag.
  client.send(5129, gameProto.campaign.CampaignReqMsg, {
    paraString1: String(floorOneReport.signId),
    paraInt1: 0,
  });
  await sleep(1000);
  const claimDb = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = claimDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    assert.equal(Number(gameState.kingTower && gameState.kingTower.rewarded
      && gameState.kingTower.rewarded['8200:1']), 3, 'floor 1 reward is recorded on claim');
    const soulsInBag = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
      .filter((entry) => Number(entry.templateId) === 2131001)
      .reduce((total, entry) => total + Math.max(0, Number(entry.count) || 0), 0);
    assert.equal(soulsInBag, 3, '3 Shadow Souls are in the bag after the claim');
  } finally {
    claimDb.close();
  }

  // Floor 2: the weakest Easy bot again (floors 1-2 share the trio's
  // weakest defender; the difficulty steps up on floors 3 and 5). Same
  // DropId, another 3 Shadow Souls — the daily limit is per floor.
  const floorTwo = await fightFloor(820003, { grade: 72, live: 117516 });
  assert.ok((floorTwo.report.baseItem || []).some((item) => Number(item.templateId) === 2131001
    && Number(item.count) === 3), 'floor 2 pays 3 Shadow Souls too');
  assert.equal(Number(floorTwo.info.currentIndex), 2);
  assert.equal(Number(floorTwo.info.rewardCount), 3);
});
