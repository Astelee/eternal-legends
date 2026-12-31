'use strict';

// Resurrection (AttackType 37, audit Fase 1, §3, Commit 8).
//
//   - Scourge Mage Redenção 10040601 (buffer 10040601, AT37 VP 20, VC 1,
//     AW 4, AO 28): "Resurrect a teammate, and after resurrection, the
//     teammate has 20% of maximum HP". The hero casts it after the
//     Chimera kills the troop: the troop revives at 20% of max HP, the
//     revive rides the cast order as a negative damageValue heal entry
//     plus waitRevives (reliveRole), and the [Exhausted] companions
//     (10040611 PATK -25%, 10040621 MATK -25%, 10040631 healing
//     received -100%) land on the revived troop through
//     options.resurrectedTargetIds.
//   - The AT501 negative-VP guard (same commit): the skill's heal half
//     (10040641, AT501 VP -97, "Restore HP equal to 97% of the MDMG")
//     is a heal row, not a poison — it must store no poison tick. The
//     test asserts the revived troop takes no 1-damage self-tick on
//     its next action. The heal half itself is implemented in audit
//     Fase 3, §5 (see the guard-cast test below): the row heals
//     |ValuePercent|% of the caster's MDMG to each living ally at cast
//     time, gated on the skill saying "MDMG" (AttackWay 4).
//
// LIMITATIONS: Skill 103's "random" revive pick is deterministic here:
// the first dead ally in roster order. The guard-cast vector (a Scourge
// Mage guard casting Redenção 10040610, rank 10: AT37 VP 29, AT501 VP
// -132) is covered by the last test below (audit Fase 3, §5): the
// Delphic resurrects the dead troop at 29% and heals the other allies
// for 132% of the guard's MDMG, while the revived ally gets no heal
// ([Exhausted] -100%).
//
// Run: node --test server/resurrect.integration.test.js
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
    if (child.exitCode !== null) throw new Error('isolated resurrect server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated resurrect server did not become healthy');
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
async function startFixtureServer(t, label, grade, skillTree, randomValue = 0.99, withTroop = true, guard = null) {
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
      console.error(`[resurrect] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Resurrect test temp cleanup failed: ${error.message}`);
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
  // A fighting guard (audit Fase 3, §5): the guard-cast vector of the
  // same skill. guard = { guardId, guardStar, talentLv, skills }.
  if (guard) {
    gameState.guardMasteryGuards = [{
      guardId: Number(guard.guardId), guardStar: Number(guard.guardStar) || 5,
      guardStage: 4, talentLv: Number(guard.talentLv) || 30, isFight: true,
      guardName: guard.guardName || 'GuardRedeem', equipInfos: [],
      skills: String(guard.skills || ''),
    }];
    gameState.combatGuardians = [{
      templateId: Number(guard.guardId), level: 300, star: Number(guard.guardStar) || 5,
    }];
  }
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

// Server-side battle events of any name, for the live cast-vector proofs.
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


test('Redenção 10040601: resurrects the dead troop at 20% max HP with [Exhausted], no poison tick', {
  timeout: 240000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'resurrect-37', 160, { 11: 10040601 });
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    // One armyPawns entry fields TWO soldier units (livingIds 2 and 3),
    // both in the middle column ahead of the hero — the Chimera hits
    // one of them per attack, and either may die first.
    const troopRoles = (prepare.soldiers || [])
      .filter((entry) => Number(entry.side) === 1);
    assert.ok(troopRoles.length > 0, 'the hero troops must be in the BattlePrepareMsg');
    const troopMaxHpById = new Map(troopRoles.map((entry) => [
      Number(entry.livingId),
      Number(entry.maxHp) || Number(entry.hp) || 0,
    ]));
    const troopLivingIds = [...troopMaxHpById.keys()];
    assert.ok(troopLivingIds.every((id) => id > 0 && id !== 1),
      'the troops must have their own livingIds');
    assert.ok([...troopMaxHpById.values()].every((maxHp) => maxHp > 1),
      'the troops must have maxHp > 1');
    // Step 1: wait for the Chimera to kill a troop. The Chimera's
    // front-row attacks hit the troops in the middle column first, capped
    // at maxHp/20 per hit in the Wilds — about 20 hits.
    const deathOrders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => troopLivingIds.includes(Number(result.livingId))
          && Number(result.leftValue) === 0)), 120000);
    const deathIndex = deathOrders.findIndex((order) => Number(order.livingId) === chimeraLivingId
      && (order.damages || []).some((result) => troopLivingIds.includes(Number(result.livingId))
        && Number(result.leftValue) === 0));
    assert.ok(deathIndex >= 0, 'the Chimera must kill a troop');
    // Step 2: cast Redenção (rank 1, AT37 VP 20, Cost 0).
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 10040601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 10040601), 90000);
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 10040601);
    assert.ok(castIndex >= 0, 'the hero must cast Redenção (orderId 10040601)');
    const castOrder = orders[castIndex];
    // (a) The revive heal: whichever troop the cast revived (the first
    // dead ally in roster order — livingId 2 if both died) comes back
    // at 20% of ITS max HP, as a negative damageValue heal entry.
    const reviveEntry = (castOrder.damages || [])
      .find((result) => troopLivingIds.includes(Number(result.livingId))
        && Number(result.damageValue) < 0);
    assert.ok(reviveEntry, `the cast must revive a troop; got ${JSON.stringify(castOrder.damages)}`);
    const troopLivingId = Number(reviveEntry.livingId);
    const troopMaxHp = troopMaxHpById.get(troopLivingId);
    const expectedReviveHp = Math.max(1, Math.floor(troopMaxHp * 20 / 100));
    assert.equal(Number(reviveEntry.damageValue), -expectedReviveHp,
      `the revive must heal ${expectedReviveHp} (20% of ${troopMaxHp}); got ${JSON.stringify(reviveEntry)}`);
    assert.equal(Number(reviveEntry.leftValue), expectedReviveHp,
      `the revived troop must be at ${expectedReviveHp} HP; got ${JSON.stringify(reviveEntry)}`);
    // (b) waitRevives carries the troop to the client (reliveRole).
    const waitRevive = (castOrder.waitRevives || [])
      .find((entry) => Number(entry.livingId) === troopLivingId);
    assert.ok(waitRevive, `waitRevives must carry the revived troop; got ${JSON.stringify(castOrder.waitRevives)}`);
    // (c) [Exhausted] lands on the revived troop: PATK -25% (10040611),
    // MATK -25% (10040621), healing received -100% (10040631).
    for (const templateId of [10040611, 10040621, 10040631]) {
      const buffer = (castOrder.buffers || [])
        .find((entry) => Number(entry.templateId ?? entry.bufferId) === templateId
          && Number(entry.targetId) === troopLivingId);
      assert.ok(buffer, `the ${templateId} [Exhausted] buffer must be on the revived troop; got ${JSON.stringify(castOrder.buffers)}`);
    }
    // (d) The heal half (10040641, AT501 VP -97) stores no poison tick:
    // the troop's next action must not damage itself. The revived troop
    // has 20% HP (4 capped Chimera hits to die) and acts once a round,
    // so its next order arrives before the Chimera kills it again.
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const after = list.slice(castIndex + 1);
      return after.some((order) => Number(order.livingId) === troopLivingId);
    }, 90000);
    const troopOrder = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === troopLivingId);
    assert.ok(troopOrder, 'the revived troop must act after the cast');
    const selfTick = (troopOrder.damages || [])
      .find((result) => Number(result.livingId) === troopLivingId && result.isHarmful);
    assert.ok(!selfTick, `the revived troop must take no poison tick on its action; got ${JSON.stringify(troopOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Redenção 10040610 (guard): the Scourge Mage Delphic resurrects the dead troop at 29% and heals allies for 132% of MDMG', {
  timeout: 240000,
}, async (t) => {
  // The guard-cast vector (audit Fase 3, §5): the same skill the hero
  // casts above, cast by a maxed Scourge Mage guard (rank 10: AT37 VP
  // 29, AT501 VP -132). The Hall of Heroes harness cannot test this —
  // Hall is multiplayer, so it never fields player troops — so the
  // Wilds/Chimera fixture carries it: 900 Lancers, the Chimera kills a
  // troop, the guard's EX meter fills after 10 guard turns, and the
  // spammed awakening fires the Delphic.
  const GUARD_4_ACTIVES = '10040110,10040210,10040310,10040410,10040510,10040610';
  const GUARD_4_PASSIVES = '10040701,10040801,10040901,10041001,10041101';
  const fixture = await startFixtureServer(t, 'resurrect-guard-37', 160, {}, 0.99, true, {
    guardId: 4, guardStar: 5, talentLv: 30,
    skills: `${GUARD_4_ACTIVES},${GUARD_4_PASSIVES}`,
  });
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
    assert.ok(guard, 'the Scourge Mage guard must be in the BattlePrepareMsg');
    const guardLivingId = Number(guard.livingId);
    const guardMagAttack = Number(guard.magAttack);
    const guardMaxHp = Number(guard.maxHp);
    assert.ok(guardMagAttack > 0, `the guard must have magAttack > 0 (got ${guardMagAttack})`);
    const healCap = Math.floor(guardMagAttack * 132 / 100);
    const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    const heroMaxHp = Number(hero.maxHp);
    const troopRoles = (prepare.soldiers || [])
      .filter((entry) => Number(entry.side) === 1);
    assert.ok(troopRoles.length > 0, 'the hero troops must be in the BattlePrepareMsg');
    const troopMaxHpById = new Map(troopRoles.map((entry) => [
      Number(entry.livingId),
      Number(entry.maxHp) || Number(entry.hp) || 0,
    ]));
    const troopLivingIds = [...troopMaxHpById.keys()];
    // Step 1: wait for the Chimera to kill a troop (same as the
    // hero-cast test above).
    const deathOrders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === chimeraLivingId
        && (order.damages || []).some((result) => troopLivingIds.includes(Number(result.livingId))
          && Number(result.leftValue) === 0)), 120000);
    const deathIndex = deathOrders.findIndex((order) => Number(order.livingId) === chimeraLivingId
      && (order.damages || []).some((result) => troopLivingIds.includes(Number(result.livingId))
        && Number(result.leftValue) === 0));
    assert.ok(deathIndex >= 0, 'the Chimera must kill a troop');
    // Step 2: wait until the OTHER troop stack has taken damage, so
    // the heal half has a wounded ally to land on — the hero and the
    // guard are still at full HP behind the troops, and the revived
    // ally's heal is 0 by design. The guard's EX meter is long full
    // by now (10 guard turns), so the spammed awakening fires on the
    // guard's next turn.
    const deadTroopId = Number((deathOrders[deathIndex].damages || [])
      .find((result) => troopLivingIds.includes(Number(result.livingId))
        && Number(result.leftValue) === 0).livingId);
    const otherTroopId = troopLivingIds.find((id) => id !== deadTroopId);
    assert.ok(otherTroopId, 'a second troop stack must exist');
    await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => (order.damages || []).some((result) => Number(result.livingId) === otherTroopId
        && Number(result.leftValue) > 0
        && Number(result.leftValue) < Number(troopMaxHpById.get(otherTroopId)))), 120000);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: guardLivingId, skillId: 10040610,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === guardLivingId && Number(order.orderId) === 10040610), 120000);
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === guardLivingId
      && Number(order.orderId) === 10040610);
    assert.ok(castIndex >= 0, 'the guard must cast Delphic Redemption (orderId 10040610)');
    const castOrder = orders[castIndex];
    const { account } = fixture;
    // (a) The resurrect event: one ally, 29% of ITS max HP.
    const resurrects = readEvents(fixture.dataDir, 'tutorial-battle-resurrect',
      account.userId, prepare.battleId);
    assert.ok(resurrects.length >= 1, `Redemption must resurrect at least once (got ${resurrects.length})`);
    const resurrect = resurrects[0];
    const revivedId = Number(resurrect.livingId);
    const revivedMaxHp = troopMaxHpById.get(revivedId)
      ?? (revivedId === 1 ? heroMaxHp : revivedId === guardLivingId ? guardMaxHp : Number(resurrect.maxHp));
    assert.ok(revivedMaxHp > 0, `the revived ally ${revivedId} must have a known max HP`);
    assert.equal(Number(resurrect.reviveHp), Math.floor(revivedMaxHp * 29 / 100),
      `the revived ally must come back at 29% of ${revivedMaxHp} (got ${resurrect.reviveHp})`);
    // (b) The revive rides the cast order as a negative entry, and
    // waitRevives carries the revived ally to the client.
    const reviveEntry = (castOrder.damages || [])
      .find((result) => Number(result.livingId) === revivedId && Number(result.damageValue) < 0);
    assert.ok(reviveEntry, `the cast must revive an ally; got ${JSON.stringify(castOrder.damages)}`);
    assert.equal(Number(reviveEntry.damageValue), -Math.floor(revivedMaxHp * 29 / 100),
      `the revive must heal ${Math.floor(revivedMaxHp * 29 / 100)} (29% of ${revivedMaxHp}); got ${JSON.stringify(reviveEntry)}`);
    assert.equal(Number(reviveEntry.leftValue), Math.floor(revivedMaxHp * 29 / 100));
    const waitRevive = (castOrder.waitRevives || [])
      .find((entry) => Number(entry.livingId) === revivedId);
    assert.ok(waitRevive, `waitRevives must carry the revived ally; got ${JSON.stringify(castOrder.waitRevives)}`);
    // (c) The [Exhausted] companions land on the revived ally, and the
    // heal buffer 10040650 rides the order.
    for (const templateId of [10040610, 10040611, 10040621, 10040631, 10040650]) {
      assert.ok((castOrder.buffers || []).some((entry) =>
        Number(entry.templateId ?? entry.bufferId) === templateId),
        `the Redemption order must carry buffer ${templateId}; got ${JSON.stringify(castOrder.buffers)}`);
    }
    const exhaustedTargets = new Set((castOrder.buffers || [])
      .filter((buffer) => [10040611, 10040621, 10040631].includes(Number(buffer.templateId ?? buffer.bufferId)))
      .map((buffer) => Number(buffer.targetId)));
    assert.ok(exhaustedTargets.has(revivedId),
      `[Exhausted] must land on the revived ally ${revivedId} (got targets [${[...exhaustedTargets].join(',')}])`);
    // (d) The heal half (AT501 VP -132, Fase 3 §5): every OTHER living
    // ally is healed min(missing HP, 132% of the guard's MDMG). The
    // revived ally gets NO heal entry ([Exhausted] -100%). HP before
    // the cast comes from the orders' leftValue trajectory. The exact
    // 132% rate is proved by the HoH heal test in
    // guard-passives.integration.test.js (the weakened hero there is
    // missing far more than the cap); here the wounded troop's missing
    // HP is below the cap, so its heal is the capped value — the
    // formula, not the rate, is what this leg pins.
    const maxHpById = new Map([[1, heroMaxHp], [guardLivingId, guardMaxHp], ...troopMaxHpById]);
    const hpBefore = new Map([...maxHpById.entries()].map(([id, maxHp]) => [id, maxHp]));
    for (const order of orders.slice(0, castIndex)) {
      for (const result of order.damages || []) {
        const id = Number(result.livingId);
        if (hpBefore.has(id)) hpBefore.set(id, Number(result.leftValue));
      }
    }
    const heals = (castOrder.damages || [])
      .filter((result) => Number(result.damageValue) < 0 && Number(result.livingId) !== revivedId);
    assert.ok(heals.length >= 1, `the Redemption order must heal at least one ally (got ${JSON.stringify(castOrder.damages)})`);
    assert.ok(!(castOrder.damages || []).some((result) => Number(result.livingId) === revivedId
      && Number(result.damageValue) < 0 && Number(result.damageValue) !== Number(reviveEntry.damageValue)),
      `the revived ally ${revivedId} must get NO heal entry besides the revive ([Exhausted] -100%)`);
    for (const entry of heals) {
      const id = Number(entry.livingId);
      const maxHp = maxHpById.get(id);
      assert.ok(maxHp > 0, `the healed ally ${id} must have a known max HP`);
      const missing = maxHp - (hpBefore.get(id) ?? maxHp);
      const expected = Math.min(missing, healCap);
      assert.equal(-Number(entry.damageValue), expected,
        `the heal on ${id} must be min(missing ${missing}, 132% MDMG ${healCap}) = ${expected} (got ${-Number(entry.damageValue)})`);
    }
    console.error(`[resurrect] GUARD-REDEEM revived=${revivedId} reviveHp=${resurrect.reviveHp} heals=${heals.length} healCap=${healCap} guardMagAttack=${guardMagAttack}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
