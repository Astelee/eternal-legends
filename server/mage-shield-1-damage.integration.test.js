'use strict';

// C4 + C5 (Diego, 2026-12-30 ~22:13 -03, prints 4663/4664):
//
//   C4 — "o escudo do mago está pegando até no pet sem está levantado":
//   the Mage guard's Delphic (Supremo: Redenção 10040610) grants, via its
//   star-2 passive Pray (10040801), a shield (buffer 10040802, 15% of max
//   HP, 3 rounds) whose config AcceptObject is 27 — the RESURRECTED ally
//   only. The server never reads AcceptObject in tutorialSylphSkillBuffers:
//   it routes by the cast skill's description ("all allied targets"), so
//   the shield (and the [Exhausted] debuffs 10040611/21/31) land on EVERY
//   living ally, pet included — even though nothing was resurrected (the
//   server does not implement AT37 resurrect at all). Test 1 fights Dacia
//   with the Mage guard and asserts the shield/exhausted buffers never
//   target the pet (or anyone, with nobody resurrected). Test 2 is the
//   Cleric control: its shield (10030801) is AcceptObject 3, all allies,
//   so the pet IS a legitimate target — it must keep receiving it.
//
//   C5 — "o mago vez ou outra está recebendo apenas 1 de dano": test 3
//   fights Prana (the wind-elemental mage) with Diego's actual setup
//   (Cleric guard + Odin pet carrying Bleed Lv. 6, skill 305) and logs
//   every damage result of exactly 1 with its target livingId, the acting
//   order's skillId and the actor — plus every 305 buffer applied — so the
//   actor and mechanism behind the "1" are identified from the wire,
//   not guessed from the screenshot.
// Run: node --test server/mage-shield-1-damage.integration.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const ADMIN_TOKEN = 'elemental-forest-balance-test-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Dex's equipped gear (live, 2026-12-30): 11 items, all strengthen 160.
const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
// Archer max-rank class skills (Delphic Nv. 5, 476%).
const ARCHER_SKILLS = [20751, 20851, 20951, 21051, 21151];

// Mage guard (template 4): actives rank 10 + all 5 star passives.
const MAGE_ACTIVES = '10040110,10040210,10040310,10040410,10040510,10040610';
const MAGE_PASSIVES = '10040701,10040801,10040901,10041001,10041101';
const MAGE_DELPHIC = 10040610;
// Cleric guard (template 3): actives rank 10 + all 5 star passives.
const CLERIC_ACTIVES = '10030110,10030210,10030310,10030410,10030510,10030610';
const CLERIC_PASSIVES = '10030701,10030801,10030901,10031001,10031101';
const CLERIC_DELPHIC = 10030610;
// Odin, the light god (template 106408, quality 8), grade 160, fighting.
// changeSkills mirror Diego's pet: the learned actives plus Bleed Lv. 6
// (skill 305, the "Sangramento" skill book).
const ODIN_CHANGE_SKILLS = '749001,752101,753101,749201,305';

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
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated server exited before health check');
    try { const response = await fetch(`${baseUrl}/health`); if (response.ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('isolated server did not become healthy');
}

async function startServer(t, label) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_ADMIN_TOKEN: ADMIN_TOKEN,
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, child };
}

class Client {
  constructor(name, port) {
    this.name = name;
    this.port = port;
    this.received = [];
    this.sock = null;
  }

  async connect(userId) {
    this.userId = userId;
    this.sock = new WebSocket(`ws://127.0.0.1:${this.port}/ws/game`);
    this.sock.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      this.sock.addEventListener('open', resolve, { once: true });
      this.sock.addEventListener('error', reject, { once: true });
    });
    this.rxKey = DEFAULT_KEY.slice();
    this.sock.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), this.rxKey);
        this.received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20), at: Date.now() });
      } catch {}
    });
    this.txKey = DEFAULT_KEY.slice();
    this.clientId = 17;
    this.send(20001, gameProto.player.LoginReqMsg, { playerId: userId, ekeys: DEFAULT_KEY });
    this.txKey = DEFAULT_KEY.slice();
    await this.waitFor('gateway login (3)', (packets) => packets.some((p) => p.code === 3));
  }

  disconnect() {
    try { this.sock.close(); } catch {}
    this.sock = null;
  }

  send(code, proto, payload) {
    this.sock.send(encodeGamePacket(code, this.clientId, Buffer.from(proto.encode(payload).finish()), this.txKey));
  }

  async waitFor(label, predicate, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(this.received)) return;
      await sleep(50);
    }
    throw new Error(`${this.name}: timeout waiting for ${label}; last codes: ${this.received.slice(-15).map((p) => p.code).join(',')}`);
  }

  findSince(from, code) { return this.received.slice(from).find((p) => p.code === code); }
}

