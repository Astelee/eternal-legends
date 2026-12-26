'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function latestDecoded(received, code, type) {
  const packet = [...received].reverse().find((entry) => entry.code === code);
  return packet && type.decode(packet.body);
}

test('C_MEDAL_ITEM upgrades and extends an equipped Honor insignia through encrypted requests', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-honor-medal-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  let db;

  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `honormedal-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const now = new Date();
    now.setDate(now.getDate() - 2);
    const beginDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      + `-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}`
      + `:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const state = {
      ...(account.gameState || {}),
      gold: 2000000,
      tutorialCompletedAt: Date.now(),
      inventory: [
        {
          id: 1001, templateId: 30100001, count: 1, bagType: 4,
          objectId: Number(account.userId), pos: 14, medalLv: 0,
          validDate: 10080, beginDate,
        },
        { id: 1002, templateId: 208093, count: 400, bagType: 1, objectId: 0, pos: 0 },
        { id: 1003, templateId: 208090, count: 600, bagType: 1, objectId: 0, pos: 1 },
      ],
    };
    db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    db.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(81, JSON.stringify(state), Number(account.userId));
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
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');
    const beforeHero = latestDecoded(received, 113, gameProto.army.SimpleHeroInfoMsg);
    const beforePower = Number(beforeHero && beforeHero.fightingCapacity) || 0;

    let start = received.length;
    send(8869, gameProto.medal.MedalOpReq, { op: 1 }, 72);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'insignia rank-up updates');
    assert.deepEqual(packetErrors, []);
    const upgradeBag = gameProto.item.ItemMovedListMsg.decode(
      received.slice(start).find((packet) => packet.code === 115).body,
    );
    assert.equal(upgradeBag.moved.find((entry) => Number(entry.item && entry.item.id) === 1001).item.medalLv, 1);
    const afterUpgradeHero = latestDecoded(received, 113, gameProto.army.SimpleHeroInfoMsg);
    assert.ok(afterUpgradeHero && Number(afterUpgradeHero.fightingCapacity) > beforePower,
      'the insignia rank attributes change the live Battle Rating');
    const upgradeDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const upgradedState = JSON.parse(upgradeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    upgradeDb.close();
    assert.equal(upgradedState.gold, 1000000);
    assert.equal(upgradedState.inventory.some((item) => item.templateId === 208093), false);
    assert.equal(upgradedState.inventory.find((item) => item.id === 1001).medalLv, 1);

    start = received.length;
    send(8869, gameProto.medal.MedalOpReq, { op: 2, delayDays: 2 }, 73);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'insignia time extension updates');
    assert.deepEqual(packetErrors, []);
    const extensionDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const extendedState = JSON.parse(extensionDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    extensionDb.close();
    const extendedMedal = extendedState.inventory.find((item) => item.id === 1001);
    assert.equal(extendedMedal.validDate, 10080);
    assert.ok(extendedMedal.beginDate >= new Date(Date.now() - 3000).toISOString().slice(0, 19).replace('T', ' '));
    assert.equal(extendedState.inventory.some((item) => item.templateId === 208090), false,
      'two extension days consume the configured 600 Twilight Insignia');
    assert.equal(extendedState.gold, 1000000, 'extending duration does not charge Gold');
  } finally {
    if (db) db.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
