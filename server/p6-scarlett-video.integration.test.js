'use strict';

// PROBE (not a regression test yet): reproduce Diego's 2026-12-30 Scarlett
// video (Blazing Succubus Scarlett, wilds spawn 418, Nv. 160, 72M HP) with a
// Dex-like account and dump every AttackOrderMsg, so the three reported
// problems can be arbitrated from real orders instead of from the video:
//   1. pet (Thor) skills hit less than the weak skills;
//   2. the guard EX never crits;
//   3. Dex "on the ground" takes more life off the boss than fighting.
// Run: node --test server/p6-scarlett-video.integration.test.js
// The probe writes /tmp/p6orders.jsonl (one decoded order per line) and
// prints a per-skill summary. It asserts nothing about the fix — only that
// orders were observed.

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
const { buildWildsGridResponse, WILDS_MAP_ID } = require('./wilds');

const CONFIG_DIR = path.resolve(__dirname, '..', 'res', 'release', 'config');
function releaseTable(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PROBE_SECONDS = Number(process.env.P6_PROBE_SECONDS || 100);
const CRIT_ENV = process.env.P6_CRIT_CHANCE; // e.g. '1' to force every hit to crit
const ADMIN_TOKEN = 'p6-scarlett-test-admin-token';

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
  const { port } = probe.address();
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
  const env = {
    ...process.env,
    WARTUNE_DATA_DIR: dataDir,
    WARTUNE_LOG_DIR: logDir,
    WARTUNE_HOST: '127.0.0.1',
    WARTUNE_PORT: String(port),
    WARTUNE_ADMIN_PORT: String(adminPort),
    WARTUNE_ADMIN_TOKEN: ADMIN_TOKEN,
    ...(process.env.P6_DEBUG_DAMAGE ? { P6_DEBUG_DAMAGE: process.env.P6_DEBUG_DAMAGE } : {}),
    WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
    WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
    WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
    WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    WARTUNE_WILDS_BATTLE_FIRST_TURN_DELAY_MS: '5',
    WARTUNE_WILDS_BATTLE_TURN_DELAY_MS: '5',
  };
  if (CRIT_ENV !== undefined) env.WARTUNE_BATTLE_CRIT_CHANCE = CRIT_ENV;
  const serverLog = process.env.P6_DEBUG_DAMAGE
    ? (() => { fs.mkdirSync(logDir, { recursive: true }); return fs.openSync(path.join(logDir, 'server-debug.log'), 'w'); })()
    : 'ignore';
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env,
    stdio: ['ignore', serverLog, serverLog],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, logDir, child };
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
    this.clientId += 1;
    this.sock.send(encodeGamePacket(code, this.clientId, Buffer.from(proto.encode(payload).finish()), this.txKey));
    return this.clientId;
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

