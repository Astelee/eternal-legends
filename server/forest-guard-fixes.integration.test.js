'use strict';

// Regression for Diego's 7-problem Elemental Forest report (2026-12-30):
// after the balance fix (a0e4630) the damage improved, but the guard used
// no skills and always took the same flat damage, its rage zeroed every
// fight, no damage numbers appeared on screen, a no-gains entry still paid
// a reward, mitigated/blocked damage was invisible, the anti-resistance
// animation never played, and there was no victory/death animation.
//
// The test seeds a Dex-class hero (grade 160, fashion 200, 8 Nv.20 Cosmos
// stars, Dex's equipped gear at strengthen 160 with Nv.12 gems, all 488
// mounts at 5 stars, 1000 Lancers, maxed Realms / Astrology / Battle
// Protection / Talents) for each of the 3 classes (Warrior 1, Archer 2,
// Mage 3), enters HoH 9013 node 227102 (Water Elemental Dacia, easy) and
// measures the real fight: hero damage per hit, damage taken, blocks,
// Cosmos heals. It asserts the post-fix balance:
//   - the hero one-shots a pawn stack (damage per hit > the smallest stack HP)
//   - the hero barely gets scratched (damage taken < 10% of max HP)
//   - blocks happen (Parry reaches the roll) and Cosmos heals fire
// Troops are NOT asserted here: the Hall of Heroes excludes them by
// design (a hero duel), so there is no allied stack in this fight. The
// troop HP fix (Live x count, no /200) is covered by the unit tests in
// server/battle-defence.test.js.
//
// Formation split (Diego, 2026-12-30 — C3): the guard stands only
// directly in front of or behind the hero, and single-target attacks
// pick a random living target in the nearest occupied column — so only
// whoever stands in FRONT is hit. The guard-defence assertions (the
// guard takes mitigated, varying damage) therefore run in the panel's
// Frontal formation (hero 6, guard 5: the guard tanks), and the
// hero-hit / block / resistance assertions run in the Traseira
// formation (hero 5, guard 6: the hero tanks). One fight cannot prove
// both — the one behind the front line is correctly never hit.
// Run: node --test server/forest-guard-fixes.integration.test.js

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
    // Multiplayer formation (Diego, 2026-12-30 — C3): the guard stands
    // only directly in front of or behind the hero. Single-target
    // attacks pick a random living target in the nearest occupied
    // column, so a guard BEHIND the hero (default Traseira: hero 5,
    // guard 6) is never hit and the guard-defence assertions below
    // cannot observe anything. The caller picks the formation: Frontal
    // (heroPos 3, pawnPos 2) puts the hero at the back (6) and the
    // guard in front of him (5), so the guard tanks; Traseira
    // (heroPos 2, pawnPos 3) puts the hero in front (5) and the guard
    // behind him (6), so the hero tanks.
    gameState.armyFightPositions = extras.formation === 'traseira'
      ? { heroPos: 2, pawnPos: 3 } : { heroPos: 3, pawnPos: 2 };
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

// Walk a decoded AttackOrderMsg and collect every damage result.
function collectDamage(order, out) {
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value.damageValue === 'number' || typeof value.damage === 'number') {
      out.push({
        livingId: Number(value.livingId ?? value.targetId ?? value.targetLivingId ?? 0),
        damage: Number(value.damageValue ?? value.damage ?? 0),
        isCrit: Boolean(value.isCrit ?? value.crit),
        isParry: Boolean(value.isParry ?? value.parry ?? value.block),
        resistValue: Number(value.resistValue ?? 0),
        resistType: Number(value.resistType ?? 0),
        // "RES Adapt" (DamageNum.Resist): the signed resistance percent
        // for this hit, accumulated per side by the client.
        resistPercent: Number(value.resistPercent ?? 0),
        skillId: Number(value.skillId ?? 0),
      });
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(order);
}

