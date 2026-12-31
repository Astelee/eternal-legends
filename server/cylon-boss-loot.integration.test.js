'use strict';

// Cylon + Chaotic Gate boss loot straight to the bag (Diego, 2026-12-30).
//
// Live symptom (Inferno, 9213, node 234104, server 00:38): Diego killed
// both Cylon twins and the fight ended in victory — but the "Itens"
// chest that arrived was EMPTY. Diego's rule: "nesse boss os itens tem
// que ir direto pra mochila" — boss loot goes straight to the bag, no
// chest at all.
//
// Official drops (t_s_dropcondition / t_s_drop, type 4 AppearType 1 =
// guaranteed, all IsBind=1), proven in the loot investigation:
//   - Cylon Normal (227104 / DropId 49013): 2129813 Pure Energy x20.
//   - Cylon Hero (228104 / 49113): 2129816 Divine Energy x20,
//     2129813 Pure Energy x20, 2129811 Ice Spirit Fragment x10,
//     2129812 Soul Fragment x10.
//   - Cylon Inferno (234104 / 49213): 2129814 Ice Spirit Core x10,
//     2129815 Soul Core x10, 2129816 Divine Energy x20.
//   - Chaotic Gate (227107/228107/234107): NO drop lines of its own —
//     its battle loot is 1 visible item x1 bound from the campaign's
//     release catalog (the 4 "Drops Possíveis" panel icons: 2129819
//     Titan Heart Shard, 2129814, 2129815, 2129816), and killing it
//     completes the campaign, so the type-3 completion reward pays too
//     (Inferno 39213: 2129819 Titan Heart Shard x30/40/50, one weighted
//     draw, bound).
//
// What this file proves, per boss: the fight ends in victory, the
// BattleReportMsg (4103) carries NO chest (baseItem empty, signId
// empty), and the account's bag gains exactly the official items
// (bound), read back through the admin inventory endpoint before and
// after the fight.
//
// Same harness as cylon-freeze (real spawned server, wire packets).
// Run: node --test server/cylon-boss-loot.integration.test.js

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
// Skill cycle for the fight spam (Fase 7): the seeded hero owns Delphic
// Sniper 21051 (476% PDMG, random enemy) and Delphic Death Star 21151
// (391% PDMG to 2 random enemies) — its best skills — but the old cycle
// never cast them, so the hero's damage to the killable twin came only
// from 20751 (random: half the casts land on the immune twin for 0) and
// the 30 s-cooldown AoE 20951. The Hero fight was therefore decided by
// random target luck (lost 2/4 probe runs with the twin at 441k/563k HP).
// The cycle now spends the hero's real nukes up front (rage-sustained by
// the 20751s, which gain 20 rage each); the 21051/21151 60 s cooldowns
// mean each fires at most once per fight. This does NOT make Inferno
// winnable: the guard is the only magic source and its ~0.45M/s cannot
// kill the 12M-HP Physical Immune twin before the party dies in ~8-16 s
// (probe runs 1-6), and the Gate boss's 24M HP needs ~16 s of survival
// against 400k-attack — the seeded party has no Cosmos, no guard gear,
// and its Sylph fights at its level-1 base HP (1500). Production is
// correct per the official data (twin 400k attack / 12M HP, immunities,
// random targeting); Inferno/Gate need a Diego-level party, which the
// admin cannot seed (no Cosmos endpoint) and which the audit rules
// forbid inventing — so those two tests stay red, documented here.
const HERO_SKILL_CYCLE = [20751, 20751, 20751, 21051, 20751, 20751, 20751, 21151, 20751, 20751, 20751, 20951];
const CLEARED_NODES_BY_MAP = {
  2271: [227102, 227103, 227105, 227106],
  2281: [228102, 228103, 228105, 228106],
  2311: [231103, 231101, 231104],
  2341: [234102, 234103, 234105, 234106],
};
// A run at the final boss: everything cleared except the Gate itself,
// so killing it completes the campaign and pays the type-3 reward.
const GATE_CLEARED_NODES_BY_MAP = {
  2271: [227102, 227103, 227104, 227105, 227106],
  2281: [228102, 228103, 228104, 228105, 228106],
  2341: [234102, 234103, 234104, 234105, 234106],
};
// The 4 "Drops Possíveis" panel icons (campaign 9213 `Item` array).
const CATALOG_ITEM_IDS = [2129819, 2129814, 2129815, 2129816];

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
    gameState.guardMasteryGuards = [{
      guardId: 4, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'Mago da Condenação Divina',
      equipInfos: [],
      skills: '10040110,10040210,10040310,10040410,10040510,10040610,10040701,10040801,10040901,10041001,10041101',
    }];
    gameState.combatGuardians = [{ templateId: 4, level: 300, star: 5 }];
    gameState.armyPawns = [{ site: 1, templateId: 10101, count: 1000 }];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(job, JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

function seedHoHRun(dataDir, userId, mapId, clearedNodeIds = null) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.releaseCampaignRuns = {
      [CAMPAIGN_BY_MAP[mapId]]: {
        attempts: 1,
        completed: false,
        activeRun: {
          runId: `cylon-loot-test-${mapId}-${userId}`,
          attempt: 1,
          status: 'active',
          mapId,
          mapIds: [mapId],
          mapIndex: 0,
          clearedNodeIds: [...(clearedNodeIds || CLEARED_NODES_BY_MAP[mapId] || [])],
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

async function connectWithSeededRun(port, dataDir, userId, mapId, label, clearedNodeIds = null) {
  const campaignId = CAMPAIGN_BY_MAP[mapId];
  const first = new Client(`${label}-room`, port);
  await first.connect(userId);
  first.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId, password: '' });
  await first.waitFor('room created (12)', (pk) => pk.some((p) => p.code === 12));
  first.disconnect();
  await sleep(1000);
  seedHoHRun(dataDir, userId, mapId, clearedNodeIds);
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
    console.error(`[cylon-loot] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

async function maxOutHero(baseUrl, userId) {
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');
  await adminMax(baseUrl, userId, 'guards', 'max-all');
}

async function maxOutHeroInferno(baseUrl, userId) {
  await maxOutHero(baseUrl, userId);
  await adminMax(baseUrl, userId, 'stars', 'max-all');
  await adminMax(baseUrl, userId, 'sylphs', 'grant-all');
  await adminMax(baseUrl, userId, 'sylphs', 'max-all');
  await adminMax(baseUrl, userId, 'power-weapons', 'max-all');
  await adminMax(baseUrl, userId, 'artifacts', 'grant-maxed');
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
// (PrepareOver 154) or until timeoutMs. Captures the BattleReportMsg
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
  try {
    const deadline = Date.now() + timeoutMs;
    let finished = false;
    while (Date.now() < deadline) {
      for (const packet of client.received.slice(before).filter((p) => p.code === 153)) {
        if (packet._collected) continue;
        packet._collected = true;
        const order = gameProto.battle.AttackOrderMsg.decode(packet.body);
        collectOrderDamage(order, damage);
      }
      if (client.received.slice(before).some((p) => p.code === 154)) { finished = true; break; }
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
    return { prepare, heroId, enemyHeros, skillIds, nukeSkillId, damage, finished, report, elapsedMs: Date.now() - startedAt };
  } finally {
    stop();
  }
}

// Bag snapshot through the admin inventory endpoint: templateId ->
// { count, bind } (bind is true only when every stack is bound).
async function fetchInventory(baseUrl, userId) {
  const response = await fetch(`${baseUrl}/api/admin/inventory?accountId=${userId}&characterId=${userId}&adminToken=${ADMIN_TOKEN}`);
  assert.equal(response.status, 200, `inventory fetch must succeed; got ${response.status}`);
  const body = await response.json();
  const byTemplate = new Map();
  for (const entry of body.inventory || []) {
    const id = Number(entry.templateId);
    const prev = byTemplate.get(id) || { count: 0, bind: true };
    byTemplate.set(id, { count: prev.count + Number(entry.count || 0), bind: prev.bind && Boolean(entry.isBind) });
  }
  return byTemplate;
}

function inventoryDelta(before, after, templateId) {
  return (after.get(templateId)?.count || 0) - (before.get(templateId)?.count || 0);
}

// No chest: the battle report must carry no baseItem and no signId —
// the boss loot went straight to the bag instead.
function assertNoChest(fight, label) {
  assert.ok(fight.report, `${label}: BattleReportMsg (4103) must follow PrepareOver`);
  const baseItems = fight.report.baseItem || [];
  assert.equal(baseItems.length, 0,
    `${label}: the report must carry no chest (baseItem empty); got ${JSON.stringify(baseItems)}`);
  assert.ok(!fight.report.signId,
    `${label}: the report must carry no chest signId; got ${JSON.stringify(fight.report.signId)}`);
}

function assertBagGain(before, after, expected, label) {
  for (const [templateId, count] of expected) {
    const gained = inventoryDelta(before, after, templateId);
    assert.equal(gained, count,
      `${label}: the bag must gain ${templateId} x${count}; gained ${gained}`);
    assert.ok(after.get(templateId)?.bind,
      `${label}: the gained ${templateId} must be bound (IsBind=1)`);
  }
}

test('Cylon Normal (2271): boss loot goes straight to the bag — Pure Energy x20, no chest', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-loot-normal');
  const login = await registerAndLogin(baseUrl, `cylon-loot-n-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2271);
  await maxOutHero(baseUrl, account.userId);
  const before = await fetchInventory(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2271, 'cylon-loot-n');
  try {
    const fight = await fightHoHNodeToEnd(client, 227104, 2271, 1510, 2890, {
      spamNuke: false,
      skillCycle: HERO_SKILL_CYCLE,
      timeoutMs: 270000,
    });
    assert.ok(fight.finished, 'the fight must end in PrepareOver within the timeout');
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    assert.equal(Number(fight.report.battleResult), 1,
      `the battle report must be a victory (1); got ${fight.report.battleResult}`);
    assertNoChest(fight, 'Cylon Normal');
    const after = await fetchInventory(baseUrl, account.userId);
    assertBagGain(before, after, [[2129813, 20]], 'Cylon Normal (DropId 49013)');
    console.log(`[cylon-loot] Normal: victory in ${(fight.elapsedMs / 1000).toFixed(0)}s, bag +2129813 x20, no chest`);
  } finally {
    client.disconnect();
  }
});

test('Cylon Hero (2281): boss loot goes straight to the bag — Divine Energy x20, Pure Energy x20, Ice Spirit Fragment x10, Soul Fragment x10, no chest', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-loot-hero');
  const login = await registerAndLogin(baseUrl, `cylon-loot-h-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2281);
  await maxOutHero(baseUrl, account.userId);
  const before = await fetchInventory(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2281, 'cylon-loot-h');
  try {
    const fight = await fightHoHNodeToEnd(client, 228104, 2281, 1510, 2890, {
      spamNuke: false,
      skillCycle: HERO_SKILL_CYCLE,
      timeoutMs: 270000,
    });
    assert.ok(fight.finished, 'the fight must end in PrepareOver within the timeout');
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    assert.equal(Number(fight.report.battleResult), 1,
      `the battle report must be a victory (1); got ${fight.report.battleResult}`);
    assertNoChest(fight, 'Cylon Hero');
    const after = await fetchInventory(baseUrl, account.userId);
    assertBagGain(before, after, [[2129816, 20], [2129813, 20], [2129811, 10], [2129812, 10]], 'Cylon Hero (DropId 49113)');
    console.log(`[cylon-loot] Hero: victory in ${(fight.elapsedMs / 1000).toFixed(0)}s, bag +2129816 x20 +2129813 x20 +2129811 x10 +2129812 x10, no chest`);
  } finally {
    client.disconnect();
  }
});

test('Cylon Inferno (2341): boss loot goes straight to the bag — Ice Spirit Core x10, Soul Core x10, Divine Energy x20, no chest', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-loot-inferno');
  const login = await registerAndLogin(baseUrl, `cylon-loot-i-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2341);
  await maxOutHeroInferno(baseUrl, account.userId);
  const before = await fetchInventory(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2341, 'cylon-loot-i');
  try {
    const fight = await fightHoHNodeToEnd(client, 234104, 2341, 1510, 2890, {
      spamNuke: false,
      skillCycle: HERO_SKILL_CYCLE,
      timeoutMs: 270000,
    });
    assert.ok(fight.finished, 'the fight must end in PrepareOver within the timeout');
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    assert.equal(Number(fight.report.battleResult), 1,
      `the battle report must be a victory (1); got ${fight.report.battleResult}`);
    assertNoChest(fight, 'Cylon Inferno');
    const after = await fetchInventory(baseUrl, account.userId);
    assertBagGain(before, after, [[2129814, 10], [2129815, 10], [2129816, 20]], 'Cylon Inferno (DropId 49213)');
    console.log(`[cylon-loot] Inferno: victory in ${(fight.elapsedMs / 1000).toFixed(0)}s, bag +2129814 x10 +2129815 x10 +2129816 x20, no chest`);
  } finally {
    client.disconnect();
  }
});

