'use strict';

// King Tower (Torre dos Reis) end-to-end: enter Easy, see exactly one boss
// NPC (the 5 stacked floors are the reported bug) standing at the room
// entrance, reach it and get the challenge confirmation dialog (no fight
// starts on arrival), confirm and fight the floor-1 bot TRIO (3 defenders,
// one of each class, at once, in formation: Warrior front-center, Archer
// and Mage at the back ends), win the Shadow Soul reward straight to the
// bag (one chest per floor, no chest on the ground), respawn at the room
// entrance after the floor, and see floor 2 unlock.
// Also covers the difficulty gate (Normal needs Easy cleared first), the
// "sem ganhos" (no-gains) run: a fresh entry after the day's reward attempt
// is used clears floors but pays no reward, the decline path (Cancel opens
// no fight and the dialog stays quiet briefly), and the room pull (a second
// player standing in the same tower room is pulled into the fight when the
// first player confirms).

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

async function seedKingTowerArcher(baseUrl, databasePath, username, extraGameState = {}) {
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
    Object.assign(gameState, extraGameState);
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

function nodePayloads(packets) {
  return packets.filter((packet) => packet.code === 127)
    .flatMap((packet) => gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node);
}

// Reach a tower floor's NPC and confirm its challenge dialog. No fight
// starts on arrival: the server first sends the CampaignConfirmMsg (5033,
// type 0, "Aventureiro destemido!...") and only the player's Confirm
// (5033, paraBool1=true) starts the battle. Returns the decoded
// BattlePrepareMsg (157) of the confirmed fight.
async function confirmAndStartFloor(client, userId, nodeId, before) {
  // Walk to the room entrance, where the boss NPC stands.
  client.send(5124, gameProto.worldmap.PosMoveMsg, {
    mapId: 8200,
    armyId: userId,
    routes: [{ x: 1169, y: 1051 }],
    userId: [userId],
    serverName: 'Local Realm',
  });
  await sleep(5000);
  if (!client.received.slice(before).some((packet) => packet.code === 5033)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`floor ${nodeId} challenge dialog (5033)`, (packets) => packets.slice(before)
    .some((packet) => packet.code === 5033));
  const dialog = gameProto.campaign.CampaignConfirmMsg.decode(
    client.findSince(before, 5033).body,
  );
  assert.equal(String(dialog.title), 'Torre dos Reis');
  assert.match(String(dialog.body || ''), /Aventureiro destemido! Bem-vindo à Torre dos Reis/);
  assert.equal(Number(dialog.type), 0, 'type 0 opens the bundled confirmation dialog');
  assert.equal(Number(dialog.mapId), 8200);
  assert.equal(Number(dialog.nodeId), nodeId);
  assert.ok(!client.received.slice(before).some((packet) => packet.code === 157),
    'no fight starts on arrival — only the confirmation dialog');
  client.send(5033, gameProto.campaign.CampaignReqMsg, {
    paraInt1: 8200,
    paraInt2: nodeId,
    paraBool1: true,
  });
  await client.waitFor(`floor ${nodeId} battle start (157)`, (packets) => packets.slice(before)
    .some((packet) => packet.code === 157));
  return gameProto.battle.BattlePrepareMsg.decode(
    client.findSince(before, 157).body,
  );
}

// Packet 129 (CampaignNodeSuccMsg) is both the auto-path target (nodeId =
// the node to walk to) and the auto-path CLEAR (nodeId = 0). Only a
// nonzero nodeId chains the next fight; the clear is what we want after a
// tower floor (it stops the client walking back into the NPC).
function hasAutoPathTarget(packets) {
  return packets.filter((packet) => packet.code === 129).some((packet) => {
    try {
      return Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId) !== 0;
    } catch { return true; }
  });
}

function hasAutoPathClear(packets) {
  return packets.filter((packet) => packet.code === 129).some((packet) => {
    try {
      return Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId) === 0;
    } catch { return false; }
  });
}

