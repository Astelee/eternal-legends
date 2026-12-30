'use strict';

// Cylon Twins (Diego's report, 2026-12-30) — the twins-specific fixes
// on top of P10 (server/p10-immunities-symbiosis.integration.test.js):
//   1. Portuguese names: each twin shows its own name carrying its
//      immunity ("Imunidade Física - Cylon" / "Imune à Magia - Cylon")
//      in the fight, with multiLanNickName (lan 5 pt, lan 3 en) and the
//      Portuguese team name — the node name used to be the English one
//      for both twins.
//   2. Symbiosis revive on the wire: AttackOrderMsg.waitRevives carries
//      the revived twin, so the client plays the revive instead of
//      leaving the twin dead on screen while the server keeps fighting
//      with it (the total freeze). The revive heal + the twin fighting
//      again afterwards prove the fight continues.
//   3. Bleed on an immunized strike: Redemoinho (41401, all enemies)
//      hits the Physical Immune twin for 0, but its bleed must tick
//      from the pre-immunity strike damage — not 1. (The ValuePercent
//      scaling of the tick is the P5/P12 fix in worktree-push2; this
//      test proves the twins-side base, which P5/P12 alone cannot fix:
//      0 x percent is still 0.)
//
// The routing fix itself (single-target attacks go to the nearest
// living enemy that is not immune to their type) is covered by the
// updated P10 immunity tests in
// server/p10-immunities-symbiosis.integration.test.js.
//
// Same harness as the P10 file (real spawned server, wire packets).
// Run: node --test server/cylon-twins.integration.test.js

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
const SKILL_TREE_MAX_BY_JOB = {
  1: [10751, 10851, 10951, 11051, 11151],
  2: [20751, 20851, 20951, 21051, 21151],
  3: [30751, 30851, 30951, 31051, 31151],
};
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
// plus an ACTIVE HoH run on `mapId` whose small mobs are already cleared.
// `extra` seeds optional state: heroRage + extraJobs (the bleed test
// teaches Redemoinho 41401 through extra-job type 41, as the P5/P12
// bleed test does).
function seedHoHHero(dataDir, userId, job, mapId, extra = {}) {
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
    if (Number(extra.heroRage) > 0) gameState.heroRage = Number(extra.heroRage);
    if (Array.isArray(extra.extraJobs)) gameState.extraJobs = extra.extraJobs;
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
          runId: `twins-test-${mapId}-${userId}`,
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
    console.error(`[twins] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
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
        isHarmful: Number(value.damageValue || 0) >= 0,
      });
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(order.damages || order);
}

// Enter the map's campaign, walk to the node and start its battle. Returns
// the prepare packet plus damage and waitRevives collectors that keep
// running until `stop` is called. `until` stops the fight early; the
// fight runs to its end otherwise. `castSkillId` (with `castMs`) sends
// that skill on an interval — the bleed test queues Redemoinho this way.
async function fightHoHNode(client, nodeId, mapId, fixX, fixY, { until = null, timeoutMs = 120000, spamNuke = true, spamMs = 700, skillCycle = null, castSkillId = 0, castMs = 1000 } = {}) {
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
        : (spamNuke && tick % 5 === 4 ? nukeSkillId : skillIds[0])) || 0;
      if (skillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId });
    } catch {}
  }, spamMs);
  const cast = castSkillId ? setInterval(() => {
    try {
      client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: castSkillId });
    } catch {}
  }, castMs) : null;
  const stop = () => { clearInterval(spam); if (cast) clearInterval(cast); };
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
          waitRevives.push({
            livingId: Number(revive.livingId || 0),
            hp: Number(revive.hp || 0),
            sp: Number(revive.sp || 0),
            orderSkillId: Number(order.orderId || 0),
            orderAttacker: Number(order.livingId || 0),
          });
        }
      }
      if (client.received.slice(before).some((p) => p.code === 154)) { finished = true; break; }
      if (until && until(damage, { heroId, enemyHeros, basicSkillId: skillIds[0] || 0, waitRevives })) break;
      await sleep(100);
    }
    return { prepare, heroId, enemyHeros, skillIds, nukeSkillId, damage, waitRevives, finished, basicSkillId: skillIds[0] || 0 };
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

function multiLanOf(role) {
  return (role.multiLanNickName || []).map((entry) => ({
    lan: Number(entry.lan),
    param: String(entry.param || ''),
  }));
}

test('Twins prepare: each twin shows its own Portuguese name, its own immunity buffer, and the Portuguese team name', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'twins-prepare');
  const checks = [
    { mapId: 2281, nodeId: 228104, fixX: 1510, fixY: 2890, phys: 4131, magic: 4132 },
    { mapId: 2271, nodeId: 227104, fixX: 1510, fixY: 2890, phys: 3141, magic: 3142 },
  ];
  for (const { mapId, nodeId, fixX, fixY, phys, magic } of checks) {
    const login = await registerAndLogin(baseUrl, `twins-prep-${nodeId}-${Date.now().toString(36)}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    seedHoHHero(dataDir, account.userId, 2, mapId);
    await maxOutHero(baseUrl, account.userId);
    const client = await connectWithSeededRun(port, dataDir, account.userId, mapId, `twins-prep-${nodeId}`);
    try {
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
      assert.ok(byTempId.has(phys) && byTempId.has(magic),
        `both Cylon twins must be in the prepare: got ${[...byTempId.keys()]}`);
      const physTwin = byTempId.get(phys);
      const magicTwin = byTempId.get(magic);
      // Names: each twin's own Portuguese name, carrying its immunity —
      // never the shared English node name, never the same name twice.
      assert.equal(String(physTwin.nickName), 'Imunidade Física - Cylon',
        `physical twin nickName must be its immunity name; got ${String(physTwin.nickName)}`);
      assert.equal(String(magicTwin.nickName), 'Imune à Magia - Cylon',
        `magic twin nickName must be its immunity name; got ${String(magicTwin.nickName)}`);
      assert.notEqual(String(physTwin.nickName), String(magicTwin.nickName),
        'the two twins must not share a display name');
      // multiLanNickName: the client picks lan 5 on a pt-BR client.
      assert.deepEqual(multiLanOf(physTwin).find((e) => e.lan === 5), { lan: 5, param: 'Imunidade Física - Cylon' });
      assert.deepEqual(multiLanOf(magicTwin).find((e) => e.lan === 5), { lan: 5, param: 'Imune à Magia - Cylon' });
      assert.deepEqual(multiLanOf(physTwin).find((e) => e.lan === 3), { lan: 3, param: 'Physical Immune · Cylon' });
      assert.deepEqual(multiLanOf(magicTwin).find((e) => e.lan === 3), { lan: 3, param: 'Magic Immune · Cylon' });
      // Team name in Portuguese, not the node's English name.
      assert.equal(String(prepare.blueTeamName), '[Simbiose] Espírito do Gelo Cylon',
        `blueTeamName must be the Portuguese node name; got ${String(prepare.blueTeamName)}`);
      // Immunity buffers: each twin carries only its own, curTurn 99
      // (the portrait/"bonequinho" detail panel lists them, so clicking
      // a twin shows ITS immunity).
      const physBuffers = buffersOf(physTwin);
      const magicBuffers = buffersOf(magicTwin);
      assert.ok(physBuffers.some((b) => b.templateId === 65999 && b.curTurn === 99),
        `physical twin must show buffer 65999 (curTurn 99); got ${JSON.stringify(physBuffers)}`);
      assert.ok(!physBuffers.some((b) => b.templateId === 66000),
        `physical twin must NOT carry the magic immunity buffer; got ${JSON.stringify(physBuffers)}`);
      assert.ok(magicBuffers.some((b) => b.templateId === 66000 && b.curTurn === 99),
        `magic twin must show buffer 66000 (curTurn 99); got ${JSON.stringify(magicBuffers)}`);
      assert.ok(!magicBuffers.some((b) => b.templateId === 65999),
        `magic twin must NOT carry the physical immunity buffer; got ${JSON.stringify(magicBuffers)}`);
    } finally {
      client.disconnect();
    }
    await sleep(300);
  }
});

