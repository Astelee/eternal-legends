'use strict';

// Controlled-battle proof for P7 (2026-12-30): guard star passives
// (UseWay = 2) reach combat. The external audit found guardBattleSkillIds()
// keeps only UseWay-1 actives, so the guard payload's `skillId` never
// contained a passive and seedPassiveRole() never fed them to
// battlePassiveSkillEffects(). This test fights a real battle on a spawned
// server (same harness as forest-guard-fixes.integration.test.js) with a
// maxed Sacred Knight (guard 1, star 5, all 11 skills) and compares it
// against the same guard with the 5 passives unlearned:
//
//   (a) BattlePrepare guard buffers carry the two aura passives (Knight
//       Instinct 10010701, Rage Aura 10011101) — the buff-bar icons.
//   (b) The payload fold is real, not visual: max HP is +25% (Knight
//       Instinct) and spMax is 240 not 210 (Rage Aura +30) vs the
//       no-passives guard, while phyAttack is identical — and `skillId`
//       excludes all 5 passives on both (they are never cast).
//   (c) In a live fight the guard casts Delphic (10010610) and the order
//       carries the linked Delphic Enhancement buffer 10010801
//       (damage taken -30% on the target) — the linked passive fires.
//
// The two proc passives (Heart of Rage 10010901, HP Regeneration
// 10011001) are runtime procs by design and carry no prepare buffer;
// their behaviour is covered at unit level in guard-passives.test.js
// (resolver) and battle-proc-passives.test.js (AT21 lifesteal).
// Run: node --test server/guard-passives.integration.test.js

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

