'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label, timeoutMs = 7000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Seven Target info, task reward and paid pack work over encrypted game packets', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'seven-target');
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.join('; ')}`;
  let socket;
  let accountId = 0;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const login = await registerAndLogin(baseUrl, `seven-target-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    accountId = Number(account.userId);
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 15,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'SevenTargetProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(),
        inventory: [],
        mailbox: [],
        gold: 0,
        balens: 5000,
        boundBalens: 0,
      }), accountId,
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error.message); }
    });

    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 90;
    const send = (code, type, payload = {}) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: accountId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((entry) => entry.clientId === loginClientId && entry.code === 3),
      child, diagnostics, 'gateway login');

    const infoClientId = send(8785, gameProto.active.SevenTargetInfoReq, { day: 0 });
    await waitFor(() => received.some((entry) => entry.clientId === infoClientId && entry.code === 4701),
      child, diagnostics, 'Seven Target info');
    const info = gameProto.active.SevenTargetInfoRsp.decode(
      received.find((entry) => entry.clientId === infoClientId && entry.code === 4701).body,
    );
    assert.equal(info.day, 1);
    assert.equal(info.sevenTask.length, 80);
    assert.equal(info.sevenTask.find((task) => task.taskId === 1101).status, 1);

    const claimTask = async () => {
      const clientId = send(8786, gameProto.active.TaskReceiveReq, { taskId: 1101 });
      await waitFor(() => received.some((entry) => entry.clientId === clientId && entry.code === 4702),
        child, diagnostics, 'Seven Target task claim');
      return gameProto.active.TaskReceiveRsp.decode(
        received.find((entry) => entry.clientId === clientId && entry.code === 4702).body,
      );
    };
    const taskClaim = await claimTask();
    assert.equal(taskClaim.starNum, 1);
    assert.equal(taskClaim.status.status, 2);
    const duplicateTaskClaim = await claimTask();
    assert.equal(duplicateTaskClaim.starNum, 1);
    assert.equal(duplicateTaskClaim.status.status, 2);

    const giftClientId = send(8787, gameProto.active.GiftReceiveReq, { op: 2, site: 1 });
    await waitFor(() => received.some((entry) => entry.clientId === giftClientId && entry.code === 4703),
      child, diagnostics, 'Seven Target paid pack');
    const gift = gameProto.active.GiftReceiveRsp.decode(
      received.find((entry) => entry.clientId === giftClientId && entry.code === 4703).body,
    );
    assert.equal(gift.giftSite, 2);

    const finalDb = new DatabaseSync(databasePath, { readOnly: true });
    const row = finalDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId);
    const state = JSON.parse(row.game_state);
    const claimed = finalDb.prepare(`SELECT COUNT(*) AS n FROM events
      WHERE name = 'seven-target-task-claimed' AND json_extract(details_json, '$.userId') = ?`).get(accountId);
    const rejected = finalDb.prepare(`SELECT COUNT(*) AS n FROM events
      WHERE name = 'seven-target-task-claim-rejected' AND json_extract(details_json, '$.userId') = ?`).get(accountId);
    finalDb.close();
    assert.equal(state.gold, 350000);
    assert.equal(state.balens, 3001);
    assert.equal(state.sevenTarget.rewardSite, 0);
    assert.equal(state.sevenTarget.giftSite, 2);
    assert.deepEqual(state.sevenTarget.taskClaims, [1101]);
    assert.equal(claimed.n, 1);
    assert.equal(rejected.n, 1);
    assert.ok(state.inventory.some((item) => Number(item.templateId) === 2125073));
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < 2) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    if (path.dirname(tempRoot) === __dirname && path.basename(tempRoot).startsWith('.tmp-seven-target-')) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
});

