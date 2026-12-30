'use strict';

// Cylon Twins INVISIBLE revive (Diego's live test, 2026-12-30 ~19:15 -03,
// AFTER the e2723a0 per-round revive fix).
//
// Live symptom (server 22:13, code e2723a0): Diego killed both Cylon twins
// on the INFERNO map (2341, node 234104, twins 221321/221322, 12M HP each
// = 24M bar) — the boss HP bar read 0 / 24,000,000, no enemy was visible
// in the arena, but the fight never ended in victory. One twin revived
// INVISIBLY: the server kept fighting with it while the client showed
// both twins dead, so the player could not kill it and the fight could
// never end.
//
// The e2723a0 fix made the revive per-round and asserted (cylon-freeze
// test, normal map 2271) that every revive heal is announced in
// AttackOrderMsg.waitRevives. This file reproduces Diego's exact map
// (inferno 2341) and the nightmare map (2281) and checks the same cycle
// there: kill -> revive 50% -> kill again -> kill the partner -> victory,
// with every revive announced. It also tracks the client-visible bar
// (sum of the twins' last leftValue) so a stall with bar 0 is visible
// in the log even when the server thinks a twin is alive.
//
// Run: node --test server/cylon-revive-inferno.integration.test.js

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

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadSkillDamage() {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8')).t_s_skilltemplate;
  const damage = new Map();
  for (const row of rows) {
    const id = Number(row.TemplateId);
    if (!id || damage.has(id)) continue;
    if (Number(row.UseWay) === 1 && Number(row.Parameter1) > 0) damage.set(id, Number(row.Parameter1));
  }
  return damage;
}
const skillDamage = loadSkillDamage();

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const ADMIN_TOKEN = '414b9c89aa46313ef4e1eb405b35a9cacaea3816867e3139';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
const STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
const SKILL_TREE_MAX_BY_JOB = {
  1: [10751, 10851, 10951, 11051, 11151],
  2: [20751, 20851, 20951, 21051, 21151],
  3: [30751, 30851, 30951, 31051, 31151],
};
const CAMPAIGN_BY_MAP = { 2271: 9013, 2281: 9113, 2311: 2311, 2341: 9213 };
const CLEARED_NODES_BY_MAP = {
  2271: [227102, 227103, 227105, 227106],
  2281: [228102, 228103, 228105, 228106],
  2311: [231103, 231101, 231104],
  2341: [234102, 234103, 234105, 234106],
};
const TWIN_TEMP_IDS_BY_MAP = { 2271: [3141, 3142], 2281: [4131, 4132], 2341: [221321, 221322] };
const PHYS_TWIN_BY_MAP = { 2271: 3141, 2281: 4131, 2341: 221321 };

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
  const deadline = Date.now() + 15000;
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

// Maxed grade-160 hero plus a fighting magic guard: the Archer hero
// (physical) can only hurt the Magic Immune twin, and the Scourge Mage
// guard (magical) is what hurts the Physical Immune twin — without a
// magic damage source the Physical Immune twin is unkillable and the
// fight cannot end at all. Same seed shape as the P10 / elemental-forest
// tests, with the guard extras from elemental-forest-balance.
function seedHoHHero(dataDir, userId, job, mapId) {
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
    gameState.starItems = STAR_TEMPLATE_IDS.map((templateId, index) => ({
      id: index + 1, templateId, userId, objectId: 0, pos: index, exist: true, bagType: 2, grade: 20, gp: 0, isLock: false,
    }));
    gameState.inventory = EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
      id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
      bind: false, strengthenGrade: 160, ...GEM_SOCKETS,
    }));
    gameState.skillTree = Object.fromEntries(
      (SKILL_TREE_MAX_BY_JOB[job] || []).map((templateId, index) => [String(index), templateId]));
    // Diego's actual guard is the Battle Cleric (templateId 3, "Clérigo de
    // Batalha") — it deals magic damage (Lightning Bolt / Rain of Fire) so
    // it can hurt the physical-immune twin, AND it heals (Holy Heal /
    // Purification / Delphic Avatar), which is what keeps the party alive
    // on the inferno map. The Scourge Mage seed (guard 4) wipes here.
    gameState.guardMasteryGuards = [{
      guardId: 3, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'Clérigo de Batalha',
      equipInfos: [],
      skills: '10030110,10030210,10030310,10030410,10030510,10030610,10030701,10030801,10030901,10031001,10031101',
    }];
    gameState.combatGuardians = [{ templateId: 3, level: 300, star: 5 }];
    gameState.armyPawns = [{ site: 1, templateId: 10101, count: 1000 }];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(job, JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

function seedHoHRun(dataDir, userId, mapId) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.releaseCampaignRuns = {
      [CAMPAIGN_BY_MAP[mapId]]: {
        attempts: 1,
        completed: false,
        activeRun: {
          runId: `cylon-freeze-test-${mapId}-${userId}`,
          attempt: 1,
          status: 'active',
          mapId,
          mapIds: [mapId],
          mapIndex: 0,
          clearedNodeIds: [...(CLEARED_NODES_BY_MAP[mapId] || [])],
          claimedChestNodeIds: [],
          consumedPortalNodeIds: [],
          pendingChestDrops: {},
          enteredAt: Date.now(),
        },
      },
    };
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

async function connectWithSeededRun(port, dataDir, userId, mapId, label) {
  const campaignId = CAMPAIGN_BY_MAP[mapId];
  const first = new Client(`${label}-room`, port);
  await first.connect(userId);
  first.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId, password: '' });
  await first.waitFor('room created (12)', (pk) => pk.some((p) => p.code === 12));
  first.disconnect();
  await sleep(1000);
  seedHoHRun(dataDir, userId, mapId);
  const client = new Client(label, port);
  await client.connect(userId);
  return client;
}

