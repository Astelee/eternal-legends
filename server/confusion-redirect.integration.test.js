'use strict';

// Confusion (AttackType 38, audit Fase 1): a confused actor's attack is
// indiscriminate — it hits a random living target on EITHER side.
//
// The hero casts Chaos Rune 9603 (100% chance, ValidCount 2 — "make the
// target's next 2 attacks indiscriminate (ineffective on BOSS)") on the
// Wilds Chimera, with a troop deployed, and the test watches the orders:
//   - the cast order carries buffer 9603 on the Chimera, curTurn 2;
//   - the Chimera's next 2 orders hit the TROOP (the confusion pick with
//     the test's deterministic random 0.99 lands on the second target in
//     the [hero, troop] list) — friendly fire, not the hero;
//   - a 3rd Chimera order arrives: the confusion expired after its 2
//     uses (ValidCount) and the fight continues normally.
//
// LIMITATION (boss exclusion): the rune says "ineffective on BOSS", but
// the engine has no boss detector (no isBoss flag, no boss field on pawn
// templates), so the confusion lands on the Chimera here like every other
// "excluding boss" effect lands today. The exclusion needs the boss
// detector design decision — it is NOT silently implemented here. The test
// proves the redirect/expire mechanics, not the exclusion.
//
// Run: node --test server/confusion-redirect.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated confusion server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated confusion server did not become healthy');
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

