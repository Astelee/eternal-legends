'use strict';

// Bleed / DoT (AttackType 305) on the HERO's side — the ChatGPT audit
// (conversation "Levantamento de sistemas de combate (1)", section 71)
// found the executor in tutorialBattleAttack only looked the 305 status
// up when the acting actor was an ENEMY (or in a Sylph Arena battle).
// In a normal battle a bleed on the hero or an ally therefore never
// ticked: the status sat on the bar until its rounds ran out, while the
// same bleed on an enemy ticked on every action.
//
// The fix (this worktree) un-gates the lookup so the tick fires on the
// action of ANY afflicted actor — hero, pet, guard, troops, enemies —
// with the same per-actor HP resolution the heal-over-time block above
// it already uses, and consumes one trigger per action.
//
// Why this test does NOT (and cannot) show a hero-side tick in a solo
// battle: an exhaustive check of the live data proves NO solo-play path
// can place a real 305 status on the hero or an ally:
//   - enemies only ever cast attackerTemplate.DefaultSkill; no hero or
//     pawn template in the data has a 305 DefaultSkill (Wilds bosses
//     that own bleed AI skills — Rei Lagarto Sangrento 501, Verme
//     Espiritual 502, Vento Espiritual 407 — never cast them);
//   - 305 is excluded from procs (server/battle-proc-passives.js) and
//     from passive state; talent 305 effects target the damaged enemies;
//   - King Tower defenders' SuiteSkills (1092/1094/1142/1252/4010 and
//     1082/1084/1242) contain no 305 buffer;
//   - the marriage "Sangramento Fatal" skills (1000300-1000309) target
//     the enemy (TargetType 1);
//   - the Avatar Délfico skill 10030601 — the only hero skill whose
//     305 buffer targets allies (TargetType 2, VP -540, VC 1) — is NOT
//     a bleed: its buffer name is "Restore HP to all allies equal to
//     {ValuePercent}% MDMG", and isImmediateHealBuffer deliberately
//     skips status creation for it. All TargetType-2 305 buffers
//     (10030601-10030610) are the same heal rows.
// The ONLY live vector for a hero-side bleed is PvP: the remote hero's
// Redemoinho lands a 305 on the local hero through the shared-action
// state sync (applyGuildBattlePvpAction), and the local hero's next
// tutorialBattleAttack is where the tick must fire. That is Diego's
// phone test (see the commit message). A PvP integration test would
// need the full guild-battle entry + coordinator-mocked attack +
// shared-action flow — no existing test drives any of those steps —
// so it is out of scope for this commit.
//
// What THIS test proves, from the AttackOrderMsg packets (code 153)
// the client actually receives, in a real fight against the Wind
// Beast Chimera:
//
//   The hero casts Avatar Délfico 10030601 on turn 1. The cast shows
//   the 10030601 client buffers on the hero (targetId 1) and on the
//   troop — the skill fired and the buffers are displayed — but, being
//   an immediate-heal marker, it creates NO server 305 status. The
//   troop's and the hero's following actions must therefore carry NO
//   self-damage tick: the fix un-gates the lookup so the troop's
//   action now ENTERS the tick block (before the fix it skipped it
//   entirely), and this test guards that the ungated lookup correctly
//   finds no status and debits nothing — no spurious ally tick from
//   the refactor. (Before the fix this test also passes, by skipping
//   the block; it is a refactor guard, not the fix's proof. The fix's
//   proof is the code-path parity with the proven enemy tick — the
//   same lookup, the same damagePerTick, the same HP resolution the
//   heal-over-time block uses for every actor — plus the PvP phone
//   test.)
//
// Run: node --test server/bleed-hero-coverage.integration.test.js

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
    if (child.exitCode !== null) throw new Error('isolated bleed-hero server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await sleep(50);
  }
  throw new Error('isolated bleed-hero server did not become healthy');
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

