'use strict';

// Audit Fase 4 (tropas) — the 9 HighSkills P13 did not prove in battle,
// plus their debuff EFFECTS (not just the cast).
//
// Coverage of the 11 troop HighSkills (official 4.2, one per MasterType):
//   P13 (troop-highskill.integration.test.js, commit 6627aad) proved in a
//   real Demonic Region fight that 11 (Lancer Enhanced Attack) and 71
//   (Angel Restoration) are in the payload, cast, and land their buffer
//   (11 on the enemy, 71 on a healed ally). That vehicle is DEAD on
//   current main: commit 9356f39 (Dec 30 22:38, Diego's decision) excludes
//   troops from every multiplayer release-campaign battle, and campaign
//   5301 has Capacity 10000.
//   This file proves the remaining 9 in a Wilds Chimera fight:
//     21 Hunter  (buffer 21, AT31, enemy crit effect +30)
//     31 Paladin (buffer 31, AT31, enemy crit effect +50)
//     41 Griffin (buffer 41, AT14, enemy healing -50%)
//     51 Priest  (buffer 51, AT20, enemy damage -15%)
//     61 Knight  (buffer 61, AT16, enemy crit rate -50)
//     81 Templar (buffer 81, AT43, enemy block -50)
//     91 Warlock (buffer 91, AT14, enemy healing -30%)
//     86 Demon Knight (buffer 86, AT17, enemy crit damage -30%)
//     96 Dark Angel   (buffer 96, AT15, ally damage received -10%)
//   and proves the 51 (AT20) and 96 (AT15) debuffs actually change the
//   damage the Chimera deals to the measurement stack.
//
// Vehicle: Wilds Chimera (hero template 16371, 72M HP). The Chimera does
// NOT fight with its DefaultSkill 60091: its template AI id 229504 points
// at a t_s_heroai profile whose Skills rotation is [23030401, 23030401,
// 23030402, 23030401, 23030402, 23030403] (CrazySkill 60997 on turn 15),
// all Cost 0 / CoolDown 0, so the rotation is always usable and 60091
// never fires (Fase 7 probe: 0 casts in 3 x 122 Chimera actions; the old
// CHIMERA_SKILL = 60091 filter therefore matched nothing and the fight
// always ran the 150 s timeout). The Chimera's damaging orders are the
// rotation skills (plus 60997 / 60091 if either ever fires), so the
// measurement below takes ANY Chimera order that damages the stack.
// The rotation's AcceptObjects (1 / 21 / 3) spread the hits across the
// stacks — the Chimera focuses the first living stack for ~20 hits, then
// the next — so the measurement stack is placed FIRST (site 1) with a
// count that puts the per-hit cap ABOVE the Chimera's raw damage
// (Knight 10601: count 20000, 100.98M HP, cap 5.05M; Demon Knight
// 11001: count 10000, 149.95M HP, cap 7.5M). The stack takes ~28 hits
// (Knight) and dies; every other stack is 900-count and is hit in turn
// after it.
//
// The per-hit cap (maxHp/20 in the Wilds, index.js:30313) shapes what is
// measurable on each stack, and the count is chosen so the cap sits
// ABOVE the rotation's raw damage (1.8M x 155-235% = 2.79-4.23M):
//   - Knight (cap 5.05M at count 20000): every rotation hit is below
//     the cap, so the -15% debuff shows its full 0.85x and a Chimera
//     crit shows its 1.5x. (At the old count 10000 the cap was 2.52M,
//     BELOW the raw: every hit landed on the cap and the debuff showed
//     at best 2.37/2.52 = 0.94x on the one skill whose debuffed raw
//     fell below the cap — the 0.92 bound was unachievable. The count
//     is the fixture that restores the design's own premise, "the raw
//     hit is below the cap"; the 0.85x expectation and 0.92x bound are
//     unchanged.)
//   - Demon Knight (cap 7.5M): the raw hit is BELOW the cap, so the
//     -10% debuff and the 1.05x (86-covered) vs 1.5x crit levels are
//     directly visible.
//
// Effect measurement is A/B across two fights (a within-fight
// before/after window is unusable: all troops act before the Chimera in
// round 1, so the first Priest/Dark Angel cast usually lands before the
// Chimera's first hit). Test fight vs control fight differ ONLY by the
// presence of the debuff family; the measurement stack, its count, and
// the other families are identical in both. The Q1 of the Chimera's
// hits on the measurement stack after the first debuff (test) is
// compared with the Q1 of all its hits (control):
//   51: expect ~0.85x (bound 0.92x); 96: expect ~0.90x (bound 0.96x).
// Q1 sits below the crit cluster (see the quartile comment below), so
// it is robust to the Chimera's crits and to the other families'
// debuffs, which are present in BOTH fights and do not change the
// Chimera's non-crit basic damage (21/31 raise the chance the Chimera
// RECEIVES crits; 41/91 cut healing the Chimera never receives; 61 cuts
// the Chimera's crit rate in both; 81 cuts the Chimera's block; 86 cuts
// the Chimera's crit DAMAGE).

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
// The Chimera's damaging orders are its AI-rotation skills (23030401 /
// 23030402 / 23030403, Crazy 60997 on turn 15); its DefaultSkill 60091
// never fires while the rotation is usable. See the header above.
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
// First quartile: the effect statistic. The Chimera crits ~45% of the time
// when its crit rate is not cut (battle B has no 61), and a crit with the
// 86 debuff up is 1.05x — close enough to the non-crit level that the
// MEDIAN of a ~45%-crit sample falls in the crit cluster (observed
// allMedian 1,689,845 = 0.94x raw instead of 0.90x). Q1 sits in the
// covered non-crit cluster in both fights (non-crits are 55% of hits),
// so Q1(test after debuff) / Q1(control) isolates the debuff.
function quantile(values, q) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(q * sorted.length)))];
}

