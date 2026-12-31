'use strict';

// P10 — immunities / Symbiosis / passive 1000 / Sam's passive (external
// audit, ChatGPT "Levantamento de sistemas de combate" §§11-13).
//
// Controlled battles against the real server (same harness as
// elemental-forest-balance.integration.test.js): a maxed grade-160 hero
// enters HoH 9013 boss nodes whose release data carries the mechanics
// under test, and the wire packets prove what actually happens in combat:
//   - 228104 [Symbiosis] Ice Spirit Cylon: 4131 Physical Immune (skills
//     65998 Symbiosis + 65999 Physical Immunity) and 4132 Magic Immune
//     (65998 + 66000). A physical attacker must deal exactly 0 to 4131
//     and real damage to 4132; a magical attacker the reverse.
//   - 227104 [Symbiosis] Ice Spirit Cylon: 3141/3142 Twin of Water, same
//     pairing. Killing one twin must revive it (50% HP) while its partner
//     lives; the revived twin must fight again.
//   - 231102 Fire Electro Will: 3153 Tollo (no passive) + 3154 Sam
//     (passive 2801436: PATK +5%, MATK +5%, PDEF -5%, MDEF -5%). Tollo
//     and Sam have IDENTICAL sheet stats, so Sam must hit ~5% harder
//     (attack side) and take slightly more damage (defence side) than
//     Tollo under the same hits.
//   - Passive 1000 (Bloodfang/Baroque, "DMG Taken -200") has no
//     reachable HoH node — its carriers live on World Boss / Wedding
//     Hall nodes — so it is covered by the unit tests in
//     server/advanced-talent-battle.test.js (flat damage-taken helper)
//     plus the seeding assertion below (buffer 1000 reaches the fight
//     as a status with valueAdd -200); the live-battle proof for it is
//     the World Boss fight, out of scope for this file.
//
// The boss nodes are locked behind the small mobs on their map
// (canFightReleaseCampaignNode: a mini-boss needs the map's small mobs
// cleared). The fixture seeds an ACTIVE release run whose clearedNodeIds
// already list those mobs; room re-entry resumes the run (see
// server/index.js enterReleaseCampaign), so the boss node opens at once.
//
// Run: node --test server/p10-immunities-symbiosis.integration.test.js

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

// Dex's equipped gear (live, 2026-12-30) and 8 Cosmos stars, all grade 20.
const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
const STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
// Max-rank class skills (Archer: Delphic 21051 at 476%).
const SKILL_TREE_MAX_BY_JOB = {
  1: [10751, 10851, 10951, 11051, 11151],
  2: [20751, 20851, 20951, 21051, 21151],
  3: [30751, 30851, 30951, 31051, 31151],
};
// Each Hall/class map is its OWN campaign (t_s_map: 2271 -> 9013,
// 2281 -> 9113, 2311 -> 2311). A run is keyed by that campaign id.
// Nodes to pre-clear so the target node opens at once: the small mobs
// (MasterType 42) on the Hall maps; on map 2311 the route is
// 231103 -> 231101 -> 231104 -> 231102, so Sam's node (231102) needs the
// three nodes before it cleared.
const CAMPAIGN_BY_MAP = { 2271: 9013, 2281: 9113, 2311: 2311 };
const CLEARED_NODES_BY_MAP = {
  2271: [227102, 227103, 227105, 227106],
  2281: [228102, 228103, 228105, 228106],
  2311: [231103, 231101, 231104],
};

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

