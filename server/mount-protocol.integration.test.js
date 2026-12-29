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

test('mount packets train attributes, refine owned mounts, and push live state without disconnecting', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mount-protocol-'));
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

    const login = await registerAndLogin(gameBase, `mount-${Date.now()}`);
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
      { id: 1, templateId: 208017, count: 30, bagType: 1, objectId: 0, pos: 0 },
      { id: 2, templateId: 2180002, count: 2, bagType: 1, objectId: 0, pos: 1 },
      { id: 3, templateId: 208051, count: 5, bagType: 1, objectId: 0, pos: 2 },
      { id: 4, templateId: 2183015, count: 1, bagType: 1, objectId: 0, pos: 3 },
      { id: 5, templateId: 2183430, count: 1, bagType: 1, objectId: 0, pos: 4 },
    ];
    setupState.mountAvatars = [{
      mountTempId: 1002,
      isExist: true,
      activeDate: '2026-10-29 00:00:00',
      expairDate: '2000-01-01 00:00:00',
      param1: 0,
      param2: 0,
      starLevel: 0,
      blessing: 0,
    }, {
      mountTempId: 9001,
      isExist: true,
      activeDate: '2026-10-29 00:00:00',
      expairDate: '2000-01-01 00:00:00',
      starLevel: 0,
      blessing: 0,
    }];
    setupState.mountTraining = { powerGp: 0, agilityGp: 0, intellectGp: 0, physiqueGp: 0, totalGp: 0 };
    setupDb.prepare(`UPDATE accounts SET grade = 30, has_character = 1, nick_name = ?,
      sex = 1, job = 2, head_id = 4, game_state = ? WHERE user_id = ?`)
      .run(`MountTest${Date.now()}`, JSON.stringify(setupState), account.userId);
    setupDb.close();
    let saved;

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

    const listStart = received.length;
    send(8530, gameProto.campaign.MountAvatarMsg, {}, 70);
    await waitFor(() => received.slice(listStart).some((packet) => packet.clientId === 70 && packet.code === 4427)
      && received.slice(listStart).some((packet) => packet.clientId === 70 && packet.code === 4426)
      && received.slice(listStart).some((packet) => packet.clientId === 70 && packet.code === 789),
    child, diagnostics, 'mount list and mount training info');
    const initialMounts = gameProto.campaign.MountAvatarMsg.decode(
      received.slice(listStart).find((packet) => packet.clientId === 70 && packet.code === 4427).body,
    );
    assert.ok(initialMounts.avatarInfo.some((entry) => Number(entry.mountTempId) === 1002),
      'the character-owned mount is included alongside the grade-16 starter mount');
    const initialKingList = gameProto.campaign.MountKingListMsg.decode(
      received.slice(listStart).find((packet) => packet.clientId === 70 && packet.code === 789).body,
    );
    assert.deepEqual(initialKingList.kingList.map((entry) => Number(entry.templateId)), [9001, 9002, 9003, 9004],
      'mount initialization sends all configured King mount progression rows');

    const kingTrainingStart = received.length;
    send(8540, gameProto.campaign.MountEditMsg, { param1: 9001, param2: 5 }, 84);
    await waitFor(() => received.slice(kingTrainingStart).some((packet) => packet.clientId === 84 && packet.code === 115)
      && received.slice(kingTrainingStart).some((packet) => packet.clientId === 84 && packet.code === 771)
      && received.slice(kingTrainingStart).some((packet) => packet.clientId === 84 && packet.code === 113),
    child, diagnostics, 'King mount training result, bag, and live hero stats');
    const trainedKing = gameProto.campaign.MountKingInfoMsg.decode(
      received.slice(kingTrainingStart).find((packet) => packet.clientId === 84 && packet.code === 771).body,
    );
    assert.equal(Number(trainedKing.templateId), 9001);
    assert.equal(Number(trainedKing.gp), 50);
    assert.equal(Number(trainedKing.level), 0);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => Number(item.templateId) === 208017).count, 25,
      'King training consumes exactly the requested number of Mount Training Whips');
    assert.equal(saved.mountKingProgress.find((entry) => Number(entry.templateId) === 9001).gp, 50);
    assert.equal(socket.readyState, WebSocket.OPEN, 'King training keeps the client connected');

    const activateMountStart = received.length;
    send(8536, gameProto.campaign.MountEditMsg, { param1: 8651, payType: 0 }, 82);
    await waitFor(() => received.slice(activateMountStart).some((packet) => packet.clientId === 82 && packet.code === 115)
      && received.slice(activateMountStart).some((packet) => packet.clientId === 82 && packet.code === 4427)
      && received.slice(activateMountStart).some((packet) => packet.clientId === 82 && packet.code === 4426),
    child, diagnostics, 'activate a timed mount and refresh bag, mount list, and mount info');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.some((entry) => Number(entry.templateId) === 2183430), false,
      'activation consumes the matching 30-day card');
    const timedMount = saved.mountAvatars.find((entry) => Number(entry.mountTempId) === 8651);
    const activationMs = Date.parse(`${timedMount.activeDate.replace(' ', 'T')}Z`);
    const expiryMs = Date.parse(`${timedMount.expairDate.replace(' ', 'T')}Z`);
    assert.equal(expiryMs - activationMs, 30 * 24 * 60 * 60 * 1000,
      'the shipped 30-day duration is stored');
    assert.equal(socket.readyState, WebSocket.OPEN, 'mount activation does not disconnect the client');

    const duplicateActivationStart = received.length;
    send(8536, gameProto.campaign.MountEditMsg, { param1: 8651, payType: 0 }, 83);
    await waitFor(() => received.slice(duplicateActivationStart).some((packet) => packet.clientId === 83
      && packet.code === 111), child, diagnostics, 'reject mount activation without a second card');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountAvatars.filter((entry) => Number(entry.mountTempId) === 8651).length, 1,
      'a repeated activation does not duplicate the mount');
    assert.equal(socket.readyState, WebSocket.OPEN, 'rejected activation leaves the client connected');

    const cardUseStart = received.length;
    send(5006, gameProto.item.ItemUseMsg, { bagType: 1, pos: 3, count: 1 }, 76);
    await waitFor(() => received.slice(cardUseStart).some((packet) => packet.clientId === 76 && packet.code === 115)
      && received.slice(cardUseStart).some((packet) => packet.clientId === 76 && packet.code === 4427)
      && received.slice(cardUseStart).some((packet) => packet.clientId === 76 && packet.code === 4426),
    child, diagnostics, 'mount card use, live bag refresh, and mount list refresh');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.some((entry) => Number(entry.templateId) === 2183015), false,
      'using a valid mount card consumes it');
    assert.ok(saved.mountAvatars.some((entry) => Number(entry.mountTempId) === 8235),
      'using a valid mount card unlocks the matching mount');

    const selectMountStart = received.length;
    send(8532, gameProto.campaign.MountEditMsg, { param1: 8235 }, 77);
    await waitFor(() => received.slice(selectMountStart).some((packet) => packet.clientId === 77
      && packet.code === 4426), child, diagnostics, 'select owned mount appearance');
    const selectedMountInfo = gameProto.campaign.MountInfoMsg.decode(
      received.slice(selectMountStart).find((packet) => packet.clientId === 77 && packet.code === 4426).body,
    );
    assert.equal(Number(selectedMountInfo.mountTempId), 8235,
      'the native mount panel receives the newly selected owned mount');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountActiveId, 8235, 'the selected mount appearance persists');

    const dismountStart = received.length;
    send(8533, gameProto.campaign.MountEditMsg, { param1: 0 }, 79);
    await waitFor(() => received.slice(dismountStart).some((packet) => packet.clientId === 79
      && packet.code === 4426), child, diagnostics, 'dismount update');
    const dismountedInfo = gameProto.campaign.MountInfoMsg.decode(
      received.slice(dismountStart).find((packet) => packet.clientId === 79 && packet.code === 4426).body,
    );
    assert.equal(Number(dismountedInfo.mountTempId), 0, 'the client receives the dismounted state');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountRiding, false, 'the dismounted state persists');
    assert.equal(saved.mountActiveId, 8235, 'dismounting preserves the chosen mount appearance');

    const mountStart = received.length;
    send(8533, gameProto.campaign.MountEditMsg, { param1: 1 }, 80);
    await waitFor(() => received.slice(mountStart).some((packet) => packet.clientId === 80
      && packet.code === 4426), child, diagnostics, 'mount update');
    const mountedInfo = gameProto.campaign.MountInfoMsg.decode(
      received.slice(mountStart).find((packet) => packet.clientId === 80 && packet.code === 4426).body,
    );
    assert.equal(Number(mountedInfo.mountTempId), 8235, 'the client receives its selected mount');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountRiding, true, 'the mounted state persists');
    assert.equal(socket.readyState, WebSocket.OPEN, 'ride toggles do not disconnect the client');

    const invalidRideStart = received.length;
    send(8533, gameProto.campaign.MountEditMsg, { param1: 2 }, 81);
    await waitFor(() => received.slice(invalidRideStart).some((packet) => packet.clientId === 81
      && packet.code === 111), child, diagnostics, 'reject invalid mount action');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountRiding, true, 'invalid mount actions leave persisted ride state unchanged');

    const rejectMountStart = received.length;
    send(8532, gameProto.campaign.MountEditMsg, { param1: 1003 }, 78);
    await waitFor(() => received.slice(rejectMountStart).some((packet) => packet.clientId === 78
      && packet.code === 111), child, diagnostics, 'reject unowned mount appearance');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountActiveId, 8235, 'an unowned mount cannot replace the active appearance');

    const trainingStart = received.length;
    send(8529, gameProto.campaign.MountEditMsg, { propertyType: 0, payType: 1, param1: 20 }, 71);
    await waitFor(() => received.slice(trainingStart).some((packet) => packet.clientId === 71 && packet.code === 115)
      && received.slice(trainingStart).some((packet) => packet.clientId === 71 && packet.code === 4426)
      && received.slice(trainingStart).some((packet) => packet.clientId === 71 && packet.code === 113)
      && received.slice(trainingStart).some((packet) => packet.clientId === 71 && packet.code === 112),
    child, diagnostics, 'mount training bag, mount info, and hero refresh');
    const trainedInfo = gameProto.campaign.MountInfoMsg.decode(
      received.slice(trainingStart).find((packet) => packet.clientId === 71 && packet.code === 4426).body,
    );
    assert.equal(Number(trainedInfo.powerGp), 200, '20 whips add the release-backed 200 Power GP');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => Number(item.templateId) === 208017).count, 5);
    assert.equal(saved.mountTraining.powerGp, 200);
    assert.equal(saved.questCounters['753:1'], 1,
      'the active mount-training quest completes after the first successful training action');

    const refineStart = received.length;
    send(8802, gameProto.campaign.MountEditMsg, { param1: 1002, param2: 0 }, 72);
    await waitFor(() => received.slice(refineStart).some((packet) => packet.clientId === 72 && packet.code === 115)
      && received.slice(refineStart).some((packet) => packet.clientId === 72 && packet.code === 4427)
      && received.slice(refineStart).some((packet) => packet.clientId === 72 && packet.code === 4426),
    child, diagnostics, 'first mount refinement');
    let refinedMounts = gameProto.campaign.MountAvatarMsg.decode(
      received.slice(refineStart).find((packet) => packet.clientId === 72 && packet.code === 4427).body,
    );
    assert.equal(Number(refinedMounts.avatarInfo[0].blessing), 1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => Number(item.templateId) === 2180002).count, 1);

    const starUpStart = received.length;
    send(8802, gameProto.campaign.MountEditMsg, { param1: 1002, param2: 0 }, 73);
    await waitFor(() => received.slice(starUpStart).some((packet) => packet.clientId === 73 && packet.code === 4427)
      && received.slice(starUpStart).some((packet) => packet.clientId === 73 && packet.code === 4679),
    child, diagnostics, 'mount star upgrade');
    refinedMounts = gameProto.campaign.MountAvatarMsg.decode(
      received.slice(starUpStart).find((packet) => packet.clientId === 73 && packet.code === 4427).body,
    );
    assert.equal(Number(refinedMounts.avatarInfo[0].starLevel), 1);
    assert.equal(Number(refinedMounts.avatarInfo[0].blessing), 0);

    const essenceStart = received.length;
    send(8802, gameProto.campaign.MountEditMsg, { param1: 1002, param2: 1 }, 74);
    await waitFor(() => received.slice(essenceStart).some((packet) => packet.clientId === 74 && packet.code === 115)
      && received.slice(essenceStart).some((packet) => packet.clientId === 74 && packet.code === 4427),
    child, diagnostics, 'Mount Essence refinement');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => Number(item.templateId) === 208051).count, 3,
      'one essence refinement consumes ceil(mount Power / 5), which is two for this mount');
    assert.equal(socket.readyState, WebSocket.OPEN, 'mount panel actions keep the client connected');

    const inspectStart = received.length;
    send(8567, gameProto.campaign.MountEditMsg, { param1: account.userId }, 75);
    await waitFor(() => received.slice(inspectStart).some((packet) => packet.clientId === 75 && packet.code === 4459),
      child, diagnostics, 'mount info inspection');
    const inspected = gameProto.campaign.MountInfoMsg.decode(
      received.slice(inspectStart).find((packet) => packet.clientId === 75 && packet.code === 4459).body,
    );
    assert.equal(Number(inspected.mountTempId), 8235);
    assert.equal(Number(inspected.powerGp), 200);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      await new Promise((resolve) => {
        socket.addEventListener('close', resolve, { once: true });
        socket.close();
        setTimeout(resolve, 1000).unref();
      });
    }
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 3000).unref();
    });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 3 || error.code !== 'EPERM') throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
});