// Runs ONE Wilds Chimera fight with the given troop stacks (site order)
// and collects orders until `until(orders, prepare)` is true or the
// timeout expires. Returns { prepare, orders, payload }.
async function runChimeraFight(t, tag, stacks, until, timeoutMs = 150000) {
  const tempRoot = createTestWorkspace(t, `thsr-${tag}`);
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
  const reg = await registerAndLogin(baseUrl, `thsr-${tag}-${Date.now().toString(36)}`);
  assert.equal(reg.status, 200, 'register');
  const { account } = await reg.json();
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
  const gs = JSON.parse(row.game_state || '{}');
  gs.weary = 200;
  gs.tutorialCompletedAt = Date.now();
  gs.starterKitGranted = true;
  // Grade-160 Archer, NO skill tree, basic gear only, NO guard, NO Sylph:
  // the only buffers that can land on the Chimera are the troops' own
  // HighSkills.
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
  const payload = (prepare.soldiers || [])
    .filter((s) => Number(s.side) === 1)
    .map((s) => ({ tempId: Number(s.tempId), skillId: (s.skillId || []).map(Number) }));
  console.error(`[${tag}] PAYLOAD ${JSON.stringify(payload)}`);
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
  return { prepare, orders, payload };
}

// Summarizes one fight: which HighSkills cast (orders + buffers on the
// Chimera), and the Chimera's basic hits on the measurement stack
// (first troop, livingId of the first side-1 soldier).
// debuffOnAlly: the debuff is a heal skill (96) — its buffer lands on the
// healed ALLIES, not on the Chimera, so the "first debuff" index is the
// first cast order, not the first buffer on the Chimera.
function summarizeFight(orders, prepare, highSkillIds, debuffId, debuffOnAlly = false) {
  const chimera = (prepare.heros || []).find((h) => Number(h.side) === 2 && Number(h.maxHp) === CHIMERA_MAX_HP);
  const chimeraId = chimera ? Number(chimera.livingId) : 0;
  const firstTroop = (prepare.soldiers || []).find((s) => Number(s.side) === 1);
  const measureId = firstTroop ? Number(firstTroop.livingId) : 0;
  const troopByLivingId = new Map();
  for (const s of prepare.soldiers || []) {
    if (Number(s.side) === 1) troopByLivingId.set(Number(s.livingId), Number(s.tempId));
  }
  const skillUse = {};
  for (const id of highSkillIds) skillUse[id] = { orders: 0, buffers: 0 };
  let firstDebuffOrderIndex = -1;
  const firstCast = {};
  // Every order index where a HighSkill's buffer actually landed on the
  // Chimera (not just was cast): the live-window measurements below
  // (21/31 both-live crits) reconstruct debuff liveness from these.
  const castIndices = {};
  for (const id of highSkillIds) castIndices[id] = [];
  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    const id = Number(o.orderId);
    if (id in skillUse) {
      if (!(id in firstCast)) firstCast[id] = i;
      skillUse[id].orders += 1;
      const landed = (o.buffers || []).filter((b) => Number(b.templateId) === id && Number(b.targetId) === chimeraId).length;
      skillUse[id].buffers += landed;
      if (landed > 0) castIndices[id].push(i);
      if (id === debuffId && firstDebuffOrderIndex < 0
        && (debuffOnAlly || landed > 0)) firstDebuffOrderIndex = i;
    }
  }
  // The Chimera's hits on the measurement stack, with the on-wire crit
  // flag (DamageMsg extraData 1 = crit, index.js:32060) kept per hit.
  // ANY Chimera order that damages the stack counts — its damaging
  // skills are the AI rotation (23030401/02/03) plus Crazy 60997, not
  // its DefaultSkill 60091, which never fires (see the header). The old
  // filter (orderId === 60091) matched nothing, so allHits/afterHits
  // were always empty and every fight ran the 150 s timeout.
  const chimeraBasic = orders
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => Number(o.livingId) === chimeraId)
    .flatMap(({ o, i }) => (o.damages || [])
      .filter((d) => Number(d.livingId) === measureId)
      .map((d) => ({ i, value: Number(d.damageValue), isCrit: Number(d.extraData) === 1 })));
  const allHits = chimeraBasic.map((h) => h.value);
  const afterBasic = firstDebuffOrderIndex < 0 ? [] : chimeraBasic.filter((h) => h.i > firstDebuffOrderIndex);
  const afterHits = afterBasic.map((h) => h.value);
  const allCritValues = chimeraBasic.filter((h) => h.isCrit).map((h) => h.value);
  const afterCritValues = afterBasic.filter((h) => h.isCrit).map((h) => h.value);
  // The troops' damaging hits ON the Chimera, with their order index:
  // crit fraction (extraData) and block fraction (DamageMsg parry) are the
  // observables for the receiveCrit (21/31) and block (81) debuffs, which
  // live on the Chimera. Kept per-order so the tests can window the
  // fractions AFTER the first cast of the debuff (hits before it are
  // un-debuffed by construction and would dilute the measurement).
  const troopHitList = [];
  orders.forEach((o, i) => {
    if (!troopByLivingId.has(Number(o.livingId))) return;
    for (const d of o.damages || []) {
      if (Number(d.livingId) !== chimeraId || !d.isHarmful) continue;
      troopHitList.push({ i, isCrit: Number(d.extraData) === 1, isParry: Boolean(d.parry) });
    }
  });
  const troopHitsOnChimera = troopHitFractions(troopHitList, 0);
  return {
    chimeraId, measureId, troopByLivingId, skillUse, firstDebuffOrderIndex, firstCast, castIndices,
    allHits, afterHits, allCritValues, afterCritValues,
    troopHitsOnChimera, troopHitList,
  };
}

