'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const path = require('node:path');
const test = require('node:test');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const OUT_CITY_WAR_CODES = [9589, 9590, 9593, 9602, 9603, 9604, 9605, 9606, 9607, 9608,
  9679, 9680, 9681, 9683, 9684, 9685];
const OUT_CITY_WAR_NODE_LIST_CODE = 9592;
const OUT_CITY_VEHICLE_INFO_CODE = 9682;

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
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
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

function readState(databasePath, userId) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state || '{}');
  } finally {
    db.close();
  }
}

test('Out City War request handlers report missing shared service without changing local state', {
  timeout: 35000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'out-city-war-fallback');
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
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.0.3',
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let socket;
  const received = [];
  let packetError = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket error: ${packetError}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated realm health');
    const login = await registerAndLogin(baseUrl, `outcity${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const now = Date.now();
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'OutCityProbe', JSON.stringify({
        tutorialCompletedAt: now,
        gold: 10000,
        balens: 500,
        boundBalens: 40,
        inventory: [],
        mailbox: [],
      }), userId,
    );
    db.close();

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
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetError = error.message;
      }
    });

    let txKey = DEFAULT_KEY.slice();
    const loginBody = Buffer.from(gameProto.player.LoginReqMsg.encode({
      playerId: userId,
      ekeys: DEFAULT_KEY,
    }).finish());
    socket.send(encodePacket(20001, 51, loginBody, txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated game session');
    const before = readState(databasePath, userId);

    socket.send(encodePacket(OUT_CITY_WAR_NODE_LIST_CODE, 59, Buffer.alloc(0), txKey));
    await waitFor(() => received.some((packet) => packet.code === 436
      && packet.clientId === 59), child, diagnostics, 'Out City War native node-list snapshot');
    const nodeList = gameProto.army.OutCityAllInfoMsg.decode(
      received.find((packet) => packet.code === 436 && packet.clientId === 59).body,
    );
    assert.deepEqual(nodeList.allInfo, [], 'no local guild-war roster means no fabricated nodes');
    assert.equal(socket.readyState, WebSocket.OPEN);

    socket.send(encodePacket(OUT_CITY_VEHICLE_INFO_CODE, 58, Buffer.alloc(0), txKey));
    await waitFor(() => received.some((packet) => packet.code === 448
      && packet.clientId === 58), child, diagnostics, 'Out City War vehicle-list snapshot');
    const vehicles = gameProto.outercity.VehicleAllInfoMsg.decode(
      received.find((packet) => packet.code === 448 && packet.clientId === 58).body,
    );
    assert.deepEqual(vehicles.allVehicleInfo, [], 'the local realm reports no owned war vehicles');
    assert.equal(socket.readyState, WebSocket.OPEN);

    for (const [index, code] of OUT_CITY_WAR_CODES.entries()) {
      const clientId = 60 + index;
      socket.send(encodePacket(code, clientId, Buffer.alloc(0), txKey));
      await waitFor(() => received.some((packet) => packet.code === 111
        && packet.clientId === clientId), child, diagnostics, `Out City War fallback for ${code}`);
      const response = gameProto.chat.ChatChannelMsg.decode(
        received.find((packet) => packet.code === 111 && packet.clientId === clientId).body,
      );
      assert.match(response.encodeMsg, /shared guild-war service/i);
      assert.equal(socket.readyState, WebSocket.OPEN);
    }

    assert.deepEqual(readState(databasePath, userId), before,
      'all ten unavailable operations preserve balances, inventory and progression');
    const dbAfter = new DatabaseSync(databasePath, { readOnly: true });
    const events = dbAfter.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json || '{}'))
      .filter((entry) => entry.service === 'out-city-war');
    const unhandled = dbAfter.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN
        (9589, 9590, 9593, 9602, 9603, 9604, 9605, 9606, 9607, 9608,
         9679, 9680, 9681, 9682, 9683, 9684, 9685, 9592)`).get();
    assert.deepEqual(events.map((entry) => Number(entry.code)).sort((a, b) => a - b), OUT_CITY_WAR_CODES);
    assert.ok(events.every((entry) => entry.reason === 'shared-guild-war-service-unavailable'));
    assert.equal(Number(unhandled.count), 0);
    const nodeListEvents = dbAfter.prepare(`SELECT details_json FROM events
      WHERE name = 'out-city-war-node-list-served' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json || '{}'));
    assert.ok(nodeListEvents.some((entry) => Number(entry.code) === OUT_CITY_WAR_NODE_LIST_CODE
      && Number(entry.nodeCount) === 0 && entry.reason === 'no-local-guild-war-nodes'));
    const vehicleListEvents = dbAfter.prepare(`SELECT details_json FROM events
      WHERE name = 'outer-city-vehicle-list-served' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json || '{}'));
    assert.ok(vehicleListEvents.some((entry) => Number(entry.vehicleCount) === 0));
    dbAfter.close();
    assert.equal(packetError, '');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 2000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
});