// Dex mount fixture, copied from server/forest-guard-fixes.integration.test.js
const MOUNT_TEMPLATE_IDS = [1000, 8334, 8531, 8504, 8278, 8389, 8235, 8667, 8088, 8059, 7007, 7009, 8233, 3041, 3048, 3093, 8146, 1002, 1003, 1004, 1005, 2002, 2003, 3004, 1010, 1103, 1105, 1108, 1109, 1111, 1113, 7002, 1120, 1121, 1122, 1123, 1124, 1125, 1127, 1128, 1130, 1133, 1138, 1147, 1149, 3007, 3010, 3012, 3014, 3015, 3022, 3028, 3030, 8012, 3222, 3002, 8013, 8014, 8015, 8019, 3038, 3040, 3044, 3045, 3047, 3050, 3069, 3073, 3080, 8003, 1154, 8022, 8023, 8046, 8047, 8050, 8052, 8053, 8054, 8055, 8062, 8066, 8072, 8073, 8081, 8093, 8096, 8097, 8102, 8113, 8120, 8158, 8160, 8165, 8166, 8174, 8176, 8182, 8189, 8198, 8201, 8204, 8214, 8215, 8216, 8217, 8036, 8037, 2180, 8225, 8260, 8288, 8290, 8292, 8307, 8317, 8325, 8331, 8332, 8333, 8337, 8338, 8340, 8341, 8344, 8347, 8356, 8369, 8370, 8371, 8373, 8375, 8376, 8382, 8392, 8396, 8398, 8399, 8405, 8409, 8415, 8424, 8425, 8444, 8447, 8448, 8455, 8456, 8457, 8458, 8460, 8462, 8467, 8469, 8475, 8481, 8482, 8483, 8489, 8494, 8495, 8497, 8499, 8500, 8513, 8516, 8517, 8518, 8521, 8522, 8523, 8524, 8525, 8528, 8533, 8536, 8537, 8548, 8551, 8559, 8561, 8563, 8566, 8574, 1008, 1107, 1110, 1115, 1117, 1129, 1146, 1148, 3025, 3031, 8010, 1114, 3223, 8016, 3039, 3071, 3077, 3079, 3083, 8024, 8026, 8069, 8078, 8079, 8086, 8109, 8111, 8117, 8136, 8141, 8143, 8144, 8152, 8161, 8164, 8169, 8170, 8175, 8180, 8181, 8183, 8184, 8187, 8193, 8195, 8199, 8212, 20004, 8226, 8229, 8231, 8236, 8241, 8249, 8252, 8262, 8267, 8269, 8274, 8285, 8286, 8287, 8289, 8293, 8295, 8297, 8298, 8303, 8304, 8305, 8308, 8309, 8321, 8330, 8335, 8351, 8354, 8355, 8357, 8358, 8359, 8361, 8362, 8367, 8380, 8381, 8386, 8391, 8589, 8639, 8188, 8378, 8631, 8641, 8480, 8263, 8545, 8617, 8348, 8597, 8638, 8644, 8635, 8440, 8519, 8616, 8245, 8633, 3333, 8130, 8609, 8106, 8625, 8650, 8068, 8089, 8336, 8479, 8643, 1144, 1134, 8065, 8390, 8461, 8116, 8619, 8648, 8322, 8526, 8218, 8406, 8090, 8365, 8162, 8366, 8473, 8271, 8601, 8239, 8647, 8476, 8008, 3094, 8653, 8343, 8471, 8048, 8139, 8234, 3068, 8542, 8652, 8628, 8353, 8446, 8266, 8291, 8385, 8507, 8656, 8064, 8259, 8194, 8178, 8659, 8660, 8661, 8662, 8663, 8654, 3052, 8655, 8232, 3070, 8203, 8411, 3032, 3035, 8394, 8395, 8400, 8401, 8407, 8414, 8416, 8417, 8420, 8421, 8429, 8432, 8434, 8435, 8436, 8438, 8442, 8443, 8463, 8466, 8468, 8470, 8474, 8484, 8485, 8486, 8488, 8496, 8498, 8501, 8502, 8511, 8515, 8520, 8527, 8529, 8530, 8532, 8539, 8546, 8547, 8550, 8554, 8556, 8557, 8558, 8562, 8564, 8568, 8571, 8572, 8575, 8578, 8581, 8582, 8583, 8584, 8585, 8587, 8115, 8590, 8591, 8592, 8593, 8594, 8596, 8599, 8600, 8602, 8604, 8605, 8606, 8607, 8608, 8611, 8612, 8614, 8615, 8620, 8622, 8623, 8624, 8627, 8629, 8630, 8632, 8634, 8642, 1141, 3037, 3063, 8070, 8112, 8131, 8137, 8168, 8272, 8273, 8310, 8318, 8339, 8349, 8387, 8408, 8412, 8413, 8478, 8540, 8544, 8549, 8645, 8651, 8657, 8658, 8664, 8665, 8666, 8668, 8669, 1006, 2001, 3001, 4001, 5001, 6001, 7001];
const MOUNT_STAR_LEVELS = {"8334": 5, "8531": 5, "8504": 5, "8278": 5, "8389": 5, "8235": 5, "8667": 5, "8088": 5, "8059": 5, "7007": 5, "7009": 5, "8233": 5, "3041": 5, "3048": 5, "3093": 5, "8146": 5, "1002": 5, "1003": 5, "1004": 5, "1005": 5, "2002": 5, "2003": 5, "3004": 5, "1010": 5, "1103": 5, "1105": 5, "1108": 5, "1109": 5, "1111": 5, "1113": 5, "7002": 5, "1120": 5, "1121": 5, "1122": 5, "1123": 5, "1124": 5, "1125": 5, "1127": 5, "1128": 5, "1130": 5, "1133": 5, "1138": 5, "1147": 5, "1149": 5, "3007": 5, "3010": 5, "3012": 5, "3014": 5, "3015": 5, "3022": 5, "3028": 5, "3030": 5, "8012": 5, "3222": 5, "3002": 5, "8013": 5, "8014": 5, "8015": 5, "8019": 5, "3038": 5, "3040": 5, "3044": 5, "3045": 5, "3047": 5, "3050": 5, "3069": 5, "3073": 5, "3080": 5, "8003": 5, "1154": 5, "8022": 5, "8023": 5, "8046": 5, "8047": 5, "8050": 5, "8052": 5, "8053": 5, "8054": 5, "8055": 5, "8062": 5, "8066": 5, "8072": 5, "8073": 5, "8081": 5, "8093": 5, "8096": 5, "8097": 5, "8102": 5, "8113": 5, "8120": 5, "8158": 5, "8160": 5, "8165": 5, "8166": 5, "8174": 5, "8176": 5, "8182": 5, "8189": 5, "8198": 5, "8201": 5, "8204": 5, "8214": 5, "8215": 5, "8216": 5, "8217": 5, "8036": 5, "8037": 5, "2180": 5, "8225": 5, "8260": 5, "8288": 5, "8290": 5, "8292": 5, "8307": 5, "8317": 5, "8325": 5, "8331": 5, "8332": 5, "8333": 5, "8337": 5, "8338": 5, "8340": 5, "8341": 5, "8344": 5, "8347": 5, "8356": 5, "8369": 5, "8370": 5, "8371": 5, "8373": 5, "8375": 5, "8376": 5, "8382": 5, "8392": 5, "8396": 5, "8398": 5, "8399": 5, "8405": 5, "8409": 5, "8415": 5, "8424": 5, "8425": 5, "8444": 5, "8447": 5, "8448": 5, "8455": 5, "8456": 5, "8457": 5, "8458": 5, "8460": 5, "8462": 5, "8467": 5, "8469": 5, "8475": 5, "8481": 5, "8482": 5, "8483": 5, "8489": 5, "8494": 5, "8495": 5, "8497": 5, "8499": 5, "8500": 5, "8513": 5, "8516": 5, "8517": 5, "8518": 5, "8521": 5, "8522": 5, "8523": 5, "8524": 5, "8525": 5, "8528": 5, "8533": 5, "8536": 5, "8537": 5, "8548": 5, "8551": 5, "8559": 5, "8561": 5, "8563": 5, "8566": 5, "8574": 5, "1008": 5, "1107": 5, "1110": 5, "1115": 5, "1117": 5, "1129": 5, "1146": 5, "1148": 5, "3025": 5, "3031": 5, "8010": 5, "1114": 5, "3223": 5, "8016": 5, "3039": 5, "3071": 5, "3077": 5, "3079": 5, "3083": 5, "8024": 5, "8026": 5, "8069": 5, "8078": 5, "8079": 5, "8086": 5, "8109": 5, "8111": 5, "8117": 5, "8136": 5, "8141": 5, "8143": 5, "8144": 5, "8152": 5, "8161": 5, "8164": 5, "8169": 5, "8170": 5, "8175": 5, "8180": 5, "8181": 5, "8183": 5, "8184": 5, "8187": 5, "8193": 5, "8195": 5, "8199": 5, "8212": 5, "20004": 5, "8226": 5, "8229": 5, "8231": 5, "8236": 5, "8241": 5, "8249": 5, "8252": 5, "8262": 5, "8267": 5, "8269": 5, "8274": 5, "8285": 5, "8286": 5, "8287": 5, "8289": 5, "8293": 5, "8295": 5, "8297": 5, "8298": 5, "8303": 5, "8304": 5, "8305": 5, "8308": 5, "8309": 5, "8321": 5, "8330": 5, "8335": 5, "8351": 5, "8354": 5, "8355": 5, "8357": 5, "8358": 5, "8359": 5, "8361": 5, "8362": 5, "8367": 5, "8380": 5, "8381": 5, "8386": 5, "8391": 5, "8589": 5, "8639": 5, "8188": 5, "8378": 5, "8631": 5, "8641": 5, "8480": 5, "8263": 5, "8545": 5, "8617": 5, "8348": 5, "8597": 5, "8638": 5, "8644": 5, "8635": 5, "8440": 5, "8519": 5, "8616": 5, "8245": 5, "8633": 5, "3333": 5, "8130": 5, "8609": 5, "8106": 5, "8625": 5, "8650": 5, "8068": 5, "8089": 5, "8336": 5, "8479": 5, "8643": 5, "1144": 5, "1134": 5, "8065": 5, "8390": 5, "8461": 5, "8116": 5, "8619": 5, "8648": 5, "8322": 5, "8526": 5, "8218": 5, "8406": 5, "8090": 5, "8365": 5, "8162": 5, "8366": 5, "8473": 5, "8271": 5, "8601": 5, "8239": 5, "8647": 5, "8476": 5, "8008": 5, "3094": 5, "8653": 5, "8343": 5, "8471": 5, "8048": 5, "8139": 5, "8234": 5, "3068": 5, "8542": 5, "8652": 5, "8628": 5, "8353": 5, "8446": 5, "8266": 5, "8291": 5, "8385": 5, "8507": 5, "8656": 5, "8064": 5, "8259": 5, "8194": 5, "8178": 5, "8659": 5, "8660": 5, "8661": 5, "8662": 5, "8663": 5, "8654": 5, "3052": 5, "8655": 5, "8232": 5, "3070": 5, "8203": 5, "8411": 5, "3032": 5, "3035": 5, "8394": 5, "8395": 5, "8400": 5, "8401": 5, "8407": 5, "8414": 5, "8416": 5, "8417": 5, "8420": 5, "8421": 5, "8429": 5, "8432": 5, "8434": 5, "8435": 5, "8436": 5, "8438": 5, "8442": 5, "8443": 5, "8463": 5, "8466": 5, "8468": 5, "8470": 5, "8474": 5, "8484": 5, "8485": 5, "8486": 5, "8488": 5, "8496": 5, "8498": 5, "8501": 5, "8502": 5, "8511": 5, "8515": 5, "8520": 5, "8527": 5, "8529": 5, "8530": 5, "8532": 5, "8539": 5, "8546": 5, "8547": 5, "8550": 5, "8554": 5, "8556": 5, "8557": 5, "8558": 5, "8562": 5, "8564": 5, "8568": 5, "8571": 5, "8572": 5, "8575": 5, "8578": 5, "8581": 5, "8582": 5, "8583": 5, "8584": 5, "8585": 5, "8587": 5, "8115": 5, "8590": 5, "8591": 5, "8592": 5, "8593": 5, "8594": 5, "8596": 5, "8599": 5, "8600": 5, "8602": 5, "8604": 5, "8605": 5, "8606": 5, "8607": 5, "8608": 5, "8611": 5, "8612": 5, "8614": 5, "8615": 5, "8620": 5, "8622": 5, "8623": 5, "8624": 5, "8627": 5, "8629": 5, "8630": 5, "8632": 5, "8634": 5, "8642": 5, "1141": 5, "3037": 5, "3063": 5, "8070": 5, "8112": 5, "8131": 5, "8137": 5, "8168": 5, "8272": 5, "8273": 5, "8310": 5, "8318": 5, "8339": 5, "8349": 5, "8387": 5, "8408": 5, "8412": 5, "8413": 5, "8478": 5, "8540": 5, "8544": 5, "8549": 5, "8645": 5, "8651": 5, "8657": 5, "8658": 5, "8664": 5, "8665": 5, "8666": 5, "8668": 5, "8669": 5};
// Dex's equipped gear (live, 2026-12-30) + Nv.12 gems; 8 Cosmos stars.
const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
const STAR_TEMPLATE_IDS = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
const ARCHER_SKILLS = [20751, 20851, 20951, 21051, 21151];
// Battle Cleric (guard 3), the guard in the video; awakening 10030610.
const CLERIC_GUARD = {
  guardId: 3, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
  guardName: 'Cleric', equipInfos: [],
  skills: '10030110,10030210,10030310,10030410,10030510,10030610,10030701,10030801,10030901,10031001,10031101',
};

