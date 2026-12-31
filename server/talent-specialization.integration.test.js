'use strict';

// Talent specialization, audit Fase 2, §13 — integration proof that the
// talent totals reach a real battle (Wilds Chimera harness, copied from
// poison-family.integration.test.js).
//
//   - EffCriValue (Boost): Deep Freeze rank 5 (21251) crits 25 points
//     more often than the same hero's Multi-shot rank 5 (20851), whose
//     SonType 208 has no Boost. The proof reads the crit chance the
//     server itself logged in the `tutorial-battle-critical-hit` event
//     (events table) and recomputes the expectation from the event's
//     own forceHit/criticalResistance (base 5% + net/150, [2, 75]):
//     with deterministic random 0.0 every damaging hit crits, so both
//     events exist. The target is the Scorching Predator (spawn 423),
//     not the Chimera — the Chimera's CriticalResistance 6000 floors
//     this fixture hero's chance at 2% even with +25, so the boost
//     would be invisible there; the Predator's 4000 keeps it visible,
//     and the test asserts the fixture discriminates before asserting.
//   - Type 525 (Master of Archery): learning 22151 (rank 5, +30% crit
//     DMG) seeds the permanent 22151 status in the BattlePrepareMsg
//     and raises the same skill's crit damage. The ratio is bounded,
//     not exact: the Chimera's Tenacity softens the crit bonus, so the
//     test asserts 1.15 < ratio < 1.35 (1.30 with no Tenacity, ~1.18
//     at the 50% Tenacity cap) instead of an exact 1.30.
//
// NOT covered here (documented limitation): the Wind Mark +20%
// detonation bonus (EffBuffPercent type 519) flows only when the
// GUARD casts Hurricane Shot — row 10060802 resolves through the
// guard's buffer TalentEffIds linkage, which the hero path does not
// share. A data audit (9569 UseWay-2 skills) showed no hero-learnable
// passive has a sibling effect row the hero path drops, so the hero
// path is not changed to make a stand-in pass; the 519 bonus is
// proven at unit level in guard-passives.test.js instead. The hero
// detonation control (19% without Wind Mark) is already proven by
// poison-family.integration.test.js.
//
// Run: node --test server/talent-specialization.integration.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { buildWildsGridResponse, WILDS_MAP_ID } = require('./wilds');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;

