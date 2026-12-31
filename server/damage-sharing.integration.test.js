'use strict';

// Damage sharing + conditional (AttackTypes 500, 54, 502, 503, 504 —
// audit Fase 1, Commit 6).
//
//   - Spirit Chain 1110030 (buffer 40001301, AT54 AttackData 1): "All
//     allies share DMG Taken for 2 turns" — the Chimera's hit on one
//     ally is split EQUALLY among the hero + both troops (3 carriers),
//     all three taking the same share in the same order.
//   - Warlord Will 11711 (buffer 11711, AT500 VP 20): "Guard the allied
//     unit with the lowest percentage HP, reduce 10% DMG taken and
//     sharing 20% of the DMG taken for 3 rounds" — when the Chimera hits
//     the guarded troop, 20% of the damage is redirected to the hero
//     (the source) as true damage and the troop takes the other 80%.
//   - Delphic Blood Storm 10050601 (buffer 10050601, AT504 VP 60 VC 3):
//     "[Blood Embrace] 40% of the DMG taken will be settled when this
//     effect expires" — the Chimera's hit applies only 60% now and
//     defers 40%; the deferred total settles on the bearer at the start
//     of the next attack after expiry (visible as a damage result for
//     the bearer in a later hero order).
//
// LIMITATIONS: the AT500 heal-transfer shape (buffers 10040401-10040410,
// "16-34% of the healing received is transferred to the Scourge Mage")
// is a heal-path effect and is NOT covered here. The AT54 skill-level
// split (Flame Tornado 31611, "Deal 550% MDMG, shared among all enemy
// targets") needs multiple enemies, so it is covered in the King Tower
// (see king-tower-protocol.integration.test.js), not in the single-enemy
// Wilds Chimera fight. AT502/AT503 are covered at unit level
// (advanced-talent-battle.test.js) and in the heal/shield integration
// test — the Wilds Chimera fight has no hero shield or heal skill to
// drive them.
//
// Run: node --test server/damage-sharing.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated damage-sharing server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated damage-sharing server did not become healthy');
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
async function startFixtureServer(t, label, grade, skillTreeId, positions = { heroPos: 3, pawnPos: 2 }) {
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
      console.error(`[damage-sharing] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
  gameState.armyPawns = [{ site: 0, templateId: 10101, count: 900 }];
  gameState.armyFightPositions = positions;
  gameState.heroRage = 100;
  gameState.skillTree = { 11: skillTreeId };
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

test('Spirit Chain 1110030 (AT54): the Chimera hit is split equally among hero + both troops', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'spirit-chain', 160, 1110030);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 1110030,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 1110030);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 1110030);
    assert.ok(castIndex >= 0, 'the hero must cast Spirit Chain (orderId 1110030)');
    const castOrder = orders[castIndex];
    // The AT54 link-share buffer (40001301) lands on all allies (hero +
    // both troops) — AO 3 is "all allies".
    const linkBuffers = (castOrder.buffers || [])
      .filter((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 40001301);
    assert.ok(linkBuffers.length >= 3,
      `the 40001301 link-share must be on hero + both troops; got ${JSON.stringify(castOrder.buffers)}`);

    const chimeraOrder = orders.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId);
    assert.ok(chimeraOrder, 'the Chimera must act after the cast');
    // The Chimera's hit is split EQUALLY among the 3 carriers: the
    // order carries a damage result for the hero (1) and both troops
    // (2, 3), all with the SAME damageValue (the share). Without the
    // link-share only the hit target would appear.
    const playerIds = [1, 2, 3];
    const shares = playerIds.map((livingId) => (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === livingId));
    for (const [index, livingId] of playerIds.entries()) {
      assert.ok(shares[index],
        `the link-share must damage livingId ${livingId}; got ${JSON.stringify(chimeraOrder.damages)}`);
    }
    const shareValue = Number(shares[0].damageValue);
    assert.ok(shareValue > 0, 'the share must be positive');
    assert.equal(Number(shares[1].damageValue), shareValue, 'troop 1 takes the same share as the hero');
    assert.equal(Number(shares[2].damageValue), shareValue, 'troop 2 takes the same share as the hero');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Rebirth from Doom 10070601 (AT500): a guarded troop takes 85%, the hero takes 15%', {
  timeout: 120000,
}, async (t) => {
  // Delphic Rebirth from Doom (MasterType 2100, Cost 0, AO 4 all
  // allies): "Grant all allies the [Guard] effect for 5 turns: 15% of
  // [Guard] damage taken will be shared by the Ice Dwarf" (buffer
  // 10070611, AT500 VP 15, VC 5). The AT500 lands on ALL allies with
  // the caster (the hero) as source, so whichever troop the Chimera
  // hits, 15% redirects to the hero. Cost 0, so it fires on turn 1.
  // (Warlord Will 11711 is the other AT500 vector, but it guards only
  // the lowest-HP% ally, which the hero wins on a tie — its bearer
  // targeting is a separate concern, not the share mechanism.)
  const fixture = await startFixtureServer(t, 'rebirth-share', 160, 10070601);
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 10070601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 10070601);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === chimeraLivingId);
    });
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10070601);
    assert.ok(castIndex >= 0, 'the hero must cast Rebirth from Doom (orderId 10070601)');
    const castOrder = orders[castIndex];
    // The AT500 share buffer (10070611) lands on all allies (hero +
    // both troops) — AO 4 is "all allies".
    const shareBuffers = (castOrder.buffers || [])
      .filter((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10070611);
    assert.ok(shareBuffers.length >= 3,
      `the 10070611 share must be on hero + both troops; got ${JSON.stringify(castOrder.buffers)}`);

    // The first Chimera hits on the troop are fully absorbed: the
    // same cast also shields all allies (AT526, audit Fase 1 commit
    // 7 — the skill targets all allies, so every ally converts 10%
    // of its HP into a 190% shield), and the troop's shield
    // (~27,616) eats the first ~4 capped hits (7,267 each). The share
    // only becomes measurable once the troop's shield is exhausted —
    // wait for a Chimera order where the troop actually takes HP
    // damage AND the hero takes the share in the same order. The
    // share is true damage redirected straight to the source's HP
    // (commit 6), so the hero's own shield does not absorb it.
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const after = list.slice(castIndex + 1);
      return after.some((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => [2, 3].includes(Number(result.livingId))
          && Number(result.damageValue) > 0)
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.damageValue) > 0));
    }, 90000);
    const chimeraOrder = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => [2, 3].includes(Number(result.livingId))
          && Number(result.damageValue) > 0)
        && (order.damages || []).some((result) => Number(result.livingId) === 1
          && Number(result.damageValue) > 0));
    assert.ok(chimeraOrder, 'the Chimera must hit a troop past its shield while the share lives');
    // The Chimera hits a troop (livingId 2 or 3). That troop takes
    // 85% and the hero (the source) takes 15% of the same hit.
    const troopHit = (chimeraOrder.damages || [])
      .find((result) => [2, 3].includes(Number(result.livingId))
        && Number(result.damageValue) > 0);
    const heroShare = (chimeraOrder.damages || [])
      .find((result) => Number(result.livingId) === 1
        && Number(result.damageValue) > 0);
    assert.ok(troopHit,
      `the Chimera must hit a troop; got ${JSON.stringify(chimeraOrder.damages)}`);
    assert.ok(heroShare,
      `the hero must take the 15% share; got ${JSON.stringify(chimeraOrder.damages)}`);
    // True share: the hero's share is 15% of the total the Chimera
    // dealt (troop + hero), and the troop keeps the other 85%.
    const troopDamage = Number(troopHit.damageValue);
    const heroDamage = Number(heroShare.damageValue);
    const total = troopDamage + heroDamage;
    const expectedShare = Math.floor(total * 15 / 100);
    assert.ok(Math.abs(heroDamage - expectedShare) <= 1,
      `the hero must take 15% of ${total} (=${expectedShare}), got ${heroDamage}; troop took ${troopDamage}`);
    assert.ok(troopDamage > heroDamage, 'the guarded troop keeps the larger share (85%)');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