// Fixture server + grade-160 Archer hero that knows Chaos Rune 9603
// (skill-tree index 11) and fields one troop (pawn 10101) — the troop is
// the confusion's friendly-fire target. No auto-fight: the hero's later
// turns resolve through the idle timer (400 ms) with the basic attack,
// so the fight runs on its own while the test watches the orders.
// Deterministic random 0.99: the confusion pick lands on the LAST target
// in the [hero, troop] list (the troop), and nothing crits or blocks.
async function startFixtureServer(t, label, grade) {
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
      console.error(`[confusion] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Confusion test temp cleanup failed: ${error.message}`);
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
  // Weak fixture on purpose: no gear, a 1-unit troop. The confused
  // pawn is a 2-unit stack (~48k HP); a geared grade-160 hero one-shots
  // it before its 2nd confused attack, so the 2-use expiry would never
  // be observable. Ungeared, the hero's basic attack takes ~10 hits to
  // kill it and the pawn acts 3 times.
  gameState.armyPawns = [{ site: 0, templateId: 10101, count: 1 }];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gameState.heroRage = 100;
  // Chaos Rune 9603 (skill-tree index 11): UseWay 1, Cost 0, 100%
  // chance, ValidCount 2 — "make the target's next 2 attacks
  // indiscriminate (ineffective on BOSS)".
  gameState.skillTree = { 11: 9603 };
  gameState.inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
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

test('Chaos Rune 9603: the confused pawn hits its own side twice, then the confusion expires', {
  timeout: 120000,
}, async (t) => {
  // Audit Fase 6, §10: Chaos is "(ineffective on BOSS)", so this test
  // no longer casts on the Wilds Chimera (the Fase 1 version did — the
  // boss gate now rejects it). The redirect mechanic is proven here on
  // a Red Claw pawn army (node 601, no hero enemies): a confused pawn
  // hits a random target on EITHER side, including its own allies —
  // something a non-confused pawn never does.
  const fixture = await startFixtureServer(t, 'confusion-pawns', 160);
  try {
    const spawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 601);
    assert.ok(spawn, 'the Red Claw spawn must be on the Wilds map');

    const { prepare, beforeFight } = await fixture.attackWilds(spawn, 'pawn confusion fight');
    assert.equal((prepare.heros || []).filter((entry) => Number(entry.side) === 2).length, 0,
      'node 601 has no enemy hero (boss)');
    const enemyPawns = (prepare.soldiers || []).filter((entry) => Number(entry.side) === 2);
    assert.ok(enemyPawns.length >= 2, 'the pawn army must field several stacks');
    const enemyPawnIds = new Set(enemyPawns.map((entry) => Number(entry.livingId) || 0));
    assert.ok([...enemyPawnIds].every((id) => id > 0), 'every pawn must have a livingId');
    const troopRoles = (prepare.soldiers || [])
      .filter((entry) => Number(entry.side) === 1);
    assert.ok(troopRoles.length > 0, 'the hero troops must be in the BattlePrepareMsg');
    const troopLivingIds = new Set(troopRoles.map((entry) => Number(entry.livingId) || 0));

    fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    // Queue Chaos Rune for the hero's turn (10008 = U_B_HERO_ORDER).
    // Re-send until it fires — a rejected tap is consumed, the next tap
    // queues for the next turn. It must fire on turn 1, so the cast is
    // unambiguous.
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 9603,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);

    // Wait for: the hero's Chaos cast, then 3 orders from the confused
    // pawn (its 2 confused attacks + the first normal attack after the
    // confusion expires). Later hero turns resolve through the 400 ms
    // idle timer with the basic attack, so the fight runs on its own.
    const waitDeadline = Date.now() + 90000;
    let heroCastIndex = -1;
    let confusedPawnId = 0;
    let confusedPawnOrders = [];
    while (Date.now() < waitDeadline) {
      const orders = decodeOrders(fixture.received.slice(beforeFight));
      if (heroCastIndex < 0) {
        heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
          && Number(order.orderId) === 9603);
        if (heroCastIndex >= 0) {
          clearInterval(orderRetry);
          // The confused pawn is the one carrying the 9603 buffer on
          // the cast order (the single-target pick, not necessarily the
          // first pawn in the prepare list).
          const cast = orders[heroCastIndex];
          const applied = (cast.buffers || [])
            .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9603);
          confusedPawnId = applied ? Number(applied.targetId) || 0 : 0;
        }
      }
      if (heroCastIndex >= 0 && confusedPawnId > 0) {
        confusedPawnOrders = orders.slice(heroCastIndex + 1)
          .filter((order) => Number(order.livingId) === confusedPawnId);
        if (confusedPawnOrders.length >= 3) break;
      }
      await sleep(500);
    }
    clearInterval(orderRetry);
    assert.ok(heroCastIndex >= 0, 'the hero must cast Chaos Rune (orderId 9603)');
    assert.ok(confusedPawnId > 0, 'the cast must put the 9603 buffer on a pawn');
    assert.ok(enemyPawnIds.has(confusedPawnId), 'the confused target must be an enemy pawn');
    assert.ok(confusedPawnOrders.length >= 3,
      `need 3 confused-pawn orders after the cast, got ${confusedPawnOrders.length}`);

    const orders = decodeOrders(fixture.received.slice(beforeFight));
    const heroCast = orders[heroCastIndex];
    assert.ok(heroCast, 'the hero must cast Chaos Rune (orderId 9603)');
    // The Chaos cast must be the hero's FIRST order: turn 1.
    const firstHeroOrder = orders.find((order) => Number(order.livingId) === 1);
    assert.equal(Number(firstHeroOrder.orderId), 9603,
      `Chaos must fire on the hero's first turn, got first hero orderId ${Number(firstHeroOrder.orderId)}`);

    // (a) The cast order carries the 9603 client buffer on the pawn,
    // lasting 2 turns: the skill fired and the confusion is displayed.
    const pawnBuffer = (heroCast.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 9603
        && Number(buffer.targetId) === confusedPawnId);
    assert.ok(pawnBuffer, `the 9603 buffer must be on the pawn; got ${JSON.stringify(heroCast.buffers)}`);
    assert.equal(Number(pawnBuffer.curTurn), 2, 'the pawn confusion lasts 2 turns');

    // (b) The confused pawn's first 2 attacks hit its OWN side
    // (friendly fire): with the test's deterministic random 0.99 the
    // pick lands on the last target in the [hero, troops, enemy pawns]
    // list — a fellow pawn. A non-confused pawn only ever hits the
    // player's side. The hero takes no damage from either attack.
    const firstTwo = confusedPawnOrders.slice(0, 2);
    for (const [index, order] of firstTwo.entries()) {
      const hitOwnSide = (order.damages || [])
        .some((result) => enemyPawnIds.has(Number(result.livingId))
          && Number(result.livingId) !== confusedPawnId
          && Number(result.damageValue) > 0);
      assert.ok(hitOwnSide,
        `confused pawn attack ${index + 1} must hit its own side; got ${JSON.stringify(order.damages)}`);
      const hitHero = (order.damages || [])
        .some((result) => Number(result.livingId) === 1 && Number(result.damageValue) > 0);
      assert.ok(!hitHero,
        `confused pawn attack ${index + 1} must not hit the hero; got ${JSON.stringify(order.damages)}`);
    }

    // (c) A 3rd pawn order arrives and hits the PLAYER's side: the
    // confusion expired after its 2 uses and normal targeting resumed.
    const third = confusedPawnOrders[2];
    assert.ok(third, 'the pawn must act a 3rd time after the confusion expires');
    const hitPlayerSide = (third.damages || [])
      .some((result) => (Number(result.livingId) === 1 || troopLivingIds.has(Number(result.livingId)))
        && Number(result.damageValue) > 0);
    assert.ok(hitPlayerSide,
      `3rd pawn attack must hit the player's side again; got ${JSON.stringify(third.damages)}`);
    const hitOwnSideThird = (third.damages || [])
      .some((result) => enemyPawnIds.has(Number(result.livingId))
        && Number(result.livingId) !== confusedPawnId
        && Number(result.damageValue) > 0);
    assert.ok(!hitOwnSideThird,
      `3rd pawn attack must no longer hit its own side; got ${JSON.stringify(third.damages)}`);

    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