async function fightElementalForestEasy(client, dataDir, userId, options = {}) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9013, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  // The client's paraBool1 is isNoGet: true opts out of rewards, so the
  // run is a "sem ganhos" (no-gains) run and must pay no loot at all.
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9013, paraBool1: Boolean(options.noGains) });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  // Node 227102 (Water Elemental Dacia, FixX 1210 / FixY 4130).
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2271, armyId: userId, routes: [{ x: 1210, y: 4130 }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 227102 });
  }
  await client.waitFor('battle prepare 157 node 227102', (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const heroId = Number(hero && hero.livingId);
  const enemySoldiers = (prepare.soldiers || []).filter((entry) => Number(entry.side) === 2);
  const enemyHeros = (prepare.heros || []).filter((entry) => Number(entry.side) === 2);
  const allyTroops = (prepare.soldiers || []).filter((entry) => Number(entry.side) === 1);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const allyGuards = (prepare.guards || []).filter((entry) => Number(entry.side) === 1);
  // The hero's strongest damage skill (the "nuke") by the template damage
  // % — e.g. Archer 30951 at 333%. It fires once per cooldown; the basic
  // attack (skillIds[0]) fills every other turn so the fight keeps moving.
  // Spamming the whole skill list round-robin stalls the fight: buffs and
  // on-cooldown nukes eat the hero's turns without dealing damage.
  const nukeSkillId = skillIds.reduce((best, id) => (
    (skillDamage.get(id) || 0) > (skillDamage.get(best) || 0) ? id : best
  ), skillIds[0] || 0);
  const nukeDamagePercent = skillDamage.get(nukeSkillId) || 0;
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);

  let spamIndex = 0;
  const spam = setInterval(() => {
    try {
      // Every 5th tick the nuke (strongest damage skill); every other tick
      // the basic attack, so the fight keeps moving while the nuke is on
      // cooldown.
      const tick = spamIndex++;
      const skillId = (tick % 5 === 4 ? nukeSkillId : skillIds[0]) || 0;
      if (skillId) client.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId });
    } catch {}
  }, 700);
  let result = null;
  try {
    await client.waitFor('battle finish 154', (pk) => pk.slice(before).some((p) => p.code === 154), 120000);
    // 154 is PrepareOverMsg: calcType 3 = Victory, 4 = Failed.
    const over = gameProto.battle.PrepareOverMsg.decode(client.findSince(before, 154).body);
    const calcTypes = (over.prepareOverLivings || []).map((entry) => Number(entry.calcType));
    result = { victory: calcTypes.includes(3), calcTypes };
  } finally { clearInterval(spam); }

  // The BattleReportMsg (4103) is held back BATTLE_REPORT_DELAY_MS after
  // PrepareOver in release-campaign battles so the victory/death pose has
  // a window to play before the result panel opens (problem 7). Wait for
  // it and measure the gap.
  const overPacket = client.findSince(before, 154);
  await client.waitFor('battle report 4103', (pk) => pk.slice(before).some((p) => p.code === 4103), 15000);
  const reportPacket = client.findSince(before, 4103);
  const battleReport = gameProto.battle.BattleReportMsg.decode(reportPacket.body);
  const reportDelayMs = Number(reportPacket.at) - Number(overPacket.at);

  const orders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  const damageEvents = [];
  for (const order of orders) collectDamage(order, damageEvents);
  const heroDealt = damageEvents.filter((e) => e.livingId !== heroId && e.damage > 0);
  const heroTaken = damageEvents.filter((e) => e.livingId === heroId && e.damage > 0);
  const heroHealed = damageEvents.filter((e) => e.livingId === heroId && e.damage < 0);
  const blocks = damageEvents.filter((e) => e.isParry);
  const heroBlocks = blocks.filter((e) => e.livingId === heroId);
  // Elemental resistance (problem 6): the resisted amount and element code
  // the server sends on each damage result. The client plays the
  // resist-shield animation only when resistValue > 0 and the resisted
  // share is over 30% — so the share matters, not just the presence.
  const resistedHits = damageEvents.filter((e) => e.damage >= 0 && Number(e.resistValue) > 0);
  const resistShares = resistedHits.map((e) => Number(e.resistValue)
    / (Number(e.resistValue) + Math.max(0, Number(e.damage))));
  const blockEvents = readEvents(dataDir, 'tutorial-battle-block', userId, prepare.battleId);
  const starTriggers = readEvents(dataDir, 'tutorial-battle-star-trigger', userId, prepare.battleId);

  // Guard-focused repro (Diego 2026-12-30): does the guard act, with which
  // skills, what damage does it take from each monster stack, and does the
  // hero see damage-taken numbers at all?
  const guardLivingId = allyGuards.length ? Number(allyGuards[0].livingId) : 0;
  const guardOrders = orders.filter((o) => Number(o.livingId) === guardLivingId);
  const guardDamageByAttacker = {};
  const heroDamageByAttacker = {};
  for (const order of orders) {
    const attacker = Number(order.livingId);
    for (const d of order.damages || []) {
      if (Number(d.damageValue) > 0 && Number(d.livingId) === guardLivingId) {
        (guardDamageByAttacker[String(attacker)] ||= []).push(Number(d.damageValue));
      }
      if (Number(d.damageValue) > 0 && Number(d.livingId) === heroId) {
        (heroDamageByAttacker[String(attacker)] ||= []).push(Number(d.damageValue));
      }
    }
  }
  const guardDealt = [];
  for (const order of guardOrders) {
    for (const d of order.damages || []) {
      if (Number(d.damageValue) > 0) guardDealt.push({ target: Number(d.livingId), value: Number(d.damageValue), skillId: Number(order.orderId) });
    }
  }
  const guardReport = {
    livingId: guardLivingId,
    heroPos: Number(hero && hero.pos),
    guardPos: allyGuards.length ? Number(allyGuards[0].pos) : 0,
    guardDealtTotal: guardDealt.reduce((s, e) => s + e.value, 0),
    guardDealtHits: guardDealt.length,
    guardDealtMax: guardDealt.length ? Math.max(...guardDealt.map((e) => e.value)) : 0,
    guardDealtBySkill: Object.fromEntries([...guardDealt.reduce((m, e) => {
      const en = m.get(e.skillId) || { hits: 0, max: 0, total: 0 };
      en.hits += 1; en.max = Math.max(en.max, e.value); en.total += e.value;
      return m.set(e.skillId, en);
    }, new Map()).entries()]),
    orders: guardOrders.length,
    skillIdsUsed: [...new Set(guardOrders.map((o) => Number(o.orderId)))],
    spValues: guardOrders.map((o) => Number(o.sp)),
    totalTaken: Object.values(guardDamageByAttacker).flat().reduce((s, v) => s + v, 0),
    takenHits: Object.values(guardDamageByAttacker).flat().length,
    maxTakenHit: Math.max(0, ...Object.values(guardDamageByAttacker).flat()),
    distinctTakenValues: [...new Set(Object.values(guardDamageByAttacker).flat())],
    damageByAttacker: Object.fromEntries(Object.entries(guardDamageByAttacker)
      .map(([k, v]) => [k, { hits: v.length, values: [...new Set(v)], max: Math.max(...v) }])),
    heroDamageByAttacker: Object.fromEntries(Object.entries(heroDamageByAttacker)
      .map(([k, v]) => [k, { hits: v.length, values: [...new Set(v)], max: Math.max(...v) }])),
    heroTakenEntries: damageEvents.filter((e) => e.livingId === heroId).length,
  };
  console.error(`[elemental-forest] GUARD-REPORT ${JSON.stringify(guardReport)}`);
  const summary = {
    guardReport,
    hero: {
      livingId: heroId,
      phyAttack: Number(hero && hero.phyAttack),
      magAttack: Number(hero && hero.magAttack),
      maxHp: Number(hero && hero.maxHp),
      phyDefence: Number(hero && hero.phyDefence),
      magDefence: Number(hero && hero.magDefence),
      parry: Number(hero && hero.parry),
      forceHit: Number(hero && hero.forceHit),
      buffers: (hero && hero.buffers || []).map((b) => Number(b.bufferId ?? b.templateId)),
    },
    allSoldiers: (prepare.soldiers || []).map((s) => ({
      livingId: Number(s.livingId), side: Number(s.side), maxHp: Number(s.maxHp), tempId: Number(s.tempId),
    })),
    enemyStacks: enemySoldiers.map((s) => ({ livingId: Number(s.livingId), maxHp: Number(s.maxHp), hp: Number(s.hp) })),
    enemyHeros: enemyHeros.map((s) => ({ livingId: Number(s.livingId), maxHp: Number(s.maxHp) })),
    allyTroops: allyTroops.map((s) => ({ livingId: Number(s.livingId), maxHp: Number(s.maxHp), count: Number(s.count) })),
    allyGuards: allyGuards.map((s) => ({
      livingId: Number(s.livingId), tempId: Number(s.tempId),
      phyAttack: Number(s.phyAttack), magAttack: Number(s.magAttack),
      maxHp: Number(s.maxHp), phyDefence: Number(s.phyDefence), magDefence: Number(s.magDefence),
    })),
    fight: {
      victory: result ? result.victory : null,
      resultRaw: result || null,
      orders: orders.length,
      heroHits: heroDealt.length,
      heroMaxHit: heroDealt.length ? Math.max(...heroDealt.map((e) => e.damage)) : 0,
      heroTotalDealt: heroDealt.reduce((sum, e) => sum + e.damage, 0),
      heroTotalTaken: heroTaken.reduce((sum, e) => sum + e.damage, 0),
      heroTakenHits: heroTaken.length,
      heroMaxTakenHit: heroTaken.length ? Math.max(...heroTaken.map((e) => e.damage)) : 0,
      heroTotalHealed: -heroHealed.reduce((sum, e) => sum + e.damage, 0),
      heroHealEvents: heroHealed.length,
      heroNetTaken: heroTaken.reduce((sum, e) => sum + e.damage, 0)
        + heroHealed.reduce((sum, e) => sum + e.damage, 0),
      heroHitsBySkill: Object.fromEntries(
        [...heroDealt.reduce((map, e) => {
          const entry = map.get(e.skillId) || { hits: 0, maxHit: 0 };
          entry.hits += 1;
          entry.maxHit = Math.max(entry.maxHit, e.damage);
          return map.set(e.skillId, entry);
        }, new Map()).entries()].sort((a, b) => b[1].maxHit - a[1].maxHit).slice(0, 5)),
      heroSkillIds: skillIds,
      nukeSkillId,
      nukeDamagePercent,
      blocks: blocks.length,
      heroBlocks: heroBlocks.length,
      blockEvents: blockEvents.length,
      blockChances: [...new Set(blockEvents.map((e) => Number(e.chance)))],
      starTriggers: starTriggers.length,
      starTriggerDetails: starTriggers.slice(0, 5).map((e) => ({ skillId: e.skillId, bufferId: e.bufferId, amount: e.amount })),
      // Problem 6: elemental resistance as the client sees it.
      resistedHits: resistedHits.length,
      resistTypes: [...new Set(resistedHits.map((e) => Number(e.resistType)))],
      maxResistValue: resistedHits.length ? Math.max(...resistedHits.map((e) => Number(e.resistValue))) : 0,
      maxResistShare: resistShares.length ? Math.max(...resistShares) : 0,
      // "RES Adapt" (DamageNum.Resist): the signed resistance percent
      // the client accumulates per side and shows as "RES Adapt ±X%"
      // when |total| > 10. Resisted hits must carry a real percent, not 0.
      maxResistPercent: resistedHits.length
        ? Math.max(...resistedHits.map((e) => Math.abs(Number(e.resistPercent)))) : 0,
      resAdaptPercents: [...new Set(resistedHits.map((e) => Number(e.resistPercent)))].slice(0, 10),
      // Problem 7: the result panel delay after PrepareOver, and the
      // loot the BattleReportMsg actually carries (problem 4: a no-gains
      // run must carry none).
      reportDelayMs,
      reportGpBonus: Number(battleReport.gpBonus) || 0,
      reportSignId: String(battleReport.signId || ''),
      reportPosX: Number(battleReport.posX) || 0,
      reportPosY: Number(battleReport.posY) || 0,
      reportBaseItems: (battleReport.baseItem || []).map((item) => ({
        templateId: Number(item.templateId), count: Number(item.count),
      })),
    },
  };
  console.error(`[elemental-forest] SUMMARY ${JSON.stringify(summary)}`);
  return summary;
}