test('King Tower Easy: one visible floor, bot trio battle, reward straight to the bag', { timeout: 240000 }, async (t) => {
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
  // enterCount is the REMAINING reward attempts (the client's kingCount,
  // maxKingCount = 1): 0 after the day's rewarded entry was just made.
  assert.equal(Number(entryInfo.enterCount), 0);
  assert.equal(Number(entryInfo.currentIndex), 0);
  assert.equal(Number(entryInfo.maxIndex), 0);
  assert.equal(Number(entryInfo.rewardCount), 0);

  // The boss NPC stands at the room entrance (1169,1051), where the player
  // spawns — the shipped raw nodes sit at 1589,669, ~570 units away, so
  // the player used to respawn at the entrance with no NPC in sight.
  const entryPayloads = nodePayloads(client.received.slice(mark));
  const floor1Node = entryPayloads.find((node) => Number(node.nodeId) === 820002);
  assert.ok(floor1Node, 'floor 1 node is in the node list');
  assert.equal(Number(floor1Node.fixX), 1169, 'floor 1 NPC stands at the room entrance');
  assert.equal(Number(floor1Node.fixY), 1051, 'floor 1 NPC stands at the room entrance');
  assert.equal(Number(floor1Node.posX), 58, 'floor 1 NPC is at the room-entrance grid cell');
  assert.equal(Number(floor1Node.posY), 52, 'floor 1 NPC is at the room-entrance grid cell');

  // The Easy trio, weakest first: Mage (OrderId 12), Archer (OrderId 11),
  // Warrior (OrderId 10) — one of each class, all fighting at once.
  const EASY_TRIO = [
    { job: 3, grade: 72, live: 117516 },
    { job: 2, grade: 72, live: 95642 },
    { job: 1, grade: 77, live: 94730 },
  ];

  const fightFloor = async (nodeId, expectedTrio, { expectReward = true } = {}) => {
    const before = client.received.length;
    // Reaching the NPC opens the challenge confirmation; only the player's
    // Confirm starts the fight.
    const prepare = await confirmAndStartFloor(client, userId, nodeId, before);
    assert.equal(Number(prepare.battleType), 290, 'King Tower battle type');
    assert.equal(Number(prepare.mapTempId), 8200);
    // The whole trio fights at once: 3 side-2 heroes, one of each class.
    const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
    assert.equal(enemies.length, 3, 'three defenders fight at once');
    // Trio formation: 1 in front in the center (position 4), 2 behind, one
    // at each end (positions 3 and 9) — Warrior front-center, Archer and
    // Mage at the back ends.
    assert.deepEqual(enemies.map((hero) => Number(hero.pos)), [4, 3, 9],
      'trio formation: Warrior front-center, Archer and Mage at the back ends');
    assert.deepEqual(enemies.map((hero) => Number(hero.job)), [1, 2, 3],
      'Warrior takes the front-center slot, Archer and Mage the back ends');
    const byJob = new Map(enemies.map((hero) => [Number(hero.job), hero]));
    assert.deepEqual([...byJob.keys()].sort(), [1, 2, 3], 'one of each class');
    for (const expected of expectedTrio) {
      const enemy = byJob.get(expected.job);
      assert.ok(enemy, `a job-${expected.job} defender is in the battle payload`);
      assert.equal(String(enemy.nickName), "Shadow-King's Soul");
      assert.equal(Number(enemy.type), 1, 'defender renders as a player hero');
      assert.equal(Number(enemy.grade), expected.grade);
      assert.equal(Number(enemy.hp), expected.live);
      assert.equal(Number(enemy.maxHp), expected.live);
      // Suite + Cosmos reach the fight (audit, 2026-12-30): the defender's
      // skillId carries the default attack, the five SuiteSkills and the
      // Cosmos DefaultSkills — before the fix it carried only the default
      // attack, so the bots fought with no set bonuses and no Cosmos.
      // Easy trio (Orders 10-12) all share suite 1082|1084|1142|1242|4010;
      // stars: Warrior 81102+81402, Archer 81102+81402, Mage 80502+81102.
      const expectedSkillIds = {
        1: [10000, 1082, 1084, 1142, 1242, 4010, 81102, 81402],
        2: [20000, 1082, 1084, 1142, 1242, 4010, 81102, 81402],
        3: [30000, 1082, 1084, 1142, 1242, 4010, 80502, 81102],
      }[expected.job];
      assert.deepEqual((enemy.skillId || []).map(Number), expectedSkillIds,
        `job-${expected.job} defender carries suite + Cosmos skills`);
      // The seeded suite passives show as buff icons on the defender's HP
      // bar: 1082 (DMG Dealt +500) and 1242 (Chance of Taking Crit -10%),
      // plus the rage trio (audit Fase 1): 1084 (AT6 +10 rage/action),
      // 1142 (AT11 -50% next skill) and 71310 (AT23 +10 initial rage,
      // the buffer of suite skill 4010). The rage statuses used to seed
      // with no client buffer — battlePassiveSkillEffects dropped those
      // types and only the kingTowerBotRageStatuses workaround carried
      // them — now the generic seeding carries them like every other
      // permanent aura. The Cosmos DefaultSkills get no icon by the
      // hero-Cosmos convention (the client would render value x level
      // wrong).
      assert.deepEqual((enemy.buffers || []).map((buffer) => Number(buffer.templateId)).sort((a, b) => a - b),
        [1082, 1084, 1142, 1242, 71310], `job-${expected.job} defender shows the suite buff icons`);
    }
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
    if (expectReward) {
      // The reward goes straight to the bag: no loot in the report and no
      // claim signId (no chest on the ground to click).
      assert.equal((report.baseItem || []).length, 0, 'loot is granted to the bag, not the report');
      assert.ok(!String(report.signId || '').length, 'no claim signId: nothing to claim');
    } else {
      assert.equal((report.baseItem || []).length, 0, 'no-gains run rolls no loot');
      assert.ok(!String(report.signId || '').length, 'no-gains run has no claim signId');
    }
    // The 4900 info packet follows the report in the same finish flow, so
    // it is captured in this window too (never after a later mark).
    await client.waitFor(`floor ${nodeId} tower info (4900)`, (packets) => packets.slice(before)
      .some((packet) => packet.code === 4900));
    const info = gameProto.campaign.KingTowerInfoMsg.decode(
      client.findSince(before, 4900).body,
    );
    if (expectReward) assert.equal(Number(info.rewardCount), 3);
    else assert.equal(Number(info.rewardCount), 0, 'no-gains run shows no reward');
    return { report, info, before };
  };

  const soulsInBag = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
      const gameState = JSON.parse(row.game_state || '{}');
      const souls = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
        .filter((entry) => Number(entry.templateId) === 2131001)
        .reduce((total, entry) => total + Math.max(0, Number(entry.count) || 0), 0);
      return { souls, kingTower: gameState.kingTower || {} };
    } finally {
      db.close();
    }
  };

  // Floor 1: the whole Easy trio at once.
  const floorOne = await fightFloor(820002, EASY_TRIO);
  assert.equal(Number(floorOne.info.currentIndex), 1);
  assert.equal(Number(floorOne.info.maxIndex), 1);
  assert.equal(Number(floorOne.info.rewardCount), 3);
  const afterFloorOneNodes = nodeIds(client.received.slice(floorOne.before));
  assert.ok(afterFloorOneNodes.includes(820003), 'floor 2 unlocks after floor 1');
  assert.ok(!afterFloorOneNodes.includes(820002), 'floor 1 disappears after its clear');
  // No auto-path target after a tower floor: the next floor shares the same
  // position, so a nonzero target would chain the next battle instantly.
  // A 129 with nodeId 0 is the auto-path CLEAR, which is what stops the
  // client walking back into the NPC.
  assert.ok(!hasAutoPathTarget(client.received.slice(floorOne.before)),
    'no auto-path target is sent after a King Tower floor clear');
  assert.ok(hasAutoPathClear(client.received.slice(floorOne.before)),
    'the stale auto-path target is cleared after a King Tower floor clear');

  // The floor-1 reward is already in the bag (one chest per floor, straight
  // to the bag) and the floor is marked rewarded at grant time — no claim
  // step, no chest on the ground.
  await sleep(1000);
  const afterFloorOne = soulsInBag();
  assert.equal(afterFloorOne.souls, 3, '3 Shadow Souls are in the bag right after the victory');
  assert.equal(Number(afterFloorOne.kingTower.rewarded
    && afterFloorOne.kingTower.rewarded['8200:1']), 3, 'floor 1 reward is recorded at grant time');

  // After the battle the character respawns at the room entrance (the
  // shared scene's entry node, 1169,1051) instead of staying on top of
  // the NPC: send a position sync and the server snaps the avatar there
  // with a 4185 PosMoveMsg — and no auto-path target follows it.
  const respawnMark = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, {
    mapId: 8200,
    armyId: userId,
    routes: [{ x: 1589, y: 669 }],
    userId: [userId],
    serverName: 'Local Realm',
  });
  await client.waitFor('room-entrance respawn (4185)', (packets) => packets.slice(respawnMark)
    .some((packet) => packet.code === 4185));
  const respawn = gameProto.worldmap.PosMoveMsg.decode(
    client.findSince(respawnMark, 4185).body,
  );
  assert.equal(Number(respawn.mapId), 8200);
  assert.deepEqual((respawn.routes || []).map((point) => ({
    x: Number(point.x), y: Number(point.y),
  })), [{ x: 1169, y: 1051 }], 'character respawns at the room entrance');
  assert.ok(!hasAutoPathTarget(client.received.slice(respawnMark)),
    'no auto-path target follows the room-entrance respawn');

  // Floor 2: the same trio again (every floor fights the whole trio).
  // Same DropId, another 3 Shadow Souls — the daily limit is per floor.
  const floorTwo = await fightFloor(820003, EASY_TRIO);
  assert.equal(Number(floorTwo.info.currentIndex), 2);
  assert.equal(Number(floorTwo.info.rewardCount), 3);
  await sleep(1000);
  const afterFloorTwo = soulsInBag();
  assert.equal(afterFloorTwo.souls, 6, '6 Shadow Souls are in the bag after two floors');
  assert.equal(Number(afterFloorTwo.kingTower.rewarded
    && afterFloorTwo.kingTower.rewarded['8200:2']), 3, 'floor 2 reward is recorded at grant time');
});