test('Chaotic Gate Inferno (2341): boss loot goes straight to the bag — 1 catalog item + Titan Heart Shard completion, no chest', {
  timeout: 300000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'cylon-loot-gate');
  const login = await registerAndLogin(baseUrl, `cylon-loot-g-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2341);
  await maxOutHeroInferno(baseUrl, account.userId);
  const before = await fetchInventory(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2341, 'cylon-loot-g',
    GATE_CLEARED_NODES_BY_MAP[2341]);
  try {
    // Chaotic Gate (234107, FixX 1689 / FixY 650): one El per entry.
    const fight = await fightHoHNodeToEnd(client, 234107, 2341, 1689, 650, {
      spamNuke: false,
      skillCycle: HERO_SKILL_CYCLE,
      timeoutMs: 270000,
    });
    assert.ok(fight.finished, 'the fight must end in PrepareOver within the timeout');
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    assert.equal(Number(fight.report.battleResult), 1,
      `the battle report must be a victory (1); got ${fight.report.battleResult}`);
    assertNoChest(fight, 'Chaotic Gate Inferno');
    const after = await fetchInventory(baseUrl, account.userId);
    // Battle loot: exactly 1 catalog item x1 bound (one of the 4 panel
    // icons). Completion (type 3, DropId 39213): 2129819 Titan Heart
    // Shard x30/40/50, one weighted draw, bound. The catalog draw may
    // itself pick 2129819, so its total is 30/40/50 or 31/41/51.
    const catalogGains = CATALOG_ITEM_IDS.map((id) => [id, inventoryDelta(before, after, id)]);
    const totalCatalog = catalogGains.reduce((sum, [, n]) => sum + n, 0);
    const titanGain = inventoryDelta(before, after, 2129819);
    console.log(`[cylon-loot] Gate Inferno: victory in ${(fight.elapsedMs / 1000).toFixed(0)}s, catalog gains=${JSON.stringify(catalogGains)} total=${totalCatalog}`);
    assert.ok([31, 41, 51].includes(totalCatalog),
      `the Gate must pay 1 catalog item + Titan Heart Shard x30/40/50 (total 31/41/51 across the 4 catalog items); got total=${totalCatalog} gains=${JSON.stringify(catalogGains)}`);
    assert.ok([30, 40, 50, 31, 41, 51].includes(titanGain),
      `the Titan Heart Shard gain must be x30/40/50 (or +1 when the catalog draw also picks it); got ${titanGain}`);
    const singleGains = catalogGains.filter(([id, n]) => id !== 2129819 && n === 1);
    const catalogPickedTitan = titanGain === 31 || titanGain === 41 || titanGain === 51;
    assert.ok(singleGains.length === 1 || catalogPickedTitan,
      `exactly one non-Titan catalog item must be gained x1, or the catalog draw picked the Titan Heart Shard; gains=${JSON.stringify(catalogGains)}`);
    for (const id of CATALOG_ITEM_IDS) {
      if (inventoryDelta(before, after, id) > 0) {
        assert.ok(after.get(id)?.bind, `the gained ${id} must be bound (IsBind=1)`);
      }
    }
  } finally {
    client.disconnect();
  }
});