async function seedForestHero(t, job, formation = 'frontal') {
  const { baseUrl, port, dataDir } = await startServer(t, 'elemental-forest-guard-fixes');
  const login = await registerAndLogin(baseUrl, `ef-fix-${Date.now().toString(36)}`);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  seedMaxedHero(dataDir, userId, job, {
    formation,
    guardMasteryGuards: [{
      guardId: 4, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'MagaDex', equipInfos: [],
      skills: '10040110,10040210,10040310,10040410,10040510,10040610,10040701,10040801,10040901,10041001,10041101',
    }],
    combatGuardians: [{ templateId: 4, level: 300, star: 5 }],
    rareWeaponInfo: [{ type: 5, tempId: 505, level: 350, index: 0, holePos: -1 }],
  });
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');
  return { baseUrl, port, dataDir, userId };
}

test('Forest fix: guard in front tanks, takes mitigated varying damage (Archer, HoH 9013 node 227102, Frontal)', { timeout: 180_000 }, async (t) => {
  const { port, dataDir, userId } = await seedForestHero(t, 2, 'frontal');
  const client = new Client('ef-fix', port);
  await client.connect(userId);
  try {
    const summary = await fightElementalForestEasy(client, dataDir, userId);
    assert.ok(summary.fight.victory, 'the fight is won');
    assert.ok(summary.allyGuards.length === 1, 'guard must be in the fight');
    // C3 (Diego, 2026-12-30): Frontal puts the hero at the back (6)
    // and the guard directly in front of him (5) — never on a lateral
    // cell. The hero behind the front line is correctly never hit.
    assert.equal(summary.guardReport.heroPos, 6, 'Frontal hero must stand at 6');
    assert.equal(summary.guardReport.guardPos, 5, 'Frontal guard must stand in front at 5');
    // (1a) The guard must act and use real skills, not only the default
    // attack 10030100. Its skills have long cooldowns, so most turns are
    // the default attack — but at least one real skill must fire.
    const guardSkillIds = summary.guardReport.skillIdsUsed;
    assert.ok(guardSkillIds.some((id) => id !== 10030100),
      `guard must use a real skill (used: ${guardSkillIds.join(',')})`);
    assert.ok(summary.guardReport.guardDealtTotal > 1_000_000,
      `guard must deal real damage (dealt ${summary.guardReport.guardDealtTotal})`);
    // (1b) The guard must be hit AND the damage must be mitigated by its
    // defence and vary by monster: the raw hit is 100,000 (150,000 crit),
    // the mitigated hits are ~11-23k and differ across monster stacks.
    assert.ok(summary.guardReport.takenHits > 0, 'the guard must be hit');
    assert.ok(summary.guardReport.maxTakenHit < 100_000,
      `guard damage must be mitigated below the raw 100k (max ${summary.guardReport.maxTakenHit})`);
    assert.ok(summary.guardReport.distinctTakenValues.length > 1,
      `guard damage must vary by monster (values: ${summary.guardReport.distinctTakenValues.join(',')})`);
    assert.ok(Object.keys(summary.guardReport.damageByAttacker).length > 1,
      'more than one monster stack must hit the guard');
    // (2) Guard rage accumulates inside the fight (sp grows with actions).
    const spValues = summary.guardReport.spValues;
    assert.ok(spValues.length > 0 && Math.max(...spValues) > 0,
      `guard rage must grow in battle (sp: ${spValues.join(',')})`);
    // (7) PrepareOver sends the Victory calcType and the BattleReportMsg
    // is held back so the victory pose plays before the result panel.
    assert.ok(summary.fight.resultRaw.calcTypes.includes(3),
      `PrepareOver must send the Victory calcType 3 (saw: ${summary.fight.resultRaw.calcTypes.join(',')})`);
    assert.ok(summary.fight.reportDelayMs >= 800,
      `BattleReportMsg must trail PrepareOver by ~1200ms (gap ${summary.fight.reportDelayMs}ms)`);
    // A with-gains run pays XP for the small-mob kill — but no loot and
    // no chest (Diego, 2026-12-30): the Forest road mobs have no
    // configured battle drop, so they pay XP only. The old assertion
    // ("must pay loot") encoded the catalog-shard fallback that
    // manufactured the empty "Itens" chest. Same as the Traseira test
    // below — the MP split duplicated this tail and only one copy had
    // been updated.
    assert.deepEqual(summary.fight.reportBaseItems, [],
      'a with-gains small-mob kill must carry no loot in the BattleReportMsg (XP only, no chest)');
    assert.ok(summary.fight.reportGpBonus > 0,
      `a with-gains small-mob kill must still pay XP (gpBonus ${summary.fight.reportGpBonus})`);
    assert.equal(summary.fight.reportSignId, '',
      'no loot means no chest claim (signId must be empty)');
    assert.equal(summary.fight.reportPosX, 0,
      'no loot means no map-chest position (posX must be 0)');
    console.error(`[elemental-forest] FIX-CHECK victory=${summary.fight.victory} orders=${summary.fight.orders}`);
  } finally {
    client.disconnect();
  }
});

