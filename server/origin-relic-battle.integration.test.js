'use strict';

// Origin Relic suit skills in combat (audit Fase 6, §9), proven in real
// Wilds fights on the Red Claw pawn army (node 601), whose stacks
// survive the weak hero's basic attacks long enough to measure:
//
//   - Saintbone 660002 (4-piece Nether Saintbone): "Gain 1 stack of
//     [Saintbone] on action. After 3 stacks, reduce Rage cost and
//     cooldown of the next skill by 40%." The hero starts at 0 rage
//     (no fashion) and gains 5 per basic attack, so after 3 basics he
//     has 15 rage: Poison Arrow (Cost -20) is unaffordable at full
//     cost but affordable at the discounted -12. The 4th action casts
//     it. The cooldown is proven by the second cast: the discounted
//     30s cooldown (18s) lets it fire ~18-19s after the first cast,
//     while the full 30s would hold it past 25s.
//   - Thornblood 660012 (4-piece Torment Thornblood): "Gain 1 stack
//     of [Thornblood] each time you act. After 3 stacks of
//     [Thornblood], restore 5% of your Max HP and remove 2 debuffs
//     from yourself." The pawns wear the hero's HP down, so the 3rd
//     hero order carries the exact 5% heal on the hero.
//
// LIMITATIONS: the Thornblood dispel (remove 2 debuffs) is not proven
// here — the Red Claw pawns apply no debuffs, so there is nothing to
// dispel in this fight. The dispel reuses the AT18 dispel routine
// (tutorialBattleDispelOne, proven by the Purge/Cleanse paths); a
// direct dispel test needs an enemy that debuffs. The Saintbone
// discount expiry (2 rounds) is proven by the unit test, not by a
// second fight here.
//
// Run: node --test server/origin-relic-battle.integration.test.js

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
    rareWeaponInfo = [], originRelic = null, skillTree = {},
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
      // The Origin Relic tables only load under the 4.2 client
      // (production sets this in the Dockerfile/entrypoint); without
      // it originRelicTables is empty and no suit skill resolves.
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.1.0',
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
  gameState.skillTree = skillTree;
  gameState.rareWeaponInfo = rareWeaponInfo;
  if (originRelic) gameState.originRelic = originRelic;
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

function saintboneSet() {
  return {
    equip: [1210001, 1210002, 1210003, 1210004].map((templateId, index) => ({
      id: index + 1, templateId, equipPos: index + 1, codexType: 1, isExist: true,
    })),
  };
}

function thornbloodSet() {
  return {
    equip: [1210011, 1210012, 1210013, 1210014].map((templateId, index) => ({
      id: index + 1, templateId, equipPos: index + 1, codexType: 2, isExist: true,
    })),
  };
}

