'use strict';

// Regression test for the multi-quest city tracker (Dec 27, 2026): after
// finishing the tutorial and reaching the city, the tracker showed ALL
// main quests at once — "[Principal] (0/1)", "[Principal] (0/20)",
// "[Principal] Dentes de Worg (0/8)", "[Principal] Pilhar uma Cidade
// Hostil (0/1)", ... — instead of only the current main quest, one at a
// time.
//
// Root cause: the tutorial fix (2b536bc) gated acceptRequestedQuests and
// cleaned progress.active only while the tutorial was unfinished. Once the
// tutorial was done the gate lifted, and the client requests every
// available IsAuto quest on load (5012 U_C_QUEST_ADD, via
// requestCanAcceptTask -> getAvailableTasks). The server accepted them all,
// because dozens of quests (21, 55, 90, 100, 102, 191, 229, ...) have
// NeedMinLevel 1, no prerequisites and the 2000-01-01 date sentinel.
// ensureWorgQuest only sequences the local mainline (51, 52, 70, ...);
// it never removed the unrelated quests, and questUpdatePayload sent them
// all, so the client displayed them.
//
// Fix: after the tutorial (a) a bulk 5012 request only yields the current
// main quest (the next uncompleted mainline quest whose prerequisites are
// met), and (b) questUpdatePayload drops bulk-accepted active quests that
// are not the current main quest, not mainline, not class-advancement and
// not one the player has made progress on. A quest the player deliberately
// accepted with a targeted (single-id) request is never dropped. Quest 51
// ("Melhorar a Prefeitura", the bridge between tutorial quest 45 and Worg
// quest 52) is now part of the sequenced mainline.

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

// Mark the tutorial complete and set the character's grade, as if the
// player had just arrived in the city. Quest 51 needs grade 5.
function markTutorialCompleteAtGrade(databasePath, userId, grade) {
  const database = new DatabaseSync(databasePath);
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.questProgress = { active: [], completed: [10, 20, 30, 40, 45, 50, 60] };
    database.prepare('UPDATE accounts SET game_state = ?, grade = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), grade, userId);
  } finally {
    database.close();
  }
}

function markQuestCompleted(databasePath, userId, questId) {
  const database = new DatabaseSync(databasePath);
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    const completed = new Set((gameState.questProgress && gameState.questProgress.completed) || []);
    completed.add(questId);
    gameState.questProgress = { active: [], completed: [...completed].sort((a, b) => a - b) };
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

test('after the tutorial the 112 carries only the current main quest', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-quest-city-only-'));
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
    const guestResponse = await registerAndLogin(baseUrl, 'quest-city-only');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();

    // Arrive in the city: tutorial done, grade 5 (quest 51's minimum).
    markTutorialCompleteAtGrade(databasePath, account.userId, 5);
    const session = await connectAndLogin(account.userId);
    socket = session.socket;

    // The bundled client requests every available IsAuto quest on load.
    // Simulate that bulk request: the tutorial quests (already completed)
    // plus the unrelated level-1 quests that used to flood the city
    // tracker (21, 55, 90, 100, 191, 229).
    session.send(5012, gameProto.quest.QuestAddedMsg, { questId: [10, 20, 21, 55, 90, 100, 191, 229] });
    await new Promise((resolve) => setTimeout(resolve, 300));

    // A load must return ONLY the next mainline quest (51 "Melhorar a
    // Prefeitura"), not the loose auto quests.
    const beforeLoad = received.length;
    session.send(8224, gameProto.player.PlayerDataMsg, { quest: true });
    await waitForPackets(received, (packets) => packets.slice(beforeLoad)
      .some((packet) => packet.code === 112),
    child, diagnostics, 'quest list on city load');
    const load112 = received.slice(beforeLoad).find((packet) => packet.code === 112);
    assert.deepEqual(questIdsIn112(load112), [51],
      'the 112 on city load carries only mainline quest 51');
    assert.deepEqual(
      readAccount(databasePath, account.userId).gameState.questProgress.active
        .map((entry) => Number(entry.templateId)),
      [51],
      'persisted active list holds only mainline quest 51',
    );

    // After completing the current main quest, the next one in the chain
    // appears (52 "Preparação"), still alone.
    markQuestCompleted(databasePath, account.userId, 51);
    const beforeNextLoad = received.length;
    session.send(8224, gameProto.player.PlayerDataMsg, { quest: true });
    await waitForPackets(received, (packets) => packets.slice(beforeNextLoad)
      .some((packet) => packet.code === 112),
    child, diagnostics, 'quest list after completing quest 51');
    const next112 = received.slice(beforeNextLoad).find((packet) => packet.code === 112);
    assert.deepEqual(questIdsIn112(next112), [52],
      'the 112 after completing 51 carries only mainline quest 52');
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
