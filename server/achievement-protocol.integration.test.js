'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('achievement protocol serves the client panels and persists a single eligible claim', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-achievement-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `achievement-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    db.prepare('UPDATE accounts SET grade = ?, sex = ?, job = ?, game_state = ? WHERE user_id = ?')
      .run(20, 1, 1, JSON.stringify({
        ...(account.gameState || {}),
        tutorialCompletedAt: Date.now(),
        tutorialBlessingGranted: true,
        completedCampaignNodes: [1000106],
        sylphs: Array.from({ length: 6 }, (_unused, index) => ({
          petId: index + 1,
          templateId: 101 + index,
          petType: 101 + index,
        })),
        weary: 200,
        runeNum: 0,
        skillTree: { 2: 10111 },
        skillPointsSpent: 1,
        mazeProgress: { 0: { maxIndex: 12, towerIndex: 13 } },
        sylphExpedition: {
          nowIndex: 12,
          clearedStageIds: Array.from({ length: 12 }, (_unused, index) => index + 1),
        },
        petChallenge: {
          outlandBattleCount: 9,
          challengeLog: Array.from({ length: 9 }, () => ({})),
        },
        achievementCounters: { equipmentRefreshes: 25, sylphIslandBattles: 7 },
      }), Number(account.userId));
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload, clientId) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg,
      { playerId: account.userId, ekeys: DEFAULT_KEY }, 71);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');

    let start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 1, id: 0, type1: 1, type2: 1 }, 72);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 531)
      && received.slice(start).some((packet) => packet.code === 532), child, diagnostics, 'achievement board and level list');
    const board = gameProto.active.AchieveBoardListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 531).body,
    );
    const list = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    assert.ok(board.activeRspInfo.some((entry) => entry.type1 === 1 && entry.type2 === 1));
    const levelAchievement = list.activeRspInfo.find((entry) => entry.id === 6);
    assert.deepEqual(levelAchievement && {
      id: levelAchievement.id,
      value: levelAchievement.value,
      status: levelAchievement.status,
    }, { id: 6, value: 20, status: 1 });

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 1, id: 0, type1: 1, type2: 6 }, 73);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532),
      child, diagnostics, 'Personal Growth skills task list');
    const skillsList = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    assert.deepEqual(skillsList.activeRspInfo.map((entry) => entry.id), [199, 200, 201, 202, 203]);
    assert.deepEqual({
      id: skillsList.activeRspInfo[0].id,
      value: skillsList.activeRspInfo[0].value,
      status: skillsList.activeRspInfo[0].status,
    }, { id: 199, value: 1, status: 1 });

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 1, id: 0, type1: 2, type2: 1 }, 74);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532),
      child, diagnostics, 'Character Journey Campaign task list');
    const journeyList = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    assert.deepEqual(journeyList.activeRspInfo.map((entry) => entry.id), [189, 190, 191, 192, 193]);
    assert.deepEqual({
      id: journeyList.activeRspInfo[0].id,
      value: journeyList.activeRspInfo[0].value,
      status: journeyList.activeRspInfo[0].status,
    }, { id: 189, value: 25, status: 1 });

    const populatedCategories = [
      ...Array.from({ length: 10 }, (_unused, index) => ({
        type1: 1,
        type2: index + 5,
        firstId: 194 + index * 5,
        progress: index === 1 ? 1 : 0,
      })),
      { type1: 2, type2: 2, firstId: 248, progress: 12 },
      { type1: 2, type2: 3, firstId: 253, progress: 12 },
      { type1: 2, type2: 4, firstId: 258, progress: 7 },
      { type1: 2, type2: 5, firstId: 263, progress: 9 },
    ];
    for (const category of populatedCategories) {
      start = received.length;
      send(8780, gameProto.active.AchieveRequestInfoMsg,
        { op: 1, id: 0, type1: category.type1, type2: category.type2 },
        80 + category.type1 * 20 + category.type2);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 532),
        child, diagnostics, `category ${category.type1}:${category.type2} task list`);
      const categoryList = gameProto.active.AchieveListInfoMsg.decode(
        received.slice(start).find((packet) => packet.code === 532).body,
      );
      assert.deepEqual(categoryList.activeRspInfo.map((entry) => entry.id),
        Array.from({ length: 5 }, (_unused, index) => category.firstId + index),
        `category ${category.type1}:${category.type2} has five visible tasks`);
      assert.ok(categoryList.activeRspInfo.every((entry) => entry.value === category.progress),
        `category ${category.type1}:${category.type2} progress uses its persisted state`);
    }

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 2, id: 199, type1: 1, type2: 6 }, 74);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532)
      && received.slice(start).some((packet) => packet.code === 541)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'achievement claim updates');
    const claimedList = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    assert.equal(claimedList.activeRspInfo.find((entry) => entry.id === 199).status, 2);
    const points = gameProto.active.AchieveTotalPointInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 541).body,
    );
    assert.equal(points.totalPoint, 40);
    assert.equal(points.pointInfo.find((entry) => entry.type1 === 1).point, 40);
    assert.equal(received.slice(start)[0].code, 532,
      'the authoritative claim row response is the first packet sent for the click');

    const claimedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const persisted = JSON.parse(claimedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    claimedDb.close();
    assert.deepEqual(persisted.claimedAchievementIds, [199]);
    assert.equal(persisted.runeNum, 10, 'Rune Gem Shards credit the rune currency balance');
    assert.equal((persisted.inventory || []).some((entry) => Number(entry.templateId) === -1000), false,
      'Rune Gem Shards must not be stored as invisible bag items');

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 2, id: 199, type1: 1, type2: 6 }, 75);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532)
      && received.slice(start).some((packet) => packet.code === 541), child, diagnostics, 'duplicate claim response');
    const duplicateDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const afterDuplicate = JSON.parse(duplicateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    duplicateDb.close();
    assert.equal(afterDuplicate.runeNum, 10,
    'a claimed achievement reward cannot be granted again');

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 2, id: 248, type1: 2, type2: 2 }, 77);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532)
      && received.slice(start).some((packet) => packet.code === 541)
      && received.slice(start).some((packet) => packet.code === 115),
    child, diagnostics, 'Character Journey Maze task claim');
    const mazeClaimPackets = received.slice(start);
    const mazeClaimedList = gameProto.active.AchieveListInfoMsg.decode(
      mazeClaimPackets.find((packet) => packet.code === 532).body,
    );
    assert.equal(mazeClaimedList.activeRspInfo.find((entry) => entry.id === 248).status, 2);
    assert.equal(mazeClaimPackets[0].code, 532,
      'the Journey task list updates before reward refresh packets');
    const afterMazePoints = gameProto.active.AchieveTotalPointInfoMsg.decode(
      mazeClaimPackets.find((packet) => packet.code === 541).body,
    );
    assert.equal(afterMazePoints.totalPoint, 80);
    assert.equal(afterMazePoints.pointInfo.find((entry) => entry.type1 === 1).point, 40,
      'Personal Growth points remain separate from Character Journey points');
    assert.equal(afterMazePoints.pointInfo.find((entry) => entry.type1 === 2).point, 40);

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 1, id: 0, type1: 1, type2: 6 }, 76);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532),
      child, diagnostics, 'reopen Skills before live progress refresh');

    start = received.length;
    send(5184, gameProto.player.PayTypeMsg, { payType: 0, type: 0 }, 77);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 531)
      && received.slice(start).some((packet) => packet.code === 532)
      && received.slice(start).some((packet) => packet.code === 541)
      && received.slice(start).some((packet) => packet.code === 61),
    child, diagnostics, 'live Achievement HUD push after saved skill reset');
    const resetSkillsList = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    const resetSkillAchievement = resetSkillsList.activeRspInfo.find((entry) => entry.id === 199);
    assert.deepEqual(resetSkillAchievement && {
      id: resetSkillAchievement.id,
      value: resetSkillAchievement.value,
      status: resetSkillAchievement.status,
    }, { id: 199, value: 0, status: 2 },
    'the open Skills list reflects saved progress changes without another tab click');

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 2, id: 189, type1: 2, type2: 1 }, 76);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532)
      && received.slice(start).some((packet) => packet.code === 541)
      && received.slice(start).some((packet) => packet.code === 115),
    child, diagnostics, 'Character Journey Campaign claim updates');
    const journeyClaimedList = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    assert.equal(journeyClaimedList.activeRspInfo.find((entry) => entry.id === 189).status, 2);
    const journeyPoints = gameProto.active.AchieveTotalPointInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 541).body,
    );
    assert.equal(journeyPoints.totalPoint, 120);
    assert.equal(journeyPoints.pointInfo.find((entry) => entry.type1 === 2).point, 80);
    const journeyDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const afterJourneyClaim = JSON.parse(journeyDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    journeyDb.close();
    assert.deepEqual(afterJourneyClaim.claimedAchievementIds, [199, 248, 189]);
    assert.equal(afterJourneyClaim.runeNum, 30);

    start = received.length;
    send(8780, gameProto.active.AchieveRequestInfoMsg,
      { op: 1, id: 0, type1: 1, type2: 4 }, 78);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 532),
      child, diagnostics, 'Sylph Collection milestones at the six-Sylph cap');
    const sylphMilestones = gameProto.active.AchieveListInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 532).body,
    );
    const collectionRows = sylphMilestones.activeRspInfo.filter((entry) => [164, 165, 166].includes(entry.id));
    assert.deepEqual(collectionRows.map((entry) => ({ id: entry.id, value: entry.value, status: entry.status })), [
      { id: 164, value: 6, status: 1 },
      { id: 165, value: 6, status: 1 },
      { id: 166, value: 6, status: 1 },
    ], 'the six-Sylph account can claim the 6, 8, and 10 collection rewards');

    for (const id of [165, 166]) {
      start = received.length;
      send(8780, gameProto.active.AchieveRequestInfoMsg,
        { op: 2, id, type1: 1, type2: 4 }, 78 + id);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 532)
        && received.slice(start).some((packet) => packet.code === 541)
        && received.slice(start).some((packet) => packet.code === 115),
      child, diagnostics, `Sylph Collection reward claim ${id}`);
      const claimed = gameProto.active.AchieveListInfoMsg.decode(
        received.slice(start).find((packet) => packet.code === 532).body,
      );
      assert.equal(claimed.activeRspInfo.find((entry) => entry.id === id).status, 2);
    }
    const sylphClaimDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const afterSylphClaims = JSON.parse(sylphClaimDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    sylphClaimDb.close();
    assert.deepEqual(afterSylphClaims.claimedAchievementIds, [199, 248, 189, 165, 166]);
    assert.equal(afterSylphClaims.runeNum, 50,
      'both newly reachable collection achievements deliver their 10 Rune Gem Shards');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timeout = setTimeout(resolve, 2000);
      child.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