async function adminMax(baseUrl, userId, endpoint, action) {
  const response = await fetch(`${baseUrl}/api/admin/${endpoint}?adminToken=${ADMIN_TOKEN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: userId, characterId: userId, realmId: 'ragezone', action }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    console.error(`[cylon-revive] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

function collectOrderDamage(order, out) {
  const attacker = Number(order.livingId || 0);
  const skillId = Number(order.orderId || 0);
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value.damageValue === 'number') {
      out.push({
        attacker,
        skillId,
        livingId: Number(value.livingId || 0),
        damage: Number(value.damageValue || 0),
        leftValue: Number(value.leftValue || 0),
        hpLimit: Number(value.hpLimit || 0),
        isCrit: Boolean(value.extraData === 1),
        isParry: Boolean(value.parry),
        isHarmful: Number(value.damageValue || 0) >= 0,
      });
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(order.damages || order);
}

// Enter the map's campaign, walk to the node and fight it to the end
// (PrepareOver 154) or until timeoutMs. Unlike fightHoHNode in the P10
// file this never stops early: a fight that stalls (the freeze) must run
// out the clock so the test can fail on it. Also captures every
// waitRevives entry (the client-visible revive) and the BattleReportMsg
// (4103) that follows PrepareOver.
async function fightHoHNodeToEnd(client, nodeId, mapId, fixX, fixY, { timeoutMs = 270000, spamMs = 700, skillCycle = null } = {}) {
  const campaignId = CAMPAIGN_BY_MAP[mapId];
  let mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: campaignId });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x: fixX, y: fixY }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const heroId = Number(hero && hero.livingId);
  const enemyHeros = (prepare.heros || []).filter((entry) => Number(entry.side) === 2);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const nukeSkillId = skillIds.reduce((best, id) => (
    (skillDamage.get(id) || 0) > (skillDamage.get(best) || 0) ? id : best
  ), skillIds[0] || 0);
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);

  const damage = [];
  const waitRevives = [];
  let spamIndex = 0;
  const spam = setInterval(() => {
    try {
      const tick = spamIndex++;
      const skillId = (Array.isArray(skillCycle) && skillCycle.length
        ? skillCycle[tick % skillCycle.length]
        : (tick % 5 === 4 ? nukeSkillId : skillIds[0])) || 0;
      if (skillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId });
    } catch {}
  }, spamMs);
  const stop = () => clearInterval(spam);
  const startedAt = Date.now();
  let lastLogAt = 0;
  const samples = [];
  try {
    const deadline = Date.now() + timeoutMs;
    let finished = false;
    while (Date.now() < deadline) {
      for (const packet of client.received.slice(before).filter((p) => p.code === 153)) {
        if (packet._collected) continue;
        packet._collected = true;
        const order = gameProto.battle.AttackOrderMsg.decode(packet.body);
        collectOrderDamage(order, damage);
        for (const revive of order.waitRevives || []) {
          waitRevives.push({ livingId: Number(revive.livingId), hp: Number(revive.hp), at: Date.now() - startedAt });
        }
      }
      if (client.received.slice(before).some((p) => p.code === 154)) { finished = true; break; }
      if (Date.now() - lastLogAt > 30000) {
        lastLogAt = Date.now();
        // Stall-regression sample: the pre-fix cooldown deadlock froze the
        // turn chain — no new 153 orders, no new damage entries — while
        // the fight never ended. A live fight must keep growing these.
        samples.push({ atMs: Date.now() - startedAt, damage: damage.length, waitRevives: waitRevives.length });
        const deaths = {};
        const revives = {};
        for (const entry of damage) {
          if (entry.isHarmful && entry.leftValue === 0) deaths[entry.livingId] = (deaths[entry.livingId] || 0) + 1;
          if (!entry.isHarmful && entry.damage < 0) revives[entry.livingId] = (revives[entry.livingId] || 0) + 1;
        }
        console.log(`[cylon-revive] ${(Date.now() - startedAt) / 1000 | 0}s in: damage entries ${damage.length}, deaths ${JSON.stringify(deaths)}, revive heals ${JSON.stringify(revives)}, waitRevives ${waitRevives.length}, finished=${finished}`);
      }
      await sleep(100);
    }
    // BattleReportMsg (4103) follows PrepareOver after the report delay.
    let report = null;
    if (finished) {
      const reportDeadline = Date.now() + 10000;
      while (Date.now() < reportDeadline && !report) {
        const packet = client.received.slice(before).find((p) => p.code === 4103);
        if (packet) report = gameProto.battle.BattleReportMsg.decode(packet.body);
        else await sleep(100);
      }
    }
    const lastTwinHp = {};
    for (const entry of damage) {
      if (entry.isHarmful || entry.damage < 0) lastTwinHp[entry.livingId] = entry.leftValue;
    }
    return { prepare, heroId, enemyHeros, skillIds, nukeSkillId, damage, waitRevives, finished, report, elapsedMs: Date.now() - startedAt, lastTwinHp, samples };
  } finally {
    stop();
  }
}

