'use strict';

// Periodic damage (AttackType 33 negative, AttackType 501, bleed family
// 300-309/400-409 — audit Fase 1, §2): the ticks that never fired.
//
//   - Bleed Lv. 6 (skill 305, UseWay 2): "When dealing DMG, inflicts
//     Bleed on the targets, causing them to take 25% DMG when taking
//     action for 5 turns" — the hero's basic attack inflicts the bleed
//     on the Chimera (25% of the strike damage) and the Chimera ticks
//     it on its next action.
//   - Cursed Arrows 21711 (buffer 21711, AT33 AW1 VP -2 VC 3): "Deal
//     true DMG equal to 2% of the maximum HP each round for 3 rounds" —
//     the Chimera ticks 1,440,000 (2% of 72,000,000) on its next action.
//   - Mortal Strike 11811 (buffer 11811, AT501 VP 40 VC 3): "cause the
//     target to lose HP equal to 40% of PDMG after each action for 3
//     rounds" — the Chimera ticks 40% of the strike damage on its next
//     action. This is the NON-guard poison model (guard Poison Arrow
//     still uses the guard's PATK).
//   - Chaos Rune 9603 (companion buffer 9600, AT33 AW4 VP -10): the cast
//     now deals 10% of max HP as true damage — 7,200,000 on the
//     72,000,000-HP Chimera — instead of the 318 the strike alone dealt
//     before Commit 4.
//
// LIMITATIONS (boss exclusion): Cursed Arrows says "ineffective against
// boss" and the rune companions share the same family of exclusions, but
// the engine has no boss detector (no isBoss flag, no boss field on pawn
// templates), so the effects land on the Chimera here like every other
// "excluding boss" effect lands today. The exclusion needs the boss
// detector design decision — it is NOT silently implemented here. The
// tests prove the tick/damage mechanics, not the exclusion.
//
// Run: node --test server/periodic-damage.integration.test.js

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
async function startFixtureServer(t, label, grade, skillTreeId, weak = false) {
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
  // Weak fixture (audit Fase 6, §10): no gear, a 1-unit troop. A pawn
  // target must survive to its next action for its tick to be observed;
  // a geared grade-160 hero one-shots a 2-unit stack before it acts.
  gameState.armyPawns = [{ site: 0, templateId: 10101, count: weak ? 1 : 900 }];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gameState.heroRage = 100;
  gameState.skillTree = { 11: skillTreeId };
  const equipped = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  if (!weak) {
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

async function openPawnFight(fixture, nodeTemplateId) {
  const spawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === nodeTemplateId);
  assert.ok(spawn, `wilds spawn ${nodeTemplateId}`);
  const { prepare, beforeFight } = await fixture.attackWilds(spawn, 'pawn periodic fight');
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

test('Bleed Lv. 6 (305): the hero basic attack inflicts the bleed and the Chimera ticks 25% of the strike', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'bleed-inliction', 160, 305);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    // No skill order: the hero's first turn resolves through the 400 ms
    // idle timer with the basic attack. Wait for the hero's first order
    // and the Chimera's first order after it.
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const heroIndex = list.findIndex((order) => Number(order.livingId) === 1);
      if (heroIndex < 0) return false;
      return list.slice(heroIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    const heroIndex = orders.findIndex((order) => Number(order.livingId) === 1);
    assert.ok(heroIndex >= 0, 'the hero must act first with the basic attack');
    const heroOrder = orders[heroIndex];
    const strike = (heroOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(strike, `the hero basic attack must hit the Chimera; got ${JSON.stringify(heroOrder.damages)}`);
    const strikeDamage = Number(strike.damageValue);
    assert.ok(strikeDamage > 0, 'the strike must deal damage');

    // (a) The hero's order carries the 305 bleed buffer on the Chimera:
    // the infliction marker seeded at battle start fired on the strike.
    const bleedBuffer = (heroOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 305
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(bleedBuffer, `the 305 bleed buffer must be on the Chimera; got ${JSON.stringify(heroOrder.buffers)}`);

    // (b) The Chimera's next order ticks the bleed: 25% of the strike
    // damage (buffer 305's name: "take 25% DMG when taking action").
    const chimeraOrder = orders.slice(heroIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId);
    assert.ok(chimeraOrder, 'the Chimera must act after the hero');
    const expectedTick = Math.max(1, Math.floor(strikeDamage * 25 / 100));
    const tick = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) === expectedTick);
    assert.ok(tick, `the Chimera must tick ${expectedTick} (25% of ${strikeDamage}); got ${JSON.stringify(chimeraOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Cursed Arrows 21711: the Chimera ticks 2% of max HP (1,440,000) on its next action', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'dot-21711', 160, 21711);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 21711,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 21711);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 21711);
    assert.ok(castIndex >= 0, 'the hero must cast Cursed Arrows (orderId 21711)');
    const castOrder = orders[castIndex];
    // The cast is NOT necessarily the hero's first order: Cursed Arrows
    // costs 55 rage (Cost -55) and the hero starts the fight at low rage,
    // so the first turns are basic attacks until the rage is there — the
    // retry loop queues the cast for the turn it becomes affordable.
    // (Chaos Rune, Cost 0, fires on turn 1; a rage skill does not.)
    const dotBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 21711
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(dotBuffer, `the 21711 DoT buffer must be on the Chimera; got ${JSON.stringify(castOrder.buffers)}`);
    assert.equal(Number(dotBuffer.curTurn), 3, 'the Poison Curse lasts 3 turns');

    const chimeraOrder = orders.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId);
    assert.ok(chimeraOrder, 'the Chimera must act after the cast');
    const expectedTick = Math.floor(CHIMERA_MAX_HP * 2 / 100);
    const tick = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) === expectedTick);
    assert.ok(tick, `the Chimera must tick ${expectedTick} (2% of max HP); got ${JSON.stringify(chimeraOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Mortal Strike 11811: the Chimera ticks 40% of the strike damage (non-guard poison)', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'poison-11811', 160, 11811);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 11811,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 11811);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 11811);
    assert.ok(castIndex >= 0, 'the hero must cast Mortal Strike (orderId 11811)');
    const castOrder = orders[castIndex];
    // Like Cursed Arrows above, Mortal Strike costs rage (Cost -60), so
    // it fires on the turn the hero can afford it, not necessarily turn 1.
    const strike = (castOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(strike, `Mortal Strike must hit the Chimera; got ${JSON.stringify(castOrder.damages)}`);
    const poisonBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 11811
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(poisonBuffer, `the 11811 poison buffer must be on the Chimera; got ${JSON.stringify(castOrder.buffers)}`);

    const chimeraOrder = orders.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId);
    assert.ok(chimeraOrder, 'the Chimera must act after the cast');
    const expectedTick = Math.max(1, Math.floor(Number(strike.damageValue) * 40 / 100));
    const tick = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) === expectedTick);
    assert.ok(tick, `the Chimera must tick ${expectedTick} (40% of ${Number(strike.damageValue)}); got ${JSON.stringify(chimeraOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Chaos Rune 9603: the cast now deals 10% of max HP via its AT33 AW4 companion', {
  timeout: 120000,
}, async (t) => {
  // Audit Fase 6, §10: Chaos is "(ineffective on BOSS)", so this test
  // no longer casts on the Wilds Chimera (the Fase 1 version did — the
  // boss gate now rejects it). The 10% companion damage is proven here
  // on a Red Claw pawn (node 601): 10% of the pawn's max HP.
  const fixture = await startFixtureServer(t, 'aw4-9603', 160, 9603, true);
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 9603,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 9603));
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 9603);
    assert.ok(castIndex >= 0, 'the hero must cast Chaos Rune (orderId 9603)');
    const castOrder = orders[castIndex];
    const chaosBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9603);
    assert.ok(chaosBuffer, `the 9603 confusion buffer must be on the pawn; got ${JSON.stringify(castOrder.buffers)}`);
    const pawnId = Number(chaosBuffer.targetId) || 0;
    const pawnRow = enemyPawns.find((entry) => Number(entry.livingId) === pawnId);
    assert.ok(pawnRow, 'the confused pawn must be in the prepare list');
    const expected = Math.floor(Number(pawnRow.maxHp) * 10 / 100);
    const maxHpHit = (castOrder.damages || [])
      .find((result) => Number(result.livingId) === pawnId
        && Number(result.damageValue) === expected);
    assert.ok(maxHpHit, `the Chaos cast must deal ${expected} (10% of max HP ${pawnRow.maxHp}); got ${JSON.stringify(castOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Blood Rune 9801: the pawn ticks 100% of the 10% max-HP strike on its next action', {
  timeout: 120000,
}, async (t) => {
  // Audit Fase 6, §10 — Blood (AT305, VP 100 at rank 1, VC 2): the tick
  // is VP% of the originating strike, and the strike here is the 9800
  // companion's 10% max-HP true damage — so the pawn ticks 10% of its
  // max HP on each of its next 2 actions. (Before the fix the bleed
  // based on the rune skill's own strike damage of 1 and ticked 1.)
  const fixture = await startFixtureServer(t, 'blood-9801', 160, 9801, true);
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 9801,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 9801);
      if (castIndex < 0) return false;
      const cast = list[castIndex];
      const target = (cast.buffers || [])
        .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9801);
      if (!target) return false;
      const targetId = Number(target.targetId) || 0;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === targetId);
    });
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 9801);
    assert.ok(castIndex >= 0, 'the hero must cast Blood Rune (orderId 9801)');
    const castOrder = orders[castIndex];
    const bleedBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9801);
    assert.ok(bleedBuffer, `the 9801 bleed buffer must be on the pawn; got ${JSON.stringify(castOrder.buffers)}`);
    const pawnId = Number(bleedBuffer.targetId) || 0;
    const pawnRow = enemyPawns.find((entry) => Number(entry.livingId) === pawnId);
    assert.ok(pawnRow, 'the bled pawn must be in the prepare list');
    const pawnMaxHp = Number(pawnRow.maxHp) || 0;
    assert.ok(pawnMaxHp > 0, 'the pawn must have a max HP');
    // The strike is the 9800 companion's 10% max-HP true damage. The
    // cast order also carries the rune skill's own (mitigated) base hit,
    // so take the largest damage entry on the pawn, not the first.
    const strike = (castOrder.damages || [])
      .filter((result) => Number(result.livingId) === pawnId && Number(result.damageValue) > 0)
      .sort((a, b) => Number(b.damageValue) - Number(a.damageValue))[0];
    assert.ok(strike, `the cast must damage the pawn; got ${JSON.stringify(castOrder.damages)}`);
    const strikeDamage = Number(strike.damageValue);
    assert.equal(strikeDamage, Math.floor(pawnMaxHp * 10 / 100),
      `the strike must be 10% of max HP (${pawnMaxHp})`);
    // The pawn's next action ticks 100% of the strike.
    const pawnOrder = orders.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === pawnId);
    assert.ok(pawnOrder, 'the pawn must act after the cast');
    const tick = (pawnOrder.damages || [])
      .find((result) => Number(result.livingId) === pawnId
        && Number(result.damageValue) === strikeDamage);
    assert.ok(tick, `the pawn must tick ${strikeDamage} (100% of the strike); got ${JSON.stringify(pawnOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Purge Rune 9401: every enemy pawn takes 5% max-HP true damage', {
  timeout: 120000,
}, async (t) => {
  // Audit Fase 6, §10 — Purge (AT33 AW4, VP -5): the 5% max-HP damage
  // is TRUE damage — no mitigation, block, resistance or strike ceiling
  // (the same exemption the Chaos 9603 test proves at 10%). Purge hits
  // ALL enemies (AcceptObject 3) and dispels 1 buff (AT18 AV 1 at
  // rank 1; the AV 1/2/3 mapping is pinned in rune-buffers.test.js).
  const fixture = await startFixtureServer(t, 'purge-9401', 160, 9401, true);
  try {
    const { prepare, beforeFight, enemyPawns } = await openPawnFight(fixture, 601);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 9401,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 9401));
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 9401);
    assert.ok(castIndex >= 0, 'the hero must cast Purge Rune (orderId 9401)');
    const castOrder = orders[castIndex];
    for (const pawn of enemyPawns) {
      const pawnId = Number(pawn.livingId) || 0;
      const pawnMaxHp = Number(pawn.maxHp) || 0;
      const expected = Math.floor(pawnMaxHp * 5 / 100);
      const hit = (castOrder.damages || [])
        .find((result) => Number(result.livingId) === pawnId
          && Number(result.damageValue) === expected);
      assert.ok(hit, `pawn ${pawnId} (max HP ${pawnMaxHp}) must take ${expected} (5%); got ${JSON.stringify(castOrder.damages)}`);
    }
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
