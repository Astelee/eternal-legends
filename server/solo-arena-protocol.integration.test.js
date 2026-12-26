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

async function waitForHealth(url, child, diagnostics) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated realm exited early: ${diagnostics()}`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated realm did not become healthy: ${diagnostics()}`);
}

async function waitForPackets(packets, predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`realm exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${diagnostics()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

function unhandledArenaRequests(databasePath) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return Number(database.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled'
        AND json_extract(details_json, '$.code') IN (8253, 8256, 8265, 8329, 8879)`).get().count);
  } finally {
    database.close();
  }
}

test('native Solo Arena list, cooldown clear, refresh, and challenge packets persist correctly', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'solo-arena-protocol');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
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
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    const health = await waitForHealth(baseUrl, child, diagnostics);
    assert.equal(Number(health.runtime.pid), child.pid);
    assert.deepEqual(health.runtime.changedSourceFiles, []);

    // Keep generated usernames within the auth endpoint's 32-character limit.
    const login = await registerAndLogin(baseUrl, `sa${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const database = new DatabaseSync(databasePath);
    try {
      database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        'ArenaProtocolProbe', JSON.stringify({
          tutorialCompletedAt: Date.now(),
          gold: 1000,
          balens: 1000,
          boundBalens: 100,
          autoFightMode: 0,
          soloArena: { rank: 100 },
        }), account.userId,
      );
    } finally {
      database.close();
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), serverRxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099, 'protocol magic matches');
        assert.equal(packet.readUInt16BE(2), packet.length, 'protocol length matches');
        assert.equal(packet.readUInt16BE(4), checksum(packet), 'protocol checksum matches');
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    const clientId = 71;
    let clientTxKey = DEFAULT_KEY.slice();
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    const beforeList = received.length;
    send(8256, gameProto.pet.ChallengeRequestMsg, { type: 0 });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeList).filter((packet) => packet.clientId === clientId);
      return replies.some((packet) => packet.code === 4169)
        && replies.some((packet) => packet.code === 4176);
    }, child, diagnostics, 'Solo Arena list and attempt snapshot');
    const listReplies = received.slice(beforeList).filter((packet) => packet.clientId === clientId);
    const infoPacket = listReplies.find((packet) => packet.code === 4169);
    const timePacket = listReplies.find((packet) => packet.code === 4176);
    const info = gameProto.simple.ChallengeInfoMsg.decode(infoPacket.body);
    const time = gameProto.player.ChallengeCoolTimeMsg.decode(timePacket.body);
    assert.equal(Number(info.challengeCount), 0);
    assert.equal(Number(info.curScore), 1000);
    assert.equal(Number(info.simplePlayer.length), 5, 'the self row and four practice opponents are listed');
    assert.equal(Number(time.challengeCount), 0);
    assert.equal(Number(time.totalCount), 50);
    const originalOpponentIds = info.simplePlayer.slice(1).map((player) => Number(player.userId));
    assert.ok(originalOpponentIds.every((id) => id >= 1_500_000_000));

    for (const [type, responseCode] of [[1, 4611], [2, 4619], [3, 4711]]) {
      const beforeSylphPanel = received.length;
      send(8256, gameProto.pet.ChallengeRequestMsg, { type });
      await waitForPackets(received, (packets) => packets.slice(beforeSylphPanel)
        .some((packet) => packet.code === responseCode), child, diagnostics,
      `multiplexed Sylph Arena info type ${type}`);
      const panelPacket = received.slice(beforeSylphPanel)
        .find((packet) => packet.code === responseCode);
      if (type === 3) {
        const log = gameProto.pet.PetChallengeLogList.decode(panelPacket.body);
        assert.ok(Array.isArray(log.challengeLog));
      } else {
        const panel = gameProto.pet.PetChallengeInfoMsg.decode(panelPacket.body);
        assert.ok(Array.isArray(panel.playerPets));
        if (type === 1) {
          assert.ok(panel.playerInfo, 'type 1 includes the character attempt and score snapshot');
        }
      }
    }

    const beforeRefresh = received.length;
    send(8256, gameProto.pet.ChallengeRequestMsg, { type: 4 });
    await waitForPackets(received, (packets) => packets.slice(beforeRefresh)
      .some((packet) => packet.clientId === clientId && packet.code === 4169),
    child, diagnostics, 'Solo Arena opponent refresh');
    const refreshedInfoPacket = received.slice(beforeRefresh)
      .find((packet) => packet.clientId === clientId && packet.code === 4169);
    const refreshedInfo = gameProto.simple.ChallengeInfoMsg.decode(refreshedInfoPacket.body);
    const refreshedOpponentIds = refreshedInfo.simplePlayer.slice(1).map((player) => Number(player.userId));
    assert.notDeepEqual(refreshedOpponentIds, originalOpponentIds,
      'refresh rotates opponent IDs by incrementing the persisted seed');
    assert.equal(readAccount(databasePath, account.userId).gameState.soloArena.freeRefreshTimes, 1);

    for (let refresh = 1; refresh < 3; refresh += 1) {
      const beforeFreeRefresh = received.length;
      send(8256, gameProto.pet.ChallengeRequestMsg, { type: 4, payType: 0 });
      await waitForPackets(received, (packets) => packets.slice(beforeFreeRefresh)
        .some((packet) => packet.code === 4169), child, diagnostics, `free refresh ${refresh + 1}`);
    }
    for (let refresh = 1; refresh <= 3; refresh += 1) {
      const beforePaidRefresh = received.length;
      send(8256, gameProto.pet.ChallengeRequestMsg, { type: 4, payType: 1 });
      await waitForPackets(received, (packets) => packets.slice(beforePaidRefresh)
        .some((packet) => packet.code === 4169)
        && packets.slice(beforePaidRefresh).some((packet) => packet.code === 3),
      child, diagnostics, `paid refresh ${refresh}`);
    }
    let refreshedArena = readAccount(databasePath, account.userId).gameState.soloArena;
    assert.equal(refreshedArena.freeRefreshTimes, 3);
    assert.equal(refreshedArena.payRefreshTimes, 3);
    assert.equal(refreshedArena.opponentSeed, 6);
    let refreshBalance = readAccount(databasePath, account.userId).gameState;
    assert.equal(refreshBalance.balens, 965, 'the paid refreshes charge bound Balens first');
    assert.equal(refreshBalance.boundBalens, 0);

    const cappedRefreshBefore = received.length;
    send(8256, gameProto.pet.ChallengeRequestMsg, { type: 4, payType: 1 });
    await waitForPackets(received, (packets) => packets.slice(cappedRefreshBefore)
      .some((packet) => packet.code === 4169), child, diagnostics, 'paid refresh cap');
    refreshedArena = readAccount(databasePath, account.userId).gameState.soloArena;
    refreshBalance = readAccount(databasePath, account.userId).gameState;
    assert.equal(refreshedArena.payRefreshTimes, 3);
    assert.equal(refreshedArena.opponentSeed, 6, 'the capped refresh does not rotate opponents');
    assert.equal(refreshBalance.balens, 965, 'the capped refresh does not charge currency');

    const currentListBefore = received.length;
    send(8256, gameProto.pet.ChallengeRequestMsg, { type: 0 });
    await waitForPackets(received, (packets) => packets.slice(currentListBefore)
      .some((packet) => packet.code === 4169), child, diagnostics, 'final opponent list');
    const currentArenaInfo = gameProto.simple.ChallengeInfoMsg.decode(
      received.slice(currentListBefore).find((packet) => packet.code === 4169).body,
    );
    const targetUserId = Number(currentArenaInfo.simplePlayer[1].userId);
    const beforeChallenge = received.length;
    send(8253, gameProto.player.ChallengeMsg, { tarUserId: targetUserId, payType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeChallenge)
      .some((packet) => packet.clientId === clientId && packet.code === 157),
    child, diagnostics, 'native Solo Arena battle preparation');
    const challengeReplies = received.slice(beforeChallenge).filter((packet) => packet.clientId === clientId);
    const challengeTimePackets = challengeReplies.filter((packet) => packet.code === 4176);
    const challengeInfoPacket = challengeReplies.find((packet) => packet.code === 4169);
    const battlePreparePacket = challengeReplies.find((packet) => packet.code === 157);
    assert.ok(challengeTimePackets.length >= 1, 'the challenge returns an attempt/cooldown snapshot');
    assert.ok(challengeInfoPacket, 'the challenge refreshes the Arena score and opponent list');
    assert.equal(challengeReplies.at(-1).code, 157, 'battle preparation is the final challenge response');
    const challengeTime = gameProto.player.ChallengeCoolTimeMsg.decode(
      challengeTimePackets.at(-1).body,
    );
    const challengeInfo = gameProto.simple.ChallengeInfoMsg.decode(challengeInfoPacket.body);
    const battlePrepare = gameProto.battle.BattlePrepareMsg.decode(battlePreparePacket.body);
    assert.equal(Number(challengeTime.challengeCount), 1);
    assert.ok(Number(challengeTime.leftTime) >= 1, 'the native attempt snapshot exposes the cooldown');
    assert.equal(Number(challengeInfo.challengeCount), 1);
    assert.equal(Number(battlePrepare.battleType), 16);
    assert.equal(Number(battlePrepare.mapTempId), 992);
    assert.ok(String(battlePrepare.battleId).startsWith('solo-arena-'));

    const saved = readAccount(databasePath, account.userId);
    assert.equal(saved.gameState.soloArena.challengeCount, 1);
    assert.equal(saved.gameState.soloArena.freeRefreshTimes, 3);
    assert.equal(saved.gameState.soloArena.payRefreshTimes, 3);
    assert.equal(saved.gameState.soloArena.opponentSeed, 6);

    const beforeVipQuickCool = received.length;
    send(8265, gameProto.player.PayTypeMsg, { type: 0, payType: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeVipQuickCool)
      .some((packet) => packet.code === 4176)
      && packets.slice(beforeVipQuickCool).some((packet) => packet.code === 4169),
    child, diagnostics, 'non-VIP Quick Cool rejection');
    const vipQuickCoolReplies = received.slice(beforeVipQuickCool)
      .filter((packet) => packet.clientId === clientId);
    const vipQuickCoolTime = gameProto.player.ChallengeCoolTimeMsg.decode(
      vipQuickCoolReplies.find((packet) => packet.code === 4176).body,
    );
    assert.ok(Number(vipQuickCoolTime.leftTime) > 0,
      'VIP-only Quick Cool leaves a non-VIP character cooldown active');
    let quickCoolState = readAccount(databasePath, account.userId).gameState;
    assert.ok(Number(quickCoolState.soloArena.cooldownUntil) > Date.now(),
      'rejected VIP Quick Cool does not mutate the saved cooldown');
    assert.equal(quickCoolState.balens, 965,
      'rejected VIP Quick Cool does not charge currency');

    const quickCoolLeftSeconds = Math.max(0, Math.ceil(
      (Number(quickCoolState.soloArena.cooldownUntil) - Date.now()) / 1000,
    ));
    const expectedQuickCoolCost = Math.max(1, Math.ceil(quickCoolLeftSeconds / 60)) * 2;
    const beforePaidQuickCool = received.length;
    send(8265, gameProto.player.PayTypeMsg, { type: 0, payType: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforePaidQuickCool)
      .some((packet) => packet.code === 4176)
      && packets.slice(beforePaidQuickCool).some((packet) => packet.code === 4169)
      && packets.slice(beforePaidQuickCool).some((packet) => packet.code === 3),
    child, diagnostics, 'paid Quick Cool settlement');
    const paidQuickCoolReplies = received.slice(beforePaidQuickCool)
      .filter((packet) => packet.clientId === clientId);
    const paidQuickCoolTime = gameProto.player.ChallengeCoolTimeMsg.decode(
      paidQuickCoolReplies.find((packet) => packet.code === 4176).body,
    );
    assert.equal(Number(paidQuickCoolTime.leftTime), 0,
      'paid Quick Cool clears the native cooldown snapshot');
    quickCoolState = readAccount(databasePath, account.userId).gameState;
    assert.equal(Number(quickCoolState.soloArena.cooldownUntil), 0,
      'paid Quick Cool persists the cleared cooldown');
    assert.ok([expectedQuickCoolCost, expectedQuickCoolCost + 2].includes(965 - quickCoolState.balens),
      'paid Quick Cool charges the configured two Balens per remaining minute');
    assert.equal(unhandledArenaRequests(databasePath), 0,
      'Solo Arena Quick Cool requests are recognized protocol actions');

    assert.equal(unhandledArenaRequests(databasePath), 0,
      'the shipped Arena list and challenge requests are recognized protocol actions');

    const rankRewardBefore = received.length;
    send(8329, gameProto.player.ChallengeRankRewardMsg, {});
    await waitForPackets(received, (packets) => packets.slice(rankRewardBefore)
      .some((packet) => packet.code === 4243)
      && packets.slice(rankRewardBefore).some((packet) => packet.code === 109),
    child, diagnostics, 'Solo Arena rank reward claim');
    const rankRewardReply = gameProto.player.ChallengeRankRewardMsg.decode(
      received.slice(rankRewardBefore).find((packet) => packet.code === 4243).body,
    );
    assert.equal(rankRewardReply.isTake, true);
    assert.equal(Number(rankRewardReply.param1), 125100,
      'rank 100 receives the local rank reward calculated from its configured tier');
    const afterRankReward = readAccount(databasePath, account.userId);
    assert.equal(afterRankReward.gameState.gold, 126100);
    const now = new Date();
    const expectedRankDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assert.equal(afterRankReward.gameState.soloArena.rankRewardClaimedDay,
      expectedRankDay);

    const duplicateRewardBefore = received.length;
    send(8329, gameProto.player.ChallengeRankRewardMsg, {});
    await waitForPackets(received, (packets) => packets.slice(duplicateRewardBefore)
      .some((packet) => packet.code === 4243), child, diagnostics, 'duplicate rank reward rejection');
    const duplicateRewardReply = gameProto.player.ChallengeRankRewardMsg.decode(
      received.slice(duplicateRewardBefore).find((packet) => packet.code === 4243).body,
    );
    assert.equal(duplicateRewardReply.isTake, false);
    assert.equal(readAccount(databasePath, account.userId).gameState.gold, 126100,
      'the daily rank claim is exactly once');

    const milestoneState = readAccount(databasePath, account.userId).gameState;
    milestoneState.soloArena.score = 1100;
    milestoneState.soloArena.winCount = 10;
    const milestoneDb = new DatabaseSync(databasePath);
    milestoneDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(milestoneState), account.userId);
    milestoneDb.close();

    const scoreMilestoneBefore = received.length;
    send(8879, gameProto.simple.ChallengeRewardReq, { rewardId: 1001 });
    await waitForPackets(received, (packets) => packets.slice(scoreMilestoneBefore)
      .some((packet) => packet.code === 4243)
      && packets.slice(scoreMilestoneBefore).some((packet) => packet.code === 109),
    child, diagnostics, 'Solo Arena score milestone reward');
    const scoreMilestoneReply = gameProto.player.ChallengeRankRewardMsg.decode(
      received.slice(scoreMilestoneBefore).find((packet) => packet.code === 4243).body,
    );
    assert.equal(scoreMilestoneReply.isTake, true);
    assert.equal(Number(scoreMilestoneReply.param1), 1001);
    assert.equal(readAccount(databasePath, account.userId).gameState.gold, 146100,
      'the score milestone grants its release-configured 20,000 Gold');
    assert.ok(readAccount(databasePath, account.userId).gameState.soloArena.claimedScoreRewardIds.includes('1001'));

    const winMilestoneBefore = received.length;
    send(8879, gameProto.simple.ChallengeRewardReq, { rewardId: 2001 });
    await waitForPackets(received, (packets) => packets.slice(winMilestoneBefore)
      .some((packet) => packet.code === 4243)
      && packets.slice(winMilestoneBefore).some((packet) => packet.code === 115),
    child, diagnostics, 'Solo Arena win milestone reward');
    const winMilestoneReply = gameProto.player.ChallengeRankRewardMsg.decode(
      received.slice(winMilestoneBefore).find((packet) => packet.code === 4243).body,
    );
    assert.equal(winMilestoneReply.isTake, true);
    assert.equal(Number(winMilestoneReply.param1), 2001);
    const afterWinMilestone = readAccount(databasePath, account.userId).gameState;
    assert.ok(afterWinMilestone.inventory.some((entry) => entry.templateId === 208001 && entry.count === 50));
    assert.ok(afterWinMilestone.soloArena.claimedWinRewardIds.includes('2001'));

    const duplicateMilestoneBefore = received.length;
    send(8879, gameProto.simple.ChallengeRewardReq, { rewardId: 2001 });
    await waitForPackets(received, (packets) => packets.slice(duplicateMilestoneBefore)
      .some((packet) => packet.code === 4243), child, diagnostics, 'duplicate win milestone rejection');
    const duplicateMilestoneReply = gameProto.player.ChallengeRankRewardMsg.decode(
      received.slice(duplicateMilestoneBefore).find((packet) => packet.code === 4243).body,
    );
    assert.equal(duplicateMilestoneReply.isTake, false);
    assert.equal(readAccount(databasePath, account.userId).gameState.inventory
      .find((entry) => entry.templateId === 208001).count, 50);
    assert.equal(unhandledArenaRequests(databasePath), 0,
      'local score/win milestone claims are recognized and settled');

    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