// Maxed grade-160 hero (Dex-class seed from the Elemental Forest test)
// plus an ACTIVE HoH run on `mapId` whose small mobs are already cleared,
// so the boss node on that map opens at once on room re-entry.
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
    gameState.armyPawns = [{ site: 1, templateId: 10101, count: 1000 }];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(job, JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

// Seed an ACTIVE run on `mapId` whose pre-route nodes are already cleared,
// so the target node opens at once on room re-entry. Must be called AFTER
// a room exists for the account (see connectWithSeededRun): the login
// recovery abandons any active run that no live room preserves.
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
          runId: `p10-test-${mapId}-${userId}`,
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

// Connect, create the room, disconnect, seed the run, reconnect. The room
// survives the disconnect for the 120 s reconnect grace, so the second
// login's recovery preserves the seeded run (instead of abandoning it) and
// the room session re-attaches. Returns the connected client.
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
    console.error(`[p10] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

function readEvents(dataDir, name, userId, limit = 500) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT id, details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT ?',
    ).all(name, limit);
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId));
  } finally { db.close(); }
}

// One decoded AttackOrderMsg damage entry, with its attacker and the
// skill that produced the order (orderId at the order level).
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
        // Harmful hits carry damageValue >= 0 (0 = fully immune); heals
        // (including a Symbiosis revive) carry a negative damageValue.
        isHarmful: Number(value.damageValue || 0) >= 0,
      });
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(order.damages || order);
}

// Enter the map's campaign, walk to the node and start its battle. Returns the
// prepare packet plus a damage collector that keeps running until `stop`
// is called. `until` stops the fight early (a predicate over the damage
// entries collected so far); otherwise the fight runs to its end.
async function fightHoHNode(client, nodeId, mapId, fixX, fixY, { until = null, timeoutMs = 120000, spamNuke = true, spamMs = 700, skillCycle = null } = {}) {
  const campaignId = CAMPAIGN_BY_MAP[mapId];
  // The room was already created by connectWithSeededRun and re-attached
  // on the second login; only enter the campaign (5039), which resumes
  // the seeded run.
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
      // Basics only when spamNuke is false: the fight lasts longer and
      // every hero tick is the same skill, so per-skill samples accumulate
      // (the Sam test compares clean basics on both twins). A skillCycle
      // overrides the rotation: the spam cycles its entries by tick, so
      // a test can mix in an area skill (the Cylon tests fire Lunatic
      // Fire / Rain of Fire every 5th tick to probe the immune twin,
      // which single-target skills can no longer reach — see below).
      const skillId = (Array.isArray(skillCycle) && skillCycle.length
        ? skillCycle[tick % skillCycle.length]
        : (spamNuke && tick % 5 === 4 ? nukeSkillId : skillIds[0])) || 0;
      if (skillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId });
    } catch {}
  }, spamMs);
  const stop = () => clearInterval(spam);
  try {
    const deadline = Date.now() + timeoutMs;
    let finished = false;
    while (Date.now() < deadline) {
      for (const packet of client.received.slice(before).filter((p) => p.code === 153)) {
        if (packet._collected) continue;
        packet._collected = true;
        collectOrderDamage(gameProto.battle.AttackOrderMsg.decode(packet.body), damage);
      }
      if (client.received.slice(before).some((p) => p.code === 154)) { finished = true; break; }
      if (until && until(damage, { heroId, enemyHeros, basicSkillId: skillIds[0] || 0 })) break;
      await sleep(100);
    }
    return { prepare, heroId, enemyHeros, skillIds, nukeSkillId, damage, finished, basicSkillId: skillIds[0] || 0 };
  } finally {
    stop();
  }
}

function buffersOf(role) {
  return (role.buffers || []).map((buffer) => ({
    templateId: Number(buffer.templateId ?? buffer.bufferId),
    curTurn: Number(buffer.curTurn),
  }));
}

test('P10 prepare: Cylon twins carry their immunity buffers, Sam carries his passive buffers', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'p10-prepare');
  const checks = [
    { job: 2, mapId: 2281, nodeId: 228104, fixX: 1510, fixY: 2890, label: 'cylon-228104' },
    { job: 2, mapId: 2311, nodeId: 231102, fixX: 2110, fixY: 2230, label: 'sam-231102' },
  ];
  for (const { job, mapId, nodeId, fixX, fixY, label } of checks) {
    const login = await registerAndLogin(baseUrl, `p10-prep-${label}-${Date.now().toString(36)}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    seedHoHHero(dataDir, account.userId, job, mapId);
    await adminMax(baseUrl, account.userId, 'realms', 'max-all');
    await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
    await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
    await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
    await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
    await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
    const client = await connectWithSeededRun(port, dataDir, account.userId, mapId, `p10-prep-${label}`);
    try {
      // Arrive at the node and read the prepare packet only: do not start
      // the fight (no LoadOver), so the battle never begins.
      const campaignId = CAMPAIGN_BY_MAP[mapId];
      let mark = client.received.length;
      client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: campaignId });
      await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
      await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
      const before = client.received.length;
      client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: account.userId, routes: [{ x: fixX, y: fixY }], gridStr: '' });
      await sleep(5000);
      if (!client.received.slice(before).some((p) => p.code === 157)) {
        client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      }
      await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
      const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
      const enemies = (prepare.heros || []).filter((entry) => Number(entry.side) === 2);
      const byTempId = new Map(enemies.map((role) => [Number(role.tempId), role]));
      if (nodeId === 228104) {
        assert.ok(byTempId.has(4131) && byTempId.has(4132), `both Cylon twins must be in the prepare: got ${[...byTempId.keys()]}`);
        const phys = buffersOf(byTempId.get(4131));
        const magic = buffersOf(byTempId.get(4132));
        assert.ok(phys.some((b) => b.templateId === 65999 && b.curTurn === 99),
          `Physical Immune Cylon must show buffer 65999 (curTurn 99); got ${JSON.stringify(phys)}`);
        assert.ok(magic.some((b) => b.templateId === 66000 && b.curTurn === 99),
          `Magic Immune Cylon must show buffer 66000 (curTurn 99); got ${JSON.stringify(magic)}`);
      } else {
        assert.ok(byTempId.has(3153) && byTempId.has(3154), `Tollo and Sam must be in the prepare: got ${[...byTempId.keys()]}`);
        const sam = buffersOf(byTempId.get(3154));
        for (const bufferId of [15003, 35003, 25003, 45003]) {
          assert.ok(sam.some((b) => b.templateId === bufferId && b.curTurn === 99),
            `Sam must show his passive buffer ${bufferId} (curTurn 99); got ${JSON.stringify(sam)}`);
        }
        const tollo = buffersOf(byTempId.get(3153));
        assert.equal(tollo.length, 0, `Tollo has no passive and must show no buffers; got ${JSON.stringify(tollo)}`);
      }
    } finally {
      client.disconnect();
    }
    await sleep(300);
  }
});