// Crit/block fractions over the troops' hits on the Chimera from a given
// order index onward.
function troopHitFractions(list, fromIndex = 0) {
  const hits = list.filter((h) => h.i >= fromIndex);
  const total = hits.length;
  const crits = hits.filter((h) => h.isCrit).length;
  const parried = hits.filter((h) => h.isParry).length;
  return {
    total, crits, parried,
    critFrac: total ? crits / total : 0,
    parryFrac: total ? parried / total : 0,
  };
}

// Crit fraction over the troops' hits on the Chimera while BOTH AT31
// debuffs (21 +30, 31 +50) are live. A debuff lives ValidCount 2 rounds
// (expiresRound = castRound + 1, index.js:28266): a hit counts as live
// when the latest landed cast of EACH skill is within LIVE_WINDOW orders
// (7 orders ≈ 1 round — the cast's position inside its round makes the
// true live window 7-14 orders, so 7 is the safe side). Measuring over
// "everything after the first cast of both" is wrong: the debuffs are
// re-cast only on ~50% of the casters' turns (SkillRandom 50) and the
// casters die mid-fight (the Hunter ~order 262, the Paladin ~order 363),
// so most of that window is un-debuffed and the fraction dilutes to
// 11-22% across runs (the Fase 7 sweep saw 11.1%) against a >15% bound
// — flaky by construction. The live window measures the effect itself:
// Fase 7 probe, 3 fights, window 7: both-live 34.3% / 30.2% / 51.7%
// (pooled 67/171 = 39.2%, vs the unit expectation ~45%), only-31
// 16.5% / 14.0% / 15.8% (unit: 15.4%), only-21 and neither at the 2%
// floor — the production stacking is correct, the old window was not.
// The 0.25 bound sits between the only-31 level (~15%) and the
// both-live level (~39%): it proves the two debuffs STACK, with margin
// on both sides.
const AT31_LIVE_WINDOW = 7;
function bothLiveCritFraction(troopHitList, castIndices21, castIndices31) {
  const lastBefore = (arr, i) => {
    let v = -Infinity;
    for (const x of arr) if (x <= i) v = x;
    return v;
  };
  const hits = (troopHitList || []).filter((h) => {
    const d21 = h.i - lastBefore(castIndices21 || [], h.i);
    const d31 = h.i - lastBefore(castIndices31 || [], h.i);
    return d21 < AT31_LIVE_WINDOW && d31 < AT31_LIVE_WINDOW;
  });
  const total = hits.length;
  const crits = hits.filter((h) => h.isCrit).length;
  return { total, crits, critFrac: total ? crits / total : 0 };
}

