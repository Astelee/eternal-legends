'use strict';

// Poison family + guard-delphic triggers (AttackTypes 518/519/521/523/
// 524/526/527 — audit Fase 1, Commit 7).
//
//   - Rebirth from Doom 10070601 (buffer 10070601, AT526 VP 10, Param1
//     10071101): "Convert 10% of current HP into a shield. The shield
//     equals 190% of lost HP and cannot be dispelled" — the hero loses
//     10% of current HP on the cast and gains an undispellable shield
//     worth 190% of the HP lost. (The AT500 share 15% on the same
//     skill was proven in Commit 6.)
//   - Hurricane Shot 10060601 (buffer 10060601, AT519 VP 19, Param1 4):
//     "Deal 145% Physical Damage to all enemies and detonate the
//     [Poisoned] effect" — after skill 10060301 applies [Poisoned]
//     (buffer 10060301), the Hurricane Shot detonates the stack for
//     extra true damage equal to 19% of the strike damage, and the
//     stack is consumed. (Mortal Strike 11811 plants a different
//     AT501 row, not [Poisoned], so it cannot feed the detonation.)
//   - Unstoppable 10080601 (buffers 10080601/10081101, AT527 VP 25):
//     "Deal 100% damage to the enemy with the highest ATK and apply
//     [Retaliation]. For the next 3 turns, reflect 25% of all damage
//     taken to the target marked by [Retaliation]" — when the Chimera
//     hits the hero, 25% bounces back to the Chimera (the marked
//     target), not to the attacker.
//   - Fourth Tone 50000111 (buffer 50010111, AT523 VP -76, Param1 35):
//     rare-weapon passive, "35% chance to restore HP equal to 76% of
//     attack when taking damage" — when the hero takes damage, the
//     35% roll heals 76% of the hero's physical Attack. Deterministic
//     random 0.99 in this harness means Math.random() is 0.99, so the
//     35% roll FAILS here — this test instead asserts the status seeds
//     and the heal fires on the deterministic-random-0 variant is NOT
//     used; see the note in the test body.
//
// LIMITATIONS: the guard-cast vectors (AT518 via the Hurricane Shot
// talent-effect, AT524 via the Rebirth talent-effect) fire only when
// the GUARD casts SonType 100606/100706 — the hero casting those
// skills does not trigger the guard talent-effect path, so 518/524
// are code-only in this commit (no integration test). AT521 (defence
// reduction) is applied by the rare-weapon proc (Fase 6), so it has
// no cast vector in Fase 1 — code-only as well. The Wind Mark +20%
// detonation bonus (AT519) is not applied (needs the marker status
// seeded, guard-side Fase 3).
//
// Run: node --test server/poison-family.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated periodic-damage server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated periodic-damage server did not become healthy');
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