const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const CONFIG_DIR = path.resolve(__dirname, '..', 'res', 'release', 'config');
const CHIMERA_MAX_HP = 72_000_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function releaseTable(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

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
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated talent server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated talent server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received codes ${packets.map((p) => p.code).join(',')}`);
    }
    await sleep(20);
  }
}

// Fixture server + grade-160 Archer hero with one troop (pawn 10101).
// skillTree index 11 holds the castable skill under test; talentSkill
// (comma-separated) holds the learned passives that feed the talent
// totals and the passive seeding — the two are different stores
// (skillTree is the skill bar, talentSkill feeds storedTalentSkillIds).
// randomValue IS honoured here (unlike the poison-family harness, which
// hardcodes 0.99): 0.0 makes every damaging hit crit, so the crit
// events exist for both the test skill and the control.
async function startFixtureServer(t, label, grade, skillTree, randomValue = 0.99, withTroop = true, talentSkill = '') {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const deterministicRandomPath = path.join(tempRoot, 'deterministic-random.cjs');
  fs.writeFileSync(deterministicRandomPath, `Math.random = () => ${randomValue};\n`);
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, ['--require', deterministicRandomPath, path.join(__dirname, 'index.js')], {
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
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  const stop = async () => {
    if (child.exitCode !== null && child.exitCode !== 0) {
      console.error(`[talent-specialization] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
    }
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      console.warn(`Talent test temp cleanup failed: ${error.message}`);
    }
  };

  await waitForHealth(baseUrl, child);
  const registration = await registerAndLogin(baseUrl, `${label}-smoke`);
  assert.equal(registration.status, 200);
  const { account } = await registration.json();
  assert.ok(account.userId > 0);

  const database = openTestDatabase(path.join(dataDir, 'game.sqlite'));
  const gameState = readGameState(database, account.userId);
  gameState.weary = 200;
  gameState.tutorialCompletedAt = Date.now();
  gameState.starterKitGranted = true;
  gameState.armyPawns = withTroop ? [{ site: 0, templateId: 10101, count: 900 }] : [];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gameState.heroRage = 100;
  gameState.skillTree = skillTree;
  if (talentSkill) gameState.talentSkill = talentSkill;
  const equipped = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const nextItemId = equipped.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  for (const [index, templateId] of [2019101, 1180010, 2019106].entries()) {
    equipped.push({
      id: nextItemId + index,
      templateId,
      count: 1,
      bagType: 4,
      objectId: account.userId,
      pos: 100 + index,
      strengthenGrade: 80,
      bind: true,
    });
  }
  gameState.inventory = equipped;
  database.prepare('UPDATE accounts SET grade = ?, job = ?, game_state = ? WHERE user_id = ?')
    .run(grade, 2, JSON.stringify(gameState), account.userId);
  database.close();

  const mapRows = releaseTable('t_s_map').filter((row) => Number(row.Id) === WILDS_MAP_ID);
  const positionRows = releaseTable('t_s_mapphysicposition');
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const grid = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade,
    mapRows,
    positionRows,
  });

  socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const serverRxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
    } catch (error) {
      packetErrors.push(error);
    }
  });
  let clientTxKey = DEFAULT_KEY.slice();
  const clientId = 37;
  const send = (code, proto, payload) => {
    socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
  clientTxKey = DEFAULT_KEY.slice();
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
    child, 'gateway login');

  const attackWilds = async (spawn, label) => {
    const beforeFight = received.length;
    send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: WILDS_MAP_ID,
      posX: Number(spawn.posX),
      posY: Number(spawn.posY),
      nodeId: Number(spawn.id),
      sonNodeId: 0,
      op: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeFight)
      .some((packet) => packet.code === 157), child, `${label} battle load`, 30000);
    const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
    return {
      prepare: gameProto.battle.BattlePrepareMsg.decode(battlePacket.body),
      beforeFight,
    };
  };

  return {
    child, dataDir, account, grid, received, packetErrors, send, stop,
    attackWilds,
    waitForPackets: (predicate, label, timeoutMs) => waitForPackets(received, predicate, child, label, timeoutMs),
  };
}