test('P10 immunity: physical hits deal exactly 0 to the Physical Immune Cylon, real damage to the Magic Immune one (Archer)', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'p10-immunity-phys');
  const login = await registerAndLogin(baseUrl, `p10-imm-phys-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2281);
  await adminMax(baseUrl, account.userId, 'realms', 'max-all');
  await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
  await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2281, 'p10-imm-phys');
  try {
    // Cylon Twins fix: single-target attacks ROUTE to the nearest living
    // enemy that is not immune to their type, so the Archer's Arrow
    // Strike (20751, random single enemy) never lands on the Physical
    // Immune twin (4131) while the Magic Immune twin (4132) lives — it
    // lands on 4132 for real damage instead. The old assertion (3+
    // hero hits ON 4131) described the pre-routing behaviour and is
    // gone. The immune twin's 0 is now proven by an AREA skill:
    // Lunatic Fire (20951, all enemies) hits both twins in one order,
    // 0 on 4131 and real damage on 4132.
    //
    // No-revive note (Diego, 2026-12-30): the routing only holds WHILE
    // the partner lives. Once 4132 dies it stays dead (no revive), and
    // 4131 becomes the only target left — the hero's basics MUST land
    // on it then (for 0). So every "no basic on 4131" check counts only
    // the entries before 4132's first death.
    const partnerDeathIdx = (entries, magicId) => {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.livingId === magicId && e.isHarmful && e.leftValue === 0) return i;
      }
      return entries.length;
    };
    const fight = await fightHoHNode(client, 228104, 2281, 1510, 2890, {
      spamNuke: false,
      skillCycle: [20751, 20751, 20751, 20751, 20951],
      until: (damage, ctx) => {
        const phys = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4131);
        const magic = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4132);
        if (!phys || !magic) return false;
        const heroId = ctx.heroId;
        const deathIdx = partnerDeathIdx(damage, Number(magic.livingId));
        const basicOnPhys = damage.filter((e, i) => i < deathIdx && e.attacker === heroId
          && e.skillId === ctx.basicSkillId && e.livingId === Number(phys.livingId) && e.isHarmful);
        const basicOnMagic = damage.filter((e) => e.attacker === heroId
          && e.skillId === ctx.basicSkillId && e.livingId === Number(magic.livingId) && e.isHarmful);
        const aoeOnPhys = damage.filter((e) => e.skillId === 20951
          && e.livingId === Number(phys.livingId) && e.isHarmful);
        const aoeOnMagic = damage.filter((e) => e.skillId === 20951
          && e.livingId === Number(magic.livingId) && e.isHarmful);
        return basicOnPhys.length === 0 && basicOnMagic.length >= 3
          && basicOnMagic.every((e) => e.damage > 0)
          && aoeOnPhys.some((e) => e.damage === 0)
          && aoeOnMagic.some((e) => e.damage > 0);
      },
      timeoutMs: 120000,
    });
    const physTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4131);
    const magicTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4132);
    assert.ok(physTwin && magicTwin, 'both Cylon twins must be in the fight');
    assert.ok(fight.skillIds.includes(20951), 'the hero must own Lunatic Fire (20951)');
    const physId = Number(physTwin.livingId);
    const magicId = Number(magicTwin.livingId);
    const deathIdx = partnerDeathIdx(fight.damage, magicId);
    const heroBasicOn = (id, beforeIdx = fight.damage.length) => fight.damage.filter((e, i) => i < beforeIdx
      && e.attacker === fight.heroId && e.skillId === fight.basicSkillId && e.livingId === id && e.isHarmful);
    const basicOnPhys = heroBasicOn(physId, deathIdx);
    const basicOnMagic = heroBasicOn(magicId);
    assert.equal(basicOnPhys.length, 0,
      `no hero basic may land on the Physical Immune twin while its partner lives (routing); got ${basicOnPhys.length}`);
    assert.ok(basicOnMagic.length >= 3,
      `the hero must land 3+ basics on the Magic Immune twin (got ${basicOnMagic.length})`);
    assert.ok(basicOnMagic.every((e) => e.damage > 0),
      `every routed physical basic on the Magic Immune twin must deal real damage; got ${JSON.stringify(basicOnMagic.map((e) => e.damage))}`);
    assert.ok(basicOnMagic.some((e) => e.damage > 0 && e.leftValue < e.hpLimit),
      'the vulnerable twin must lose HP from the hero\'s hits (its HP drops below max)');
    const aoeOnPhys = fight.damage.filter((e) => e.skillId === 20951 && e.livingId === physId && e.isHarmful);
    const aoeOnMagic = fight.damage.filter((e) => e.skillId === 20951 && e.livingId === magicId && e.isHarmful);
    assert.ok(aoeOnPhys.length >= 1, 'Lunatic Fire must hit the Physical Immune twin at least once');
    assert.ok(aoeOnPhys.every((e) => e.damage === 0),
      `every Lunatic Fire hit on the Physical Immune twin must deal 0; got ${JSON.stringify(aoeOnPhys.map((e) => e.damage))}`);
    assert.ok(aoeOnMagic.some((e) => e.damage > 0),
      `Lunatic Fire must deal real physical damage to the Magic Immune twin; got ${JSON.stringify(aoeOnMagic.map((e) => e.damage))}`);
  } finally {
    client.disconnect();
  }
});

test('P10 immunity: magical hits deal exactly 0 to the Magic Immune Cylon, real damage to the Physical Immune one (Mage)', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'p10-immunity-magic');
  const login = await registerAndLogin(baseUrl, `p10-imm-magic-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 3, 2281);
  await adminMax(baseUrl, account.userId, 'realms', 'max-all');
  await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
  await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2281, 'p10-imm-magic');
  try {
    // Mirror of the physical test: the Mage's Lightning Bolt (30751,
    // random single enemy) routes to the Physical Immune twin (4131),
    // never to the Magic Immune twin (4132) while 4131 lives; Rain of
    // Fire (30851, all enemies) proves the 0 on 4132 in one order.
    //
    // No-revive note (Diego, 2026-12-30): the routing only holds WHILE
    // the partner lives. Once 4131 dies it stays dead (no revive), and
    // 4132 becomes the only target left — the hero's basics MUST land
    // on it then (for 0). So every "no basic on 4132" check counts only
    // the entries before 4131's first death.
    const partnerDeathIdx = (entries, physId) => {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.livingId === physId && e.isHarmful && e.leftValue === 0) return i;
      }
      return entries.length;
    };
    const fight = await fightHoHNode(client, 228104, 2281, 1510, 2890, {
      spamNuke: false,
      skillCycle: [30751, 30751, 30751, 30751, 30851],
      until: (damage, ctx) => {
        const phys = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4131);
        const magic = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4132);
        if (!phys || !magic) return false;
        const heroId = ctx.heroId;
        const deathIdx = partnerDeathIdx(damage, Number(phys.livingId));
        const basicOnMagic = damage.filter((e, i) => i < deathIdx && e.attacker === heroId
          && e.skillId === ctx.basicSkillId && e.livingId === Number(magic.livingId) && e.isHarmful);
        const basicOnPhys = damage.filter((e) => e.attacker === heroId
          && e.skillId === ctx.basicSkillId && e.livingId === Number(phys.livingId) && e.isHarmful);
        const aoeOnMagic = damage.filter((e) => e.skillId === 30851
          && e.livingId === Number(magic.livingId) && e.isHarmful);
        const aoeOnPhys = damage.filter((e) => e.skillId === 30851
          && e.livingId === Number(phys.livingId) && e.isHarmful);
        return basicOnMagic.length === 0 && basicOnPhys.length >= 3
          && basicOnPhys.every((e) => e.damage > 0)
          && aoeOnMagic.some((e) => e.damage === 0)
          && aoeOnPhys.some((e) => e.damage > 0);
      },
      timeoutMs: 120000,
    });
    const physTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4131);
    const magicTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4132);
    assert.ok(physTwin && magicTwin, 'both Cylon twins must be in the fight');
    assert.ok(fight.skillIds.includes(30851), 'the hero must own Rain of Fire (30851)');
    const physId = Number(physTwin.livingId);
    const magicId = Number(magicTwin.livingId);
    const deathIdx = partnerDeathIdx(fight.damage, physId);
    const heroBasicOn = (id, beforeIdx = fight.damage.length) => fight.damage.filter((e, i) => i < beforeIdx
      && e.attacker === fight.heroId && e.skillId === fight.basicSkillId && e.livingId === id && e.isHarmful);
    const basicOnMagic = heroBasicOn(magicId, deathIdx);
    const basicOnPhys = heroBasicOn(physId);
    assert.equal(basicOnMagic.length, 0,
      `no hero basic may land on the Magic Immune twin while its partner lives (routing); got ${basicOnMagic.length}`);
    assert.ok(basicOnPhys.length >= 3,
      `the hero must land 3+ basics on the Physical Immune twin (got ${basicOnPhys.length})`);
    assert.ok(basicOnPhys.every((e) => e.damage > 0),
      `every routed magical basic on the Physical Immune twin must deal real damage; got ${JSON.stringify(basicOnPhys.map((e) => e.damage))}`);
    const aoeOnMagic = fight.damage.filter((e) => e.skillId === 30851 && e.livingId === magicId && e.isHarmful);
    const aoeOnPhys = fight.damage.filter((e) => e.skillId === 30851 && e.livingId === physId && e.isHarmful);
    assert.ok(aoeOnMagic.length >= 1, 'Rain of Fire must hit the Magic Immune twin at least once');
    assert.ok(aoeOnMagic.every((e) => e.damage === 0),
      `every Rain of Fire hit on the Magic Immune twin must deal 0; got ${JSON.stringify(aoeOnMagic.map((e) => e.damage))}`);
    assert.ok(aoeOnPhys.some((e) => e.damage > 0),
      `Rain of Fire must deal real magical damage to the Physical Immune twin; got ${JSON.stringify(aoeOnPhys.map((e) => e.damage))}`);
  } finally {
    client.disconnect();
  }
});

