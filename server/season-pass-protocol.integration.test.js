'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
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

function seasonPassDayKey(now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const date = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  if (Number(values.hour) < 5) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

test('Season Pass request snapshots, purchases levels, claims rewards and tasks exactly once', {
  timeout: 45000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'season-pass-protocol');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${gamePort}`;
  const configPath = path.join(tempRoot, 'realms.json');
  const realmConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'realms.local.json'), 'utf8'));
  realmConfig.realms = [{
    ...realmConfig.realms[0],
    serverDayOneAt: new Date(Date.now() - 60_000).toISOString(),
    host: '127.0.0.1',
    port: gamePort,
    adminPort,
    baseUrl,
    dataDir,
    databaseFile: 'game.sqlite',
    logDir,
  }];
  fs.writeFileSync(configPath, JSON.stringify(realmConfig));
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.0.3',
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_CONFIG_FILE: configPath,
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const received = [];
  let packetError = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket error: ${packetError}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated realm health');
    const login = await registerAndLogin(baseUrl, `seasonpass${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const now = Date.now();
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'SeasonPassProbe', JSON.stringify({
        tutorialCompletedAt: now,
        gold: 0,
        balens: 5000,
        boundBalens: 0,
        vipGp: 0,
        vipGrade: 0,
        inventory: [],
        mailbox: [],
        seasonPasses: {
          1: {
            passLevel: 1,
            passExp: 0,
            status: 1,
            freeProgress: 0,
            payProgress: 0,
            taskDayKey: seasonPassDayKey(now),
            tasks: { 1011101: { progress: 1, status: 1 } },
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
    const send = (payload, clientId) => {
      const body = Buffer.from(gameProto.gamebox.SeasonPassInfoReq.encode(payload).finish());
      socket.send(encodePacket(9076, clientId, body, txKey));
    };
    const request = async (payload, clientId, label) => {
      const from = received.length;
      send(payload, clientId);
      await waitFor(() => received.slice(from).some((packet) => packet.code === 816
        && packet.clientId === clientId), child, diagnostics, label);
      return gameProto.gamebox.SeasonPassInfoRes.decode(
        received.find((packet, index) => index >= from && packet.code === 816
          && packet.clientId === clientId).body,
      );
    };
    const shopSend = (payload, clientId) => {
      const body = Buffer.from(gameProto.gamebox.SeasonShopReq.encode(payload).finish());
      socket.send(encodePacket(9078, clientId, body, txKey));
    };
    const shopRequest = async (payload, clientId, label) => {
      const from = received.length;
      shopSend(payload, clientId);
      await waitFor(() => received.slice(from).some((packet) => packet.code === 822
        && packet.clientId === clientId), child, diagnostics, label);
      return gameProto.gamebox.SeasonShopInfoRes.decode(
        received.find((packet, index) => index >= from && packet.code === 822
          && packet.clientId === clientId).body,
      );
    };
    const loginBody = Buffer.from(gameProto.player.LoginReqMsg.encode({
      playerId: userId,
      ekeys: DEFAULT_KEY,
    }).finish());
    socket.send(encodePacket(20001, 51, loginBody, txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated game session');

    const info = await request({ op: 0 }, 52, 'Season Pass status response');
    assert.equal(Number(info.seasonId), 1);
    assert.equal(Number(info.passId), 1);
    assert.equal(Number(info.status), 1);
    assert.equal(Number(info.passLevel), 1);
    assert.equal(info.tasks.length, 23);

    const purchase = await request({ op: 1, buyLevel: 1 }, 53, 'Season Pass level purchase');
    assert.equal(Number(purchase.passLevel), 2);
    assert.equal(readState(databasePath, userId).balens, 4700,
      'one release-configured level costs 300 Balens');

    const unaffordable = await request({ op: 1, buyLevel: 999 }, 54, 'unaffordable Season Pass level purchase');
    assert.equal(Number(unaffordable.passLevel), 2);
    assert.equal(readState(databasePath, userId).balens, 4700,
      'an unaffordable multi-level purchase leaves both level and currency unchanged');

    const rewards = await request({ op: 2 }, 55, 'Season Pass free and premium rewards');
    assert.equal(Number(rewards.freeProgress), 2);
    assert.equal(Number(rewards.payProgress), 2);
    const afterRewards = readState(databasePath, userId);
    assert.ok(afterRewards.inventory.some((entry) => Number(entry.templateId) === 2275101),
      'the free release reward is delivered to the bag');
    assert.ok(afterRewards.inventory.some((entry) => Number(entry.templateId) === 2275102),
      'the premium release reward is delivered to the bag');
    assert.ok(afterRewards.inventory.some((entry) => Number(entry.templateId) === 208105),
      'the configured Season Badge reward is delivered');

    const duplicateRewards = await request({ op: 2 }, 56, 'duplicate Season Pass level rewards');
    assert.equal(Number(duplicateRewards.freeProgress), 2);
    assert.equal(Number(duplicateRewards.payProgress), 2);
    assert.deepEqual(readState(databasePath, userId).inventory, afterRewards.inventory,
      'a duplicate reward request does not deliver the level rewards twice');

    const taskClaim = await request({ op: 3, taskId: 1011101 }, 57, 'Season Pass task claim');
    assert.equal(Number(taskClaim.passExp), 50);
    assert.equal(Number(taskClaim.tasks.find((task) => Number(task.taskId) === 1011101).status), 2);
    const afterTask = readState(databasePath, userId).seasonPasses['1'];
    assert.equal(afterTask.passExp, 50);
    assert.equal(afterTask.tasks['1011101'].status, 2);

    const shopInfo = await shopRequest({ op: 0 }, 59, 'Season Shop status response');
    assert.equal(Number(shopInfo.seasonId), 1);
    assert.deepEqual(shopInfo.shopRecords, {});
    assert.equal(Number(shopInfo.giftRecords[100101]), 0);

    const shopPurchase = await shopRequest({ op: 1, shopId: 100107, buyCount: 1 }, 60,
      'release-backed Season Shop purchase');
    assert.equal(Number(shopPurchase.seasonId), 1);
    assert.equal(Number(shopPurchase.shopRecords[100107]), 1);
    const afterShopPurchase = readState(databasePath, userId);
    assert.ok(afterShopPurchase.inventory.some((entry) => Number(entry.templateId) === 208023),
      'the release shop reward is delivered to the bag');
    const badgeCount = (state) => state.inventory
      .filter((entry) => Number(entry.templateId) === 208105)
      .reduce((sum, entry) => sum + Number(entry.count), 0);
    assert.equal(badgeCount(afterShopPurchase), badgeCount(afterRewards) - 20,
      'a shop purchase spends the exact release-configured Season Badge price');

    const freeGift = await shopRequest({ op: 2, freeId: 100101 }, 61,
      'Season Shop free release gift');
    assert.equal(Number(freeGift.giftRecords[100101]), 1);
    const afterFreeGift = readState(databasePath, userId);
    assert.equal(badgeCount(afterFreeGift), badgeCount(afterShopPurchase) + 20,
      'the free release gift adds its configured badge reward');
    const duplicateFreeGift = await shopRequest({ op: 2, freeId: 100101 }, 62,
      'duplicate Season Shop free gift');
    assert.equal(Number(duplicateFreeGift.giftRecords[100101]), 1);
    assert.deepEqual(readState(databasePath, userId).inventory, afterFreeGift.inventory,
      'a duplicate free gift request does not deliver the package twice');

    const rejected = await request({ op: 3, taskId: 1011101 }, 58, 'duplicate Season Pass task claim');
    assert.equal(Number(rejected.passExp), 50);
    assert.equal(readState(databasePath, userId).seasonPasses['1'].passExp, 50,
      'a duplicate task request does not award pass experience twice');
  } finally {
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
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
