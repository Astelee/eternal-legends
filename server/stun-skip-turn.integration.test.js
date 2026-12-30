'use strict';

// Stun (AttackType 19, audit Fase 1): a stunned actor loses its turn and
// the battle advances — neither side stalls.
//
// The hero casts skill 617005 "Stun" (100% chance, ValidCount 3 — "Stun
// all enemies (excluding boss) for 3 turns") on the Wilds Chimera and the
// test watches the orders that follow:
//   - the cast order carries buffer 617005 on the Chimera, curTurn 3;
//   - the next 3 orders are all hero orders — the Chimera loses 3 turns
//     and the hero is never hit in between (no enemy order at all);
//   - a Chimera order eventually arrives: the stun expired and the
//     fight continues (no stall, no double-turn for either side).
//
// LIMITATION (boss exclusion): the skill description says "excluding
// boss" and the Chaos/Amnesia runes say "ineffective on BOSS", but the
// engine has no boss detector (no isBoss flag, no boss field on pawn
// templates), so the stun lands on the Chimera here like every other
// "excluding boss" effect lands today. The exclusion needs the boss
// detector design decision, shared with AT38/AT39 — it is NOT silently
// implemented here. The test proves the skip/expire mechanics, not the
// exclusion.
//
// Run: node --test server/stun-skip-turn.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated stun server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated stun server did not become healthy');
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

// Fixture server + grade-160 Archer hero that knows Stun 617005
// (skill-tree index 11). No troops, no guard: the turn order is strictly
// hero -> enemy, so a skipped enemy turn is unambiguous. No auto-fight:
// the hero's later turns resolve through the idle timer (400 ms) with the
// basic attack, so the fight runs on its own while the test watches the
// orders.
async function startFixtureServer(t, label, grade) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const deterministicRandomPath = path.join(tempRoot, 'deterministic-random.cjs');
  fs.writeFileSync(deterministicRandomPath, 'Math.random = () => 0;\n');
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
      console.error(`[stun] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Stun test temp cleanup failed: ${error.message}`);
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
  gameState.heroRage = 100;
  // Stun 617005 (skill-tree index 11): UseWay 1, Cost 0, 100% chance,
  // ValidCount 3 — "Stun all enemies (excluding boss) for 3 turns".
  gameState.skillTree = { 11: 617005 };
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

test('Stun 617005: the Chimera loses 3 turns, the fight advances, the stun expires', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'stun-chimera', 160);
  try {
    const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
    assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
    assert.equal(Number(chimeraSpawn.level), 160);

    const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera stun fight');
    const bossRole = (prepare.heros || [])
      .filter((entry) => Number(entry.side) === 2)
      .find((entry) => Number(entry.maxHp) === 72_000_000);
    assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
    const chimeraLivingId = Number(bossRole.livingId) || 0;
    assert.ok(chimeraLivingId > 0, 'the Chimera must have a livingId');

    fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    // Queue Stun for the hero's turn (10008 = U_B_HERO_ORDER).
    // Re-send until it fires — a rejected tap is consumed, the next tap
    // queues for the next turn. It must fire on turn 1, so the cast is
    // unambiguous.
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 617005,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);

    // Wait for: the hero's Stun cast, then 3 more hero orders (the
    // Chimera's 3 lost turns), then the Chimera's first order after the
    // stun expires. Later hero turns resolve through the 400 ms idle
    // timer with the basic attack, so the fight runs on its own.
    const waitDeadline = Date.now() + 90000;
    let heroCastIndex = -1;
    let heroOrdersAfterCast = [];
    let chimeraOrderIndex = -1;
    while (Date.now() < waitDeadline) {
      const orders = decodeOrders(fixture.received.slice(beforeFight));
      if (heroCastIndex < 0) {
        heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
          && Number(order.orderId) === 617005);
        if (heroCastIndex >= 0) clearInterval(orderRetry);
      }
      if (heroCastIndex >= 0) {
        heroOrdersAfterCast = orders.slice(heroCastIndex + 1)
          .filter((order) => Number(order.livingId) === 1);
        chimeraOrderIndex = orders.findIndex((order, index) => index > heroCastIndex
          && Number(order.livingId) === chimeraLivingId);
        if (heroOrdersAfterCast.length >= 3 && chimeraOrderIndex >= 0) break;
      }
      await sleep(500);
    }
    clearInterval(orderRetry);
    assert.ok(heroCastIndex >= 0, 'the hero must cast Stun (orderId 617005)');
    assert.ok(heroOrdersAfterCast.length >= 3,
      `need 3 hero orders after the cast, got ${heroOrdersAfterCast.length}`);
    assert.ok(chimeraOrderIndex >= 0, 'the Chimera must act again after the stun expires');

    const orders = decodeOrders(fixture.received.slice(beforeFight));
    const heroCast = orders[heroCastIndex];
    assert.ok(heroCast, 'the hero must cast Stun (orderId 617005)');
    // The Stun must be the hero's FIRST order: turn 1.
    const firstHeroOrder = orders.find((order) => Number(order.livingId) === 1);
    assert.equal(Number(firstHeroOrder.orderId), 617005,
      `Stun must fire on the hero's first turn, got first hero orderId ${Number(firstHeroOrder.orderId)}`);

    // (a) The cast order carries the 617005 client buffer on the Chimera,
    // lasting 3 turns: the skill fired and the stun is displayed, so the
    // skipped turns below are meaningful and not "the skill never fired".
    const chimeraBuffer = (heroCast.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 617005
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(chimeraBuffer, `the 617005 buffer must be on the Chimera; got ${JSON.stringify(heroCast.buffers)}`);
    assert.equal(Number(chimeraBuffer.curTurn), 3, 'the Chimera stun lasts 3 turns');

    // (b) The 3 hero orders after the cast come BEFORE the Chimera's first
    // order: the Chimera lost exactly 3 turns (ValidCount 3), and the
    // fight advanced to the hero each time instead of stalling.
    const firstChimeraOrder = orders[chimeraOrderIndex];
    const heroOrdersBeforeChimera = orders.slice(heroCastIndex + 1, chimeraOrderIndex)
      .filter((order) => Number(order.livingId) === 1);
    assert.equal(heroOrdersBeforeChimera.length, 3,
      `exactly 3 hero orders must precede the Chimera's return, got ${heroOrdersBeforeChimera.length}`);
    assert.ok(firstChimeraOrder, 'the Chimera must act again after the stun expires');

    // (c) The hero takes no damage before the Chimera's return: no enemy
    // order fired while the stun lasted (the Chimera never acted).
    const heroDamageBeforeReturn = orders.slice(0, chimeraOrderIndex)
      .flatMap((order) => order.damages || [])
      .filter((result) => Number(result.livingId) === 1 && Number(result.damageValue) > 0);
    assert.deepEqual(heroDamageBeforeReturn, [],
      `the hero must take no damage while the Chimera is stunned; got ${JSON.stringify(heroDamageBeforeReturn)}`);

    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
