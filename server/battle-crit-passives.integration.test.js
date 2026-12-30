'use strict';

// Wire-level tests that crit bonuses actually reach the roll — the bugs
// behind "o crítico não está dando crítico":
//  - (a) Passive crit bonuses (Cosmos DefaultSkills, pet crit passives)
//    were computed by tutorialBattlePayload and displayed in
//    BattlePrepareMsg, but startTutorialBattle never seeded them into the
//    battle state, so in tutorial / campaign / dungeon / wilds battles
//    battleCombatModifiers never saw them. The hero fought as if the
//    passives did not exist. This test plays the opening tutorial battle
//    with a grade-10 Vantagem (ForceHit 3240) and a grade-10 Crueldade
//    (+20% Crit Rate passive) equipped and asserts the crit event's
//    chance is 5 + 3240/150 + 20 = 46.67% — not the 26.67% the broken
//    build produced (ForceHit stat only, passive lost).
//  - (b) The Foco talent skill (+90% Crit Rate, 3 turns) is cast in a
//    Hall of Heroes boss fight and the test asserts a crit lands at the
//    75% ceiling while the buff is active — the old 35% ceiling flattened
//    the +90% buff to one crit in three attacks, so a short fight against
//    a weak monster often showed no crit at all.
//
// Each test spawns its own isolated local server (same harness as
// battle-crit-rejection.integration.test.js). The tutorial battle gives
// exactly one hero attack (the Huntera dies in one hit), so test (a)
// retries with fresh accounts until a crit is observed; at 46.67% the
// chance of seeing no crit in 8 accounts is 0.65%.

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const HOH_NODE_POS = { 209102: [829, 1570], 209103: [549, 970], 209104: [1090, 570], 209105: [1629, 429] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}
function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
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

async function startServer(t, label) {
  const tempRoot = createTestWorkspace(t, label);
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
      // Fast battle timing so the fights finish in seconds, not minutes.
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, child };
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

// Grade-10 Vantagem (606, Sniper's Edge) and grade-10 Crueldade (1016):
// Vantagem feeds ForceHit 3240 through its sublimation row; Crueldade's
// DefaultSkill 80702 is a +2%-per-grade Crit Rate passive (+20% at grade
// 10). With Foco, also grant the talent skill 930005 (Foco branch 1003).
function seedCritSetup(dataDir, userId, { foco = false } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.starItems = [
      { id: 1, templateId: 606, userId, objectId: 0, pos: 0, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
      { id: 2, templateId: 1016, userId, objectId: 0, pos: 1, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
    ];
    if (foco) {
      gameState.talentSkill = '930005';
      gameState.talentGrade = 482;
      gameState.sealOrder = [1003];
      gameState.currentBranch = 1003;
    }
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

function readCritEvents(dataDir, userId, battleId = null) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      "SELECT id, details_json FROM events WHERE name = 'tutorial-battle-critical-hit' ORDER BY id",
    ).all();
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId)
        && (battleId === null || String(event.battleId) === String(battleId)));
  } finally { db.close(); }
}

function readEvents(dataDir, name, userId, battleId = null, limit = 200) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT id, details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT ?',
    ).all(name, limit);
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId)
        && (battleId === null || String(event.battleId) === String(battleId)));
  } finally { db.close(); }
}

