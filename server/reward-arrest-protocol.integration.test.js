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

async function waitFor(predicate, child, label, diagnostics) {
  const deadline = Date.now() + 12000;
  while (!predicate()) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Reward Arrest replies with the local multiplayer limitation and does not mutate character state', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-reward-arrest-'));
  const logDir = path.join(dataDir, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const received = [];
  const packetErrors = [];
  let socket;

  const diagnostics = () => `received=${received.map((packet) => packet.code).join(',')}; `
    + `packetErrors=${packetErrors.map((error) => error.message).join(';')}`;

  try {
    const deadline = Date.now() + 12000;
    let healthy = false;
    while (!healthy && Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`isolated server exited during startup: ${diagnostics()}`);
      try { healthy = (await fetch(`${gameBase}/health`)).ok; } catch {}
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(healthy, true, 'isolated game server becomes healthy');

    const login = await registerAndLogin(gameBase, `reward-arrest-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
    assert.ok(token);
    const fixtureDb = new DatabaseSync(databasePath);
    const fixtureState = JSON.parse(fixtureDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    fixtureState.tutorialCompletedAt = Date.now();
    fixtureState.troopStock = [{ templateId: 10780, count: 200 }];
    fixtureState.offerRewardActiveTask = {
      templateId: 9,
      quality: 5,
      conditionProgress: [0],
      acceptedAt: Date.now(),
    };
    fixtureState.offerRewardDailyCount = 0;
    fixtureState.offerRewardDailyDayKey = '';
    const startingGold = Math.max(0, Number(fixtureState.gold) || 0);
    fixtureDb.prepare('UPDATE accounts SET grade = 50, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(fixtureState), account.userId);
    fixtureDb.close();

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
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    }, 101);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child,
      'gateway login', diagnostics);

    send(8290, gameProto.reward.RewardFreshReqMsg, { isButton: false, payType: 0 }, 104);
    await waitFor(() => received.some((packet) => packet.code === 4197 && packet.clientId === 104), child,
      'bounty offer list', diagnostics);
    const offerPacket = received.find((packet) => packet.code === 4197 && packet.clientId === 104);
    const offers = gameProto.reward.RewardFreshRspMsg.decode(offerPacket.body);
    assert.equal(offers.templateId.length, 5, 'the bounty panel receives its five release offers');

    send(8291, gameProto.reward.RewardFinishedReqMsg, {
      templateId: 9,
      rewardItemId: 0,
      isPass: false,
    }, 108);
    await waitFor(() => received.some((packet) => packet.code === 4198 && packet.clientId === 108), child,
      'completed bounty claim state', diagnostics);
    const claimedPacket = received.find((packet) => packet.code === 4198 && packet.clientId === 108);
    const claimed = gameProto.reward.RewardUpdatedRspMsg.decode(claimedPacket.body).reward[0];
    assert.equal(claimed.templateId, 9);
    assert.equal(claimed.isComplete, true, 'a successful claim removes the active bounty card');
    await waitFor(() => received.some((packet) => packet.code === 4197 && packet.clientId === 108), child,
      'updated daily bounty count', diagnostics);
    const claimedOffersPacket = received.find((packet) => packet.code === 4197 && packet.clientId === 108);
    const claimedOffers = gameProto.reward.RewardFreshRspMsg.decode(claimedOffersPacket.body);
    assert.equal(claimedOffers.rewardTimes, 1, 'claiming increments the daily completion counter');
    const claimedDb = new DatabaseSync(databasePath, { readOnly: true });
    const claimedStateRow = claimedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    claimedDb.close();
    const claimedState = JSON.parse(claimedStateRow.game_state || '{}');
    assert.equal(claimedState.gold, startingGold + 60, 'release-configured bounty gold is granted once');
    assert.equal(claimedState.offerRewardDailyCount, 1);
    assert.equal(claimedState.offerRewardActiveTask, null);

    send(8288, gameProto.reward.RewardAddedMsg, { rewardId: 0 }, 105);
    await waitFor(() => received.some((packet) => packet.code === 4198 && packet.clientId === 105), child,
      'accepted bounty state', diagnostics);
    const acceptedPacket = received.find((packet) => packet.code === 4198 && packet.clientId === 105);
    const accepted = gameProto.reward.RewardUpdatedRspMsg.decode(acceptedPacket.body).reward[0];
    assert.equal(accepted.templateId, offers.templateId[0]);
    assert.equal(accepted.isAccept, true);
    assert.equal(accepted.isSelect, true);
    assert.equal(accepted.isComplete, false, 'accepted tasks stay visible until explicitly claimed');

    send(8288, gameProto.reward.RewardAddedMsg, { rewardId: 1 }, 106);
    await waitFor(() => received.some((packet) => packet.code === 111 && packet.clientId === 106), child,
      'active bounty rejection', diagnostics);
    const duplicateNotice = received.find((packet) => packet.code === 111 && packet.clientId === 106);
    assert.match(gameProto.chat.ChatChannelMsg.decode(duplicateNotice.body).encodeMsg,
      /already have an active bounty/);

    send(8289, gameProto.reward.RewardRemovedMsg, { templateId: accepted.templateId }, 107);
    await waitFor(() => received.some((packet) => packet.code === 4198 && packet.clientId === 107), child,
      'abandoned bounty state', diagnostics);
    const abandonedPacket = received.find((packet) => packet.code === 4198 && packet.clientId === 107);
    const abandoned = gameProto.reward.RewardUpdatedRspMsg.decode(abandonedPacket.body).reward[0];
    assert.equal(abandoned.templateId, accepted.templateId);
    assert.equal(abandoned.isComplete, true, 'abandoning removes the task from the client tracker');

    const beforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const before = beforeDb.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    beforeDb.close();

    send(8298, gameProto.reward.RewardArrestMsg, {
      condictionType: 14,
      param1: 20000,
    }, 102);
    await waitFor(() => received.some((packet) => packet.code === 111 && packet.clientId === 102),
      child, 'native in-game notice', diagnostics);
    const noticePacket = received.find((packet) => packet.code === 111 && packet.clientId === 102);
    const notice = gameProto.chat.ChatChannelMsg.decode(noticePacket.body).encodeMsg;
    assert.match(notice, /Sylph Atoll is a multiplayer activity unavailable in this local realm\./);
    assert.equal(socket.readyState, WebSocket.OPEN, 'unsupported shared activity does not disconnect the client');

    send(8298, null, {}, 103);
    await waitFor(() => received.some((packet) => packet.code === 111 && packet.clientId === 103),
      child, 'safe empty-body response', diagnostics);
    const emptyNoticePacket = received.find((packet) => packet.code === 111 && packet.clientId === 103);
    assert.match(gameProto.chat.ChatChannelMsg.decode(emptyNoticePacket.body).encodeMsg, /encounter is unavailable/);
    assert.equal(socket.readyState, WebSocket.OPEN, 'malformed/empty request does not disconnect the client');

    const afterDb = new DatabaseSync(databasePath, { readOnly: true });
    const after = afterDb.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const unhandled = afterDb.prepare("SELECT details_json FROM events WHERE name = 'protocol-unhandled'")
      .all().map((row) => JSON.parse(row.details_json || '{}'))
      .filter((event) => Number(event.code) === 8298);
    afterDb.close();
    const stateFields = ['inventory', 'gold', 'balens', 'boundBalens', 'weary', 'gp',
      'questProgress', 'completedCampaignIds', 'campaignSession'];
    const gameplayState = (row) => {
      const state = JSON.parse(row.game_state || '{}');
      return Object.fromEntries(stateFields.map((field) => [field, state[field]]));
    };
    assert.equal(after.grade, before.grade);
    assert.deepEqual(gameplayState(after), gameplayState(before),
      'request does not alter currency, inventory, rewards, or campaign/quest progression');
    assert.deepEqual(unhandled, [], 'request is recognized rather than logged as an unhandled packet');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