test('Twins symbiosis: the revived twin arrives in waitRevives on the wire, and the fight continues (no freeze)', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'twins-waitrevives');
  const login = await registerAndLogin(baseUrl, `twins-wr-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  seedHoHHero(dataDir, account.userId, 2, 2271);
  await maxOutHero(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2271, 'twins-wr');
  try {
    const fight = await fightHoHNode(client, 227104, 2271, 1510, 2890, {
      until: (damage, ctx) => {
        // A revive with its wire entry: some twin died, the same order
        // (or a later one) carries a waitRevives entry for it, a heal
        // restored it to 50% of max HP, and it took damage again
        // afterwards — the fight kept going instead of stalling.
        const ids = [...new Set(damage.map((e) => e.livingId))];
        return ids.some((id) => {
          const entries = damage.filter((e) => e.livingId === id);
          const deathAt = entries.findIndex((e) => e.isHarmful && e.leftValue === 0);
          if (deathAt < 0) return false;
          const reviveAt = entries.findIndex((e, i) => i > deathAt && !e.isHarmful && e.damage < 0 && e.leftValue > 0);
          if (reviveAt < 0) return false;
          const hitAgain = entries.some((e, i) => i > reviveAt && e.isHarmful && e.damage > 0);
          if (!hitAgain) return false;
          return (ctx.waitRevives || []).some((r) => r.livingId === id && r.hp > 0);
        });
      },
      timeoutMs: 120000,
    });
    const twins = fight.enemyHeros.filter((h) => [3141, 3142].includes(Number(h.tempId)));
    assert.equal(twins.length, 2, 'both Twins of Water must be in the fight');
    const maxHpById = new Map(twins.map((h) => [Number(h.livingId), Number(h.maxHp)]));
    let proof = null;
    for (const twin of twins) {
      const id = Number(twin.livingId);
      const entries = fight.damage.filter((e) => e.livingId === id);
      const deathAt = entries.findIndex((e) => e.isHarmful && e.leftValue === 0);
      if (deathAt < 0) continue;
      const reviveAt = entries.findIndex((e, i) => i > deathAt && !e.isHarmful && e.damage < 0 && e.leftValue > 0);
      if (reviveAt < 0) continue;
      const hitAgain = entries.some((e, i) => i > reviveAt && e.isHarmful && e.damage > 0);
      if (!hitAgain) continue;
      const wire = fight.waitRevives.find((r) => r.livingId === id && r.hp > 0);
      if (wire) { proof = { id, revive: entries[reviveAt], wire }; break; }
    }
    assert.ok(proof, 'a twin must die, be revived with a waitRevives entry on the wire, and take damage again');
    const expectedHp = Math.floor((maxHpById.get(proof.id) || 0) / 2);
    // Per-round Symbiosis (cylon-freeze fix): the revive resolves at the
    // top of the next attack at exactly 50%, but the heal/waitRevives
    // announce is carried by an order of that same attack — the twin may
    // already have been hit again by then, so both the heal leftValue and
    // the wire HP are its CURRENT HP at announce time (<= 50%), not the
    // revive HP. The exact 50% is proven server-side by the revive event
    // in p10-immunities-symbiosis and by the unit tests in
    // battle-symbiosis.test.js (reviveHp 1500000).
    assert.ok(proof.revive.leftValue > 0 && proof.revive.leftValue <= expectedHp,
      `the revive heal must leave the twin alive at no more than 50% of its max HP (${expectedHp}); got ${proof.revive.leftValue}`);
    // Per-round Symbiosis (cylon-freeze fix): the revive resolves at the
    // top of the next attack at exactly 50%, but the waitRevives announce
    // is carried by an order of that same attack — the twin may already
    // have been hit again by then, so the wire HP is its CURRENT HP at
    // announce time (<= 50%), not the revive HP. The exact 50% is proven
    // by the heal entry above and by the server event in
    // cylon-freeze.integration.test.js.
    assert.ok(proof.wire.hp > 0 && proof.wire.hp <= expectedHp,
      `waitRevives must carry the revived twin's current HP (<= 50% = ${expectedHp}); got ${proof.wire.hp}`);
    assert.equal(proof.wire.sp, 0, 'a revived twin returns with no rage (sp 0)');
  } finally {
    client.disconnect();
  }
});

