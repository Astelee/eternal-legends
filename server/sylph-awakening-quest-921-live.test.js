'use strict';

// Quest 921 "Despertar do Silfo" — live-payload regression (Dec 30, 2026).
//
// Diego won the Sylph Awakening challenge several times and, after the
// bb3ff94 fix, relogged and reported "Entrei e a missão não contou" — the
// quest still showed "Vencer o desafio (Incompleto)" and a fresh win
// (mounting the pet) changed nothing, even though the live counter is
// 921:1 = 1. The server-side evaluation (evaluateQuestObjectives) says the
// quest is complete with that counter, so this test drives the REAL login
// and claim flow against an isolated server seeded with Dex's exact state
// (quest 921 active, counter 921:1 = 1) and pins down what the client is
// actually sent:
//
//   - the 112 QuestUpdatedRspMsg on load must carry quest 921 with
//     isComplete = true and condition_1 = 1;
//   - the U_C_QUEST_FINISH claim (Resgatar) must succeed, move 921 to
//     completed, and deliver Mahra x5 + Sylph Sepulcrum x5 + 20,000 PlayGP.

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
  while (Date.now() + 50 < deadline) {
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

function seedDexLikeState(databasePath, userId) {
  const database = new DatabaseSync(databasePath);
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    // Mainline completed up to 920 (921's prerequisite) plus 922, as live.
    const completed = [51, 52, 70, 80, 81, 82, 101, 120, 130, 944, 121, 160, 181,
      182, 225, 265, 264, 210, 190, 312, 230, 240, 250, 351, 281, 270, 188, 391,
      280, 412, 300, 310, 441, 471, 360, 945, 461, 769, 946, 472, 764, 350, 380,
      400, 410, 420, 502, 551, 6, 430, 440, 581, 460, 470, 480, 621, 3, 623,
      681, 711, 500, 510, 721, 731, 550, 560, 751, 590, 610, 620, 630, 670,
      660, 700, 720, 730, 750, 740, 922, 920];
    gameState.tutorialCompletedAt = Date.now();
    gameState.questProgress = {
      active: [{ templateId: 921, conditions: [0, 0, 0, 0], addDate: '2026-12-30 05:00:00', source: 'targeted' }],
      completed,
    };
    gameState.questCounters = { '921:1': 1 };
    gameState.sylphAwakeningChallengeWon = true;
    database.prepare('UPDATE accounts SET grade = 160, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally {
    database.close();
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

test('quest 921 with counter 1 arrives complete (1/1) on login and claims cleanly', {
  timeout: 30000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-quest-921-live-'));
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

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const guestResponse = await registerAndLogin(baseUrl, 'quest-921-live-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();
    seedDexLikeState(databasePath, account.userId);

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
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
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    // Second load request (the copy the client actually processes): the 112
    // must carry quest 921 as complete with condition_1 = 1.
    const beforeLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { quest: true, army: true, bag: true });
    await waitForPackets(received, (packets) => packets.slice(beforeLoad)
      .some((packet) => packet.code === 112
        && gameProto.quest.QuestUpdatedRspMsg.decode(packet.body).quest
          .some((quest) => Number(quest.templateId) === 921)),
    child, diagnostics, 'load quest list with quest 921');
    const quest112 = received.slice(beforeLoad)
      .filter((packet) => packet.code === 112)
      .map((packet) => gameProto.quest.QuestUpdatedRspMsg.decode(packet.body).quest
        .find((quest) => Number(quest.templateId) === 921))
      .find(Boolean);
    assert.ok(quest112, 'quest 921 is in the 112 payload');
    assert.equal(quest112.isComplete, true, 'quest 921 arrives complete on login');
    assert.equal(Number(quest112.condition_1), 1, 'quest 921 arrives at 1/1');

    // Claim it (Resgatar): the server must acknowledge and move it to
    // completed with Mahra x5 + Sylph Sepulcrum x5 delivered.
    const beforeClaim = received.length;
    send(5014, gameProto.quest.QuestFinishedReqMsg, { templateId: 921, rewardItemId: 0, isPass: false });
    await waitForPackets(received, (packets) => packets.slice(beforeClaim)
      .some((packet) => packet.code === 52
        && Number(gameProto.quest.QuestFinishedRspMsg.decode(packet.body).templateId) === 921),
    child, diagnostics, 'quest finish acknowledgement for 921');
    const after = readAccount(databasePath, account.userId);
    assert.ok(after.gameState.questProgress.completed.includes(921), 'quest 921 is completed after claim');
    assert.equal(after.gameState.questProgress.active.some((entry) => Number(entry.templateId) === 921), false,
      'quest 921 leaves the active list after claim');
    const inventory = Array.isArray(after.gameState.inventory) ? after.gameState.inventory : [];
    const mahra = inventory.filter((item) => Number(item.templateId) === 208023)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    const sepulcrum = inventory.filter((item) => Number(item.templateId) === 3040001)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    assert.ok(mahra >= 5, `Mahra x5 delivered (got ${mahra})`);
    assert.ok(sepulcrum >= 5, `Sylph Sepulcrum x5 delivered (got ${sepulcrum})`);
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