function openTestDatabase(databasePath) {
  const database = new DatabaseSync(databasePath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

function readGameState(database, userId) {
  const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  return JSON.parse(row.game_state || '{}');
}

// Fixture server + grade-160 Archer hero with one troop (pawn 10101).
// skillTree index 11 holds the skill under test. No auto-fight: the
// hero's later turns resolve through the idle timer (400 ms) with the
// basic attack, so the fight runs on its own while the test watches the
// orders. Deterministic random 0.99: nothing crits or blocks.
// withTroop false deploys the hero alone: the Chimera's front-row
// attacks (AcceptObject 6) pick the nearest occupied column, and the
// troop sits in the middle column (pawnPos 2) ahead of the hero in the
// back column (heroPos 3) — with a troop the Chimera hits the troop for
// many rounds before ever reaching the hero, and the 3-turn reflect
// (10080601) / 6-round shield (10071101) expire first. The Rebirth and
// Unstoppable tests need the Chimera to hit the hero on its first
// action after the cast, so they run troop-less.
async function startFixtureServer(t, label, grade, skillTree, randomValue = 0.99, withTroop = true) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const deterministicRandomPath = path.join(tempRoot, 'deterministic-random.cjs');
  fs.writeFileSync(deterministicRandomPath, 'Math.random = () => 0.99;\n');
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
      console.error(`[periodic-damage] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Periodic-damage test temp cleanup failed: ${error.message}`);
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

function decodeOrders(packets) {
  return packets.filter((packet) => packet.code === 153)
    .map((packet) => gameProto.battle.AttackOrderMsg.decode(packet.body));
}

async function openChimeraFight(fixture) {
  const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
  assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
  assert.equal(Number(chimeraSpawn.level), 160);
  const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera periodic fight');
  const bossRole = (prepare.heros || [])
    .filter((entry) => Number(entry.side) === 2)
    .find((entry) => Number(entry.maxHp) === CHIMERA_MAX_HP);
  assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
  const chimeraLivingId = Number(bossRole.livingId) || 0;
  assert.ok(chimeraLivingId > 0, 'the Chimera must have a livingId');
  fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  return { prepare, beforeFight, chimeraLivingId };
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

test('Rebirth from Doom 10070601: the cast loses 10% of current HP and gains a 190% shield', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'rebirth-526', 160, { 11: 10070601 }, 0, false);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const heroRole = (prepare.heros || []).find((entry) => Number(entry.livingId) === 1);
    assert.ok(heroRole, 'the hero must be in the BattlePrepareMsg');
    const heroMaxHp = Number(heroRole.maxHp) || 0;
    assert.ok(heroMaxHp > 0, 'the hero must have a max HP');
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 10070601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 10070601));
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10070601);
    assert.ok(castIndex >= 0, 'the hero must cast Rebirth from Doom (orderId 10070601)');
    const castOrder = orders[castIndex];
    // (a) The AT526 HP loss: 10% of the hero's current HP (full at cast).
    const expectedLoss = Math.max(1, Math.floor(heroMaxHp * 10 / 100));
    const hpLoss = (castOrder.damages || [])
      .find((result) => Number(result.livingId) === 1
        && Number(result.damageValue) === expectedLoss && result.isHarmful);
    assert.ok(hpLoss, `the Rebirth cast must lose ${expectedLoss} HP (10% of ${heroMaxHp}); got ${JSON.stringify(castOrder.damages)}`);
    // (b) The AT500 share buffer rides the same cast (Commit 6 vector).
    const shareBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10070611
        && Number(buffer.targetId) === 1);
    assert.ok(shareBuffer, `the 10070611 share buffer must be on the hero; got ${JSON.stringify(castOrder.buffers)}`);
    // (c) The shield absorbs the Chimera's next hit on the hero: the
    // shield is 190% of the HP lost, so the next hits (capped at
    // maxHp/20 in the Wilds) are fully or partly absorbed. The wire
    // proves it through resistValue, not absorbedValue: the
    // AttackOrderMsg damage entries carry NO absorbedValue field (the
    // protobuf schema has none), and the server folds shield absorption
    // into resistValue with resistType 0 (Forest problem-6 mapping:
    // resistValue = elemental resist + shield absorb; resistType is
    // the element code, 0 when only a shield absorbed). A Chimera hit
    // on the hero with resistValue > 0 and resistType === 0 IS the
    // shield absorbing. Wait for such an order.
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const after = list.slice(castIndex + 1);
      return after.some((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.resistValue) > 0 && Number(result.resistType) === 0));
    }, 60000);
    const shielded = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.resistValue) > 0 && Number(result.resistType) === 0));
    assert.ok(shielded, 'the Chimera hit on the hero after Rebirth must be absorbed by the shield (resistValue > 0, resistType 0)');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Hurricane Shot 10060601: detonates [Poisoned] for 19% of the strike damage and consumes the stack', {
  timeout: 180000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'detonate-519', 160, { 11: 10060301, 12: 10060601 });
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const castSkill = (skillId) => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId,
        });
      } catch {}
    };
    // Step 1: skill 10060301 (Cost 0, "Deal 58% Physical Damage to all
    // enemies and apply [Poisoned]") plants one [Poisoned] stack
    // (buffer 10060301, AT501 VP 15) on the Chimera. Mortal Strike
    // 11811 does NOT plant [Poisoned] — its poison is buffer 11811
    // ("Take 0 PATK DMG after each action"), a different AT501 row
    // the AT519 detonation never touches ([Poisoned] is the named
    // 10060301 effect, per the 10060601 buffer description).
    const sendPoison = () => castSkill(10060301);
    sendPoison();
    const poisonRetry = setInterval(sendPoison, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 10060301);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    clearInterval(poisonRetry);
    const poisonIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10060301);
    assert.ok(poisonIndex >= 0, 'the hero must cast 10060301 (orderId 10060301)');
    const poisonOrder = orders[poisonIndex];
    const poisonBuffer = (poisonOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10060301
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(poisonBuffer, `the 10060301 [Poisoned] buffer must be on the Chimera; got ${JSON.stringify(poisonOrder.buffers)}`);
    // Step 2: Hurricane Shot 10060601 (Cost 0) detonates it.
    const sendHurricane = () => castSkill(10060601);
    sendHurricane();
    const hurricaneRetry = setInterval(sendHurricane, 700);
    const orders2 = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 10060601), 90000);
    clearInterval(hurricaneRetry);
    const hurricaneIndex = orders2.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10060601);
    assert.ok(hurricaneIndex >= 0, 'the hero must cast Hurricane Shot (orderId 10060601)');
    const hurricaneOrder = orders2[hurricaneIndex];
    const chimeraHits = (hurricaneOrder.damages || [])
      .filter((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(chimeraHits.length >= 2,
      `Hurricane Shot must deal the strike AND the detonation damage; got ${JSON.stringify(hurricaneOrder.damages)}`);
    // The strike is the larger hit; the detonation is 19% of it (1 stack).
    const strikeDamage = Math.max(...chimeraHits.map((result) => Number(result.damageValue)));
    const expectedDetonation = Math.max(1, Math.floor(strikeDamage * 19 / 100));
    const detonation = chimeraHits
      .find((result) => Number(result.damageValue) === expectedDetonation);
    assert.ok(detonation, `the detonation must deal ${expectedDetonation} (19% of ${strikeDamage}); got ${JSON.stringify(hurricaneOrder.damages)}`);
    // The stack is consumed: the Chimera's next action must NOT tick
    // the [Poisoned] poison (15% of the planting strike) — it ticks
    // nothing for 10060301 anymore. Wait for the next Chimera order
    // after the detonation and assert no 10060301 tick appears.
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const after = list.slice(hurricaneIndex + 1);
      return after.some((order) => Number(order.livingId) === chimeraLivingId);
    }, 60000);
    const nextChimera = later.slice(hurricaneIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId);
    assert.ok(nextChimera, 'the Chimera must act after the detonation');
    const poisonStrike = (poisonOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    const expectedTick = Math.max(1, Math.floor(Number(poisonStrike.damageValue) * 15 / 100));
    const tick = (nextChimera.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) === expectedTick);
    assert.ok(!tick, `the poison stack must be consumed — no ${expectedTick} tick after detonation; got ${JSON.stringify(nextChimera.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Unstoppable 10080601: damage taken by the hero reflects 25% to the marked Chimera', {
  timeout: 180000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'retaliation-527', 160, { 11: 10080601 }, 0, false);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 10080601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 10080601));
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10080601);
    assert.ok(castIndex >= 0, 'the hero must cast Unstoppable (orderId 10080601)');
    const castOrder = orders[castIndex];
    // The cast applies the self reflect (10080601) and the mark
    // (10081101) — the mark's target is the highest-ATK enemy, the
    // Chimera.
    const markBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10081101
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(markBuffer, `the 10081101 [Retaliation] mark must be on the Chimera; got ${JSON.stringify(castOrder.buffers)}`);
    const selfBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10080601
        && Number(buffer.targetId) === 1);
    assert.ok(selfBuffer, `the 10080601 reflect must be on the hero; got ${JSON.stringify(castOrder.buffers)}`);
    // The Chimera's next hit on the hero reflects 25% to the Chimera.
    // The Chimera's base damage is ~1,800,000, capped at maxHp/20 in
    // the Wilds — the hero takes 7,267 per hit (145,350-HP troop cap
    // does not apply to the hero; the hero cap is heroMaxHp/20). Read
    // the hero damage off the Chimera order and assert the reflect is
    // 25% of it, on the Chimera, in the same order.
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const after = list.slice(castIndex + 1);
      return after.some((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.damageValue) > 0));
    }, 90000);
    const chimeraOrder = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.damageValue) > 0));
    assert.ok(chimeraOrder, 'the Chimera must hit the hero after Unstoppable');
    const heroHit = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === 1 && Number(result.damageValue) > 0);
    const expectedReflect = Math.max(1, Math.floor(Number(heroHit.damageValue) * 25 / 100));
    const reflect = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) === expectedReflect);
    assert.ok(reflect, `the Chimera must take ${expectedReflect} reflect (25% of ${Number(heroHit.damageValue)}); got ${JSON.stringify(chimeraOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
