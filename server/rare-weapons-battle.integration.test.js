'use strict';

// Rare-weapon SKILLS in combat (audit Fase 6, §12 — P9 wired only their
// ATTRIBUTES). All four families, proven in real Wilds fights on the
// Red Claw pawn army (node 601), whose stacks survive the weak hero's
// basic attacks long enough to measure:
//
//   - Geiboruga 50000031 (Type 4, star 1): "For every 10% HP lost,
//     increase damage dealt by 2%." The hero's basic-attack damage on
//     the same pawn stack rises as the pawns wear his HP down.
//   - Moer Attack 50000041 (Type 5, star 1): "Gain Furious Power when
//     crit, increase damage dealt by 7%, stacks up to 3, last for 2
//     turns." With deterministic random 0.01 every hero attack crits,
//     so the damage ratios are 1.07 / 1.14 / 1.21 after 1 / 2 / 3 crits.
//   - Geiboriga 50000051 (Type 6, star 1): "After killing an enemy,
//     increase damage dealt by 17% for 3 turns. Trigger a maximum of
//     once each battle." A geared hero with a 1-unit troop kills the
//     four pawn stacks one by one; exactly one hero order in the whole
//     fight carries the 500100511 buffer.
//   - Geigarig 50000091 (Type 10, star 1): "30% chance to reduce the
//     target's defense by 4% for 3 turns when skill dealing damage."
//     With deterministic random 0.05 the 30% roll hits, and the hero's
//     first basic attack carries the 500100911 buffer on the pawn.
//
// LIMITATIONS: the Geigarig 30% roll uses Math.random in the trigger
// block (no injectable random), so the integration test pins it with a
// 0.05 stub — a live fight rolls the real 30%. The Geigarig damage
// increase is asserted only as non-decreasing (a 4% defence cut moves
// a ~87 hit by 1-2 points, inside integer rounding). The Moer
// description says "2 turns" but the buffer's ValidCount is 3 — the
// table is the truth (the status lasts 3 rounds).
//
// Run: node --test server/rare-weapons-battle.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated rare-weapons server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated rare-weapons server did not become healthy');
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

