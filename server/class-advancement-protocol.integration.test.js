'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function checksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function transformPacket(input, key, encrypt) {
  const output = Buffer.alloc(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (index === 0) output[index] = input[index] ^ key[0];
    else {
      const previous = encrypt ? output[index - 1] : input[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      output[index] = encrypt
        ? ((input[index] ^ key[index % 8]) + previous) & 0xff
        : (input[index] - previous ^ key[index % 8]) & 0xff;
    }
  }
  return output;
}

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return transformPacket(packet, key, true);
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, label, getOutput) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, job, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), job: Number(row.job), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

test('class advancement opens release quests, enforces prerequisites, and persists the one-time promotion', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-class-advancement-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const base = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const received = [];
  const packetErrors = [];
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, 'isolated server health', () => output);
    const login = await registerAndLogin(base, `class-advancement-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const databasePath = path.join(dataDir, 'game.sqlite');
    const database = new DatabaseSync(databasePath);
    const initialState = {
      ...account.gameState,
      tutorialCompletedAt: Date.now(),
      classAdvancementCount: 0,
      questProgress: { active: [], completed: [] },
    };
    database.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(initialState), Number(account.userId));
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitPacket(1, 3, 'game login');

    send(8556, gameProto.recover.TransferOpReq, { op: 2, type: 1 }, 10);
    const openedInfo = gameProto.recover.TransferInfoRes.decode(
      (await waitPacket(10, 4974, 'class advancement open info')).body,
    );
    assert.equal(openedInfo.type, 0);
    let state = readAccount(databasePath, account.userId);
    assert.ok(state.gameState.questProgress.active.some((quest) => Number(quest.templateId) === 966),
      'opening the class advancement flow accepts the release first quest');

    send(8556, gameProto.recover.TransferOpReq, { op: 1, type: 1 }, 11);
    await waitPacket(11, 111, 'prerequisite rejection notice');
    const rejectedInfo = gameProto.recover.TransferInfoRes.decode(
      (await waitPacket(11, 4974, 'unchanged class advancement info')).body,
    );
    assert.equal(rejectedInfo.type, 0);
    state = readAccount(databasePath, account.userId);
    assert.equal(state.grade, 80);
    assert.equal(Number(state.gameState.classAdvancementCount) || 0, 0);

    const readyState = {
      ...state.gameState,
      questProgress: { active: [], completed: [966, 967, 968, 969, 970, 971, 972] },
    };
    const readyDatabase = new DatabaseSync(databasePath);
    readyDatabase.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(readyState), Number(account.userId));
    readyDatabase.close();
    const originalJob = state.job;

    send(8556, gameProto.recover.TransferOpReq, { op: 1, type: 1 }, 12);
    const completedInfo = gameProto.recover.TransferInfoRes.decode(
      (await waitPacket(12, 4974, 'completed class advancement info')).body,
    );
    assert.equal(completedInfo.type, 1);
    state = readAccount(databasePath, account.userId);
    assert.equal(state.grade, 81, 'global grade advances to the first advanced-class level');
    assert.equal(state.job, originalJob, 'class advancement retains the character combat job');
    assert.equal(Number(state.gameState.classAdvancementCount), 1);
    assert.ok(received.some((packet) => packet.clientId === 12 && packet.code === 3),
      'the client receives refreshed player information');

    send(8556, gameProto.recover.TransferOpReq, { op: 1, type: 1 }, 13);
    await waitPacket(13, 111, 'duplicate advancement rejection notice');
    const duplicateInfo = gameProto.recover.TransferInfoRes.decode(
      (await waitPacket(13, 4974, 'duplicate advancement info')).body,
    );
    assert.equal(duplicateInfo.type, 1);
    const finalState = readAccount(databasePath, account.userId);
    assert.equal(finalState.grade, 81);
    assert.equal(Number(finalState.gameState.classAdvancementCount), 1);
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, [], `protocol packet errors: ${packetErrors.map((error) => error.message).join('; ')}`);

    const eventDatabase = new DatabaseSync(databasePath, { readOnly: true });
    const events = eventDatabase.prepare("SELECT name, details_json FROM events WHERE name LIKE 'class-advancement-%'")
      .all().map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
    eventDatabase.close();
    assert.ok(events.some((event) => event.name === 'class-advancement-opened'
      && event.details.acceptedQuestIds.includes(966)));
    assert.ok(events.some((event) => event.name === 'class-advancement-rejected'
      && event.details.reason === 'requirements-incomplete'));
    assert.equal(events.filter((event) => event.name === 'class-advancement-completed').length, 1);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) child.kill();
    if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve));
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});