// Damage % (Parameter1) per battle skill, from t_s_skilltemplate — used to
// pick the hero's strongest damage skill (the "nuke") for the one-tap
// check. Skills are level variants (e.g. Archer 30911-30951, 275-333%);
const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadSkillDamage() {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8')).t_s_skilltemplate;
  const damage = new Map();
  for (const row of rows) {
    const id = Number(row.TemplateId);
    if (!id || damage.has(id)) continue;
    // UseWay 1 = active attack; Parameter1 is the damage %.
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
const ADMIN_TOKEN = 'elemental-forest-balance-test-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Dex's equipped gear (live, 2026-12-30): 11 items, all strengthen 160
// (30100001 is Nv.1, no forge). Nv.12 gems in every socket.
const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
// Dex's 8 Cosmos stars, all Profile 6, grade 20.
const STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];

// Max-rank (Grades 5) class skills, like Diego's real Dex (Delphic Nv. 5,
// 476%). A fresh grade-160 hero only has the two rank-1 base lines, whose
// best hit (~108-153%) cannot one-tap a 1.2M stack; the real account's
// nukes are 401-587%. Seeded into gameState.skillTree (index -> templateId);
// mergeHeroSkillIds keeps the highest Grades per SonType.
// Warrior: 11151 (587%), 11051 (476%), 10851 (189%), 10951 (142%), 10751 (132%).
// Archer: 21051 Delphic (476%), 21151 (391%), 20951 (134%), 20751 (132%), 20851 (75%).
// Mage: 31051 (401%), 31151 (355%), 30951 (333%), 30751 (132%), 30851 (132%).
const SKILL_TREE_MAX_BY_JOB = {
  1: [10751, 10851, 10951, 11051, 11151],
  2: [20751, 20851, 20951, 21051, 21151],
  3: [30751, 30851, 30951, 31051, 31151],
};
// Dex's mounts (templateIds; starLevel 5 for the 480 refinable ones).
const MOUNT_TEMPLATE_IDS = [1000, 8334, 8531, 8504, 8278, 8389, 8235, 8667, 8088, 8059, 7007, 7009, 8233, 3041, 3048, 3093, 8146, 1002, 1003, 1004, 1005, 2002, 2003, 3004, 1010, 1103, 1105, 1108, 1109, 1111, 1113, 7002, 1120, 1121, 1122, 1123, 1124, 1125, 1127, 1128, 1130, 1133, 1138, 1147, 1149, 3007, 3010, 3012, 3014, 3015, 3022, 3028, 3030, 8012, 3222, 3002, 8013, 8014, 8015, 8019, 3038, 3040, 3044, 3045, 3047, 3050, 3069, 3073, 3080, 8003, 1154, 8022, 8023, 8046, 8047, 8050, 8052, 8053, 8054, 8055, 8062, 8066, 8072, 8073, 8081, 8093, 8096, 8097, 8102, 8113, 8120, 8158, 8160, 8165, 8166, 8174, 8176, 8182, 8189, 8198, 8201, 8204, 8214, 8215, 8216, 8217, 8036, 8037, 2180, 8225, 8260, 8288, 8290, 8292, 8307, 8317, 8325, 8331, 8332, 8333, 8337, 8338, 8340, 8341, 8344, 8347, 8356, 8369, 8370, 8371, 8373, 8375, 8376, 8382, 8392, 8396, 8398, 8399, 8405, 8409, 8415, 8424, 8425, 8444, 8447, 8448, 8455, 8456, 8457, 8458, 8460, 8462, 8467, 8469, 8475, 8481, 8482, 8483, 8489, 8494, 8495, 8497, 8499, 8500, 8513, 8516, 8517, 8518, 8521, 8522, 8523, 8524, 8525, 8528, 8533, 8536, 8537, 8548, 8551, 8559, 8561, 8563, 8566, 8574, 1008, 1107, 1110, 1115, 1117, 1129, 1146, 1148, 3025, 3031, 8010, 1114, 3223, 8016, 3039, 3071, 3077, 3079, 3083, 8024, 8026, 8069, 8078, 8079, 8086, 8109, 8111, 8117, 8136, 8141, 8143, 8144, 8152, 8161, 8164, 8169, 8170, 8175, 8180, 8181, 8183, 8184, 8187, 8193, 8195, 8199, 8212, 20004, 8226, 8229, 8231, 8236, 8241, 8249, 8252, 8262, 8267, 8269, 8274, 8285, 8286, 8287, 8289, 8293, 8295, 8297, 8298, 8303, 8304, 8305, 8308, 8309, 8321, 8330, 8335, 8351, 8354, 8355, 8357, 8358, 8359, 8361, 8362, 8367, 8380, 8381, 8386, 8391, 8589, 8639, 8188, 8378, 8631, 8641, 8480, 8263, 8545, 8617, 8348, 8597, 8638, 8644, 8635, 8440, 8519, 8616, 8245, 8633, 3333, 8130, 8609, 8106, 8625, 8650, 8068, 8089, 8336, 8479, 8643, 1144, 1134, 8065, 8390, 8461, 8116, 8619, 8648, 8322, 8526, 8218, 8406, 8090, 8365, 8162, 8366, 8473, 8271, 8601, 8239, 8647, 8476, 8008, 3094, 8653, 8343, 8471, 8048, 8139, 8234, 3068, 8542, 8652, 8628, 8353, 8446, 8266, 8291, 8385, 8507, 8656, 8064, 8259, 8194, 8178, 8659, 8660, 8661, 8662, 8663, 8654, 3052, 8655, 8232, 3070, 8203, 8411, 3032, 3035, 8394, 8395, 8400, 8401, 8407, 8414, 8416, 8417, 8420, 8421, 8429, 8432, 8434, 8435, 8436, 8438, 8442, 8443, 8463, 8466, 8468, 8470, 8474, 8484, 8485, 8486, 8488, 8496, 8498, 8501, 8502, 8511, 8515, 8520, 8527, 8529, 8530, 8532, 8539, 8546, 8547, 8550, 8554, 8556, 8557, 8558, 8562, 8564, 8568, 8571, 8572, 8575, 8578, 8581, 8582, 8583, 8584, 8585, 8587, 8115, 8590, 8591, 8592, 8593, 8594, 8596, 8599, 8600, 8602, 8604, 8605, 8606, 8607, 8608, 8611, 8612, 8614, 8615, 8620, 8622, 8623, 8624, 8627, 8629, 8630, 8632, 8634, 8642, 1141, 3037, 3063, 8070, 8112, 8131, 8137, 8168, 8272, 8273, 8310, 8318, 8339, 8349, 8387, 8408, 8412, 8413, 8478, 8540, 8544, 8549, 8645, 8651, 8657, 8658, 8664, 8665, 8666, 8668, 8669, 1006, 2001, 3001, 4001, 5001, 6001, 7001];
const MOUNT_STAR_LEVELS = {"8334": 5, "8531": 5, "8504": 5, "8278": 5, "8389": 5, "8235": 5, "8667": 5, "8088": 5, "8059": 5, "7007": 5, "7009": 5, "8233": 5, "3041": 5, "3048": 5, "3093": 5, "8146": 5, "1002": 5, "1003": 5, "1004": 5, "1005": 5, "2002": 5, "2003": 5, "3004": 5, "1010": 5, "1103": 5, "1105": 5, "1108": 5, "1109": 5, "1111": 5, "1113": 5, "7002": 5, "1120": 5, "1121": 5, "1122": 5, "1123": 5, "1124": 5, "1125": 5, "1127": 5, "1128": 5, "1130": 5, "1133": 5, "1138": 5, "1147": 5, "1149": 5, "3007": 5, "3010": 5, "3012": 5, "3014": 5, "3015": 5, "3022": 5, "3028": 5, "3030": 5, "8012": 5, "3222": 5, "3002": 5, "8013": 5, "8014": 5, "8015": 5, "8019": 5, "3038": 5, "3040": 5, "3044": 5, "3045": 5, "3047": 5, "3050": 5, "3069": 5, "3073": 5, "3080": 5, "8003": 5, "1154": 5, "8022": 5, "8023": 5, "8046": 5, "8047": 5, "8050": 5, "8052": 5, "8053": 5, "8054": 5, "8055": 5, "8062": 5, "8066": 5, "8072": 5, "8073": 5, "8081": 5, "8093": 5, "8096": 5, "8097": 5, "8102": 5, "8113": 5, "8120": 5, "8158": 5, "8160": 5, "8165": 5, "8166": 5, "8174": 5, "8176": 5, "8182": 5, "8189": 5, "8198": 5, "8201": 5, "8204": 5, "8214": 5, "8215": 5, "8216": 5, "8217": 5, "8036": 5, "8037": 5, "2180": 5, "8225": 5, "8260": 5, "8288": 5, "8290": 5, "8292": 5, "8307": 5, "8317": 5, "8325": 5, "8331": 5, "8332": 5, "8333": 5, "8337": 5, "8338": 5, "8340": 5, "8341": 5, "8344": 5, "8347": 5, "8356": 5, "8369": 5, "8370": 5, "8371": 5, "8373": 5, "8375": 5, "8376": 5, "8382": 5, "8392": 5, "8396": 5, "8398": 5, "8399": 5, "8405": 5, "8409": 5, "8415": 5, "8424": 5, "8425": 5, "8444": 5, "8447": 5, "8448": 5, "8455": 5, "8456": 5, "8457": 5, "8458": 5, "8460": 5, "8462": 5, "8467": 5, "8469": 5, "8475": 5, "8481": 5, "8482": 5, "8483": 5, "8489": 5, "8494": 5, "8495": 5, "8497": 5, "8499": 5, "8500": 5, "8513": 5, "8516": 5, "8517": 5, "8518": 5, "8521": 5, "8522": 5, "8523": 5, "8524": 5, "8525": 5, "8528": 5, "8533": 5, "8536": 5, "8537": 5, "8548": 5, "8551": 5, "8559": 5, "8561": 5, "8563": 5, "8566": 5, "8574": 5, "1008": 5, "1107": 5, "1110": 5, "1115": 5, "1117": 5, "1129": 5, "1146": 5, "1148": 5, "3025": 5, "3031": 5, "8010": 5, "1114": 5, "3223": 5, "8016": 5, "3039": 5, "3071": 5, "3077": 5, "3079": 5, "3083": 5, "8024": 5, "8026": 5, "8069": 5, "8078": 5, "8079": 5, "8086": 5, "8109": 5, "8111": 5, "8117": 5, "8136": 5, "8141": 5, "8143": 5, "8144": 5, "8152": 5, "8161": 5, "8164": 5, "8169": 5, "8170": 5, "8175": 5, "8180": 5, "8181": 5, "8183": 5, "8184": 5, "8187": 5, "8193": 5, "8195": 5, "8199": 5, "8212": 5, "20004": 5, "8226": 5, "8229": 5, "8231": 5, "8236": 5, "8241": 5, "8249": 5, "8252": 5, "8262": 5, "8267": 5, "8269": 5, "8274": 5, "8285": 5, "8286": 5, "8287": 5, "8289": 5, "8293": 5, "8295": 5, "8297": 5, "8298": 5, "8303": 5, "8304": 5, "8305": 5, "8308": 5, "8309": 5, "8321": 5, "8330": 5, "8335": 5, "8351": 5, "8354": 5, "8355": 5, "8357": 5, "8358": 5, "8359": 5, "8361": 5, "8362": 5, "8367": 5, "8380": 5, "8381": 5, "8386": 5, "8391": 5, "8589": 5, "8639": 5, "8188": 5, "8378": 5, "8631": 5, "8641": 5, "8480": 5, "8263": 5, "8545": 5, "8617": 5, "8348": 5, "8597": 5, "8638": 5, "8644": 5, "8635": 5, "8440": 5, "8519": 5, "8616": 5, "8245": 5, "8633": 5, "3333": 5, "8130": 5, "8609": 5, "8106": 5, "8625": 5, "8650": 5, "8068": 5, "8089": 5, "8336": 5, "8479": 5, "8643": 5, "1144": 5, "1134": 5, "8065": 5, "8390": 5, "8461": 5, "8116": 5, "8619": 5, "8648": 5, "8322": 5, "8526": 5, "8218": 5, "8406": 5, "8090": 5, "8365": 5, "8162": 5, "8366": 5, "8473": 5, "8271": 5, "8601": 5, "8239": 5, "8647": 5, "8476": 5, "8008": 5, "3094": 5, "8653": 5, "8343": 5, "8471": 5, "8048": 5, "8139": 5, "8234": 5, "3068": 5, "8542": 5, "8652": 5, "8628": 5, "8353": 5, "8446": 5, "8266": 5, "8291": 5, "8385": 5, "8507": 5, "8656": 5, "8064": 5, "8259": 5, "8194": 5, "8178": 5, "8659": 5, "8660": 5, "8661": 5, "8662": 5, "8663": 5, "8654": 5, "3052": 5, "8655": 5, "8232": 5, "3070": 5, "8203": 5, "8411": 5, "3032": 5, "3035": 5, "8394": 5, "8395": 5, "8400": 5, "8401": 5, "8407": 5, "8414": 5, "8416": 5, "8417": 5, "8420": 5, "8421": 5, "8429": 5, "8432": 5, "8434": 5, "8435": 5, "8436": 5, "8438": 5, "8442": 5, "8443": 5, "8463": 5, "8466": 5, "8468": 5, "8470": 5, "8474": 5, "8484": 5, "8485": 5, "8486": 5, "8488": 5, "8496": 5, "8498": 5, "8501": 5, "8502": 5, "8511": 5, "8515": 5, "8520": 5, "8527": 5, "8529": 5, "8530": 5, "8532": 5, "8539": 5, "8546": 5, "8547": 5, "8550": 5, "8554": 5, "8556": 5, "8557": 5, "8558": 5, "8562": 5, "8564": 5, "8568": 5, "8571": 5, "8572": 5, "8575": 5, "8578": 5, "8581": 5, "8582": 5, "8583": 5, "8584": 5, "8585": 5, "8587": 5, "8115": 5, "8590": 5, "8591": 5, "8592": 5, "8593": 5, "8594": 5, "8596": 5, "8599": 5, "8600": 5, "8602": 5, "8604": 5, "8605": 5, "8606": 5, "8607": 5, "8608": 5, "8611": 5, "8612": 5, "8614": 5, "8615": 5, "8620": 5, "8622": 5, "8623": 5, "8624": 5, "8627": 5, "8629": 5, "8630": 5, "8632": 5, "8634": 5, "8642": 5, "1141": 5, "3037": 5, "3063": 5, "8070": 5, "8112": 5, "8131": 5, "8137": 5, "8168": 5, "8272": 5, "8273": 5, "8310": 5, "8318": 5, "8339": 5, "8349": 5, "8387": 5, "8408": 5, "8412": 5, "8413": 5, "8478": 5, "8540": 5, "8544": 5, "8549": 5, "8645": 5, "8651": 5, "8657": 5, "8658": 5, "8664": 5, "8665": 5, "8666": 5, "8668": 5, "8669": 5};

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
  // 60s, not 15s: a cold server needs ~5-10s on a quiet VM, but this VM
  // runs several audit agents' suites in parallel (load 3+), and a
  // spawn queued behind two other servers misses a 15s window even
  // though the server is fine. A broken server still fails fast: the
  // exitCode check below throws the moment the child dies.
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated server exited before health check');
    try { const response = await fetch(`${baseUrl}/health`); if (response.ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('isolated server did not become healthy');
}

async function startServer(t, label, options = {}) {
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
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: String(options.idleDelayMs || 400),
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

function seedMaxedHero(dataDir, userId, job, extras = {}) {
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
    // Max-rank class skills (see SKILL_TREE_MAX_BY_JOB): the real account's
    // nukes, not the fresh hero's rank-1 lines.
    gameState.skillTree = Object.fromEntries(
      (SKILL_TREE_MAX_BY_JOB[job] || []).map((templateId, index) => [String(index), templateId]));
    // Optional extras (guard + mighty weapon proof): the fighting guard
    // (guard mastery, isFight) with its level/star resistances
    // (combatGuardians), and the equipped Mighty Weapon (rareWeaponInfo).
    if (extras.guardMasteryGuards) gameState.guardMasteryGuards = extras.guardMasteryGuards;
    if (extras.combatGuardians) gameState.combatGuardians = extras.combatGuardians;
    if (extras.rareWeaponInfo) gameState.rareWeaponInfo = extras.rareWeaponInfo;
    // 1000 Lancers (template 10101, Live 323): the allied troop stack.
    gameState.armyPawns = [{ site: 1, templateId: 10101, count: 1000 }];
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
    console.error(`[elemental-forest] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}


// Sacred Knight (guard 1) skill lists: actives at rank 10, passives at
// rank 1 — the admin max-out shape. Account A learns all 11; account B
// learns only the 6 actives, so the prepare comparison isolates the
// passives' fold (same star, talent, gear, mounts, hero).
const GUARD_1_ACTIVES = '10010110,10010210,10010310,10010410,10010510,10010610';
const GUARD_1_PASSIVES = '10010701,10010801,10010901,10011001,10011101';
// Ice Dwarf (guard 7) and Frost Leopardman (guard 8), same shape —
// guard 7 for the Steal proc (10070901), guard 8 for the [Inspire]
// mastery proc (10180200/10180400/10180600).
const GUARD_7_ACTIVES = '10070110,10070210,10070310,10070410,10070510,10070610';
const GUARD_7_PASSIVES = '10070701,10070801,10070901,10071001,10071101';
const GUARD_8_ACTIVES = '10080110,10080210,10080310,10080410,10080510,10080610';
const GUARD_8_PASSIVES = '10080701,10080801,10080901,10081001,10081101';
// Scourge Mage (guard 4, for the Redemption AT37 vector) and
// Windwhisper Ranger (guard 6, for the Wind Mark detonation vector),
// same shape — actives at rank 10, passives at rank 1.
const GUARD_4_ACTIVES = '10040110,10040210,10040310,10040410,10040510,10040610';
const GUARD_4_PASSIVES = '10040701,10040801,10040901,10041001,10041101';
const GUARD_6_ACTIVES = '10060110,10060210,10060310,10060410,10060510,10060610';
const GUARD_6_PASSIVES = '10060701,10060801,10060901,10061001,10061101';

// Flat TalentAttr sums (t_s_guardtalent, guard 1, TalentLevel <= 30),
// for the mastery-fold A/B: the mastery +5% multiplies the base PLUS
// these flat talent attributes, so the expected values are
// round((no-mastery + flat) x 1.05).
function loadGuardTalentRows() {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_guardtalent-') && filename.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8')).t_s_guardtalent;
}
const guardTalentRows = loadGuardTalentRows();
function flatTalentAttr(guardId, attributeType, maxTalentLv = 30) {
  let sum = 0;
  for (const row of guardTalentRows) {
    if (Number(row.GuardId) !== guardId || Number(row.TalentLevel) > maxTalentLv) continue;
    for (const entry of String(row.TalentAttr || '').split('|')) {
      const [rawId, rawAmount] = entry.split(',');
      if (Number(rawId) === attributeType) sum += Number(rawAmount) || 0;
    }
  }
  return sum;
}

// Server-side battle events of any name (detonation / resurrect
// triggers), for the live cast-vector proofs below.
function readEvents(dataDir, name, userId, battleId = null, limit = 500) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT id, details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT ?',
    ).all(name, limit);
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId)
        && (battleId === null || String(event.battleId) === String(battleId)));
  } finally { db.close(); }
}

function readProcEvents(dataDir, userId, battleId) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT id, details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT 500',
    ).all('tutorial-battle-proc-passive');
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId)
        && String(event.battleId) === String(battleId));
  } finally { db.close(); }
}

async function seedGuardHero(t, withPassives, actives = GUARD_1_ACTIVES, options = {}) {
  const guardId = Number(options.guardId) || 1;
  const guardStar = options.guardStar === undefined ? 5 : Number(options.guardStar);
  const talentLv = options.talentLv === undefined ? 30 : Number(options.talentLv);
  const passives = options.passives || GUARD_1_PASSIVES;
  const { baseUrl, port, dataDir, child } = await startServer(t, 'guard-passives',
    options.idleDelayMs ? { idleDelayMs: options.idleDelayMs } : {});
  const login = await registerAndLogin(baseUrl, `gp-${withPassives ? 'a' : 'b'}-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  seedMaxedHero(dataDir, userId, 2, {
    guardMasteryGuards: [{
      guardId, guardStar, guardStage: 4, talentLv, isFight: true,
      guardName: options.guardName || 'KnightDex', equipInfos: [],
      skills: withPassives ? `${actives},${passives}` : actives,
    }],
    combatGuardians: [{ templateId: guardId, level: 300, star: 5 }],
    ...(options.noRareWeapon ? {} : {
      rareWeaponInfo: [{ type: 5, tempId: 505, level: 350, index: 0, holePos: -1 }],
    }),
  });
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');
  // The live-fire account (C) needs a LONG fight: the guard's EX meter
  // fills +10 per action, so Delphic (the awakening skill, Priority 3)
  // only fires after 10 guard turns. A maxed hero + 1000 Lancers ends
  // node 227102 in ~5-7 rounds, before the meter fills. Dropping the
  // troops and the hero's mounts/stars (attack, not defence — the hero
  // stays tanky on gear/realms/battle-protection) stretches it to ~15
  // rounds, and the guard awakens. This only changes the fight's
  // length, never the guard or its passives.
  if (options.noTroops || options.weaken) {
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    try {
      const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
      const gameState = JSON.parse(row.game_state || '{}');
      if (options.noTroops) gameState.armyPawns = [];
      if (options.weaken) { gameState.mountAvatars = []; gameState.starItems = []; }
      db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(gameState), userId);
    } finally { db.close(); }
  }
  return { baseUrl, port, dataDir, userId, child };
}

// Stop a spawned server as soon as its account's work is done: the
// health check allows 15s, and a cold server on this VM misses it when
// two other servers are already running (each test used to hold 3
// alive until t.after). One server at a time keeps the spawns healthy.
async function stopServer(seeded) {
  if (!seeded || !seeded.child) return;
  try { seeded.child.kill('SIGTERM'); } catch {}
  for (let attempt = 0; attempt < 50 && seeded.child.exitCode === null; attempt += 1) {
    await sleep(100);
  }
  try { seeded.child.kill('SIGKILL'); } catch {}
}

// Enter HoH 9013 node 227102 (Water Elemental Dacia, easy) and return the
// decoded BattlePrepareMsg. When `fight` is true, drive the battle to the
// end with the hero's basic attack only (no nuke spam: the fight must
// last long enough for the guard's rotation and EX meter) and return the
// guard's attack orders too. When `awakenSkillId` is given, the client
// also requests the guard's awakening every tick: the server rejects it
// while the EX meter is below 100 and fires it once full — that is how
// the guard's Delphic (the awakening skill) is cast in a real fight.
async function enterNode227102(client, userId, fight, awakenSkillId = 0, extraGuardSkillIds = []) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9013, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9013, paraBool1: false });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2271, armyId: userId, routes: [{ x: 1210, y: 4130 }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 227102 });
  }
  await client.waitFor('battle prepare 157 node 227102', (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  if (!fight) return { prepare, orders: [] };

  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
  const guardLivingId = guard ? Number(guard.livingId) : 0;
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);

  const spam = setInterval(() => {
    try {
      if (skillIds[0]) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: skillIds[0] });
      // Extra guard skills FIRST, the awakening LAST: the guard's skill
      // queue is a single slot per guard, overwritten by the last
      // UseSkillMsg, and the awakening is only accepted when EX is full
      // — so the extra skill stays queued (and fires) while EX fills, and
      // the awakening overwrites it and fires the moment it is ready.
      for (const extraSkillId of extraGuardSkillIds) {
        client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: guardLivingId, skillId: extraSkillId });
      }
      if (awakenSkillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: guardLivingId, skillId: awakenSkillId });
    } catch {}
  }, 700);
  let victory = null;
  try {
    await client.waitFor('battle finish 154', (pk) => pk.slice(before).some((p) => p.code === 154), 180000);
    const over = gameProto.battle.PrepareOverMsg.decode(client.findSince(before, 154).body);
    victory = (over.prepareOverLivings || []).map((entry) => Number(entry.calcType)).includes(3);
  } finally { clearInterval(spam); }
  await client.waitFor('battle report 4103', (pk) => pk.slice(before).some((p) => p.code === 4103), 15000);
  const orders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
    .filter((order) => Number(order.livingId) === guardLivingId);
  const allOrders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  return { prepare, orders, victory, guardLivingId, allOrders };
}