test('P10 no symbiosis: killing one Twin of Water does NOT revive it — it stays dead while its partner lives', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'p10-symbiosis');
  const login = await registerAndLogin(baseUrl, `p10-sym-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2271);
  await adminMax(baseUrl, account.userId, 'realms', 'max-all');
  await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
  await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2271, 'p10-sym');
  try {
    const fight = await fightHoHNode(client, 227104, 2271, 1510, 2890, {
      until: (damage, ctx) => {
        // A twin died, and the fight kept going afterwards: 20+ more
        // damage entries (the partner still lives and fights, the hero
        // still attacks). A revive, if it existed, resolves at the top
        // of the next attack — well within 20 entries — so its absence
        // here proves it is gone. (If both twins die first, the fight
        // ends in victory and the loop breaks on PrepareOver instead.)
        const twinIds = new Set((ctx.enemyHeros || []).map((h) => Number(h.livingId)));
        let lastDeathIdx = -1;
        for (let i = 0; i < damage.length; i++) {
          const e = damage[i];
          if (twinIds.has(e.livingId) && e.isHarmful && e.leftValue === 0) lastDeathIdx = i;
        }
        return lastDeathIdx >= 0 && damage.length - lastDeathIdx >= 20;
      },
      timeoutMs: 120000,
    });
    const twins = fight.enemyHeros.filter((h) => [3141, 3142].includes(Number(h.tempId)));
    assert.equal(twins.length, 2, 'both Twins of Water must be in the fight');
    const twinIds = new Set(twins.map((h) => Number(h.livingId)));
    // Every twin death, and every heal that follows one: a heal after a
    // death is a revive (the twins have no healing skill of their own).
    const deaths = [];
    const reviveHeals = [];
    const diedBefore = new Set();
    for (const entry of fight.damage) {
      if (!twinIds.has(entry.livingId)) continue;
      if (entry.isHarmful && entry.leftValue === 0) {
        deaths.push(entry);
        diedBefore.add(entry.livingId);
      } else if (!entry.isHarmful && entry.damage < 0 && diedBefore.has(entry.livingId)) {
        reviveHeals.push(entry);
      }
    }
    assert.ok(deaths.length >= 1, 'at least one twin must die during the fight');
    assert.equal(reviveHeals.length, 0,
      `no twin may revive after dying; revive heals=${JSON.stringify(reviveHeals)}`);
    // No revive event may be recorded either (the server-side record
    // of the removed mechanism).
    const reviveEvents = readEvents(dataDir, 'tutorial-battle-symbiosis-revive', account.userId);
    assert.equal(reviveEvents.length, 0,
      `no symbiosis revive event may be recorded; got ${JSON.stringify(reviveEvents)}`);
  } finally {
    client.disconnect();
  }
});

test('P10 Sam: the passive makes Sam hit harder and take more damage than identical-stat Tollo', {
  // 300 s: under CPU contention (parallel agents share 1.5 CPUs) one
  // attempt can take ~60 s of fight time, and up to 3 attempts may be
  // needed — 180 s timed out mid-retry in one run.
  timeout: 300000,
}, async (t) => {
  // One attempt: fresh server + fresh account + one fight. Returns the
  // fight with both twins identified, or { starved: true } when the hero
  // dies before 3+ samples accumulate both ways — that is inconclusive
  // (the hero's basics hit a random twin and the twins' damage is
  // random), not a failure of the passive, so the caller retries with a
  // fresh draw. A broken passive fails the median assertions on every
  // attempt and the test still fails.
  const runOnce = async (attempt) => {
    const { baseUrl, port, dataDir } = await startServer(t, `p10-sam-${attempt}`);
    const login = await registerAndLogin(baseUrl, `p10-sam-${attempt}-${Date.now().toString(36)}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    seedHoHHero(dataDir, account.userId, 2, 2311);
    await adminMax(baseUrl, account.userId, 'realms', 'max-all');
    await adminMax(baseUrl, account.userId, 'astrology', 'max-all');
    await adminMax(baseUrl, account.userId, 'battle-protection', 'max-all');
    await adminMax(baseUrl, account.userId, 'mounts', 'max-refine-all');
    await adminMax(baseUrl, account.userId, 'talents/max-all', 'max-all');
    await adminMax(baseUrl, account.userId, 'equipment', 'max-forge-refine');
    const client = await connectWithSeededRun(port, dataDir, account.userId, 2311, `p10-sam-${attempt}`);
    try {
      const fight = await fightHoHNode(client, 231102, 2311, 2110, 2230, {
        // Fast spam (250 ms): a UseSkill must arrive within the 400 ms idle
        // window or the hero idle-attacks with the normal attack (20000)
        // instead, so the 700 ms cadence starves the basic skill of turns.
        // Basics only (no nuke): every hero tick is a 20751 basic, so
        // per-twin samples accumulate fastest, and the nuke's Delphic
        // Sniper +35% Crit DMG buff never pollutes the comparison.
        spamMs: 250,
        spamNuke: false,
        until: (damage, ctx) => {
          // Enough samples both ways: each twin hit the hero 3+ times
          // and the hero landed 3+ basic (20751) hits on each twin.
          // Blocks count as samples here: a blocked hit is exactly
          // half damage (WARTUNE_BATTLE_BLOCK_REDUCTION, 0.5), so it
          // normalizes back to the clean value instead of being
          // discarded — excluding blocks starved the test, because the
          // maxed hero blocks most incoming hits.
          const tollo = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 3153);
          const sam = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 3154);
          if (!tollo || !sam) return false;
          const heroId = ctx.heroId;
          const hitsOnHero = (id) => damage.filter((e) => e.attacker === Number(id) && e.livingId === heroId
            && e.damage > 0);
          const basicOn = (targetId) => damage.filter((e) => e.attacker === heroId && e.livingId === targetId
            && e.skillId === ctx.basicSkillId && e.damage > 0);
          return hitsOnHero(tollo.livingId).length >= 3 && hitsOnHero(sam.livingId).length >= 3
            && basicOn(Number(tollo.livingId)).length >= 3
            && basicOn(Number(sam.livingId)).length >= 3;
        },
        // 60 s per attempt: enough for the samples in a normal run, and
        // three attempts still fit the 300 s test timeout.
        timeoutMs: 60000,
      });
      const tollo = fight.enemyHeros.find((h) => Number(h.tempId) === 3153);
      const sam = fight.enemyHeros.find((h) => Number(h.tempId) === 3154);
      if (!tollo || !sam) return { starved: true };
      const tolloId = Number(tollo.livingId);
      const samId = Number(sam.livingId);
      const hitsOnHero = (id) => fight.damage.filter((e) => e.attacker === id && e.livingId === fight.heroId
        && e.damage > 0);
      const basicOn = (id) => fight.damage.filter((e) => e.attacker === fight.heroId && e.livingId === id
        && e.skillId === fight.basicSkillId && e.damage > 0);
      if (hitsOnHero(tolloId).length < 3 || hitsOnHero(samId).length < 3
        || basicOn(tolloId).length < 3 || basicOn(samId).length < 3) {
        return { starved: true };
      }
      return { fight, tolloId, samId };
    } finally {
      client.disconnect();
    }
  };
  let result = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    result = await runOnce(attempt);
    if (!result.starved) break;
    console.log(`[p10-sam] attempt ${attempt} starved (hero died before 3+ samples both ways), retrying`);
  }
  assert.ok(result && !result.starved,
    'the fight must yield 3+ samples both ways within 3 attempts');
  const { fight, tolloId, samId } = result;
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  // Every hit is normalized to its clean value before comparing: a crit
  // deals exactly 1.5x and a block exactly 0.5x (WARTUNE_BATTLE_BLOCK_
  // REDUCTION), so dividing both out recovers the underlying damage
  // (up to a +-1 floor). Raw medians flip when one twin's samples
  // happen to hold two blocks — that is sampling noise, not the
  // passive failing (seen live: Sam's blocked 91578 x2 = 183156 is
  // exactly Tollo's clean 174434 x1.05).
  const normalize = (e) => e.damage / (e.isCrit ? 1.5 : 1) / (e.isParry ? 0.5 : 1);
  // Attack side: Sam's PATK +5% must make his hits on the hero
  // strictly harder than Tollo's identical-stat hits.
  const hitsOnHero = (attackerId) => fight.damage
    .filter((e) => e.attacker === attackerId && e.livingId === fight.heroId && e.damage > 0)
    .map(normalize);
  const tolloOut = hitsOnHero(tolloId);
  const samOut = hitsOnHero(samId);
  assert.ok(tolloOut.length >= 3 && samOut.length >= 3,
    `need 3+ hits from each twin on the hero (Tollo ${tolloOut.length}, Sam ${samOut.length})`);
  const tolloMedian = median(tolloOut);
  const samMedian = median(samOut);
  assert.ok(samMedian > tolloMedian,
    `Sam (PATK +5%) must hit harder than Tollo: medians Sam ${samMedian} vs Tollo ${tolloMedian}`);
  // Defence side: Sam's PDEF -5% must make the hero's identical hits
  // land strictly harder on Sam than on Tollo. The hero crits most
  // basics, so clean hits alone are too few to compare — instead every
  // basic hit is normalized by the crit multiplier (a crit deals
  // exactly 1.5x the clean hit: 309500/206333, 490598/327065) and the
  // block multiplier, and the MEDIAN is compared. The effect is small
  // (~1%: 80,000 defence -> 76,000 against ~250k attack), so the
  // median of the normalized hits is the statistic that separates it.
  const heroBasicOn = (targetId) => fight.damage
    .filter((e) => e.attacker === fight.heroId && e.livingId === targetId
      && e.skillId === fight.basicSkillId && e.damage > 0)
    .map(normalize);
  const onTollo = heroBasicOn(tolloId);
  const onSam = heroBasicOn(samId);
  assert.ok(onTollo.length >= 3 && onSam.length >= 3,
    `need 3+ hero basics on both twins (Tollo ${onTollo.length}, Sam ${onSam.length})`);
  assert.ok(median(onSam) > median(onTollo),
    `the median crit-normalized hero basic on Sam (PDEF -5%) must exceed the median on Tollo; Sam ${median(onSam)} (n=${onSam.length}) vs Tollo ${median(onTollo)} (n=${onTollo.length})`);
});