test('King Tower Easy: a "sem ganhos" run clears floors but pays no reward', { timeout: 240000 }, async (t) => {
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-no-gains');
  // This account already used today's rewarded Easy entry (1 entry recorded
  // today), so the fresh entry below starts a "sem ganhos" run.
  const today = new Date().toISOString().slice(0, 10);
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-nogains-${Date.now()}`, {
    kingTower: {
      day: today,
      entries: { 8200: 1 },
      rewarded: {},
      maxFloor: {},
      noGains: {},
    },
  });
  const client = new Client('king-tower-no-gains', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));
  await client.waitFor('tower info (4900)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 4900));
  const entryInfo = gameProto.campaign.KingTowerInfoMsg.decode(
    client.findSince(mark, 4900).body,
  );
  assert.equal(Number(entryInfo.campaignId), 8200);
  assert.equal(Number(entryInfo.enterCount), 0, 'no reward attempts remain today');

  // Floor 1 in the no-gains run: the trio still fights, the floor still
  // clears and floor 2 still unlocks — but no loot is rolled and no
  // Shadow Souls reach the bag. The challenge confirmation still gates
  // the fight.
  const before = client.received.length;
  const prepare = await confirmAndStartFloor(client, userId, 820002, before);
  const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
  assert.equal(enemies.length, 3, 'the trio still fights in a no-gains run');
  assert.deepEqual(enemies.map((hero) => Number(hero.pos)), [4, 3, 9],
    'trio formation holds in a no-gains run');
  client.send(10020, gameProto.battle.AttackModeMsg, {
    battleId: prepare.battleId,
    armyId: userId,
    serverName: 'Local Realm',
    mode: 1,
  });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('floor 820002 battle report (4103)', (packets) => packets.slice(before)
    .some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)));
  const report = gameProto.battle.BattleReportMsg.decode(
    client.received.slice(before).find((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)).body,
  );
  assert.equal(Number(report.battleResult), 1, 'floor 1 is winnable in a no-gains run');
  assert.equal((report.baseItem || []).length, 0, 'no-gains run rolls no loot');
  assert.ok(!String(report.signId || '').length, 'no-gains run has no claim signId');
  await client.waitFor('floor 820002 tower info (4900)', (packets) => packets.slice(before)
    .some((packet) => packet.code === 4900));
  const info = gameProto.campaign.KingTowerInfoMsg.decode(
    client.findSince(before, 4900).body,
  );
  assert.equal(Number(info.currentIndex), 1, 'floor 1 still clears in a no-gains run');
  assert.equal(Number(info.rewardCount), 0, 'no-gains run shows no reward');
  const afterNodes = nodeIds(client.received.slice(before));
  assert.ok(afterNodes.includes(820003), 'floor 2 unlocks after floor 1 in a no-gains run');
  await sleep(1000);
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    const souls = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
      .filter((entry) => Number(entry.templateId) === 2131001)
      .reduce((total, entry) => total + Math.max(0, Number(entry.count) || 0), 0);
    assert.equal(souls, 0, 'no Shadow Souls reach the bag in a no-gains run');
    assert.equal(Number(gameState.kingTower && gameState.kingTower.rewarded
      && gameState.kingTower.rewarded['8200:1']) || 0, 0, 'floor 1 is not marked rewarded');
  } finally {
    db.close();
  }
});

test('King Tower floor: a maxed fashion starts at its initial rage with the raised cap', { timeout: 240000 }, async (t) => {
  // Diego's correction (2026-12-30): the fashion "Initial Rage +110" is
  // correct and must apply — the a409b66 fix wrongly zeroed it. With a
  // maxed fashion (grade 200) the hero starts a fight at 110/210 (base
  // cap 100 + 110), not at 0 and not full at 100/100. The stored bar
  // (heroRage 100) must NOT leak into this non-accumulating release
  // campaign floor: the start is the initial rage, not the stored rage.
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-rage-cap');
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-rage-${Date.now()}`, {
    fashionGrade: 200,
    heroRage: 100,
  });
  const client = new Client('king-tower-rage-cap', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));

  const before = client.received.length;
  // The challenge confirmation still gates the fight (and the trio still
  // fights in the corrected formation).
  const prepare = await confirmAndStartFloor(client, userId, 820002, before);
  const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
  assert.deepEqual(enemies.map((hero) => Number(hero.pos)), [4, 3, 9],
    'trio formation: Warrior front-center, Archer and Mage at the back ends');
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  assert.ok(hero, 'the player hero is in the battle payload');
  assert.equal(Number(hero.sp), 110, 'starts at the fashion initial rage (+110), not 0');
  assert.equal(Number(hero.spMax), 210, 'cap is base 100 + initial rage 110');
});

