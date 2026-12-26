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
const { coupleCompetitionSchedule } = require('./couple-competition');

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

async function waitFor(predicate, child, output, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`${label}: server exited\n${output()}`);
    if (Date.now() >= deadline) throw new Error(`${label}: timed out\n${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('Couple Competition main page and Altar shop answer their native client requests', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'couple-competition');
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

    const login = await registerAndLogin(baseUrl, `couple-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'CompetitionProbe', JSON.stringify({ gold: 10_000_000 }), account.userId,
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
    let clientId = 900;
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

    db = new DatabaseSync(databasePath, { readOnly: true });
    const beforeMainInfo = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state;
    db.close();
    db = null;
    const infoId = send(8978, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === infoId && packet.code === 4799),
      child, diagnostics, 'Couple Competition main info');
    const info = gameProto.matelords.MateLordsListMsg.decode(
      received.find((packet) => packet.clientId === infoId && packet.code === 4799).body,
    );
    assert.equal(info.isSign, false);
    assert.ok(Number(info.eventId) > 0);
    assert.equal(info.openTime.length > 0, true);
    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterMainInfo = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state;
    db.close();
    db = null;
    const beforeMainInfoState = JSON.parse(beforeMainInfo);
    const afterMainInfoState = JSON.parse(afterMainInfo);
    assert.equal(Number(afterMainInfoState.gold), Number(beforeMainInfoState.gold),
      'Couple Competition info query does not change player currency');
    assert.deepEqual(afterMainInfoState.matelords, beforeMainInfoState.matelords,
      'Couple Competition info query does not create or alter registration state');

    const shopId = send(8974, gameProto.matelords.MateShopListMsg, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === shopId && packet.code === 365),
      child, diagnostics, 'Couple Competition Altar shop');
    const shop = gameProto.matelords.MateShopListMsg.decode(
      received.find((packet) => packet.clientId === shopId && packet.code === 365).body,
    );
    assert.equal(shop.op, 1);
    assert.equal(shop.info.length, 4);
    assert.ok(shop.info.every((row) => Number(row.templateId) > 0 && Number(row.maxCount) > 0));

    const product = shop.info[0];
    const eventId = String(info.eventId).padStart(8, '0');
    const eventKey = `${eventId.slice(0, 4)}-${eventId.slice(4, 6)}-${eventId.slice(6, 8)}`;
    const eventSchedule = coupleCompetitionSchedule(Date.now(), 5, '20:00,21:00');
    assert.equal(eventKey, eventSchedule.eventKey,
      'the shop purchase is seeded for the active event identified by the native info response');
    const seededPoints = Number(product.price) * Number(product.maxCount);
    db = new DatabaseSync(databasePath);
    const shopSeedState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    const unregisteredShopState = JSON.parse(JSON.stringify(shopSeedState));
    shopSeedState.matelords = {
      altarScore: seededPoints,
      inspirLevel: 0,
      skills: {},
      events: {
        [eventKey]: {
          eventKey,
          teamKey: `${account.userId}:${Number(account.userId) + 1}`,
          captainId: Number(account.userId),
          spouseId: Number(account.userId) + 1,
          signedAt: Date.now(),
        },
      },
    };
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(shopSeedState), account.userId);
    db.close();
    db = null;

    for (let purchaseCount = 1; purchaseCount <= Number(product.maxCount); purchaseCount += 1) {
      const purchaseId = send(8974, gameProto.matelords.MateShopListMsg, {
        op: 2, templateId: Number(product.templateId),
      });
      await waitFor(() => received.some((packet) => packet.clientId === purchaseId && packet.code === 365),
        child, diagnostics, `Couple Competition skill purchase ${purchaseCount}`);
      const purchase = gameProto.matelords.MateShopListMsg.decode(received.find((packet) =>
        packet.clientId === purchaseId && packet.code === 365).body);
      assert.equal(Number(purchase.op), 2);
      assert.equal(Number(purchase.templateId), Number(product.templateId));
      assert.equal(Number(purchase.altarScore), seededPoints - purchaseCount * Number(product.price));
      const purchasedProduct = purchase.info.find((row) => Number(row.templateId) === Number(product.templateId));
      assert.equal(Number(purchasedProduct.leftCount), purchaseCount,
        'the native shop response reports the purchased count');
      db = new DatabaseSync(databasePath, { readOnly: true });
      const purchaseState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId).game_state || '{}');
      db.close();
      db = null;
      assert.equal(Number(purchaseState.matelords.altarScore),
        seededPoints - purchaseCount * Number(product.price));
      assert.equal(Number(purchaseState.matelords.skills[product.templateId]), purchaseCount,
        'purchase count and Altar point charge persist together');
    }
    const purchaseLimitId = send(8974, gameProto.matelords.MateShopListMsg, {
      op: 2, templateId: Number(product.templateId),
    });
    await waitFor(() => received.some((packet) => packet.clientId === purchaseLimitId && packet.code === 365)
      && received.some((packet) => packet.clientId === purchaseLimitId && packet.code === 111),
    child, diagnostics, 'Couple Competition skill purchase limit');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === purchaseLimitId && packet.code === 111).body).encodeMsg,
    /purchase limit/i);
    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterPurchaseLimit = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    db.close();
    db = null;
    assert.equal(Number(afterPurchaseLimit.matelords.altarScore), 0,
      'a purchase at the configured limit does not charge more Altar points');
    assert.equal(Number(afterPurchaseLimit.matelords.skills[product.templateId]), Number(product.maxCount));
    db = new DatabaseSync(databasePath);
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(unregisteredShopState), account.userId);
    db.close();
    db = null;

    db = new DatabaseSync(databasePath, { readOnly: true });
    const beforeSignup = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state;
    db.close();
    db = null;
    const signupId = send(8975, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === signupId && packet.code === 4799)
      && received.some((packet) => packet.clientId === signupId && packet.code === 111),
    child, diagnostics, 'Couple Competition registration eligibility rejection');
    const signupNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === signupId && packet.code === 111).body);
    assert.match(signupNotice.encodeMsg, /married before registering/i);
    const signupSnapshot = gameProto.matelords.MateLordsListMsg.decode(received.find((packet) =>
      packet.clientId === signupId && packet.code === 4799).body);
    assert.equal(Boolean(signupSnapshot.isSign), false);
    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterSignup = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state;
    db.close();
    db = null;
    assert.equal(afterSignup, beforeSignup, 'ineligible signup charges no Gold or registration state');

    const beforeRoomCreate = afterSignup;
    const roomCreateId = send(8976, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === roomCreateId && packet.code === 4798)
      && received.some((packet) => packet.clientId === roomCreateId && packet.code === 4799)
      && received.some((packet) => packet.clientId === roomCreateId && packet.code === 111),
    child, diagnostics, 'Couple Competition room-create request and native roster refresh');
    const roomRoster = gameProto.matelords.MateLordsListMsg.decode(received.find((packet) =>
      packet.clientId === roomCreateId && packet.code === 4798).body);
    const roomInfo = gameProto.matelords.MateLordsListMsg.decode(received.find((packet) =>
      packet.clientId === roomCreateId && packet.code === 4799).body);
    assert.ok(Array.isArray(roomRoster.info), 'room response carries the client-native roster field');
    assert.equal(Boolean(roomInfo.isSign), false);
    const roomNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === roomCreateId && packet.code === 111).body);
    assert.match(roomNotice.encodeMsg, /married before starting/i);
    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterRoomCreate = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    db.close();
    db = null;
    assert.equal(afterRoomCreate, beforeRoomCreate,
      'an ineligible room-create request returns the native roster without changing account state');
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (db) db.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