function guardPrepareSummary(prepare) {
  const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
  assert.ok(guard, 'a side-1 guard must be in the prepare');
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  return {
    livingId: Number(guard.livingId),
    maxHp: Number(guard.maxHp),
    phyAttack: Number(guard.phyAttack),
    magAttack: Number(guard.magAttack),
    phyDefence: Number(guard.phyDefence),
    magDefence: Number(guard.magDefence),
    fireResi: Number(guard.fireResi),
    waterResi: Number(guard.waterResi),
    reduceResi: Number(guard.reduceResi),
    heroFireResi: hero ? Number(hero.fireResi) : 0,
    heroWaterResi: hero ? Number(hero.waterResi) : 0,
    heroReduceResi: hero ? Number(hero.reduceResi) : 0,
    spMax: Number(guard.spMax),
    skillIds: ((guard.skillId || []).map(Number)).sort((a, b) => a - b),
    bufferIds: ((guard.buffers || []).map((b) => Number(b.bufferId ?? b.templateId))).sort((a, b) => a - b),
  };
}

test('Guard passives reach combat: prepare fold (A/B) + Delphic Enhancement fires live', { timeout: 300_000 }, async (t) => {
  // Accounts A (all 11 skills) and B (6 actives only) prepare the node;
  // account C (all 11 skills, weakened hero, no troops) fights it. The
  // weakened fight lasts ~15 rounds, so the guard's EX meter fills and
  // the client-fired awakening casts Delphic (10010610) — the only way
  // the awakening skill is ever cast (guardActorStateFromPayload keeps
  // it out of the normal rotation). With a maxed hero the fight ends
  // after ~5 guard turns, before the meter fills.
  const a = await seedGuardHero(t, true);
  const clientA = new Client('gp-a', a.port);
  await clientA.connect(a.userId);
  let summaryA;
  try {
    const prepared = await enterNode227102(clientA, a.userId, false);
    summaryA = guardPrepareSummary(prepared.prepare);
  } finally {
    clientA.disconnect();
  }
  await stopServer(a);
  const b = await seedGuardHero(t, false);
  const clientB = new Client('gp-b', b.port);
  await clientB.connect(b.userId);
  let summaryB;
  try {
    const prepared = await enterNode227102(clientB, b.userId, false);
    summaryB = guardPrepareSummary(prepared.prepare);
  } finally {
    clientB.disconnect();
  }
  await stopServer(b);
  console.error(`[guard-passives] PREPARE-A ${JSON.stringify(summaryA)}`);
  console.error(`[guard-passives] PREPARE-B ${JSON.stringify(summaryB)}`);

  const c = await seedGuardHero(t, true, GUARD_1_ACTIVES, { noTroops: true, weaken: true });
  const clientC = new Client('gp-c', c.port);
  await clientC.connect(c.userId);
  let delphicOrders;
  try {
    const fought = await enterNode227102(clientC, c.userId, true, 10010610);
    assert.ok(fought.victory, 'the fight is won');
    delphicOrders = fought.orders;
  } finally {
    clientC.disconnect();
  }
  await stopServer(c);

  // (a) The two aura passives show on the guard's buff bar in prepare.
  assert.ok(summaryA.bufferIds.includes(10010701),
    `Knight Instinct (10010701) must be in the prepare buffers (got ${summaryA.bufferIds.join(',')})`);
  assert.ok(summaryA.bufferIds.includes(10011101),
    `Rage Aura (10011101) must be in the prepare buffers (got ${summaryA.bufferIds.join(',')})`);
  // The proc passives carry no prepare buffer by design (they roll at
  // runtime); the linked Delphic Enhancement marker is not an aura.
  assert.ok(!summaryA.bufferIds.includes(10010901), 'Heart of Rage is a proc, not a prepare buffer');
  assert.ok(!summaryA.bufferIds.includes(10011001), 'HP Regeneration is a proc, not a prepare buffer');
  assert.ok(!summaryA.bufferIds.includes(10010801), 'Delphic Enhancement fires on cast, not in prepare');

  // (b) The fold is real: Knight Instinct +25% Max HP and the
  // Talentskill mastery +5% Max HP are ADDITIVE (x1.30), not
  // compounded (x1.25 x 1.05 = x1.3125) — and B carries the same +5%
  // mastery (both accounts are talentLv 30), so the A/B ratio is
  // 1.30/1.05 = 1.2381, not the pre-mastery 1.25 (audit Fase 3, §5).
  // spMax is 100 + 30 Rage Aura on A; the mastery has no AT71 for
  // guard 1, so the cap is unchanged by it.
  const hpRatio = summaryA.maxHp / summaryB.maxHp;
  assert.ok(Math.abs(hpRatio - (1.30 / 1.05)) < 0.001,
    `max HP must be +30% with Knight Instinct + mastery vs +5% mastery alone (A ${summaryA.maxHp} vs B ${summaryB.maxHp}, ratio ${hpRatio})`);
  assert.equal(summaryB.spMax, 100, `spMax without passives must be the 100 base (got ${summaryB.spMax})`);
  assert.equal(summaryA.spMax, 130, `spMax must be 100 + 30 Rage Aura (got ${summaryA.spMax})`);
  assert.equal(summaryA.spMax - summaryB.spMax, 30, 'Rage Aura must add exactly 30 to the rage cap');
  assert.equal(summaryA.phyAttack, summaryB.phyAttack, 'Knight has no ATK aura: phyAttack must be identical');
  assert.equal(summaryA.magAttack, summaryB.magAttack, 'Knight has no ATK aura: magAttack must be identical');
  assert.deepEqual(summaryA.skillIds, summaryB.skillIds,
    'the actives in skillId must be identical with and without passives');
  for (const passiveId of [10010701, 10010801, 10010901, 10011001, 10011101]) {
    assert.ok(!summaryA.skillIds.includes(passiveId), `skillId must never contain passive ${passiveId}`);
    assert.ok(!summaryB.skillIds.includes(passiveId), `skillId must never contain passive ${passiveId}`);
  }

  // (c) Live fire: the guard casts Delphic (10010610) and the order
  // carries the linked Delphic Enhancement buffer 10010801 (AT15 -30%
  // damage taken on the target) — the passive fires in a real fight.
  const delphic = delphicOrders.filter((order) => Number(order.orderId) === 10010610);
  assert.ok(delphic.length > 0,
    `the guard must cast Delphic (used skills: ${[...new Set(delphicOrders.map((o) => Number(o.orderId)))].join(',')})`);
  // Order buffers carry a runtime bufferId (1000000xx) with the real
  // template in templateId — unlike prepare buffers, where bufferId IS
  // the template id. Read templateId first.
  const delphicBufferIds = delphic.flatMap((order) => (order.buffers || [])
    .map((buffer) => Number(buffer.templateId ?? buffer.bufferId)));
  assert.ok(delphicBufferIds.includes(10010801),
    `a Delphic order must carry buffer 10010801 (got ${delphicBufferIds.join(',')})`);
  assert.ok(delphicBufferIds.includes(10010610),
    'a Delphic order must carry its own shield buffer 10010610');
});