test('Troop HighSkills 21/31/41/51/61 cast, land, and 51 cuts the Chimera damage', { timeout: 420_000 }, async (t) => {
  const highIds = [21, 31, 41, 51, 61];
  // Test fight: Knight FIRST (measurement stack) + Hunter + Paladin +
  // Griffin + Priest. Control fight: same minus the Priest.
  // Knight count 20000 (not 10000): the AI rotation's raw damage is
  // 1.8M x 155-235% = 2.79-4.23M, so a 10000-count Knight (cap 2.52M)
  // caps EVERY hit and the -15% debuff shows at best 2.37/2.52 = 0.94x
  // on the one skill whose debuffed raw falls below the cap (23030402)
  // — the 0.92 bound is unachievable on that stack. At 20000 the cap
  // is 5.05M, above every rotation raw, so the debuff shows its full
  // 0.85x on all three skills (and the stack survives ~28 hits, so the
  // control's 20-hit requirement has margin).
  const testStacks = [
    { templateId: 10601, count: 20000 },
    { templateId: 10201, count: 900 },
    { templateId: 10301, count: 900 },
    { templateId: 10401, count: 900 },
    { templateId: 10501, count: 900 },
  ];
  const controlStacks = testStacks.slice(0, 4);
  const testFight = await runChimeraFight(t, 'thsr-a-test', testStacks, (orders, prepare) => {
    const s = summarizeFight(orders, prepare, highIds, 51);
    // 18 after-hits (not 12): the 21/31 both-live crit proof needs >= 20
    // troop hits inside the tight 7-order live window, and a 12-hit
    // fight ends after ~13 rounds with only ~9 such hits (observed).
    // The Knight survives ~28 hits at count 20000, so 18 post-51 hits
    // still leave margin.
    return highIds.every((id) => s.skillUse[id].buffers > 0) && s.afterHits.length >= 18;
  });
  const testSummary = summarizeFight(testFight.orders, testFight.prepare, highIds, 51);
  console.error(`[thsr-a-test] SKILL-USE ${JSON.stringify(testSummary.skillUse)}`);
  console.error(`[thsr-a-test] AT20-EFFECT after51n=${testSummary.afterHits.length} after51median=${median(testSummary.afterHits)} allMedian=${median(testSummary.allHits)}`);
  // Bonus — 21/31 (AT31, enemy crit effect +30/+50): the troops' hits on
  // the Chimera crit far more often than the 2% floor (their ForceHit 64
  // vs the Chimera's CriticalResistance 6000 gives a -34.6% base, so
  // without the debuffs the fraction would sit at the 2% floor) — but
  // ONLY while both debuffs are live (see bothLiveCritFraction): the
  // old "everything after the first cast of both" window dilutes to
  // 11-22% and is flaky by construction. Bonus — no 81 here: the Chimera blocks
  // ~40% of the troops' hits (base 0% + Parry 6000/150); battle B is the
  // 81 counter-proof.
  const aTroop = bothLiveCritFraction(testSummary.troopHitList,
    testSummary.castIndices[21], testSummary.castIndices[31]);
  const aParryFrac = testSummary.troopHitsOnChimera.parryFrac;
  console.error(`[thsr-a-test] TROOP-HITS-ON-CHIMERA bothLiveTotal=${aTroop.total} bothLiveCritFrac=${aTroop.critFrac.toFixed(3)} parryFrac=${aParryFrac.toFixed(3)}`);
  assert.ok(aTroop.total >= 20, 'enough troop hits on the Chimera while both 21/31 are live to measure the crit rate');
  assert.ok(aTroop.critFrac > 0.25,
    `21/31 (AT31) must raise the troops' crit rate on the Chimera well above the 2% floor while both debuffs are live (unit: ~45%, only-31: ~15%): got ${(aTroop.critFrac * 100).toFixed(1)}% of ${aTroop.total} hits`);
  assert.ok(aParryFrac > 0.25,
    `without 81 the Chimera must block ~40% of the troops' hits: got ${(aParryFrac * 100).toFixed(1)}% of ${testSummary.troopHitsOnChimera.total} hits`);
  for (const s of testStacks) {
    const entry = testFight.payload.find((p) => p.tempId === s.templateId);
    assert.ok(entry, `payload has ${s.templateId}`);
    assert.ok(entry.skillId.length >= 2, `payload ${s.templateId} carries Default + High`);
  }
  for (const id of highIds) {
    assert.ok(testSummary.skillUse[id].orders >= 1, `skill ${id} cast at least once`);
    assert.ok(testSummary.skillUse[id].buffers >= 1, `skill ${id} landed its buffer on the Chimera`);
  }
  assert.ok(testSummary.afterHits.length >= 18, 'enough Chimera hits after 51');

  const controlFight = await runChimeraFight(t, 'thsr-a-control', controlStacks, (orders, prepare) => {
    const s = summarizeFight(orders, prepare, [61], 0);
    return s.allHits.length >= 20;
  });
  const controlSummary = summarizeFight(controlFight.orders, controlFight.prepare, [61], 0);
  const controlQ1 = quantile(controlSummary.allHits, 0.25);
  const testQ1 = quantile(testSummary.afterHits, 0.25);
  console.error(`[thsr-a-control] AT20-CONTROL n=${controlSummary.allHits.length} median=${median(controlSummary.allHits)} q1=${controlQ1}`);
  console.error(`[thsr-a] AT20-RATIO ${controlQ1 ? (testQ1 / controlQ1).toFixed(3) : 'n/a'} (test q1 ${testQ1} / control q1 ${controlQ1})`);
  assert.ok(controlQ1 > 0, 'control Chimera hits on the Knight exist');
  assert.ok(testQ1 > 0, 'test Chimera hits on the Knight after 51 exist');
  assert.ok(testQ1 < 0.92 * controlQ1,
    `51 (AT20 -15%) must cut the Chimera basic on the Knight: test q1 ${testQ1} vs control q1 ${controlQ1} (ratio ${(testQ1 / controlQ1).toFixed(3)})`);
  // Bonus — 61 (AT16, enemy crit rate -50): the Chimera's base crit rate
  // on the Knight is 45% (5 + (6000 ForceHit - 0 CriticalResistance)/150);
  // with 61 live ~75% of the time it falls to the 2% floor, so the
  // observed crit fraction over 20 hits must stay well below 45%.
  const aControlCritFrac = controlSummary.allHits.length
    ? controlSummary.allCritValues.length / controlSummary.allHits.length : 0;
  console.error(`[thsr-a-control] 61-CRITS crits=${controlSummary.allCritValues.length}/${controlSummary.allHits.length} frac=${aControlCritFrac.toFixed(3)}`);
  assert.ok(aControlCritFrac <= 0.30,
    `61 (AT16 -50% crit) must suppress the Chimera crits on the Knight (base 45%): got ${(aControlCritFrac * 100).toFixed(1)}% of ${controlSummary.allHits.length} hits`);
  // No crit-VALUE check here (the old loop asserted every Chimera crit
  // on the Knight was ~1.5x the non-crit level): the rotation skills
  // have different raws (1.8M x 155/175/235%), so there is no single
  // "non-crit level" to compare a crit against — a 23030401 crit is
  // 1.69x the 23030402-level Q1 and a 23030403 crit is re-capped to
  // 1.19x it, and either breaks a 1.4-1.6 band that was written for the
  // single DefaultSkill 60091 world. The 1.5x multiplier itself is
  // proven at the reader level by the unit test (critMultiplier) and
  // end to end by battle B's 86 assertion, where the median crit vs
  // control Q1 separates the 1.05x (86-covered) regime from the 1.5x
  // regime.
});