test('King Tower: Cancel closes the dialog with no fight and no immediate re-prompt', { timeout: 240000 }, async (t) => {
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-decline');
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-decline-${Date.now()}`);
  const client = new Client('king-tower-decline', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));

  // Reach the NPC: the challenge dialog opens, no fight starts.
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, {
    mapId: 8200,
    armyId: userId,
    routes: [{ x: 1169, y: 1051 }],
    userId: [userId],
    serverName: 'Local Realm',
  });
  await client.waitFor('challenge dialog (5033)', (packets) => packets.slice(before)
    .some((packet) => packet.code === 5033));
  assert.ok(!client.received.slice(before).some((packet) => packet.code === 157),
    'no fight starts on arrival');
  // Cancel.
  client.send(5033, gameProto.campaign.CampaignReqMsg, {
    paraInt1: 8200,
    paraInt2: 820002,
    paraBool1: false,
  });
  await sleep(2000);
  assert.ok(!client.received.slice(before).some((packet) => packet.code === 157),
    'Cancel starts no fight');
  // Standing at the NPC and tapping it again right away must not pop the
  // dialog again (decline cooldown).
  const dialogsBefore = client.received.filter((packet) => packet.code === 5033).length;
  client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 820002 });
  await sleep(2000);
  assert.equal(client.received.filter((packet) => packet.code === 5033).length, dialogsBefore,
    'no second dialog within the decline cooldown');
  assert.ok(!client.received.slice(before).some((packet) => packet.code === 157),
    'still no fight after the declined re-arrival');
});

test('King Tower: confirming pulls every other player in the room into the fight', { timeout: 240000 }, async (t) => {
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-room-pull');
  const stamp = Date.now();
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-pull-a-${stamp}`);
  const otherUserId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-pull-b-${stamp}`);
  const client = new Client('king-tower-pull-a', port);
  const other = new Client('king-tower-pull-b', port);
  await client.connect(userId);
  await other.connect(otherUserId);
  t.after(() => { client.disconnect(); other.disconnect(); });

  // Both players enter the Easy room.
  for (const [player, playerId] of [[client, userId], [other, otherUserId]]) {
    const mark = player.received.length;
    player.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
    await player.waitFor('map preload (5038)', (packets) => packets.slice(mark)
      .some((packet) => packet.code === 5038));
    player.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
    await player.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
      .some((packet) => packet.code === 127));
    // Walk to the room entrance, where the boss NPC stands.
    player.send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 8200,
      armyId: playerId,
      routes: [{ x: 1169, y: 1051 }],
      userId: [playerId],
      serverName: 'Local Realm',
    });
    await player.waitFor('challenge dialog (5033)', (packets) => packets.slice(mark)
      .some((packet) => packet.code === 5033));
  }

  // Only the first player confirms. Both must enter the fight together.
  const before = client.received.length;
  const otherBefore = other.received.length;
  client.send(5033, gameProto.campaign.CampaignReqMsg, {
    paraInt1: 8200,
    paraInt2: 820002,
    paraBool1: true,
  });
  await client.waitFor('confirmer battle start (157)', (packets) => packets.slice(before)
    .some((packet) => packet.code === 157));
  await other.waitFor('pulled player battle start (157)', (packets) => packets.slice(otherBefore)
    .some((packet) => packet.code === 157));
  for (const [player, playerBefore, label] of [
    [client, before, 'confirmer'],
    [other, otherBefore, 'pulled player'],
  ]) {
    const prepare = gameProto.battle.BattlePrepareMsg.decode(
      player.findSince(playerBefore, 157).body,
    );
    assert.equal(Number(prepare.battleType), 290, `${label}: King Tower battle type`);
    const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
    assert.equal(enemies.length, 3, `${label}: the trio fights the pulled player too`);
    assert.deepEqual(enemies.map((hero) => Number(hero.pos)), [4, 3, 9],
      `${label}: trio formation: Warrior front-center, Archer and Mage at the back ends`);
    const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    assert.ok(hero, `${label}: the player's own hero is in the battle payload`);
  }
});

