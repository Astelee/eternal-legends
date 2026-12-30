'use strict';

// Pet inheritance + forfeit (Diego, 2026-12-30, with print 4505_16_nhsk.jpg):
//
// 1. When the pet levels up / fights, it must inherit EVERYTHING from the
//    character — crit rate, Cosmos, block — and ADD it to the attributes
//    and passives the pet already has. Until now the pet resolved to
//    all-zero combat stats in both directions (battleAttackerCombatStats /
//    battleDefenderCombatStats returned combatStatsFromActor(null)): it
//    crit only at the floor, never blocked, and took unmitigated damage,
//    however strong the hero was. The hero's Cosmos DefaultSkills were
//    seeded only on the hero, so they never applied to the pet's strikes
//    either.
// 2. The "DANO +2%" aura: the Salpico (Splash, +3% ATK) aura showed +2%
//    because its display face was buffer row 50000001 (AttackValue 3,
//    ValuePercent 2 — the client renders ValuePercent). The face is now
//    row 80202 (ValuePercent 3, same icon).
// 3. The "desistir da luta" (give up) button left Diego stuck inside the
//    fight. The withdraw handler zeroed only the hero and the troops, but
//    finishTutorialBattle's defeat check also requires the pet and the
//    guard dead — so with a living pet or guard it returned false without
//    sending anything, and the client waited for a battle result forever.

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
const { buildWildsGridResponse, WILDS_MAP_ID } = require('./wilds');

const CONFIG_DIR = path.resolve(__dirname, '..', 'res', 'release', 'config');

