'use strict';

// Regression for Diego's two Elemental Forest reports (2026-12-30):
//   (A) With gains, killing a small road mob showed an empty "Itens"
//       chest. The mob pays XP only — no chest. (Covered end-to-end by
//       the updated with-gains assertion in
//       server/forest-guard-fixes.integration.test.js, which fights node
//       227102 to completion and decodes the BattleReportMsg.)
//   (B) The last Boss, the Chaotic Gate (node 227107), opened with all
//       three Els at once. Exactly ONE El is drawn per entry.
// This file proves (B) live: fresh accounts enter HoH 9013 (easy, map
// 2271) and start the Gate fight; the BattlePrepareMsg must carry
// exactly one enemy hero, whose template is one of the three Els and
// whose max HP is that single El's Live (6,000,000) — not 18,000,000.
// Run: node --test server/forest-chest-els.integration.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const ADMIN_TOKEN = 'forest-chest-els-test-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The three Els of the easy Chaotic Gate (node 227107), from
// t_s_campaigndata / t_s_herotemplate: Fire of Chaos 3143, Wind of the
// Forgotten 3144, Electro of the Tempest 3145 — each Live 6,000,000.
const GATE_EL_TEMPLATE_IDS = [3143, 3144, 3145];
const GATE_EL_MAX_HP = 6000000;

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

// Minimal seed for a Gate entry: grade 160 (HoH 9013 needs 80), tutorial
// done, and a with-gains reward attempt available. No gear or admin maxes
// are needed — the test only reads the BattlePrepareMsg, it never fights.
function seedGateAccount(dataDir, userId) {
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
    // Max-rank Archer skills, so the account is a legal level-160 hero.
    gameState.skillTree = { 0: 20751, 1: 20851, 2: 20951, 3: 21051, 4: 21151 };
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(2, JSON.stringify(gameState), userId);
  } finally { db.close(); }
}

async function enterChaoticGate(client, dataDir, userId, label) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9013, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9013 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  // Node 227107 (Chaotic Gate, FixX 1689 / FixY 650). Walk straight to
  // it — the Hall no-gate rule lets any encounter be attacked directly —
  // then report the arrival until the battle opens.
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2271, armyId: userId, routes: [{ x: 1689, y: 650 }], gridStr: '' });
  const deadline = Date.now() + 120000;
  let arrived = false;
  while (Date.now() < deadline) {
    if (client.received.slice(before).some((p) => p.code === 157)) { arrived = true; break; }
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 227107 });
    await sleep(5000);
  }
  assert.ok(arrived, `${label}: the Chaotic Gate fight must open (BattlePrepareMsg 157)`);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  const enemyHeros = (prepare.heros || []).filter((entry) => Number(entry.side) === 2);
  const result = {
    enemyTemplateIds: enemyHeros.map((entry) => Number(entry.tempId)),
    enemyMaxHp: enemyHeros.map((entry) => Number(entry.maxHp)),
    enemyTotalHp: enemyHeros.reduce((sum, entry) => sum + Number(entry.maxHp), 0),
  };
  console.error(`[forest-chest-els] GATE ${label} ${JSON.stringify(result)}`);
  return result;
}

test('Chaotic Gate brings exactly one El per entry (HoH 9013 node 227107)', { timeout: 600_000 }, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'forest-chest-els-gate');
  const drawn = [];
  // Six fresh entries on the one server. The draw is random per entry,
  // so the live test asserts exactly-one-El every time plus that the
  // draw is not stuck on one El (at least 2 distinct across the runs);
  // the unit tests in server/campaign-battle.test.js prove with a fixed
  // random source that all three Els can be drawn.
  for (let entry = 1; entry <= 6; entry += 1) {
    const login = await registerAndLogin(baseUrl, `ef-gate-${entry}-${Date.now().toString(36)}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = account.userId;
    seedGateAccount(dataDir, userId);
    const client = new Client(`ef-gate-${entry}`, port);
    await client.connect(userId);
    try {
      const result = await enterChaoticGate(client, dataDir, userId, `entry-${entry}`);
      assert.equal(result.enemyTemplateIds.length, 1,
        `entry ${entry}: the Gate must bring exactly one El (brought ${result.enemyTemplateIds.join(',')})`);
      assert.ok(GATE_EL_TEMPLATE_IDS.includes(result.enemyTemplateIds[0]),
        `entry ${entry}: the drawn El must be one of 3143/3144/3145 (got ${result.enemyTemplateIds[0]})`);
      assert.equal(result.enemyTotalHp, GATE_EL_MAX_HP,
        `entry ${entry}: the lone El's HP must be its own Live (6,000,000), not the trio's 18,000,000 (got ${result.enemyTotalHp})`);
      drawn.push(result.enemyTemplateIds[0]);
    } finally {
      client.disconnect();
    }
    await sleep(300);
  }
  assert.ok(new Set(drawn).size >= 2,
    `the draw must vary across entries (drew: ${drawn.join(',')})`);
  console.error(`[forest-chest-els] GATE draws across 6 entries: ${drawn.join(',')}`);
});
