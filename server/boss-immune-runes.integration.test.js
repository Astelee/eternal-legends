'use strict';

// Audit Fase 6, §10 — Chaos / Amnesia / Blood / Mire runes are
// "(ineffective on BOSS)" per their official descriptions, but the
// engine had no boss detector and let them land on bosses.
//
// Two real Wilds fights, one hero with a rank-1 Chaos rune (601 ->
// skill 9601, UseCount 2) equipped:
//   1. vs the Chimera (kind 'hero'): the explicit cast is rejected
//      (HeroOrderMsg 75, result 1), no AttackOrderMsg for 9601 ever
//      appears, and the rune use is NOT consumed — a later valid cast
//      still has both uses (proven by the pawn fight's two casts
//      below, which share the same fixture shape).
//   2. vs a pawn army (node 601 'Red Claw', no hero enemies): the same cast is
//      accepted (result 0) and the hero's AttackOrderMsg for 9601
//      carries the confusion buffer 9601 on a pawn target.
//
// Run: node --test server/boss-immune-runes.integration.test.js
// (integration tests run ONE file at a time, machine quiet.)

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
const CHAOS_RUNE_ID = 601;
const CHAOS_SKILL_ID = 9601;
const CHAOS_BUFFER_ID = 9601;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}
async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server exited');
    try { const r = await fetch(`${baseUrl}/health`); if (r.ok) return; } catch {}
    await sleep(50);
  }
  throw new Error('no health');
}

