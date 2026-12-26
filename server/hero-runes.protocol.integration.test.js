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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('hero rune study, training, and loadout use native packets and persist as live character state', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-hero-runes-'));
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
  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `herorunes-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const databasePath = path.join(dataDir, 'game.sqlite');
    const db = new DatabaseSync(databasePath);
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      inventory: [
        { id: 9001, templateId: 3020001, count: 1, bagType: 1, objectId: 0, pos: 0 },
        { id: 9002, templateId: 3020010, count: 30, bagType: 1, objectId: 0, pos: 1 },
      ],
    };
    db.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(35, JSON.stringify(state), Number(account.userId));
    db.close();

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

    let start = received.length;
    send(8605, gameProto.army.HeroRuneOpMsg, {
      userId: Number(account.userId), opType: 1, runeId: 101, learnRunePos: 0, learnRuneCount: 1,
    }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4495)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'study the Rage Rune');
    let response = gameProto.army.HeroRuneOpMsg.decode(
      received.slice(start).find((packet) => packet.code === 4495).body,
    );
    assert.equal(response.opResult, true);
    assert.equal(response.runeInfo.runeinfo[0].runeId, 101);
    const learnedHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 113).body,
    );
    assert.equal(learnedHero.rune.runeinfo[0].runeId, 101);

    start = received.length;
    send(8605, gameProto.army.HeroRuneOpMsg, {
      userId: Number(account.userId), opType: 2, runeId: 101, count: 20,
    }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4495)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'train the Rage Rune');
    response = gameProto.army.HeroRuneOpMsg.decode(
      received.slice(start).find((packet) => packet.code === 4495).body,
    );
    assert.equal(response.opResult, true);
    assert.equal(response.runeInfo.runeinfo[0].runeId, 102);
    assert.equal(response.runeInfo.runeinfo[0].runeGp, 1000);

    start = received.length;
    send(8605, gameProto.army.HeroRuneOpMsg, {
      userId: Number(account.userId), opType: 3, runeKey: '102,-1,-1',
    }, 63);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4495)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'save the rune loadout');
    response = gameProto.army.HeroRuneOpMsg.decode(
      received.slice(start).find((packet) => packet.code === 4495).body,
    );
    assert.equal(response.opResult, true);
    assert.equal(response.runeInfo.runeKey, '102,-1,-1');

    for (const opType of [4, 5, 6]) {
      start = received.length;
      send(8605, gameProto.army.HeroRuneOpMsg, {
        userId: Number(account.userId), opType, runeId: 101,
      }, 63 + opType);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 4495)
        && received.slice(start).some((packet) => packet.code === 111),
      child, diagnostics, `reject unsupported hero-rune hole operation ${opType}`);
      response = gameProto.army.HeroRuneOpMsg.decode(
        received.slice(start).find((packet) => packet.code === 4495).body,
      );
      assert.equal(response.opResult, false);
    }

    const persistedDb = new DatabaseSync(databasePath, { readOnly: true });
    const persisted = JSON.parse(persistedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    persistedDb.close();
    assert.equal(persisted.heroRunes[0].runeId, 102);
    assert.equal(persisted.heroRunes[0].runeGp, 1000);
    assert.equal(persisted.heroRuneKey, '102,-1,-1');
    assert.equal(persisted.heroRunes[0].runeHole, '');
    assert.equal(persisted.heroRunes[0].tempHole, '');
    assert.equal(persisted.inventory.some((item) => Number(item.templateId) === 3020001), false);
    assert.equal(persisted.inventory.find((item) => Number(item.templateId) === 3020010).count, 10);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
