'use strict';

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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('native formation row switches persist and immediately complete the formation quest', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'formation-protocol');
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
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  let accountId = 0;
  const readSavedState = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    db.close();
    return JSON.parse(row.game_state);
  };

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'health endpoint');
    const login = await registerAndLogin(baseUrl, 'formation-protocol-smoke');
    assert.equal(login.status, 200);
    const { account } = await login.json();
    accountId = Number(account.userId);

    const database = new DatabaseSync(databasePath);
    database.prepare('UPDATE accounts SET grade = 10, game_state = ? WHERE user_id = ?').run(
      JSON.stringify({
        tutorialCompletedAt: Date.now(),
        questProgress: {
          active: [{ templateId: 160, conditions: [0, 0, 0, 0] }],
          completed: [52, 70, 80, 81, 82, 101, 110, 120, 130, 121],
        },
        armyPawns: [{ site: 0, templateId: 10101, count: 100 }],
        troopStock: [{ templateId: 10101, count: 300 }],
        curPopulation: 400,
      }),
      Number(account.userId),
    );
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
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
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 51, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'login');

    send(8276, gameProto.army.ArmyFightPosEditMsg, {
      userId: Number(account.userId) + 1, heroPos: 3, pawnPos: 2,
    });
    await waitFor(() => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      const rejected = db.prepare('SELECT 1 FROM events WHERE name = ? LIMIT 1')
        .get('army-position-rejected');
      db.close();
      return Boolean(rejected);
    }, child, diagnostics, 'reject mismatched account position request');
    assert.equal(readSavedState().armyFightPositions, undefined,
      'a client cannot change another account’s formation');

    let start = received.length;
    send(8276, gameProto.army.ArmyFightPosEditMsg, {
      userId: Number(account.userId), heroPos: 3, pawnPos: 2,
    });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 112),
      child, diagnostics, 'live quest update after first row switch');
    const questUpdate = gameProto.quest.QuestUpdatedRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 112).body,
    );
    const formationQuest = questUpdate.quest.find((entry) => Number(entry.templateId) === 160);
    assert.ok(formationQuest, 'formation quest is present in the live update');
    assert.equal(Number(formationQuest.condition_1), 1);
    assert.equal(formationQuest.isComplete, true);

    start = received.length;
    send(8276, gameProto.army.ArmyFightPosEditMsg, {
      userId: Number(account.userId), heroPos: 2, pawnPos: 3,
    });
    await waitFor(() => readSavedState().armyFightPositions?.heroPos === 2,
      child, diagnostics, 'second row switch persistence');

    send(8224, gameProto.player.PlayerDataMsg, { army: true });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 150),
      child, diagnostics, 'army payload after persisted row switch');
    const army = gameProto.army.ArmyMsg.decode(
      received.slice(start).find((packet) => packet.code === 150).body,
    );
    assert.equal(Number(army.simpleHeroInfo.fightPos), 2);
    assert.equal(Number(army.armyPawn[0].fightPos), 3);

    const persisted = readSavedState();
    assert.equal(persisted.questCounters['160:1'], 1,
      'the objective counts one valid adjustment even after a second toggle');
    assert.deepEqual(persisted.armyFightPositions, { heroPos: 2, pawnPos: 3 });
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    const tempBase = path.resolve(__dirname);
    const resolvedTempRoot = path.resolve(tempRoot);
    if (resolvedTempRoot.startsWith(`${tempBase}${path.sep}`)
      && path.basename(resolvedTempRoot).startsWith('wartune-formation-protocol-')) {
      fs.rmSync(resolvedTempRoot, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 100,
      });
    }
  }
});