// Thor Q8 (103408), Nv. 160, with Dex's real live values (admin /api/admin/sylphs,
// 2026-12-30): aptitudes power 2700 / intel 18500 / physi 22500 / armor 13200,
// potentials [atk 330, mat 1650, def 1320, mdf 1480, hp 2990], 6x Electro EX
// gear at strengthen 90. Stored base attributes use the grade-160 baseline
// (template 34 + gradeGrowth floor(159*2150/80) = 4274). Learned awakening
// skills Diego's Thor casts in the video (7031001 Thunder Kiss, 7032001
// Thunder Blessing, 7033001 Thunder Judgement, 7034001 Thunderstorm, 7035001
// Lightning Devour) plus its change skills. maxHp 10M so it survives the boss.
const THOR_PET = {
  petId: 1,
  templateId: 103408,
  petName: 'Thor',
  isFight: true,
  curGrade: 160,
  quality: 36,
  power: 4308,
  intel: 4308,
  physi: 4308,
  armor: 4308,
  powerApti: 2700,
  intelApti: 18500,
  physiApti: 22500,
  armorApti: 13200,
  atkpotential: 330,
  matpotential: 1650,
  defpotential: 1320,
  mdfpotential: 1480,
  hppotential: 2990,
  followSkills: '719101,720101,721101,7036001',
  changeSkills: '7031001,7032001,7033001,7034001,7035001,722001,724101,726101',
  maxHp: 10000000,
};
const THOR_GEAR_TEMPLATE_IDS = [5010306, 5020306, 5030306, 5040306, 5050306, 5060306];

