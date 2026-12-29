'use strict';

// Reproduction for Diego's report (2026-12-29): refining Espírito Destemido
// (8504, starLevel 2) with Mount Essence never shows any Blessing.
// Seeds the exact live state from his screenshot: starLevel 2, blessing 0,
// 8341 Mount Essence (208051) — essence mode costs ceil(100 / 5) = 20 per
// attempt, threshold for 2 -> 3 stars is 8 (Types=37, Grades=3, Data=8).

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
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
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

test('essence refining Espírito Destemido at star 2 accrues blessing and stars up at 8', {
  timeout: 60000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mount-blessing-'));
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
      // Pin the base +1 refine path: the bonus blessing roll would make exact blessing assertions flaky.
      WARTUNE_MOUNT_REFINE_BONUS_CHANCE: '0',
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
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const login = await registerAndLogin(gameBase, `mount-bless-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const setupDb = new DatabaseSync(databasePath);
    const setupRow = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const setupState = JSON.parse(setupRow.game_state || '{}');
    setupState.tutorialCompletedAt = Date.now();
    setupState.questProgress = {
      active: [{ templateId: 753, conditions: [0, 0, 0, 0] }],
      completed: [],
    };
    setupState.inventory = [
      { id: 1, templateId: 208051, count: 8341, bagType: 1, objectId: 0, pos: 0 },
    ];
    setupState.mountAvatars = [{
      mountTempId: 8504,
      isExist: true,
      activeDate: '2026-10-29 00:00:00',
      expairDate: '2000-01-01 00:00:00',
      param1: 0,
      param2: 0,
      starLevel: 2,
      blessing: 0,
    }];
    setupState.mountTraining = { powerGp: 0, agilityGp: 0, intellectGp: 0, physiqueGp: 0, totalGp: 0 };
    setupDb.prepare(`UPDATE accounts SET grade = 30, has_character = 1, nick_name = ?,
      sex = 1, job = 2, head_id = 4, game_state = ? WHERE user_id = ?`)
      .run(`MountBless${Date.now()}`, JSON.stringify(setupState), account.userId);
    setupDb.close();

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
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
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
    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 60);
    await waitFor(() => received.some((packet) => packet.code === 150)
      && received.some((packet) => packet.code === 113), child, diagnostics, 'character initialization');

    // 8 essence refines: blessing 1..7, then star-up to 3 with blessing reset.
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const start = received.length;
      const clientId = 100 + attempt;
      send(8802, gameProto.campaign.MountEditMsg, { param1: 8504, param2: 1 }, clientId);
      await waitFor(() => received.slice(start).some((packet) => packet.clientId === clientId
        && packet.code === 4679), child, diagnostics, `essence refine ${attempt} single-avatar update`);
      const update = gameProto.campaign.AvatarInfoMsg.decode(
        received.slice(start).find((packet) => packet.clientId === clientId && packet.code === 4679).body,
      );
      assert.equal(Number(update.mountTempId), 8504, `refine ${attempt} updates Espírito Destemido`);
      if (attempt < 8) {
        assert.equal(Number(update.blessing), attempt, `refine ${attempt} shows blessing ${attempt}/8`);
        assert.equal(Number(update.starLevel), 2, `refine ${attempt} keeps star level 2`);
      } else {
        assert.equal(Number(update.starLevel), 3, 'refine 8 stars the mount up to 3');
        assert.equal(Number(update.blessing), 0, 'star-up resets blessing to 0');
      }
      const saved = readSavedState(databasePath, account.userId);
      const mount = saved.mountAvatars.find((entry) => Number(entry.mountTempId) === 8504);
      assert.equal(Number(mount.blessing), attempt < 8 ? attempt : 0,
        `saved blessing after refine ${attempt}`);
      assert.equal(Number(mount.starLevel), attempt < 8 ? 2 : 3,
        `saved star level after refine ${attempt}`);
      assert.equal(saved.inventory.find((item) => Number(item.templateId) === 208051).count,
        8341 - 20 * attempt, `refine ${attempt} consumes 20 Mount Essence`);
    }
    assert.equal(socket.readyState, WebSocket.OPEN, 'refines keep the client connected');
  } finally {
    if (socket) socket.close();
    if (child.exitCode === null) child.kill('SIGTERM');
  }
});
