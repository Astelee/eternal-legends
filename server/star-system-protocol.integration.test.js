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

test('Star load, move/equip, draw, and lock persist through native encrypted packets', {
  timeout: 20000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'star-system');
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

    const login = await registerAndLogin(baseUrl, `star-system-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    db = new DatabaseSync(databasePath);
    const stars = [
      { id: 11, templateId: 103, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 12, templateId: 202, userId: account.userId, objectId: 0,
        pos: 1, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
    ];
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'StarProtocolProbe', JSON.stringify({ tutorialCompletedAt: Date.now(), starCount: 0, starItems: stars }), account.userId,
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
    let clientId = 800;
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

    const loadId = send(8224, gameProto.player.PlayerDataMsg, { star: true });
    await waitFor(() => received.some((packet) => packet.clientId === loadId && packet.code === 4178),
      child, diagnostics, 'Star login snapshot');
    let update = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === loadId && packet.code === 4178).body,
    );
    assert.deepEqual(update.move.map((entry) => [entry.changeType, entry.changePos,
      entry.star_Info.templateId]), [[1, 0, 103], [1, 1, 202]]);

    const moveId = send(8267, gameProto.star.StarMoveReqMsg, {
      beginStarType: 1, beginPos: 0, endStarType: 2, endPos: 0, count: 1, eat: false,
    });
    await waitFor(() => received.some((packet) => packet.clientId === moveId && packet.code === 4178),
      child, diagnostics, 'Star equip update');
    update = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === moveId && packet.code === 4178).body,
    );
    assert.deepEqual(update.move.slice(0, 2).map((entry) => [
      Number(entry.changeType), Number(entry.changePos), Number(entry.star_Info && entry.star_Info.templateId) || 0,
    ]), [[1, 0, 0], [2, 0, 103]],
    'the native move response clears the old keyed slot before inserting the Star at its new key');
    assert.ok(update.move.some((entry) => Number(entry.changeType) === 2
      && Number(entry.changePos) === 0 && Number(entry.star_Info && entry.star_Info.templateId) === 103),
    'the native move response assigns the moved Star to its destination slot');
    await waitFor(() => received.some((packet) => packet.clientId === moveId && packet.code === 3),
      child, diagnostics, 'live player-stat refresh');

    const lockId = send(8330, gameProto.star.StarLockReqMsg, { starType: 2, pos: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === lockId && packet.code === 4953),
      child, diagnostics, 'Star lock update');
    let star = gameProto.star.StarInfoMsg.decode(
      received.find((packet) => packet.clientId === lockId && packet.code === 4953).body,
    );
    assert.equal(star.isLock, true);
    const unlockId = send(8330, gameProto.star.StarLockReqMsg, { starType: 2, pos: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === unlockId && packet.code === 4953),
      child, diagnostics, 'Star unlock update');
    star = gameProto.star.StarInfoMsg.decode(
      received.find((packet) => packet.clientId === unlockId && packet.code === 4953).body,
    );
    assert.equal(star.isLock, false);

    db = new DatabaseSync(databasePath);
    const beforeArrange = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    beforeArrange.starItems.push({
      id: 13, templateId: 2, userId: account.userId, objectId: 0,
      pos: 5, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false,
    });
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(beforeArrange), account.userId,
    );
    db.close();
    db = null;
    const arrangeId = send(8858, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === arrangeId && packet.code === 4178),
      child, diagnostics, 'Star bag arrange update');
    update = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === arrangeId && packet.code === 4178).body,
    );
    assert.deepEqual(update.move.filter((entry) => entry.star_Info)
      .map((entry) => [entry.star_Info.id, entry.star_Info.bagType, entry.star_Info.pos]), [
      [12, 1, 0], [13, 1, 1],
    ]);
    assert.equal(socket.readyState, WebSocket.OPEN, 'the game connection stays open');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const stored = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.deepEqual(stored.starItems.map((entry) => [entry.id, entry.bagType, entry.pos, entry.isLock]), [
      [12, 1, 0, false], [11, 2, 0, false], [13, 1, 1, false],
    ]);

    db = new DatabaseSync(databasePath);
    const beforePicks = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const goldBeforeStarSales = Number(beforePicks.gold) || 0;
    beforePicks.starItems.push(
      { id: 14, templateId: 202, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 15, templateId: 1, userId: account.userId, objectId: 0,
        pos: 1, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 16, templateId: 303, userId: account.userId, objectId: 0,
        pos: 2, exist: true, bagType: 0, grade: 2, gp: 10, isLock: false },
    );
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(beforePicks), account.userId,
    );
    db.close();
    db = null;

    const quickPickId = send(8268, gameProto.star.StarPickReqMsg, { dropsite: -2, way: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === quickPickId && packet.code === 4178)
      && received.some((packet) => packet.clientId === quickPickId && packet.code === 4179),
    child, diagnostics, 'quick temporary Star pickup');
    const quickPickMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === quickPickId && packet.code === 4178).body,
    );
    assert.deepEqual(quickPickMove.move.map((entry) => [entry.star_Info.id,
      entry.star_Info.bagType, entry.star_Info.pos]), [[14, 1, 2], [16, 1, 3]]);
    const quickPickDelete = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === quickPickId && packet.code === 4179).body,
    );
    assert.deepEqual(quickPickDelete.starRand.map((entry) => entry.dropSite), [0, 2]);

    const quickSellId = send(8268, gameProto.star.StarPickReqMsg, { dropsite: -1, way: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === quickSellId && packet.code === 4179)
      && received.some((packet) => packet.clientId === quickSellId && packet.code === 109),
    child, diagnostics, 'quick temporary Star sale');
    const quickSellDelete = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === quickSellId && packet.code === 4179).body,
    );
    assert.deepEqual(quickSellDelete.starRand.map((entry) => entry.dropSite), [1]);
    const quickSellGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === quickSellId && packet.code === 109).body,
    );
    assert.equal(Number(quickSellGold.goldTotalCount), goldBeforeStarSales + 1200);

    db = new DatabaseSync(databasePath);
    const beforeSelectedPicks = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    beforeSelectedPicks.starItems.push(
      { id: 17, templateId: 103, userId: account.userId, objectId: 0,
        pos: 3, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 18, templateId: 202, userId: account.userId, objectId: 0,
        pos: 4, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
    );
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(beforeSelectedPicks), account.userId,
    );
    db.close();
    db = null;

    const selectedPickId = send(8268, gameProto.star.StarPickReqMsg, { dropsite: 4, way: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === selectedPickId && packet.code === 4178)
      && received.some((packet) => packet.clientId === selectedPickId && packet.code === 4179),
    child, diagnostics, 'selected temporary Star pickup');
    const selectedPickMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === selectedPickId && packet.code === 4178).body,
    );
    assert.deepEqual(selectedPickMove.move.map((entry) => [entry.star_Info.id, entry.star_Info.pos]), [[18, 4]]);

    const selectedSellId = send(8268, gameProto.star.StarPickReqMsg, { dropsite: 3, way: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === selectedSellId && packet.code === 4179)
      && received.some((packet) => packet.clientId === selectedSellId && packet.code === 109),
    child, diagnostics, 'selected temporary Star sale');
    const selectedSellGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === selectedSellId && packet.code === 109).body,
    );
    assert.equal(Number(selectedSellGold.goldTotalCount), goldBeforeStarSales + 7200);

    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterPicks = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(afterPicks.gold, goldBeforeStarSales + 7200);
    assert.deepEqual(afterPicks.starItems.filter((entry) => entry.bagType === 0), []);
    assert.deepEqual(afterPicks.starItems.filter((entry) => entry.bagType === 1)
      .map((entry) => [entry.id, entry.pos]), [[12, 0], [13, 1], [14, 2], [16, 3], [18, 4]]);

    db = new DatabaseSync(databasePath, { readOnly: true });
    const beforeUnsupportedDraw = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    const randomDrawId = send(8269, gameProto.star.StarRandReqMsg, { site: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === randomDrawId && packet.code === 4180),
      child, diagnostics, 'release-backed Star draw result');
    const drawResult = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === randomDrawId && packet.code === 4180).body,
    );
    assert.equal(Number(drawResult.starRand.length), 1);
    assert.equal(Number(drawResult.starRand[0].starInfo.bagType), 0,
      'the random draw returns its Star in the temporary display');
    assert.equal(received.some((packet) => packet.clientId === randomDrawId && packet.code === 111), false,
      'configured release reward rows are handled as a real draw, not an unavailable-service fallback');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterDraw = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(afterDraw.gold, beforeUnsupportedDraw.gold - 4000);
    assert.equal(Number(afterDraw.starpoint), Number(beforeUnsupportedDraw.starpoint || 0) + 1);
    assert.ok(afterDraw.starItems.some((star) => Number(star.id) === Number(drawResult.starRand[0].starInfo.id)
      && Number(star.templateId) === Number(drawResult.starRand[0].starInfo.templateId)
      && Number(star.bagType) === 0), 'the drawn release Star is persisted in the temporary display');

    db = new DatabaseSync(databasePath);
    const autoStarSeedState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    autoStarSeedState.gold = Math.max(Number(autoStarSeedState.gold) || 0, 0) + 500_000;
    const autoStarGoldBefore = autoStarSeedState.gold;
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(autoStarSeedState), account.userId,
    );
    db.close();
    db = null;

    const autoStarId = send(8876, gameProto.star.StarVipEventMsg, {
      golden: 100_000,
      sellMaxQuality: 3,
      composeMaxQuality: 4,
    });
    await waitFor(() => received.some((packet) => packet.clientId === autoStarId && packet.code === 4180),
      child, diagnostics, 'VIP Auto Star native draw batch');
    const autoStarResponse = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === autoStarId && packet.code === 4180).body,
    );
    assert.ok(Array.isArray(autoStarResponse.starRand));
    assert.ok(Array.isArray(autoStarResponse.site));
    await waitFor(async () => {
      db = new DatabaseSync(databasePath, { readOnly: true });
      const event = db.prepare(`SELECT details_json FROM events
        WHERE name = 'star-auto-completed' ORDER BY id DESC LIMIT 1`).get();
      db.close();
      db = null;
      return Boolean(event);
    }, child, diagnostics, 'VIP Auto Star completion event');
    db = new DatabaseSync(databasePath, { readOnly: true });
    const autoStarState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const autoStarEvent = JSON.parse(db.prepare(`SELECT details_json FROM events
      WHERE name = 'star-auto-completed' ORDER BY id DESC LIMIT 1`).get().details_json);
    db.close();
    db = null;
    assert.ok(Number(autoStarEvent.draws) > 0 && Number(autoStarEvent.draws) <= 16,
      'Auto Star performs configured draws up to the native 16-slot batch cap');
    assert.ok(Number(autoStarEvent.goldSpent) > 0 && Number(autoStarEvent.goldSpent) <= 100_000,
      'Auto Star respects the selected Gold budget');
    assert.equal(Number(autoStarState.gold), autoStarGoldBefore
      - Number(autoStarEvent.goldSpent) + Number(autoStarEvent.goldFromSales),
    'Auto Star persists draw costs and any release-configured quick-sale proceeds');
    assert.ok(autoStarState.starItems.every((entry) => Number(entry.bagType) !== 0
      || Number(entry.pos) >= 0), 'the Auto Star batch leaves valid temporary display positions');
    assert.equal(socket.readyState, WebSocket.OPEN, 'a configured Star draw keeps the game connection open');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Star pick and sale leave the game socket connected');

    db = new DatabaseSync(databasePath);
    const tempComposeState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    tempComposeState.starItems = [
      { id: 31, templateId: 303, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 32, templateId: 202, userId: account.userId, objectId: 0,
        pos: 1, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 33, templateId: 4, userId: account.userId, objectId: 0,
        pos: 2, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 34, templateId: 202, userId: account.userId, objectId: 0,
        pos: 3, exist: true, bagType: 0, grade: 1, gp: 0, isLock: true },
      { id: 35, templateId: 1, userId: account.userId, objectId: 0,
        pos: 4, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
    ];
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(tempComposeState), account.userId,
    );
    db.close();
    db = null;

    const tempComposeId = send(8331, gameProto.star.StarComposeReqMsg, { pos: 0, bagType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === tempComposeId && packet.code === 4479),
      child, diagnostics, 'temporary Star composition result');
    let composeResponse = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === tempComposeId && packet.code === 4479).body,
    );
    assert.deepEqual(composeResponse.starRand.map(({ dropSite, starInfo }) => [
      dropSite, starInfo.id, starInfo.grade, starInfo.gp,
    ]), [[0, 31, 2, 440], [3, 34, 1, 0], [4, 35, 1, 0]]);

    db = new DatabaseSync(databasePath, { readOnly: true });
    let composedState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.deepEqual(composedState.starItems.map((entry) => [entry.id, entry.grade, entry.gp]), [
      [31, 2, 440], [34, 1, 0], [35, 1, 0],
    ]);

    db = new DatabaseSync(databasePath);
    const playerComposeState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    playerComposeState.starpoint = 5000;
    playerComposeState.starItems = [
      { id: 41, templateId: 303, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 42, templateId: 202, userId: account.userId, objectId: 0,
        pos: 1, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 43, templateId: 204, userId: account.userId, objectId: 0,
        pos: 2, exist: true, bagType: 1, grade: 1, gp: 0, isLock: true },
      { id: 44, templateId: 105, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
    ];
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(playerComposeState), account.userId,
    );
    db.close();
    db = null;

    const playerComposeId = send(8331, gameProto.star.StarComposeReqMsg, { pos: 0, bagType: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === playerComposeId && packet.code === 4178)
      && received.some((packet) => packet.clientId === playerComposeId && packet.code === 4479),
    child, diagnostics, 'player Star composition result');
    const playerComposeMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === playerComposeId && packet.code === 4178).body,
    );
    assert.deepEqual(playerComposeMove.move.map((entry) => [entry.changePos, entry.star_Info && entry.star_Info.id]), [
      [0, null], [1, null], [0, 41],
    ]);
    composeResponse = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === playerComposeId && packet.code === 4479).body,
    );
    assert.deepEqual(composeResponse.starRand, [],
      'confirmed player-bag composition consumes eligible temporary Stars and returns only survivors');

    db = new DatabaseSync(databasePath, { readOnly: true });
    composedState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.deepEqual(composedState.starItems.map((entry) => [entry.id, entry.bagType, entry.pos, entry.grade, entry.gp]), [
      [41, 1, 0, 1, 10], [43, 1, 2, 1, 0],
    ]);

    const starShopId = send(8341, gameProto.star.StarShopMsg, { goodId: 204, num: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === starShopId && packet.code === 4261)
      && received.some((packet) => packet.clientId === starShopId && packet.code === 4178)
      && received.some((packet) => packet.clientId === starShopId && packet.code === 3),
    child, diagnostics, 'Star Shop purchase and live balance refresh');
    const starShopResponse = gameProto.star.StarShopMsg.decode(
      received.find((packet) => packet.clientId === starShopId && packet.code === 4261).body,
    );
    assert.deepEqual([starShopResponse.goodId, starShopResponse.num, starShopResponse.result], [204, 2, 1]);
    const starShopMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === starShopId && packet.code === 4178).body,
    );
    assert.deepEqual(starShopMove.move.map((entry) => [entry.changeType, entry.changePos,
      entry.star_Info.templateId]), [[1, 1, 204], [1, 3, 204]]);
    const starShopPlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === starShopId && packet.code === 3).body,
    );
    assert.equal(starShopPlayer.starpoint, 1000);

    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterStarShop = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(afterStarShop.starpoint, 1000);
    assert.deepEqual(afterStarShop.starItems.filter((entry) => entry.bagType === 1)
      .map((entry) => [entry.templateId, entry.pos]).sort((a, b) => a[1] - b[1]),
    [[303, 0], [204, 1], [204, 2], [204, 3]]);

    const rejectedStarShopId = send(8341, gameProto.star.StarShopMsg, { goodId: 204, num: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === rejectedStarShopId && packet.code === 4261)
      && received.some((packet) => packet.clientId === rejectedStarShopId && packet.code === 111),
    child, diagnostics, 'Star Shop insufficient-points rejection');
    const rejectedStarShop = gameProto.star.StarShopMsg.decode(
      received.find((packet) => packet.clientId === rejectedStarShopId && packet.code === 4261).body,
    );
    assert.equal(rejectedStarShop.result, 0);
    db = new DatabaseSync(databasePath, { readOnly: true });
    const afterRejectedStarShop = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(afterRejectedStarShop.starpoint, 1000, 'a rejected Star Shop purchase does not charge points');
    assert.equal(afterRejectedStarShop.starItems.length, afterStarShop.starItems.length,
      'a rejected Star Shop purchase does not create Stars');

    db = new DatabaseSync(databasePath);
    const batchSellState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    batchSellState.gold = 2500;
    batchSellState.starItems = [
      { id: 51, templateId: 1, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 52, templateId: 1, userId: account.userId, objectId: 0,
        pos: 1, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 53, templateId: 1, userId: account.userId, objectId: 0,
        pos: 2, exist: true, bagType: 1, grade: 1, gp: 0, isLock: true },
    ];
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(batchSellState), account.userId,
    );
    db.close();
    db = null;
    const batchSellId = send(8794, gameProto.star.OpStarReqMsg, {
      way: 1, itemInfo: [{ pos: 0 }, { pos: 1 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === batchSellId && packet.code === 4178)
      && received.some((packet) => packet.clientId === batchSellId && packet.code === 109),
    child, diagnostics, 'batch Star sale response');
    const batchSellMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === batchSellId && packet.code === 4178).body,
    );
    assert.deepEqual(batchSellMove.move.map((entry) => [entry.changeType, entry.changePos]), [[1, 0], [1, 1]]);
    db = new DatabaseSync(databasePath, { readOnly: true });
    let batchState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(batchState.gold, 4900);
    assert.deepEqual(batchState.starItems.map((star) => [star.id, star.pos]), [[53, 2]]);

    db = new DatabaseSync(databasePath);
    const batchComposeState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    batchComposeState.starItems = [
      { id: 61, templateId: 104, userId: account.userId, objectId: 0,
        pos: 0, exist: true, bagType: 1, grade: 1, gp: 0, isLock: false },
      { id: 62, templateId: 202, userId: account.userId, objectId: 0,
        pos: 4, exist: true, bagType: 0, grade: 1, gp: 0, isLock: false },
      { id: 63, templateId: 204, userId: account.userId, objectId: 0,
        pos: 5, exist: true, bagType: 0, grade: 1, gp: 0, isLock: true },
    ];
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(batchComposeState), account.userId,
    );
    db.close();
    db = null;
    const batchComposeId = send(8794, gameProto.star.OpStarReqMsg, {
      way: 2, mergePos: 0, beginType: 0, endType: 1, itemInfo: [{ pos: 4 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === batchComposeId && packet.code === 4178),
      child, diagnostics, 'batch Star composition response');
    const batchComposeMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === batchComposeId && packet.code === 4178).body,
    );
    assert.deepEqual(batchComposeMove.move.map((entry) => [entry.changeType, entry.changePos,
      entry.star_Info && entry.star_Info.id, entry.star_Info && entry.star_Info.gp]), [
      [1, 0, 61, 10],
    ]);
    await waitFor(() => received.some((packet) => packet.clientId === batchComposeId && packet.code === 4479),
      child, diagnostics, 'batch Star composition temporary list');
    const batchComposeTemp = gameProto.star.StarRandRspMsg.decode(
      received.find((packet) => packet.clientId === batchComposeId && packet.code === 4479).body,
    );
    assert.deepEqual(batchComposeTemp.starRand.map(({ dropSite, starInfo }) => [dropSite, starInfo.id]), [[5, 63]]);
    db = new DatabaseSync(databasePath, { readOnly: true });
    batchState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.deepEqual(batchState.starItems.map((star) => [star.id, star.bagType, star.pos, star.gp]), [
      [61, 1, 0, 10], [63, 0, 5, 0],
    ]);

    db = new DatabaseSync(databasePath);
    const batchSublimationState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    batchSublimationState.gold = 150000;
    batchSublimationState.inventory = [
      { templateId: 2100036, bagType: 1, pos: 0, count: 25 },
    ];
    batchSublimationState.starItems = [
      { id: 71, templateId: 205, userId: account.userId, objectId: 0,
        pos: 3, exist: true, bagType: 1, grade: 2, gp: 40, isLock: false },
    ];
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(
      JSON.stringify(batchSublimationState), account.userId,
    );
    db.close();
    db = null;
    const batchSublimateId = send(8794, gameProto.star.OpStarReqMsg, {
      way: 3, mergePos: 3, beginType: 1, endType: 0, itemInfo: [],
    });
    await waitFor(() => received.some((packet) => packet.clientId === batchSublimateId && packet.code === 4953)
      && received.some((packet) => packet.clientId === batchSublimateId && packet.code === 4178)
      && received.some((packet) => packet.clientId === batchSublimateId && packet.code === 115)
      && received.some((packet) => packet.clientId === batchSublimateId && packet.code === 109),
    child, diagnostics, 'Star sublimation and live resource updates');
    const batchSublimateStar = gameProto.star.StarInfoMsg.decode(
      received.find((packet) => packet.clientId === batchSublimateId && packet.code === 4953).body,
    );
    assert.deepEqual([batchSublimateStar.id, batchSublimateStar.templateId,
      batchSublimateStar.bagType, batchSublimateStar.pos, batchSublimateStar.grade, batchSublimateStar.gp],
    [71, 206, 1, 3, 2, 40]);
    // The sublimated Star is also sent as a 4178 move so the client
    // re-renders the slot with the new template instead of keeping the old
    // (unsynthesized) silhouette until relog.
    const batchSublimateMove = gameProto.star.StarMoveRspMsg.decode(
      received.find((packet) => packet.clientId === batchSublimateId && packet.code === 4178).body,
    );
    assert.deepEqual(batchSublimateMove.move.map((entry) => [entry.changeType, entry.changePos,
      entry.star_Info && entry.star_Info.id, entry.star_Info && entry.star_Info.templateId]), [
      [1, 3, 71, 206],
    ]);
    db = new DatabaseSync(databasePath, { readOnly: true });
    batchState = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    db.close();
    db = null;
    assert.equal(batchState.gold, 50000);
    assert.deepEqual(batchState.inventory, [
      { templateId: 2100036, bagType: 1, pos: 0, count: 5 },
    ]);
    assert.equal(batchState.starItems[0].templateId, 206);
    assert.equal(socket.readyState, WebSocket.OPEN, 'Star composition leaves the game socket connected');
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
