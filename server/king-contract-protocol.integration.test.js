'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('King Contract self-purchase charges release cost and persists expiry', { timeout: 20000 }, async (t) => {
  const tempRoot = createTestWorkspace(t, 'king-contract');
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
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => `${packet.code}/${packet.clientId}`).join(', ')}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  t.after(async () => {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGKILL');
      });
    }
  });

  const received = [];
  const packetErrors = [];
  try {
    const healthDeadline = Date.now() + 10000;
    let healthy = false;
    while (!healthy && Date.now() < healthDeadline) {
      try { healthy = (await fetch(`${baseUrl}/health`)).ok; } catch {}
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(healthy, true, `isolated server did not start: ${diagnostics()}`);

    const login = await registerAndLogin(baseUrl, `king-contract-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'KingContractProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(), balens: 500, point: 500,
        boundBalens: 100, giftToken: 100, gold: 600000,
        armyPawns: [
          { site: 1, templateId: 10110, count: 1 },
          { site: 1, templateId: 10210, count: 1 },
          { site: 1, templateId: 10310, count: 1 },
          { site: 1, templateId: 10410, count: 1 },
          { site: 1, templateId: 10510, count: 1 },
        ],
        pawnSpecialAbilities: {
          101: { specialAbility: 110, tempSpecial: 0, blessNum: 0 },
          102: { specialAbility: 200, tempSpecial: 0, blessNum: 0 },
          103: { specialAbility: 300, tempSpecial: 0, blessNum: 0 },
          104: { specialAbility: 400, tempSpecial: 0, blessNum: 0 },
          105: { specialAbility: 500, tempSpecial: 0, blessNum: 0 },
        },
      }),
      account.userId,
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
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    let clientId = 1;
    const send = (code, proto, payload) => {
      const id = clientId++;
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, id, body, txKey));
      return id;
    };
    const waitResponse = async (id, code, label) => {
      await waitFor(() => received.some((packet) => packet.code === code
        && packet.clientId === id), child, diagnostics, label);
      return received.find((packet) => packet.code === code && packet.clientId === id);
    };

    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitResponse(loginId, 3, 'game login');

    const purchaseId = send(8543, gameProto.player.KingContractBuyMsg, {
      use: false, friendId: account.userId, ids: [7],
    });
    await waitResponse(purchaseId, 3, 'player wallet refresh');
    const snapshotPacket = await waitResponse(purchaseId, 4434, 'King Contract snapshot');
    const snapshot = gameProto.player.KingContractMsg.decode(snapshotPacket.body);
    assert.ok(snapshot.kingContractInfos.some((row) => Number(row.contractId) === 7),
      'the purchased release contract appears in the active snapshot');
    assert.equal(packetErrors.length, 0, `protocol decoder errors: ${packetErrors.join('; ')}`);

    const saved = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = saved.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(Number(state.balens), 450, 'exactly 50 release-configured Balens are charged');
      assert.equal(Number(state.point), 450, 'legacy Balens alias remains synchronized');
      assert.ok(Number(state.kingContractEnds['7']) > Date.now(), 'contract expiry is persisted');
    } finally { saved.close(); }

    const convert = async (targetTemplateId, payType, label) => {
      const requestId = clientId++;
      const body = Buffer.from(gameProto.army.PawnChangeMsg.encode({
        curPawnTempId: 10110, tarPawnTempId: targetTemplateId, payType,
      }).finish());
      socket.send(encodePacket(8580, requestId, body, txKey));
      const response = await waitResponse(requestId, 116, `${label} troop specialty refresh`);
      return gameProto.army.ArmyPawnInfoMsg.decode(response.body);
    };
    const readState = () => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const row = stateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
          .get(account.userId);
        return JSON.parse(row.game_state);
      } finally { stateDb.close(); }
    };

    const balenPawn = await convert(10210, 1, 'unbound-Balens');
    assert.equal(Number(balenPawn.tempateId), 10210);
    assert.equal(String(balenPawn.specialTempIds), '250',
      'source grade ten transfers onto the destination troop specialty type');
    let convertedState = readState();
    assert.equal(Number(convertedState.balens), 250, 'pay type 1 charges the release 200-Balen cost');
    assert.equal(Number(convertedState.pawnSpecialAbilities['102'].specialAbility), 250);

    const boundFirstPawn = await convert(10310, 3, 'bound-first');
    assert.equal(String(boundFirstPawn.specialTempIds), '350');
    convertedState = readState();
    assert.equal(Number(convertedState.boundBalens), 0, 'pay type 3 spends bound Balens first');
    assert.equal(Number(convertedState.balens), 150, 'pay type 3 spends the remaining cost from Balens');
    assert.equal(Number(convertedState.pawnSpecialAbilities['103'].specialAbility), 350);

    const goldPawn = await convert(10410, 2, 'Gold');
    assert.equal(String(goldPawn.specialTempIds), '450');
    convertedState = readState();
    assert.equal(Number(convertedState.gold), 100000, 'pay type 2 charges the release 500,000 Gold cost');
    assert.equal(Number(convertedState.pawnSpecialAbilities['104'].specialAbility), 450);

    const rejectId = clientId++;
    socket.send(encodePacket(8580, rejectId, Buffer.from(gameProto.army.PawnChangeMsg.encode({
      curPawnTempId: 10110, tarPawnTempId: 10510, payType: 2,
    }).finish()), txKey));
    await waitResponse(rejectId, 111, 'insufficient-Gold rejection');
    const rejectedState = readState();
    assert.equal(Number(rejectedState.gold), 100000, 'insufficient Gold does not charge');
    assert.equal(Number(rejectedState.pawnSpecialAbilities['105'].specialAbility), 500,
      'insufficient Gold does not change the destination specialty');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) child.kill();
  }
});
