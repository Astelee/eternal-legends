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
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, getOutput, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Wish Pool request returns the native reward, inventory update, and pity counters', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-wish-pool-'));
  const logDir = path.join(dataDir, 'logs');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  let db;

  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `wish-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const state = {
      ...(account.gameState || {}),
      balens: 0,
      boundBalens: 0,
      inventory: [{ id: 1, templateId: 208056, count: 10, bagType: 1, objectId: 0, pos: 0 }],
    };
    db.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(30, JSON.stringify(state), Number(account.userId));
    db.close();
    db = null;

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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload, clientId) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3)
      && received.some((packet) => packet.code === 197), child, diagnostics, 'login and Wish Pool info');
    const initialInfo = gameProto.active.WishPoolAllMsg.decode(
      received.find((packet) => packet.code === 197).body,
    );
    assert.deepEqual(initialInfo.allWishes.map((entry) => entry.Id), [101, 102, 201, 202]);

    const start = received.length;
    send(9020, gameProto.active.WishPoolReqMsg, { poolId: 101, optype: 1 }, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 198)
      && received.slice(start).some((packet) => packet.code === 199)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'Wish Pool draw');
    const response = gameProto.active.WishPoolRespMsg.decode(
      received.slice(start).find((packet) => packet.code === 198).body,
    );
    const progress = gameProto.active.WishPoolInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 199).body,
    );
    assert.equal(response.wishResult, true);
    assert.equal(response.items.length, 1);
    assert.ok(response.items[0].itemId > 0);
    assert.equal(progress.Id, 101);
    assert.equal(progress.buyCount, 1);
    assert.equal(progress.WeekBuyCount, 1);

    db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const saved = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    db.close();
    db = null;
    assert.equal(saved.inventory.some((item) => Number(item.templateId) === 208056), false);
    assert.equal(saved.inventory.some((item) => Number(item.templateId) === response.items[0].itemId), true);
    assert.deepEqual(saved.wishPoolProgress['101'], {
      buyCount: 1,
      weekBuyCount: 1,
      weekKey: saved.wishPoolProgress['101'].weekKey,
    });
    assert.deepEqual(packetErrors, []);
  } finally {
    if (db) db.close();
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
    if (child.exitCode === null) child.kill();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(resolve, 1500).unref();
      });
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
});