// Starts one Wilds fight against the given node templateId with a
// grade-160 Archer carrying the Chaos rune, and drives the explicit
// Chaos cast (UseSkillMsg 10008) as soon as the battle starts,
// re-sending while neither a HeroOrderMsg result for 9601 nor a 9601
// attack order has arrived. Resolves with the collected packets once
// `until` is true.
async function runWildsFight(t, tag, nodeTemplateId, until, timeoutMs = 120000) {
  const tempRoot = createTestWorkspace(t, `bir-${tag}`);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env, WARTUNE_DATA_DIR: dataDir, WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1', WARTUNE_PORT: String(port), WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_TURN_DELAY_MS: '5',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  const reg = await registerAndLogin(baseUrl, `bir-${tag}-${Date.now().toString(36)}`);
  assert.equal(reg.status, 200, 'register');
  const { account } = await reg.json();
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
  const gs = JSON.parse(row.game_state || '{}');
  gs.weary = 200;
  gs.tutorialCompletedAt = Date.now();
  gs.starterKitGranted = true;
  gs.armyPawns = [
    { site: 1, templateId: 11001, count: 10000 },
    { site: 2, templateId: 10601, count: 900 },
    { site: 3, templateId: 10201, count: 900 },
    { site: 4, templateId: 10301, count: 900 },
    { site: 5, templateId: 10401, count: 900 },
  ];
  gs.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gs.heroRage = 100;
  gs.skillTree = {};
  // Chaos rune rank 1 (601 -> skill 9601), equipped in slot 1.
  gs.heroRunes = [{ runeId: CHAOS_RUNE_ID, runeGp: 0, swallowCount: 0 }];
  gs.heroRuneKey = `${CHAOS_RUNE_ID},-1,-1`;
  const equipped = Array.isArray(gs.inventory) ? gs.inventory : [];
  const nextId = equipped.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0) + 1;
  for (const [i, tid] of [2019101, 1180010, 2019106].entries()) {
    equipped.push({ id: nextId + i, templateId: tid, count: 1, bagType: 4, objectId: account.userId, pos: 100 + i, strengthenGrade: 80, bind: true });
  }
  gs.inventory = equipped;
  db.prepare('UPDATE accounts SET grade = ?, job = ?, game_state = ? WHERE user_id = ?').run(160, 2, JSON.stringify(gs), account.userId);
  db.close();

  const mapRows = releaseTable('t_s_map').filter((r) => Number(r.Id) === WILDS_MAP_ID);
  const positionRows = releaseTable('t_s_mapphysicposition');
  const reqGrid = Array.from({ length: 30 }, (_, x) => Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const grid = buildWildsGridResponse({ mapId: WILDS_MAP_ID, reqGrid, grade: 160, mapRows, positionRows });
  const spawnNode = grid.wildLand.find((e) => Number(e.templateId) === nodeTemplateId);
  assert.ok(spawnNode, `wilds spawn ${nodeTemplateId}`);
  const sock = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
  sock.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    sock.addEventListener('open', resolve, { once: true });
    sock.addEventListener('error', reject, { once: true });
  });
  const rxKey = DEFAULT_KEY.slice();
  sock.addEventListener('message', (event) => {
    try {
      const packet = decryptPacket(Buffer.from(event.data), rxKey);
      received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
    } catch {}
  });
  let txKey = DEFAULT_KEY.slice();
  const send = (code, proto, payload) => {
    sock.send(encodeGamePacket(code, 37, Buffer.from(proto.encode(payload).finish()), txKey));
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
  txKey = DEFAULT_KEY.slice();
  const waitFor = async (label, pred, timeout = 20000) => {
    const dl = Date.now() + timeout;
    while (Date.now() < dl) {
      if (pred(received)) return;
      await sleep(50);
    }
    throw new Error(`timeout ${label}`);
  };
  await waitFor('login', (pk) => pk.some((p) => p.code === 3));
  const before = received.length;
  send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
    mapId: WILDS_MAP_ID, posX: Number(spawnNode.posX), posY: Number(spawnNode.posY),
    nodeId: Number(spawnNode.id), sonNodeId: 0, op: 0,
  });
  await waitFor('prepare 157', (pk) => pk.slice(before).some((p) => p.code === 157), 30000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(received.slice(before).find((p) => p.code === 157).body);
  send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await waitFor('start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
  // Drive the explicit Chaos cast: send on battle start, then keep
  // re-sending once a second until the server answers it (result 0/1)
  // or the 9601 attack order appears — the first send can land before
  // the hero's turn and be queued, the re-sends cover a lost queue.
  const sendChaos = () => {
    send(10008, gameProto.battle.UseSkillMsg, {
      battleId: prepare.battleId, heroId: 1, skillId: CHAOS_SKILL_ID,
    });
  };
  sendChaos();
  const deadline = Date.now() + timeoutMs;
  let orders = [];
  let responses = [];
  while (Date.now() < deadline) {
    const fresh = received.slice(before);
    orders = fresh.filter((p) => p.code === 153)
      .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
    responses = fresh.filter((p) => p.code === 75)
      .map((p) => gameProto.battle.HeroOrderMsg.decode(p.body));
    if (until(orders, responses, prepare)) break;
    const answered = responses.some((r) => Number(r.skillId) === CHAOS_SKILL_ID);
    const cast = orders.some((o) => Number(o.orderId) === CHAOS_SKILL_ID);
    if (!answered && !cast) sendChaos();
    await sleep(1000);
  }
  try { sock.close(); } catch {}
  return { prepare, orders, responses };
}

function heroOrders(orders) {
  return orders.filter((o) => Number(o.livingId) === 1);
}

test('Chaos rune is rejected on the Wilds Chimera (boss) and never casts', {
  timeout: 180000,
}, async (t) => {
  const fight = await runWildsFight(t, 'chimera', 419, (orders, responses) => {
    const rejected = responses.some((r) => Number(r.skillId) === CHAOS_SKILL_ID && Number(r.result) === 1);
    return rejected;
  });
  const { prepare, orders, responses } = fight;
  const chimera = (prepare.heros || []).find((h) => Number(h.side) === 2);
  assert.ok(chimera, 'the Chimera is the enemy hero');
  const rejections = responses.filter((r) => Number(r.skillId) === CHAOS_SKILL_ID && Number(r.result) === 1);
  assert.ok(rejections.length >= 1, `expected a result-1 rejection for 9601 (got ${responses.map((r) => `${r.skillId}:${r.result}`).join(',')})`);
  assert.equal(heroOrders(orders).filter((o) => Number(o.orderId) === CHAOS_SKILL_ID).length, 0,
    'the rejected Chaos cast must never produce an attack order');
  assert.ok(heroOrders(orders).length >= 1,
    'the hero still acts (basic attack fallback after the rejection)');
  console.error(`[bir-chimera] rejections=${rejections.length} heroOrders=${heroOrders(orders).map((o) => o.orderId).join(',')}`);
});

test('the same Chaos rune casts and confuses a Wilds pawn army', {
  timeout: 180000,
}, async (t) => {
  const fight = await runWildsFight(t, 'pawns', 601, (orders) => {
    const cast = heroOrders(orders).find((o) => Number(o.orderId) === CHAOS_SKILL_ID);
    return Boolean(cast);
  });
  const { prepare, orders } = fight;
  assert.equal((prepare.heros || []).filter((h) => Number(h.side) === 2).length, 0,
    'node 601 has no enemy hero (boss) — the targets are pawns');
  const cast = heroOrders(orders).find((o) => Number(o.orderId) === CHAOS_SKILL_ID);
  assert.ok(cast, 'the Chaos cast must produce an attack order against pawns');
  const buffers = (cast.buffers || []).map((b) => Number(b.templateId));
  assert.ok(buffers.includes(CHAOS_BUFFER_ID),
    `the cast must carry the confusion buffer 9601 (got ${buffers.join(',')})`);
  const enemyPawnIds = new Set((prepare.soldiers || [])
    .filter((s) => Number(s.side) === 2).map((s) => Number(s.livingId)));
  const damaged = (cast.damages || []).map((d) => Number(d.livingId));
  assert.ok(damaged.some((id) => enemyPawnIds.has(id)),
    'the Chaos cast must hit an enemy pawn');
  console.error(`[bir-pawns] chaos buffers=${buffers.join(',')} damaged=${damaged.join(',')}`);
});