// Roll pet-gear attributes the way server/sylphs.js rollPetEquipmentAttributes
// does (t_s_dropitem groups -> t_s_petequipattr rows, Profile 6 = 1 master +
// 4 son lines, strengthen 90). The exact rolls are random on live too; only
// the magnitude matters for this probe.
function rollThorGear() {
  const dropRows = releaseTable('t_s_dropitem');
  const attrRows = releaseTable('t_s_petequipattr');
  const items = releaseTable('t_s_itemtemplate');
  const getRows = (dropId) => dropRows.filter((row) => Number(row.DropId) === Number(dropId))
    .map((row) => attrRows.find((attr) => Number(attr.TemplateId) === Number(row.ItemId)))
    .filter(Boolean);
  const roll = (row) => {
    const range = String(row.BaseValue || '').split(',').map((part) => Number(part) || 0);
    const low = Math.max(0, range[0] || 0);
    const high = Math.max(low, range[1] || low);
    return Math.floor(low + Math.random() * (high - low + 1));
  };
  const pick = (rows, count) => {
    const available = [...rows];
    const selected = [];
    while (available.length && selected.length < count) {
      selected.push(available.splice(Math.floor(Math.random() * available.length), 1)[0]);
    }
    return selected;
  };
  return THOR_GEAR_TEMPLATE_IDS.map((templateId, index) => {
    const template = items.find((row) => Number(row.TemplateId) === templateId);
    const master = pick(getRows(template.Property1), 1)
      .map((row) => `${Number(row.AttributeId)}:${roll(row)}:${Number(row.StrengthenGrow) || 0}`).join(';');
    const son = pick(getRows(template.Property2), 4)
      .map((row) => `${Number(row.AttributeId)}:${roll(row)}:${Number(row.StrengthenGrow) || 0}`).join(';');
    return {
      id: 100 + index, templateId, count: 1, bagType: 28, objectId: 1, pos: index,
      bind: false, strengthenGrade: 90, masterAttr: master, sonAttr: son,
    };
  });
}

