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

test('transfer gate energy recharge persists and returns native energy and currency updates', {
  timeout: 20000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'transfer-power');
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

    const login = await registerAndLogin(baseUrl, `transfer-power-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'TransferPowerProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(),
      transferEnergy: 175,
        balens: 2,
        boundBalens: 10,
      }), account.userId,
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
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    });
    let txKey = DEFAULT_KEY.slice();
    let clientId = 100;
    const send = (code, type, payload) => {
      const id = clientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, id, body, txKey));
      return id;
    };

    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.clientId === loginId && packet.code === 3),
      child, diagnostics, 'player login');

    const rechargeId = send(5174, gameProto.player.PayTypeMsg, { payType: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === rechargeId && packet.code === 5174)
      && received.some((packet) => packet.clientId === rechargeId && packet.code === 3),
    child, diagnostics, 'transfer gate recharge response');
    const eventDb = new DatabaseSync(databasePath, { readOnly: true });
    const rechargeEvent = eventDb.prepare(`SELECT name, details_json FROM events
      WHERE name IN ('transfer-energy-purchased', 'transfer-energy-purchase-rejected')
      ORDER BY id DESC LIMIT 1`).get();
    eventDb.close();
    assert.equal(rechargeEvent && rechargeEvent.name, 'transfer-energy-purchased',
      JSON.stringify(rechargeEvent));
    const energyUpdate = gameProto.building.TransInfoMsg.decode(
      received.find((packet) => packet.clientId === rechargeId && packet.code === 5174).body,
    );
    const currencyUpdate = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === rechargeId && packet.code === 3).body,
    );
    assert.equal(Number(energyUpdate.currentEnergy), 200);
    assert.equal(Number(currencyUpdate.point), 2);
    assert.equal(Number(currencyUpdate.giftToken), 0);

    db = new DatabaseSync(databasePath, { readOnly: true });
    const gameState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const purchaseEvent = db.prepare("SELECT details_json FROM events WHERE name = 'transfer-energy-purchased' LIMIT 1")
      .get();
    db.close();
    db = null;
    assert.equal(gameState.transferEnergy, 200);
    assert.equal(gameState.balens, 2);
    assert.equal(gameState.boundBalens, 0);
    assert.ok(purchaseEvent, 'server records the successful recharge');

    const rejectedId = send(5174, gameProto.player.PayTypeMsg, { payType: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === rejectedId && packet.code === 5174)
      && received.some((packet) => packet.clientId === rejectedId && packet.code === 3),
    child, diagnostics, 'full transfer gate rejection response');
    const rejectedEnergy = gameProto.building.TransInfoMsg.decode(
      received.find((packet) => packet.clientId === rejectedId && packet.code === 5174).body,
    );
    const rejectedCurrency = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === rejectedId && packet.code === 3).body,
    );
    assert.equal(Number(rejectedEnergy.currentEnergy), 200);
    assert.equal(Number(rejectedCurrency.point), 2);
    assert.equal(Number(rejectedCurrency.giftToken), 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'rejected recharge leaves the game connection open');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const rejectedState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const rejectedEvent = db.prepare("SELECT details_json FROM events WHERE name = 'transfer-energy-purchase-rejected' ORDER BY id DESC LIMIT 1")
      .get();
    db.close();
    db = null;
    assert.equal(rejectedState.transferEnergy, 200);
    assert.equal(rejectedState.balens, 2);
    assert.equal(rejectedState.boundBalens, 0);
    assert.ok(rejectedEvent, 'server records the full-energy rejection');
    assert.equal(JSON.parse(rejectedEvent.details_json).reason, 'transfer-energy-full');

    const cooldownId = send(5173, gameProto.player.PayTypeMsg, { payType: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === cooldownId && packet.code === 4159),
      child, diagnostics, 'transfer cooldown no-op response');
    const cooldownState = gameProto.castle.CastleReqMsg.decode(
      received.find((packet) => packet.clientId === cooldownId && packet.code === 4159).body,
    );
    assert.equal(Number(cooldownState.leftEnergy), 200);
    assert.equal(Number(cooldownState.leftTime), 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'unsupported cooldown acceleration leaves the connection open');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const cooldownWallet = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const cooldownEvent = db.prepare("SELECT details_json FROM events WHERE name = 'transfer-cooldown-acceleration-unavailable' ORDER BY id DESC LIMIT 1")
      .get();
    db.close();
    db = null;
    assert.equal(cooldownWallet.balens, 2);
    assert.equal(cooldownWallet.boundBalens, 0);
    assert.ok(cooldownEvent, 'missing cooldown rules are recorded without charging the character');

    const unsupportedMapId = send(5176, gameProto.castle.CastleReqMsg, {
      magId: 1,
      posX: 0,
      posY: 0,
      payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === unsupportedMapId && packet.code === 105)
      && received.some((packet) => packet.clientId === unsupportedMapId && packet.code === 126),
    child, diagnostics, 'unsupported local map transfer response');
    const unsupportedMapReply = gameProto.castle.CastleReqMsg.decode(
      received.find((packet) => packet.clientId === unsupportedMapId && packet.code === 105).body,
    );
    assert.equal(Number(unsupportedMapReply.magId), 5,
      'the player remains on Erandel because map ID 1 has no release map row');
    assert.equal(unsupportedMapReply.isTransfer, false);
    assert.equal(Number(unsupportedMapReply.leftEnergy), 200);
    assert.equal(socket.readyState, WebSocket.OPEN,
      'a destination missing from the release config returns a native result without disconnecting');

    const sameMapId = send(5176, gameProto.castle.CastleReqMsg, {
      magId: 5,
      posX: 0,
      posY: 0,
      payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sameMapId && packet.code === 105),
      child, diagnostics, 'same-map transfer no-op response');
    const sameMapReply = gameProto.castle.CastleReqMsg.decode(
      received.find((packet) => packet.clientId === sameMapId && packet.code === 105).body,
    );
    assert.equal(Number(sameMapReply.magId), 5);
    assert.equal(sameMapReply.isTransfer, false,
      'selecting the already active local map does not restart the scene');
    assert.equal(socket.readyState, WebSocket.OPEN);

    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterMapTransferState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const mapTransferEvents = db.prepare(`SELECT name, details_json FROM events
      WHERE name IN ('map-transfer-rejected', 'map-transfer-noop') ORDER BY id`).all();
    db.close();
    db = null;
    assert.equal(afterMapTransferState.balens, 2,
      'unsupported destinations do not charge transfer Balens');
    assert.equal(afterMapTransferState.boundBalens, 0);
    assert.equal(afterMapTransferState.transferEnergy, 200);
    assert.deepEqual(mapTransferEvents.map((event) => event.name), [
      'map-transfer-rejected', 'map-transfer-noop',
    ]);
    assert.equal(JSON.parse(mapTransferEvents[0].details_json).reason, 'target-map-not-in-release');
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
