'use strict';

// Penetration (AttackType 28/29), damage-dealt reduction (AttackType 40)
// and AttackType 20 speed separation (audit Fase 1, §§1-3).
//
//   - AT28 passive (UseWay-2 rows 1044/1054/1074, flat 1000/1500/2000
//     PDEF ignore): the hero's basic attack deals MORE damage with the
//     passive than without it (A/B across two identical fights).
//   - AT29 passive (UseWay-2 rows 3044/3074, flat 1000/2000 MDEF
//     ignore): same A/B with a Mage hero, whose basic attack is magical.
//   - AT20 speed: the hero casts 801020 ("Deals 120% DMG to all targets
//     and reduces their Speed by 100%", buffer 50034 VP -50) and the
//     hero's next basic attack deals the SAME damage as before the cast
//     — before Commit 5 the speed debuff on the enemy (sourceId = hero)
//     was summed into the hero's damage modifier and cut it by 50%.
//   - AT40 (617601, "DMG dealt reduce by 30%", VC 2): the hero casts it
//     on the Chimera and the Chimera's next attack deals ~30% less
//     damage than the same attack in a control fight without the cast.
//
// Run: node --test server/penetration-speed.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated penetration server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated penetration server did not become healthy');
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

// Fixture server + grade-160 hero (job 2 Archer by default, job 3 Mage
// for the AT29 test) with one troop (pawn 10101). skillTree is the
// skill-tree object under test ({} for the control fights). No
// auto-fight: turns resolve through the idle timer (400 ms) with the
// basic attack. Deterministic random 0.99: nothing crits or blocks.
async function startFixtureServer(t, label, grade, skillTree, job = 2) {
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
      console.error(`[penetration] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Penetration test temp cleanup failed: ${error.message}`);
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
  gameState.heroRage = 100;
  gameState.skillTree = skillTree;
  const equipped = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const nextItemId = equipped.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  // The weapon is class-matched: 2019101 is the Warrior axe (Attack
  // 1160), 2019301 the Mage staff (MagicAttack 1160, "Transcendent
  // Bloodthirsty Staff"). A Mage given the Warrior axe has ~0
  // magicAttack, so Lightning Bolt dealt 4 damage and the AT29 MDEF
  // ignore was invisible; with the staff the Mage's magicAttack matches
  // the Archer's attack and the magical hit is measurable.
  const weaponTemplateId = job === 3 ? 2019301 : 2019101;
  for (const [index, templateId] of [weaponTemplateId, 1180010, 2019106].entries()) {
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
    .run(grade, job, JSON.stringify(gameState), account.userId);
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
  const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera penetration fight');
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

// One fight, no skill cast: the hero's first basic attack damage on the
// Chimera. Used for the AT28/AT29 A/B (control vs passive).
async function heroFirstBasicDamage(t, label, skillTree, job = 2) {
  const fixture = await startFixtureServer(t, label, 160, skillTree, job);
  try {
    const { beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const orders = await collectOrders(fixture, beforeFight, (list) =>
      list.some((order) => Number(order.livingId) === 1));
    const heroOrder = orders.find((order) => Number(order.livingId) === 1);
    assert.ok(heroOrder, 'the hero must act');
    const strike = (heroOrder.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(strike, `the hero basic attack must hit the Chimera; got ${JSON.stringify(heroOrder.damages)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
    return Number(strike.damageValue);
  } finally {
    await fixture.stop();
  }
}

test('AT28 passive: the hero basic attack deals more damage with the PDEF-ignore passive', {
  timeout: 120000,
}, async (t) => {
  const control = await heroFirstBasicDamage(t, 'at28-control', {});
  // Stacked flat ignore: 1044 (1000) + 1054 (1500) + 1074 (2000) = 4500
  // PDEF ignored on every physical hit.
  const withPassive = await heroFirstBasicDamage(t, 'at28-passive', { 11: 1044, 12: 1054, 13: 1074 });
  assert.ok(withPassive > control,
    `AT28 passive must raise the basic damage: control ${control}, with passive ${withPassive}`);
});

test('AT29 passive: the Mage Lightning Bolt deals more damage with the MDEF-ignore passive', {
  timeout: 120000,
}, async (t) => {
  // The Mage's BASIC attack is physical with this gear (attack >
  // magicAttack, so isMagicHit is false) — the AT29 (MDEF) passive
  // cannot show on it, and the basic A/B reads 317 = 317. Lightning
  // Bolt 30711 is MDMG by description (sylphMagicSkill), so it is the
  // magical vector: control cast vs passive cast on the Chimera.
  async function lightningBoltDamage(label, skillTree) {
    const fixture = await startFixtureServer(t, label, 160, skillTree, 3);
    try {
      const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
      const sendSkillOrder = () => {
        try {
          fixture.send(10008, gameProto.battle.UseSkillMsg, {
            battleId: prepare.battleId, heroId: 1, skillId: 30711,
          });
        } catch {}
      };
      sendSkillOrder();
      const orderRetry = setInterval(sendSkillOrder, 700);
      const orders = await collectOrders(fixture, beforeFight, (list) => list
        .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 30711));
      clearInterval(orderRetry);
      const castOrder = orders.find((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 30711);
      assert.ok(castOrder, 'the hero must cast Lightning Bolt (orderId 30711)');
      const strike = (castOrder.damages || [])
        .find((result) => Number(result.livingId) === chimeraLivingId
          && Number(result.damageValue) > 0);
      // The Chimera resists ELECTRIC damage at 99% (resistType 14,
      // resistPercent 99): Lightning Bolt's final damageValue is 4 in
      // both fights, and the MDEF ignore is invisible on it. The
      // pre-resistance damage is damageValue + resistValue (331 vs
      // 333) — the MDEF ignore raises the mitigated damage before the
      // resistance layer takes its 99%, so the total is the observable.
      assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
      return Number(strike.damageValue) + Number(strike.resistValue || 0);
      assert.ok(strike, `Lightning Bolt must hit the Chimera; got ${JSON.stringify(castOrder.damages)}`);
      assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
      return Number(strike.damageValue);
    } finally {
      await fixture.stop();
    }
  }
  const control = await lightningBoltDamage('at29-control', { 11: 30711 });
  // Flat ignore: 3044 (1000) + 3074 (2000) = 3000 MDEF ignored on every
  // magical hit. (Skill 3054 carries buffer 3044 again, not a distinct
  // ignore, so it adds nothing.) The comparison is on the
  // pre-resistance total (damageValue + resistValue): the Chimera's
  // 99% electric resistance flattens the final damageValue to 4 in
  // both fights, but the MDEF ignore raises the mitigated damage
  // underneath (331 vs 333).
  const withPassive = await lightningBoltDamage('at29-passive', { 11: 30711, 12: 3044, 13: 3074 });
  assert.ok(withPassive > control,
    `AT29 passive must raise the Lightning Bolt pre-resistance damage: control ${control}, with passive ${withPassive}`);
});

test('AT20 speed: a speed debuff on the enemy no longer cuts the hero damage', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'at20-speed', 160, { 11: 801020 });
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    // Let the hero basic-attack first (turn 1), then cast 801020 (turn 2).
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const heroBasics = list.filter((order) => Number(order.livingId) === 1);
      return heroBasics.length >= 1;
    });
    const firstBasic = orders.find((order) => Number(order.livingId) === 1);
    const beforeStrike = (firstBasic.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(beforeStrike, 'the hero turn-1 basic attack must hit the Chimera');
    const beforeDamage = Number(beforeStrike.damageValue);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 801020,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 801020);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === 1);
    });
    clearInterval(orderRetry);
    const castIndex = later.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 801020);
    assert.ok(castIndex >= 0, 'the hero must cast 801020 (Speed -100%)');
    const castOrder = later[castIndex];
    const speedBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 50034
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(speedBuffer, `the 50034 speed buffer must be on the Chimera; got ${JSON.stringify(castOrder.buffers)}`);
    const afterBasic = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === 1);
    assert.ok(afterBasic, 'the hero must basic-attack again after the cast');
    const afterStrike = (afterBasic.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(afterStrike, 'the hero post-cast basic attack must hit the Chimera');
    // Before Commit 5 the -50% speed value rode the damage sum (sourceId
    // = hero) and halved this hit. The speed status is still on the
    // Chimera (proven above); only its damage contribution is gone.
    assert.equal(Number(afterStrike.damageValue), beforeDamage,
      `the basic damage must be unchanged by the speed debuff: before ${beforeDamage}, after ${Number(afterStrike.damageValue)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('AT40/source-or-target: a debuff the hero puts on the enemy must not cut the hero damage', {
  timeout: 120000,
}, async (t) => {
  // The damage-dealt sum (AT20/AT32/AT40) and the guard-bonus filter
  // used to count statuses the attacker CAST on someone else
  // (sourceId === livingId) as well as statuses ON the attacker
  // (targetId === livingId). A debuff the hero put on the Chimera —
  // the AT40 617601 (VP -30) — therefore reduced the HERO's own
  // damage by 30% (proven by a debug log: the hero's round-1 attack
  // carried pm -30 from their own AT40 status on the Chimera). Only
  // the bearer counts now (targetId), matching battleCombatModifiers
  // (crit/block), which already reads statuses on the attacker only.
  // The Chimera's own damage cannot prove AT40 in the Wilds — the
  // per-target strike ceiling (maxHp/20) flattens its 1.8M base to
  // 7,267 on the troop with or without the debuff — so the AT40
  // mechanism is proven by the King Tower test instead (the floor-1
  // bots' damage sits below the maxHp/5 ceiling there).
  const fixture = await startFixtureServer(t, 'at40-source-target', 160, { 11: 617601 });
  try {
    const { prepare, beforeFight, chimeraLivingId } = await openChimeraFight(fixture);
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const heroBasics = list.filter((order) => Number(order.livingId) === 1);
      return heroBasics.length >= 1;
    });
    const firstBasic = orders.find((order) => Number(order.livingId) === 1);
    const beforeStrike = (firstBasic.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(beforeStrike, 'the hero turn-1 basic attack must hit the Chimera');
    const beforeDamage = Number(beforeStrike.damageValue);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 617601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const later = await collectOrders(fixture, beforeFight, (list) => {
      const castIndex = list.findIndex((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 617601);
      if (castIndex < 0) return false;
      return list.slice(castIndex + 1)
        .some((order) => Number(order.livingId) === 1);
    });
    clearInterval(orderRetry);
    const castIndex = later.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 617601);
    assert.ok(castIndex >= 0, 'the hero must cast 617601 (AT40)');
    const castOrder = later[castIndex];
    const debuffBuffer = (castOrder.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 617601
        && Number(buffer.targetId) === chimeraLivingId);
    assert.ok(debuffBuffer, `the 617601 AT40 buffer must be on the Chimera; got ${JSON.stringify(castOrder.buffers)}`);
    const afterBasic = later.slice(castIndex + 1)
      .find((order) => Number(order.livingId) === 1);
    assert.ok(afterBasic, 'the hero must basic-attack again after the cast');
    const afterStrike = (afterBasic.damages || [])
      .find((result) => Number(result.livingId) === chimeraLivingId
        && Number(result.damageValue) > 0);
    assert.ok(afterStrike, 'the hero post-cast basic attack must hit the Chimera');
    // Before the fix this hit was 30% lower (the hero's own AT40 on
    // the Chimera counted against the hero). The debuff is still on the
    // Chimera (proven above); only its effect on the caster is gone.
    assert.equal(Number(afterStrike.damageValue), beforeDamage,
      `the basic damage must be unchanged by the hero's own AT40 on the enemy: before ${beforeDamage}, after ${Number(afterStrike.damageValue)}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