test('tutorial path: Cosmos crit passives reach the crit roll', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'crit-passives-tutorial');
  // Expected chance: 5% base + 3250/150 (Vantagem ForceHit 3240 + base 10)
  // + 20% (Crueldade passive) = 46.67%. The broken build produced 26.67%
  // (ForceHit only — the passive never reached the roll).
  const expectedChance = 5 + 3250 / 150 + 20;
  const brokenChance = 5 + 3250 / 150;
  let observed = null;
  let brokenSeen = false;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const login = await registerAndLogin(baseUrl, `crit-pas-${Date.now().toString(36)}-${attempt}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    seedCritSetup(dataDir, account.userId);
    const client = new Client(`attempt-${attempt}`, port);
    await client.connect(account.userId);
    try {
      let mark = client.received.length;
      client.send(5127, gameProto.campaign.CampaignReqMsg, {});
      await client.waitFor('tutorial map 125', (pk) => pk.slice(mark).some((p) => p.code === 125
        && Number(gameProto.room.RoomCreatedMsg.decode(p.body).room.campaignId) === 10001));
      mark = client.received.length;
      client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000103 });
      await client.waitFor('battle prepare 157', (pk) => pk.slice(mark).some((p) => p.code === 157), 15000);
      const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(mark, 157).body);
      const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
      assert.ok(hero, 'hero is in the battle payload');
      // The Cosmos passive is displayed (buffer 80702) and its ForceHit
      // reaches the sheet — the question is whether the passive also
      // reaches the roll.
      assert.equal(Number(hero.forceHit), 3250, 'Vantagem ForceHit reaches the hero sheet');
      // The Cosmos passive is NOT displayed (buffer 80702): Cosmos
      // passives are passive attributes, not active buffs — Diego's
      // Cosmos report (2026-12-30) says they must stay hidden during
      // battle. Its VALUE must still reach the crit roll (the chance
      // below is the real assertion).
      assert.ok(!(hero.buffers || []).some((buffer) => Number(buffer.bufferId ?? buffer.templateId) === 80702),
        'Crueldade DefaultSkill must NOT be displayed in the hero buffers');
      client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
      await client.waitFor('battle start 156', (pk) => pk.slice(mark).some((p) => p.code === 156), 10000);
      await client.waitFor('battle finish 154', (pk) => pk.slice(mark).some((p) => p.code === 154), 30000);
      const events = readCritEvents(dataDir, account.userId, prepare.battleId);
      for (const event of events) {
        if (Math.abs(Number(event.chance) - expectedChance) < 0.01) observed = event;
        if (Math.abs(Number(event.chance) - brokenChance) < 0.01) brokenSeen = true;
      }
      if (observed) break;
    } finally {
      client.disconnect();
    }
    await sleep(300);
  }
  assert.equal(brokenSeen, false,
    'no crit event may carry the broken 26.67% chance (passive lost)');
  assert.ok(observed,
    `a crit event with chance ${expectedChance.toFixed(2)}% (Cosmos passive applied) was not observed in 8 tutorial battles`);
  assert.equal(child.exitCode, null, 'server stays alive');
});

async function seedHohAccount(baseUrl, dataDir, tag) {
  const username = `crit-hoh-${tag}-${Date.now().toString(36)}`;
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  const gameState = JSON.parse(row.game_state || '{}');
  gameState.tutorialCompletedAt = Date.now();
  gameState.tutorialBlessingGranted = true;
  gameState.completedCampaignNodes = [1000101, 1000102, 1000103, 1000104, 1000105, 1000106, 1000107, 1000108,
    1000201, 1000202, 1000203, 1000204, 1000205];
  gameState.weary = 200;
  gameState.multiplayerCampaignAttempts = {
    dayKey: campaignAttemptDayKey(), campaignCount: 5, campaignMaxcount: 5, counterVersion: 2,
  };
  // Strengthen-0 artifacts: enough HP/defence to survive the mobs and the
  // boss, but low enough damage that the boss fight lasts a dozen hero
  // attacks (with strengthen-80 artifacts the grade-30 hero kills the boss
  // in 3 attacks — too few to observe the buffed rolls).
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  db.prepare('UPDATE accounts SET job = 1, sex = 1, grade = 30, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  seedCritSetup(dataDir, userId, { foco: true });
  return userId;
}

test('Foco +90% cast crits at the 75% ceiling in a Hall of Heroes boss fight', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'crit-foco-hoh');
  const userId = await seedHohAccount(baseUrl, dataDir, 'foco');
  const client = new Client('hoh-owner', port);
  await client.connect(userId);

  // Solo room, enter the Hall of Heroes map.
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  const fightNode = async (mapId, nodeId, { castFoco = false } = {}) => {
    const [x, y] = HOH_NODE_POS[nodeId];
    const before = client.received.length;
    client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: userId, routes: [{ x, y }], gridStr: '' });
    await sleep(5000);
    if (!client.received.slice(before).some((p) => p.code === 157)) {
      client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
    }
    await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
    const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
    const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
    assert.ok(skillIds.length, 'hero has skills in the battle payload');
    assert.ok(skillIds.includes(930005), 'Foco 930005 is in the hero skill list');
    client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await client.waitFor(`battle start 156 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
    let focoCastAt = 0;
    let focoAccepted = false;
    if (castFoco) {
      // Wait for the hero's first turn, then cast Foco once; the buff
      // lasts 3 rounds (the cast's own damage rolls pre-buff).
      const castDeadline = Date.now() + 20000;
      while (Date.now() < castDeadline && !focoCastAt) {
        const waiting = readEvents(dataDir, 'tutorial-battle-awaiting-player-action', userId, prepare.battleId, 5);
        if (waiting.length) {
          client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: 930005 });
          focoCastAt = Date.now();
          break;
        }
        await sleep(200);
      }
      assert.ok(focoCastAt > 0, 'Foco was cast on the hero first turn');
    }
    const spam = setInterval(() => {
      try { client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: skillIds[0] }); } catch {}
    }, 700);
    try {
      await client.waitFor(`battle finish 154 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 154), 120000);
    } finally {
      clearInterval(spam);
    }
    if (castFoco) {
      const orders = client.received.slice(before).filter((p) => p.code === 75)
        .map((p) => gameProto.battle.HeroOrderMsg.decode(p.body))
        .filter((order) => Number(order.skillId) === 930005);
      focoAccepted = orders.some((order) => Number(order.result) === 0);
    }
    return { before, battleId: prepare.battleId, focoCastAt, focoAccepted };
  };

  const resumeOnMap = (mapId, nodeId) => {
    const [x, y] = HOH_NODE_POS[nodeId];
    client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: userId, routes: [{ x, y }], gridStr: '' });
    client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  };

  for (const nodeId of [209102, 209103]) {
    await fightNode(2091, nodeId);
    resumeOnMap(2091, nodeId);
    await sleep(800);
  }
  const boss = await fightNode(2091, 209104, { castFoco: true });
  assert.ok(boss.focoAccepted, 'the Foco cast was accepted by the server (HeroOrderMsg result 0)');

  // The buff window is the 3 rounds after the cast: the cast's own damage
  // rolls at the pre-buff 46.67% (5 + 21.67 Cosmos + 20 Crueldade), the
  // buffed attacks roll at the 75% ceiling (46.67 + 90, capped). A hero
  // crit event with chance 75 after the cast proves the +90% reached the
  // hero's roll. The hero's forceHit is 3250 (Cosmos Vantagem); the boss's
  // is ~330-495, so forceHit separates hero crits from enemy crits.
  // Before the fix the buff landed on the BOSS instead: the hero never
  // crit above 46.67% and the boss crit the hero at 75%.
  const critEvents = readCritEvents(dataDir, userId, boss.battleId);
  const heroCrits = critEvents.filter((event) => Number(event.forceHit) === 3250);
  const buffedCrits = heroCrits.filter((event) => Math.abs(Number(event.chance) - 75) < 0.01);
  assert.ok(buffedCrits.length > 0,
    `no hero crit at the 75% ceiling was observed after the Foco cast (hero crit chances seen: [${heroCrits.map((e) => Number(e.chance).toFixed(2)).join(', ')}])`);
  const enemyBuffedCrits = critEvents.filter((event) => Number(event.forceHit) !== 3250
    && Math.abs(Number(event.chance) - 75) < 0.01);
  assert.equal(enemyBuffedCrits.length, 0,
    'the enemy must not crit at 75% — that would mean the hero\'s Foco buff landed on the boss instead of the hero');
  assert.equal(child.exitCode, null, 'server stays alive');
});
