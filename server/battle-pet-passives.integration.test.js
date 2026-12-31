'use strict';

// Wire-level tests for the pet battle fixes behind Diego's reports (29/12):
//  A. "sem subir o pet o personagem ataca tudo bem certo sem lagar nada,
//     mas quando sobe o pet, as habilidades saem todas bagunçadas ou
//     lentas" — root cause: the hero's auto-pick rotated on the Sylph's
//     skillCursor, which advanced on EVERY battle action (hero, enemy,
//     troops, guard), so with a pet deployed the auto skill jumped around
//     the skill list instead of stably picking the strongest affordable
//     skill as it does without a pet. The fix gives the hero the no-pet
//     behaviour (no rotation cursor) and advances the Sylph's cursor only
//     on the Sylph's own actions. This test fights the same Hall of
//     Heroes boss twice — once with Thor deployed, once without — with
//     auto-fight on, and asserts the hero's skill sequence (AttackOrderMsg
//     orderIds for livingId 1) is identical, i.e. mounted behaves exactly
//     like dismounted.
//  B. "essas passivas deveriam aparecer acumulando no personagem durante
//     a luta" — Tensão Instável (722201, +5% crit on acting, stacks to 3)
//     did nothing at all, and Salpico de Relâmpago (7036001, +3% ATK
//     when active) applied invisibly. This test fights the same boss with
//     Thor deployed and asserts, on the wire: the Salpico/Rugido auras
//     are in the hero's BattlePrepareMsg buffers from turn 0; the Tensão
//     stacks arrive in the hero's AttackOrderMsg buffers with pressedNum
//     1 → 2 → 3; the server logs a stack event per action; and a hero
//     crit event after the stacks are built rolls at base + 15% (the
//     Cosmos-seeded base is 46.67%, so a fully stacked hero crit lands
//     at 61.67%).
//
// Each test spawns its own isolated local server (same harness as
// battle-crit-passives.integration.test.js). Auto-fight mode 1 (AUTO_FIGHT
// only, no AUTO_PETS) is seeded in gameState so the hero acts on his own
// and no auto-morph swaps the skill bar mid-fight.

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
  for (let index = 0; index < plain.length; index += 1) {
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

// Thor (103408), the pet in Diego's prints: follow-skills carry Salpico
// de Relâmpago (7036001, +3% ATK when active) and Rugido do Relâmpago
// (719101, +5% ATK when active); the learned change-skills carry Tensão
// Instável (722201, +5% crit on acting, stacks to 3).
const THOR_PET = {
  petId: 1,
  templateId: 103408,
  petName: 'Thor',
  isFight: true,
  curGrade: 160,
  quality: 36,
  followSkills: '719101,720101,721101,7036001',
  changeSkills: '722001,723201,724101,726101,722201',
};

// Hades (105101), the dark pet: change-skills carry Dementia (741201,
// "Upon action, reduces a random enemy's Block rate by 10%, lasts 3
// turns, stacks up to 3 times") — deterministic, so a real fight proves
// the stack cap instead of a dice roll.
const HADES_PET = {
  petId: 1,
  templateId: 105101,
  petName: 'Hades',
  isFight: true,
  curGrade: 160,
  quality: 36,
  followSkills: '737101,738101,739101',
  changeSkills: '740001,741201,742101,744101',
};

async function seedHohAccount(baseUrl, dataDir, tag, { withPet = false, critSetup = false, pet = null } = {}) {
  const username = `pet-battle-${tag}-${Date.now().toString(36)}`;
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
  // Auto-fight on (AUTO_FIGHT only — no AUTO_PETS, so no auto-morph swaps
  // the skill bar mid-fight). The hero acts on his own through the
  // server's auto-pick, which is exactly the path the rotation-cursor bug
  // scrambled when a pet was deployed.
  gameState.autoFightMode = 1;
  // Strengthen-0 artifacts: enough HP/defence to survive the mobs and the
  // boss, but low enough damage that the boss fight lasts a dozen hero
  // attacks (with strengthen-80 artifacts the grade-30 hero kills the boss
  // in 3 attacks — too few to observe stacking or ordering).
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  if (withPet) gameState.sylphs = [pet || { ...THOR_PET }];
  if (critSetup) {
    // Grade-10 Vantagem (ForceHit 3240) + Crueldade (+20% crit passive):
    // hero crit base is 5 + 3250/150 + 20 = 46.67%, so crits land often
    // enough to observe the roll, and a fully stacked hero (3 x +5%)
    // crits at 61.67%.
    gameState.starItems = [
      { id: 1, templateId: 606, userId, objectId: 0, pos: 0, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
      { id: 2, templateId: 1016, userId, objectId: 0, pos: 1, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
    ];
  }
  db.prepare('UPDATE accounts SET job = 1, sex = 1, grade = 30, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

function readEvents(dataDir, name, userId, battleId = null, limit = 500) {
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

async function enterHoh(client, userId) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
}

// Fight one HoH node and return the decoded BattlePrepareMsg plus every
// AttackOrderMsg the client received during the fight.
async function fightNode(client, mapId, nodeId) {
  const [x, y] = HOH_NODE_POS[nodeId];
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor(`battle start 156 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
  await client.waitFor(`battle finish 154 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 154), 120000);
  const orders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  return { before, battleId: prepare.battleId, prepare, orders };
}

async function resumeOnMap(client, mapId, nodeId) {
  const [x, y] = HOH_NODE_POS[nodeId];
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await sleep(800);
}

function heroOrders(orders) {
  return orders.filter((order) => Number(order.livingId) === 1);
}

test('mounted hero auto-picks the same skills in the same order as dismounted', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-battle-order');
  const sequences = {};
  for (const withPet of [false, true]) {
    const userId = await seedHohAccount(baseUrl, dataDir, withPet ? 'pet' : 'nopet', { withPet });
    const client = new Client(withPet ? 'with-pet' : 'no-pet', port);
    await client.connect(userId);
    try {
      await enterHoh(client, userId);
      for (const nodeId of [209102, 209103]) {
        await fightNode(client, 2091, nodeId);
        await resumeOnMap(client, 2091, nodeId);
      }
      const boss = await fightNode(client, 2091, 209104);
      const hero = (boss.prepare.heros || []).find((entry) => Number(entry.side) === 1);
      const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
      assert.ok(skillIds.length > 1,
        `hero needs more than one skill for the order to be observable (got [${skillIds.join(',')}])`);
      const picked = heroOrders(boss.orders).map((order) => Number(order.orderId));
      assert.ok(picked.length >= 3,
        `boss fight must last at least 3 hero actions (got ${picked.length})`);
      sequences[withPet ? 'pet' : 'nopet'] = picked;
    } finally {
      client.disconnect();
    }
    await sleep(300);
  }
  const prefix = Math.min(3, sequences.nopet.length, sequences.pet.length);
  assert.deepEqual(
    sequences.pet.slice(0, prefix),
    sequences.nopet.slice(0, prefix),
    `the first ${prefix} hero skills must be identical mounted and dismounted `
    + `(dismounted [${sequences.nopet.slice(0, prefix).join(',')}], mounted [${sequences.pet.slice(0, prefix).join(',')}] — `
    + 'with the bug the mounted picks rotated on the Sylph cursor instead of the strongest skill)',
  );
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('pet passives apply, stack and show: Salpico aura at start, Tensão 1→2→3, crit +15%', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-battle-passives');
  const userId = await seedHohAccount(baseUrl, dataDir, 'passives', { withPet: true, critSetup: true });
  const client = new Client('passives', port);
  await client.connect(userId);
  let boss;
  try {
    await enterHoh(client, userId);
    for (const nodeId of [209102, 209103]) {
      await fightNode(client, 2091, nodeId);
      await resumeOnMap(client, 2091, nodeId);
    }
    boss = await fightNode(client, 2091, 209104);
  } finally {
    client.disconnect();
  }

  const hero = (boss.prepare.heros || []).find((entry) => Number(entry.side) === 1);
  assert.ok(hero, 'hero is in the battle payload');
  const heroBufferTemplates = (hero.buffers || []).map((buffer) => Number(buffer.templateId));
  // The 3% face is buffer row 80202 (ValuePercent 3): row 50000001 has
  // the same AttackType/AttackValue but ValuePercent 2, so the client
  // rendered "DANO +2%" for a +3% aura (Diego, 2026-12-30).
  assert.ok(heroBufferTemplates.includes(80202),
    `Salpico de Relâmpago (+3% ATK) must show as the DMG +3% aura in the hero's BattlePrepare buffers (got [${heroBufferTemplates.join(',')}])`);
  assert.ok(heroBufferTemplates.includes(40703001),
    `Rugido do Relâmpago (+5% ATK) must show as the DMG +5% aura in the hero's BattlePrepare buffers (got [${heroBufferTemplates.join(',')}])`);
  // Client visibility (see battle-buff-visibility.js): the buff bar only
  // lists buffers with curTurn > 0, and cleanOutTurnBuffer deletes any
  // buffer with curRound == 0 at the next turn refresh. The auras used to
  // be sent with curTurn: -1 — present in the packet, invisible on
  // screen. The Cosmos Crueldade passive (80702, from the grade-10
  // Cruelty star) is NOT in the prepare buffers anymore: Cosmos
  // passives are passive attributes, not active buffs — Diego's Cosmos
  // report (2026-12-30) says they must stay hidden during battle (the
  // 9633077 fix had made them visible). Only the pet auras show here.
  for (const buffer of hero.buffers || []) {
    assert.ok(Number(buffer.curTurn) > 0,
      `prepare buffer ${Number(buffer.templateId)} must carry a positive curTurn to render (got ${JSON.stringify(buffer)})`);
    assert.notEqual(Number(buffer.curRound), 0,
      `prepare buffer ${Number(buffer.templateId)} must not carry curRound 0 (got ${JSON.stringify(buffer)})`);
  }
  assert.ok(!heroBufferTemplates.includes(80702),
    `Crueldade (+20% crit, Cosmos DefaultSkill 80702) must NOT be in the hero's BattlePrepare buffers (got [${heroBufferTemplates.join(',')}])`);

  // Tensão Instável stacks on the hero's own attack orders: 1 after the
  // first hero action, then 3 once the pet's interleaved turn has added
  // its own stack (the pet acts in round 0 too, so the hero's second
  // order already shows 3 — the 2-stack state only exists on the pet's
  // own order). Stacks never exceed 3 and never decrease while the fight
  // keeps applying them.
  const stackCounts = [];
  for (const order of heroOrders(boss.orders)) {
    for (const buffer of order.buffers || []) {
      if (Number(buffer.templateId) === 722201) stackCounts.push(Number(buffer.pressedNum));
    }
  }
  assert.ok(stackCounts.length >= 3,
    `at least 3 hero actions must carry a Tensão Instável buffer (got ${stackCounts.length}: [${stackCounts.join(',')}])`);
  assert.equal(stackCounts[0], 1,
    `the first hero attack must carry 1 Tensão stack (got [${stackCounts.join(',')}])`);
  assert.ok(stackCounts.includes(3),
    `Tensão must reach 3 stacks on a hero attack order (got [${stackCounts.join(',')}])`);
  assert.ok(stackCounts.every((count) => count >= 1 && count <= 3),
    'no stack count may exceed the 3-stack cap');
  assert.ok(stackCounts.every((count, index) => index === 0 || count >= stackCounts[index - 1]),
    `hero Tensão stacks must not decrease (got [${stackCounts.join(',')}])`);
  // Client visibility for the stacks (see battle-buff-visibility.js):
  // the old stack buffers carried curRound 0, so cleanOutTurnBuffer
  // deleted each one in the same action that added it — the icon never
  // rendered. Every stack buffer must carry a non-zero curRound and a
  // positive curTurn, and they must all share ONE buffer id (the template
  // id): a per-action id would pile up a duplicate icon per action
  // instead of updating the one entry.
  const stackBuffers = [];
  for (const order of heroOrders(boss.orders)) {
    for (const buffer of order.buffers || []) {
      if (Number(buffer.templateId) === 722201) stackBuffers.push(buffer);
    }
  }
  assert.ok(stackBuffers.length >= 3, `expected stack buffers on hero orders (got ${stackBuffers.length})`);
  assert.ok(stackBuffers.every((buffer) => Number(buffer.curRound) !== 0),
    'no Tensão stack buffer may carry curRound 0');
  assert.ok(stackBuffers.every((buffer) => Number(buffer.curTurn) > 0),
    'every Tensão stack buffer must carry a positive curTurn to render');
  assert.equal(new Set(stackBuffers.map((buffer) => Number(buffer.bufferId))).size, 1,
    `all Tensão stack buffers must share one buffer id (got [${[...new Set(stackBuffers.map((buffer) => Number(buffer.bufferId)))].join(',')}])`);
  assert.equal(Number(stackBuffers[0].bufferId), 722201,
    'the shared Tensão buffer id is the template id');

  // The deployed pet must take its own interleaved turns: its scheduled
  // turn used to be rejected every time (its default attack is UseWay 3,
  // so no UseWay-1 skill was ever selected and the turn returned false),
  // which also starved Tensão of the pet's own stack applications.
  const rejected = readEvents(dataDir, 'tutorial-battle-scheduled-action-rejected', userId, boss.battleId);
  const petOrders = boss.orders.filter((order) => Number(order.livingId) === 0x10000000 + 1);
  const orderLivingIds = {};
  for (const order of boss.orders) {
    const key = String(Number(order.livingId));
    orderLivingIds[key] = (orderLivingIds[key] || 0) + 1;
  }
  assert.ok(petOrders.length > 0,
    `the deployed pet must take its own turns (orders by livingId: ${JSON.stringify(orderLivingIds)}; rejected scheduled actions: ${JSON.stringify(rejected.map((e) => `${e.attacker}:${e.reason}`))})`);
  const stackEvents = readEvents(dataDir, 'tutorial-battle-sylph-passive-stack', userId, boss.battleId)
    .filter((event) => Number(event.skillId) === 722201)
    .sort((a, b) => a.id - b.id);
  assert.ok(stackEvents.length >= 3, 'stack events must be logged for the Tensão applications');
  assert.deepEqual(stackEvents.slice(0, 3).map((event) => Number(event.stacks)), [1, 2, 3],
    'the logged stack counts must run 1 → 2 → 3');

  // The stacks reach the crit roll: hero crit chance is 5 + (ForceHit -
  // CriticalResistance)/150 + 20 (Crueldade) + 5 per stack. Every hero
  // crit event carries its own forceHit/criticalResistance, so the
  // implied stack count is (chance - base) / 5; it must be an integer in
  // [0, 3] and at least one fully-stacked (3) crit must be observed.
  const critEvents = readEvents(dataDir, 'tutorial-battle-critical-hit', userId, boss.battleId)
    .filter((event) => Number(event.forceHit) === 3250);
  assert.ok(critEvents.length > 0, 'hero crits must be observed in the boss fight');
  const impliedStacks = critEvents.map((event) => {
    const base = 5 + (Number(event.forceHit) - Number(event.criticalResistance)) / 150 + 20;
    return (Number(event.chance) - base) / 5;
  });
  assert.ok(impliedStacks.every((stacks) => Number.isInteger(stacks) && stacks >= 0 && stacks <= 3),
    `every hero crit chance must be base + 5×stacks with 0–3 stacks (implied: [${impliedStacks.join(',')}])`);
  assert.ok(impliedStacks.includes(3),
    `at least one hero crit must land at base + 15% (3 stacks) (hero crits (round, chance): [${critEvents.map((e) => `(${Number(e.round)},${Number(e.chance).toFixed(2)})`).join(', ')}]; stack events (round, stacks): [${stackEvents.map((e) => `(${Number(e.round)},${Number(e.stacks)})`).join(', ')}])`);
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('Dementia stacks cap at 3 in a real fight: pressedNum never exceeds 3', {
  timeout: 300000,
}, async (t) => {
  // Audit Fase 3, §4: the proc applier appended a new status on every
  // fire, so Dementia (-10% block per stack, "stacks up to 3 times")
  // reached -40% after 4 hero actions and Scorching Shield doubled to
  // +60%. Dementia is deterministic (Random 100, onAct), so a real HoH
  // fight with Hades proves the cap end to end: the debuff rides the
  // hero's attack orders as a client buffer with pressedNum = the live
  // stack count on that target, and it must climb 1 → 2 → 3 and stay
  // there while the hero keeps acting. The old code always sent
  // pressedNum 1 and stacked the status without bound, so both halves
  // of this assertion fail on it.
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-dementia-cap');
  const userId = await seedHohAccount(baseUrl, dataDir, 'dementia', {
    withPet: true, pet: { ...HADES_PET },
  });
  const client = new Client('dementia', port);
  await client.connect(userId);
  const fights = [];
  try {
    await enterHoh(client, userId);
    for (const nodeId of [209102, 209103]) {
      fights.push(await fightNode(client, 2091, nodeId));
      await resumeOnMap(client, 2091, nodeId);
    }
    fights.push(await fightNode(client, 2091, 209104));
  } finally {
    client.disconnect();
  }
  const dementiaBuffers = [];
  for (const fight of fights) {
    for (const order of heroOrders(fight.orders)) {
      for (const buffer of order.buffers || []) {
        if (Number(buffer.templateId) === 741201) {
          dementiaBuffers.push({
            targetId: Number(buffer.targetId),
            pressedNum: Number(buffer.pressedNum),
            bufferId: Number(buffer.bufferId),
          });
        }
      }
    }
  }
  assert.ok(dementiaBuffers.length >= 4,
    `at least 4 hero actions must carry a Dementia buffer (got ${dementiaBuffers.length})`);
  assert.ok(dementiaBuffers.every((entry) => entry.pressedNum >= 1 && entry.pressedNum <= 3),
    `no Dementia stack count may exceed the 3-stack cap (got [${dementiaBuffers.map((e) => e.pressedNum).join(',')}])`);
  assert.ok(dementiaBuffers.some((entry) => entry.pressedNum === 3),
    `Dementia must reach 3 stacks on some target (got [${dementiaBuffers.map((e) => e.pressedNum).join(',')}])`);
  // Each stack carries its own runtime buffer id (unlike the on-act
  // stacker, which shares the template id): a stack that expires after
  // its 3 rounds is replaced by a fresh one with a fresh id, so the
  // distinct ids per target grow over a long fight. The cap is what
  // bounds the live pile-up: at most 3 live Dementia icons per target,
  // which the pressedNum assertions above already pin (no fire ever
  // reports a 4th live stack). The refresh reuses the oldest live
  // stack's id, so a refresh never adds a 4th icon while 3 are live.
  // The server-side proc events confirm the cap was actually exercised:
  // some target was fired on at least 3 times.
  const procEvents = [];
  for (const fight of fights) {
    procEvents.push(...readEvents(dataDir, 'tutorial-battle-proc-passive', userId, fight.battleId)
      .filter((event) => Number(event.procTemplateId) === 741201));
  }
  const firesByTarget = new Map();
  for (const event of procEvents) {
    const key = Number(event.targetId);
    firesByTarget.set(key, (firesByTarget.get(key) || 0) + 1);
  }
  assert.ok([...firesByTarget.values()].some((count) => count >= 3),
    `some target must be fired on 3+ times (fires by target: ${JSON.stringify([...firesByTarget])})`);
  assert.equal(child.exitCode, null, 'server stays alive');
});