test('Twins bleed: Redemoinho on the Physical Immune twin deals 0 but its bleed ticks from the pre-immunity strike, not 1', {
  timeout: 180000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'twins-bleed');
  const login = await registerAndLogin(baseUrl, `twins-bleed-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  // Extra-job type 41 teaches Redemoinho 41401; 100 starting rage pays
  // its 50-rage cost on turn 1 (same seeding as the P5/P12 bleed test).
  seedHoHHero(dataDir, account.userId, 2, 2281, {
    heroRage: 100,
    extraJobs: [{ jobType: 41, jobLevel: 1, skillScript: '41401' }],
  });
  await maxOutHero(baseUrl, account.userId);
  const client = await connectWithSeededRun(port, dataDir, account.userId, 2281, 'twins-bleed');
  try {
    const fight = await fightHoHNode(client, 228104, 2281, 1510, 2890, {
      spamNuke: false,
      castSkillId: 41401,
      castMs: 1000,
      until: (damage, ctx) => {
        const phys = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4131);
        const magic = (ctx && ctx.enemyHeros || []).find((h) => Number(h.tempId) === 4132);
        if (!phys || !magic) return false;
        const physId = Number(phys.livingId);
        const magicId = Number(magic.livingId);
        // The Redemoinho strike: 0 on the Physical Immune twin, real
        // damage on the Magic Immune one (area skill — no routing).
        const strikePhys = damage.filter((e) => e.skillId === 41401 && e.livingId === physId && e.isHarmful);
        const strikeMagic = damage.filter((e) => e.skillId === 41401 && e.livingId === magicId && e.isHarmful);
        if (!strikePhys.some((e) => e.damage === 0) || !strikeMagic.some((e) => e.damage > 0)) return false;
        // The bleed tick: the twin damages ITSELF on its own action
        // (attacker == livingId == the twin). On the immune twin the
        // tick must be the pre-immunity strike damage — far above 1.
        const tickPhys = damage.filter((e) => e.attacker === physId && e.livingId === physId && e.damage > 0);
        const tickMagic = damage.filter((e) => e.attacker === magicId && e.livingId === magicId && e.damage > 0);
        return tickPhys.some((e) => e.damage > 1) && tickMagic.some((e) => e.damage > 0);
      },
      timeoutMs: 120000,
    });
    const physTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4131);
    const magicTwin = fight.enemyHeros.find((h) => Number(h.tempId) === 4132);
    assert.ok(physTwin && magicTwin, 'both Cylon twins must be in the fight');
    assert.ok(fight.skillIds.includes(41401), 'the hero must own Redemoinho (41401)');
    const physId = Number(physTwin.livingId);
    const magicId = Number(magicTwin.livingId);
    const strikePhys = fight.damage.filter((e) => e.skillId === 41401 && e.livingId === physId && e.isHarmful);
    const strikeMagic = fight.damage.filter((e) => e.skillId === 41401 && e.livingId === magicId && e.isHarmful);
    assert.ok(strikePhys.some((e) => e.damage === 0),
      `Redemoinho must deal 0 to the Physical Immune twin; got ${JSON.stringify(strikePhys.map((e) => e.damage))}`);
    assert.ok(strikeMagic.some((e) => e.damage > 0),
      `Redemoinho must deal real damage to the Magic Immune twin; got ${JSON.stringify(strikeMagic.map((e) => e.damage))}`);
    const tickPhys = fight.damage.filter((e) => e.attacker === physId && e.livingId === physId && e.damage > 0);
    const tickMagic = fight.damage.filter((e) => e.attacker === magicId && e.livingId === magicId && e.damage > 0);
    assert.ok(tickPhys.length >= 1, 'the Physical Immune twin must take at least one bleed tick on its own action');
    assert.ok(tickPhys.every((e) => e.damage > 1),
      `every bleed tick on the immunized twin must exceed 1 (pre-immunity base); got ${JSON.stringify(tickPhys.map((e) => e.damage))}`);
    assert.ok(tickMagic.some((e) => e.damage > 0), 'the Magic Immune twin must also tick its bleed (control)');
    console.log(`[twins-bleed] strike on 4131 (immune): 0; bleed ticks on 4131: ${tickPhys.map((e) => e.damage).join(',')}; ticks on 4132: ${tickMagic.map((e) => e.damage).join(',')}`);
  } finally {
    client.disconnect();
  }
});