function decodeOrders(packets) {
  return packets.filter((packet) => packet.code === 153)
    .map((packet) => gameProto.battle.AttackOrderMsg.decode(packet.body));
}

// Amnesia (AttackType 39, audit Fase 1): the Amnesia Rune disables N of
// the target's skills (AttackValue) for ValidCount turns — only the
// disabled skills fall back to the basic attack, the rest keep firing.
//
// The hero casts Amnesia Rune 9703 (100% chance, ValidCount 2, disables
// 3 skills — "disables 3 of the target's skills (including Holy Seal and
// Runes) for 2 turns (ineffective on BOSS)") on the King Tower floor-1
// trio and the test watches the orders:
//   - the cast order carries buffer 9703 on some bot, curTurn 2 — the
//     rune targets a RANDOM enemy (AcceptObject 1), so the amnesiac is
//     read from the cast order, not assumed;
//   - the amnesiac bot's first 2 orders are its basic attack (the rune
//     disables 3 actives and the bots only register 2, Slasher + Ultimate
//     — so every skill but the default is gone);
//   - a NON-amnesiac BACK-ROW bot's 2nd order is an active (Arrow Strike
//     20711 / Lightning Bolt 30711): the control proving the bots do cast
//     actives on their 2nd turn and only the amnesiac is silenced.
//
// The hero fights with HP-only equipment (no weapon, so the front
// Warrior survives two rounds of hero basics even if the rune lands
// on him) — see equipHpOnly below. No auto-fight:
// LoadOver without AttackMode, later hero turns resolve through the
// 400 ms idle timer with the basic attack.
//
// LIMITATION (boss exclusion): the Fase 6 boss gate (battle-boss.js)
// refuses the boss-immune runes on HeroType-3 NPC bosses — but the
// tower trio fights on the playable class templates (HeroType 1), so
// they are player-like defenders, not bosses, and the rune lands on
// them. The test proves the disable/expire mechanics, not the
// exclusion; the exclusion itself is covered by
// boss-immune-runes.integration.test.js (Wilds Chimera). No 3rd-order
// resumption assertion: expiry is covered by the shared consumption code
// + unit tests. The 10% max-HP companion damage (buffer 9700, AT33 AW4
// VP=-10) is Commit 4's feature, not asserted here.
test('King Tower: Amnesia Rune 9703 silences one bot for 2 turns, the others keep casting', { timeout: 240000 }, async (t) => {
  const { baseUrl, port, databasePath } = await startServer(t, 'king-tower-amnesia');
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `king-tower-amnesia-${Date.now()}`, {
    skillTree: { 11: 9703 },
    inventory: [],
  });
  // HP-only equipment: the ungeared hero (270 HP) dies after 5 bot
  // hits of 54 (the maxHp/5 ceiling) — before the last-acting Mage
  // gets its 2nd order — so the test passed or failed on the random
  // rune target (proven: the identical heroHpTrace [216,162,108,54,0]
  // on the clean Commit 4 tree and on Commit 5, i.e. no damage
  // regression — the test was just racy). Attack stays ~0, so the
  // front Warrior still survives two rounds of hero basics.
  equipHpOnly(userId, databasePath);
  const client = new Client('king-tower-amnesia', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  // Enter Easy.
  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));

  const before = client.received.length;
  const prepare = await confirmAndStartFloor(client, userId, 820002, before);
  assert.equal(Number(prepare.battleType), 290, 'King Tower battle type');
  const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
  assert.equal(enemies.length, 3, 'three defenders fight at once');
  const botLivingId = new Map(enemies.map((hero) => [Number(hero.job), Number(hero.livingId)]));

  // Manual mode: LoadOver WITHOUT AttackMode, so the hero's turn waits
  // for taps and later turns resolve through the 400 ms idle timer.
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  const sendSkillOrder = () => {
    try {
      client.send(10008, gameProto.battle.UseSkillMsg, {
        battleId: prepare.battleId, heroId: 1, skillId: 9703,
      });
    } catch {}
  };
  sendSkillOrder();
  const orderRetry = setInterval(sendSkillOrder, 700);

  // Wait for: the hero's Amnesia cast, then 2 orders from every bot
  // (the amnesiac's 2 silenced basics + the control's basic + active).
  const waitDeadline = Date.now() + 120000;
  let heroCastIndex = -1;
  let amnesiacLivingId = 0;
  let amnesiacJob = 0;
  let ordersByBot = new Map();
  while (Date.now() < waitDeadline) {
    const orders = decodeOrders(client.received.slice(before));
    if (heroCastIndex < 0) {
      heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 9703);
      if (heroCastIndex >= 0) {
        clearInterval(orderRetry);
        const cast = orders[heroCastIndex];
        const buffer = (cast.buffers || [])
          .find((entry) => Number(entry.templateId ?? entry.bufferId) === 9703);
        if (buffer) {
          amnesiacLivingId = Number(buffer.targetId) || 0;
          const target = enemies.find((hero) => Number(hero.livingId) === amnesiacLivingId);
          amnesiacJob = target ? Number(target.job) : 0;
        }
      }
    }
    if (heroCastIndex >= 0) {
      ordersByBot = new Map();
      for (const order of orders.slice(heroCastIndex + 1)) {
        const livingId = Number(order.livingId) || 0;
        if (!enemies.some((hero) => Number(hero.livingId) === livingId)) continue;
        if (!ordersByBot.has(livingId)) ordersByBot.set(livingId, []);
        ordersByBot.get(livingId).push(order);
      }
      const allHaveTwo = enemies.every((hero) => (ordersByBot.get(Number(hero.livingId)) || []).length >= 2);
      if (allHaveTwo) break;
    }
    await sleep(500);
  }
  clearInterval(orderRetry);
  assert.ok(heroCastIndex >= 0, 'the hero must cast Amnesia Rune (orderId 9703)');
  assert.ok(amnesiacLivingId > 0, 'the cast order must carry the 9703 buffer on some bot');
  assert.ok(amnesiacJob >= 1 && amnesiacJob <= 3, 'the amnesiac bot must be one of the trio');

  const orders = decodeOrders(client.received.slice(before));
  const heroCast = orders[heroCastIndex];
  const firstHeroOrder = orders.find((order) => Number(order.livingId) === 1);
  assert.equal(Number(firstHeroOrder.orderId), 9703,
    `Amnesia must fire on the hero's first turn, got first hero orderId ${Number(firstHeroOrder.orderId)}`);
  const amnesiaBuffer = (heroCast.buffers || [])
    .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9703
      && Number(buffer.targetId) === amnesiacLivingId);
  assert.ok(amnesiaBuffer, `the 9703 buffer must be on the amnesiac bot; got ${JSON.stringify(heroCast.buffers)}`);
  assert.equal(Number(amnesiaBuffer.curTurn), 2, 'the amnesia lasts 2 turns');

  // (b) The amnesiac bot's first 2 orders are its basic attack.
  const basicByJob = { 1: 10000, 2: 20000, 3: 30000 };
  const amnesiacOrders = ordersByBot.get(amnesiacLivingId) || [];
  assert.ok(amnesiacOrders.length >= 2, `need 2 orders from the amnesiac bot, got ${amnesiacOrders.length}`);
  for (const [index, order] of amnesiacOrders.slice(0, 2).entries()) {
    assert.equal(Number(order.orderId), basicByJob[amnesiacJob],
      `amnesiac bot order ${index + 1} must be its basic attack ${basicByJob[amnesiacJob]}, got ${Number(order.orderId)}`);
  }

  // (c) Control: a non-amnesiac BACK-ROW bot's 2nd order is an active —
  // the bots do cast actives on their 2nd turn; only the amnesiac is
  // silenced. (Back-row: the front Warrior takes hero basics; a back-row
  // bot takes none, so it cannot have died before its 2nd order.)
  const activeByJob = { 1: 10711, 2: 20711, 3: 30711 };
  const controlJob = [2, 3].find((job) => job !== amnesiacJob);
  const controlLivingId = botLivingId.get(controlJob);
  const controlOrders = ordersByBot.get(controlLivingId) || [];
  assert.ok(controlOrders.length >= 2, `need 2 orders from the control bot, got ${controlOrders.length}`);
  assert.equal(Number(controlOrders[1].orderId), activeByJob[controlJob],
    `control bot (job ${controlJob}) 2nd order must be its active ${activeByJob[controlJob]}, got ${Number(controlOrders[1].orderId)}`);
});

