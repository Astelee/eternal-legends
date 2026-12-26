'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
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
  await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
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

function readSavedState(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    return JSON.parse(row.game_state || '{}');
  } finally {
    database.close();
  }
}

test('Combat Guardian list, level and star upgrades use release costs and update character stats live', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-combat-guardian-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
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
  let socket;
  const diagnostics = () => `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}`
    + `\nchat messages: ${received.filter((packet) => packet.code === 111).map((packet) => {
      try { return gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg; } catch { return '<decode failed>'; }
    }).join(' | ')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const login = await registerAndLogin(gameBase, `guardian-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const setup = new DatabaseSync(databasePath);
    const inventory = [
      { id: 1, templateId: 2300001, count: 2, bagType: 1, objectId: 0, pos: 0 },
      { id: 2, templateId: 2300211, count: 1, bagType: 1, objectId: 0, pos: 1 },
    ];
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      gold: 20000000,
      inventory,
      combatGuardians: [],
    };
    setup.prepare('UPDATE accounts SET grade = 30, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(state), Number(account.userId));
    setup.close();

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
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 21);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'gateway login');

    let start = received.length;
    send(9034, gameProto.combatguardian.CombatGuardianOpReq, { op: 0, templateId: 0 }, 22);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4873), child, diagnostics, 'guardian list');
    let responsePacket = received.slice(start).find((packet) => packet.code === 4873);
    let response = gameProto.combatguardian.CombatGuardianOpRes.decode(responsePacket.body);
    assert.equal(response.guardians.length, 7);
    assert.deepEqual({ ...response.guardians[0] }, { templateId: 1, level: 0, star: 0 });

    start = received.length;
    send(9034, gameProto.combatguardian.CombatGuardianOpReq, { op: 1, templateId: 1 }, 23);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4873)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'guardian level-up');
    responsePacket = received.slice(start).find((packet) => packet.code === 4873);
    response = gameProto.combatguardian.CombatGuardianOpRes.decode(responsePacket.body);
    assert.deepEqual({ ...response.guardians[0] }, { templateId: 1, level: 1, star: 0 });
    assert.equal(response.attributes['20'], 2);
    assert.equal(response.attributes['14'], 32);
    let stateAfterLevel = readSavedState(databasePath, account.userId);
    assert.equal(stateAfterLevel.gold, 19990000);
    assert.equal(stateAfterLevel.combatGuardians[0].level, 1);
    assert.equal(stateAfterLevel.inventory.find((item) => item.templateId === 2300001), undefined);
    const heroPacket = received.slice(start).find((packet) => packet.code === 113);
    const heroAfterLevel = gameProto.army.SimpleHeroInfoMsg.decode(heroPacket.body);
    assert.equal(heroAfterLevel.fireResi, 32);
    assert.equal(heroAfterLevel.reduceResi, 2);

    start = received.length;
    send(9034, gameProto.combatguardian.CombatGuardianOpReq, { op: 2, templateId: 1 }, 24);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4873)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113), child, diagnostics, 'guardian star-up');
    responsePacket = received.slice(start).find((packet) => packet.code === 4873);
    response = gameProto.combatguardian.CombatGuardianOpRes.decode(responsePacket.body);
    assert.deepEqual({ ...response.guardians[0] }, { templateId: 1, level: 1, star: 1 });
    assert.equal(response.attributes['20'], 78);
    assert.equal(response.attributes['14'], 1535);
    stateAfterLevel = readSavedState(databasePath, account.userId);
    assert.equal(stateAfterLevel.gold, 9990000);
    assert.equal(stateAfterLevel.inventory.find((item) => item.templateId === 2300211), undefined);
    const heroAfterStar = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 113).body,
    );
    assert.equal(heroAfterStar.fireResi - heroAfterLevel.fireResi, 1535 - 32);
    assert.equal(heroAfterStar.reduceResi, 78);

    start = received.length;
    send(9034, gameProto.combatguardian.CombatGuardianOpReq, { op: 1, templateId: 1 }, 25);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4873)
      && received.slice(start).some((packet) => packet.code === 111), child, diagnostics, 'insufficient-mat rejection');
    response = gameProto.combatguardian.CombatGuardianOpRes.decode(
      received.slice(start).find((packet) => packet.code === 4873).body,
    );
    assert.deepEqual({ ...response.guardians[0] }, { templateId: 1, level: 1, star: 1 });
    const afterRejectedUpgrade = readSavedState(databasePath, account.userId);
    assert.deepEqual(afterRejectedUpgrade.combatGuardians, stateAfterLevel.combatGuardians);
    assert.equal(afterRejectedUpgrade.gold, stateAfterLevel.gold);
    assert.equal(packetErrors.length, 0, diagnostics());
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