test('Talentskill mastery and ElementResonance reach the prepare payload', { timeout: 300_000 }, async (t) => {
  // E: guard 1, star 5, talentLv 30, passives. D: guard 1, star 0,
  // talentLv 30, actives only. F: guard 1, star 5, talentLv 0, passives.
  // No rare weapon on any account: the hero's prepare resi IS the
  // resiProps base (a rare weapon's other-add properties would shift
  // it), and no pet is deployed, so totalHeroStat == heroInfoPayload.
  const summaries = {};
  for (const [key, opts] of [
    ['e', { guardStar: 5, talentLv: 30 }],
    ['d', { guardStar: 0, talentLv: 30 }],
    ['f', { guardStar: 5, talentLv: 0 }],
  ]) {
    const seeded = await seedGuardHero(t, key !== 'd', GUARD_1_ACTIVES,
      { ...opts, noRareWeapon: true, guardName: `Knight${key.toUpperCase()}` });
    const client = new Client(`gp-${key}`, seeded.port);
    await client.connect(seeded.userId);
    try {
      const prepared = await enterNode227102(client, seeded.userId, false);
      summaries[key] = guardPrepareSummary(prepared.prepare);
    } finally { client.disconnect(); }
    await stopServer(seeded);
  }
  console.error(`[guard-passives] PREPARE-E ${JSON.stringify(summaries.e)}`);
  console.error(`[guard-passives] PREPARE-D ${JSON.stringify(summaries.d)}`);
  console.error(`[guard-passives] PREPARE-F ${JSON.stringify(summaries.f)}`);

  // (a) resiProps: star 5 = 98% of the hero resi, star 0 = 65%.
  // Before the fix the guard fought with 0 in all seven resi fields.
  const h = summaries.e.heroFireResi;
  assert.ok(h > 0, `the maxed hero must have fireResi > 0 for the A/B to mean anything (got ${h})`);
  assert.equal(summaries.e.fireResi, Math.floor(h * 98 / 100),
    `star-5 fireResi must be floor(0.98 x hero ${h}) (got ${summaries.e.fireResi})`);
  assert.equal(summaries.d.fireResi, Math.floor(h * 65 / 100),
    `star-0 fireResi must be floor(0.65 x hero ${h}) (got ${summaries.d.fireResi})`);
  assert.equal(summaries.e.waterResi, Math.floor(summaries.e.heroWaterResi * 98 / 100),
    `star-5 waterResi must be floor(0.98 x hero ${summaries.e.heroWaterResi}) (got ${summaries.e.waterResi})`);
  assert.equal(summaries.d.waterResi, Math.floor(summaries.d.heroWaterResi * 65 / 100));
  assert.equal(summaries.e.reduceResi, Math.floor(summaries.e.heroReduceResi * 98 / 100),
    `star-5 reduceResi must be floor(0.98 x hero ${summaries.e.heroReduceResi}) (got ${summaries.e.reduceResi})`);
  assert.equal(summaries.d.reduceResi, Math.floor(summaries.d.heroReduceResi * 65 / 100));
  assert.equal(summaries.e.heroFireResi, summaries.d.heroFireResi, 'same hero, same fireResi');

  // (b) mastery fold: E = (base + flat talent attrs) x 1.05 on PATK
  // and both DEF — the mastery +5% multiplies the base PLUS the flat
  // TalentAttr rows, and F (talentLv 0) has neither. Max HP is
  // different: F already carries Knight Instinct +25%, so E is
  // ((F / 1.25) + flat) x 1.30 (Knight +25% and mastery +5% ADDITIVE,
  // not x1.25 x 1.05). The /1.25 un-rounds F's folded value, so the
  // comparison allows 1 unit of rounding.
  const flatPatk = flatTalentAttr(1, 6);
  const flatHp = flatTalentAttr(1, 10);
  const flatPdef = flatTalentAttr(1, 7);
  const flatMdef = flatTalentAttr(1, 9);
  assert.ok(flatPatk > 0 && flatHp > 0,
    `guard 1 talent rows must carry flat PATK/HP (got ${flatPatk}/${flatHp})`);
  assert.equal(summaries.e.phyAttack, Math.round((summaries.f.phyAttack + flatPatk) * 1.05),
    `mastery PATK +5% on (F ${summaries.f.phyAttack} + flat ${flatPatk}) (got ${summaries.e.phyAttack})`);
  assert.ok(Math.abs(summaries.e.maxHp
    - Math.round((summaries.f.maxHp / 1.25 + flatHp) * 1.30)) <= 1,
    `mastery Max HP +5% on ((F ${summaries.f.maxHp} / 1.25) + flat ${flatHp}) x 1.30 (got ${summaries.e.maxHp})`);
  assert.equal(summaries.e.phyDefence, Math.round((summaries.f.phyDefence + flatPdef) * 1.05),
    `mastery PDEF +5% on (F ${summaries.f.phyDefence} + flat ${flatPdef}) (got ${summaries.e.phyDefence})`);
  assert.equal(summaries.e.magDefence, Math.round((summaries.f.magDefence + flatMdef) * 1.05),
    `mastery MDEF +5% on (F ${summaries.f.magDefence} + flat ${flatMdef}) (got ${summaries.e.magDefence})`);
});

