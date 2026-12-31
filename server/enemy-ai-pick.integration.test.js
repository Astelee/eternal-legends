'use strict';

// Audit Fase 5 (§7) — the enemy AI rotation in a real battle.
//
// Before this phase no code read t_s_heroai, so every boss fought with
// its DefaultSkill only. This file proves the wiring end to end in a
// Wilds Chimera fight (the same vehicle as Fase 4): the Chimera's AI
// 229504 rotation is
//   [23030401, 23030401, 23030402, 23030401, 23030402, 23030403]
// (175% / 175% / 155% / 175% / 155% / 235%), and its DefaultSkill
// 60091 (100%) must never fire once the AI is wired. The three AI
// skills carry empty descriptions, so all of them resolve to living[0]
// — the measurement stack — and their damage steps are measurable
// there. The fight also reaches round 15, where the CrazySkill 60997
// ("Fury Burst") is selected once.
//
// Vehicle notes (from Fase 4): the Chimera's raw hit is ~1.8M at 100%,
// so a 235% hit is ~4.2M. The measurement stack is a 10,000-count
// Demon Knight (11001, 149.95M HP): the per-hit cap is maxHp/20 =
// 7.5M, above every AI hit, so the 175/155/235 steps are visible
// instead of flattened by the cap. The stack takes every Chimera hit
// (living[0]) and survives ~40 of them — enough for 18+ boss actions.
//
// Run: node --test server/enemy-ai-pick.integration.test.js
// (integration tests run ONE file at a time, machine quiet — the
// harness health check times out under parallel load.)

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
const CHIMERA_AI_SKILLS = [23030401, 23030402, 23030403];
const CHIMERA_DEFAULT_SKILL = 60091;
const CHIMERA_CRAZY_SKILL = 60997;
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
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Runs ONE Wilds Chimera fight with the given troop stacks (site order)
// and collects orders until `until(orders, prepare)` is true or the
// timeout expires. Returns { prepare, orders }.
async function runChimeraFight(t, tag, stacks, until, timeoutMs = 180000) {
  const tempRoot = createTestWorkspace(t, `eai-${tag}`);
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
  const reg = await registerAndLogin(baseUrl, `eai-${tag}-${Date.now().toString(36)}`);
  assert.equal(reg.status, 200, 'register');
  const { account } = await reg.json();
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
  const gs = JSON.parse(row.game_state || '{}');
  gs.weary = 200;
  gs.tutorialCompletedAt = Date.now();
  gs.starterKitGranted = true;
  // Grade-160 Archer, NO skill tree, basic gear only, NO guard, NO Sylph.
  gs.armyPawns = stacks.map((s, i) => ({ site: i + 1, templateId: s.templateId, count: s.count }));
  gs.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  gs.heroRage = 100;
  gs.skillTree = {};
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
  const chimeraSpawn = grid.wildLand.find((e) => Number(e.templateId) === 419);
  assert.ok(chimeraSpawn, 'chimera spawn');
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
    mapId: WILDS_MAP_ID, posX: Number(chimeraSpawn.posX), posY: Number(chimeraSpawn.posY),
    nodeId: Number(chimeraSpawn.id), sonNodeId: 0, op: 0,
  });
  await waitFor('prepare 157', (pk) => pk.slice(before).some((p) => p.code === 157), 30000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(received.slice(before).find((p) => p.code === 157).body);
  send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await waitFor('start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
  const deadline = Date.now() + timeoutMs;
  let orders = [];
  while (Date.now() < deadline) {
    orders = received.slice(before).filter((p) => p.code === 153)
      .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
    if (until(orders, prepare)) break;
    await sleep(250);
  }
  try { sock.close(); } catch {}
  return { prepare, orders };
}

// The Chimera's own orders (skill casts), in fight order, with the
// non-crit, non-parry damage each dealt to the measurement stack.
function chimeraActions(orders, prepare) {
  const chimera = (prepare.heros || []).find((h) => Number(h.side) === 2 && Number(h.maxHp) === CHIMERA_MAX_HP);
  const chimeraId = chimera ? Number(chimera.livingId) : 0;
  const measureId = Number((prepare.soldiers || []).find((s) => Number(s.side) === 1)?.livingId) || 0;
  const actions = [];
  for (const order of orders) {
    if (Number(order.livingId) !== chimeraId) continue;
    const damages = (order.damages || []).filter((d) => Number(d.livingId) === measureId);
    actions.push({
      skillId: Number(order.orderId),
      damage: damages.filter((d) => Number(d.extraData) !== 1 && !d.parry)
        .map((d) => Number(d.damageValue)),
      buffers: (order.buffers || []).map((b) => Number(b.templateId)),
    });
  }
  return { chimeraId, measureId, actions };
}

test('Chimera AI rotation: the boss cycles its 23030x0x skills and never uses DefaultSkill 60091', {
  timeout: 420000,
}, async (t) => {
  // Demon Knight FIRST (measurement stack, 7.5M per-hit cap) + Knight,
  // Hunter, Paladin, Griffin at 900. No Priest: its -15% debuff would
  // scale every Chimera hit (ratios survive, but the raw medians are
  // cleaner without it).
  const stacks = [
    { templateId: 11001, count: 10000 },
    { templateId: 10601, count: 900 },
    { templateId: 10201, count: 900 },
    { templateId: 10301, count: 900 },
    { templateId: 10401, count: 900 },
  ];
  const fight = await runChimeraFight(t, 'chimera-ai', stacks, (orders, prepare) => {
    const { actions } = chimeraActions(orders, prepare);
    // 24 actions = four rotation cycles: four casts of the 235% skill
    // for the damage-step median (at 18 actions it has only two casts,
    // and a crit/parry on either leaves the median on a single hit).
    return actions.length >= 24;
  });
  const { actions } = chimeraActions(fight.orders, fight.prepare);
  console.error(`[eai-chimera-ai] CHIMERA-ACTIONS n=${actions.length} skills=${actions.map((a) => a.skillId).join(',')}`);
  assert.ok(actions.length >= 24, `the fight must last 24+ Chimera actions (got ${actions.length})`);

  // The first 12 actions are the rotation twice, in exact data order.
  // (Round 15's CrazySkill 60997 can only appear from action 13 on.)
  const firstTwelve = actions.slice(0, 12).map((a) => a.skillId);
  assert.deepEqual(firstTwelve, [
    23030401, 23030401, 23030402, 23030401, 23030402, 23030403,
    23030401, 23030401, 23030402, 23030401, 23030402, 23030403,
  ], 'the first 12 Chimera actions must be two exact rotation cycles');
  assert.ok(!actions.some((a) => a.skillId === CHIMERA_DEFAULT_SKILL),
    'DefaultSkill 60091 must never fire once the AI is wired');

  // Round 15: Fury Burst 60997 fires exactly once, after the first 12
  // actions (battle.round starts at 0, so the 15th action lands on
  // round 14 or 15 — the window 13-18 absorbs the off-by-one).
  const crazy = actions.slice(12, 18).filter((a) => a.skillId === CHIMERA_CRAZY_SKILL);
  assert.equal(crazy.length, 1,
    `Fury Burst 60997 must fire exactly once in actions 13-18 (got ${crazy.length} in ${actions.slice(12, 18).map((a) => a.skillId).join(',')})`);
  assert.equal(actions.slice(0, 12).filter((a) => a.skillId === CHIMERA_CRAZY_SKILL).length, 0,
    'Fury Burst must not fire in the first 12 actions');

  // The skills land their buffers on the measurement stack.
  const withBuffers = actions.filter((a) => CHIMERA_AI_SKILLS.includes(a.skillId)
    && a.buffers.some((id) => CHIMERA_AI_SKILLS.includes(id)));
  assert.ok(withBuffers.length >= 6,
    `AI skill casts must carry their buffers (got ${withBuffers.length} with buffers)`);

  // Damage steps: 235% > 175% > 155% on the same stack, non-crit and
  // non-parry only. Ratios are reported; the ordering is asserted with
  // a margin because the skills' own buffers (AT6/AT51/AT24) ride along.
  const damageBySkill = {};
  for (const skillId of CHIMERA_AI_SKILLS) {
    damageBySkill[skillId] = actions
      .filter((a) => a.skillId === skillId)
      .flatMap((a) => a.damage);
  }
  const medians = {};
  for (const skillId of CHIMERA_AI_SKILLS) {
    medians[skillId] = median(damageBySkill[skillId]);
    console.error(`[eai-chimera-ai] SKILL ${skillId} n=${damageBySkill[skillId].length} median=${medians[skillId]}`);
  }
  console.error(`[eai-chimera-ai] RATIOS 403/401=${medians[23030401] ? (medians[23030403] / medians[23030401]).toFixed(3) : 'n/a'} (expect ~1.343) 402/401=${medians[23030401] ? (medians[23030402] / medians[23030401]).toFixed(3) : 'n/a'} (expect ~0.886)`);
  assert.ok(medians[23030403] > medians[23030401],
    `235% skill 23030403 (median ${medians[23030403]}) must hit harder than 175% skill 23030401 (median ${medians[23030401]})`);
  assert.ok(medians[23030401] > medians[23030402],
    `175% skill 23030401 (median ${medians[23030401]}) must hit harder than 155% skill 23030402 (median ${medians[23030402]})`);
});