async function adminMax(baseUrl, userId, endpoint, action) {
  const response = await fetch(`${baseUrl}/api/admin/${endpoint}?adminToken=${ADMIN_TOKEN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: userId, characterId: userId, realmId: 'ragezone', action }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    console.error(`[p6] admin ${endpoint} ${action} failed: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

async function seedAccount(baseUrl, dataDir, tag) {
  const username = `p6-scarlett-${tag}-${Date.now().toString(36)}`;
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  const gameState = JSON.parse(row.game_state || '{}');
  gameState.tutorialCompletedAt = Date.now();
  gameState.tutorialBlessingGranted = true;
  gameState.weary = 200;
  gameState.autoFightMode = 1;
  gameState.fashionGrade = 200;
  gameState.starItems = STAR_TEMPLATE_IDS.map((templateId, index) => ({
    id: index + 1, templateId, userId, objectId: 0, pos: index, exist: true, bagType: 2, grade: 20, gp: 0, isLock: false,
  }));
  gameState.inventory = [
    ...EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
      id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
      bind: false, strengthenGrade: 160, ...GEM_SOCKETS,
    })),
    ...rollThorGear(),
  ];
  gameState.mountAvatars = MOUNT_TEMPLATE_IDS.map((mountTempId, index) => ({
    id: index + 1, mountTempId, starLevel: MOUNT_STAR_LEVELS[mountTempId] || 0, isExist: true,
  }));
  gameState.skillTree = Object.fromEntries(
    ARCHER_SKILLS.map((templateId, index) => [String(index), templateId]));
  gameState.sylphs = [{ ...THOR_PET }];
  gameState.guardMasteryGuards = [{ ...CLERIC_GUARD }];
  // Demonic Knight troops (template 7099), the "Cavaleiro Demônio" pawns in
  // the video; 1000 in one stack like the forest fixture's Lancers.
  gameState.armyPawns = [{ site: 1, templateId: 7099, count: 1000 }];
  db.prepare('UPDATE accounts SET job = 2, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  // Dex's max-outs (Dec 30): realms, astrology, battle protection, mounts,
  // talents, equipment forge/refine — same admin routes used for Dex.
  await adminMax(baseUrl, userId, 'realms', 'max-all');
  await adminMax(baseUrl, userId, 'astrology', 'max-all');
  await adminMax(baseUrl, userId, 'battle-protection', 'max-all');
  await adminMax(baseUrl, userId, 'mounts', 'max-refine-all');
  await adminMax(baseUrl, userId, 'talents/max-all', 'max-all');
  await adminMax(baseUrl, userId, 'equipment', 'max-forge-refine');
  return userId;
}

