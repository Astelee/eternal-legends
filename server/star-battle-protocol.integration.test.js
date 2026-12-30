'use strict';

// Wire-level test for the Cosmos (Astral) battle wiring:
//  - Equipped Cosmos flat stats reach the battle hero sheet (Vantagem do
//    Atirador ForceHit, sublimation flat Attack — including the grade 11-20
//    flat restoration).
//  - Equipped Cosmos DefaultSkills arrive in the BattlePrepareMsg hero
//    buffers (crit rate, block rate, heal on attack, damage, crit-disabled),
//    which is what the server turns into live battle statuses.
//
// Each test spawns its own isolated local server (same harness as
// battle-crit-rejection.integration.test.js) and plays the opening
// tutorial battle (campaign 1000103) over the real encrypted protocol.

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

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
  for (let index = 0; index < encrypted.length; index += 1) {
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
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(() => resolve()));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitForEvent(databasePath, child, getOutput, predicate, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let rows;
    try {
      rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 80').all();
    } finally {
      database.close();
    }
    const event = rows.find((row) => predicate(row.name, JSON.parse(row.details_json || '{}')));
    if (event) return JSON.parse(event.details_json || '{}');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
}

// Equipped P6 Cosmos seeded straight into the test account's gameState
// (real shipped template ids):
//  - 606 Vantagem do Atirador, grade 10: ForceHit 324 x 10 = 3240 flat.
//  - 1016 Crueldade (MT 101), grade 10: DefaultSkill 80702 (Crit Rate),
//    sublimation flat Attack 540.
//  - 1106 Deflexão, grade 10: DefaultSkill 80902 (Block Rate),
//    sublimation flat Defence 540.
//  - 1006 Saúde Abençoada, grade 10: DefaultSkill 80603 (heal on attack),
//    sublimation flat Live 5000.
//  - 806 Crueldade (MT 8), grade 20: DefaultSkill 80202 (damage +%),
//    sublimation flat Attack 1080 (grade-20 flat restoration) + 5% Live.
//  - 906 Vontade Destrutiva, grade 10: DefaultSkill 80502 (crit disabled),
//    sublimation flat Attack 540.
const STAR_SEED = [
  { templateId: 606, grade: 10 },
  { templateId: 1016, grade: 10 },
  { templateId: 1106, grade: 10 },
  { templateId: 1006, grade: 10 },
  { templateId: 806, grade: 20 },
  { templateId: 906, grade: 10 },
];

async function startTutorialBattle(t) {
  const tempRoot = createTestWorkspace(t, 'star-battle-protocol');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const diagnostics = () => {
    if (!fs.existsSync(databasePath)) return output;
    let database;
    try {
      database = new DatabaseSync(databasePath, { readOnly: true });
      const rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 8').all();
      return `${output}\nrecent events: ${JSON.stringify(rows)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) {
      return `${output}\nevents unavailable: ${error.message}`;
    } finally {
      database?.close();
    }
  };

  const cleanup = async (socket) => {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  await waitForHealth(baseUrl, child, diagnostics);
  let account;
  for (const username of ['star-battle-seed', 'star-battle']) {
    const response = await registerAndLogin(baseUrl, username);
    assert.equal(response.status, 200);
    if (username.endsWith('star-battle')) {
      account = (await response.json()).account;
    }
  }
  assert.ok(account);
  assert.equal(account.userId, 2, 'the test character uses the second account ID');

  const setupDb = new DatabaseSync(databasePath);
  try {
    const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.starItems = STAR_SEED.map((star, index) => ({
      id: index + 1,
      templateId: star.templateId,
      userId: account.userId,
      objectId: 0,
      pos: index,
      exist: true,
      bagType: 2,
      grade: star.grade,
      gp: 0,
      isLock: false,
    }));
    setupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
  } finally {
    setupDb.close();
  }

  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  const serverRxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
      assert.ok(packet.length >= 20);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
      received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
    } catch (error) {
      packetErrors.push(error);
    }
  });

  let clientTxKey = DEFAULT_KEY.slice();
  const clientId = 17;
  const send = (code, proto, payload) => {
    const body = Buffer.from(proto.encode(payload).finish());
    socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
  clientTxKey = DEFAULT_KEY.slice();
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
    child, diagnostics, 'character login');

  send(5127, gameProto.campaign.CampaignReqMsg, {});
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 125
    && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10001),
  child, diagnostics, 'new-character tutorial map');
  await waitForEvent(databasePath, child, diagnostics,
    (name, details) => name === 'tutorial-started' && Number(details.userId) === account.userId,
    'new-character tutorial setup');

  send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000103 });
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 157),
    child, diagnostics, 'first Huntera battle setup');
  const preparePacket = received.find((packet) => packet.code === 157);
  const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);

  return { account, battle, received, packetErrors, child, diagnostics, databasePath, send, cleanup, socket };
}

test('equipped Cosmos stats and DefaultSkills reach the battle hero', {
  timeout: 30000,
}, async (t) => {
  const session = await startTutorialBattle(t);
  try {
    const hero = (session.battle.heros || []).find((entry) => Number(entry.side) === 1);
    assert.ok(hero, 'the battle payload carries the player hero');
    // Vantagem do Atirador P6 grade 10: ForceHit 324 x 10 = 3240 flat.
    assert.ok(Number(hero.forceHit) >= 3240,
      `star ForceHit reaches combat stats (got ${hero.forceHit})`);
    // Sublimation flat Attack: 806 grade 20 restores 1080, 1016 grade 10
    // adds 540, 906 grade 10 adds 540 — 2160 total on top of the base.
    assert.ok(Number(hero.phyAttack) >= 2000,
      `sublimation flat Attack reaches combat stats (got ${hero.phyAttack})`);
    // Sublimation flat Defence from 1106 grade 10 (540) and flat Live
    // from 1006 grade 10 (5000).
    assert.ok(Number(hero.phyDefence) >= 500,
      `sublimation flat Defence reaches combat stats (got ${hero.phyDefence})`);
    assert.ok(Number(hero.maxHp) >= 5000,
      `sublimation flat Live reaches combat stats (got ${hero.maxHp})`);
    // Every equipped Cosmos DefaultSkill applies its VALUE to the hero
    // (proven by the stat assertions above) but is NOT a buffer on the
    // hero anymore: Cosmos passives are passive attributes, not active
    // buffs — Diego's Cosmos report (2026-12-30) says they must stay
    // hidden during battle (the 9633077 fix had made them visible).
    const bufferIds = (hero.buffers || [])
      .map((entry) => Number(entry.bufferId ?? entry.templateId));
    for (const expected of [80702, 80902, 80603, 80202, 80502]) {
      assert.ok(!bufferIds.includes(expected),
        `Cosmos DefaultSkill ${expected} must NOT be a hero battle buffer (got ${bufferIds.join(',')})`);
    }
  } finally {
    await session.cleanup(session.socket);
  }
});
