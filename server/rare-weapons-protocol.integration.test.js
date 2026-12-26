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
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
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

test('Rare Weapon packets load, spend, equip, socket, draw, and claim in an isolated server', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-rare-weapons-'));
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
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.0.3',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const received = [];
  const packetErrors = [];
  let socket;
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');
    const login = await registerAndLogin(gameBase, `rare-weapon-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const setup = new DatabaseSync(databasePath);
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      gold: 8000000,
      inventory: [
        { id: 1, templateId: 9010004, count: 400, bagType: 1, objectId: 0, pos: 0, bind: false },
        { id: 2, templateId: 9010005, count: 50, bagType: 1, objectId: 0, pos: 1, bind: false },
        { id: 3, templateId: 9020002, count: 5000, bagType: 1, objectId: 0, pos: 2, bind: false },
        { id: 4, templateId: 9020001, count: 20, bagType: 1, objectId: 0, pos: 3, bind: false },
        { id: 5, templateId: 208101, count: 4000, bagType: 1, objectId: 0, pos: 4, bind: false },
        { id: 6, templateId: 208125, count: 5, bagType: 1, objectId: 0, pos: 5, bind: false },
      ],
      rareWeaponInfo: [],
      rareWeaponDraws: [],
      rareWeaponDrawPoint: 49,
    };
    setup.prepare('UPDATE accounts SET grade = 81, game_state = ? WHERE user_id = ?')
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
    const waitForCode = async (code, from, label) => {
      await waitFor(() => received.slice(from).some((packet) => packet.code === code), child, diagnostics, label);
      return received.slice(from).find((packet) => packet.code === code);
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 553)
      && received.some((packet) => packet.code === 802), child, diagnostics, 'initial rare weapon state');
    const mainType = gameProto.rareweapon.RareWeaponMainInfo;
    const drawType = gameProto.rareweapon.RareWeaponDrawMainInfo;
    const requestType = gameProto.rareweapon.RareWeaponMainReq;
    const drawRequestType = gameProto.rareweapon.RareWeaponDrawMainReq;
    let main = mainType.decode(received.find((packet) => packet.code === 553).body);
    assert.ok(main.info.some((entry) => entry.type === 4 && entry.level === -1));
    let drawState = drawType.decode(received.find((packet) => packet.code === 802).body);
    assert.equal(drawState.info.length, 0);

    const viewerLogin = await registerAndLogin(gameBase, `rare-weapon-viewer-${Date.now()}`);
    assert.equal(viewerLogin.status, 200);
    const { account: viewer } = await viewerLogin.json();
    const targetState = {
      ...(viewer.gameState || {}),
      tutorialCompletedAt: Date.now(),
      rareWeaponInfo: [{ type: 4, tempId: 402, level: 2, index: 0, holePos: -1 }],
    };
    const targetDb = new DatabaseSync(databasePath);
    targetDb.prepare('UPDATE accounts SET grade = 81, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(targetState), Number(viewer.userId));
    targetDb.close();

    let from = received.length;
    send(9040, requestType, { op: 8, targetId: viewer.userId }, 52);
    const inspected = mainType.decode((await waitForCode(560, from, 'inspect another player\'s Rare Weapons')).body);
    assert.equal(inspected.info.find((entry) => entry.type === 4).tempId, 402);
    assert.equal(inspected.info.find((entry) => entry.type === 4).level, 2);

    from = received.length;
    send(9040, requestType, { op: 1, type: 4 }, 53);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon activation')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).level, 0);
    let saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((entry) => entry.templateId === 9010004).count, 350);

    from = received.length;
    send(9040, requestType, { op: 2, type: 4 }, 54);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon level upgrade')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).level, 1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 7990000);
    assert.equal(saved.inventory.find((entry) => entry.templateId === 9020001).count, 10);

    from = received.length;
    send(9040, requestType, { op: 3, type: 4, pos: 0 }, 55);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon equipment')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).index, 0);

    from = received.length;
    send(9040, requestType, { op: 3, type: 4, pos: -1 }, 56);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon unequip')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).index, -1);
    from = received.length;
    send(9040, requestType, { op: 3, type: 4, pos: 0 }, 57);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon re-equip')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).index, 0);

    for (let star = 1; star <= 3; star += 1) {
      from = received.length;
      send(9040, requestType, { op: 1, type: 4 }, 57 + star);
      main = mainType.decode((await waitForCode(553, from, `Rare Weapon star ${star}`)).body);
    }
    assert.equal(main.info.find((entry) => entry.type === 4).tempId, 403);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 990000);
    assert.equal(saved.inventory.some((entry) => entry.templateId === 9010004), false);
    assert.equal(saved.inventory.some((entry) => entry.templateId === 9020002), false);

    from = received.length;
    send(9040, requestType, { op: 1, type: 5 }, 59);
    main = mainType.decode((await waitForCode(553, from, 'second Rare Weapon activation')).body);
    assert.equal(main.info.find((entry) => entry.type === 5).level, 0);

    from = received.length;
    send(9040, requestType, { op: 4, type: 5, pos: 41 }, 60);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon socket')).body);
    assert.equal(main.info.find((entry) => entry.type === 5).holePos, 41);

    from = received.length;
    send(9040, requestType, { op: 5, type: 4, pos: 1 }, 61);
    main = mainType.decode((await waitForCode(553, from, 'Rare Weapon full reset')).body);
    assert.equal(main.info.find((entry) => entry.type === 4).tempId, 400);
    assert.equal(main.info.find((entry) => entry.type === 4).level, 0);
    assert.equal(main.info.find((entry) => entry.type === 5).holePos, -1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.some((entry) => entry.templateId === 208125), false,
      'the full reset consumes the release-configured five reset scrolls');
    assert.ok(saved.inventory.some((entry) => entry.templateId === 9010004 && entry.count > 0),
      'the full reset returns the configured star materials');
    assert.ok(saved.gold > 990000, 'the full reset returns configured Gold');

    from = received.length;
    send(9068, drawRequestType, { op: 1, tempId: 4, payType: 0, times: 1 }, 62);
    drawState = drawType.decode((await waitForCode(802, from, 'Rare Weapon draw start')).body);
    assert.equal(drawState.info[0].finish, true);
    assert.equal(drawState.info[0].get, false);
    assert.equal(drawState.drawPoint, 50);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((entry) => entry.templateId === 208101).count, 2000);

    from = received.length;
    send(9068, drawRequestType, { op: 3, tempId: 4 }, 63);
    const display = await waitForCode(803, from, 'Rare Weapon draw reward display');
    assert.equal(gameProto.rareweapon.RareWeaponDrawShowInfo.decode(display.body).showInfos.length, 1);
    drawState = drawType.decode((await waitForCode(802, from, 'Rare Weapon draw claim state')).body);
    assert.equal(drawState.info[0].get, true);
    saved = readSavedState(databasePath, account.userId);
    const itemReward = gameProto.rareweapon.RareWeaponDrawShowInfo.decode(display.body).showInfos[0].itemId;
    assert.ok(saved.inventory.some((entry) => entry.templateId === itemReward && entry.count > 0));

    const pointClaimBefore = readSavedState(databasePath, account.userId);
    from = received.length;
    send(9068, drawRequestType, { op: 4, tempId: 0, payType: 0 }, 64);
    const pointRewardPacket = await waitForCode(803, from, 'Rare Weapon Forge Value chest claim');
    const pointReward = gameProto.rareweapon.RareWeaponDrawShowInfo.decode(pointRewardPacket.body).showInfos[0];
    drawState = drawType.decode((await waitForCode(802, from, 'Rare Weapon Forge Value point update')).body);
    assert.equal(drawState.drawPoint, 0, 'Forge Value chest claim consumes the configured 50 points');
    saved = readSavedState(databasePath, account.userId);
    const chestBefore = pointClaimBefore.inventory.filter((entry) => entry.templateId === pointReward.itemId)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const chestAfter = saved.inventory.filter((entry) => entry.templateId === pointReward.itemId)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    assert.equal(chestAfter - chestBefore, Number(pointReward.amount),
      'Forge Value chest is granted by the native point-reward claim');

    from = received.length;
    send(9068, drawRequestType, { op: 1, tempId: 4, payType: 0, times: 1 }, 65);
    drawState = drawType.decode((await waitForCode(802, from, 'second Rare Weapon draw start')).body);
    assert.equal(drawState.info.find((entry) => entry.tempId === 4).get, false);
    const pendingInventory = JSON.stringify(readSavedState(databasePath, account.userId).inventory);
    from = received.length;
    send(9068, drawRequestType, { op: 2, tempId: 4 }, 66);
    await waitForCode(111, from, 'unconfigured Rare Weapon speed-up rejection');
    drawState = drawType.decode((await waitForCode(802, from, 'Rare Weapon speed-up unchanged state')).body);
    assert.equal(drawState.info.find((entry) => entry.tempId === 4).finish, true);
    assert.equal(drawState.info.find((entry) => entry.tempId === 4).get, false,
      'unsupported speed-up leaves the pending draw unclaimed');
    assert.equal(JSON.stringify(readSavedState(databasePath, account.userId).inventory), pendingInventory,
      'unsupported speed-up consumes no additional item');
    from = received.length;
    send(9068, drawRequestType, { op: 3, tempId: 4 }, 67);
    await waitForCode(803, from, 'claim pending Rare Weapon draw after speed-up rejection');
    await waitForCode(802, from, 'Rare Weapon draw claimed after speed-up rejection');
    assert.equal(packetErrors.length, 0, diagnostics());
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
