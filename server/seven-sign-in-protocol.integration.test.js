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

async function waitFor(predicate, child, diagnostics, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('seven-day sign-in reports shipped rewards and atomically grants each unlocked day once', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'seven-sign-in');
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

    const login = await registerAndLogin(baseUrl, `seven-sign-in-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    accountId = Number(account.userId);
    const startTimeMs = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(),
      new Date().getUTCDate() - 1, 0, 0, 0, 0) + 1000;
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 10,
      job = 1, sex = 1, created_at = ?, game_state = ? WHERE user_id = ?`).run(
      'SignInProbe', startTimeMs,
      JSON.stringify({ tutorialCompletedAt: Date.now(), inventory: [], boundBalens: 5,
        sevenSignIn: { startTimeMs, rewardSite: 0 } }), accountId,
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
    let nextClientId = 70;
    const send = (code, type, payload = {}) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: accountId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.clientId === loginClientId && packet.code === 3),
      child, diagnostics, 'gateway login');

    const infoClientId = send(8790, null);
    await waitFor(() => received.some((packet) => packet.clientId === infoClientId && packet.code === 4705),
      child, diagnostics, 'seven-day sign-in board');
    const info = gameProto.active.SevenSignInfoRsp.decode(
      received.find((packet) => packet.clientId === infoClientId && packet.code === 4705).body,
    );
    assert.equal(info.startTime, Math.floor(startTimeMs / 1000));
    assert.equal(info.days, 2);
    assert.equal(info.rewardSite, 0);
    assert.deepEqual(info.rewardInfo.map((reward) => reward.days), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(info.rewardInfo[1].item, '-500,200');

    const claim = async (day, expectedMask, label) => {
      const clientId = send(8789, gameProto.active.SevenSignReceiveReq, { site: day });
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 4704),
        child, diagnostics, `${label} sign-in response`);
      const packet = received.find((entry) => entry.clientId === clientId && entry.code === 4704);
      assert.equal(gameProto.active.SevenSignReceiveRsp.decode(packet.body).rewardSite, expectedMask);
    };

    await claim(2, 4, 'day 2');
    await claim(2, 4, 'duplicate day 2');
    await claim(1, 6, 'day 1');
    await claim(1, 6, 'duplicate day 1');

    const finalDb = new DatabaseSync(databasePath, { readOnly: true });
    const row = finalDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId);
    const state = JSON.parse(row.game_state);
    const claimEvents = finalDb.prepare(`SELECT details_json FROM events
      WHERE name = 'seven-sign-in-claimed' AND json_extract(details_json, '$.userId') = ?`).all(accountId);
    const rejectedEvents = finalDb.prepare(`SELECT details_json FROM events
      WHERE name = 'seven-sign-in-claim-rejected' AND json_extract(details_json, '$.userId') = ?`).all(accountId);
    finalDb.close();
    assert.equal(state.boundBalens, 205);
    assert.equal(state.inventory.filter((item) => Number(item.templateId) === 1113401)
      .reduce((total, item) => total + Number(item.count), 0), 1);
    assert.equal(state.sevenSignIn.rewardSite, 6);
    assert.equal(claimEvents.length, 2, 'only the first claim for each day grants rewards');
    assert.equal(rejectedEvents.length, 2, 'duplicate claims are rejected and acknowledged');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < 2) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
  }
});