test('DefaultSpecialTemps 300/400/1000 (Paladin/Griffin/Demon Knight) add 5% of troop Live to hero HP', { timeout: 300_000 }, async (t) => {
  // The audit claimed these three defaults had "no generic executor
  // connected". The executor exists — activeTroopEnlightenmentStatBonuses
  // (index.js:17116): per deployed SonType it reads the saved special or
  // the first numeric DefaultSpecialTemps, checks PawnMasterType, and adds
  // floor(troop Live x ChangeRandom%) to the hero (TarProperty 4 -> Live),
  // applied in heroInfoPayload and tutorialBattlePayload. This test proves
  // it end to end for exactly the three questioned families: a Wilds
  // Chimera fight with one Paladin, one Griffin and one Demon Knight
  // (count 1 — the bonus is per SonType, not per troop) must raise the
  // hero maxHp in BattlePrepareMsg by exactly the configured sum, versus
  // the same fixture with no troops. If any one of the three did not
  // execute, the total would fall short by 62, 128 or 749.
  const pawnRows = releaseTable('t_s_pawntemplate');
  const specialRows = releaseTable('t_s_specialtemplate');
  const pawnById = new Map(pawnRows.map((r) => [Number(r.TemplateId), r]));
  const specialById = new Map(specialRows.map((r) => [Number(r.TemplateId), r]));
  const expectedByFamily = {};
  let expected = 0;
  for (const [tid, specialId] of [[10301, 300], [10401, 400], [11001, 1000]]) {
    const tpl = pawnById.get(tid);
    assert.ok(tpl, `pawn template ${tid}`);
    const configured = String(tpl.DefaultSpecialTemps || '').split(',')
      .map((v) => v.trim()).find((v) => /^\d+$/.test(v) && Number(v) > 0);
    assert.equal(Number(configured), specialId,
      `template ${tid} DefaultSpecialTemps must start with ${specialId}`);
    const sp = specialById.get(specialId);
    assert.ok(sp, `special template ${specialId}`);
    assert.equal(Number(sp.PawnMasterType), Number(tpl.MasterType),
      `special ${specialId} PawnMasterType must match template ${tid}`);
    assert.equal(Number(sp.TarProperty), 4, `special ${specialId} must target Live`);
    assert.equal(Number(sp.ChangeRandom), 5, `special ${specialId} must be +5%`);
    const bonus = Math.floor(Number(tpl.Live) * Number(sp.ChangeRandom) / 100);
    expectedByFamily[tid] = bonus;
    expected += bonus;
  }
  console.error(`[thsr-enlight] EXPECTED ${JSON.stringify(expectedByFamily)} total=${expected}`);

  const withTroops = await runChimeraFight(t, 'enl-w', [
    { templateId: 10301, count: 1 },
    { templateId: 10401, count: 1 },
    { templateId: 11001, count: 1 },
  ], () => true);
  const withoutTroops = await runChimeraFight(t, 'enl-wo', [], () => true);
  const heroHp = (prepare) => {
    const hero = (prepare.heros || []).find((h) => Number(h.side) === 1);
    assert.ok(hero, 'hero in prepare');
    return Number(hero.maxHp);
  };
  const hpWith = heroHp(withTroops.prepare);
  const hpWithout = heroHp(withoutTroops.prepare);
  console.error(`[thsr-enlight] HERO-HP with=${hpWith} without=${hpWithout} diff=${hpWith - hpWithout}`);
  assert.ok(hpWith - hpWithout === expected,
    `300/400/1000 must add ${expected} HP (62 Paladin + 128 Griffin + 749 Demon Knight): got ${hpWith - hpWithout} (${hpWith} - ${hpWithout})`);
});