function openTestDatabase(databasePath) {
  const database = new DatabaseSync(databasePath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

function readGameState(database, userId) {
  const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  return JSON.parse(row.game_state || '{}');
}

function decodeOrders(packets) {
  return packets.filter((packet) => packet.code === 153)
    .map((packet) => gameProto.battle.AttackOrderMsg.decode(packet.body));
}

async function openChimeraFight(fixture) {
  const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
  assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
  assert.equal(Number(chimeraSpawn.level), 160);
  const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera talent fight');
  const bossRole = (prepare.heros || [])
    .filter((entry) => Number(entry.side) === 2)
    .find((entry) => Number(entry.maxHp) === CHIMERA_MAX_HP);
  assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
  const chimeraLivingId = Number(bossRole.livingId) || 0;
  assert.ok(chimeraLivingId > 0, 'the Chimera must have a livingId');
  fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  return { prepare, beforeFight, chimeraLivingId };
}

const PREDATOR_MAX_HP = 22_500_000;

// The Scorching Predator (spawn 423, hero template 16260) is the
// EffCriValue target instead of the Chimera: the Chimera's
// CriticalResistance 6000 floors this fixture hero's chance at the 2%
// minimum even WITH the +25 Boost, so the boost would be invisible in
// the logged chance there. The Predator's 4000 keeps the boosted chance
// above the floor while the unboosted chance sits at/below it — the
// +25 is directly visible in the logged chances.
async function openPredatorFight(fixture) {
  const predatorSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 423);
  assert.ok(predatorSpawn, 'the Scorching Predator must have a live spawn on the Wilds map');
  assert.equal(Number(predatorSpawn.level), 160);
  const { prepare, beforeFight } = await fixture.attackWilds(predatorSpawn, 'predator talent fight');
  const bossRole = (prepare.heros || [])
    .filter((entry) => Number(entry.side) === 2)
    .find((entry) => Number(entry.maxHp) === PREDATOR_MAX_HP);
  assert.ok(bossRole, 'the Predator hero role must be in the BattlePrepareMsg');
  const predatorLivingId = Number(bossRole.livingId) || 0;
  assert.ok(predatorLivingId > 0, 'the Predator must have a livingId');
  fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  return { prepare, beforeFight, chimeraLivingId: predatorLivingId };
}

async function collectOrders(fixture, beforeFight, predicate, timeoutMs = 90000) {
  const waitDeadline = Date.now() + timeoutMs;
  let orders = [];
  while (Date.now() < waitDeadline) {
    orders = decodeOrders(fixture.received.slice(beforeFight));
    if (predicate(orders)) break;
    await sleep(500);
  }
  return orders;
}

// The crit events the server logged for one skill's casts (events
// table, written by addEvent on every crit). Read before fixture.stop()
// deletes the temp dir. Returns the first logged event for skillId:
// { chance, forceHit, criticalResistance } — the raw stats let the
// test recompute the expected chance instead of trusting it.
function readCritEvent(fixture, skillId) {
  const database = openTestDatabase(path.join(fixture.dataDir, 'game.sqlite'));
  try {
    const rows = database.prepare(
      "SELECT details_json FROM events WHERE name = 'tutorial-battle-critical-hit'",
    ).all();
    for (const row of rows) {
      const details = JSON.parse(row.details_json || '{}');
      if (Number(details.skillId) === Number(skillId)) {
        return {
          chance: Number(details.chance),
          forceHit: Number(details.forceHit) || 0,
          criticalResistance: Number(details.criticalResistance) || 0,
        };
      }
    }
    return null;
  } finally {
    database.close();
  }
}

// The crit chance the engine computes (combat-mechanics.js
// critChancePercent): base 5% + (ForceHit - CriticalResistance)/150,
// clamped to [2, 75]. Used to recompute the expected logged chance
// from the event's own stats.
function expectedCritChance(forceHit, criticalResistance, bonus = 0) {
  const raw = 5 + (Number(forceHit) - Number(criticalResistance)) / 150 + bonus;
  return Math.min(75, Math.max(2, raw));
}

// Cast one skill (retry until the order lands) and return its order.
async function castSkillOnce(fixture, prepare, beforeFight, skillId, timeoutMs = 90000) {
  const sendSkillOrder = () => {
    try {
      fixture.send(10008, gameProto.battle.UseSkillMsg, {
        battleId: prepare.battleId, heroId: 1, skillId,
      });
    } catch {}
  };
  sendSkillOrder();
  const orderRetry = setInterval(sendSkillOrder, 700);
  const orders = await collectOrders(fixture, beforeFight, (list) => list
    .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === skillId), timeoutMs);
  clearInterval(orderRetry);
  const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
    && Number(order.orderId) === skillId);
  assert.ok(castIndex >= 0, `the hero must cast ${skillId} (orderId ${skillId})`);
  return orders[castIndex];
}