// AT40 (audit Fase 1, Commit 5): "DMG dealt reduce by 30%" (617601) is a
// damage-dealt reduction on the bearer, summed into the attack's
// percentModifier like a negative AT20. The Wilds cannot prove it — the
// per-target strike ceiling (maxHp/20) flattens the Chimera's 1.8M base
// damage to 7,267 on the troop whether or not AT40 is live (the mechanism
// was proven working by a debug log: pm -30, 1.26M vs 1.8M pre-ceiling).
// The King Tower is the venue: the ceiling is maxHp/5, the floor-1 bots
// deal a few thousand damage to the ungeared hero, and the hero's cast
// puts AT40 on ALL three bots (AO 3), so the Warrior bot's first two
// attacks (basic 10000, then active 10711 — both inside the 2-turn
// window) must deal ~30% less than in the control fight.
//
// Two fights run in one test (control, then AT40) with the same ungeared
// hero; the Warrior bot (job 1, front row, most HP) is the measured
// attacker. The server is NOT deterministic-random here, so crit (5%
// base) can inflate one hit — the assertion compares the SUM of the
// first two attacks with a wide band (0.45–0.95 of control) around the
// expected 0.70.
// HP-only equipment (no weapon, no attack, no defence): the ungeared
// hero has 270 HP, so the per-target strike ceiling (maxHp/5 = 54)
// caps every bot hit at 54 and the hero dies after 5 hits — before the
// last-acting bot (the Mage) gets its 2nd order, so any test that needs
// 2 orders from every bot fails whenever the Mage is the amnesiac or
// the control (a coin flip on the random rune target). These four Live
// items (2019206 +6420, 2019217/2019227 +3710 each, 1180010 +30000, all
// at +160) raise the hero's HP into the hundreds of thousands, so the
// ceiling sits far above the bots' damage and the hero survives the
// 2 rounds. Attack stays ~0 (no weapon), so the hero cannot kill a
// bot before it acts twice, and defence stays 0, so the bots' damage
// is unmitigated and maximal. Call after seedKingTowerArcher, before
// the client connects (the server reads game_state at login).
function equipHpOnly(userId, databasePath) {
  const hpOnlyEquipment = [2019206, 2019217, 2019227, 1180010];
  const equipDb = new DatabaseSync(databasePath);
  try {
    const row = equipDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.inventory = hpOnlyEquipment.map((templateId, index) => ({
      id: 9100 + index,
      templateId,
      count: 1,
      bagType: 4,
      objectId: userId,
      pos: index,
      strengthenGrade: 160,
      bind: true,
    }));
    equipDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally {
    equipDb.close();
  }
}

async function runTowerFight(t, label, extraGameState, skillIdToCast) {
  const { baseUrl, port, databasePath } = await startServer(t, label);
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `at40-${label.slice(0, 8)}-${Date.now()}`, {
    inventory: [],
    ...extraGameState,
  });
  equipHpOnly(userId, databasePath);
  const client = new Client(`king-tower-at40-${label}`, port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));

  const before = client.received.length;
  const prepare = await confirmAndStartFloor(client, userId, 820002, before);
  const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
  const warrior = enemies.find((hero) => Number(hero.job) === 1);
  assert.ok(warrior, 'the floor-1 trio must include the Warrior bot (job 1)');
  const warriorLivingId = Number(warrior.livingId);

  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  let orderRetry = null;
  if (skillIdToCast) {
    const sendSkillOrder = () => {
      try {
        client.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: skillIdToCast,
        });
      } catch {}
    };
    sendSkillOrder();
    orderRetry = setInterval(sendSkillOrder, 700);
  }

  // Wait for the Warrior bot's first 2 orders (basic, then active).
  const waitDeadline = Date.now() + 120000;
  let warriorOrders = [];
  let heroCastIndex = -1;
  while (Date.now() < waitDeadline) {
    const orders = decodeOrders(client.received.slice(before));
    if (skillIdToCast && heroCastIndex < 0) {
      heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === skillIdToCast);
      if (heroCastIndex >= 0 && orderRetry) clearInterval(orderRetry);
    }
    warriorOrders = orders.filter((order) => Number(order.livingId) === warriorLivingId);
    if (warriorOrders.length >= 2) break;
    await sleep(500);
  }
  if (orderRetry) clearInterval(orderRetry);
  assert.ok(warriorOrders.length >= 2, `need 2 orders from the Warrior bot, got ${warriorOrders.length}`);
  const orders = decodeOrders(client.received.slice(before));
  return { orders, warriorOrders, warriorLivingId, heroCastIndex };
}

