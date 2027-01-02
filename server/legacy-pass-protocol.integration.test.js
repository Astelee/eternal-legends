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
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readState(databasePath, userId) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state || '{}');
  } finally {
    db.close();
  }
}

function loadTable(configDir, tableName) {
  const file = fs.readdirSync(configDir).find((name) => name.startsWith(`${tableName}-`)
    && name.endsWith('.json'));
  assert.ok(file, `release table ${tableName} exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[tableName];
}

test('Welfare Pass reward request returns its snapshot and settles eligible base rewards once', {
  timeout: 45000,
}, async () => {
  const configDir = path.resolve(__dirname, '../res/release/config');
  const now = Date.now();
  const passPeriods = loadTable(configDir, 't_s_passindex');
  const currentPeriod = passPeriods.find((row) => {
    const opens = Date.parse(`${String(row.OpenDate).replace(' ', 'T')}Z`);
    const closes = Date.parse(`${String(row.CloseDate).replace(' ', 'T')}Z`);
    return opens <= now && now < closes;
  });
  assert.ok(currentPeriod, 'the current release data has an open Welfare Pass claim window');
  const passIndex = Number(currentPeriod.Id);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-legacy-pass-'));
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
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  let socket;
  const received = [];
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');
    const login = await registerAndLogin(gameBase, `welfare${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 81,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'WelfarePassProbe', JSON.stringify({
        tutorialCompletedAt: now,
        gold: 0,
        inventory: [],
        mailbox: [],
        legacyWelfarePasses: {
          [passIndex]: {
            grade: 2,
            exp: 0,
            isPay: false,
            isPayLuxury: false,
            claims: { base: [], advanced: [], luxury: [] },
          },
        },
      }), userId,
    );
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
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
    const sendLogin = () => {
      const body = Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: userId, ekeys: DEFAULT_KEY }).finish());
      socket.send(encodePacket(20001, 51, body, txKey));
      txKey = DEFAULT_KEY.slice();
    };
    const request = async (payload, clientId, label) => {
      const from = received.length;
      const body = Buffer.from(gameProto.active.PassInfoReqMsg.encode(payload).finish());
      socket.send(encodePacket(8803, clientId, body, txKey));
      await waitFor(() => received.slice(from).some((packet) => packet.code === 4725
        && packet.clientId === clientId), child, diagnostics, label);
      return gameProto.active.PassInfoResMsg.decode(
        received.find((packet, index) => index >= from && packet.code === 4725
          && packet.clientId === clientId).body,
      );
    };
    sendLogin();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated game session');

    const initial = await request({ op: 1 }, 52, 'Welfare Pass reward snapshot');
    assert.equal(Number(initial.passIndex), passIndex);
    assert.equal(Number(initial.grade), 2);
    assert.ok(Number(initial.state) > 0);
    assert.equal(Buffer.from(initial.baseReward)[0], 0);

    const first = await request({ op: 2, type: 1, index: 1 }, 53, 'base reward grade 1 claim');
    assert.equal(Buffer.from(first.baseReward)[0] & 1, 1);
    assert.equal(readState(databasePath, userId).gold, 1_000_000,
      'grade 1 follows its release reward and credits the configured Gold once');

    const allRemaining = await request({ op: 3 }, 54, 'claim all remaining eligible base rewards');
    assert.equal(Buffer.from(allRemaining.baseReward)[0] & 3, 3);
    assert.ok(readState(databasePath, userId).inventory.some((entry) => entry.templateId === 208056
      && entry.count === 1), 'grade 2 grants its release item');
    const stateAfterAll = readState(databasePath, userId);
    const inventoryAfterAll = structuredClone(stateAfterAll.inventory);
    const goldAfterAll = stateAfterAll.gold;
    await request({ op: 3 }, 55, 'duplicate claim-all request');
    const afterDuplicate = readState(databasePath, userId);
    assert.equal(afterDuplicate.gold, goldAfterAll);
    assert.deepEqual(afterDuplicate.inventory, inventoryAfterAll,
      'an empty repeated bulk claim creates no duplicate delivery');
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Welfare Pass login PlayerMsg carries isPassOpen and the task snapshot lists the daily missions', {
  timeout: 45000,
}, async () => {
  // Regression test (Jan 2 2027, Diego: "Recompensas do guerreiro não
  // aparece para mim"): the server never sent PlayerMsg.isPassOpen, so the
  // client never requested the pass snapshots (8803/8804) on login and the
  // pass window opened as a dead shell — reward grid from the local tables
  // (all locked), level 0 / 0 EXP, "Coletar Rápido" disabled and the "Hoje"
  // tab with no missions. The login PlayerMsg must carry isPassOpen=true
  // while a pass period is running, and 8804 must return the daily tasks.
  const configDir = path.resolve(__dirname, '../res/release/config');
  const now = Date.now();
  const passPeriods = loadTable(configDir, 't_s_passindex');
  const currentPeriod = passPeriods.find((row) => {
    const opens = Date.parse(`${String(row.OpenDate).replace(' ', 'T')}Z`);
    const closes = Date.parse(`${String(row.CloseDate).replace(' ', 'T')}Z`);
    return opens <= now && now < closes;
  });
  assert.ok(currentPeriod, 'the current release data has an open Welfare Pass claim window');
  const passIndex = Number(currentPeriod.Id);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-legacy-pass-login-'));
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
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  let socket;
  const received = [];
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');
    const login = await registerAndLogin(gameBase, `welfare-login${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 81,
      job = 1, sex = 1 WHERE user_id = ?`).run('WelfarePassLoginProbe', userId);
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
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
    const sendLogin = () => {
      const body = Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: userId, ekeys: DEFAULT_KEY }).finish());
      socket.send(encodePacket(20001, 61, body, txKey));
      txKey = DEFAULT_KEY.slice();
    };
    sendLogin();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics,
      'login PlayerMsg');
    const playerInfo = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.code === 3).body,
    );
    assert.equal(playerInfo.isPassOpen, true,
      'the login PlayerMsg must flag the Welfare Pass as open while a period runs');

    const tasksFrom = received.length;
    socket.send(encodePacket(8804, 62, Buffer.alloc(0), txKey));
    await waitFor(() => received.slice(tasksFrom).some((packet) => packet.code === 4726
      && packet.clientId === 62), child, diagnostics, 'Welfare Pass task snapshot');
    const tasks = gameProto.active.PassTaskAllInfoMsg.decode(
      received.find((packet, index) => index >= tasksFrom && packet.code === 4726
        && packet.clientId === 62).body,
    );
    assert.equal(Number(tasks.grade), 0);
    assert.ok(Array.isArray(tasks.passTask) && tasks.passTask.length === 5,
      'the "Hoje" tab must list the 5 daily missions');
    assert.ok(tasks.passTask.every((task) => Number(task.area) === 1),
      'all listed missions are daily (area 1)');
    assert.ok(tasks.passTask.every((task) => [1001, 1007, 1014, 1015, 1022]
      .includes(Number(task.taskId))), 'missions use the tracked daily task ids');
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
