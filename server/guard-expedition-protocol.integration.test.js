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

test('Guard Expedition challenge settles only the verified result of a three-Guard battle', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-guard-expedition-'));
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
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '20',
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
    const login = await registerAndLogin(gameBase, `guard-expedition-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const setup = new DatabaseSync(databasePath);
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      // Give the isolated account the release activation fragments for the
      // three-Guard formation. This exercises the real multi-actor Expedition
      // settlement path without changing enemy stats or battle rules.
      inventory: [1, 2, 3].map((guardId, index) => ({
        id: index + 1,
        templateId: 209100 + guardId,
        count: guardId === 1 ? 101 : 50,
        bagType: 1,
        objectId: 0,
        pos: index,
      })),
      questProgress: { ...(account.gameState && account.gameState.questProgress || {}), completed: [963] },
      guardMasteryGuards: [],
    };
    setup.prepare('UPDATE accounts SET grade = 70, game_state = ? WHERE user_id = ?')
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
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 4919), child, diagnostics,
      'Guard roster login state');

    const stateBeforeDraw = readSavedState(databasePath, account.userId);
    let start = received.length;
    send(9059, gameProto.carnival.GuardDrawInfoReq,
      { op: 1, templateId: 1, drawTimes: 1 }, 56);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4947)
      && received.slice(start).some((packet) => packet.code === 4948), child, diagnostics,
    'release-configured free Guard draw');
    const drawAwards = gameProto.carnival.GuardDrawAwardRes.decode(
      received.slice(start).find((packet) => packet.code === 4947).body,
    ).awards;
    const drawInfo = gameProto.carnival.GuardDrawInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 4948).body,
    ).infos.find((entry) => Number(entry.templateId) === 1);
    assert.ok(drawAwards.length > 0, 'successful Guard draw returns at least one configured award');
    assert.equal(Number(drawInfo.hadDrawTimes), 1, 'Guard draw increments the banner draw count once');
    assert.ok(Number(drawInfo.freeTime) > 0, 'first single draw records the configured free draw');
    let saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardDrawRecords.length, 1, 'successful Guard draw persists one history record');
    for (const award of drawAwards) {
      const beforeCount = stateBeforeDraw.inventory.filter((item) =>
        Number(item.templateId) === Number(award.templateId))
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      const count = saved.inventory.filter((item) => Number(item.templateId) === Number(award.templateId))
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      assert.equal(count - beforeCount, Number(award.count),
        `the native award ${award.templateId} is granted exactly once`);
    }
    const inventoryAfterDraw = JSON.stringify(saved.inventory);
    start = received.length;
    send(9059, gameProto.carnival.GuardDrawInfoReq,
      { op: 1, templateId: 1, drawTimes: 1 }, 57);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 111), child, diagnostics,
      'Guard draw rejects repeat free draw without a ticket');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(JSON.stringify(saved.inventory), inventoryAfterDraw,
      'failed repeat Guard draw consumes no items');
    assert.equal(saved.guardDrawRecords.length, 1, 'failed repeat Guard draw creates no history record');

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 1, guardId: 1 }, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918), child,
      diagnostics, 'unlock first Guard');

    for (const guardId of [2, 3]) {
      start = received.length;
      send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 1, guardId }, 52 + guardId);
      await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
        && received.slice(start).some((packet) => packet.code === 115), child,
      diagnostics, `unlock release-backed Guard ${guardId}`);
    }

    // Test the first-clear settlement with an endgame Guard formation so the
    // fixture does not depend on weak, newly unlocked Guards winning against
    // the release node. These are valid release progression fields (stage 4,
    // star 5, stage-4 equipment at its release level cap); progression ops
    // themselves are covered by guard-mastery-protocol.integration.test.js.
    const training = new DatabaseSync(databasePath);
    const trainedState = readSavedState(databasePath, account.userId);
    trainedState.guardMasteryGuards = trainedState.guardMasteryGuards.map((guard) => ({
      ...guard,
      guardStage: 4,
      guardStar: 5,
      equipInfos: Array.from({ length: 8 }, (_, index) => ({
        equipId: Number(guard.guardId) * 10000 + 601 + index,
        equipType: index + 1,
        equipLv: 80,
      })),
    }));
    training.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(trainedState), Number(account.userId));
    training.close();

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, {
      op: 11,
      // Slot 3 is battle position 8 in the client Guard Formation grid.
      challengePos: '2,3,1,-1,-1,-1',
      fightIndex: '1,2,3',
    }, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4944), child,
      diagnostics, 'save Guard formation');

    start = received.length;
    send(9060, gameProto.carnival.GuardArenaReq, { op: 0 }, 58);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4950), child,
      diagnostics, 'Guard Arena local practice roster');
    const arenaRoster = gameProto.carnival.GuardArenaInfoRes.decode(
      received.slice(start).find((packet) => packet.code === 4950).body,
    );
    const arenaOpponent = arenaRoster.opponent[0];
    assert.ok(Number(arenaOpponent.opponentId) > 0);
    start = received.length;
    send(9060, gameProto.carnival.GuardArenaReq, {
      op: 3, opponentId: Number(arenaOpponent.opponentId),
    }, 59);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 157)
      && received.slice(start).some((packet) => packet.code === 4950), child, diagnostics,
    'Guard Arena challenge reserves an attempt and starts a battle');
    const arenaBattle = gameProto.battle.BattlePrepareMsg.decode(
      received.slice(start).find((packet) => packet.code === 157).body,
    );
    assert.equal(Number(arenaBattle.battleType), 3896);
    assert.ok(arenaBattle.guards.some((guard) => Number(guard.side) === 2),
      'Guard Arena sends the selected local practice Guards as enemies');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(Number(saved.guardArena.challengeTimes), 1,
      'the challenge attempt is reserved before the battle starts');
    assert.equal(Number(saved.guardArena.score), 0,
      'score is not granted before a battle result');
    assert.ok(saved.guardArena.pendingChallenge,
      'the attempt remains pending until the client confirms battle asset loading');

    start = received.length;
    send(10007, gameProto.battle.LoadOverMsg, { battleId: arenaBattle.battleId }, 60);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 156), child,
      diagnostics, 'Guard Arena battle starts after client asset load');
    send(10508, gameProto.battle.BattleReqMsg, { battleId: arenaBattle.battleId, otherObj: 0 }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(arenaBattle.battleId))
      && received.slice(start).some((packet) => packet.code === 4952)
      && received.slice(start).some((packet) => packet.code === 4950), child, diagnostics,
    'Guard Arena battle result settles score and report state');
    const arenaReport = gameProto.battle.BattleReportMsg.decode(received.slice(start).find((packet) =>
      packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(arenaBattle.battleId)).body);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(Number(saved.guardArena.challengeTimes), 1);
    assert.equal(saved.guardArena.pendingChallenge, null,
      'battle settlement clears the pending load reservation');
    assert.equal(saved.guardArena.reports.length, 1,
      'the completed challenge creates one persistent report');
    assert.equal(Number(saved.guardArena.reports[0].result), Number(arenaReport.battleResult) === 1 ? 1 : 0,
      'the report records the authoritative local battle result');
    assert.equal(Number(saved.guardArena.score) > 0, Number(arenaReport.battleResult) === 1,
      'Arena points are granted only for a win');
    const arenaHistory = gameProto.carnival.GuardBattleResultRes.decode(received.slice(start).find((packet) =>
      packet.code === 4952).body).reports;
    assert.equal(arenaHistory.length, 1);
    assert.equal(Number(arenaHistory[0].result), Number(saved.guardArena.reports[0].result));
    assert.equal(Number(arenaHistory[0].tarUserId), Number(arenaOpponent.opponentId),
      'the native battle-history refresh identifies the challenged opponent');

    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg, { op: 1 }, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4945), child,
      diagnostics, 'Guard Expedition status snapshot');
    assert.ok(gameProto.carnival.GuardExpeditionResInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4945).body).areaInfo.length > 0);

    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg,
      { op: 2, areaId: 1, nodeId: 1 }, 54);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 157)
      && received.slice(start).some((packet) => packet.code === 4945), child, diagnostics,
    'Guard Expedition battle prepare');

    const prepare = gameProto.battle.BattlePrepareMsg.decode(
      received.slice(start).find((packet) => packet.code === 157).body,
    );
    assert.equal(prepare.battleType, 3895);
    assert.equal(prepare.mapTempId, 5,
      'Guard Expedition should load a valid battle ground instead of a black scene');
    assert.equal(prepare.guards.length, 3,
      'Guard Expedition sends the full selected three-Guard battle formation');
    assert.equal(prepare.guards[0].heroId, 1);
    assert.equal(prepare.guards[0].pos, 8,
      'Guard should enter at its saved Guard Formation position');
    assert.ok(prepare.soldiers.every((entry) => Number(entry.side) === 2),
      'Guard Expedition should not add player troops to its Guard formation');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardExpedition.rewardTimes, 1);
    assert.equal(saved.guardExpedition.areas[0].finishNodeId, 0,
      'entering the battle must not clear the node before a win');

    start = received.length;
    send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId }, 55);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 156), child,
      diagnostics, 'Guard Expedition BattleStart');
    const battleStart = gameProto.battle.BattleStartMsg.decode(
      received.slice(start).find((packet) => packet.code === 156).body,
    );
    assert.equal(battleStart.mainType, 3895,
      'BattleStart must keep Guard Expedition mode instead of falling back to type 6');
    await waitFor(() => received.slice(start).some((packet) => packet.code === 153), child,
      diagnostics, 'Guard Expedition attack order');
    const firstAttack = gameProto.battle.AttackOrderMsg.decode(
      received.slice(start).find((packet) => packet.code === 153).body,
    );
    assert.equal(Number(firstAttack.livingId), Number(prepare.guards[0].livingId),
      'Guard skill order names the Guard actor instead of the hidden character');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardExpedition.areas[0].finishNodeId, 0);

    start = received.length;
    send(10020, gameProto.battle.AttackModeMsg, {
      battleId: prepare.battleId,
      mode: 1,
    }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId))
      && received.slice(start).some((packet) => packet.code === 4945), child, diagnostics,
    'Guard Expedition battle result and progression settlement');
    const expeditionReport = gameProto.battle.BattleReportMsg.decode(received.slice(start).find((packet) =>
      packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)).body);
    assert.equal(Number(expeditionReport.battleResult), 1,
      'the release-level Guard formation wins the first release-backed expedition node');
    assert.equal(Number(expeditionReport.param1), 1);
    assert.equal(Number(expeditionReport.param2), 1);
    saved = readSavedState(databasePath, account.userId);
    assert.ok(expeditionReport.baseItem.length > 0,
      'a win exposes release-backed first-clear items');
    assert.equal(saved.guardExpedition.areas[0].finishNodeId, 1,
      'a victory commits first-clear progress');
    assert.equal(saved.guardExpedition.num, 1,
      'a victory advances the expedition milestone counter once');
    assert.ok(saved.inventory.some((item) => Number(item.templateId)
      === Number(expeditionReport.baseItem[0].templateId)),
    'the release reward is persisted in the bag');

    // Seed a legal later-stage save snapshot after checking the first-clear
    // path so request operations whose unlock threshold is five clears can be
    // exercised over the same encrypted client session.
    saved.guardExpedition.num = 5;
    saved.guardExpedition.areas = [{ areaId: 1, maxNodeId: 5, finishNodeId: 5 }];
    const progressSeed = new DatabaseSync(databasePath);
    progressSeed.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(saved), Number(account.userId));
    progressSeed.close();

    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg,
      { op: 3, areaId: 1, nodeId: 1 }, 63);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4945), child,
      diagnostics, 'single cleared-node sweep');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardExpedition.rewardTimes, 2,
      'single sweep consumes exactly one additional attempt');
    assert.equal(saved.guardExpedition.areas[0].finishNodeId, 5,
      'single sweep does not change cleared-node progress');
    assert.equal(saved.guardExpedition.num, 5,
      'single sweep does not advance first-clear milestones');
    assert.ok(saved.inventory.some((item) => Number(item.templateId) === 2273005
      && Number(item.count) >= 2), 'single sweep grants its release-configured item');

    saved.inventory.push({ id: 9001, templateId: 208088, count: 1, bagType: 1, objectId: 0, pos: 20 });
    const orderSeed = new DatabaseSync(databasePath);
    orderSeed.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(saved), Number(account.userId));
    orderSeed.close();
    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg, { op: 4 }, 64);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4945), child,
      diagnostics, 'Guard Expedition attempt purchase');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardExpedition.buyTimes, 1,
      'attempt purchase records one configured order');
    assert.ok(!saved.inventory.some((item) => Number(item.templateId) === 208088),
      'attempt purchase consumes the Guard Expedition Order');

    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg, { op: 6 }, 67);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4945), child,
      diagnostics, 'one-click sweep');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardExpedition.rewardTimes, 5,
      'one-click sweep consumes the three configured attempts remaining after purchase');
    assert.equal(saved.guardExpedition.areas[0].finishNodeId, 5);
    assert.equal(saved.guardExpedition.num, 5);

    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg,
      { op: 5, num: 5 }, 65);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4945), child,
      diagnostics, 'first Guard Expedition milestone claim');
    saved = readSavedState(databasePath, account.userId);
    assert.ok(saved.guardExpedition.rewards.includes('5'),
      'milestone claim persists its one-time claim key');
    assert.equal(saved.inventory.find((item) => Number(item.templateId) === 2273001)?.count, 10,
      'milestone claim grants its release-configured reward');

    const inventoryAfterMilestone = JSON.stringify(saved.inventory);
    start = received.length;
    send(9058, gameProto.carnival.GuardExpeditionReqInfoMsg,
      { op: 5, num: 5 }, 66);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 111)
      && received.slice(start).some((packet) => packet.code === 4945), child, diagnostics,
    'duplicate Guard Expedition milestone rejection');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(JSON.stringify(saved.inventory), inventoryAfterMilestone,
      'duplicate milestone claim grants no second reward');
    assert.equal(packetErrors.length, 0, diagnostics());
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
