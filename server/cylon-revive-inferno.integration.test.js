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
const MOUNT_TEMPLATE_IDS = [1000, 8334, 8531, 8504, 8278, 8389, 8235, 8667, 8088, 8059, 7007, 7009, 8233, 3041, 3048, 3093, 8146, 1002, 1003, 1004, 1005, 2002, 2003, 3004, 1010, 1103, 1105, 1108, 1109, 1111, 1113, 7002, 1120, 1121, 1122, 1123, 1124, 1125, 1127, 1128, 1130, 1133, 1138, 1147, 1149, 3007, 3010, 3012, 3014, 3015, 3022, 3028, 3030, 8012, 3222, 3002, 8013, 8014, 8015, 8019, 3038, 3040, 3044, 3045, 3047, 3050, 3069, 3073, 3080, 8003, 1154, 8022, 8023, 8046, 8047, 8050, 8052, 8053, 8054, 8055, 8062, 8066, 8072, 8073, 8081, 8093, 8096, 8097, 8102, 8113, 8120, 8158, 8160, 8165, 8166, 8174, 8176, 8182, 8189, 8198, 8201, 8204, 8214, 8215, 8216, 8217, 8036, 8037, 2180, 8225, 8260, 8288, 8290, 8292, 8307, 8317, 8325, 8331, 8332, 8333, 8337, 8338, 8340, 8341, 8344, 8347, 8356, 8369, 8370, 8371, 8373, 8375, 8376, 8382, 8392, 8396, 8398, 8399, 8405, 8409, 8415, 8424, 8425, 8444, 8447, 8448, 8455, 8456, 8457, 8458, 8460, 8462, 8467, 8469, 8475, 8481, 8482, 8483, 8489, 8494, 8495, 8497, 8499, 8500, 8513, 8516, 8517, 8518, 8521, 8522, 8523, 8524, 8525, 8528, 8533, 8536, 8537, 8548, 8551, 8559, 8561, 8563, 8566, 8574, 1008, 1107, 1110, 1115, 1117, 1129, 1146, 1148, 3025, 3031, 8010, 1114, 3223, 8016, 3039, 3071, 3077, 3079, 3083, 8024, 8026, 8069, 8078, 8079, 8086, 8109, 8111, 8117, 8136, 8141, 8143, 8144, 8152, 8161, 8164, 8169, 8170, 8175, 8180, 8181, 8183, 8184, 8187, 8193, 8195, 8199, 8212, 20004, 8226, 8229, 8231, 8236, 8241, 8249, 8252, 8262, 8267, 8269, 8274, 8285, 8286, 8287, 8289, 8293, 8295, 8297, 8298, 8303, 8304, 8305, 8308, 8309, 8321, 8330, 8335, 8351, 8354, 8355, 8357, 8358, 8359, 8361, 8362, 8367, 8380, 8381, 8386, 8391, 8589, 8639, 8188, 8378, 8631, 8641, 8480, 8263, 8545, 8617, 8348, 8597, 8638, 8644, 8635, 8440, 8519, 8616, 8245, 8633, 3333, 8130, 8609, 8106, 8625, 8650, 8068, 8089, 8336, 8479, 8643, 1144, 1134, 8065, 8390, 8461, 8116, 8619, 8648, 8322, 8526, 8218, 8406, 8090, 8365, 8162, 8366, 8473, 8271, 8601, 8239, 8647, 8476, 8008, 3094, 8653, 8343, 8471, 8048, 8139, 8234, 3068, 8542, 8652, 8628, 8353, 8446, 8266, 8291, 8385, 8507, 8656, 8064, 8259, 8194, 8178, 8659, 8660, 8661, 8662, 8663, 8654, 3052, 8655, 8232, 3070, 8203, 8411, 3032, 3035, 8394, 8395, 8400, 8401, 8407, 8414, 8416, 8417, 8420, 8421, 8429, 8432, 8434, 8435, 8436, 8438, 8442, 8443, 8463, 8466, 8468, 8470, 8474, 8484, 8485, 8486, 8488, 8496, 8498, 8501, 8502, 8511, 8515, 8520, 8527, 8529, 8530, 8532, 8539, 8546, 8547, 8550, 8554, 8556, 8557, 8558, 8562, 8564, 8568, 8571, 8572, 8575, 8578, 8581, 8582, 8583, 8584, 8585, 8587, 8115, 8590, 8591, 8592, 8593, 8594, 8596, 8599, 8600, 8602, 8604, 8605, 8606, 8607, 8608, 8611, 8612, 8614, 8615, 8620, 8622, 8623, 8624, 8627, 8629, 8630, 8632, 8634, 8642, 1141, 3037, 3063, 8070, 8112, 8131, 8137, 8168, 8272, 8273, 8310, 8318, 8339, 8349, 8387, 8408, 8412, 8413, 8478, 8540, 8544, 8549, 8645, 8651, 8657, 8658, 8664, 8665, 8666, 8668, 8669, 1006, 2001, 3001, 4001, 5001, 6001, 7001];
const MOUNT_STAR_LEVELS = {"8334": 5, "8531": 5, "8504": 5, "8278": 5, "8389": 5, "8235": 5, "8667": 5, "8088": 5, "8059": 5, "7007": 5, "7009": 5, "8233": 5, "3041": 5, "3048": 5, "3093": 5, "8146": 5, "1002": 5, "1003": 5, "1004": 5, "1005": 5, "2002": 5, "2003": 5, "3004": 5, "1010": 5, "1103": 5, "1105": 5, "1108": 5, "1109": 5, "1111": 5, "1113": 5, "7002": 5, "1120": 5, "1121": 5, "1122": 5, "1123": 5, "1124": 5, "1125": 5, "1127": 5, "1128": 5, "1130": 5, "1133": 5, "1138": 5, "1147": 5, "1149": 5, "3007": 5, "3010": 5, "3012": 5, "3014": 5, "3015": 5, "3022": 5, "3028": 5, "3030": 5, "8012": 5, "3222": 5, "3002": 5, "8013": 5, "8014": 5, "8015": 5, "8019": 5, "3038": 5, "3040": 5, "3044": 5, "3045": 5, "3047": 5, "3050": 5, "3069": 5, "3073": 5, "3080": 5, "8003": 5, "1154": 5, "8022": 5, "8023": 5, "8046": 5, "8047": 5, "8050": 5, "8052": 5, "8053": 5, "8054": 5, "8055": 5, "8062": 5, "8066": 5, "8072": 5, "8073": 5, "8081": 5, "8093": 5, "8096": 5, "8097": 5, "8102": 5, "8113": 5, "8120": 5, "8158": 5, "8160": 5, "8165": 5, "8166": 5, "8174": 5, "8176": 5, "8182": 5, "8189": 5, "8198": 5, "8201": 5, "8204": 5, "8214": 5, "8215": 5, "8216": 5, "8217": 5, "8036": 5, "8037": 5, "2180": 5, "8225": 5, "8260": 5, "8288": 5, "8290": 5, "8292": 5, "8307": 5, "8317": 5, "8325": 5, "8331": 5, "8332": 5, "8333": 5, "8337": 5, "8338": 5, "8340": 5, "8341": 5, "8344": 5, "8347": 5, "8356": 5, "8369": 5, "8370": 5, "8371": 5, "8373": 5, "8375": 5, "8376": 5, "8382": 5, "8392": 5, "8396": 5, "8398": 5, "8399": 5, "8405": 5, "8409": 5, "8415": 5, "8424": 5, "8425": 5, "8444": 5, "8447": 5, "8448": 5, "8455": 5, "8456": 5, "8457": 5, "8458": 5, "8460": 5, "8462": 5, "8467": 5, "8469": 5, "8475": 5, "8481": 5, "8482": 5, "8483": 5, "8489": 5, "8494": 5, "8495": 5, "8497": 5, "8499": 5, "8500": 5, "8513": 5, "8516": 5, "8517": 5, "8518": 5, "8521": 5, "8522": 5, "8523": 5, "8524": 5, "8525": 5, "8528": 5, "8533": 5, "8536": 5, "8537": 5, "8548": 5, "8551": 5, "8559": 5, "8561": 5, "8563": 5, "8566": 5, "8574": 5, "1008": 5, "1107": 5, "1110": 5, "1115": 5, "1117": 5, "1129": 5, "1146": 5, "1148": 5, "3025": 5, "3031": 5, "8010": 5, "1114": 5, "3223": 5, "8016": 5, "3039": 5, "3071": 5, "3077": 5, "3079": 5, "3083": 5, "8024": 5, "8026": 5, "8069": 5, "8078": 5, "8079": 5, "8086": 5, "8109": 5, "8111": 5, "8117": 5, "8136": 5, "8141": 5, "8143": 5, "8144": 5, "8152": 5, "8161": 5, "8164": 5, "8169": 5, "8170": 5, "8175": 5, "8180": 5, "8181": 5, "8183": 5, "8184": 5, "8187": 5, "8193": 5, "8195": 5, "8199": 5, "8212": 5, "20004": 5, "8226": 5, "8229": 5, "8231": 5, "8236": 5, "8241": 5, "8249": 5, "8252": 5, "8262": 5, "8267": 5, "8269": 5, "8274": 5, "8285": 5, "8286": 5, "8287": 5, "8289": 5, "8293": 5, "8295": 5, "8297": 5, "8298": 5, "8303": 5, "8304": 5, "8305": 5, "8308": 5, "8309": 5, "8321": 5, "8330": 5, "8335": 5, "8351": 5, "8354": 5, "8355": 5, "8357": 5, "8358": 5, "8359": 5, "8361": 5, "8362": 5, "8367": 5, "8380": 5, "8381": 5, "8386": 5, "8391": 5, "8589": 5, "8639": 5, "8188": 5, "8378": 5, "8631": 5, "8641": 5, "8480": 5, "8263": 5, "8545": 5, "8617": 5, "8348": 5, "8597": 5, "8638": 5, "8644": 5, "8635": 5, "8440": 5, "8519": 5, "8616": 5, "8245": 5, "8633": 5, "3333": 5, "8130": 5, "8609": 5, "8106": 5, "8625": 5, "8650": 5, "8068": 5, "8089": 5, "8336": 5, "8479": 5, "8643": 5, "1144": 5, "1134": 5, "8065": 5, "8390": 5, "8461": 5, "8116": 5, "8619": 5, "8648": 5, "8322": 5, "8526": 5, "8218": 5, "8406": 5, "8090": 5, "8365": 5, "8162": 5, "8366": 5, "8473": 5, "8271": 5, "8601": 5, "8239": 5, "8647": 5, "8476": 5, "8008": 5, "3094": 5, "8653": 5, "8343": 5, "8471": 5, "8048": 5, "8139": 5, "8234": 5, "3068": 5, "8542": 5, "8652": 5, "8628": 5, "8353": 5, "8446": 5, "8266": 5, "8291": 5, "8385": 5, "8507": 5, "8656": 5, "8064": 5, "8259": 5, "8194": 5, "8178": 5, "8659": 5, "8660": 5, "8661": 5, "8662": 5, "8663": 5, "8654": 5, "3052": 5, "8655": 5, "8232": 5, "3070": 5, "8203": 5, "8411": 5, "3032": 5, "3035": 5, "8394": 5, "8395": 5, "8400": 5, "8401": 5, "8407": 5, "8414": 5, "8416": 5, "8417": 5, "8420": 5, "8421": 5, "8429": 5, "8432": 5, "8434": 5, "8435": 5, "8436": 5, "8438": 5, "8442": 5, "8443": 5, "8463": 5, "8466": 5, "8468": 5, "8470": 5, "8474": 5, "8484": 5, "8485": 5, "8486": 5, "8488": 5, "8496": 5, "8498": 5, "8501": 5, "8502": 5, "8511": 5, "8515": 5, "8520": 5, "8527": 5, "8529": 5, "8530": 5, "8532": 5, "8539": 5, "8546": 5, "8547": 5, "8550": 5, "8554": 5, "8556": 5, "8557": 5, "8558": 5, "8562": 5, "8564": 5, "8568": 5, "8571": 5, "8572": 5, "8575": 5, "8578": 5, "8581": 5, "8582": 5, "8583": 5, "8584": 5, "8585": 5, "8587": 5, "8115": 5, "8590": 5, "8591": 5, "8592": 5, "8593": 5, "8594": 5, "8596": 5, "8599": 5, "8600": 5, "8602": 5, "8604": 5, "8605": 5, "8606": 5, "8607": 5, "8608": 5, "8611": 5, "8612": 5, "8614": 5, "8615": 5, "8620": 5, "8622": 5, "8623": 5, "8624": 5, "8627": 5, "8629": 5, "8630": 5, "8632": 5, "8634": 5, "8642": 5, "1141": 5, "3037": 5, "3063": 5, "8070": 5, "8112": 5, "8131": 5, "8137": 5, "8168": 5, "8272": 5, "8273": 5, "8310": 5, "8318": 5, "8339": 5, "8349": 5, "8387": 5, "8408": 5, "8412": 5, "8413": 5, "8478": 5, "8540": 5, "8544": 5, "8549": 5, "8645": 5, "8651": 5, "8657": 5, "8658": 5, "8664": 5, "8665": 5, "8666": 5, "8668": 5, "8669": 5};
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
    // Mounts (consolidation, 2026-12-30): the seed had none, so the hero
    // entered the inferno fight at ~2.49M HP (solo-bonus included) while
    // Dex — and the forest-guard-fixes seed — sit at ~4.15M. Mounts
    // (Dex mount value 577,650) close that gap; the existing adminMax
    // 'mounts' 'max-refine-all' call refines them. Without them the
    // party cannot survive inferno now that C2 (Diego) removed the
    // Lancers from MP fights.
    gameState.mountAvatars = MOUNT_TEMPLATE_IDS.map((mountTempId, index) => ({
      id: index + 1, mountTempId, starLevel: MOUNT_STAR_LEVELS[mountTempId] || 0, isExist: true,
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
    // Traseira (consolidation, 2026-12-30): C2 (Diego) removed troops from
    // MP fights and C3 puts the guard only directly in front of or behind
    // the hero. Frontal was tried first (guard 5 tanks) but the Cleric
    // dies and the party wipes at ~52s with the twins at 0.5M/2.3M HP —
    // without heals there is no recovery. Traseira (heroPos 2, pawnPos 3)
    // puts the hero in front (5) and the guard behind him (6): the hero
    // (now ~6.2M HP with mounts + the C1 solo bonus) tanks while the
    // Cleric, never hit by single-target attacks, keeps healing. The
    // Lancers in armyPawns are still seeded (they document the pre-C2
    // loadout) but C2 excludes them from the MP payload.
    gameState.armyFightPositions = { heroPos: 2, pawnPos: 3 };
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

test('Cylon Twins inferno (2341): revive cycle announced, no stall, fight ends (victory proven on the normal map)', {
  // Consolidation (2026-12-30): this test used to require VICTORY on
  // inferno (both twins dead in the same round), and it won 4 times on
  // the Cylon worker's branch (48s–186s) — with the 1000 Lancers in the
  // fight. C2 (Diego) removed troops from MP, and without them the
  // maxed seed wipes at ~52s: the Cleric kills the physical-immune twin
  // far faster than the hero kills the magic-immune one, so the cycles
  // never align into a same-round double kill before the party dies.
  // The victory MECHANIC (same-round double kill -> PrepareOver +
  // report 1) is unchanged and is proven by cylon-freeze on the normal
  // map (2271, 2/2, victory in 23s on this tree). What inferno must
  // prove — the D report — is that the fight ENDS (no freeze), every
  // revive is announced with visible HP, and revived twins are
  // killable again. The fight ends in defeat at ~52s, so 120s is ample.
  timeout: 240000,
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
      timeoutMs: 120000,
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
    // (4103). A fight that never ends is the freeze — both twins dead
    // on screen, bar 0, no result. The result here is defeat (the seed
    // wipes at ~52s without the Lancers): what matters is that the
    // fight TERMINATES with a report, not that it is a victory —
    // victory on the same mechanic is proven by cylon-freeze (2271).
    assert.ok(fight.finished,
      `the fight must end in PrepareOver within the timeout; deaths=${JSON.stringify([...deaths])} revives=${JSON.stringify([...revives])} — the fight never ended (freeze)`);
    assert.ok(fight.report, 'BattleReportMsg (4103) must follow PrepareOver');
    // Both twins must have died at least once AND been killed again
    // after reviving: a revived twin that the client cannot see or hit
    // could never die twice. Repeated deaths prove the revived twins
    // are visible and killable.
    for (const twinId of twinIds) {
      assert.ok((deaths.get(twinId) || 0) >= 1, `twin ${twinId} must die at least once`);
    }
    assert.ok(twinRevives >= 2,
      `the revive cycle must run more than once (a revived twin must die again); twin revive heals ${twinRevives}`);
  } finally {
    client.disconnect();
  }
});