function releaseTable(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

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
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_TURN_DELAY_MS: '5',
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
    this.clientId += 1;
    this.sock.send(encodeGamePacket(code, this.clientId, Buffer.from(proto.encode(payload).finish()), this.txKey));
    return this.clientId;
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

async function seedHohAccount(baseUrl, dataDir, tag) {
  const username = `pet-inherit-${tag}-${Date.now().toString(36)}`;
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
  gameState.autoFightMode = 1;
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  gameState.sylphs = [{ ...THOR_PET }];
  // Grade-10 Vantagem (ForceHit 3240) + Crueldade (+20% crit passive):
  // hero crit base is 5 + 3250/150 + 20 = 46.67%. The pet must inherit
  // the same numbers: its own crit events must carry forceHit 3250 and a
  // chance that includes the Cosmos +20.
  gameState.starItems = [
    { id: 1, templateId: 606, userId, objectId: 0, pos: 0, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
    { id: 2, templateId: 1016, userId, objectId: 0, pos: 1, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
  ];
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

// Start a node fight and return as soon as the battle starts (156),
// without waiting for it to finish — the caller drives the rest.
async function startNodeFight(client, mapId, nodeId) {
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
  return { before, battleId: prepare.battleId, prepare };
}

async function resumeOnMap(client, mapId, nodeId) {
  const [x, y] = HOH_NODE_POS[nodeId];
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await sleep(800);
}

// The deployed pet's livingId: 0x10000000 + petId (see battle-pet-passives).
const PET_LIVING_ID = 0x10000000 + 1;

// Dex's equipped gear (live, 2026-12-30): 11 items, all strengthen 160
// (30100001 is Nv.1, no forge). Nv.12 gems in every socket.
const FOREST_EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const FOREST_GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
// Dex's 8 Cosmos stars, all Profile 6, grade 20.
const FOREST_STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
// Max-rank Archer skills (Delphic Nv. 5, 476%).
const FOREST_ARCHER_SKILLS = [20751, 20851, 20951, 21051, 21151];

async function seedArenaAccount(baseUrl, dataDir, tag) {
  const username = `pet-arena-${tag}-${Date.now().toString(36)}`;
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  const gameState = JSON.parse(row.game_state || '{}');
  gameState.tutorialCompletedAt = Date.now();
  gameState.tutorialBlessingGranted = true;
  gameState.weary = 200;
  gameState.fashionGrade = 200;
  gameState.starItems = FOREST_STAR_TEMPLATE_IDS.map((templateId, index) => ({
    id: index + 1, templateId, userId, objectId: 0, pos: index, exist: true, bagType: 2, grade: 20, gp: 0, isLock: false,
  }));
  gameState.inventory = FOREST_EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
    id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
    bind: false, strengthenGrade: 160, ...FOREST_GEM_SOCKETS,
  }));
  gameState.skillTree = Object.fromEntries(
    FOREST_ARCHER_SKILLS.map((templateId, index) => [String(index), templateId]));
  // Three modest pets (not the weekly test's 30-billion-power one-shotters):
  // weak enough that the practice opponent's pets get many attacks in, and
  // tough enough to survive them — the fight must last so hits on the
  // player's pets (and their blocks) can be observed.
  gameState.sylphs = [77, 78, 79].map((petId, index) => ({
    petId,
    templateId: [101101, 102101, 103101][index],
    curGrade: 10,
    curGp: 100,
    power: 30000,
    intel: 30000,
    maxHp: 10000000,
    isFight: true,
  }));
  gameState.petChallengeFormation = '77,78,79,0,0,0';
  gameState.petChallengeFightIndex = '77,78,79';
  db.prepare('UPDATE accounts SET job = 2, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

test('pet inherits hero crit rate and Cosmos: pet crits carry the hero forceHit and the Cosmos +20%', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-inherit-crit');
  const userId = await seedHohAccount(baseUrl, dataDir, 'crit');
  const client = new Client('inherit-crit', port);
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
  const pet = (boss.prepare.pets || []).find((entry) => Number(entry.side) === 1);
  assert.ok(pet, 'pet is in the battle payload');
  assert.equal(Number(pet.livingId), PET_LIVING_ID, 'pet livingId is 0x10000000 + petId');

  // Salpico (+3% ATK) shows as the DMG +3% aura: the face is buffer row
  // 80202 (ValuePercent 3), not 50000001 (ValuePercent 2, "DANO +2%").
  const heroBufferTemplates = (hero.buffers || []).map((buffer) => Number(buffer.templateId));
  assert.ok(heroBufferTemplates.includes(80202),
    `Salpico de Relâmpago (+3% ATK) must show as the DMG +3% aura (got [${heroBufferTemplates.join(',')}])`);
  assert.ok(!heroBufferTemplates.includes(50000001),
    `the old +2% face (50000001) must not be used anymore (got [${heroBufferTemplates.join(',')}])`);
  // Cosmos stay hidden (0b24544): the Crueldade passive (80702, +20%
  // crit) applies but has no client buffer — on the hero or on the pet.
  assert.ok(!heroBufferTemplates.includes(80702),
    `Crueldade (Cosmos DefaultSkill 80702) must NOT be in the hero's BattlePrepare buffers (got [${heroBufferTemplates.join(',')}])`);
  const petBufferTemplates = (pet.buffers || []).map((buffer) => Number(buffer.templateId));
  assert.ok(!petBufferTemplates.includes(80702),
    `Crueldade (Cosmos DefaultSkill 80702) must NOT be in the pet's BattlePrepare buffers either (got [${petBufferTemplates.join(',')}])`);

  // The pet's own attack orders tell which skills the pet strikes with.
  const petOrders = boss.orders.filter((order) => Number(order.livingId) === PET_LIVING_ID);
  assert.ok(petOrders.length > 0, 'the deployed pet must take its own turns in the boss fight');
  const petSkillIds = new Set(petOrders.map((order) => Number(order.orderId)));
  // Pet crit events: identified by the pet's skill ids. Every one must
  // carry the hero's ForceHit (3250) — before the fix the pet resolved
  // to all-zero combat stats, so its crit events carried forceHit 0 and
  // a floor chance. The chance must include the Cosmos Crueldade +20:
  // base = 5 + (forceHit - criticalResistance)/150 + 20. A seeded
  // Tensão Instável +5% on the pet itself may add up to 5 more points.
  const petCrits = readEvents(dataDir, 'tutorial-battle-critical-hit', userId, boss.battleId)
    .filter((event) => petSkillIds.has(Number(event.skillId)));
  assert.ok(petCrits.length > 0,
    `pet crits must be observed in the boss fight (pet skills [${[...petSkillIds].join(',')}])`);
  for (const event of petCrits) {
    assert.equal(Number(event.forceHit), 3250,
      `pet crit must carry the hero's ForceHit 3250 (got ${Number(event.forceHit)} for skill ${Number(event.skillId)})`);
    const base = 5 + (Number(event.forceHit) - Number(event.criticalResistance)) / 150;
    const bonus = Number(event.chance) - base;
    assert.ok(bonus >= 20 && bonus <= 25,
      `pet crit chance must include the Cosmos Crueldade +20 (base ${base.toFixed(2)}, chance ${Number(event.chance).toFixed(2)}, bonus ${bonus.toFixed(2)})`);
  }

  // NOTE: the defender side (hits ON the pet blocked with the hero's
  // Parry) is NOT asserted here: in a Hall of Heroes boss fight the pet
  // is never targeted at all — enemy single-target attacks pick a living
  // target in the nearest depth column (the hero's), so the back-column
  // pet takes zero hits (measured: petHitsTaken=0). It is covered by the
  // Elemental Forest test below, where the mobs do hit support actors.
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('forfeit with a living pet settles the fight as a defeat and exits the battle', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-forfeit');
  const userId = await seedHohAccount(baseUrl, dataDir, 'forfeit');
  const client = new Client('forfeit', port);
  await client.connect(userId);
  let started;
  try {
    await enterHoh(client, userId);
    for (const nodeId of [209102, 209103]) {
      await fightNode(client, 2091, nodeId);
      await resumeOnMap(client, 2091, nodeId);
    }
    started = await startNodeFight(client, 2091, 209104);
    // The fight is underway (at least one attack order) and the pet is
    // alive — exactly Diego's situation (Chimera fight, pet + guard up).
    // Before the fix the withdraw below settled nothing: the defeat check
    // also requires the pet and the guard dead, so finishTutorialBattle
    // returned false without sending a battle result and the client stayed
    // stuck inside the fight.
    await client.waitFor('first attack order 153', (pk) => pk.slice(started.before).some((p) => p.code === 153), 20000);
    const petOrdersBefore = client.received.slice(started.before)
      .filter((p) => p.code === 153)
      .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
      .filter((order) => Number(order.livingId) === PET_LIVING_ID);
    assert.ok(petOrdersBefore.length > 0, 'the pet must have acted before the forfeit');
    const mark = client.received.length;
    client.send(10518, gameProto.battle.BattleReqMsg, { battleId: started.battleId, otherObj: 0 });
    await client.waitFor('battle report 4103 after forfeit', (pk) => pk.slice(mark).some((p) => p.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(p.body).battleId) === String(started.battleId)), 12000);
    const report = gameProto.battle.BattleReportMsg.decode(client.received.slice(mark).find((p) => p.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(p.body).battleId) === String(started.battleId)).body);
    assert.equal(Number(report.battleResult), 2, 'forfeit must settle the battle as a defeat (result 2)');
  } finally {
    client.disconnect();
  }
  const withdrawn = readEvents(dataDir, 'battle-withdrawn', userId, started.battleId);
  assert.ok(withdrawn.length > 0, 'a battle-withdrawn event must be logged for the forfeited battle');
  assert.equal(withdrawn[0].settled, true, 'the forfeit must settle (settled true)');
  const rejected = readEvents(dataDir, 'battle-withdraw-rejected', userId, started.battleId);
  assert.equal(rejected.length, 0, 'the forfeit must not be rejected');
  assert.equal(child.exitCode, null, 'server stays alive');
});

// Walk a decoded AttackOrderMsg and collect every damage result.
function collectDamage(order, out) {
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value.damageValue === 'number' || typeof value.damage === 'number') {
      out.push({
        livingId: Number(value.livingId ?? value.targetId ?? value.targetLivingId ?? 0),
        damage: Number(value.damageValue ?? value.damage ?? 0),
        isCrit: Boolean(value.isCrit ?? value.crit),
        isParry: Boolean(value.isParry ?? value.parry ?? value.block),
      });
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(order);
}

// The defender proof, via the Wilds Chimera (row 419, Nv. 160): the pet
// sits at position 0, off-board, so column-targeted enemy attacks never
// pick it while the hero lives in a Hall of Heroes / Forest fight —
// measured 0 pet hits in both. In the Wilds fight the pet IS hit from
// round 1 (it sits in front of the hero there), so the Chimera is the
// enemy that exercises the defender branch. This test seeds a hero
// whose Parry clears the Chimera's ParryPenetration and a pet that
// survives long enough to collect blocked hits:
// - Maxed gear (strengthen 160 + Nv.12 gems) plus the full 8-star
//   Cosmos set and max-rank Archer skills (the Forest fixture): the
//   Chimera's ParryPenetration is 6000, so the hero's Parry must clear
//   it by a wide margin for blocks to show at all — the Enshieldment
//   star alone (6480) leaves an effective Parry of 490, a 3.3% block
//   chance. The healing Cosmos do not matter here: the Chimera targets
//   the pet first (it sits at position 0, in front of the hero), so the
//   hero takes no damage while the pet is up.
// - NO troops, NO guard (low DPS, so the 72M-HP Chimera is nowhere near
//   dead when the pet falls at ~20 hits).
// - Thor with maxHp 10,000,000 (the payload honours the seeded maxHp):
//   the Wilds ceiling for the pet is then 500k/hit, so the pet survives
//   20 hits at the cap — and the healing Cosmos stretch that further —
//   while at a 75% block chance the first block lands within a few
//   hits. Real (non-deterministic) random: P(no block in 20 pet hits)
//   at 75% is ~1e-12.
async function seedWildsDefenderAccount(baseUrl, dataDir, tag) {
  const username = `pet-wilds-def-${tag}-${Date.now().toString(36)}`;
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  const gameState = JSON.parse(row.game_state || '{}');
  gameState.tutorialCompletedAt = Date.now();
  gameState.tutorialBlessingGranted = true;
  gameState.weary = 200;
  gameState.autoFightMode = 1;
  gameState.armyPawns = [];
  gameState.inventory = FOREST_EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
    id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
    bind: false, strengthenGrade: 160, ...FOREST_GEM_SOCKETS,
  }));
  // Parry vs the Chimera: the boss's ParryPenetration is 6000, so the
  // hero's Parry must clear it by a wide margin for blocks to show at
  // all — one Enshieldment star (6480) leaves an effective Parry of
  // 490, a 3.3% block chance (measured: 0 blocks in 50 hits). The
  // fixture therefore equips Enshieldment three times (the star list
  // dedups by id and slot, not by template) for 3 x 6480 = 19440 Parry,
  // effective 13440, block chance capped at 75% — the same shape as
  // Diego's live Dex, whose Parry (maxed fashions, mounts, talents,
  // Realms) clears the boss's penetration by far. The other five slots
  // carry the healing/crit Cosmos, which only help the pet survive
  // longer once it is being hit.
  gameState.starItems = [
    ...[0, 1, 2].map((pos) => ({
      id: pos + 1, templateId: 1506, userId, objectId: 0, pos, exist: true, bagType: 2, grade: 20, gp: 0, isLock: false,
    })),
    ...[1006, 1306, 1016, 806, 606].map((templateId, index) => ({
      id: index + 4, templateId, userId, objectId: 0, pos: index + 3, exist: true, bagType: 2, grade: 20, gp: 0, isLock: false,
    })),
  ];
  gameState.skillTree = Object.fromEntries(
    FOREST_ARCHER_SKILLS.map((templateId, index) => [String(index), templateId]));
  gameState.sylphs = [{ ...THOR_PET, maxHp: 10000000 }];
  db.prepare('UPDATE accounts SET job = 1, sex = 1, grade = 160, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

test('pet defender: hits on the pet in the Wilds Chimera fight block with the hero Parry', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'pet-wilds-defender');
  const userId = await seedWildsDefenderAccount(baseUrl, dataDir, 'def');
  // Resolve the Chimera's live spawn (row 419) from the same
  // deterministic placement the server uses (hash-based, not random).
  const mapRows = releaseTable('t_s_map');
  const positionRows = releaseTable('t_s_mapphysicposition');
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const grid = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade: 160,
    mapRows,
    positionRows,
  });
  const chimeraSpawn = grid.wildLand.find((entry) => Number(entry.templateId) === 419);
  assert.ok(chimeraSpawn, 'the Chimera (row 419) must have a live spawn on the Wilds map');
  t.diagnostic(`Chimera spawn: node ${chimeraSpawn.id} at ${chimeraSpawn.posX},${chimeraSpawn.posY}`);

  const client = new Client('wilds-defender', port);
  await client.connect(userId);
  let prepare;
  let battleId;
  try {
    // AFK auto-fight (code 8232), the same button the bundled client
    // offers: the hero then acts on its own turns.
    client.send(8232, gameProto.battle.AttackModeMsg, { mode: 1 });
    await sleep(100);
    const before = client.received.length;
    client.send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: WILDS_MAP_ID,
      posX: Number(chimeraSpawn.posX),
      posY: Number(chimeraSpawn.posY),
      nodeId: Number(chimeraSpawn.id),
      sonNodeId: 0,
      op: 0,
    });
    await client.waitFor('wilds battle prepare 157', (pk) => pk.slice(before).some((p) => p.code === 157), 30000);
    prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
    battleId = prepare.battleId;
    {
      const heroDiag = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
      const petDiag = (prepare.pets || []).find((entry) => Number(entry.side) === 1);
      t.diagnostic(`prepare: hero parry=${heroDiag ? Number(heroDiag.parry) : 'n/a'} defence=${heroDiag ? Number(heroDiag.defence ?? heroDiag.phyDefence) : 'n/a'} maxHp=${heroDiag ? Number(heroDiag.maxHp) : 'n/a'} | pet livingId=${petDiag ? Number(petDiag.livingId) : 'n/a'} maxHp=${petDiag ? Number(petDiag.maxHp) : 'n/a'} pos=${petDiag ? Number(petDiag.pos) : 'n/a'}`);
    }
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId });
    // Wait for the first blocked hit ON the pet — or for the fight to
    // end first (which means the pet died too fast to observe a block).
    // The fight itself may last long after the pet falls (hero alone vs
    // 72M HP), so stop as soon as the proof is observed instead of
    // waiting for the battle result.
    const deadline = Date.now() + 240000;
    let petBlock = null;
    let petHitsTaken = 0;
    let heroHitsTaken = 0;
    let heroBlocks = 0;
    while (Date.now() < deadline) {
      const orders = client.received.slice(before).filter((p) => p.code === 153)
        .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
      const damageEvents = [];
      for (const order of orders) collectDamage(order, damageEvents);
      petHitsTaken = damageEvents.filter((e) => e.livingId === PET_LIVING_ID && e.damage > 0).length;
      heroHitsTaken = damageEvents.filter((e) => e.livingId === 1 && e.damage > 0).length;
      heroBlocks = damageEvents.filter((e) => e.livingId === 1 && e.isParry).length;
      petBlock = damageEvents.find((e) => e.livingId === PET_LIVING_ID && e.damage > 0 && e.isParry);
      if (petBlock) break;
      if (client.received.slice(before).some((p) => p.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(p.body).battleId) === String(battleId))) {
        break;
      }
      await sleep(250);
    }
    t.diagnostic(`hero hits taken ${heroHitsTaken} (blocks ${heroBlocks}), pet hits taken ${petHitsTaken}, pet block ${petBlock ? JSON.stringify(petBlock) : 'none'}`);
    {
      const orders = client.received.slice(before).filter((p) => p.code === 153)
        .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
      const damageEvents = [];
      for (const order of orders) collectDamage(order, damageEvents);
      const heroId = Number((prepare.heros || []).find((entry) => Number(entry.side) === 1)?.livingId) || 1;
      t.diagnostic(`hero livingId in prepare: ${heroId}; damage-entry livingIds in order: [${damageEvents.map((e) => `${e.livingId}:${e.damage}${e.isParry ? 'B' : ''}`).slice(0, 40).join(',')}]`);
    }
    if (!petBlock) {
      const orders = client.received.slice(before).filter((p) => p.code === 153)
        .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
      const damageEvents = [];
      for (const order of orders) collectDamage(order, damageEvents);
      const petHits = damageEvents.filter((e) => e.livingId === PET_LIVING_ID && e.damage > 0);
      const heroHits = damageEvents.filter((e) => e.livingId === 1 && e.damage > 0);
      t.diagnostic(`pet hit damages: [${petHits.map((e) => e.damage).join(',')}]`);
      t.diagnostic(`hero hit damages: [${heroHits.map((e) => e.damage).join(',')}]`);
    }
    assert.ok(petBlock, `the pet must take at least one blocked hit (hero hits ${heroHitsTaken}, pet hits ${petHitsTaken})`);
  } finally {
    client.disconnect();
  }

  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  assert.ok(hero, 'hero is in the battle payload');
  const heroParry = Number(hero.parry) || 0;
  assert.ok(heroParry > 0, `the hero must have Parry from the maxed gear (got ${heroParry})`);
  // The server-side block events for the pet must carry the hero's
  // Parry (and a non-zero defence — before the fix the defender branch
  // resolved the pet to all-zero stats, so defence was 0 and nothing
  // could block).
  const blocks = readEvents(dataDir, 'tutorial-battle-block', userId, battleId)
    .filter((event) => Number(event.targetLivingId) === PET_LIVING_ID);
  assert.ok(blocks.length > 0, 'server-side block events for the pet must exist');
  for (const event of blocks) {
    assert.equal(Number(event.parry), heroParry,
      `pet block must carry the hero's Parry ${heroParry} (got ${Number(event.parry)})`);
    assert.ok(Number(event.defence) > 0,
      `pet block must be mitigated by a non-zero defence (got ${Number(event.defence)})`);
    const heroDefence = Number(hero.defence ?? hero.phyDefence ?? 0) || 0;
    if (heroDefence > 0) {
      // The combat defence is the hero's sheet defence PLUS the pet's
      // own "when active" passive stats (sylphPassiveStats folds in via
      // combatStatsFromHeroSheet) — measured +9 here. That is Diego's
      // rule working as specified (the pet's own attributes ADD to the
      // inherited ones), so allow a 1% tolerance; the regression this
      // guards against is the old all-zero defence, which the > 0
      // assertion above already catches.
      assert.ok(Math.abs(Number(event.defence) - heroDefence) <= Math.max(100, heroDefence * 0.01),
        `pet block defence must be the hero's defence ${heroDefence} (got ${Number(event.defence)})`);
    }
  }
  assert.equal(child.exitCode, null, 'server stays alive');
});

