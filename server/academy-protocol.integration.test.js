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
const { PRIMARY_RESEARCH_TYPES, ADVANCED_RESEARCH_TYPES } = require('./academy');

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
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, getDiagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getDiagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${getDiagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Academy opens native research tracks and applies a research upgrade over the live gateway', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-academy-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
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
  const diagnostics = () => `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated game server health');

    const login = await registerAndLogin(gameBase, `academy-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const seededGameState = {
      weary: 200,
      gold: 10000,
      crystals: 0,
      tutorialCompletedAt: Date.now(),
      buildings: [
        { buildingId: 1, templateId: 90119, sonType: 901, property1: 0, property2: 0, levyNum: 0 },
        { buildingId: 2, templateId: 50119, sonType: 501, property1: 0, property2: 0, levyNum: 0 },
      ],
    };
    const setupDb = new DatabaseSync(databasePath);
    try {
      setupDb.prepare(`UPDATE accounts SET nick_name = ?, has_character = 1, grade = 19,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('AcademyTester', JSON.stringify(seededGameState), account.userId);
    } finally {
      setupDb.close();
    }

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
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 61);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'gateway login');

    const infoStart = received.length;
    send(8281, null, null, 62);
    await waitFor(() => received.slice(infoStart).some((packet) => packet.code === 4130)
      && received.slice(infoStart).some((packet) => packet.code === 4155),
    child, diagnostics, 'Academy building and research queue data');

    const infoPackets = received.slice(infoStart);
    const buildings = gameProto.building.BuildingInfoListMsg.decode(
      infoPackets.find((packet) => packet.code === 4130).body,
    ).building;
    const researchTypes = new Set(buildings.map((building) => Number(building.sonType)));
    for (const sonType of PRIMARY_RESEARCH_TYPES) {
      assert.ok(researchTypes.has(sonType), `primary research track ${sonType} is present`);
    }
    for (const sonType of ADVANCED_RESEARCH_TYPES) {
      assert.equal(researchTypes.has(sonType), false, `advanced research track ${sonType} stays locked below level 50`);
    }
    const orderList = gameProto.building.BuildOrderList.decode(
      infoPackets.find((packet) => packet.code === 4155).body,
    );
    const researchOrder = orderList.buildOrder.find((order) => Number(order.orderType) === 2);
    assert.ok(researchOrder, 'Academy receives a native type-2 technology queue');
    assert.equal(Number(researchOrder.remainTime), 0, 'the technology queue starts idle');

    const researchBuilding = buildings.find((building) => Number(building.sonType) === PRIMARY_RESEARCH_TYPES[0]);
    assert.ok(researchBuilding);
    const upgradeStart = received.length;
    send(8203, gameProto.building.BuildingOptionReqMsg, { buildingId: researchBuilding.buildingId }, 63);
    await waitFor(() => received.slice(upgradeStart).some((packet) => packet.code === 4130),
      child, diagnostics, 'native research-upgrade update');
    const updatedBuildings = gameProto.building.BuildingInfoListMsg.decode(
      received.slice(upgradeStart).find((packet) => packet.code === 4130).body,
    ).building;
    const upgradedResearch = updatedBuildings.find((building) => Number(building.buildingId) === Number(researchBuilding.buildingId));
    assert.equal(Number(upgradedResearch.templateId), 130401,
      'first research level advances to the shipped grade-1 template');

    const savedDb = new DatabaseSync(databasePath);
    try {
      const row = savedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const savedState = JSON.parse(row.game_state);
      assert.equal(Number(savedState.gold), 9500, 'the bundled 500-Gold research cost persists');
      assert.ok(savedState.buildings.some((building) => Number(building.templateId) === 130401));

      const level50State = {
        ...savedState,
        buildings: savedState.buildings.map((building) => {
          if (Number(building.sonType) === 901) return { ...building, templateId: 90150 };
          if (Number(building.sonType) === 501) return { ...building, templateId: 50150 };
          return building;
        }),
      };
      savedDb.prepare('UPDATE accounts SET grade = 50, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(level50State), account.userId);
    } finally {
      savedDb.close();
    }

    const advancedStart = received.length;
    send(8281, null, null, 64);
    await waitFor(() => received.slice(advancedStart).some((packet) => packet.code === 4130),
      child, diagnostics, 'level-50 Academy research tracks');
    const advancedBuildings = gameProto.building.BuildingInfoListMsg.decode(
      received.slice(advancedStart).find((packet) => packet.code === 4130).body,
    ).building;
    const advancedTypes = new Set(advancedBuildings.map((building) => Number(building.sonType)));
    for (const sonType of ADVANCED_RESEARCH_TYPES) {
      assert.ok(advancedTypes.has(sonType), `advanced research track ${sonType} opens when player and Academy reach level 50`);
    }
    assert.equal(socket.readyState, WebSocket.OPEN, 'research leaves the gateway connection open');
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once('exit', resolve);
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
