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

async function waitFor(predicate, child, output, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`${label}: server exited\n${output()}`);
    if (Date.now() >= deadline) throw new Error(`${label}: timed out\n${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function releaseTable(name) {
  const projectRoot = path.resolve(__dirname, '..');
  const mapPath = path.join(projectRoot, 'server', 'data', 'release-config-map-4.2.0.2.json');
  const assetMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  const logicalPath = `res/release/config/${name}.json`;
  const sourcePath = assetMap[logicalPath];
  assert.ok(sourcePath, `the active 4.2 release map contains ${logicalPath}`);
  const filename = path.resolve(projectRoot, sourcePath);
  assert.ok(filename.startsWith(`${projectRoot}${path.sep}`), `${name} resolves inside the project`);
  const data = JSON.parse(fs.readFileSync(filename, 'utf8'));
  return Array.isArray(data[name]) ? data[name] : data;
}

test('Stargazing request 9041 opens, grants Star Wishes, upgrades maps and formation, and refreshes stats live', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'stargazing-protocol');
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

    const login = await registerAndLogin(baseUrl, `stargazing-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const item = (id, templateId, count, pos) => ({
      id, templateId, count, bagType: 1, objectId: 0, pos, bind: true,
    });
    db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'StargazingProtocolProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(),
        gold: 1000000,
        balens: 1000,
        inventory: [
          item(1, 2125149, 1, 0),
          item(2, 2125135, 30, 1),
          item(3, 2125147, 30, 2),
          item(4, 2125148, 30, 3),
        ],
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

    const sendStargazing = (payload, label) => {
      const id = send(9041, gameProto.stargazing.StargazingOpMsg, payload);
      return waitFor(() => received.some((packet) => packet.clientId === id && packet.code === 275),
        child, diagnostics, label).then(() => ({
        id,
        response: gameProto.stargazing.StargazingResponseMsg.decode(
          received.find((packet) => packet.clientId === id && packet.code === 275).body,
        ),
      }));
    };
    const sendDig = (payload, label) => {
      const id = send(9041, gameProto.stargazing.StargazingOpMsg, payload);
      return waitFor(() => received.some((packet) => packet.clientId === id && packet.code === 276),
        child, diagnostics, label).then(() => ({
        id,
        response: gameProto.stargazing.StargazingDigResponseMsg.decode(
          received.find((packet) => packet.clientId === id && packet.code === 276).body,
        ),
      }));
    };

    const opened = await sendStargazing({ op: 0 }, 'Stargazing open snapshot');
    assert.equal(opened.response.op, 0);
    assert.equal(opened.response.infoMsg.zodiacSign.length, 12);

    const wish = await sendStargazing({ op: 1, count: 1, usePoint: false }, 'Star Wish');
    assert.equal(wish.response.op, 1);
    assert.equal(wish.response.dropItemIds.length, 1);
    const rewardRow = releaseTable('t_s_dropitem').find((entry) => Number(entry.Id) === wish.response.dropItemIds[0]);
    assert.ok(rewardRow, 'Star Wish response identifies a release drop row');
    await waitFor(() => received.some((packet) => packet.clientId === wish.id && packet.code === 115),
      child, diagnostics, 'Star Wish bag update');

    const balensWish = await sendStargazing({ op: 1, count: 1, usePoint: true }, 'Balens Star Wish');
    assert.equal(balensWish.response.op, 1);
    assert.equal(balensWish.response.dropItemIds.length, 1);
    await waitFor(() => received.some((packet) => packet.clientId === balensWish.id && packet.code === 3),
      child, diagnostics, 'Balens wallet refresh after Star Wish');

    const sites = await sendDig({ op: 4 }, 'field Stargazing sites');
    assert.equal(sites.response.count, 30);
    assert.equal(sites.response.node.length, 5);
    const collectedNodeId = sites.response.node[0].id;
    assert.ok(collectedNodeId > 0);
    const dig = await sendDig({ op: 5, nodeID: collectedNodeId }, 'field Stargazing collection');
    assert.equal(dig.response.count, 20);
    assert.equal(dig.response.node.length, 5);
    assert.ok(dig.response.node.every((node) => node.id !== collectedNodeId));
    await waitFor(() => received.some((packet) => packet.clientId === dig.id && packet.code === 115),
      child, diagnostics, 'field Stargazing reward bag update');

    const map = await sendStargazing({ op: 3, index: 1 }, 'Star Map activation');
    assert.equal(map.response.infoMsg.zodiacSign[0].mapFragments, 1);
    assert.ok(map.response.infoMsg.totalProperty.attack > 0);
    await waitFor(() => received.some((packet) => packet.clientId === map.id && packet.code === 113),
      child, diagnostics, 'live hero stats after Star Map activation');
    let hero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.find((packet) => packet.clientId === map.id && packet.code === 113).body,
    );
    assert.ok(hero.totalPhyAttack > 0);

    const formation = await sendStargazing({ op: 2, index: 1 }, 'Star Potential upgrade');
    assert.equal(formation.response.infoMsg.zodiacSign[0].formationPoints, 1);
    assert.equal(formation.response.infoMsg.zodiacSign[0].formationLuck, 0);
    await waitFor(() => received.some((packet) => packet.clientId === formation.id && packet.code === 113),
      child, diagnostics, 'live hero stats after Star Potential upgrade');
    hero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.find((packet) => packet.clientId === formation.id && packet.code === 113).body,
    );
    assert.ok(hero.totalPhyAttack > 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'the Stargazing flow keeps the connection open');

    db = new DatabaseSync(databasePath, { readOnly: true });
    const stored = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(stored.stargazing.zodiacSigns[0].mapFragments, 1);
    assert.equal(stored.stargazing.zodiacSigns[0].formationPoints, 1);
    assert.equal(stored.stargazing.dig.usedCount, 10);
    assert.equal(stored.stargazing.dig.nodes.length, 5);
    assert.equal(stored.balens, 820);
    assert.ok(stored.inventory.some((entry) => entry.templateId === Number(rewardRow.ItemId)));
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
