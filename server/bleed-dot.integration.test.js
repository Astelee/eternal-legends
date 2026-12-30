'use strict';

// Bleed / DoT (AttackType 305) — Diego's report, 2026-12-30 ~12:22 -03,
// with the print 4540_17_kjce.jpg: in the Wind Beast Chimera fight the
// boss tooltip shows "Sofre 0 de DANO ao realizar uma ação / Turnos: 3"
// and the bleed deals 0 damage. The skill is Redemoinho (extra-job
// Knight skill 41401, buffer 10011: AttackType 305, ValuePercent 40,
// ValidCount 3): "Sofre 40% de DANO FIS ao agir, dura 3 turnos e pode
// acumular (até 5 acúmulos)".
//
// This test replays the fight against the real server and proves, from the
// AttackOrderMsg packets (code 153) the client actually receives:
//   (a) the strike lands and the 305 status is applied (buffer 10011,
//       curTurn 3) — and what damage value the client buffer carries
//       (the tooltip's {damage} comes from the buffer packet's damage
//       list: [] renders as 0);
//   (b) the Chimera takes one tick per action for 3 actions, each tick
//       equal to 40% of the strike damage (the ValuePercent the
//       description promises), with the tick number in the order's
//       damages so the client renders it.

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
    if (child.exitCode !== null) throw new Error('isolated bleed server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated bleed server did not become healthy');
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

// Fixture server + grade-160 Archer hero that knows Redemoinho 41401
// (extra job 41, the Knight tree an Archer may learn) and starts with
// 100 rage, so the 50-rage skill can fire on turn 1. No auto-fight: the
// hero's later turns resolve through the idle timer (400 ms) with the
// basic attack, so the fight runs on its own while the test watches the
// Chimera's actions.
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
      console.error(`[bleed-dot] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Bleed test temp cleanup failed: ${error.message}`);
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
  gameState.armyPawns = [{ site: 0, templateId: 10101, count: 900 }];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  // 100 starting rage (Redemoinho costs 50) and the extra job that
  // teaches it: Archer (job 2) may learn extra-job type 41.
  gameState.heroRage = 100;
  gameState.extraJobs = [{ jobType: 41, jobLevel: 1, skillScript: '41401' }];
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

  // Attack one Wilds spawn and return the prepare packet; the caller
  // drives the fight (LoadOver + skill orders) and watches the orders.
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

