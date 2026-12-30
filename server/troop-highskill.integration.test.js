'use strict';

// Troop HighSkill (P13): the 11 troop families in t_s_pawntemplate carry a
// HighSkill (11/21/31/41/51/61/71/81/86/91/96 — UseWay-1 actives with
// SkillRandom 50, including the Angel's Restoration 71 heal), but the
// battle payload builder only ever puts DefaultSkill in a soldier's
// skillId list and the attack resolver only ever reads
// attackerTemplate.DefaultSkill. The audit claims these 11 skills never
// fire. This test fights a real release-campaign battle with allied
// Lancer + Angel stacks and measures what the troops actually cast.
//
// Battle: Demonic Region (campaign 5301), node 530102 "[Lavaland King]
// Baroque" — a 20M-HP hero boss, so the fight lasts dozens of rounds and
// each troop stack gets dozens of turns (SkillRandom 50 => a HighSkill
// that works cannot hide). Baroque hits one front-column actor per round,
// so allies are hurt from round 2 and the Angel has something to heal.
// Run: node --test server/troop-highskill.integration.test.js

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

// The 11 troop HighSkills from t_s_pawntemplate (HighSkill column).
const HIGH_SKILL_IDS = [11, 21, 31, 41, 51, 61, 71, 81, 86, 91, 96];
// Dex's equipped gear (live, 2026-12-30): 11 items, all strengthen 160
// (30100001 is Nv.1, no forge). Nv.12 gems in every socket.
const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
// Dex's 8 Cosmos stars, all Profile 6, grade 20.
const STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
// Max-rank (Grades 5) class skills, like Diego's real Dex.
const SKILL_TREE_MAX_BY_JOB = {
  1: [10751, 10851, 10951, 11051, 11151],
  2: [20751, 20851, 20951, 21051, 21151],
  3: [30751, 30851, 30951, 31051, 31151],
};
// Dex's mounts (templateIds; starLevel 5 for the 480 refinable ones).
const MOUNT_TEMPLATE_IDS = [1000, 8334, 8531, 8504, 8278, 8389, 8235, 8667, 8088, 8059, 7007, 7009, 8233, 3041, 3048, 3093, 8146, 1002, 1003, 1004, 1005, 2002, 2003, 3004, 1010, 1103, 1105, 1108, 1109, 1111, 1113, 7002, 1120, 1121, 1122, 1123, 1124, 1125, 1127, 1128, 1130, 1133, 1138, 1147, 1149, 3007, 3010, 3012, 3014, 3015, 3022, 3028, 3030, 8012, 3222, 3002, 8013, 8014, 8015, 8019, 3038, 3040, 3044, 3045, 3047, 3050, 3069, 3073, 3080, 8003, 1154, 8022, 8023, 8046, 8047, 8050, 8052, 8053, 8054, 8055, 8062, 8066, 8072, 8073, 8081, 8093, 8096, 8097, 8102, 8113, 8120, 8158, 8160, 8165, 8166, 8174, 8176, 8182, 8189, 8198, 8201, 8204, 8214, 8215, 8216, 8217, 8036, 8037, 2180, 8225, 8260, 8288, 8290, 8292, 8307, 8317, 8325, 8331, 8332, 8333, 8337, 8338, 8340, 8341, 8344, 8347, 8356, 8369, 8370, 8371, 8373, 8375, 8376, 8382, 8392, 8396, 8398, 8399, 8405, 8409, 8415, 8424, 8425, 8444, 8447, 8448, 8455, 8456, 8457, 8458, 8460, 8462, 8467, 8469, 8475, 8481, 8482, 8483, 8489, 8494, 8495, 8497, 8499, 8500, 8513, 8516, 8517, 8518, 8521, 8522, 8523, 8524, 8525, 8528, 8533, 8536, 8537, 8548, 8551, 8559, 8561, 8563, 8566, 8574, 1008, 1107, 1110, 1115, 1117, 1129, 1146, 1148, 3025, 3031, 8010, 1114, 3223, 8016, 3039, 3071, 3077, 3079, 3083, 8024, 8026, 8069, 8078, 8079, 8086, 8109, 8111, 8117, 8136, 8141, 8143, 8144, 8152, 8161, 8164, 8169, 8170, 8175, 8180, 8181, 8183, 8184, 8187, 8193, 8195, 8199, 8212, 20004, 8226, 8229, 8231, 8236, 8241, 8249, 8252, 8262, 8267, 8269, 8274, 8285, 8286, 8287, 8289, 8293, 8295, 8297, 8298, 8303, 8304, 8305, 8308, 8309, 8321, 8330, 8335, 8351, 8354, 8355, 8357, 8358, 8359, 8361, 8362, 8367, 8380, 8381, 8386, 8391, 8589, 8639, 8188, 8378, 8631, 8641, 8480, 8263, 8545, 8617, 8348, 8597, 8638, 8644, 8635, 8440, 8519, 8616, 8245, 8633, 3333, 8130, 8609, 8106, 8625, 8650, 8068, 8089, 8336, 8479, 8643, 1144, 1134, 8065, 8390, 8461, 8116, 8619, 8648, 8322, 8526, 8218, 8406, 8090, 8365, 8162, 8366, 8473, 8271, 8601, 8239, 8647, 8476, 8008, 3094, 8653, 8343, 8471, 8048, 8139, 8234, 3068, 8542, 8652, 8628, 8353, 8446, 8266, 8291, 8385, 8507, 8656, 8064, 8259, 8194, 8178, 8659, 8660, 8661, 8662, 8663, 8654, 3052, 8655, 8232, 3070, 8203, 8411, 3032, 3035, 8394, 8395, 8400, 8401, 8407, 8414, 8416, 8417, 8420, 8421, 8429, 8432, 8434, 8435, 8436, 8438, 8442, 8443, 8463, 8466, 8468, 8470, 8474, 8484, 8485, 8486, 8488, 8496, 8498, 8501, 8502, 8511, 8515, 8520, 8527, 8529, 8530, 8532, 8539, 8546, 8547, 8550, 8554, 8556, 8557, 8558, 8562, 8564, 8568, 8571, 8572, 8575, 8578, 8581, 8582, 8583, 8584, 8585, 8587, 8115, 8590, 8591, 8592, 8593, 8594, 8596, 8599, 8600, 8602, 8604, 8605, 8606, 8607, 8608, 8611, 8612, 8614, 8615, 8620, 8622, 8623, 8624, 8627, 8629, 8630, 8632, 8634, 8642, 1141, 3037, 3063, 8070, 8112, 8131, 8137, 8168, 8272, 8273, 8310, 8318, 8339, 8349, 8387, 8408, 8412, 8413, 8478, 8540, 8544, 8549, 8645, 8651, 8657, 8658, 8664, 8665, 8666, 8668, 8669, 1006, 2001, 3001, 4001, 5001, 6001, 7001];
const MOUNT_STAR_LEVELS = { 8334: 5 };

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