// Fixture server + grade-160 Archer hero. Options:
//   weak: no gear, 1-unit troop (the pawn target must survive to act).
//   troops: explicit troop count (0 = the hero fights alone).
//   gear: equip the +80 gear (default: !weak).
//   randomValue: the Math.random stub (0.99 = nothing crits or blocks).
//   rareWeaponInfo: the equipped rare weapons, e.g.
//     [{ tempId: 400, type: 4, level: 0, index: 0, holePos: -1 }].
// No auto-fight: the hero's turns resolve through the idle timer
// (400 ms) with the basic attack, so the fight runs on its own while
// the test watches the orders.
async function startFixtureServer(t, label, options = {}) {
  const {
    weak = false, troops = null, gear = null, randomValue = 0.99,
    rareWeaponInfo = [],
  } = options;
  const grade = 160;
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
      console.error(`[rare-weapons] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Rare-weapons test temp cleanup failed: ${error.message}`);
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
  const troopCount = troops !== null ? troops : (weak ? 1 : 900);
  gameState.armyPawns = troopCount > 0
    ? [{ site: 0, templateId: 10101, count: troopCount }] : [];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gameState.heroRage = 100;
  gameState.skillTree = {};
  gameState.rareWeaponInfo = rareWeaponInfo;
  const equipped = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  if (gear ?? !weak) {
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

async function openPawnFight(fixture, nodeTemplateId) {
  const spawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === nodeTemplateId);
  assert.ok(spawn, `wilds spawn ${nodeTemplateId}`);
  const { prepare, beforeFight } = await fixture.attackWilds(spawn, 'pawn rare-weapon fight');
  assert.equal((prepare.heros || []).filter((entry) => Number(entry.side) === 2).length, 0,
    `node ${nodeTemplateId} has no enemy hero (boss)`);
  const enemyPawns = (prepare.soldiers || []).filter((entry) => Number(entry.side) === 2);
  assert.ok(enemyPawns.length > 0, 'the pawn army must field stacks');
  fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  return { prepare, beforeFight, enemyPawns };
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

function heroBasicDamages(orders, targetLivingId) {
  return orders
    .filter((order) => Number(order.livingId) === 1)
    .map((order) => (order.damages || [])
      .find((result) => Number(result.livingId) === targetLivingId
        && Number(result.damageValue) > 0))
    .filter(Boolean)
    .map((result) => Number(result.damageValue));
}

function bufferOnOrder(order, templateId, targetId) {
  return (order.buffers || [])
    .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === templateId
      && (targetId === undefined || Number(buffer.targetId) === targetId));
}

test('Geiboruga 50000031: the hero basic attack deals more as his HP falls (+2% per 10% lost)', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'geiboruga-512', {
    weak: true, troops: 0,
    rareWeaponInfo: [{ tempId: 400, type: 4, level: 0, index: 0, holePos: -1 }],
  });
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const heroRow = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    assert.ok(heroRow, 'the hero must be in the BattlePrepareMsg');
    const heroMaxHp = Number(heroRow.maxHp) || 0;
    assert.ok(heroMaxHp > 0, 'the hero must have a max HP');
    const firstStack = enemyPawns[0];
    const targetId = Number(firstStack.livingId) || 0;
    assert.ok(targetId > 0, 'the first pawn stack must have a livingId');
    // Five hero basic attacks on the same stack: the four pawn stacks
    // hit the hero every round, so his HP — and his damage — must rise
    // through the fight (round 1 at full HP, +0%; by round 5 at least
    // 20% lost, +4% or more).
    const orders = await collectOrders(fixture, beforeFight, (list) =>
      heroBasicDamages(list, targetId).length >= 5);
    const damages = heroBasicDamages(orders, targetId);
    assert.ok(damages.length >= 5, `the hero must land 5 basic attacks; got ${damages.join(',')}`);
    const firstFive = damages.slice(0, 5);
    for (let index = 1; index < firstFive.length; index += 1) {
      assert.ok(firstFive[index] >= firstFive[index - 1],
        `damage must not fall as HP falls (${firstFive.join(',')})`);
    }
    assert.ok(firstFive[4] > firstFive[0],
      `the 5th attack (${firstFive[4]}) must beat the 1st (${firstFive[0]}); got ${firstFive.join(',')}`);
    assert.ok(firstFive[4] >= firstFive[0] * 1.04,
      `by round 5 the hero must have lost 20%+ HP (+4%): ${firstFive.join(',')}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

// Note on the stack count: a Furious Power stack applied in round R
// lasts rounds R..R+2 (ValidCount 3, expiresRound = R + 3 - 1), and the
// hero attacks once per round — so the 4th attack carries the stacks
// from rounds 2 and 3 only (the round-1 stack expired): the steady
// state is 2 stacks (1.14x), not 3. The PressCount-3 cap is reachable
// only with two crits in one round (a multi-hit skill, a counterattack).
// The unit test pins the cap itself (maxStacks 3); this test proves the
// stacking and the duration in a real fight.
test('Moer Attack 50000041: crits stack Furious Power +7% each, to 1.07x then 1.14x steady', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'moer-oncrit', {
    weak: true, randomValue: 0.01,
    rareWeaponInfo: [{ tempId: 500, type: 5, level: 0, index: 0, holePos: -1 }],
  });
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const firstStack = enemyPawns[0];
    const targetId = Number(firstStack.livingId) || 0;
    assert.ok(targetId > 0, 'the first pawn stack must have a livingId');
    const orders = await collectOrders(fixture, beforeFight, (list) =>
      heroBasicDamages(list, targetId).length >= 5);
    const damages = heroBasicDamages(orders, targetId);
    assert.ok(damages.length >= 5, `the hero must land 5 basic attacks; got ${damages.join(',')}`);
    const [first, second, third, fourth, fifth] = damages;
    // Every attack crits (random 0.01), so the crit multiplier cancels
    // and the ratios are the Furious Power stacks alone.
    const closeTo = (actual, expected) => Math.abs(actual - expected) < 0.015;
    assert.ok(closeTo(second / first, 1.07),
      `2nd attack must be 1.07x the 1st (${first} -> ${second})`);
    assert.ok(closeTo(third / first, 1.14),
      `3rd attack must be 1.14x the 1st (${first} -> ${third})`);
    assert.ok(closeTo(fourth / first, 1.14),
      `4th attack must stay 1.14x the 1st (round-1 stack expired; ${first} -> ${fourth})`);
    assert.ok(closeTo(fifth / first, 1.14),
      `5th attack must stay 1.14x the 1st (steady state; ${first} -> ${fifth})`);
    // The 2nd order carries the Furious Power status on the hero.
    const heroOrders = orders.filter((order) => Number(order.livingId) === 1);
    assert.ok(heroOrders.length >= 2, 'the hero must act twice');
    const furious = bufferOnOrder(heroOrders[1], 500100411, 1);
    assert.ok(furious, `the 2nd hero order must carry the 500100411 Furious Power buffer; got ${JSON.stringify(heroOrders[1].buffers)}`);
    assert.equal(Number(furious.curTurn), 3, 'Furious Power lasts 3 turns (the buffer ValidCount)');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Geiboriga 50000051: one kill grants +17% once per battle (exactly one 500100511 buffer)', {
  timeout: 180000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'geiboriga-onkill', {
    weak: false, troops: 1, gear: true,
    rareWeaponInfo: [{ tempId: 600, type: 6, level: 0, index: 0, holePos: -1 }],
  });
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    assert.equal(enemyPawns.length, 4, 'node 601 fields four pawn stacks');
    // Wait until every pawn stack is dead (the fight ends) or the
    // timeout: the geared hero kills the stacks one by one, the 1-unit
    // troop barely helps, so the hero lands the kills.
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const heroOrders = list.filter((order) => Number(order.livingId) === 1);
      const killBuffers = heroOrders.filter((order) => bufferOnOrder(order, 500100511, 1));
      if (killBuffers.length === 0) return false;
      // The fight is over when no enemy order has arrived for a while
      // after the last kill — approximate by waiting for 4 hero orders
      // after the kill order, which covers the remaining stacks.
      const killIndex = heroOrders.indexOf(killBuffers[killBuffers.length - 1]);
      return heroOrders.length >= killIndex + 5;
    }, 170000);
    const heroOrders = orders.filter((order) => Number(order.livingId) === 1);
    const killBuffers = heroOrders.filter((order) => bufferOnOrder(order, 500100511, 1));
    assert.equal(killBuffers.length, 1,
      `exactly one hero order must carry the 500100511 kill bonus (once per battle); got ${killBuffers.length}`);
    const killBuffer = bufferOnOrder(killBuffers[0], 500100511, 1);
    assert.equal(Number(killBuffer.curTurn), 3, 'the kill bonus lasts 3 turns');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Geigarig 50000091: a damaging skill rolls the 30% defence break (500100911 on the pawn)', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'geigarig-521', {
    weak: true, randomValue: 0.05,
    rareWeaponInfo: [{ tempId: 1000, type: 10, level: 0, index: 0, holePos: -1 }],
  });
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const firstStack = enemyPawns[0];
    const targetId = Number(firstStack.livingId) || 0;
    assert.ok(targetId > 0, 'the first pawn stack must have a livingId');
    const orders = await collectOrders(fixture, beforeFight, (list) =>
      heroBasicDamages(list, targetId).length >= 2);
    const heroOrders = orders.filter((order) => Number(order.livingId) === 1);
    assert.ok(heroOrders.length >= 1, 'the hero must act');
    const firstOrder = heroOrders[0];
    const breakBuffer = bufferOnOrder(firstOrder, 500100911, targetId);
    assert.ok(breakBuffer,
      `the hero's first attack must carry the 500100911 defence-break buffer on the pawn; got ${JSON.stringify(firstOrder.buffers)}`);
    assert.equal(Number(breakBuffer.curTurn), 3, 'the defence break lasts 3 turns');
    // The -4% defence must not lower the hero's damage on the next hit.
    const damages = heroBasicDamages(orders, targetId);
    assert.ok(damages.length >= 2, `the hero must land 2 basic attacks; got ${damages.join(',')}`);
    assert.ok(damages[1] >= damages[0],
      `the 2nd attack (${damages[1]}) must not be weaker than the 1st (${damages[0]}) after the defence break`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