test('Redemoinho bleed on the Chimera: tooltip carries the tick value and the boss takes 40% ticks on its actions', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'bleed-dot-chimera', 160);
  try {
    const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
    assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
    assert.equal(Number(chimeraSpawn.level), 160);

    const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera bleed fight');
    const bossRole = (prepare.heros || [])
      .filter((entry) => Number(entry.side) === 2)
      .find((entry) => Number(entry.maxHp) === 72_000_000);
    assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
    const chimeraLivingId = Number(bossRole.livingId) || 0;
    assert.ok(chimeraLivingId > 0, 'the Chimera must have a livingId');
    console.log(`[bleed-dot] Chimera livingId from prepare: ${chimeraLivingId}`);

    fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    // Queue Redemoinho for the hero's turn (10008 = U_B_HERO_ORDER).
    // The fixture hero starts at 0 rage and the basic attack grants +5
    // per action, so re-send the order until the 50-rage skill fires —
    // a rejected tap is consumed, the next tap queues for the next turn.
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 41401,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);

    // Phase 1: wait for the hero's Redemoinho order. Phase 2: wait for
    // three Chimera orders AFTER the cast (one per round: the bleed
    // ticks when the boss acts). Later hero turns resolve through the
    // 400 ms idle timer with the basic attack, so the fight runs on its
    // own.
    const waitDeadline = Date.now() + 90000;
    let heroCastIndex = -1;
    let bossOrdersAfterCast = [];
    while (Date.now() < waitDeadline) {
      const orders = decodeOrders(fixture.received.slice(beforeFight));
      if (heroCastIndex < 0) {
        heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
          && Number(order.orderId) === 41401);
        if (heroCastIndex >= 0) clearInterval(orderRetry);
      }
      if (heroCastIndex >= 0) {
        bossOrdersAfterCast = orders.slice(heroCastIndex + 1)
          .filter((order) => Number(order.livingId) === chimeraLivingId);
        if (bossOrdersAfterCast.length >= 3) break;
      }
      await sleep(500);
    }
    clearInterval(orderRetry);
    if (heroCastIndex < 0 || bossOrdersAfterCast.length < 3) {
      const orders = decodeOrders(fixture.received.slice(beforeFight));
      console.log('[bleed-debug] TIMEOUT SUMMARY');
      console.log(`[bleed-debug] chimeraLivingId from prepare: ${chimeraLivingId}`);
      console.log(`[bleed-debug] hero 41401 order: ${heroCastIndex >= 0 ? 'SEEN' : 'MISSING'}`);
      console.log(`[bleed-debug] chimera orders after cast: ${bossOrdersAfterCast.length}`);
      console.log(`[bleed-debug] order livingIds: ${[...new Set(orders.map((o) => Number(o.livingId)))].join(',')}`);
      console.log(`[bleed-debug] hero orderIds: ${[...new Set(orders.filter((o) => Number(o.livingId) === 1).map((o) => Number(o.orderId)))].join(',')}`);
      const db = openTestDatabase(path.join(fixture.dataDir, 'game.sqlite'));
      try {
        const rows = db.prepare("SELECT name, details_json FROM events WHERE name LIKE 'tutorial-battle-action%' ORDER BY id DESC LIMIT 10").all();
        for (const row of rows) console.log(`[bleed-debug] event ${row.name}: ${row.details_json}`);
      } finally { db.close(); }
      throw new Error(`timed out: heroCast=${heroCastIndex >= 0} bossOrders=${bossOrdersAfterCast.length}`);
    }

    const orders = decodeOrders(fixture.received.slice(beforeFight));
    const heroCast = orders[heroCastIndex];
    assert.ok(heroCast, 'the hero must cast Redemoinho (orderId 41401)');
    const strike = (heroCast.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId);
    assert.ok(strike, 'the Redemoinho strike must hit the Chimera');
    const strikeDamage = Number(strike.damageValue) || 0;
    assert.ok(strikeDamage > 0, `the strike must deal damage, got ${strikeDamage}`);
    console.log(`[bleed-dot] Redemoinho strike on Chimera: ${strikeDamage} (crit=${Boolean(strike.isCrit)} parry=${Boolean(strike.isParry)} resist=${Number(strike.resistValue) || 0})`);
    console.log(`[bleed-dot] hero order sp=${Number(heroCast.sp)} orderId=${Number(heroCast.orderId)}`);

    // (a) The applied buffer: template 10011, 3 turns left, and the
    // damage the client renders in "Sofre {damage} de DANO...".
    const bleedBuffer = (heroCast.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10011);
    assert.ok(bleedBuffer, `the 10011 bleed buffer must be on the Chimera; got ${JSON.stringify(heroCast.buffers)}`);
    assert.equal(Number(bleedBuffer.curTurn), 3, 'the bleed lasts 3 turns');
    const bufferDamage = Array.isArray(bleedBuffer.damage) ? bleedBuffer.damage : [];
    console.log(`[bleed-dot] bleed buffer damage list: ${JSON.stringify(bufferDamage)}`);
    const expectedTick = Math.max(1, Math.floor(strikeDamage * 40 / 100));
    // The buffer's damage list is the per-tick value the client plays
    // as the floating "buff value" number on application (BufferHandler
    // .addDanny) and keeps across refreshes (copyBufferData, sum > 0).
    // Before the fix it was always empty, so the client rendered
    // "Sofre 0 de DANO" and played no number. The entry mirrors the
    // strike's damage result (same target, same order, post-strike HP).
    const tooltipOk = bufferDamage.length > 0
      && Number(bufferDamage[0].damageValue) === expectedTick
      && Number(bufferDamage[0].livingId) === chimeraLivingId
      && Number(bufferDamage[0].order) === Number(strike.order);

    // (b) One tick per Chimera action, for 3 actions, each 40% of the
    // strike. The tick is the damage entry on the Chimera itself inside
    // its own AttackOrderMsg (its strike damages the hero, livingId 1).
    const bossOrders = bossOrdersAfterCast;
    assert.ok(bossOrders.length >= 3, `expected 3 Chimera actions, got ${bossOrders.length}`);
    const ticks = [];
    for (const [index, order] of bossOrders.slice(0, 3).entries()) {
      const tick = (order.damages || [])
        .find((result) => Number(result.livingId) === chimeraLivingId
          && Number(result.damageValue) > 0);
      console.log(`[bleed-dot] Chimera action ${index + 1}: tick=${tick ? Number(tick.damageValue) : 'NONE'} damages=${JSON.stringify((order.damages || []).map((d) => `${Number(d.livingId)}:${Number(d.damageValue)}`))}`);
      if (tick) ticks.push(Number(tick.damageValue));
    }
    console.log(`[bleed-dot] bleed ticks on Chimera actions: ${ticks.join(', ') || 'NONE'} (expected ${expectedTick} each)`);
    assert.ok(tooltipOk,
      `the tooltip must show the per-tick damage (${expectedTick}), got ${JSON.stringify(bufferDamage)}`);
    assert.equal(ticks.length, 3, `expected 3 bleed ticks, got ${ticks.length}: ${ticks.join(', ')}`);
    assert.deepEqual(ticks, [expectedTick, expectedTick, expectedTick],
      'each of the 3 ticks must be 40% of the Redemoinho strike damage');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