// Fixture server + grade-160 Archer hero that knows Avatar Délfico
// 10030601 (skill-tree index 11) and fields one troop (pawn 10101).
// No auto-fight: the hero's later turns resolve through the idle timer
// (400 ms) with the basic attack, so the fight runs on its own while the
// test watches the troop's and the hero's orders.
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
      console.error(`[bleed-hero] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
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
      console.warn(`Bleed hero test temp cleanup failed: ${error.message}`);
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
  // Avatar Délfico 10030601 (skill-tree index 11): its 305 buffer is an
  // immediate-heal marker on the caster's allies — it must create no
  // server status and therefore no tick (see the header comment).
  gameState.skillTree = { 11: 10030601 };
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

test('Avatar Délfico 305 is an immediate-heal marker: no server status, no ally tick', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'bleed-hero-troop', 160);
  try {
    const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
    assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
    assert.equal(Number(chimeraSpawn.level), 160);

    const { prepare, beforeFight } = await fixture.attackWilds(chimeraSpawn, 'chimera bleed-hero fight');
    const bossRole = (prepare.heros || [])
      .filter((entry) => Number(entry.side) === 2)
      .find((entry) => Number(entry.maxHp) === 72_000_000);
    assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
    const chimeraLivingId = Number(bossRole.livingId) || 0;
    assert.ok(chimeraLivingId > 0, 'the Chimera must have a livingId');
    const troopRole = (prepare.soldiers || [])
      .find((entry) => Number(entry.side) === 1);
    assert.ok(troopRole, 'the hero troop must be in the BattlePrepareMsg');
    const troopLivingId = Number(troopRole.livingId) || 0;
    assert.ok(troopLivingId > 0 && troopLivingId !== 1, 'the troop must have its own livingId');
    const troopMaxHp = Number(troopRole.maxHp) || Number(troopRole.hp) || 0;
    assert.ok(troopMaxHp > 1, `the troop must have maxHp > 1, got ${troopMaxHp}`);

    fixture.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    // Queue Avatar Délfico for the hero's turn (10008 = U_B_HERO_ORDER).
    // Re-send until it fires — a rejected tap is consumed, the next tap
    // queues for the next turn. It must fire on turn 1, while the hero
    // is at full HP, so the cast is unambiguous.
    const sendSkillOrder = () => {
      try {
        fixture.send(10008, gameProto.battle.UseSkillMsg, {
          battleId: prepare.battleId, heroId: 1, skillId: 10030601,
        });
      } catch {}
    };
    sendSkillOrder();
    const orderRetry = setInterval(sendSkillOrder, 700);

    // Wait for: the hero's Avatar cast (it must be the hero's FIRST
    // order — turn 1, full HP), then two troop orders and one further
    // hero order after the cast. Later turns resolve through the 400 ms
    // idle timer with the basic attack, so the fight runs on its own.
    const waitDeadline = Date.now() + 90000;
    let heroCastIndex = -1;
    let troopOrdersAfterCast = [];
    let heroOrdersAfterCast = [];
    while (Date.now() < waitDeadline) {
      const orders = decodeOrders(fixture.received.slice(beforeFight));
      if (heroCastIndex < 0) {
        heroCastIndex = orders.findIndex((order) => Number(order.livingId) === 1
          && Number(order.orderId) === 10030601);
        if (heroCastIndex >= 0) clearInterval(orderRetry);
      }
      if (heroCastIndex >= 0) {
        troopOrdersAfterCast = orders.slice(heroCastIndex + 1)
          .filter((order) => Number(order.livingId) === troopLivingId);
        heroOrdersAfterCast = orders.slice(heroCastIndex + 1)
          .filter((order) => Number(order.livingId) === 1);
        if (troopOrdersAfterCast.length >= 2 && heroOrdersAfterCast.length >= 1) break;
      }
      await sleep(500);
    }
    clearInterval(orderRetry);
    assert.ok(heroCastIndex >= 0, 'the hero must cast Avatar Délfico (orderId 10030601)');
    assert.ok(troopOrdersAfterCast.length >= 2, `need 2 troop orders after the cast, got ${troopOrdersAfterCast.length}`);
    assert.ok(heroOrdersAfterCast.length >= 1, `need 1 hero order after the cast, got ${heroOrdersAfterCast.length}`);

    const orders = decodeOrders(fixture.received.slice(beforeFight));
    const heroCast = orders[heroCastIndex];
    assert.ok(heroCast, 'the hero must cast Avatar Délfico (orderId 10030601)');
    // The Avatar must be the hero's FIRST order: turn 1, hero at full HP.
    const firstHeroOrder = orders.find((order) => Number(order.livingId) === 1);
    assert.equal(Number(firstHeroOrder.orderId), 10030601,
      `the Avatar must fire on the hero's first turn (full HP), got first hero orderId ${Number(firstHeroOrder.orderId)}`);

    // (a) The cast order carries the 10030601 client buffers on the hero
    // (targetId 1) and on the troop, each lasting 1 turn: the skill
    // fired and the buffers are displayed, so "no tick" below is
    // meaningful and not "the skill never fired".
    const heroBuffer = (heroCast.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10030601
        && Number(buffer.targetId) === 1);
    assert.ok(heroBuffer, `the 10030601 buffer must be on the hero; got ${JSON.stringify(heroCast.buffers)}`);
    assert.equal(Number(heroBuffer.curTurn), 1, 'the hero buffer lasts 1 turn');
    const troopBuffer = (heroCast.buffers || [])
      .find((buffer) => Number(buffer.templateId ?? buffer.bufferId) === 10030601
        && Number(buffer.targetId) === troopLivingId);
    assert.ok(troopBuffer, `the 10030601 buffer must be on the troop; got ${JSON.stringify(heroCast.buffers)}`);
    assert.equal(Number(troopBuffer.curTurn), 1, 'the troop buffer lasts 1 turn');

    // (b) No tick on the troop's next action in the same round: the
    // heal-marker 305 creates no server status, so the (now ungated)
    // lookup in tutorialBattleAttack must find nothing and debit
    // nothing. Any self-damage entry on the troop would be a spurious
    // tick from the refactor.
    const firstTroopOrder = troopOrdersAfterCast[0];
    const troopSelfDamage = (firstTroopOrder.damages || [])
      .filter((result) => Number(result.livingId) === troopLivingId
        && Number(result.damageValue) > 0);
    assert.deepEqual(troopSelfDamage, [],
      `the troop must take no self-damage tick after the Avatar cast; got ${JSON.stringify(troopSelfDamage)}`);

    // (c) Still no tick on the troop's following action.
    const secondTroopOrder = troopOrdersAfterCast[1];
    const secondSelfDamage = (secondTroopOrder.damages || [])
      .filter((result) => Number(result.livingId) === troopLivingId
        && Number(result.damageValue) > 0);
    assert.deepEqual(secondSelfDamage, [],
      `the troop must take no self-damage tick on its second action; got ${JSON.stringify(secondSelfDamage)}`);

    // (d) No tick on the hero's next-round action either.
    const nextHeroOrder = heroOrdersAfterCast[0];
    const heroSelfDamage = (nextHeroOrder.damages || [])
      .filter((result) => Number(result.livingId) === 1
        && Number(result.damageValue) > 0);
    assert.deepEqual(heroSelfDamage, [],
      `the hero must take no self-damage tick on his next action; got ${JSON.stringify(heroSelfDamage)}`);

    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