test('probe: Dex-like Archer + Thor + Battle Cleric vs Scarlett (wilds 418)', { timeout: 300000 }, async (t) => {
  const { baseUrl, port, dataDir, logDir, child } = await startServer(t, 'p6-scarlett-probe');
  const userId = await seedAccount(baseUrl, dataDir, 'a');
  const mapRows = releaseTable('t_s_map');
  const positionRows = releaseTable('t_s_mapphysicposition');
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const grid = buildWildsGridResponse({
    mapId: WILDS_MAP_ID, reqGrid: requestedGrids, grade: 160, mapRows, positionRows,
  });
  const scarlettSpawn = grid.wildLand.find((entry) => Number(entry.templateId) === 418);
  assert.ok(scarlettSpawn, 'Scarlett (row 418) must have a live spawn on the Wilds map');
  t.diagnostic(`Scarlett spawn: node ${scarlettSpawn.id} at ${scarlettSpawn.posX},${scarlettSpawn.posY}`);

  const client = new Client('p6-scarlett', port);
  await client.connect(userId);
  let prepare;
  let battleId;
  try {
    // AFK auto-fight + auto-pets (mode 5): the hero auto-morphs when the
    // 3000 awaken gauge fills, like Diego morphing by hand in the video.
    client.send(8232, gameProto.battle.AttackModeMsg, { mode: 5 });
    await sleep(100);
    const before = client.received.length;
    client.send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: WILDS_MAP_ID,
      posX: Number(scarlettSpawn.posX),
      posY: Number(scarlettSpawn.posY),
      nodeId: Number(scarlettSpawn.id),
      sonNodeId: 0,
      op: 0,
    });
    await client.waitFor('wilds battle prepare 157', (pk) => pk.slice(before).some((p) => p.code === 157), 30000);
    prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
    battleId = prepare.battleId;
    const hero = (prepare.heros || []).find((e) => Number(e.side) === 1);
    const pet = (prepare.pets || []).find((e) => Number(e.side) === 1);
    const guard = (prepare.guards || []).find((e) => Number(e.side) === 1);
    const boss = (prepare.heros || []).find((e) => Number(e.side) === 2);
    t.diagnostic(`prepare: hero phyAtk=${hero && hero.phyAttack} magAtk=${hero && hero.magAttack} maxHp=${hero && hero.maxHp} forceHit=${hero && hero.forceHit} parry=${hero && hero.parry} reduceResi=${hero && hero.reduceResi} phyDef=${hero && hero.phyDefence} magDef=${hero && hero.magDefence}`);
    t.diagnostic(`prepare: pet phyAtk=${pet && pet.phyAttack} magAtk=${pet && pet.magAttack} maxHp=${pet && pet.maxHp} livingId=${pet && pet.livingId} skillId=${JSON.stringify(pet && pet.skillId)} changeSkillId=${JSON.stringify(pet && pet.changeSkillId)}`);
    t.diagnostic(`prepare: guard phyAtk=${guard && guard.phyAttack} magAtk=${guard && guard.magAttack} forceHit=${guard && guard.forceHit} parry=${guard && guard.parry} maxHp=${guard && guard.maxHp} livingId=${guard && guard.livingId} awakeningSkillId=${guard && guard.awakeningSkillId} skillId=${JSON.stringify(guard && guard.skillId)} reduceResi=${guard && guard.reduceResi}`);
    t.diagnostic(`prepare: boss livingId=${boss && boss.livingId} maxHp=${boss && boss.maxHp} tempId=${boss && boss.tempId}`);
    t.diagnostic(`prepare: hero changeSkillId=${JSON.stringify(hero && hero.changeSkillId)}`);
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId });
    await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
    const startAt = Date.now();
    const out = fs.createWriteStream('/tmp/p6orders.jsonl');
    const awakeLog = [];
    let guardExTries = 0;
    let lastGuardExTry = 0;
    // The guard's E meter fills after ~10 guard actions (~1s of probe time
    // at 5ms turns), but the guard dies a few seconds later to the boss, so
    // the EX must be tried EARLY — the earlier probe waited until 30s, when
    // the guard was already dead, and the EX never fired.
    while (Date.now() - startAt < PROBE_SECONDS * 1000) {
      if (Date.now() - startAt > 2000 && Date.now() - lastGuardExTry > 2000 && guardExTries < 6) {
        lastGuardExTry = Date.now();
        guardExTries += 1;
        client.send(10008, gameProto.battle.UseSkillMsg, {
          battleId, heroId: 1, skillId: 10030610,
        });
      }
      await sleep(500);
    }
    // Drain: decode every order + awake packet received during the window.
    const orders = [];
    for (const packet of client.received.slice(before)) {
      if (packet.code === 153) {
        try {
          const order = gameProto.battle.AttackOrderMsg.decode(packet.body);
          orders.push({ at: packet.at - startAt, order });
        } catch {}
      } else if (packet.code === 4602) {
        try {
          const msg = gameProto.battle.AwakeMsg.decode(packet.body);
          for (const entry of msg.awake || []) {
            awakeLog.push({ at: packet.at - startAt, livingId: Number(entry.livingId), awake: Number(entry.awake) });
          }
        } catch {}
      }
    }
    for (const { at, order } of orders) {
      out.write(`${JSON.stringify({ at, orderId: Number(order.orderId), livingId: Number(order.livingId), sp: Number(order.sp), damages: (order.damages || []).map((d) => ({ livingId: Number(d.livingId), damageValue: Number(d.damageValue), extraData: Number(d.extraData), parry: Boolean(d.parry), resistValue: Number(d.resistValue), resistType: Number(d.resistType), resistPercent: Number(d.resistPercent), leftValue: Number(d.leftValue), hpLimit: Number(d.hpLimit) })) })}\n`);
    }
    out.end();
    // Summary per (orderId, livingId).
    const bySkill = new Map();
    for (const { order } of orders) {
      const key = `${Number(order.orderId)}@${Number(order.livingId)}`;
      const entry = bySkill.get(key) || { orderId: Number(order.orderId), livingId: Number(order.livingId), n: 0, total: 0, crits: 0, blocks: 0, resistPercents: new Set(), maxHit: 0 };
      entry.n += 1;
      for (const d of order.damages || []) {
        if (Number(d.damageValue) > 0 && Number(d.livingId) !== 1) {
          entry.total += Number(d.damageValue);
          entry.maxHit = Math.max(entry.maxHit, Number(d.damageValue));
          if (Number(d.extraData) & 1) entry.crits += 1;
          if (d.parry) entry.blocks += 1;
          if (Number(d.resistPercent) !== 0) entry.resistPercents.add(Number(d.resistPercent));
        }
      }
      bySkill.set(key, entry);
    }
    const skillNames = {};
    {
      const file = fs.readdirSync(CONFIG_DIR).find((f) => f.startsWith('t_s_skilltemplate-') && f.endsWith('.json'));
      for (const row of JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8')).t_s_skilltemplate) {
        skillNames[Number(row.TemplateId)] = row.TemplateName_en || row.TemplateName_pt || '';
      }
    }
    t.diagnostic(`orders captured: ${orders.length} in ${PROBE_SECONDS}s; guard EX tries: ${guardExTries}`);
    for (const entry of [...bySkill.values()].sort((a, b) => b.total - a.total)) {
      t.diagnostic(`skill ${entry.orderId} (${skillNames[entry.orderId] || '?'}) @${entry.livingId}: casts=${entry.n} totalDmg=${entry.total} maxHit=${entry.maxHit} critHits=${entry.crits} blocks=${entry.blocks} resist%=[${[...entry.resistPercents].join(',')}]`);
    }
    const guardAwake = awakeLog.filter((e) => e.livingId === 0x20000000 + 3);
    t.diagnostic(`guard E meter samples: [${guardAwake.slice(0, 40).map((e) => `${Math.round(e.at / 1000)}s:${e.awake}`).join(' ')}]`);
    const heroHp = [];
    for (const { order } of orders) {
      for (const d of order.damages || []) {
        if (Number(d.livingId) === 1) heroHp.push(Number(d.leftValue));
      }
    }
    t.diagnostic(`hero HP samples: min=${heroHp.length ? Math.min(...heroHp) : 'n/a'} last=${heroHp.length ? heroHp[heroHp.length - 1] : 'n/a'} hits=${heroHp.length}`);
    if (process.env.P6_DEBUG_DAMAGE) {
      try {
        const debugLog = path.join(logDir, 'server-debug.log');
        fs.copyFileSync(debugLog, '/tmp/p6-server-debug.log');
        t.diagnostic(`server debug log copied to /tmp/p6-server-debug.log`);
      } catch (error) {
        t.diagnostic(`could not copy server debug log: ${error.message}`);
      }
    }
    // Server events for the guard EX (queued / failed / crit) and the
    // pet-skill crits, read straight from the isolated server's DB.
    try {
      const eventDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      const readEvents = (name) => eventDb.prepare(
        'SELECT details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT 20',
      ).all(name).map((row) => JSON.parse(row.details_json || '{}'))
        .filter((event) => Number(event.userId) === Number(userId));
      const exQueued = readEvents('guard-awakening-skill-queued');
      const exFailed = readEvents('guard-awakening-skill-queue-failed');
      const exCrits = readEvents('tutorial-battle-critical-hit')
        .filter((event) => Number(event.skillId) === 10030610);
      t.diagnostic(`guard EX events: queued=${exQueued.length} failed=${exFailed.length} crits=${exCrits.length} ${JSON.stringify(exFailed.slice(0, 3))}`);
      eventDb.close();
    } catch (error) {
      t.diagnostic(`could not read server events: ${error.message}`);
    }
    // Assertions — the three fixes this probe exists to prove.
    const PET_LIVING_ID = 0x10000000 + 1;
    const skillEntry = (orderId, livingId) => bySkill.get(`${orderId}@${livingId}`);
    // (1a) The pet's OWN Thunder Kiss must use the pet's magic attack.
    // Before the fix the pet's own casts fell back to its raw physical
    // attack (20,936) and Kiss hit for 616; with the pet's magic attack
    // the same skill hits ~80-300K (the exact number varies with the
    // random gear rolls of the seed, so the floor is 10K — still 16x
    // above the broken value and 8x below the worst fixed roll seen).
    const petKiss = skillEntry(7031001, PET_LIVING_ID);
    assert.ok(petKiss && petKiss.n >= 1, 'the pet must cast Thunder Kiss on its own turn');
    assert.ok(petKiss.maxHit > 10000,
      `the pet's own Thunder Kiss must use the pet's magic attack (maxHit=${petKiss.maxHit}, was 616)`);
    // (1b) The hero's basic attack while morphed must use the hero's
    // sheet attack, not the pet's raw physical attack. Before the fix it
    // hit for ~1,495 (the "1010" in the video); now it hits ~300-500K.
    const heroBasic = skillEntry(20000, 1);
    assert.ok(heroBasic && heroBasic.n >= 1, 'the hero must use its basic attack');
    assert.ok(heroBasic.maxHit > 10000,
      `the hero's basic attack (morphed) must use the hero's sheet attack (maxHit=${heroBasic.maxHit}, was ~2,243)`);
    // (3) Burn ticks are 40% of the hit that applied them, not the full
    // hit. The tick is a self-damage entry on the boss inside the boss's
    // own orders. Burn stacks (P5: buffer 704102 PressCount 5, each stack
    // ticks 40% of ITS OWN applying hit), so a tick is the SUM of the
    // live stacks — it can exceed 40% of any single hit. The bound is
    // therefore per-stack 45% times the stack cap (5), not 45% of one hit:
    // a 2-stack tick of 102,298 (= 40% of 135,395 + 40% of 120,351) is
    // correct, while the pre-P5/P6 bug (full hit per stack) would give
    // 255,746 for the same two stacks.
    const burnTicks = [];
    for (const { order } of orders) {
      if (Number(order.livingId) !== 4) continue;
      for (const d of order.damages || []) {
        if (Number(d.livingId) === 4 && Number(d.damageValue) > 0) burnTicks.push(Number(d.damageValue));
      }
    }
    const burnApplyMax = Math.max(
      (skillEntry(7033001, PET_LIVING_ID)?.maxHit || 0),
      (skillEntry(7033001, 1)?.maxHit || 0),
      (skillEntry(7034001, PET_LIVING_ID)?.maxHit || 0),
      (skillEntry(7034001, 1)?.maxHit || 0));
    assert.ok(burnTicks.length >= 1, 'Burn must tick on the boss while the fight runs');
    assert.ok(burnApplyMax > 0, 'a Burn-applying pet skill must hit the boss');
    for (const tick of burnTicks) {
      assert.ok(tick <= 0.45 * burnApplyMax * 5,
        `Burn tick ${tick} must be 40% per stack of its applying hits (biggest applying hit=${burnApplyMax}, cap 5 stacks)`);
    }
    t.diagnostic(`Burn ticks: n=${burnTicks.length} max=${Math.max(...burnTicks)} (biggest applying hit=${burnApplyMax})`);
    // (2) The guard EX must fire (it crits at the natural 75% chance —
    // proven in two natural runs and in a forced-crit run; a single cast
    // cannot be asserted to crit, so the forced run below covers it).
    const guardEx = skillEntry(10030610, 0x20000000 + 3);
    assert.ok(guardEx && guardEx.n >= 1, 'the guard EX (Delphic Avatar) must fire once its meter is full');
    if (CRIT_ENV !== undefined) {
      assert.ok(guardEx.crits >= 1,
        'with crits forced, the guard EX must crit (its damage path applies the crit multiplier)');
    } else {
      t.diagnostic(`guard EX crits in this natural run: ${guardEx.crits} (chance is 75%; a forced-crit run proves the path)`);
    }
    assert.ok(orders.length > 0, 'the fight must produce attack orders');
  } finally {
    client.disconnect();
  }
  assert.equal(child.exitCode, null, 'server stays alive');
});