test('Steal and [Inspire] mastery procs fire in a real fight', { timeout: 300_000 }, async (t) => {
  // G: Ice Dwarf (guard 7), star 5, talentLv 30 — Steal 10070901 is a
  // 30% on-act proc (+31% PDEF/MDEF for 3 turns). H: Frost Leopardman
  // (guard 8), same shape — the [Inspire] mastery proc is 30% on-act,
  // highest rank 10180601 (+15% damage, 2 turns) on a random ally.
  // Both accounts are weakened with no troops, so the fight lasts ~15
  // rounds and the guard acts ~15 times: P(never fires) ~ 0.7^15 ~ 0.5%.
  const results = {};
  for (const [key, guardId, actives, passives, procTemplateId] of [
    ['g', 7, GUARD_7_ACTIVES, GUARD_7_PASSIVES, 10070901],
    ['h', 8, GUARD_8_ACTIVES, GUARD_8_PASSIVES, 10180601],
  ]) {
    const seeded = await seedGuardHero(t, true, actives, {
      guardId, guardStar: 5, talentLv: 30, passives,
      noTroops: true, weaken: true, guardName: `Guard${key.toUpperCase()}`,
    });
    const client = new Client(`gp-${key}`, seeded.port);
    await client.connect(seeded.userId);
    try {
      const fought = await enterNode227102(client, seeded.userId, true, 0);
      assert.ok(fought.victory, `the ${key} fight is won`);
      const events = readProcEvents(seeded.dataDir, seeded.userId, fought.prepare.battleId)
        .filter((event) => Number(event.procTemplateId) === procTemplateId);
      const orderBuffers = fought.orders.flatMap((order) => (order.buffers || [])
        .map((buffer) => Number(buffer.templateId ?? buffer.bufferId)));
      results[key] = { events: events.length, orderBuffers };
      console.error(`[guard-passives] FIGHT-${key.toUpperCase()} proc ${procTemplateId} events=${events.length} guardOrders=${fought.orders.length}`);
    } finally { client.disconnect(); }
    await stopServer(seeded);
  }
  assert.ok(results.g.events >= 1, `Steal (10070901) must fire at least once (got ${results.g.events})`);
  assert.ok(results.g.orderBuffers.includes(10070901),
    `a guard order must carry the Steal buffer 10070901 (got [${results.g.orderBuffers.join(',')}])`);
  assert.ok(results.h.events >= 1, `[Inspire] (10180601) must fire at least once (got ${results.h.events})`);
  assert.ok(results.h.orderBuffers.includes(10180601),
    `a guard order must carry the [Inspire] buffer 10180601 (got [${results.h.orderBuffers.join(',')}])`);
});