test('EffCriValue (Boost): Deep Freeze rank 5 crits 25 points more often than Multi-shot rank 5', {
  timeout: 180000,
}, async (t) => {
  // Deep Freeze 21251 (SonType 212, rank 5) has the Boost row 92125
  // (+25 crit); Multi-shot 20851 (SonType 208, rank 5) has no Boost.
  // Both fixtures are the same hero/gear/Predator, so the base chance
  // is identical — the expected logged chance is recomputed from the
  // event's own forceHit/criticalResistance, which also proves no
  // hidden crit-rate modifier is in play (the control must match its
  // recomputed base exactly). The fixture must discriminate: if the
  // boosted expectation equalled the base, the test would pass
  // vacuously, so that is asserted first.
  const deepFreeze = await startFixtureServer(t, 'boost-crit-212', 160, { 11: 21251 }, 0);
  let deepFreezeEvent = null;
  try {
    const { prepare, beforeFight } = await openPredatorFight(deepFreeze);
    await castSkillOnce(deepFreeze, prepare, beforeFight, 21251);
    deepFreezeEvent = readCritEvent(deepFreeze, 21251);
    assert.ok(deepFreezeEvent, 'Deep Freeze must log a crit event (random 0.0 crits)');
  } finally {
    await deepFreeze.stop();
  }
  const multiShot = await startFixtureServer(t, 'boost-crit-208', 160, { 11: 20851 }, 0);
  try {
    const { prepare, beforeFight } = await openPredatorFight(multiShot);
    await castSkillOnce(multiShot, prepare, beforeFight, 20851);
    const multiShotEvent = readCritEvent(multiShot, 20851);
    assert.ok(multiShotEvent, 'Multi-shot must log a crit event (random 0.0 crits)');
    const expectedBase = expectedCritChance(multiShotEvent.forceHit, multiShotEvent.criticalResistance);
    assert.equal(multiShotEvent.chance, expectedBase,
      `Multi-shot chance (${multiShotEvent.chance}) must equal its recomputed base (${expectedBase})`);
    const expectedBoosted = expectedCritChance(
      deepFreezeEvent.forceHit, deepFreezeEvent.criticalResistance, 25);
    assert.ok(expectedBoosted > expectedBase,
      `the fixture must discriminate: boosted (${expectedBoosted}) must exceed base (${expectedBase})`);
    assert.equal(deepFreezeEvent.chance, expectedBoosted,
      `Deep Freeze chance (${deepFreezeEvent.chance}) must be the base + 25 (${expectedBoosted})`);
    assert.deepEqual(multiShot.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await multiShot.stop();
  }
});

test('Type 525 (Master of Archery): rank 5 seeds the +30% crit DMG status and raises crit damage', {
  timeout: 180000,
}, async (t) => {
  // Same cast (Multi-shot 20851) in both fixtures; the only difference
  // is the learned passive 22151 (Master of Archery rank 5, buffer
  // 22151: AttackType 525, ValuePercent 30, permanent).
  const withMastery = await startFixtureServer(t, 'mastery-525-on', 160, { 11: 20851 }, 0, true, '22151');
  let damageWith = null;
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(withMastery);
    const heroRole = (prepare.heros || []).find((entry) => Number(entry.livingId) === 1);
    assert.ok(heroRole, 'the hero must be in the BattlePrepareMsg');
    const seeded = (heroRole.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 22151);
    assert.ok(seeded, `the 22151 Master of Archery status must be seeded in prepare; got ${JSON.stringify(heroRole.buffers)}`);
    const cast = await castSkillOnce(withMastery, prepare, beforeFight, 20851);
    const hits = (cast.damages || [])
      .filter((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(hits.length > 0, 'Multi-shot must damage the Chimera');
    damageWith = Math.max(...hits.map((result) => Number(result.damageValue)));
  } finally {
    await withMastery.stop();
  }
  const withoutMastery = await startFixtureServer(t, 'mastery-525-off', 160, { 11: 20851 }, 0);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(withoutMastery);
    const heroRole = (prepare.heros || []).find((entry) => Number(entry.livingId) === 1);
    assert.ok(heroRole, 'the hero must be in the BattlePrepareMsg');
    const seeded = (heroRole.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 22151);
    assert.ok(!seeded, 'the 22151 status must NOT be seeded without the passive');
    const cast = await castSkillOnce(withoutMastery, prepare, beforeFight, 20851);
    const hits = (cast.damages || [])
      .filter((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(hits.length > 0, 'Multi-shot must damage the Chimera');
    const damageWithout = Math.max(...hits.map((result) => Number(result.damageValue)));
    const ratio = damageWith / damageWithout;
    // 1.30 with no Tenacity softening, ~1.18 at the 50% cap — the
    // bounded assertion proves the +30% lands without pinning the
    // Chimera's exact Tenacity.
    assert.ok(ratio > 1.15 && ratio < 1.35,
      `crit damage with Master of Archery (${damageWith}) must be ~30% above without (${damageWithout}); ratio ${ratio}`);
    assert.deepEqual(withoutMastery.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await withoutMastery.stop();
  }
});
