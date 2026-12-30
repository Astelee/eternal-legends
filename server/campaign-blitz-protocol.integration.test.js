'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;

const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const CONFIG_DIR = path.resolve(__dirname, '..', 'res', 'release', 'config');

function releaseTable(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const gradeExperienceRequirements = new Map(releaseTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 3)
  .map((row) => [Number(row.Grades), Number(row.Data)]));

function absoluteCharacterExperience(grade, gp) {
  let total = Number(gp) || 0;
  for (let currentGrade = 2; currentGrade <= Number(grade); currentGrade += 1) {
    total += gradeExperienceRequirements.get(currentGrade) || 0;
  }
  return total;
}

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodeGamePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(calculateChecksum(packet), 4);
  return encryptPacket(packet, key);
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

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated Blitz server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('isolated Blitz server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('native campaign Blitz spends stamina, returns rewards, and handles duplicate and cancel requests', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-smoke');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.weary = 100;
    // The login sends PlayerInfo, which runs ensureStarterKit: a grade-5
    // character with no troops would get the starter kit and weary reset to
    // 200, so mark the kit as already granted to keep the seeded stamina.
    gameState.starterKitGranted = true;
    gameState.tutorialCompletedAt = Date.now();
    gameState.completedCampaignIds = [1103];
    gameState.gp = 0;
    gameState.questProgress = {
      active: [{ templateId: 450, conditions: [0, 0, 0, 0] }],
      completed: [],
    };
    gameState.inventory = [];
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    const initialTotalExperience = absoluteCharacterExperience(5, 0);
    database.close();
    database = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    let clientId = 37;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1103) => send(8528, gameProto.campaign.CampaignSweepReq, {
      sweepType: 1,
      opType,
      campaignId,
      count,
      enterType: 1,
    });
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));

    let from = received.length;
    const firstSweepFrom = from;
    sendSweep(1, 2);
    await waitForPackets(received, (packets) => readSweepResponses(from).length > 0,
      child, 'Blitz start acknowledgement');
    let response = readSweepResponses(from).find((entry) => entry.status === 1);
    let recent = [];
    let persistedState = '';
    if (!response) {
      database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      recent = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 5').all();
      persistedState = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId).game_state;
      database.close();
      database = null;
    }
    assert.ok(response, `expected running response; got ${JSON.stringify(readSweepResponses(from))}; events=${JSON.stringify(recent)}; state=${persistedState}`);
    assert.equal(response.campaignId, 1103);
    assert.deepEqual(response.dropItems, []);
    const playerUpdate = received.slice(from).find((packet) => packet.code === 3);
    assert.equal(Number(gameProto.player.PlayerMsg.decode(playerUpdate.body).weary), 60);

    from = received.length;
    sendSweep(3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(readSweepResponses(from), [],
      'an early GetResult poll stays silent so the bundled client cannot recursively re-open Blitz');
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await waitForPackets(received, (packets) => readSweepResponses(firstSweepFrom).some((entry) => entry.status === 10),
      child, 'server settles Blitz when the client result poll is missed');
    response = readSweepResponses(firstSweepFrom).find((entry) => entry.status === 10);
    const firstSweepResults = readSweepResponses(firstSweepFrom)
      .flatMap((entry) => entry.result || []);
    assert.equal(firstSweepResults.length, 2);
    assert.ok(readSweepResponses(firstSweepFrom).every((entry) => entry.result.length <= 1),
      'each Blitz response carries at most one dungeon result');
    assert.equal(response.totalGp, 8000);
    assert.equal(firstSweepResults.reduce((sum, result) => sum + Number(result.gp || 0), 0), 8000,
      'the result card reports the GP actually awarded');
    assert.equal(response.dropItems.reduce((sum, item) => sum + Number(item.count || 0), 0), 2);
    await waitForPackets(received, (packets) => packets.slice(firstSweepFrom).some((packet) => packet.code === 115),
      child, 'bag reward update');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    let updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const updatedAccount = database.prepare('SELECT grade FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const firstRewardCount = updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0);
    assert.equal(firstRewardCount, 2);
    assert.equal(updated.weary, 60);
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.equal(updated.campaignSweep.experienceGranted, 8000);
    assert.equal(absoluteCharacterExperience(updatedAccount.grade, updated.gp), initialTotalExperience + 8000,
      'campaign GP is applied to character experience and level progression');
    assert.ok(updated.questCounters['450:1'] >= 28,
      'Blitzed Skeleton Warriors count toward the active kill quest');
    assert.ok(updated.questCounters['450:2'] >= 6,
      'Blitzed Hexed Berserkers count toward the active kill quest');
    database.close();
    database = null;

    from = received.length;
    sendSweep(3);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const duplicateResponses = readSweepResponses(from);
    assert.deepEqual(duplicateResponses, [],
      'a duplicate GetResult after delivery stays silent instead of re-sending the reward: an EMPTY answer would reset the bundled client mopupEnd and kill Confirmar');
    assert.ok(!duplicateResponses.some((entry) => entry.status === 10),
      'a duplicate GetResult must not re-send status 10 and re-open the Blitz reward screen');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const duplicateAccount = database.prepare('SELECT grade FROM accounts WHERE user_id = ?')
      .get(account.userId);
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 2,
      'a duplicate result request cannot grant the rewards twice');
    assert.equal(absoluteCharacterExperience(duplicateAccount.grade, updated.gp), initialTotalExperience + 8000,
      'a duplicate result request cannot grant campaign GP twice');
    assert.equal(updated.questCounters['450:1'], 28,
      'a duplicate result request cannot count the same campaign kills twice');
    database.close();
    database = null;

    from = received.length;
    sendSweep(4);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
      child, 'Confirm closes and acknowledges completed Blitz rewards');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.ok(updated.campaignSweep.resultAcknowledgedAt,
      'Confirm acknowledges the displayed result without changing its rewards');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 2);
    database.close();
    database = null;

    from = received.length;
    sendSweep(1, 4);
    await waitForPackets(received, (packets) => readSweepResponses(from).length > 0, child, 'overdraw rejection');
    assert.equal(readSweepResponses(from)[0].status, 6);

    from = received.length;
    sendSweep(1, 1);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'second Blitz start');
    from = received.length;
    sendSweep(2);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'accelerated Blitz result');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 40, 'Speed settles immediately and spends the one run cost');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 3);
    assert.equal(updated.campaignSweep.experienceGranted, 4000,
      'a later Blitz also awards GP once');
    database.close();
    database = null;

    from = received.length;
    sendSweep(1, 1);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'third Blitz start');
    from = received.length;
    sendSweep(4);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 11),
      child, 'Blitz cancel');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 40, 'cancel restores the one reserved run cost');
    assert.equal(updated.campaignSweep.status, 'cancelled');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 3);
    database.close();
    database = null;

    from = received.length;
    sendSweep(1, 1);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'Blitz start before reconnect');
    const previousSocket = socket;
    previousSocket.close();
    await new Promise((resolve) => previousSocket.addEventListener('close', resolve, { once: true }));

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const reconnectedServerRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), reconnectedServerRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });
    clientId = 38;
    clientTxKey = DEFAULT_KEY.slice();
    from = received.length;
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.slice(from).some((packet) => packet.code === 3),
      child, 'gateway login during pending Blitz');
    await waitForPackets(received, (packets) => packets.slice(from).some((packet) => (
      packet.code === 4425 && packet.clientId === 38
        && gameProto.campaign.CampaignSweepRsp.decode(packet.body).status === 10
    )), child, 'pending Blitz result restored after reconnect');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 20, 'the pending run keeps its reserved stamina across reconnect');
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 4,
      'the pending reward is granted once after reconnect');
    database.close();
    database = null;

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    updated.weary = 5000;
    database.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(updated), account.userId);
    database.close();
    database = null;

    from = received.length;
    sendSweep(1, 251);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 2),
      child, 'over-limit Blitz rejection');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 5000,
      'a request above the server capacity limit does not reserve stamina');
    database.close();
    database = null;

    from = received.length;
    const largeSweepStartedAt = Date.now();
    sendSweep(1, 250);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'large Blitz start');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'large Blitz auto-settlement and streamed results', 15000);
    assert.ok(Date.now() - largeSweepStartedAt < 10000,
      'the 250-run sweep settles and streams within ten seconds without a Speed request');
    const largeSweepPackets = readSweepResponses(from)
      .filter((entry) => entry.status === 4 || entry.status === 10);
    const largeSweepResults = largeSweepPackets.flatMap((entry) => entry.result || []);
    assert.equal(largeSweepPackets.length, 250,
      'the backend delivers one paced result packet per dungeon run');
    assert.equal(largeSweepResults.length, 250);
    assert.ok(largeSweepPackets.every((entry) => entry.result.length === 1),
      'no response contains a batch of results');
    assert.ok(largeSweepPackets.slice(0, -1).every((entry) => entry.status === 4));
    assert.equal(largeSweepPackets.at(-1).status, 10,
      'only the last dungeon result finishes the Blitz screen');
    const largeSweepResponsePackets = received.slice(from).filter((packet) => packet.code === 4425
      && [4, 10].includes(gameProto.campaign.CampaignSweepRsp.decode(packet.body).status));
    assert.ok(Math.max(...largeSweepResponsePackets.map((packet) => packet.bodyLength)) < 1024,
      'each result response stays small even for a 250-run Blitz');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 0, '250 runs reserve and spend 5,000 stamina');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 254,
      'all 250 run rewards are granted exactly once');
    assert.equal(updated.campaignSweep.status, 'complete');
    database.close();
    database = null;

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    updated.weary = 20;
    updated.completedCampaignIds = [...new Set([...(updated.completedCampaignIds || []), 1601])];
    updated.offerRewardActiveTask = {
      templateId: 601,
      quality: 5,
      conditionProgress: [0],
      acceptedAt: Date.now(),
    };
    database.prepare('UPDATE accounts SET grade = 160, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(updated), account.userId);
    database.close();
    database = null;

    const beforeCappedCampaignSocket = socket;
    beforeCappedCampaignSocket.close();
    await new Promise((resolve) => beforeCappedCampaignSocket.addEventListener('close', resolve, { once: true }));
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const cappedCampaignRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), cappedCampaignRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });
    clientId = 39;
    clientTxKey = DEFAULT_KEY.slice();
    from = received.length;
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.slice(from).some((packet) => packet.code === 3),
      child, 'high-level login for level-capped Blitz bounty');

    from = received.length;
    sendSweep(1, 1, 1601);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'level-80 Campaign Blitz start');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'level-80 Campaign Blitz settlement');
    await waitForPackets(received, (packets) => packets.slice(from).some((packet) => packet.code === 4198
      && packet.clientId === 39
      && Number(gameProto.reward.RewardUpdatedRspMsg.decode(packet.body).reward[0].condition_1) > 0),
    child, 'level-capped bounty progress update');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const cappedBounty = updated.offerRewardActiveTask;
    assert.equal(cappedBounty.templateId, 601);
    assert.ok(cappedBounty.conditionProgress[0] > 0,
      'level-72/80-capped campaign enemies count for a level-160 character within the bounty range');
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Blitz result re-delivered after a reconnect can be confirmed and never reappears', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-reconnect-confirm');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  const connect = async () => {
    const nextSocket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    nextSocket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      nextSocket.addEventListener('open', resolve, { once: true });
      nextSocket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    nextSocket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });
    return nextSocket;
  };

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-reconnect-confirm');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.weary = 100;
    gameState.tutorialCompletedAt = Date.now();
    gameState.starterKitGranted = true;
    gameState.completedCampaignIds = [1103];
    gameState.inventory = [];
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

    socket = await connect();
    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 47;
    const sendOn = (target, code, proto, payload) => {
      target.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    sendOn(socket, 20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1104) => sendOn(socket, 8528,
      gameProto.campaign.CampaignSweepReq, {
        sweepType: 1, opType, campaignId, count, enterType: 1,
      });
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));

    // First session: run the Blitz and let it settle, but never press
    // Confirm — the reward panel is left unacknowledged, as in a disconnect
    // during the 23:26 deploy.
    let from = received.length;
    sendSweep(1, 1, 1104);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'Blitz settlement on the first session');
    assert.equal(readSweepResponses(from).filter((entry) => entry.status === 10).length, 1,
      'the first settlement sends the reward screen exactly once');

    // Disconnect without confirming, then log in again on a fresh socket.
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    socket = await connect();
    clientTxKey = DEFAULT_KEY.slice();
    from = received.length;
    sendOn(socket, 20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway re-login');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'login re-delivers the unacknowledged Blitz result');
    assert.equal(readSweepResponses(from).filter((entry) => entry.status === 10).length, 1,
      'the re-delivery sends the reward screen exactly once, so the panel re-opens');

    // Now Confirm closes it: the server acknowledges, and a later GetResult
    // stays silent instead of re-opening the panel.
    from = received.length;
    sendSweep(4, 0, 1104);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
      child, 'Confirm acknowledges the re-delivered Blitz result');
    from = received.length;
    sendSweep(3, 0, 1104);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(!readSweepResponses(from).some((entry) => entry.status === 10),
      'no reward screen reappears after Confirm either');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(Number(updated.campaignSweep.resultDeliveredAt) > 0,
      'the delivered reward is stamped on the sweep');
    assert.ok(updated.campaignSweep.resultAcknowledgedAt,
      'Confirm acknowledged the result after the reconnect');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 1,
      'the re-delivery does not grant the reward a second time');
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Blitz unlocks the next campaign live and the reward screen appears only once', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-reward-restore');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-reward-restore');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.weary = 100;
    gameState.tutorialCompletedAt = Date.now();
    // 1103 cleared, so 1104 (PreCampaignId 1103) can be blitzed but is not
    // cleared yet: settling this Blitz must unlock it live.
    gameState.completedCampaignIds = [1103];
    gameState.inventory = [];
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 41;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1104) => send(8528, gameProto.campaign.CampaignSweepReq, {
      sweepType: 1,
      opType,
      campaignId,
      count,
      enterType: 1,
    });
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));
    const readRankLists = (from) => received.slice(from)
      .filter((packet) => packet.code === 4151)
      .map((packet) => gameProto.campaign.RankListRspMsg.decode(packet.body));

    let from = received.length;
    sendSweep(1, 1, 1104);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'Blitz start on the next campaign');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'Blitz settlement');
    // Front 2: the rank list must arrive live, with the newly cleared
    // campaign, so the next campaign unlocks without a relog.
    const rankLists = readRankLists(from);
    assert.ok(rankLists.length > 0, 'settling a Blitz pushes the campaign rank list live');
    assert.ok(rankLists.some((entry) => (entry.rankInfo || []).some((info) => Number(info.campaignId) === 1104)),
      'the pushed rank list includes the campaign the Blitz just cleared');
    // Front 1: the reward sequence is delivered exactly once.
    assert.equal(readSweepResponses(from).filter((entry) => entry.status === 10).length, 1,
      'the first settlement sends the reward screen exactly once');

    // A duplicate GetResult (the bundled client re-sends it whenever the
    // reward panel opens or refreshes) must not re-send the reward.
    from = received.length;
    sendSweep(3, 0, 1104);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const duplicateResponses = readSweepResponses(from);
    assert.deepEqual(duplicateResponses, [],
      'a duplicate GetResult after delivery stays silent: an EMPTY answer would reset the bundled client mopupEnd and kill Confirmar');
    assert.ok(!duplicateResponses.some((entry) => entry.status === 10),
      'a duplicate GetResult must not re-open the Blitz reward screen');

    // Confirm acknowledges the result; a later GetResult stays silent too.
    from = received.length;
    sendSweep(4, 0, 1104);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
      child, 'Confirm acknowledges the Blitz result');
    from = received.length;
    sendSweep(3, 0, 1104);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.ok(!readSweepResponses(from).some((entry) => entry.status === 10),
      'no reward screen reappears after Confirm either');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    let updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.ok((updated.completedCampaignIds || []).includes(1104),
      'the blitzed campaign is recorded as completed');
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(Number(updated.campaignSweep.resultDeliveredAt) > 0,
      'the delivered reward is stamped on the sweep');
    assert.ok(updated.campaignSweep.resultAcknowledgedAt,
      'Confirm acknowledged the result');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 1,
      'the first Blitz granted its reward exactly once');
    database.close();
    database = null;

    // The player can immediately run the next Blitz.
    from = received.length;
    sendSweep(1, 1, 1104);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'second Blitz start');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'second Blitz settlement');
    assert.equal(readSweepResponses(from).filter((entry) => entry.status === 10).length, 1,
      'the second Blitz also delivers its reward exactly once');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.ok((updated.completedCampaignIds || []).includes(1104),
      'the blitzed campaign is still recorded as completed');
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(Number(updated.campaignSweep.resultDeliveredAt) > 0,
      'the second delivered reward is stamped on the sweep');
    assert.equal(updated.inventory.reduce((sum, item) => sum + Number(item.count || 0), 0), 2,
      'each of the two Blitzes granted its reward exactly once');
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Mystery Box Blitz spends Skeleton Keys and can pay out the whole campaign pool', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-mystery-box');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-mystery-box');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    // Seed 250 stamina: the 2-run Blitz spends 40 (leaving 210), and a
    // later 10-run request still needs 200 stamina, so it passes the
    // stamina check and is rejected for the keys instead — that is the
    // rejection this test proves.
    gameState.weary = 250;
    gameState.tutorialCompletedAt = Date.now();
    gameState.completedCampaignIds = [1103];
    // The login sends PlayerInfo, which runs ensureStarterKit: a grade-5
    // character with no troops would get the starter kit and weary reset to
    // 200, so mark the kit as already granted to keep the seeded stamina.
    gameState.starterKitGranted = true;
    // Five Skeleton Keys (templateId 208005): the Mystery Box spends one
    // per Blitz run, so a 2-run Blitz must leave three.
    gameState.inventory = [{
      id: 1, templateId: 208005, count: 5, bagType: 1, objectId: 0, pos: 0, bind: true,
    }];
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 43;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    // The bundled Blitz panel sends the Mystery Box checkbox as
    // openSecretBox on the Mopup request.
    const sendSweep = (opType, count = 0, campaignId = 1103, openSecretBox = false) => send(
      8528, gameProto.campaign.CampaignSweepReq,
      {
        sweepType: 1, opType, campaignId, count, enterType: 1, openSecretBox,
      },
    );
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));

    let from = received.length;
    sendSweep(1, 2, 1103, true);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'Mystery Box Blitz start');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'Mystery Box Blitz settlement');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    let updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    const keyTotal = (updated.inventory || [])
      .filter((item) => Number(item.templateId) === 208005)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    const inventoryTotal = (updated.inventory || [])
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    assert.equal(updated.weary, 210, 'two runs reserve 40 stamina');
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.equal(updated.campaignSweep.mysteryBox.used, true);
    assert.equal(updated.campaignSweep.mysteryBox.keysSpent, 2);
    assert.equal(updated.campaignSweep.mysteryBox.allItemsChance, 0.5);
    // Three unspent keys plus 0-2 keys won back as rewards; every run
    // grants 1-4 items (campaign 1103 has a 4-item pool), so the bag holds
    // 5-11 items in total. The exact jackpot count is random by design and
    // is covered by the seeded unit tests.
    assert.ok(keyTotal >= 3 && keyTotal <= 5, `expected 3-5 Skeleton Keys, got ${keyTotal}`);
    assert.ok(inventoryTotal >= 5 && inventoryTotal <= 11,
      `expected 5-11 items in the bag, got ${inventoryTotal}`);
    database.close();
    database = null;

    // Ten more key runs need ten keys; the player has at most five, so the
    // request must be rejected before any stamina or key is spent.
    from = received.length;
    sendSweep(1, 10, 1103, true);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 2),
      child, 'Mystery Box Blitz without enough keys is rejected');
    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 210, 'the rejected request spends no stamina');
    assert.equal(updated.campaignSweep.status, 'complete',
      'the rejected request does not replace the finished sweep');
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('repeat Blitzes back-to-back each settle, confirm and let the next Blitz run', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-repeat');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-repeat');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    // 250 stamina: 40 (1103 x2) + 20 (1104) + 20 (1105) = 80, leaving 170.
    gameState.weary = 250;
    gameState.tutorialCompletedAt = Date.now();
    gameState.completedCampaignIds = [1103];
    gameState.starterKitGranted = true;
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 44;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1103) => send(
      8528, gameProto.campaign.CampaignSweepReq,
      { sweepType: 1, opType, campaignId, count, enterType: 1 },
    );
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));

    // Run one full Blitz exactly as the bundled client does: start, poll
    // GetResult (the progress page polls), wait for the reward status,
    // then Confirm. Repeat on the next campaign immediately after.
    const runBlitz = async (campaignId, count, label) => {
      let from = received.length;
      sendSweep(1, count, campaignId);
      await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
        child, `${label} start`);
      // The progress page polls GetResult while the Blitz runs; it arrives
      // after the 250 ms settlement (the ada8d72 race) and must stay silent.
      sendSweep(3, count, campaignId);
      await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
        child, `${label} settlement`);
      const settled = readSweepResponses(from);
      assert.equal(settled.filter((entry) => entry.status === 10).length, 1,
        `${label}: exactly one reward status, got ${settled.map((entry) => entry.status).join(',')}`);
      // A late GetResult after the reward was delivered must stay silent
      // (no duplicate status 10 that would re-open the reward panel).
      // The bounded re-delivery only fires after the 3 s grace period,
      // so an immediate poll like this one stays silent.
      const beforeLate = received.length;
      sendSweep(3, count, campaignId);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(readSweepResponses(beforeLate).length, 0,
        `${label}: late GetResult must stay silent`);
      from = received.length;
      sendSweep(4, count, campaignId);
      await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
        child, `${label} confirm ack`);
    };

    await runBlitz(1103, 2, 'Blitz 1 (1103)');
    await runBlitz(1104, 1, 'Blitz 2 (1104)');
    await runBlitz(1105, 1, 'Blitz 3 (1105)');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.weary, 170, 'three Blitzes reserve 80 stamina in total');
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(updated.campaignSweep.resultAcknowledgedAt, 'last Blitz is acknowledged');
    assert.ok(updated.completedCampaignIds.includes(1103));
    assert.ok(updated.completedCampaignIds.includes(1104));
    assert.ok(updated.completedCampaignIds.includes(1105));
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('a GetResult poll after a missed status 10 re-delivers the reward once, then stays silent', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-redeliver-once');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-redeliver-once');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.weary = 250;
    gameState.tutorialCompletedAt = Date.now();
    gameState.completedCampaignIds = [1103];
    gameState.starterKitGranted = true;
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 46;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1103) => send(
      8528, gameProto.campaign.CampaignSweepReq,
      { sweepType: 1, opType, campaignId, count, enterType: 1 },
    );
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));
    const countStatus10 = (from) => readSweepResponses(from)
      .filter((entry) => entry.status === 10).length;

    // Run a Blitz and let it settle: the first status 10 is delivered.
    let from = received.length;
    sendSweep(1, 1, 1103);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, 'Blitz start');
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, 'Blitz settlement');
    assert.equal(countStatus10(from), 1, 'the first delivery sends exactly one status 10');

    // The bundled client missed that status 10 (its model still has
    // mopupEnd=false) and keeps polling GetResult while it shows
    // "Em Blitz...". A poll inside the 3 s grace period stays silent
    // (the reward panel's own poll on open), so wait past the grace
    // period first; the next poll must re-deliver the reward exactly
    // once, so the window can leave the progress state.
    await new Promise((resolve) => setTimeout(resolve, 3500));
    let pollFrom = received.length;
    sendSweep(3, 1, 1103);
    await waitForPackets(received, (packets) => countStatus10(pollFrom) >= 1,
      child, 'bounded re-delivery on the first missed-result poll', 8000);
    assert.equal(countStatus10(pollFrom), 1, 'the first poll past the grace period re-delivers exactly one status 10');

    // A second poll must stay silent: the reward panel must not loop.
    pollFrom = received.length;
    sendSweep(3, 1, 1103);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(countStatus10(pollFrom), 0, 'the second poll stays silent (no reward loop)');

    // Confirm still works after the re-delivery.
    from = received.length;
    sendSweep(4, 1, 1103);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
      child, 'confirm ack after re-delivery');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(updated.campaignSweep.resultDeliveredAt, 'initial delivery stamped');
    assert.ok(updated.campaignSweep.resultRedeliveredAt, 'bounded re-delivery stamped');
    assert.ok(updated.campaignSweep.resultAcknowledgedAt, 'Confirm acknowledged');
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
