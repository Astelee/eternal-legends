'use strict';

// Regression test for the multi-quest tutorial tracker (Dec 27, 2026):
// a brand-new character's tracker showed FOUR quests at once —
// "[Principal] Passagem Enna" (10), "[Principal] (0/1)", "[Principal]
// (0/20)" and "[Principal] Dentes de Worg (0/8)" — instead of only the
// current tutorial quest, and Autodirigir followed the wrong one (its
// target is not on the tutorial map).
//
// Root cause: on first load the bundled client requests EVERY available
// IsAuto quest (5012 U_C_QUEST_ADD, via requestCanAcceptTask ->
// getAvailableTasks), and the server accepted them all, because dozens of
// quests (21, 55, 90, 100, 102, 191, 229, ...) have NeedMinLevel 1, no
// prerequisites and the 2000-01-01 date sentinel. ensureTutorialQuest only
// guarantees ONE tutorial quest; it never removed the non-tutorial ones,
// and questUpdatePayload sent them all, so the client displayed them.
//
// Fix: during the tutorial (before tutorialCompletedAt) the server
// (a) refuses non-tutorial quests in acceptRequestedQuests and
// (b) drops non-tutorial quests from the active list in questUpdatePayload,
// so the 112 carries ONLY the current tutorial quest. After the tutorial
// the gate lifts and the quests become acceptable again.

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  let lastError = 'server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

function markTutorialComplete(databasePath, userId) {
  const database = new DatabaseSync(databasePath);
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.questProgress = { active: [], completed: [10, 20, 30, 40, 45, 50, 60] };
    database.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally {
    database.close();
  }
}

function questIdsIn112(packet) {
  return gameProto.quest.QuestUpdatedRspMsg.decode(packet.body).quest
    .map((quest) => Number(quest.templateId));
}

test('during the tutorial the 112 carries only the current tutorial quest', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-quest-tutorial-only-'));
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const diagnostics = () => output;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  const connectAndLogin = async (userId) => {
    const sock = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    sock.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      sock.addEventListener('open', resolve, { once: true });
      sock.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    sock.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.ok(packet.length >= 20, `short protocol packet (${packet.length} bytes)`);
        assert.equal(packet.readUInt16BE(0), 29099, 'protocol packet has the expected magic');
        assert.equal(packet.readUInt16BE(2), packet.length, 'protocol packet length matches');
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet), 'protocol checksum matches');
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetErrors.push(error);
      }
    });
    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = Buffer.from(proto.encode(payload).finish());
      sock.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');
    return { socket: sock, send };
  };

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const guestResponse = await registerAndLogin(baseUrl, 'quest-tutorial-only');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();

    const session = await connectAndLogin(account.userId);
    socket = session.socket;

    // The bundled client requests every available IsAuto quest on first
    // load. Simulate that: tutorial quests 10/20 plus the unrelated
    // level-1 quests that used to flood the tracker (21, 55, 90, 100,
    // 191, 229).
    const beforeRequest = received.length;
    session.send(5012, gameProto.quest.QuestAddedMsg, { questId: [10, 20, 21, 55, 90, 100, 191, 229] });
    await waitForPackets(received, (packets) => packets.slice(beforeRequest)
      .some((packet) => packet.code === 112),
    child, diagnostics, 'quest list after the client requests all IsAuto quests');
    const first112 = received.slice(beforeRequest).find((packet) => packet.code === 112);
    assert.deepEqual(questIdsIn112(first112), [10],
      'the 112 after the IsAuto request carries only tutorial quest 10');

    // A load request must also return only the tutorial quest, and the
    // persisted active list must have been cleaned of the non-tutorial
    // quests.
    const beforeLoad = received.length;
    session.send(8224, gameProto.player.PlayerDataMsg, { quest: true });
    await waitForPackets(received, (packets) => packets.slice(beforeLoad)
      .some((packet) => packet.code === 112),
    child, diagnostics, 'quest list on load');
    const load112 = received.slice(beforeLoad).find((packet) => packet.code === 112);
    assert.deepEqual(questIdsIn112(load112), [10],
      'the 112 on load carries only tutorial quest 10');
    assert.deepEqual(
      readAccount(databasePath, account.userId).gameState.questProgress.active
        .map((entry) => Number(entry.templateId)),
      [10],
      'persisted active list holds only tutorial quest 10',
    );
    assert.deepEqual(packetErrors, []);

    // After the tutorial the gate must lift: mark it complete in the
    // database, reconnect (fresh session reads the stored state), and
    // quest 90 must be accepted.
    markTutorialComplete(databasePath, account.userId);
    try { socket.close(); } catch {}
    await new Promise((resolve) => setTimeout(resolve, 300));
    const session2 = await connectAndLogin(account.userId);
    socket = session2.socket;
    const beforePost = received.length;
    session2.send(5012, gameProto.quest.QuestAddedMsg, { questId: [90] });
    await waitForPackets(received, (packets) => packets.slice(beforePost)
      .some((packet) => packet.code === 112
        && questIdsIn112(packet).includes(90)),
    child, diagnostics, 'quest 90 accepted after the tutorial');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