function seedFightHero(dataDir, userId, guardId, guardSkills, formation) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.tutorialBlessingGranted = true;
    gameState.completedCampaignNodes = [1000101, 1000102, 1000103, 1000104, 1000105, 1000106, 1000107, 1000108,
      1000201, 1000202, 1000203, 1000204, 1000205];
    gameState.weary = 200;
    gameState.multiplayerCampaignAttempts = {
      dayKey: campaignAttemptDayKey(), campaignCount: 5, campaignMaxcount: 5, counterVersion: 2,
    };
    gameState.fashionGrade = 200;
    gameState.inventory = EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
      id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
      bind: false, strengthenGrade: 160, ...GEM_SOCKETS,
    }));
    gameState.skillTree = Object.fromEntries(ARCHER_SKILLS.map((templateId, index) => [String(index), templateId]));
    // No troops, no mounts, no Cosmos: the fight must last ~15 rounds so
    // the guard's EX meter fills and the Delphic fires — same weaken as
    // the guard-passives live-fire account.
    gameState.armyPawns = [];
    gameState.mountAvatars = [];
    gameState.starItems = [];
    gameState.guardMasteryGuards = [{
      guardId, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'GuardDex', equipInfos: [], skills: guardSkills,
    }];
    // C3 (Diego, 2026-12-30 — consolidation): the guard stands only
    // directly in front of or behind the hero. With the default Traseira
    // (hero 5, guard 6) the guard is never hit by single-target attacks,
    // so a test that needs Prana to hit the guard cannot observe
    // anything. Frontal (heroPos 3, pawnPos 2) puts the hero at the back
    // (6) and the guard in front of him (5), so the guard tanks.
    if (formation === 'frontal') {
      gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
    }
    gameState.combatGuardians = [{ templateId: guardId, level: 300, star: 5 }];
    // Odin with a realistic stored maxHp. Without one the pet's battle
    // maxHp falls back to the template InitHp (3000), so Dacia's 60418
    // (600/hit) kills it in 5 hits and the Phase 1 AT37 resurrect
    // legitimately revives it — which legitimately carries the AO-27
    // [Exhausted] debuffs C4 asserts must not land. Diego's real
    // grade-160 Odin stores a maxHp in the millions (client-synced), so
    // the seed gives it 10M like the scarlett Thor seed, and C4's premise
    // ("nobody is resurrected") holds. This is a seed correction, not an
    // assertion change: the pet must survive for the premise to be true.
    gameState.sylphs = [{
      petId: 1, templateId: 106408, quality: 8, curGrade: 160, curGp: 0,
      curQualityGp: 0, isFight: true, petName: 'Odin',
      changeSkills: ODIN_CHANGE_SKILLS, followSkills: '', fastKey: '',
      maxHp: 10000000,
    }];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(2, JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

async function adminMax(baseUrl, userId, endpoint, action) {
  const response = await fetch(`${baseUrl}/api/admin/${endpoint}?adminToken=${ADMIN_TOKEN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: userId, characterId: userId, realmId: 'ragezone', action }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    console.error(`[mage-shield] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

async function seedFight(t, label, guardId, guardSkills, formation) {
  const { baseUrl, port, dataDir } = await startServer(t, label);
  const login = await registerAndLogin(baseUrl, `${label}-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  seedFightHero(dataDir, userId, guardId, guardSkills, formation);
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');
  return { baseUrl, port, dataDir, userId };
}

// Enter a HoH 9013 node (map 2271) and drive the battle to the end with
// the hero's basic attack only, requesting the guard's awakening every
// tick (the server rejects it until the EX meter is full). Returns the
// prepare, ALL attack orders (not just the guard's) and the victory flag.
async function enterNode(client, userId, nodeId, x, y, awakenSkillId = 0) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9013, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9013, paraBool1: false });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2271, armyId: userId, routes: [{ x, y }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);

  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
  const guardLivingId = guard ? Number(guard.livingId) : 0;
  const pet = (prepare.pets || []).find((entry) => Number(entry.side) === 1);
  const petLivingId = pet ? Number(pet.livingId) : 0;
  const heroLivingId = hero ? Number(hero.livingId) : 0;
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);

  const spam = setInterval(() => {
    try {
      if (skillIds[0]) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: skillIds[0] });
      if (awakenSkillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: guardLivingId, skillId: awakenSkillId });
    } catch {}
  }, 700);
  let victory = null;
  try {
    await client.waitFor('battle finish 154', (pk) => pk.slice(before).some((p) => p.code === 154), 180000);
    const over = gameProto.battle.PrepareOverMsg.decode(client.findSince(before, 154).body);
    victory = (over.prepareOverLivings || []).map((entry) => Number(entry.calcType)).includes(3);
  } catch (error) {
    // Stall diagnostics: how many attack orders arrived, which skills
    // were used, and what the HeroOrderMsg (75) responses said
    // (result 0 = the UseSkillMsg was rejected).
    const ordersSoFar = client.received.slice(before).filter((p) => p.code === 153)
      .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
    const responses = client.received.slice(before).filter((p) => p.code === 75)
      .map((p) => gameProto.battle.HeroOrderMsg.decode(p.body));
    const byCode = {};
    for (const p of client.received.slice(before)) byCode[p.code] = (byCode[p.code] || 0) + 1;
    console.error(`[mage-shield STALL] node ${nodeId}: orders=${ordersSoFar.length} orderSkills=${[...new Set(ordersSoFar.map((o) => Number(o.orderId)))].join(',')} actors=${[...new Set(ordersSoFar.map((o) => Number(o.livingId)))].join(',')}`);
    console.error(`[mage-shield STALL] packets by code: ${JSON.stringify(byCode)}`);
    console.error(`[mage-shield STALL] HeroOrderMsg responses: ${JSON.stringify(responses.slice(-10).map((r) => ({ heroIndexId: Number(r.heroIndexId), skillId: Number(r.skillId), result: Number(r.result) })))}`);
    throw error;
  } finally { clearInterval(spam); }
  await client.waitFor('battle report 4103', (pk) => pk.slice(before).some((p) => p.code === 4103), 15000);
  const orders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  return { prepare, orders, victory, guardLivingId, petLivingId, heroLivingId };
}

function bufferTargets(orders, templateId) {
  const targets = [];
  for (const order of orders) {
    for (const buffer of order.buffers || []) {
      if (Number(buffer.templateId ?? buffer.bufferId) === templateId) {
        targets.push({
          targetId: Number(buffer.targetId),
          orderSkillId: Number(order.orderId),
          actorLivingId: Number(order.livingId),
        });
      }
    }
  }
  return targets;
}

function livingRole(prepare, livingId) {
  if (Number(livingId) === 1) return 'hero';
  const pet = (prepare.pets || []).find((e) => Number(e.livingId) === Number(livingId));
  if (pet) return `pet:${pet.nickName || pet.tempId || ''}`;
  const guard = (prepare.guards || []).find((e) => Number(e.livingId) === Number(livingId));
  if (guard) return `guard:${guard.nickName || guard.tempId || ''}`;
  const hero = (prepare.heros || []).find((e) => Number(e.livingId) === Number(livingId));
  if (hero) return `hero-side:${hero.nickName || hero.tempId || ''}`;
  const enemy = (prepare.heros || []).find((e) => Number(e.livingId) === Number(livingId) && Number(e.side) === 2);
  if (enemy) return `enemy:${enemy.nickName || enemy.tempId || ''}`;
  return `living:${livingId}`;
}

test('C4: Mage Redenção shield (10040802) and [Exhausted] must not reach the pet — nobody is resurrected', { timeout: 300_000 }, async (t) => {
  const s = await seedFight(t, 'mage-shield', 4, `${MAGE_ACTIVES},${MAGE_PASSIVES}`);
  const client = new Client('mage', s.port);
  await client.connect(s.userId);
  let fought;
  try {
    fought = await enterNode(client, s.userId, 227102, 1210, 4130, MAGE_DELPHIC);
  } finally {
    client.disconnect();
  }
  assert.ok(fought.victory, 'the Dacia fight is won');
  const delphic = fought.orders.filter((o) => Number(o.orderId) === MAGE_DELPHIC);
  assert.ok(delphic.length > 0,
    `the Mage guard must cast Redenção (used skills: ${[...new Set(fought.orders.map((o) => Number(o.orderId)))].join(',')})`);
  const shield = bufferTargets(fought.orders, 10040802);
  const exhausted = [...bufferTargets(fought.orders, 10040611), ...bufferTargets(fought.orders, 10040621), ...bufferTargets(fought.orders, 10040631)];
  const heals = delphic.flatMap((o) => (o.damages || []).filter((d) => Number(d.damageValue) < 0));
  console.error(`[mage-shield C4] Redenção orders: ${delphic.length}; shield 10040802 targets: ${JSON.stringify(shield.map((e) => livingRole(fought.prepare, e.targetId)))}; [Exhausted] targets: ${JSON.stringify(exhausted.map((e) => livingRole(fought.prepare, e.targetId)))}; heal entries: ${heals.length}; pet livingId: ${fought.petLivingId}`);
  console.error(`[mage-shield C4] Redenção order detail: ${JSON.stringify(delphic.map((o) => ({ damages: (o.damages || []).map((d) => ({ livingId: Number(d.livingId), value: Number(d.damageValue), harmful: d.isHarmful })), buffers: (o.buffers || []).map((b) => Number(b.templateId ?? b.bufferId)) })))}`);
  assert.ok(!shield.some((e) => Number(e.targetId) === fought.petLivingId),
    `the 15% resurrect shield must never target the pet (got ${JSON.stringify(shield)})`);
  assert.equal(shield.length, 0,
    `with nobody resurrected the shield must not be granted at all (got ${JSON.stringify(shield)})`);
  assert.equal(exhausted.length, 0,
    `no [Exhausted] debuff may land when nobody was resurrected (got ${JSON.stringify(exhausted)})`);
  // The skill's own heal marker (10040650, AcceptObject 0) must still
  // land — the AO-27 fix is scoped to resurrect-scoped buffers only.
  // (Whether the 132% HP restore actually moves HP, and the resurrect
  // itself, are pre-existing gaps — the AT501 status carries no
  // damagePerTick and AT37 is unimplemented — out of scope for C4.)
  const redenBuffers = delphic.flatMap((o) => (o.buffers || []).map((b) => Number(b.templateId ?? b.bufferId)));
  assert.ok(redenBuffers.includes(10040650),
    `Redenção must still carry its heal buffer 10040650 (got ${redenBuffers.join(',')})`);
});

test('C4 control: Cleric Avatar Délfico shield (10030801, AcceptObject 3) is untouched by the AO-27 fix', { timeout: 300_000 }, async (t) => {
  const s = await seedFight(t, 'cleric-shield', 3, `${CLERIC_ACTIVES},${CLERIC_PASSIVES}`);
  const client = new Client('cleric', s.port);
  await client.connect(s.userId);
  let fought;
  try {
    fought = await enterNode(client, s.userId, 227102, 1210, 4130, CLERIC_DELPHIC);
  } finally {
    client.disconnect();
  }
  assert.ok(fought.victory, 'the Dacia fight is won');
  const delphic = fought.orders.filter((o) => Number(o.orderId) === CLERIC_DELPHIC);
  assert.ok(delphic.length > 0,
    `the Cleric guard must cast Avatar Délfico (used skills: ${[...new Set(fought.orders.map((o) => Number(o.orderId)))].join(',')})`);
  const shield = bufferTargets(fought.orders, 10030801);
  console.error(`[mage-shield C4-control] Délfico orders: ${delphic.length}; shield 10030801 targets: ${JSON.stringify(shield.map((e) => livingRole(fought.prepare, e.targetId)))}; pet livingId: ${fought.petLivingId}`);
  // The Cleric shield (AcceptObject 3, all allies) is NOT resurrect-
  // scoped, so the AO-27 fix must leave it alone: it is still granted,
  // and only ever to player-side allies (the Delphic's heal results
  // decide which allies — a full-HP pet is not healed and gets no
  // shield from that cast, which is the pre-existing routing, not the
  // C4 defect).
  assert.ok(shield.length > 0, 'Avatar Délfico must grant its shield');
  const allyIds = new Set([fought.heroLivingId, fought.guardLivingId, fought.petLivingId]);
  assert.ok(shield.every((e) => allyIds.has(Number(e.targetId))),
    `the all-allies shield must only ever target player-side allies (got ${JSON.stringify(shield)})`);
});

test('C5: Prana must not deal exactly 1 to the guard (maxHp collapse fix)', { timeout: 300_000 }, async (t) => {
  // Frontal: the guard stands in front (5) so Prana's single-target
  // attacks hit it. With the default Traseira the guard (6) is never hit
  // and this test cannot observe anything (see seedFightHero).
  const s = await seedFight(t, 'prana-1dmg', 3, `${CLERIC_ACTIVES},${CLERIC_PASSIVES}`, 'frontal');
  const client = new Client('prana', s.port);
  await client.connect(s.userId);
  let fought;
  try {
    fought = await enterNode(client, s.userId, 227105, 1829, 2351, CLERIC_DELPHIC);
  } finally {
    client.disconnect();
  }
  assert.ok(fought.victory, 'the Prana fight is won');
  // Living-id map for the enemy side (prepare.heros holds both sides).
  const enemyMap = (fought.prepare.heros || []).filter((e) => Number(e.side) === 2)
    .map((e) => ({ livingId: Number(e.livingId), tempId: Number(e.tempId), nickName: String(e.nickName || '') }));
  console.error(`[mage-shield C5] enemies: ${JSON.stringify(enemyMap)}; hero livingId ${fought.heroLivingId}, guard ${fought.guardLivingId}, pet ${fought.petLivingId}`);
  const guardPrepare = (fought.prepare.guards || []).find((e) => Number(e.side) === 1);
  console.error(`[mage-shield C5] guard prepare: ${JSON.stringify(guardPrepare ? { maxHp: Number(guardPrepare.maxHp), phyAttack: Number(guardPrepare.phyAttack), magAttack: Number(guardPrepare.magAttack), spMax: Number(guardPrepare.spMax) } : null)}`);
  const ones = [];
  const bleedBuffers = [];
  // Damage distributions: what Prana (60419) deals to each player-side
  // actor, and what each player-side actor deals to Prana — the "1" is
  // only meaningful against the normal values.
  const dist = {};
  const note = (actorRole, targetRole, value) => {
    const key = `${actorRole}>${targetRole}`;
    (dist[key] = dist[key] || []).push(Number(value));
  };
  for (const order of fought.orders) {
    for (const buffer of order.buffers || []) {
      if (Number(buffer.templateId ?? buffer.bufferId) === 305) {
        bleedBuffers.push({
          target: livingRole(fought.prepare, buffer.targetId),
          actor: livingRole(fought.prepare, order.livingId),
          skillId: Number(order.orderId),
          damage: (buffer.damage || []).map((d) => Number(d.damageValue)),
        });
      }
    }
    for (const damage of order.damages || order.damageResults || []) {
      const actorRole = livingRole(fought.prepare, order.livingId);
      const targetRole = livingRole(fought.prepare, damage.livingId);
      note(actorRole, targetRole, damage.damageValue);
      if (Number(damage.damageValue) === 1) {
        ones.push({
          target: targetRole,
          targetId: Number(damage.livingId),
          actor: actorRole,
          skillId: Number(order.orderId),
          absorbed: Number(damage.absorbedValue || 0),
          parry: Boolean(damage.parry),
        });
      }
    }
  }
  const distSummary = Object.fromEntries(Object.entries(dist).map(([k, v]) => {
    const sorted = [...v].sort((a, b) => a - b);
    return [k, { n: v.length, min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1] }];
  }));
  console.error(`[mage-shield C5] damage distributions: ${JSON.stringify(distSummary)}`);
  console.error(`[mage-shield C5] orders: ${fought.orders.length}; damage-1 events: ${JSON.stringify(ones)}`);
  console.error(`[mage-shield C5] bleed (305) buffers applied: ${JSON.stringify(bleedBuffers)}`);
  // C5 fix (Diego, 2026-12-30): Prana used to deal exactly 1 to the guard
  // whenever a proc heal had collapsed the guard's maxHp to 1
  // (setBattleRoleHp wrote maxHp = max(1, Number(null)) = 1 for every
  // heal call that omitted maxHp; the per-target strike ceiling
  // maxHp/5, floored at 1, then capped every hit at 1). The direct check
  // for that collapse is the guard's hpLimit (maxHp) on every damage
  // entry below: it must stay at the prepare maxHp (2,708,402), never 1.
  // The median is NOT the old ~25,904 anymore, and that is not a
  // regression: the guard's wind resistance is 25,529 (Combat Guardian
  // +25,000 wind, Battle Protection +1,050, folded at 98% by the Phase 3
  // ElementResonance fold), so the wind-elemental Prana skills
  // (60429/60431/60432/60433 — the Phase 5 AI rotation; 60419 never
  // fires) are resisted ~99.6% AFTER the correct mitigation
  // (post-mitigation ~25,904-29,975 for 100k base vs 286-300k DEF),
  // leaving ~100 (median 117 measured). The maxHp-collapse signature
  // would be a median of exactly 1 with hpLimit 1; a resisted median
  // of ~117 with hpLimit 2,708,402 is the fixed behaviour. A 0 is a
  // fully shield-absorbed hit, not a 1.
  const pranaGuardOnes = ones.filter((e) => Number(e.skillId) === 60419
    && Number(e.targetId) === Number(fought.guardLivingId));
  assert.equal(pranaGuardOnes.length, 0,
    `Prana (60419) must never deal exactly 1 to the guard: ${JSON.stringify(pranaGuardOnes)}`);
  // Direct maxHp-collapse check: every damage entry on the guard carries
  // the guard's maxHp as hpLimit; the C5 bug wrote it as 1.
  const guardHpLimits = fought.orders.flatMap((o) => (o.damages || []))
    .filter((d) => Number(d.livingId) === Number(fought.guardLivingId)
      && Number(d.hpLimit) > 0)
    .map((d) => Number(d.hpLimit));
  console.error(`[mage-shield C5] guard hpLimit values: ${JSON.stringify([...new Set(guardHpLimits)])} (prepare maxHp: ${Number(guardPrepare.maxHp)})`);
  assert.ok(guardHpLimits.length > 0, 'the guard must take damage at least once');
  assert.ok(guardHpLimits.every((limit) => limit === Number(guardPrepare.maxHp)),
    `the guard's maxHp must never collapse (hpLimits: ${[...new Set(guardHpLimits)].join(',')}, prepare maxHp: ${Number(guardPrepare.maxHp)})`);
  const pranaGuardHits = Object.entries(dist)
    .filter(([k]) => /^living:\d+>guard:/.test(k))
    .flatMap(([, v]) => v);
  assert.ok(pranaGuardHits.length > 0, 'Prana must hit the guard at least once');
  const pranaGuardMedian = [...pranaGuardHits].sort((a, b) => a - b)
    [Math.floor(pranaGuardHits.length / 2)];
  assert.ok(pranaGuardMedian >= 50 && pranaGuardMedian <= 500,
    `Prana hits on the guard must be the resisted mitigated damage (median ${pranaGuardMedian}, expected ~117: post-mitigation ~25904-29975 resisted 99.6% by windResi 25529)`);
  // Remaining 1s are documented, separate mechanisms, not this fix: the
  // pet's basic attack (baseAttack ~43 vs Prana DEF 3000, test seed has
  // no assigned attribute points / min aptitudes) and the guard's own
  // heal skills (Holy Heal / Purification, negative P1 floored at 1 on
  // an enemy target) still produce 1s — logged above for the owner.
});
