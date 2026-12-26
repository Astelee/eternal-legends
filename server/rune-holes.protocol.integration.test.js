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

test('Rune Hole info and operations persist state, consume Realm Drills, and update live stats', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-rune-holes-'));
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
    const login = await registerAndLogin(base, `runeholes-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      inventory: [{ id: 9001, templateId: 4010001, count: 25, bagType: 1, objectId: 0, pos: 0 }],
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
    send(9584, null, null, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4980), child, diagnostics, 'Rune Hole info');
    let runeInfo = gameProto.army.RuneHoleAllInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4980).body,
    );
    assert.equal(runeInfo.info.length, 1, `account grade ${account.grade}; info=${JSON.stringify(runeInfo.info)}; ${diagnostics()}`);
    assert.equal(runeInfo.info[0].holeId, 1);
    assert.equal(runeInfo.info[0].pos, '0,0,0,0,0');

    for (let opPos = 1; opPos <= 5; opPos += 1) {
      start = received.length;
      const clientId = 52 + opPos;
      send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 3, opPos }, clientId);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 4980 && packet.clientId === clientId)
        && received.slice(start).some((packet) => packet.code === 3 && packet.clientId === clientId)
        && received.slice(start).some((packet) => packet.code === 113 && packet.clientId === clientId)
        && (opPos < 4 || received.slice(start)
          .some((packet) => packet.code === 115 && packet.clientId === clientId)),
        child, diagnostics, `open rune socket ${opPos}`);
    }
    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 1 }, 60);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4980 && packet.clientId === 60)
      && received.slice(start).some((packet) => packet.code === 115 && packet.clientId === 60)
      && received.slice(start).some((packet) => packet.code === 3 && packet.clientId === 60)
      && received.slice(start).some((packet) => packet.code === 113 && packet.clientId === 60),
    child, diagnostics, 'engrave a rune effect');
    runeInfo = gameProto.army.RuneHoleAllInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4980).body,
    );
    assert.ok(runeInfo.info[0].tempSkillId > 0);
    assert.ok(received.slice(start).some((packet) => packet.code === 3 && packet.clientId === 60),
      'player currencies and rating are refreshed in-session');

    const persistedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const persisted = JSON.parse(persistedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    persistedDb.close();
    assert.equal(persisted.runeHoles[0].pos.join(','), '-1,-1,-1,-1,-1');
    assert.equal(persisted.runeHoles[0].tempSkillId, runeInfo.info[0].tempSkillId);
    assert.equal(persisted.inventory.find((item) => item.templateId === 4010001).count, 16);

    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 4 }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4980)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'save the engraved rune effect');
    runeInfo = gameProto.army.RuneHoleAllInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4980).body,
    );
    assert.equal(runeInfo.info[0].skill, persisted.runeHoles[0].tempSkillId);
    assert.equal(runeInfo.info[0].tempSkillId, 0);

    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 2 }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4980)
      && received.slice(start).some((packet) => packet.code === 5150)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'upgrade the rune hole');
    const upgradeResponse = gameProto.store.StoreRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 5150).body,
    );
    assert.equal(upgradeResponse.strengthenGrade, 1);
    const upgradedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const upgradedState = JSON.parse(upgradedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    upgradedDb.close();
    assert.equal(upgradedState.runeHoles[0].grade, 1);
    assert.equal(upgradedState.inventory.find((item) => item.templateId === 4010001).count, 6);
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