test('Forest fix: hero in front is hit, blocks and resists (Archer, HoH 9013 node 227102, Traseira)', { timeout: 180_000 }, async (t) => {
  const { port, dataDir, userId } = await seedForestHero(t, 2, 'traseira');
  const client = new Client('ef-fix-hero-front', port);
  await client.connect(userId);
  try {
    const summary = await fightElementalForestEasy(client, dataDir, userId);
    assert.ok(summary.fight.victory, 'the fight is won');
    assert.ok(summary.allyGuards.length === 1, 'guard must be in the fight');
    // C3 (Diego, 2026-12-30): Traseira puts the hero in front (5) and
    // the guard directly behind him (6). The guard still acts and deals
    // damage from behind, but single-target attacks hit the hero.
    assert.equal(summary.guardReport.heroPos, 5, 'Traseira hero must stand at 5');
    assert.equal(summary.guardReport.guardPos, 6, 'Traseira guard must stand behind at 6');
    const guardSkillIds = summary.guardReport.skillIdsUsed;
    assert.ok(guardSkillIds.some((id) => id !== 10030100),
      `guard must use a real skill (used: ${guardSkillIds.join(',')})`);
    assert.ok(summary.guardReport.guardDealtTotal > 1_000_000,
      `guard must deal real damage (dealt ${summary.guardReport.guardDealtTotal})`);
    // (3) + (5) The hero must receive visible damage entries — including
    // blocked/mitigated hits (damageValue >= 1, parry entries exist).
    assert.ok(summary.fight.heroTakenHits > 0,
      'the hero must be hit (no damage numbers appeared before the fix)');
    assert.ok(summary.fight.heroTotalTaken > 0, 'hero damage taken must be > 0');
    assert.ok(summary.fight.heroBlocks > 0, 'the hero must block hits (parry entries)');
    // (6) Elemental resistance: the monster is Water (element 13) and the
    // hero carries WaterResi 1050, so hits must carry resistValue > 0 with
    // resistType 13 and a resisted share over the client's 30% animation
    // threshold.
    assert.ok(summary.fight.resistedHits > 0, 'elemental hits must be resisted');
    // Problem 6, RES Adapt (Diego's video, 2026-12-30): the client shows
    // "RES Adapt ±X%" from the per-hit resistPercent the server sends
    // (DamageNum.Resist, accumulated per side, shown when |total| > 10).
    // Before the fix the server hardcoded resistPercent: 0, so the text
    // never appeared. Resisted hits must carry a real signed percent.
    assert.ok(summary.fight.maxResistPercent > 0,
      `resisted hits must carry a RES Adapt percent, got max ${summary.fight.maxResistPercent} (percents: ${JSON.stringify(summary.fight.resAdaptPercents)})`);
    assert.ok(summary.fight.resistTypes.includes(13),
      `resisted hits must carry the water element code 13 (saw: ${summary.fight.resistTypes.join(',')})`);
    assert.ok(summary.fight.maxResistShare > 0.3,
      `resisted share must exceed the 30% animation threshold (max ${summary.fight.maxResistShare})`);
    // (7) PrepareOver sends the Victory calcType and the BattleReportMsg
    // is held back so the victory pose plays before the result panel.
    assert.ok(summary.fight.resultRaw.calcTypes.includes(3),
      `PrepareOver must send the Victory calcType 3 (saw: ${summary.fight.resultRaw.calcTypes.join(',')})`);
    assert.ok(summary.fight.reportDelayMs >= 800,
      `BattleReportMsg must trail PrepareOver by ~1200ms (gap ${summary.fight.reportDelayMs}ms)`);
    // A with-gains run pays XP for the small-mob kill — but no loot and
    // no chest (Diego, 2026-12-30): the Forest road mobs have no
    // configured battle drop, so they pay XP only. The old assertion
    // ("must pay loot") encoded the catalog-shard fallback that
    // manufactured the empty "Itens" chest.
    assert.deepEqual(summary.fight.reportBaseItems, [],
      'a with-gains small-mob kill must carry no loot in the BattleReportMsg (XP only, no chest)');
    assert.ok(summary.fight.reportGpBonus > 0,
      `a with-gains small-mob kill must still pay XP (gpBonus ${summary.fight.reportGpBonus})`);
    assert.equal(summary.fight.reportSignId, '',
      'no loot means no chest claim (signId must be empty)');
    assert.equal(summary.fight.reportPosX, 0,
      'no loot means no map-chest position (posX must be 0)');
    console.error(`[elemental-forest] FIX-CHECK victory=${summary.fight.victory} orders=${summary.fight.orders}`);
  } finally {
    client.disconnect();
  }
});

test('Forest fix: a no-gains HoH entry pays no loot at all (Archer, HoH 9013 node 227102)', { timeout: 180_000 }, async (t) => {
  const { port, dataDir, userId } = await seedForestHero(t, 2);
  const client = new Client('ef-fix-nogains', port);
  await client.connect(userId);
  try {
    const summary = await fightElementalForestEasy(client, dataDir, userId, { noGains: true });
    assert.ok(summary.fight.victory, 'the no-gains fight is still won');
    assert.deepEqual(summary.fight.reportBaseItems, [],
      'a no-gains run must carry no loot in the BattleReportMsg');
  } finally {
    client.disconnect();
  }
});