function damageToHero(order) {
  return (order.damages || [])
    .filter((entry) => Number(entry.livingId) === 1)
    .reduce((sum, entry) => sum + Number(entry.damageValue || 0), 0);
}

test('King Tower: AT40 617601 reduces the debuffed bots damage by 30%', { timeout: 480000 }, async (t) => {
  const control = await runTowerFight(t, 'at40-control', {}, 0);
  const controlDamage = control.warriorOrders.slice(0, 2)
    .reduce((sum, order) => sum + damageToHero(order), 0);
  assert.ok(controlDamage > 0, `the Warrior bot must damage the hero in the control fight, got ${controlDamage}`);

  const debuffed = await runTowerFight(t, 'at40-debuffed', { skillTree: { 11: 617601 } }, 617601);
  assert.ok(debuffed.heroCastIndex >= 0, 'the hero must cast 617601');
  const cast = debuffed.orders[debuffed.heroCastIndex];
  const at40Buffer = (cast.buffers || [])
    .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 617601
      && Number(buffer.targetId) === debuffed.warriorLivingId);
  assert.ok(at40Buffer, `the 617601 buffer must be on the Warrior bot; got ${JSON.stringify(cast.buffers)}`);
  assert.equal(Number(at40Buffer.curTurn), 2, 'AT40 lasts 2 turns (ValidCount 2)');

  const debuffedDamage = debuffed.warriorOrders.slice(0, 2)
    .reduce((sum, order) => sum + damageToHero(order), 0);
  assert.ok(debuffedDamage > 0, `the Warrior bot must damage the hero in the AT40 fight, got ${debuffedDamage}`);
  const ratio = debuffedDamage / controlDamage;
  assert.ok(ratio < 0.95 && ratio > 0.45,
    `the Warrior bot's first two attacks must deal ~30% less under AT40 (ratio ${ratio.toFixed(2)}: control ${controlDamage}, debuffed ${debuffedDamage})`);
});