// Count, per livingId, the deaths (harmful entry with leftValue 0) and the
// REVIVE heals: a negative-damage entry for a livingId that died earlier
// in the log. Plain heals (the guard healing the hero, livingId 1) are
// NOT revives and must not be counted — they carry no death before them.
function deathAndReviveCounts(damage) {
  const deaths = new Map();
  const revives = new Map();
  const diedBefore = new Set();
  for (const entry of damage) {
    if (entry.isHarmful && entry.leftValue === 0) {
      deaths.set(entry.livingId, (deaths.get(entry.livingId) || 0) + 1);
      diedBefore.add(entry.livingId);
    } else if (!entry.isHarmful && entry.damage < 0 && diedBefore.has(entry.livingId)) {
      revives.set(entry.livingId, (revives.get(entry.livingId) || 0) + 1);
    }
  }
  return { deaths, revives };
}

test('probe inferno (2341): both twins take damage — the magic guard reaches the physical-immune twin', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-revive-probe-2341');
  const login = await registerAndLogin(baseUrl, `cylon-revive-probe-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2341);
  await adminMax(baseUrl, account.userId, 'realms', 'max-all');
  await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
  await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
  await adminMax(baseUrl, account.userId, 'guards', 'max-all');
  await adminMax(baseUrl, account.userId, 'stars', 'max-all');
  await adminMax(baseUrl, account.userId, 'sylphs', 'grant-all');
  await adminMax(baseUrl, account.userId, 'sylphs', 'max-all');
  await adminMax(baseUrl, account.userId, 'power-weapons', 'max-all');
  await adminMax(baseUrl, account.userId, 'artifacts', 'grant-maxed');
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2341, 'cylon-revive-probe');
  try {
    const fight = await fightHoHNodeToEnd(client, 234104, 2341, 1510, 2890, {
      spamNuke: false,
      skillCycle: [20751, 20751, 20751, 20751, 20951],
      timeoutMs: 90000,
    });
    const twins = fight.enemyHeros.filter((h) => [221321, 221322].includes(Number(h.tempId)));
    assert.equal(twins.length, 2, 'both Twins of Water must be in the fight');
    const allyGuards = (fight.prepare.guards || []).filter((g) => Number(g.side) === 1);
    console.log(`[cylon-freeze-probe] ally guards in prepare: ${allyGuards.length} `
      + `${JSON.stringify(allyGuards.map((g) => ({ livingId: g.livingId, tempId: g.tempId, nickName: g.nickName })))}`);
    console.log(`[cylon-freeze-probe] twins: ${JSON.stringify(twins.map((h) => ({ tempId: h.tempId, livingId: h.livingId, maxHp: h.maxHp, hp: h.hp })))}`);
    console.log(`[cylon-freeze-probe] hero livingId=${fight.heroId} skillIds=${JSON.stringify(fight.skillIds)}`);
    for (const twin of twins) {
      const id = Number(twin.livingId);
      const hits = fight.damage.filter((e) => e.livingId === id && e.isHarmful);
      const byAttacker = {};
      for (const hit of hits) {
        const key = `${hit.attacker}/skill ${hit.skillId}`;
        byAttacker[key] = byAttacker[key] || { count: 0, total: 0, max: 0 };
        byAttacker[key].count += 1;
        byAttacker[key].total += hit.damage;
        byAttacker[key].max = Math.max(byAttacker[key].max, hit.damage);
      }
      const deaths = hits.filter((e) => e.leftValue === 0).length;
      console.log(`[cylon-freeze-probe] twin tempId=${twin.tempId} livingId=${id} maxHp=${twin.maxHp}: `
        + `hits=${hits.length} deaths=${deaths} by attacker/skill=${JSON.stringify(byAttacker)}`);
    }
    const heroEntry = (fight.prepare.heros || []).find((h) => Number(h.side) === 1);
    console.log(`[cylon-revive-probe] hero hp=${heroEntry && heroEntry.hp} maxHp=${heroEntry && heroEntry.maxHp} `
      + `incoming to hero=${JSON.stringify(fight.damage.filter((e) => e.livingId === 1 && e.isHarmful).slice(-5))}`);
    // The premise of the full-cycle test: the physical-immune twin must
    // be damageable at all (guard magic / bleed). If it never takes
    // damage, the fight cannot end no matter how the revive is timed.
    const physTwin = twins.find((h) => Number(h.tempId) === 221321);
    const physHits = fight.damage.filter((e) => e.livingId === Number(physTwin.livingId)
      && e.isHarmful && e.damage > 0);
    assert.ok(physHits.length > 0,
      'the physical-immune twin (221321) must take real damage from something (guard magic / bleed) within 90s');
  } finally {
    client.disconnect();
  }
});

test('Cylon Twins inferno (2341) full cycle: kill -> revive 50% -> kill again -> kill the partner -> victory with battle report', {
  // Victory needs BOTH twins dead in the SAME round (per-round revive,
  // e2723a0) — a luck-dependent alignment: the physical-immune twin
  // (221321) only takes guard magic, so it cycles slower than its
  // partner. Observed wins: 86s, 159s, 186s; one run still fought at
  // 270s with every revive announced and no stall. 540s makes the
  // alignment near-certain without changing the fight.
  timeout: 600000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-revive-full-2341');
  const login = await registerAndLogin(baseUrl, `cylon-revive-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2341);
  await adminMax(baseUrl, account.userId, 'realms', 'max-all');
  await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
  await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
  await adminMax(baseUrl, account.userId, 'guards', 'max-all');
  await adminMax(baseUrl, account.userId, 'stars', 'max-all');
  await adminMax(baseUrl, account.userId, 'sylphs', 'grant-all');
  await adminMax(baseUrl, account.userId, 'sylphs', 'max-all');
  await adminMax(baseUrl, account.userId, 'power-weapons', 'max-all');
  await adminMax(baseUrl, account.userId, 'artifacts', 'grant-maxed');
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2341, 'cylon-revive');
  try {
    const fight = await fightHoHNodeToEnd(client, 234104, 2341, 1510, 2890, {
      spamNuke: false,
      skillCycle: [20751, 20751, 20751, 20751, 20951],
      timeoutMs: 540000,
    });
    const twins = fight.enemyHeros.filter((h) => [221321, 221322].includes(Number(h.tempId)));
    assert.equal(twins.length, 2, 'both Twins of Water must be in the fight');
    const { deaths, revives } = deathAndReviveCounts(fight.damage);
    const twinIds = twins.map((h) => Number(h.livingId));
    const barSum = twinIds.reduce((sum, id) => sum + (Number(fight.lastTwinHp[id]) || 0), 0);
    console.log(`[cylon-revive] finished=${fight.finished} elapsed=${(fight.elapsedMs / 1000).toFixed(0)}s client-visible bar sum=${barSum} lastTwinHp=${JSON.stringify(fight.lastTwinHp)} `
      + `deaths=${JSON.stringify([...deaths])} revives=${JSON.stringify([...revives])} `
      + `waitRevives=${fight.waitRevives.length} report=${fight.report ? `result=${fight.report.battleResult}` : 'none'}`);
    // The Symbiosis cycle must have run at least once: a twin died and
    // came back at 50% while its partner lived. Without it the fight
    // below proves nothing about the revive path. Count ONLY the twins:
    // the Cleric's heals also land on the hero after a death (the hero
    // died twice here and was healed back once mid-fight — a plain heal
    // on a player actor, which never leaves the scene, not a Symbiosis
    // revive), and those must not be counted against waitRevives.
    const twinRevives = twinIds.reduce((sum, id) => sum + (revives.get(id) || 0), 0);
    assert.ok(twinRevives >= 1,
      `at least one twin must die and revive (Symbiosis) during the fight; deaths=${JSON.stringify([...deaths])} revives=${JSON.stringify([...revives])}`);
    // Stall regression (the cooldown-trap deadlock, 2026-12-30): if the
    // fight was still running at 60s, the 153 order stream must have kept
    // flowing between the 30s and 60s samples — a frozen damage count
    // with an unfinished fight is the deadlock signature.
    if (fight.samples.length >= 3) {
      const s30 = fight.samples[1];
      const s60 = fight.samples[2];
      assert.ok(s60.damage > s30.damage,
        `the turn chain must keep flowing while the fight runs (stall regression); damage entries at 30s=${s30.damage}, 60s=${s60.damage}`);
    }
    // Every revive the server performed must have been announced to the
    // client in waitRevives (d6e62a4) — otherwise the client shows the
    // twin dead while the server fights on, which is the freeze.
    assert.ok(fight.waitRevives.length >= twinRevives,
      `every twin revive heal must be announced in waitRevives; twin revive heals ${twinRevives}, waitRevives ${fight.waitRevives.length}`);
    // Every waitRevives entry must carry the HP the twin actually has
    // (the 50% revive HP, less if it was hit again in the same order) so
    // the client draws the revived twin with a visible bar — a 0 HP
    // announce would leave it dead on screen.
    for (const revive of fight.waitRevives) {
      assert.ok(Number(revive.hp) > 0,
        `waitRevives for twin ${revive.livingId} must carry HP > 0; got ${revive.hp}`);
    }
    // The fight must END: PrepareOver (154) plus the BattleReportMsg
    // (4103) with victory. A fight that never ends is the freeze —
    // both twins dead on screen, bar 0, no result.
    assert.ok(fight.finished,
      `the fight must end in PrepareOver within the timeout; deaths=${JSON.stringify([...deaths])} revives=${JSON.stringify([...revives])} — the twins kept reviving and victory never came`);
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    assert.equal(Number(fight.report.battleResult), 1,
      `the battle report must be a victory (1); got ${fight.report.battleResult}`);
    // Both twins must have died, and the LAST death of each twin must
    // not be followed by a revive: they died in the same round, so
    // neither revived — the same-turn double kill that ends the fight.
    for (const twinId of twinIds) {
      assert.ok((deaths.get(twinId) || 0) >= 1, `twin ${twinId} must die at least once`);
      const entries = fight.damage.filter((e) => e.livingId === twinId);
      const lastDeathAt = entries.map((e, i) => (e.isHarmful && e.leftValue === 0 ? i : -1)).filter((i) => i >= 0).pop();
      assert.ok(lastDeathAt >= 0, `twin ${twinId} must have a death entry`);
      const reviveAfterLastDeath = entries.some((e, i) => i > lastDeathAt && !e.isHarmful && e.damage < 0);
      assert.ok(!reviveAfterLastDeath,
        `twin ${twinId} must stay dead after its final death (same-round double kill); a revive followed it`);
    }
  } finally {
    client.disconnect();
  }
});
