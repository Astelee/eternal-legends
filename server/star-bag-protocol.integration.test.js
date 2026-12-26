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

async function waitFor(predicate, child, output, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`${label}: server exited\n${output()}`);
    if (Date.now() >= deadline) throw new Error(`${label}: timed out\n${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('star bag purchase updates native capacity and bound/unbound Balens without disconnect', {
  timeout: 20000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'star-bag');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => output;
  let socket;
  let db;
  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const login = await registerAndLogin(baseUrl, `star-bag-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'StarBagProbe', JSON.stringify({ tutorialCompletedAt: Date.now(), balens: 500,
        boundBalens: 200, starCount: 0 }), account.userId,
    );
    db.close();
    db = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const received = [];
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
    });
    let txKey = DEFAULT_KEY.slice();
    let clientId = 400;
    const send = (code, type, payload) => {
      const id = clientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, id, body, txKey));
      return id;
    };

    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.clientId === loginId && packet.code === 3),
      child, diagnostics, 'player login');
    const initialInfo = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === loginId && packet.code === 3).body,
    );
    assert.equal(Number(initialInfo.starCount), 0);

    const firstId = send(8270, gameProto.player.PayTypeMsg, { payType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === firstId && packet.code === 3),
      child, diagnostics, 'first star bag expansion');
    let info = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === firstId && packet.code === 3).body,
    );
    assert.equal(Number(info.starCount), 4);
    assert.equal(Number(info.giftToken), 0);
    assert.equal(Number(info.point), 500);

    const secondId = send(8270, gameProto.player.PayTypeMsg, { payType: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === secondId && packet.code === 3),
      child, diagnostics, 'second star bag expansion');
    info = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === secondId && packet.code === 3).body,
    );
    assert.equal(Number(info.starCount), 8);
    assert.equal(Number(info.point), 100);

    const thirdId = send(8270, gameProto.player.PayTypeMsg, { payType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === thirdId && packet.code === 126)
      && received.some((packet) => packet.clientId === thirdId && packet.code === 3),
    child, diagnostics, 'capacity-limit response');
    info = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === thirdId && packet.code === 3).body,
    );
    assert.equal(Number(info.starCount), 8);
    assert.equal(Number(info.point), 100);
    assert.equal(socket.readyState, WebSocket.OPEN, 'the game connection remains open after purchases');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const stored = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const events = db.prepare(`SELECT name, details_json FROM events
      WHERE name IN ('star-bag-expanded', 'star-bag-expansion-rejected') ORDER BY id`).all();
    db.close();
    db = null;
    assert.equal(stored.starCount, 8);
    assert.equal(stored.boundBalens, 0);
    assert.equal(stored.balens, 100);
    assert.equal(events.length, 3);
    assert.deepEqual(events.map((event) => event.name), [
      'star-bag-expanded', 'star-bag-expanded', 'star-bag-expansion-rejected',
    ]);
  } finally {
    if (db) db.close();
    if (socket) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true });
        break;
      } catch (error) {
        if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
});