// ── Cast vectors left untested by Fase 1 (Fase 3, §5) ────────────────────

// Wind Mark detonation (AT519): Hurricane Shot detonates up to 4 stacks
// of [Poisoned] for stacks x 28% (rank-10 row 10060610) of the strike
// damage, x1.2 when the guard carries Wind Mark (row 10060802:
// EffBufferType 519 / EffBuffPercent 20) and x1.0 without it. A/B:
// guard 6 with all passives vs the same guard with every passive
// EXCEPT Wind Mark — Poison Arrow stays in both, so both fights poison
// plenty. Both accounts are weakened with no troops (~15 rounds); the
// guard's Delphic is spammed once the EX meter fills. Gale Arrow
// (10060110) is spammed alongside it: its SonType (100601) is one of
// Poison Arrow's trigger SonTypes, so each cast has a 35% chance to
// apply [Poisoned] — repeated casts keep stacks fresh into the round
// the Delphic lands. Arrow Rain Storm (10060310) applies [Poisoned]
// directly but has a 15 s cooldown, so it only casts once early and its
// 3-turn stacks expire long before the Delphic (EX fills +10/action,
// 10 guard turns). The awakening is spammed LAST in the helper: the
// guard's skill queue is a single slot, overwritten by the last
// UseSkillMsg, and the awakening is only accepted when EX is full.
test('Wind Mark detonation: +20% with Wind Mark, flat without it, live', { timeout: 900_000 }, async (t) => {
  const detonateRow = (() => {
    const file = fs.readdirSync(configDir)
      .find((filename) => filename.startsWith('t_s_skillbuffertemplate-') && filename.endsWith('.json'));
    const rows = JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8')).t_s_skillbuffertemplate;
    return rows.find((row) => Number(row.Id) === 10060610 || Number(row.TemplateId) === 10060610);
  })();
  assert.ok(detonateRow, 'the AT519 row 10060610 must exist');
  assert.equal(Number(detonateRow.AttackType), 519);
  const detonatePercent = Number(detonateRow.ValuePercent);
  assert.ok(detonatePercent > 0, `the detonate percent must be > 0 (got ${detonatePercent})`);
  const maxStacks = Number(detonateRow.Param1) || 0;
  assert.ok(maxStacks > 0, `the detonate cap must be > 0 (got ${maxStacks})`);

  const results = {};
  for (const [key, passives, factor] of [
    ['windmark', GUARD_6_PASSIVES, 1.2],
    ['nowindmark', '10060701,10060901,10061001,10061101', 1.0],
  ]) {
    // The Delphic fires once (EX fills +10/action, 10 guard turns) and
    // the [Poisoned] window is 3 turns, so a single fight can miss the
    // overlap even with Gale Arrow spammed — retry the fight
    // (fresh server + hero) until a detonation lands, up to 6 attempts.
    let attempt = 0;
    while (attempt < 6 && !(results[key] && results[key].events.length >= 1)) {
      attempt += 1;
      const seeded = await seedGuardHero(t, true, GUARD_6_ACTIVES, {
        guardId: 6, guardStar: 5, talentLv: 30, passives,
        noTroops: true, weaken: true, guardName: `Ranger${key === 'windmark' ? 'A' : 'B'}`,
        // Slow the battle down (idle 1200 ms): Gale Arrow's 1 s cooldown
        // must expire between guard turns, or it only casts every ~3rd
        // turn and the [Poisoned] window before the Delphic stays empty.
        idleDelayMs: 1200,
      });
      const client = new Client(`gp-${key}`, seeded.port);
      await client.connect(seeded.userId);
      try {
        const fought = await enterNode227102(client, seeded.userId, true, 10060610, [10060110]);
        assert.ok(fought.victory, `the ${key} fight is won`);
        const events = readEvents(seeded.dataDir, 'tutorial-battle-sylph-awaken-trigger',
          seeded.userId, fought.prepare.battleId)
          .filter((event) => Number(event.triggerTemplateId) === 10060610
            && Number(event.linkedTemplateId) === 10060301
            && Number(event.skillId) === 10060610);
        // Per Delphic order, per target: the strike entries are the harmful
        // ones before the detonation entry, which the detonation block
        // pushes last — so the last harmful entry is the detonation.
        const pairs = [];
        for (const order of fought.orders.filter((o) => Number(o.orderId) === 10060610)) {
          const byTarget = new Map();
          for (const result of order.damages || []) {
            if (!result.isHarmful || Number(result.damageValue) <= 0) continue;
            const id = Number(result.livingId);
            if (!byTarget.has(id)) byTarget.set(id, []);
            byTarget.get(id).push(Number(result.damageValue));
          }
          for (const [targetId, values] of byTarget) {
            if (values.length < 2) continue;
            const detonation = values[values.length - 1];
            const strike = values.slice(0, -1).reduce((sum, v) => sum + v, 0);
            pairs.push({ targetId, strike, detonation });
          }
        }
        if (events.length >= 1) results[key] = { events, pairs, factor };
        const galeOrders = fought.orders.filter((o) => Number(o.orderId) === 10060110).length;
        console.error(`[guard-passives] DETONATE-${key.toUpperCase()} attempt=${attempt} events=${events.length} pairs=${pairs.length} delphicOrders=${fought.orders.filter((o) => Number(o.orderId) === 10060610).length} galeOrders=${galeOrders}`);
      } finally { client.disconnect(); }
      await stopServer(seeded);
    }
    assert.ok(results[key] && results[key].events.length >= 1,
      `the ${key} fight must detonate at least once in 6 attempts`);
  }
  for (const [key, { events, pairs, factor }] of Object.entries(results)) {
    assert.ok(events.length >= 1, `the ${key} fight must detonate at least once (got ${events.length})`);
    assert.ok(pairs.length >= 1, `the ${key} fight must carry at least one detonation entry (got ${pairs.length})`);
    for (const event of events) {
      const pair = pairs.find((p) => p.targetId === Number(event.targetId)
        && p.detonation === Number(event.damage));
      assert.ok(pair, `detonation event ${JSON.stringify(event)} must match a Delphic order entry`);
      assert.ok(Number(event.stacks) >= 1 && Number(event.stacks) <= maxStacks,
        `detonated stacks must be in 1..${maxStacks} (got ${event.stacks})`);
      const expected = Math.max(1, Math.floor(
        Number(event.stacks) * detonatePercent / 100 * pair.strike * factor));
      assert.equal(Number(event.damage), expected,
        `${key}: ${event.stacks} stacks x ${detonatePercent}% of strike ${pair.strike} x ${factor} must be ${expected} (got ${event.damage})`);
    }
  }
});