test('Saintbone 660002: after 3 actions Poison Arrow costs 12 rage, not 20', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'saintbone-rage', {
    weak: true, skillTree: { 11: 21311 }, originRelic: saintboneSet(),
  });
  try {
    const { prepare, beforeFight } = await openPawnFight(fixture, 601);
    const heroRow = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    assert.ok(heroRow, 'the hero must be in the BattlePrepareMsg');
    // The hero starts at 0 rage (no fashion) and gains 5 per basic
    // attack: 15 rage after 3 basics. Poison Arrow costs 20 — only
    // the discounted 12 is affordable, and only after the 3rd action
    // grants the discount.
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 21311,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const orders = await collectOrders(fixture, beforeFight, (list) => list
      .some((order) => Number(order.livingId) === 1 && Number(order.orderId) === 21311));
    clearInterval(orderRetry);
    const castIndex = orders.findIndex((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 21311);
    assert.ok(castIndex >= 0, 'the hero must cast Poison Arrow (orderId 21311)');
    const heroOrders = orders.filter((order) => Number(order.livingId) === 1);
    const castOrderPosition = heroOrders.findIndex((order) => Number(order.orderId) === 21311);
    assert.ok(castOrderPosition >= 3,
      `the cast must come after 3 basic attacks (the discount needs 3 stacks); it was hero action ${castOrderPosition + 1}`);
    // The 3rd hero order (the action that completes the 3 stacks)
    // carries the Saintbone payoff buffers 6600023 (rage -40%) and
    // 6600024 (cooldown -40%).
    const thirdOrder = heroOrders[2];
    assert.ok(thirdOrder, 'the hero must act 3 times before the cast');
    for (const payoffBufferId of [6600023, 6600024]) {
      const payoff = bufferOnOrder(thirdOrder, payoffBufferId, 1);
      assert.ok(payoff,
        `the 3rd hero order must carry the ${payoffBufferId} payoff buffer; got ${JSON.stringify(thirdOrder.buffers)}`);
      assert.equal(Number(payoff.curTurn), 2, 'the payoff lasts 2 rounds');
    }
    // The 1st and 2nd hero orders carry the stack markers (pressedNum
    // 1 and 2) — the stacks build one per action.
    assert.equal(Number(bufferOnOrder(heroOrders[0], 6600022, 1)?.pressedNum), 1,
      'the 1st hero order must show 1 Saintbone stack');
    assert.equal(Number(bufferOnOrder(heroOrders[1], 6600022, 1)?.pressedNum), 2,
      'the 2nd hero order must show 2 Saintbone stacks');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Saintbone 660002: the second Poison Arrow fires at ~18s, not ~30s (cooldown -40%)', {
  timeout: 120000,
}, async (t) => {
  // A 900-unit troop (no gear): the troop absorbs the pawn attacks
  // so the weak hero survives the ~18s until the discounted cooldown
  // expires, and its damage is slow enough that the pawn stacks are
  // still alive for the second cast.
  const fixture = await startFixtureServer(t, 'saintbone-cooldown', {
    weak: true, troops: 900, skillTree: { 11: 21311 }, originRelic: saintboneSet(),
  });
  try {
    const { prepare, beforeFight } = await openPawnFight(fixture, 601);
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 21311,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);
    const startedAt = Date.now();
    let firstCastAt = null;
    let secondCastAt = null;
    const orders = await collectOrders(fixture, beforeFight, (list) => {
      const casts = list.filter((order) => Number(order.livingId) === 1
        && Number(order.orderId) === 21311);
      if (casts.length >= 1 && firstCastAt === null) firstCastAt = Date.now();
      if (casts.length >= 2) {
        secondCastAt = Date.now();
        return true;
      }
      return false;
    }, 110000);
    clearInterval(orderRetry);
    const casts = orders.filter((order) => Number(order.livingId) === 1
      && Number(order.orderId) === 21311);
    assert.ok(casts.length >= 2, `the hero must cast Poison Arrow twice; got ${casts.length} casts in ${Date.now() - startedAt}ms`);
    assert.ok(firstCastAt !== null && secondCastAt !== null, 'both cast times must be recorded');
    const gapMs = secondCastAt - firstCastAt;
    // Discounted cooldown 30s * 0.6 = 18s (plus the hero's turn
    // cadence, ~1-2s); the full 30s would hold the second cast past
    // 25s. The rage for the second cast (full 20) is ready after ~4
    // basic attacks, well before 18s, so the cooldown is the gate.
    assert.ok(gapMs < 25000,
      `the second cast must come within 25s of the first (discounted 18s cooldown); gap was ${gapMs}ms`);
    assert.ok(gapMs >= 15000,
      `the second cast must not come before the discounted cooldown (18s); gap was ${gapMs}ms`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

test('Thornblood 660012: after 3 actions the hero heals exactly 5% of max HP', {
  timeout: 120000,
}, async (t) => {
  // No troops: the pawns hit the hero from round 1 (with a troop
  // they target the troop first and the hero is still at full HP on
  // the 3rd action, so the heal would be 0). Two rounds of pawn hits
  // (~64/round) leave the hero a few hundred HP short of full — less
  // than the 5% heal, so the payoff restores him to full HP.
  const fixture = await startFixtureServer(t, 'thornblood-heal', {
    weak: true, troops: 0, originRelic: thornbloodSet(),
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
    const orders = await collectOrders(fixture, beforeFight, (list) =>
      heroBasicDamages(list, targetId).length >= 3);
    const heroOrders = orders.filter((order) => Number(order.livingId) === 1);
    assert.ok(heroOrders.length >= 3, 'the hero must act 3 times');
    const thirdOrder = heroOrders[2];
    // The 3rd order shows 3 Thornblood stacks and carries the heal:
    // a damage result on the hero with a negative value.
    const marker = bufferOnOrder(thirdOrder, 6600122, 1);
    assert.ok(marker, `the 3rd hero order must carry the 6600122 marker; got ${JSON.stringify(thirdOrder.buffers)}`);
    assert.equal(Number(marker.pressedNum), 3, 'the marker must show 3 stacks');
    const maxHeal = Math.floor(heroMaxHp * 5 / 100);
    const heal = (thirdOrder.damages || [])
      .find((result) => Number(result.livingId) === 1 && Number(result.damageValue) < 0);
    assert.ok(heal,
      `the 3rd hero order must heal the hero; got ${JSON.stringify(thirdOrder.damages)}`);
    // With no troops the pawns hit the hero for ~400 each, so by the
    // 3rd action he is missing far more than 5% of max HP — the heal
    // is the full 5%, not capped by the missing HP.
    assert.equal(Number(heal.damageValue), -maxHeal,
      `the heal must be exactly 5% of max HP (${maxHeal}); got ${heal.damageValue}`);
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