test('King Tower: Blood Storm 10050601 (AT504) defers 40% — the bots deal ~60% now', { timeout: 480000 }, async (t) => {
  const control = await runTowerFight(t, 'at504-control', {}, 0);
  const controlDamage = control.warriorOrders.slice(0, 2)
    .reduce((sum, order) => sum + damageToHero(order), 0);
  assert.ok(controlDamage > 0, `the Warrior bot must damage the hero in the control fight, got ${controlDamage}`);

  const embraced = await runTowerFight(t, 'at504-embraced', { skillTree: { 11: 10050601 } }, 10050601);
  assert.ok(embraced.heroCastIndex >= 0, 'the hero must cast Blood Storm (10050601)');
  const cast = embraced.orders[embraced.heroCastIndex];
  const embraceBuffer = (cast.buffers || [])
    .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10050601
      && Number(buffer.targetId) === 1);
  assert.ok(embraceBuffer, `the 10050601 embrace must be on the hero; got ${JSON.stringify(cast.buffers)}`);
  assert.equal(Number(embraceBuffer.curTurn), 3, 'the embrace lasts 3 turns (ValidCount 3)');

  const embracedDamage = embraced.warriorOrders.slice(0, 2)
    .reduce((sum, order) => sum + damageToHero(order), 0);
  assert.ok(embracedDamage > 0, `the Warrior bot must damage the hero in the Blood Storm fight, got ${embracedDamage}`);
  // [Blood Embrace] (AT504, VP 60): only 60% of the damage taken
  // applies now; the other 40% is deferred and settles on expiry
  // (proven at unit level in battle-deferred-damage.test.js). The
  // tower is NOT deterministic-random, so a 5% crit can inflate one
  // hit — the band is wide around the expected 0.60.
  const ratio = embracedDamage / controlDamage;
  assert.ok(ratio < 0.80 && ratio > 0.40,
    `the Warrior bot's first two attacks must deal ~40% less under Blood Embrace (ratio ${ratio.toFixed(2)}: control ${controlDamage}, embraced ${embracedDamage})`);
});

test('King Tower: Flame Tornado 31611 (AT54 skill split) divides the damage among all 3 bots', { timeout: 480000 }, async (t) => {
  // Delphic Flame Tornado (MasterType 3 Mage, Cost -100, AO 1):
  // "Deal 550% MDMG, shared among all enemy targets" (buffer 31611,
  // AT54 AttackData 2). The damage is SPLIT among all living enemies,
  // not dealt in full to one. The hero is an Archer here but casts
  // the Mage skill via UseSkillMsg (class is not checked); the
  // heroBaseAttack is the physical attack from the DEX gear, and the
  // mitigation uses the bots' magic defence (it is an MDMG skill).
  // The hero needs attack, so this fight does NOT use equipHpOnly —
  // the default DEX gear from seedKingTowerArcher stays. The cast
  // needs 100 rage, so it fires on a later turn; the retry loop
  // queues it. The hero may die before casting if the bots focus him
  // — the test waits for the cast and fails if it never lands.
  const { baseUrl, port, databasePath } = await startServer(t, 'flame-tornado');
  const userId = await seedKingTowerArcher(baseUrl, databasePath, `flame-${Date.now()}`, {
    skillTree: { 11: 31611 },
    // Maxed fashion (grade 200) starts the hero at 110 rage, so the
    // 100-rage Flame Tornado is affordable on turn 1 — without it the
    // hero kills the trio with basic attacks before accumulating 100
    // rage, and the cast never lands.
    fashionGrade: 200,
  });
  const client = new Client('king-tower-flame-tornado', port);
  await client.connect(userId);
  t.after(() => client.disconnect());

  let mark = client.received.length;
  client.send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 8200 });
  await client.waitFor('map preload (5038)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 5038));
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 8200 });
  await client.waitFor('tower entry node list (127)', (packets) => packets.slice(mark)
    .some((packet) => packet.code === 127));

  const before = client.received.length;
  const prepare = await confirmAndStartFloor(client, userId, 820002, before);
  const enemies = (prepare.heros || []).filter((hero) => Number(hero.side) === 2);
  assert.equal(enemies.length, 3, 'the floor-1 trio must have 3 bots');
  const enemyLivingIds = enemies.map((hero) => Number(hero.livingId));

  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  const sendSkillOrder = () => {
    try {
      client.send(10008, gameProto.battle.UseSkillMsg, {
        battleId: prepare.battleId, heroId: 1, skillId: 31611,
      });
    } catch {}
  };
  sendSkillOrder();
  const orderRetry = setInterval(sendSkillOrder, 700);

  const waitDeadline = Date.now() + 180000;
  let castOrder = null;
  while (Date.now() < waitDeadline) {
    const orders = decodeOrders(client.received.slice(before));
    castOrder = orders.find((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 31611);
    if (castOrder) break;
    await sleep(500);
  }
  clearInterval(orderRetry);
  assert.ok(castOrder, 'the hero must cast Flame Tornado (orderId 31611)');
  // The split hits ALL THREE bots in the same order, each with roughly
  // a third of the total. Without the split only one bot would be hit
  // (AcceptObject 1 falls through to living[0]).
  const hits = enemyLivingIds.map((livingId) => (castOrder.damages || [])
    .find((result) => Number(result.livingId) === livingId
      && Number(result.damageValue) > 0));
  for (const [index, livingId] of enemyLivingIds.entries()) {
    assert.ok(hits[index],
      `Flame Tornado must hit bot ${livingId}; got ${JSON.stringify(castOrder.damages)}`);
  }
  const damages = hits.map((hit) => Number(hit.damageValue));
  const total = damages.reduce((sum, value) => sum + value, 0);
  assert.ok(total > 0, 'Flame Tornado must deal damage');
  // Each bot takes roughly a third (within a wide band: the bots have
  // different magic defence, and the tower is not deterministic, so a
  // crit on one hit can skew it).
  for (const [index, value] of damages.entries()) {
    const share = value / total;
    assert.ok(share > 0.15 && share < 0.55,
      `bot ${enemyLivingIds[index]} must take roughly a third of ${total} (share ${share.toFixed(2)}, damage ${value})`);
  }
});