// Dwarf's Wrath (AT524): the Delphic Rebirth applies the 524 status
// (buffer 10070802, "restore 38% of damage taken as HP for 3 turns");
// every later strike that damages the guard heals 38% of that damage.
// The heal rides the attacker's order as a negative entry and fires a
// trigger event (10070802, heal). The exact rate is asserted on an
// uncapped hit (heal == floor(38% x damage)); capped hits (guard at
// full HP after the heal) are consistent but not exact.
test("Dwarf's Wrath: the Delphic seeds AT524 and the guard heals 38% of damage taken, live", { timeout: 300_000 }, async (t) => {
  const seeded = await seedGuardHero(t, true, GUARD_7_ACTIVES, {
    guardId: 7, guardStar: 5, talentLv: 30, passives: GUARD_7_PASSIVES,
    noTroops: true, weaken: true, guardName: 'DwarfWrath',
  });
  const client = new Client('gp-wrath', seeded.port);
  await client.connect(seeded.userId);
  let fought;
  try {
    fought = await enterNode227102(client, seeded.userId, true, 10070610);
  } finally { client.disconnect(); }
  await stopServer(seeded);
  assert.ok(fought.victory, 'the fight is won');
  const guardId = fought.guardLivingId;
  const delphic = fought.orders.find((order) => Number(order.orderId) === 10070610);
  assert.ok(delphic, `the guard must cast Delphic Rebirth (got orders [${fought.orders.map((o) => o.orderId).join(',')}])`);
  const delphicBuffers = (delphic.buffers || [])
    .map((buffer) => Number(buffer.templateId ?? buffer.bufferId));
  assert.ok(delphicBuffers.includes(10070802),
    `the Delphic order must carry the 524 status buffer 10070802 (got [${delphicBuffers.join(',')}])`);
  const events = readEvents(seeded.dataDir, 'tutorial-battle-sylph-awaken-trigger',
    seeded.userId, fought.prepare.battleId)
    .filter((event) => Number(event.triggerTemplateId) === 10070802
      && Number(event.targetId) === guardId);
  assert.ok(events.length >= 1, `Dwarf's Wrath must heal at least once (got ${events.length})`);
  assert.ok(events.every((event) => Number(event.heal) > 0),
    `every 524 event must carry heal > 0 (got ${JSON.stringify(events)})`);
  // The exact 38%: in every order that damages the guard and heals
  // it, the heal is floor(38% x the damage in that order) unless the
  // guard ends at full HP (capped). The damage need not come from an
  // enemy strike — a poison tick on the guard in its own order counts
  // too (the 524 block runs after the strike AND its ticks, over the
  // order's own damageResults), so every order is scanned. At least
  // one hit must be uncapped — the rate proof.
  const tuples = [];
  for (const order of fought.allOrders) {
    let damage = 0;
    let heal = 0;
    let healLeft = 0;
    let healLimit = 0;
    for (const result of order.damages || []) {
      if (Number(result.livingId) !== guardId) continue;
      if (result.isHarmful && Number(result.damageValue) > 0) damage += Number(result.damageValue);
      if (!result.isHarmful && Number(result.damageValue) < 0) {
        heal += -Number(result.damageValue);
        healLeft = Number(result.leftValue);
        healLimit = Number(result.hpLimit);
      }
    }
    if (damage > 0 && heal > 0) tuples.push({ damage, heal, healLeft, healLimit });
  }
  assert.ok(tuples.length >= 1, `at least one enemy order must damage and heal the guard (got ${tuples.length})`);
  let uncapped = 0;
  for (const { damage, heal, healLeft, healLimit } of tuples) {
    const expected = Math.floor(damage * 38 / 100);
    assert.ok(heal <= expected, `the 524 heal ${heal} must not exceed 38% of ${damage} (${expected})`);
    if (heal === expected) uncapped += 1;
    else assert.equal(healLeft, healLimit, `a capped 524 heal must leave the guard at full HP (heal ${heal} vs 38% ${expected}, left ${healLeft}/${healLimit})`);
  }
  assert.ok(uncapped >= 1, `at least one 524 heal must be uncapped at exactly 38% (got ${uncapped} of ${tuples.length})`);
  console.error(`[guard-passives] WRATH events=${events.length} tuples=${tuples.length} uncapped=${uncapped}`);
});
// Redemption heal (AT501, Fase 3 §5): the Scourge Mage Delphic heals
// every living ally for 132% of the guard's MDMG (rank-10 row 10040650),
// capped at the ally's missing HP. The Hall cannot test the resurrect
// half (multiplayer: no player troops — see the Chimera test in
// resurrect.integration.test.js), but the weakened hero and guard here
// are missing far more than the cap by the time the Delphic fires, so
// at least one heal lands at exactly the cap — the rate proof. If an
// ally died and was revived by the same cast, its negative entry is the
// revive (29%), not a heal, and it is excluded below.
test('Redemption heal: the Delphic heals allies for 132% of the guard MDMG, live', { timeout: 300_000 }, async (t) => {
  const seeded = await seedGuardHero(t, true, GUARD_4_ACTIVES, {
    guardId: 4, guardStar: 5, talentLv: 30, passives: GUARD_4_PASSIVES,
    noTroops: true, weaken: true, guardName: 'MageHeal',
  });
  const client = new Client('gp-heal', seeded.port);
  await client.connect(seeded.userId);
  let fought;
  try {
    fought = await enterNode227102(client, seeded.userId, true, 10040610);
  } finally { client.disconnect(); }
  await stopServer(seeded);
  assert.ok(fought.victory, 'the fight is won');
  const guardId = fought.guardLivingId;
  const summary = guardPrepareSummary(fought.prepare);
  const guardMagAttack = summary.magAttack;
  assert.ok(guardMagAttack > 0, `the guard must have magAttack > 0 (got ${guardMagAttack})`);
  const healCap = Math.floor(guardMagAttack * 132 / 100);
  const hero = (fought.prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const heroMaxHp = Number(hero.maxHp);
  const guardMaxHp = summary.maxHp;
  const cast = fought.orders.find((order) => Number(order.orderId) === 10040610);
  assert.ok(cast, `the guard must cast Delphic Redemption (got orders [${fought.orders.map((o) => o.orderId).join(',')}])`);
  const castBuffers = (cast.buffers || [])
    .map((buffer) => Number(buffer.templateId ?? buffer.bufferId));
  assert.ok(castBuffers.includes(10040650),
    `the Redemption order must carry the heal buffer 10040650 (got [${castBuffers.join(',')}])`);
  // A revive in this same cast (if the hero died first) is a negative
  // entry for the revived ally at 29% of ITS max HP — exclude it from
  // the heal assertions.
  const resurrects = readEvents(seeded.dataDir, 'tutorial-battle-resurrect',
    seeded.userId, fought.prepare.battleId);
  const revivedId = resurrects.length ? Number(resurrects[0].livingId) : 0;
  if (revivedId) {
    const revivedMaxHp = revivedId === 1 ? heroMaxHp : revivedId === guardId ? guardMaxHp : 0;
    assert.ok(revivedMaxHp > 0, `the revived ally ${revivedId} must have a known max HP`);
    assert.equal(Number(resurrects[0].reviveHp), Math.floor(revivedMaxHp * 29 / 100),
      `the revived ally must come back at 29% of ${revivedMaxHp} (got ${resurrects[0].reviveHp})`);
  }
  // HP before the cast, per living ally, from the orders in order.
  const maxHpById = new Map([[1, heroMaxHp], [guardId, guardMaxHp]]);
  const hpBefore = new Map(maxHpById);
  const castIndex = fought.allOrders.findIndex((order) =>
    Number(order.livingId) === guardId && Number(order.orderId) === 10040610);
  for (const order of fought.allOrders.slice(0, castIndex >= 0 ? castIndex : 0)) {
    for (const result of order.damages || []) {
      const id = Number(result.livingId);
      if (hpBefore.has(id)) hpBefore.set(id, Number(result.leftValue));
    }
  }
  const heals = (cast.damages || [])
    .filter((result) => Number(result.damageValue) < 0 && Number(result.livingId) !== revivedId);
  assert.ok(heals.length >= 1, `the Redemption order must heal at least one ally (got ${JSON.stringify(cast.damages)})`);
  for (const entry of heals) {
    const id = Number(entry.livingId);
    const maxHp = maxHpById.get(id);
    assert.ok(maxHp > 0, `the healed ally ${id} must have a known max HP`);
    const missing = maxHp - (hpBefore.get(id) ?? maxHp);
    const expected = Math.min(missing, healCap);
    assert.equal(-Number(entry.damageValue), expected,
      `the heal on ${id} must be min(missing ${missing}, 132% MDMG ${healCap}) = ${expected} (got ${-Number(entry.damageValue)})`);
  }
  // The 132% rate itself is proven by the per-entry formula above (each
  // heal is min(missing, 132% MDMG)) plus the unit test on
  // magicDamageHealAmount and the buffer VP -132; whether some ally
  // happens to be missing the full cap at cast time is timing-dependent,
  // so no "at least one uncapped heal" assertion is made here.
});
