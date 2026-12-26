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

function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return encryptPacket(packet, key);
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

async function waitForHealth(url, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('limited-time gift test server exited early');
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('limited-time gift test server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`limited-time gift server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${packets.map((p) => p.code)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('limited-time gift list and purchase use the native packet, Balens, bag, and persistence flows', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'limited-time-gifts');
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
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitForHealth(baseUrl, child);
    const login = await registerAndLogin(baseUrl, 'limited-time-gift-packet-smoke');
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const seed = new DatabaseSync(databasePath);
    try {
      const row = seed.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      state.balens = 500;
      state.tutorialCompletedAt = Date.now();
      seed.prepare('UPDATE accounts SET grade = 30, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      seed.close();
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 31, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 4209), child,
      'initial release-backed offer list');
    const initial = gameProto.limitedtimegift.LimitedTimeGiftRspMsg.decode(
      received.find((packet) => packet.code === 4209).body,
    );
    assert.equal(initial.gifts?.some((gift) => Number(gift.templateId) === 1), true,
      `unexpected initial offer packet: ${JSON.stringify(initial)}; packets=${received.map((packet) => packet.code)}; server: ${output}`);

    const purchaseStart = received.length;
    send(8237, gameProto.limitedtimegift.LimitedTimeGiftReqMsg, { op: 1, templateId: 1, type: 0 });
    await waitForPackets(received, (packets) => packets.slice(purchaseStart)
      .some((packet) => packet.code === 4209)
      && packets.slice(purchaseStart).some((packet) => packet.code === 115), child, 'offer purchase updates');
    const replies = received.slice(purchaseStart);
    const response = gameProto.limitedtimegift.LimitedTimeGiftRspMsg.decode(
      replies.find((packet) => packet.code === 4209).body,
    );
    assert.equal(Number(response.op), 1);
    const playerUpdate = replies.find((packet) => packet.code === 3);
    assert.ok(playerUpdate, 'PlayerMsg refreshes the Balens HUD');
    assert.equal(Number(gameProto.player.PlayerMsg.decode(playerUpdate.body).point), 371);
    assert.deepEqual(packetErrors, [], output);

    const saved = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = saved.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(row.grade, 30);
      assert.equal(state.balens, 371);
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 2030503).count, 2);
      assert.equal(state.limitedTimeGiftState.entries['1'].totalPurchased, 1);
    } finally {
      saved.close();
    }

    const fullBagSeed = new DatabaseSync(databasePath);
    try {
      const row = fullBagSeed.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      state.balens = 500;
      state.inventory = Array.from({ length: 100 }, (_, pos) => ({
        id: pos + 1, templateId: 208018, count: 1, bagType: 1, objectId: 0, pos,
      }));
      fullBagSeed.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      fullBagSeed.close();
    }

    const mailStart = received.length;
    send(8237, gameProto.limitedtimegift.LimitedTimeGiftReqMsg, { op: 1, templateId: 2, type: 0 });
    await waitForPackets(received, (packets) => packets.slice(mailStart)
      .some((packet) => packet.code === 4209)
      && packets.slice(mailStart).some((packet) => packet.code === 4131), child,
    'full-bag gift purchase and mail delivery');
    const mailReplies = received.slice(mailStart);
    assert.ok(mailReplies.some((packet) => packet.code === 3), 'successful mail delivery refreshes Balens');
    const mailPacket = gameProto.mail.ReceiveMailMsg.decode(
      mailReplies.find((packet) => packet.code === 4131).body,
    );
    assert.equal(mailPacket.mailInfos?.length, 1);
    assert.equal(Number(mailPacket.mailInfos[0].annex1Name), 2040106);
    assert.equal(Number(mailPacket.mailInfos[0].annex1Count), 6);

    const externalStart = received.length;
    send(8237, gameProto.limitedtimegift.LimitedTimeGiftReqMsg, { op: 1, templateId: 2, type: 1 });
    await waitForPackets(received, (packets) => packets.slice(externalStart)
      .some((packet) => packet.code === 4209), child, 'external-payment rejection snapshot');
    const externalReplies = received.slice(externalStart);
    assert.deepEqual(externalReplies.map((packet) => packet.code), [4209],
      'unavailable external payments do not emit player, bag, or mail grants');

    const finalStateDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = finalStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(state.balens, 401, 'only the supported Balens purchase is charged');
      assert.equal(state.inventory.length, 100, 'full bag remains unchanged');
      assert.equal(state.mailbox?.length, 1, 'the supported gift reward is delivered by mail');
      assert.equal(state.mailbox[0].attachments?.[0]?.templateId, 2040106);
      assert.equal(state.mailbox[0].attachments?.[0]?.count, 6);
      assert.equal(state.limitedTimeGiftState.entries['2'].totalPurchased, 1);
    } finally {
      finalStateDb.close();
    }
    assert.deepEqual(packetErrors, [], output);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
    }
  }
});