test('a grade-7 player retroactively receives Normal mounts 2-7 and training across grade 8 grants Dragão Azul-celeste', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mount-grade-grant-'));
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

    const login = await registerAndLogin(gameBase, `mount-grade-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const setupDb = new DatabaseSync(databasePath);
    const setupRow = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const setupState = JSON.parse(setupRow.game_state || '{}');
    setupState.tutorialCompletedAt = Date.now();
    setupState.inventory = [
      { id: 1, templateId: 208017, count: 20000, bagType: 1, objectId: 0, pos: 0 },
    ];
    setupState.mountAvatars = [{
      mountTempId: 1000,
      isExist: true,
      activeDate: '2026-10-29 00:00:00',
      expairDate: '2000-01-01 00:00:00',
      param1: 0,
      param2: 0,
      starLevel: 0,
      blessing: 0,
    }];
    // Dex's shape: mount grade 7 at 583260 total GP (565000 threshold),
    // spread across two attributes so each stays under its per-attribute cap.
    setupState.mountTraining = {
      powerGp: 300000, agilityGp: 283260, intellectGp: 0, physiqueGp: 0, totalGp: 583260,
    };
    setupDb.prepare(`UPDATE accounts SET grade = 30, has_character = 1, nick_name = ?,
      sex = 1, job = 2, head_id = 4, game_state = ? WHERE user_id = ?`)
      .run(`MountGradeTest${Date.now()}`, JSON.stringify(setupState), account.userId);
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

    const decodeAvatars = (from, clientId) => gameProto.campaign.MountAvatarMsg.decode(
      received.slice(from).find((packet) => packet.clientId === clientId && packet.code === 4427).body,
    );
    const avatarIds = (decoded) => decoded.avatarInfo.map((entry) => Number(entry.mountTempId));
    const GRADE_7_MOUNTS = [1006, 2001, 3001, 4001, 5001, 6001];

    // Opening the Stables retroactively grants every Normal mount up to grade 7.
    const listStart = received.length;
    send(8530, gameProto.campaign.MountAvatarMsg, {}, 70);
    await waitFor(() => received.slice(listStart).some((packet) => packet.clientId === 70 && packet.code === 4427),
      child, diagnostics, 'mount list retroactively grants grade mounts');
    const retroactiveMounts = decodeAvatars(listStart, 70);
    for (const templateId of GRADE_7_MOUNTS) {
      assert.ok(avatarIds(retroactiveMounts).includes(templateId),
        `opening the Stables grants mount ${templateId}`);
    }
    assert.equal(avatarIds(retroactiveMounts).includes(7001), false,
      'Dragão Azul-celeste stays locked below mount grade 8');
    let saved = readSavedState(databasePath, account.userId);
    for (const templateId of GRADE_7_MOUNTS) {
      assert.ok(saved.mountAvatars.some((entry) => Number(entry.mountTempId) === templateId),
        `the retroactive grant of mount ${templateId} persists`);
    }

    // Training within grade 7 grants nothing new.
    const trainStart = received.length;
    send(8529, gameProto.campaign.MountEditMsg, { propertyType: 1, payType: 1, param1: 9999 }, 71);
    await waitFor(() => received.slice(trainStart).some((packet) => packet.clientId === 71 && packet.code === 4426),
      child, diagnostics, 'training inside grade 7');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountTraining.totalGp, 683250);
    assert.equal(saved.mountAvatars.some((entry) => Number(entry.mountTempId) === 7001), false,
      'training inside grade 7 does not grant the grade-8 mount');

    // Training across the grade-8 threshold (740000 total GP) grants Dragão Azul-celeste.
    const crossStart = received.length;
    send(8529, gameProto.campaign.MountEditMsg, { propertyType: 0, payType: 1, param1: 5675 }, 72);
    await waitFor(() => received.slice(crossStart).some((packet) => packet.clientId === 72 && packet.code === 4427)
      && received.slice(crossStart).some((packet) => packet.clientId === 72 && packet.code === 4426),
    child, diagnostics, 'training across grade 8 pushes the granted mount to the client');
    const crossedMounts = decodeAvatars(crossStart, 72);
    assert.ok(avatarIds(crossedMounts).includes(7001),
      'crossing mount grade 8 grants Dragão Azul-celeste');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.mountTraining.totalGp, 740000);
    assert.ok(saved.mountAvatars.some((entry) => Number(entry.mountTempId) === 7001),
      'the grade-8 grant persists');

    // Reopening the Stables never duplicates a granted mount.
    const relistStart = received.length;
    send(8530, gameProto.campaign.MountAvatarMsg, {}, 73);
    await waitFor(() => received.slice(relistStart).some((packet) => packet.clientId === 73 && packet.code === 4427),
      child, diagnostics, 'mount list after the grade grants');
    const listedMounts = decodeAvatars(relistStart, 73);
    for (const templateId of [...GRADE_7_MOUNTS, 7001]) {
      assert.equal(avatarIds(listedMounts).filter((id) => id === templateId).length, 1,
        `reopening the Stables keeps exactly one mount ${templateId}`);
    }
    saved = readSavedState(databasePath, account.userId);
    for (const templateId of [...GRADE_7_MOUNTS, 7001]) {
      assert.equal(saved.mountAvatars.filter((entry) => Number(entry.mountTempId) === templateId).length, 1,
        `the persisted grant of mount ${templateId} stays a single entry`);
    }
    assert.equal(socket.readyState, WebSocket.OPEN, 'grade grants do not disconnect the client');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      await new Promise((resolve) => {
        socket.addEventListener('close', resolve, { once: true });
        socket.close();
        setTimeout(resolve, 1000).unref();
      });
    }
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
        resolve();
      }, 3000).unref();
    });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 3 || error.code !== 'EPERM') throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
});