test('Troop HighSkills 81/91/86/96 cast, land, and 96 cuts the Chimera damage', { timeout: 420_000 }, async (t) => {
  const highIds = [81, 91, 86, 96];
  // Test fight: Demon Knight FIRST (measurement stack) + Templar +
  // Warlock + Dark Angel. Control fight: same minus the Dark Angel.
  const testStacks = [
    { templateId: 11001, count: 10000 },
    { templateId: 10801, count: 900 },
    { templateId: 10901, count: 900 },
    { templateId: 11101, count: 900 },
  ];
  const controlStacks = testStacks.slice(0, 3);
  const testFight = await runChimeraFight(t, 'thsr-b-test', testStacks, (orders, prepare) => {
    const s = summarizeFight(orders, prepare, highIds, 96, true);
    // 18 after-hits (not 12): the 86 proof needs >= 3 Chimera crits among
    // them, and the Chimera crits ~45% of the time — 12 hits left a ~8%
    // chance of only 2 crits. 81 orders >= 6: the 81 proof measures the
    // parry fraction over the whole fight, and a low-cast run (4 casts in
    // 18 rounds) left the Chimera unblocked half the time (parry 0.236,
    // against the 0.25 bound); 6+ casts keep the coverage near 75%.
    return s.skillUse[81].orders >= 6 && s.skillUse[91].buffers > 0 && s.skillUse[86].buffers > 0
      && s.skillUse[96].orders >= 1 && s.afterHits.length >= 18;
  });
  const testSummary = summarizeFight(testFight.orders, testFight.prepare, highIds, 96, true);
  console.error(`[thsr-b-test] SKILL-USE ${JSON.stringify(testSummary.skillUse)}`);
  console.error(`[thsr-b-test] AT15-EFFECT after96n=${testSummary.afterHits.length} after96median=${median(testSummary.afterHits)} after96q1=${quantile(testSummary.afterHits, 0.25)} allMedian=${median(testSummary.allHits)}`);
  for (const s of testStacks) {
    const entry = testFight.payload.find((p) => p.tempId === s.templateId);
    assert.ok(entry, `payload has ${s.templateId}`);
    assert.ok(entry.skillId.length >= 2, `payload ${s.templateId} carries Default + High`);
  }
  for (const id of [81, 91, 86]) {
    assert.ok(testSummary.skillUse[id].orders >= 1, `skill ${id} cast at least once`);
    assert.ok(testSummary.skillUse[id].buffers >= 1, `skill ${id} landed its buffer on the Chimera`);
  }
  // 96 is a heal: heals ride on the order as NEGATIVE damage values
  // (same convention P13 proved for 71), and its buffer rides on the
  // HEAL order (target = a healed ally), not on the Chimera — so the
  // buffer is proven here, and the AT15 effect below, not by a buffer
  // on the Chimera.
  assert.ok(testSummary.skillUse[96].orders >= 1, 'skill 96 cast at least once');
  const healOrders = testFight.orders.filter((o) => Number(o.orderId) === 96);
  const healedAllies = new Set();
  for (const o of healOrders) for (const d of o.damages || []) {
    assert.ok(Number(d.damageValue) <= 0, 'heal HighSkill 96 must not damage');
    if (Number(d.damageValue) < 0) healedAllies.add(Number(d.livingId));
  }
  const buff96 = healOrders.flatMap((o) => (o.buffers || [])
    .filter((b) => Number(b.templateId) === 96)
    .map((b) => ({ targetId: Number(b.targetId) })));
  console.error(`[thsr-b-test] 96-HEALS orders=${healOrders.length} alliesHealed=${[...healedAllies].join(',')} buff96=${JSON.stringify(buff96.slice(0, 6))}`);
  assert.ok(healOrders.length >= 1, '96 produced heal orders');
  assert.ok(healedAllies.size >= 1, '96 restored HP to at least one ally');
  assert.ok([...healedAllies].every((id) => id !== testSummary.chimeraId), '96 never heals the Chimera');
  assert.ok(buff96.length >= 1, 'buffer 96 must land on a healed ally');
  assert.ok(buff96.every((b) => healedAllies.has(b.targetId)), 'buffer 96 must target a healed ally');
  assert.ok(testSummary.afterHits.length >= 12, 'enough Chimera hits after 96');
  // Bonus — 81 (AT43, enemy block -50): the Chimera blocks ~40% of the
  // troops' hits without it (base 0% + Parry 6000/150); with 81 live ~75%
  // of the time the block rate falls to the 0% floor, so the observed
  // parry fraction must stay well below the ~40% of battle A (no 81).
  // Windowed after the first 81 cast (earlier hits are un-debuffed by
  // construction and diluted the whole-fight fraction to 0.23 in one run).
  // Bonus — no 21/31 here: the troops' crit rate on the Chimera must sit
  // at the 2% floor (ForceHit 64 vs CriticalResistance 6000).
  const bTroop = troopHitFractions(testSummary.troopHitList, testSummary.firstCast[81] ?? 0);
  const bCritFrac = testSummary.troopHitsOnChimera.critFrac;
  console.error(`[thsr-b-test] TROOP-HITS-ON-CHIMERA total=${bTroop.total} critFrac=${bCritFrac.toFixed(3)} parryFrac=${bTroop.parryFrac.toFixed(3)}`);
  assert.ok(bTroop.total >= 30, 'enough troop hits on the Chimera to measure crit/block fractions');
  assert.ok(bTroop.parryFrac < 0.25,
    `81 (AT43 -50% block) must cut the Chimera blocks on the troops' hits (no-81 level ~40%): got ${(bTroop.parryFrac * 100).toFixed(1)}% of ${bTroop.total} hits`);
  assert.ok(bCritFrac < 0.10,
    `without 21/31 the troops' crit rate on the Chimera must sit at the 2% floor: got ${(bCritFrac * 100).toFixed(1)}% of ${testSummary.troopHitsOnChimera.total} hits`);
  // Bonus — 86 (AT17, enemy crit damage -30%): asserted after the
  // control fight below, against the control non-crit level (see there).
  assert.ok(testSummary.afterCritValues.length >= 3, 'enough Chimera crits on the Demon Knight after 96 to measure 86');

  const controlFight = await runChimeraFight(t, 'thsr-b-control', controlStacks, (orders, prepare) => {
    const s = summarizeFight(orders, prepare, [86], 0);
    // 20 hits (not 12): with the Chimera critting ~45% here, a 12-hit
    // Q1 is the 4th smallest value and a 9-crit run (~3% chance) pushes
    // it onto the 1.05x crit level (observed once: control q1 1,877,605
    // instead of 1,788,196, ratio 0.857 instead of 0.900). At n=20 the
    // Q1 needs 15 crits to move, which is negligible.
    return s.allHits.length >= 20;
  });
  const controlSummary = summarizeFight(controlFight.orders, controlFight.prepare, [86], 0);
  const controlQ1 = quantile(controlSummary.allHits, 0.25);
  const testQ1 = quantile(testSummary.afterHits, 0.25);
  console.error(`[thsr-b-control] AT15-CONTROL n=${controlSummary.allHits.length} median=${median(controlSummary.allHits)} q1=${controlQ1}`);
  console.error(`[thsr-b] AT15-RATIO ${controlQ1 ? (testQ1 / controlQ1).toFixed(3) : 'n/a'} (test q1 ${testQ1} / control q1 ${controlQ1})`);
  assert.ok(controlQ1 > 0, 'control Chimera hits on the Demon Knight exist');
  assert.ok(testQ1 > 0, 'test Chimera hits on the Demon Knight after 96 exist');
  assert.ok(testQ1 < 0.96 * controlQ1,
    `96 (AT15 -10%) must cut the Chimera basic on the Demon Knight: test q1 ${testQ1} vs control q1 ${controlQ1} (ratio ${(testQ1 / controlQ1).toFixed(3)})`);
  // Bonus — 86 (AT17, enemy crit damage -30%): a Chimera crit on the
  // Demon Knight must carry ~1.05x (1.5 x 0.7) instead of the base 1.5x.
  // Compared with the CONTROL non-crit level (not the test fight's
  // 96-covered Q1): a crit with 86 live is 1.05x its own non-crit level
  // whether or not 96 covers that hit (1.69M covered / 1.88M uncovered,
  // i.e. 0.95x-1.05x of the control level), while without 86 it would be
  // 1.35x-1.50x. The 1.20 bound sits between the two regimes.
  const bCritMedian = median(testSummary.afterCritValues);
  console.error(`[thsr-b-test] 86-CRITS n=${testSummary.afterCritValues.length} critMedian=${bCritMedian} controlQ1=${controlQ1} ratio=${controlQ1 ? (bCritMedian / controlQ1).toFixed(3) : 'n/a'}`);
  assert.ok(bCritMedian < 1.20 * controlQ1,
    `86 (AT17 -30% crit damage) must cut Chimera crits on the Demon Knight to ~1.05x the non-crit level: got median crit ${bCritMedian} vs control q1 ${controlQ1} (ratio ${(bCritMedian / controlQ1).toFixed(3)})`);
});