function seedHero(dataDir, userId, job) {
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
    gameState.mountAvatars = MOUNT_TEMPLATE_IDS.map((mountTempId, index) => ({
      id: index + 1, mountTempId, starLevel: MOUNT_STAR_LEVELS[mountTempId] || 0, isExist: true,
    }));
    gameState.skillTree = Object.fromEntries(
      (SKILL_TREE_MAX_BY_JOB[job] || []).map((templateId, index) => [String(index), templateId]));
    // Two Lancer stacks (DefaultSkill 10, HighSkill 11) and two Angel
    // stacks (DefaultSkill 70, HighSkill 71 Restoration): 4 troop turns
    // per round, so a SkillRandom-50 HighSkill cannot hide for long.
    gameState.armyPawns = [
      { site: 1, templateId: 10101, count: 100 },
      { site: 2, templateId: 10101, count: 100 },
      { site: 3, templateId: 10701, count: 100 },
      { site: 4, templateId: 10701, count: 100 },
    ];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(job, JSON.stringify(gameState), userId);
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
    console.error(`[troop-highskill] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

// Fight Demonic Region 5301 node 530102 (Baroque, FixX 931 / FixY 410).
async function fightBaroque(client, userId) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 5301, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 5301, paraBool1: false });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 5301, armyId: userId, routes: [{ x: 931, y: 410 }], gridStr: '' });
  // Arrival is distance-checked against the synced position; retry the
  // arrive packet until BattlePrepare (157) shows up.
  const arriveDeadline = Date.now() + 60000;
  while (Date.now() < arriveDeadline
    && !client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 530102 });
    await sleep(2000);
    if (client.received.slice(before).some((p) => p.code === 157)) break;
  }
  await client.waitFor('battle prepare 157 node 530102', (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const heroId = Number(hero && hero.livingId);
  const allyTroops = (prepare.soldiers || []).filter((entry) => Number(entry.side) === 1);
  const enemyHeros = (prepare.heros || []).filter((entry) => Number(entry.side) === 2);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const nukeSkillId = skillIds.reduce((best, id) => (
    (skillDamage.get(id) || 0) > (skillDamage.get(best) || 0) ? id : best
  ), skillIds[0] || 0);
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);

  let spamIndex = 0;
  const spam = setInterval(() => {
    try {
      const tick = spamIndex++;
      const skillId = (tick % 5 === 4 ? nukeSkillId : skillIds[0]) || 0;
      if (skillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId });
    } catch {}
  }, 700);
  let result = null;
  try {
    await client.waitFor('battle finish 154', (pk) => pk.slice(before).some((p) => p.code === 154), 240000);
    const over = gameProto.battle.PrepareOverMsg.decode(client.findSince(before, 154).body);
    const calcTypes = (over.prepareOverLivings || []).map((entry) => Number(entry.calcType));
    result = { victory: calcTypes.includes(3), calcTypes };
  } finally { clearInterval(spam); }

  const orders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  return { prepare, heroId, allyTroops, enemyHeros, skillIds, orders, result };
}

test('Troop HighSkill: allied Lancers use Enhanced Attack 11 and Angels heal with Restoration 71 (Demonic Region 5301 node 530102)', { timeout: 300_000 }, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'troop-highskill');
  const login = await registerAndLogin(baseUrl, `ths-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  seedHero(dataDir, userId, 2);
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');

  const client = new Client('troop-highskill', port);
  await client.connect(userId);
  try {
    const { prepare, heroId, allyTroops, enemyHeros, orders, result } = await fightBaroque(client, userId);
    const troopByLivingId = new Map(allyTroops.map((s) => [Number(s.livingId), Number(s.tempId)]));
    const baroqueId = enemyHeros.length ? Number(enemyHeros[0].livingId) : 0;
    const allyLivingIds = new Set([heroId, ...allyTroops.map((s) => Number(s.livingId))]);

    // The payload must carry the HighSkill next to the DefaultSkill, so the
    // client can name the skill the troop casts.
    const payloadSkills = allyTroops.map((s) => ({
      tempId: Number(s.tempId), skillId: (s.skillId || []).map(Number),
    }));
    console.error(`[troop-highskill] PAYLOAD ${JSON.stringify(payloadSkills)}`);

    const troopOrders = orders.filter((o) => troopByLivingId.has(Number(o.livingId)));
    const bySkill = new Map();
    for (const order of troopOrders) {
      const entry = bySkill.get(Number(order.orderId)) || { orders: 0, damages: 0, heals: 0 };
      entry.orders += 1;
      for (const d of order.damages || []) {
        if (Number(d.damageValue) > 0) entry.damages += 1;
        if (Number(d.damageValue) < 0) entry.heals += 1;
      }
      bySkill.set(Number(order.orderId), entry);
    }
    const skillUse = Object.fromEntries([...bySkill.entries()].sort((a, b) => a[0] - b[0]));
    console.error(`[troop-highskill] TROOP-SKILL-USE ${JSON.stringify({ orders: orders.length, troopOrders: troopOrders.length, skillUse, victory: result && result.victory })}`);

    const lancerOrders = troopOrders.filter((o) => troopByLivingId.get(Number(o.livingId)) === 10101);
    const angelOrders = troopOrders.filter((o) => troopByLivingId.get(Number(o.livingId)) === 10701);
    const lancerHigh = lancerOrders.filter((o) => Number(o.orderId) === 11);
    const angelHigh = angelOrders.filter((o) => Number(o.orderId) === 71);
    console.error(`[troop-highskill] COUNTS ${JSON.stringify({
      lancerOrders: lancerOrders.length, lancerHigh11: lancerHigh.length,
      angelOrders: angelOrders.length, angelHigh71: angelHigh.length,
    })}`);

    assert.ok(result && result.victory, 'the fight is won');
    assert.ok(troopOrders.length >= 10, `troops must act (only ${troopOrders.length} troop orders)`);
    // (1) The payload lists the HighSkill for each troop stack.
    for (const entry of payloadSkills) {
      const expected = entry.tempId === 10101 ? 11 : entry.tempId === 10701 ? 71 : 0;
      assert.ok(entry.skillId.includes(expected),
        `troop ${entry.tempId} payload must list HighSkill ${expected} (has ${entry.skillId.join(',')})`);
    }
    // (2) Lancers use Enhanced Attack 11 (200% PDMG + DMG Dealt -25%).
    assert.ok(lancerHigh.length >= 1,
      `Lancers must cast Enhanced Attack 11 (cast ${lancerHigh.length} times in ${lancerOrders.length} Lancer turns)`);
    // The 11 debuff must land on the enemy (Baroque), never on the caster.
    const debuff11 = lancerHigh.flatMap((o) => (o.buffers || [])
      .filter((b) => Number(b.templateId) === 11)
      .map((b) => ({ targetId: Number(b.targetId), sourceId: Number(b.sourceId) })));
    assert.ok(debuff11.length >= 1, 'Enhanced Attack 11 must apply its buffer');
    assert.ok(debuff11.every((b) => b.targetId === baroqueId),
      `buffer 11 must target Baroque (${baroqueId}), got ${JSON.stringify(debuff11)}`);
    // (3) Angels heal with Restoration 71 (100% MDMG to the lowest-HP% ally).
    assert.ok(angelHigh.length >= 1,
      `Angels must cast Restoration 71 (cast ${angelHigh.length} times in ${angelOrders.length} Angel turns)`);
    const angelHeals = angelHigh.flatMap((o) => (o.damages || [])
      .filter((d) => Number(d.damageValue) < 0)
      .map((d) => ({ targetId: Number(d.livingId), healed: -Number(d.damageValue) })));
    assert.ok(angelHeals.length >= 1,
      `Restoration 71 must restore HP (heal results: ${JSON.stringify(angelHeals)})`);
    assert.ok(angelHeals.every((h) => allyLivingIds.has(h.targetId)),
      `Restoration 71 must heal an ally, got ${JSON.stringify(angelHeals)}`);
    // A heal order must never deal damage to anyone.
    assert.ok(angelHigh.every((o) => (o.damages || []).every((d) => Number(d.damageValue) <= 0)),
      'Restoration 71 orders must not deal damage');
    // The 71 buff (DMG Received -15%) must land on the healed ally.
    const buff71 = angelHigh.flatMap((o) => (o.buffers || [])
      .filter((b) => Number(b.templateId) === 71)
      .map((b) => ({ targetId: Number(b.targetId), sourceId: Number(b.sourceId) })));
    assert.ok(buff71.length >= 1, 'Restoration 71 must apply its buffer');
    assert.ok(buff71.every((b) => allyLivingIds.has(b.targetId)),
      `buffer 71 must target a healed ally, got ${JSON.stringify(buff71)}`);
    // (4) No troop HighSkill ever fires against the wrong side.
    for (const order of troopOrders) {
      if (!HIGH_SKILL_IDS.includes(Number(order.orderId))) continue;
      for (const d of order.damages || []) {
        if (Number(order.orderId) === 71 || Number(order.orderId) === 96) {
          assert.ok(Number(d.damageValue) <= 0, 'heal HighSkills must not damage');
        }
      }
    }
  } finally {
    client.disconnect();
  }
});
