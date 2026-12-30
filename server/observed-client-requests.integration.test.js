'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { registerAndLogin } = require('./test-auth');
const { activityDayKey, activityWeekKey } = require('./daily-devotion');
const { CLIENT_REQUESTS_BY_CODE } = require('./client-request-catalog');
const { coupleCompetitionSchedule } = require('./couple-competition');
const { expandWildsMineSites, wildsStaticPositionById, worldGridKey } = require('./wilds');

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

function encodePacket(code, clientId, body, key, routeId = 0) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  packet.writeInt32BE(routeId, 12);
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

async function waitFor(predicate, child, diagnostics, label, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('observed native client requests receive their release-protocol replies', {
  timeout: 65000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'observed-requests');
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
      WARTUNE_EVENT_RETENTION_LIMIT: '5000',
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  let friendSocket;
  let accountId = 0;
  let friendAccountId = 0;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated game server health', 12000);

    const login = await registerAndLogin(baseUrl, `observed-requests-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    accountId = Number(account.userId);
    const friendLogin = await registerAndLogin(baseUrl, `farmfriend${Date.now()}`);
    assert.equal(friendLogin.status, 200);
    friendAccountId = Number((await friendLogin.json()).account.userId);

    // Seed only the isolated test profile so the gateway starts in the normal
    // post-intro game state. No tutorial or character-creation behavior is tested.
    const db = new DatabaseSync(databasePath);
    const dailyDevotionSeedTime = Date.now();
    const mail = (id, mailType, count) => ({
      id, mailType, sendId: 0, sendNickName: 'Local Realm', receiveId: accountId,
      receiveNickName: 'ObservedRequestProbe', sendDate: '2026-10-28 00:00:00',
      readDate: '2999-01-01 00:00:00', title: `Mail ${id}`, contents: 'Integration test attachment',
      removeDate: '2026-11-27 00:00:00', validityDate: 30,
      attachments: [{ templateId: 2030503, count, grade: 0, claimed: false, bind: false }],
    });
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 12,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'ObservedRequestProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(),
        gold: 1000,
        // Keep the later construction-team assertions stable after the
        // Ranch acceleration case spends its configured 15 Balens.
        balens: 140,
        boundBalens: 70,
        storeGrade: 0,
        storeGp: 0,
        playerSettings: {
          '11': { result: 0, value: '' },
          '18': { result: 0, value: '1,2,4' },
        },
        mailbox: [mail(1, 2, 2), mail(2, 1, 1), mail(3, 4, 3)],
        inventory: [
          { templateId: 2160001, count: 1, pos: 10, bagType: 1, objectId: 0 },
          { templateId: 1011002, count: 2, pos: 11, bagType: 1, objectId: 0 },
          { templateId: 1011002, count: 3, pos: 13, bagType: 1, objectId: 0 },
          { templateId: 2130201, count: 1, pos: 14, bagType: 1, objectId: 0 },
          { templateId: 208095, count: 500, pos: 15, bagType: 1, objectId: 0 },
          { templateId: 2120500, count: 5, pos: 16, bagType: 1, objectId: 0 },
        ],
        // A persisted completion of the release-backed three-energy daily
        // task (TemplateId 80) plus the login task earns the first 40-point
        // daily chest without pretending the unsupported click counter exists.
        dailyDevotion: {
          dayKey: activityDayKey(dailyDevotionSeedTime),
          weekKey: activityWeekKey(dailyDevotionSeedTime),
          dailyCounts: { 80: 3 },
          weeklyCounts: {},
          dailyClaimed: 0,
          weeklyClaimed: 0,
        },
        cloudCityPosition: { x: 112, y: 267 },
        farm: {
          landGrade: 1,
          plots: [{
            pos: 0, itemTemplateId: 2160001, plantingTime: '2026-10-27 00:00:00',
            matureTime: '2026-10-27 00:01:00', originMatureTime: '2026-10-27 00:01:00',
            cropState: 1, rewardCount: 3000,
          }],
        },
      }), accountId,
    );
    const friendNow = Date.now();
    const dateText = (value) => new Date(value).toISOString();
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 15,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'ObservedFarmFriend', JSON.stringify({
        vipGp: 12345,
        farm: {
          landGrade: 1,
          cropPlotCount: 3,
          pastureCount: 3,
          plots: [
            { pos: 0, itemTemplateId: 2160001, plantingTime: dateText(friendNow - 61 * 60_000),
              matureTime: dateText(friendNow - 60 * 60_000), rewardCount: 3000, stolenCount: 0,
              stolenUsers: [] },
            { pos: 1, itemTemplateId: 2160001, plantingTime: dateText(friendNow - 40 * 60_000),
              matureTime: dateText(friendNow + 20 * 60_000), rewardCount: 3000,
              isWormParam1: true, isGrassParam1: false },
          ],
          pastures: [{ pos: 1000, itemTemplateId: 2130201,
            feedTime: dateText(friendNow - 60_000), matureTime: dateText(friendNow - 60_000), feedSate: 0 }],
        },
      }), friendAccountId,
    );
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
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
    let nextClientId = 100;
    const send = (code, type, payload = {}, routeId = 0) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey, routeId));
      return clientId;
    };
    const requestAndDecode = async (request, expectedCode, responseType, payloadCheck) => {
      const clientId = send(request.code, request.type, request.payload);
      await waitFor(() => received.some((packet) => packet.clientId === clientId
        && packet.code === expectedCode), child, diagnostics, `${request.name} response`,
      Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : 2500);
      const packet = received.find((entry) => entry.clientId === clientId && entry.code === expectedCode);
      const response = responseType.decode(packet.body);
      payloadCheck(response);
      return response;
    };

    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.clientId === loginClientId && packet.code === 3),
      child, diagnostics, 'gateway player login');
    await waitFor(() => received.filter((packet) => packet.clientId === loginClientId
      && packet.code === 4708).length === 2, child, diagnostics, 'saved player settings on login');

    const guideFinishedClientId = send(8302, null, {});
    await waitFor(() => received.some((packet) => packet.clientId === guideFinishedClientId
      && packet.code === 3), child, diagnostics, 'QTE guide completion player refresh');
    const guideFinishedPlayer = gameProto.player.PlayerMsg.decode(received.find((packet) => (
      packet.clientId === guideFinishedClientId && packet.code === 3
    )).body);
    assert.equal(Number(guideFinishedPlayer.qteGuide), 1,
      'the one-way QTE completion request is reflected in the native player record');
    const guideFinishedDb = new DatabaseSync(databasePath, { readOnly: true });
    const guideFinishedState = JSON.parse(guideFinishedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    assert.equal(Number(guideFinishedState.qteGuide), 1,
      'QTE completion persists per character');
    const guideFinishedEvent = guideFinishedDb.prepare(`SELECT details_json FROM events
      WHERE name = 'qte-guide-finished' ORDER BY id DESC LIMIT 1`).get();
    assert.deepEqual(JSON.parse(guideFinishedEvent.details_json), {
      userId: accountId, alreadyFinished: false, payloadBytes: 0,
    });
    guideFinishedDb.close();

    const guideFinishedAgainId = send(8302, null, {});
    await waitFor(() => received.some((packet) => packet.clientId === guideFinishedAgainId
      && packet.code === 3), child, diagnostics, 'idempotent QTE guide completion refresh');
    const guideFinishedAgainDb = new DatabaseSync(databasePath, { readOnly: true });
    const guideFinishedAgainEvent = guideFinishedAgainDb.prepare(`SELECT details_json FROM events
      WHERE name = 'qte-guide-finished' ORDER BY id DESC LIMIT 1`).get();
    guideFinishedAgainDb.close();
    assert.deepEqual(JSON.parse(guideFinishedAgainEvent.details_json), {
      userId: accountId, alreadyFinished: true, payloadBytes: 0,
    }, 'repeated completion is idempotent and keeps the connection usable');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const goldenTreeBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const goldenTreeBeforeState = JSON.parse(goldenTreeBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    goldenTreeBeforeDb.close();
    const goldenTreeInfoId = send(8604, gameProto.item.BottleOpMsg, { opType: 4 });
    await waitFor(() => [295, 4526, 4825].every((code) => received.some((packet) => (
      packet.clientId === goldenTreeInfoId && packet.code === code
    ))), child, diagnostics, 'Golden Tree inactive info snapshot');
    const goldenTreeDropList = gameProto.item.BottleDropListMsg.decode(
      received.find((packet) => packet.clientId === goldenTreeInfoId && packet.code === 295).body,
    );
    assert.equal(Boolean(goldenTreeDropList.open), false);
    assert.deepEqual(goldenTreeDropList.dropItem, []);
    assert.equal(Number(goldenTreeDropList.endTime), 0);
    assert.equal(Number(goldenTreeDropList.startTime), 0);

    const goldenTreeDrawId = send(8604, gameProto.item.BottleOpMsg, {
      opType: 0, alterType: 1, processType: 0, stickFirst: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === goldenTreeDrawId
      && packet.code === 111), child, diagnostics, 'Golden Tree inactive operation notice');
    const goldenTreeNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) => (
      packet.clientId === goldenTreeDrawId && packet.code === 111
    )).body);
    assert.match(goldenTreeNotice.encodeMsg, /not active/i);
    const goldenTreeAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const goldenTreeAfterState = JSON.parse(goldenTreeAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const goldenTreeRejectEvent = goldenTreeAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'golden-tree-operation-rejected' ORDER BY id DESC LIMIT 1`).get();
    goldenTreeAfterDb.close();
    for (const key of ['gold', 'balens', 'boundBalens', 'inventory', 'mailbox']) {
      assert.deepEqual(goldenTreeAfterState[key], goldenTreeBeforeState[key],
        `requesting and attempting an inactive Golden Tree operation does not change ${key}`);
    }
    assert.equal(JSON.parse(goldenTreeRejectEvent.details_json).reason,
      'no-local-event-schedule-or-reward-table');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const restoredSettings = received
      .filter((packet) => packet.clientId === loginClientId && packet.code === 4708)
      .map((packet) => gameProto.player.PlayerSettingMsg.decode(packet.body));
    assert.deepEqual(restoredSettings.map((setting) => ({
      optType: Number(setting.optType), result: Number(setting.result), value: setting.value,
    })), [
      { optType: 11, result: 0, value: '' },
      { optType: 18, result: 0, value: '1,2,4' },
    ], 'saved player preferences are restored with the native settings response on login');

    const playerSettingClientId = send(8793, gameProto.player.PlayerSettingMsg, {
      optType: 11, result: 1, value: '',
    });
    await waitFor(() => received.some((packet) => packet.clientId === playerSettingClientId
      && packet.code === 4708), child, diagnostics, 'player push-setting update');
    const playerSettingReply = gameProto.player.PlayerSettingMsg.decode(
      received.find((packet) => packet.clientId === playerSettingClientId && packet.code === 4708).body,
    );
    assert.deepEqual({
      optType: Number(playerSettingReply.optType),
      result: Number(playerSettingReply.result),
      value: playerSettingReply.value,
    }, { optType: 11, result: 1, value: '' });

    const shortcutClientId = send(8793, gameProto.player.PlayerSettingMsg, {
      optType: 18, result: 0, value: '1,3,5,7',
    });
    await waitFor(() => received.some((packet) => packet.clientId === shortcutClientId
      && packet.code === 4708), child, diagnostics, 'player shortcut-setting update');
    const shortcutReply = gameProto.player.PlayerSettingMsg.decode(
      received.find((packet) => packet.clientId === shortcutClientId && packet.code === 4708).body,
    );
    assert.equal(shortcutReply.value, '1,3,5,7');

    const invalidShortcutClientId = send(8793, gameProto.player.PlayerSettingMsg, {
      optType: 18, result: 0, value: '1,1',
    });
    await waitFor(() => received.some((packet) => packet.clientId === invalidShortcutClientId
      && packet.code === 4708), child, diagnostics, 'invalid shortcut-setting recovery');
    const invalidShortcutReply = gameProto.player.PlayerSettingMsg.decode(
      received.find((packet) => packet.clientId === invalidShortcutClientId && packet.code === 4708).body,
    );
    assert.equal(invalidShortcutReply.value, '1,3,5,7',
      'an invalid shortcut list is rejected by returning the last valid setting');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'setting updates and rejected malformed values keep the client connected');
    const persistedSettingsDb = new DatabaseSync(databasePath, { readOnly: true });
    const persistedSettings = JSON.parse(persistedSettingsDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state).playerSettings;
    persistedSettingsDb.close();
    assert.deepEqual(persistedSettings['11'], { result: 1, value: '' });
    assert.deepEqual(persistedSettings['18'], { result: 0, value: '1,3,5,7' });

    for (const [code, responseCode, label] of [
      [8285, 4193, 'friend refusal'],
      [8286, 4194, 'room-invite refusal'],
      [8746, 4635, 'team-invite refusal'],
    ]) {
      for (const expected of [true, false]) {
        const refusalClientId = send(code, null);
        await waitFor(() => received.some((packet) => packet.clientId === refusalClientId
          && packet.code === responseCode), child, diagnostics, `${label} preference response`);
        const refusalReply = gameProto.player.RefuseFriendRspMsg.decode(received.find((packet) => (
          packet.clientId === refusalClientId && packet.code === responseCode)).body);
        assert.equal(Boolean(refusalReply.result), expected,
          `${label} follows the client's empty-body toggle request`);
      }
    }
    const refusalStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const refusalState = JSON.parse(refusalStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    assert.equal(refusalState.refuseFriend, false);
    assert.equal(refusalState.refuseInvite, false);
    assert.equal(refusalState.refuseTeamInvite, false);
    const refusalUnhandled = Number(refusalStateDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN (8285, 8286, 8746)`).get().count);
    refusalStateDb.close();
    assert.equal(refusalUnhandled, 0);

    const thaneInfoClientId = send(5016, null);
    await waitFor(() => received.some((packet) => packet.clientId === thaneInfoClientId && packet.code === 3),
      child, diagnostics, 'native player-info refresh after Recall Regress notice');
    const thanePlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === thaneInfoClientId && packet.code === 3).body,
    );
    assert.equal(Number(thanePlayer.playerId), accountId,
      'the client gets its current player record on the response code registered for 5016');

    const sceneStateClientId = send(5020, null);
    await waitFor(() => received.some((packet) => packet.clientId === sceneStateClientId && packet.code === 6),
      child, diagnostics, 'native player scene-state refresh');
    const initialSceneState = gameProto.player.LoginStateMsg.decode(
      received.find((packet) => packet.clientId === sceneStateClientId && packet.code === 6).body,
    );
    assert.equal(Number(initialSceneState.playerId), accountId);
    assert.equal(Number(initialSceneState.state), 2,
      'a post-intro account is restored to the castle when no live scene has been selected');

    const warlordsMainClientId = send(8711, null);
    await waitFor(() => received.some((packet) => packet.clientId === warlordsMainClientId
      && packet.code === 4529), child, diagnostics, 'Warlords main panel inactive-state response');
    const warlordsMain = gameProto.lucky.LordsOrderListMsg.decode(
      received.find((packet) => packet.clientId === warlordsMainClientId && packet.code === 4529).body,
    );
    assert.equal(Number(warlordsMain.param1), 0, 'no local Warlords season is reported as inactive');
    assert.equal(Number(warlordsMain.param2), 0);
    assert.equal(warlordsMain.param3, '0');
    assert.deepEqual(warlordsMain.lordsInfo, [], 'the offline realm does not invent tournament participants');
    assert.equal(socket.readyState, WebSocket.OPEN, 'opening the Warlords panel preserves the client connection');

    const beforeCrossGuildDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeCrossGuildState = beforeCrossGuildDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state;
    beforeCrossGuildDb.close();
    const crossGuildMainClientId = send(8779, gameProto.crossguild.CrossGuildRequestMsg, { op: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === crossGuildMainClientId && packet.code === 516)
      && received.some((packet) => packet.clientId === crossGuildMainClientId && packet.code === 111),
    child, diagnostics, 'inactive local cross-guild battle snapshot');
    const crossGuildMain = gameProto.crossguild.CrossGuildGroupBordInfoMsg.decode(
      received.find((packet) => packet.clientId === crossGuildMainClientId && packet.code === 516).body,
    );
    assert.equal(Number(crossGuildMain.state), 0);
    assert.equal(Number(crossGuildMain.startTime), 0);
    assert.equal(Number(crossGuildMain.endTime), 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'the inactive cross-guild response keeps the client connected');
    const afterCrossGuildDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterCrossGuildState = afterCrossGuildDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state;
    afterCrossGuildDb.close();
    assert.equal(afterCrossGuildState, beforeCrossGuildState,
      'the no-guild inactive snapshot does not mutate account state');

    send(5035, gameProto.player.LoginStateMsg, {
      playerId: accountId, state: 3,
    });
    const resyncSceneClientId = send(5020, null);
    await waitFor(() => received.some((packet) => packet.clientId === resyncSceneClientId && packet.code === 6),
      child, diagnostics, 'reported player scene-state refresh');
    const resynchronizedScene = gameProto.player.LoginStateMsg.decode(
      received.find((packet) => packet.clientId === resyncSceneClientId && packet.code === 6).body,
    );
    assert.equal(Number(resynchronizedScene.state), 3,
      'a live client scene report is reflected in the re-sync response');

    // The shipped PetChallengeController charges the configured Gold price
    // (50,000 when Jion_pet_challenge is absent) for one extra attempt.
    const challengeSeedDb = new DatabaseSync(databasePath);
    const challengeSeedState = JSON.parse(challengeSeedDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    challengeSeedState.gold = 60_000;
    challengeSeedDb.prepare('UPDATE accounts SET grade = 50, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(challengeSeedState), accountId);
    challengeSeedDb.close();
    const buyChallengeClientId = send(5021, gameProto.player.ChallengeMsg, {
      tarArmyId: 1,
      type: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === buyChallengeClientId && packet.code === 4176)
      && received.some((packet) => packet.clientId === buyChallengeClientId && packet.code === 109),
    child, diagnostics, 'pet-challenge attempt purchase updates');
    const boughtChallengeCount = gameProto.player.ChallengeCoolTimeMsg.decode(
      received.find((packet) => packet.clientId === buyChallengeClientId && packet.code === 4176).body,
    );
    const boughtChallengeGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === buyChallengeClientId && packet.code === 109).body,
    );
    assert.equal(Number(boughtChallengeCount.type), 1);
    assert.equal(Number(boughtChallengeCount.challengeCount), 1);
    assert.equal(Number(boughtChallengeCount.totalBuyCount), 1);
    assert.equal(Number(boughtChallengeGold.goldTotalCount), 10_000,
      'the extra pet-challenge attempt costs the shipped 50,000 Gold fallback and refreshes the live HUD');
    const boughtChallengeDb = new DatabaseSync(databasePath, { readOnly: true });
    const boughtChallengeState = JSON.parse(boughtChallengeDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    boughtChallengeDb.close();
    assert.equal(Number(boughtChallengeState.gold), 10_000);
    assert.equal(Number(boughtChallengeState.petChallenge.extraAttempts), 1);
    assert.equal(Number(boughtChallengeState.petChallenge.totalBuyCount), 1);
    const restoreChallengeGradeDb = new DatabaseSync(databasePath);
    restoreChallengeGradeDb.prepare('UPDATE accounts SET grade = 12 WHERE user_id = ?').run(accountId);
    restoreChallengeGradeDb.close();

    const rejectedChallengeClientId = send(5021, gameProto.player.ChallengeMsg, {
      tarArmyId: 1,
      type: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === rejectedChallengeClientId && packet.code === 4176)
      && received.some((packet) => packet.clientId === rejectedChallengeClientId && packet.code === 109),
    child, diagnostics, 'insufficient-Gold pet-challenge purchase rejection');
    const rejectedChallengeCount = gameProto.player.ChallengeCoolTimeMsg.decode(
      received.find((packet) => packet.clientId === rejectedChallengeClientId && packet.code === 4176).body,
    );
    const rejectedChallengeGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === rejectedChallengeClientId && packet.code === 109).body,
    );
    assert.equal(Number(rejectedChallengeCount.challengeCount), 1,
      'a rejected attempt purchase does not grant another challenge');
    assert.equal(Number(rejectedChallengeGold.goldTotalCount), 10_000,
      'insufficient-Gold rejection does not deduct currency');
    const resetChallengeDb = new DatabaseSync(databasePath);
    const resetChallengeState = JSON.parse(resetChallengeDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    resetChallengeState.gold = 1_000;
    delete resetChallengeState.petChallenge;
    resetChallengeDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(resetChallengeState), accountId);
    resetChallengeDb.close();

    // This profile has not reached win milestone 2001 in its local challenge
    // state, so the valid release reward ID must receive a native rejection.
    const beforeColosseumClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeColosseumClaim = JSON.parse(beforeColosseumClaimDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    beforeColosseumClaimDb.close();
    const colosseumClaimClientId = send(8879, gameProto.simple.ChallengeRewardReq, {
      rewardId: 2001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === colosseumClaimClientId
      && packet.code === 4243), child, diagnostics, 'native Colosseum reward rejection');
    const colosseumClaimResult = gameProto.player.ChallengeRankRewardMsg.decode(
      received.find((packet) => packet.clientId === colosseumClaimClientId && packet.code === 4243).body,
    );
    assert.equal(colosseumClaimResult.isTake, false,
      'the server must not grant a score reward without authoritative PvP eligibility');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the unavailable score reward path must keep the game connection open');
    const afterColosseumClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterColosseumClaim = JSON.parse(afterColosseumClaimDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    afterColosseumClaimDb.close();
    assert.equal(afterColosseumClaim.gold, beforeColosseumClaim.gold);
    assert.deepEqual(afterColosseumClaim.inventory, beforeColosseumClaim.inventory,
      'an unavailable Colosseum reward must not change Gold or inventory');

    const beforeRankClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeRankClaim = JSON.parse(beforeRankClaimDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    beforeRankClaimDb.close();
    const rankClaimClientId = send(8329, gameProto.player.ChallengeRankRewardMsg, {});
    await waitFor(() => received.some((packet) => packet.clientId === rankClaimClientId
      && packet.code === 4243), child, diagnostics, 'native Colosseum rank reward rejection');
    const rankClaimResult = gameProto.player.ChallengeRankRewardMsg.decode(
      received.find((packet) => packet.clientId === rankClaimClientId && packet.code === 4243).body,
    );
    assert.equal(rankClaimResult.isTake, false,
      'the server must not grant a rank reward without authoritative PvP eligibility');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the unavailable rank reward path must keep the game connection open');
    const afterRankClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterRankClaim = JSON.parse(afterRankClaimDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    afterRankClaimDb.close();
    assert.equal(afterRankClaim.gold, beforeRankClaim.gold);
    assert.deepEqual(afterRankClaim.inventory, beforeRankClaim.inventory,
      'an unavailable Colosseum rank reward must not change Gold or inventory');

    const beforeFastBloodDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeFastBlood = JSON.parse(beforeFastBloodDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    beforeFastBloodDb.close();
    const fastBloodClientId = send(5633, gameProto.shop.ShopMsg, {
      buyInfo: { goodId: 999999, count: 1, receiveId: accountId }, payType: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === fastBloodClientId && packet.code === 170),
      child, diagnostics, 'native reply for an unconfigured quick blood offer');
    const fastBloodReply = gameProto.item.FastUseBloodMsg.decode(
      received.find((packet) => packet.clientId === fastBloodClientId && packet.code === 170).body,
    );
    assert.equal(Number(fastBloodReply.templateId), 999999);
    assert.equal(Number(fastBloodReply.result), 3,
      'the native result reports a missing item because this release has no BLOOD_SHOP offers');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'an unsupported quick blood offer receives a native failure instead of dropping the connection');
    const afterFastBloodDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterFastBlood = JSON.parse(afterFastBloodDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    afterFastBloodDb.close();
    assert.deepEqual({
      gold: afterFastBlood.gold,
      balens: afterFastBlood.balens,
      boundBalens: afterFastBlood.boundBalens,
      inventory: afterFastBlood.inventory,
    }, {
      gold: beforeFastBlood.gold,
      balens: beforeFastBlood.balens,
      boundBalens: beforeFastBlood.boundBalens,
      inventory: beforeFastBlood.inventory,
    }, 'unsupported offers do not charge currency or grant items');

    const bagExpansionClientId = send(5010, gameProto.player.PayTypeMsg, {
      payType: 0, property1: 1, type: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === bagExpansionClientId && packet.code === 3)
      && received.some((packet) => packet.clientId === bagExpansionClientId && packet.code === 115),
    child, diagnostics, 'player bag expansion and live capacity update');
    const expandedBagPlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === bagExpansionClientId && packet.code === 3).body,
    );
    assert.equal(Number(expandedBagPlayer.bagCount), 5,
      'the native PlayerMsg reports the purchased five-slot row');
    assert.equal(Number(expandedBagPlayer.giftToken), 50,
      'the normal bound-first option spends the row price from Bound Balens');
    assert.equal(Number(expandedBagPlayer.point), 140,
      'bound-first bag expansion preserves regular Balens');
    const expandedBagDb = new DatabaseSync(databasePath, { readOnly: true });
    const expandedBagState = JSON.parse(expandedBagDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    expandedBagDb.close();
    assert.equal(expandedBagState.bagCount, 5, 'bag capacity bonus persists on the account');
    assert.equal(expandedBagState.boundBalens, 50, 'the Bound Balens deduction persists');

    const vipOpenClientId = send(8513, gameProto.vip.VipOpenInfoMsg, {
      isFriend: false, friendId: accountId, friendNickName: 'ObservedRequestProbe', days: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === vipOpenClientId
      && packet.code === 4410), child, diagnostics, 'native VIP panel open');
    const openedVip = gameProto.vip.VipInfoMsg.decode(
      received.find((packet) => packet.clientId === vipOpenClientId && packet.code === 4410).body,
    );
    assert.equal(openedVip.vipGrade, 0);
    assert.ok(openedVip.giftState.length > 0,
      'opening the VIP panel sends the configured pack states on the same game session');

    const friendVipBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const friendVipBefore = JSON.parse(friendVipBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    friendVipBeforeDb.close();
    const friendVipClientId = send(8513, gameProto.vip.VipOpenInfoMsg, {
      isFriend: true, friendId: friendAccountId, friendNickName: 'ObservedFarmFriend', days: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendVipClientId
      && packet.code === 4410), child, diagnostics, 'same-realm friend VIP profile');
    const friendVip = gameProto.vip.VipInfoMsg.decode(received.find((packet) =>
      packet.clientId === friendVipClientId && packet.code === 4410).body);
    assert.equal(Number(friendVip.vipGp), 12345);
    assert.ok(Number(friendVip.vipGrade) > 0, 'same-realm profile resolves its release VIP grade');
    assert.deepEqual(friendVip.giftState, [], 'friend profiles do not expose private gift claim state');
    const friendVipAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const friendVipAfter = JSON.parse(friendVipAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    friendVipAfterDb.close();
    assert.deepEqual(friendVipAfter, friendVipBefore, 'opening a friend VIP profile is read-only');

    const unknownVipClientId = send(8513, gameProto.vip.VipOpenInfoMsg, {
      isFriend: true, friendId: 999999999, friendNickName: 'UnknownProfile', days: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === unknownVipClientId
      && packet.code === 4410), child, diagnostics, 'unknown VIP profile empty response');
    const unknownVip = gameProto.vip.VipInfoMsg.decode(received.find((packet) =>
      packet.clientId === unknownVipClientId && packet.code === 4410).body);
    assert.equal(Number(unknownVip.vipGp), 0);
    assert.equal(Number(unknownVip.vipGrade), 0);
    assert.deepEqual(unknownVip.giftState, []);

    // Fashion visibility is a native player request. hide=1 hides cosmetics,
    // hide=2 restores them, and hide=0 is the client's equipment refresh.
    const setFashionVisibility = async (hide, expected) => {
      const clientId = send(5008, gameProto.army.HeroHideFashionReqMsg, { hide });
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 113),
        child, diagnostics, `fashion visibility ${hide} response`);
      const response = gameProto.army.SimpleHeroInfoMsg.decode(
        received.find((packet) => packet.clientId === clientId && packet.code === 113).body,
      );
      assert.equal(response.hide, expected);
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const state = JSON.parse(stateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(accountId).game_state);
      stateDb.close();
      assert.equal(Boolean(state.hideFashion), expected, 'fashion preference persists in the profile');
    };
    await setFashionVisibility(1, true);
    await setFashionVisibility(0, true);
    await setFashionVisibility(2, false);

    const farmInfoClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: accountId, opType: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === farmInfoClientId && packet.code === 4386),
      child, diagnostics, 'farm plot state');
    const farmInfo = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === farmInfoClientId && packet.code === 4386).body,
    );
    assert.equal(farmInfo.userId, accountId);
    assert.equal(farmInfo.farmLandInfo.length, 8, 'level 12 unlocks five crop plots and the three Ranch slots');
    assert.equal(farmInfo.farmLandInfo[0].itemTemplateId, 2160001);
    assert.equal(farmInfo.farmLandInfo[1].itemTemplateId, 0);
    assert.deepEqual(farmInfo.farmLandInfo.slice(5).map((land) => land.pos), [1000, 1001, 1002]);
    assert.ok(farmInfo.farmLandInfo.slice(5).every((land) => land.itemTemplateId === 0));

    const harvestClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: accountId, opType: 4, pos: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === harvestClientId && packet.code === 4387)
      && received.some((packet) => packet.clientId === harvestClientId && packet.code === 109),
    child, diagnostics, 'farm harvest and Gold refresh');
    const harvested = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === harvestClientId && packet.code === 4387).body,
    );
    assert.equal(harvested.farmLandInfo[0].itemTemplateId, 0);
    const harvestedDb = new DatabaseSync(databasePath, { readOnly: true });
    let farmState = JSON.parse(harvestedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    harvestedDb.close();
    assert.equal(farmState.gold, 4000, 'harvest adds to the existing Gold balance');
    assert.equal(farmState.farm.plots[0].itemTemplateId, 0);

    const castleYield = await requestAndDecode({
      name: 'native castle resource refresh', code: 5015,
      type: gameProto.castle.CastleReqMsg, payload: {},
    }, 109, gameProto.castle.CastleYieldMsg,
    (message) => assert.equal(Number(message.goldTotalCount), 4000));
    assert.equal(Number(castleYield.goldTotalCount), farmState.gold,
      'the city HUD refresh reads the persisted Gold balance');
    assert.equal(Number(castleYield.goldMax), 12500000,
      'Treasury level 1 reports ten times its bundled Gold storage capacity');

    const plantClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: accountId, opType: 1, pos: 1, bagPos: 10, templateId: 2160001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === plantClientId && packet.code === 4387)
      && received.some((packet) => packet.clientId === plantClientId && packet.code === 115),
    child, diagnostics, 'farm seed planting and bag refresh');
    const planted = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === plantClientId && packet.code === 4387).body,
    );
    assert.equal(planted.farmLandInfo[0].pos, 1);
    assert.equal(planted.farmLandInfo[0].itemTemplateId, 2160001);
    const plantedDb = new DatabaseSync(databasePath, { readOnly: true });
    farmState = JSON.parse(plantedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    plantedDb.close();
    assert.equal(farmState.farm.plots[1].itemTemplateId, 2160001);
    assert.equal(farmState.inventory.some((item) => Number(item.templateId) === 2160001), false,
      'planting consumes the seed from the requested player-bag slot');

    const animalPlantClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: accountId, opType: 1, pos: 1000, bagPos: 14, templateId: 2130201,
    });
    await waitFor(() => received.some((packet) => packet.clientId === animalPlantClientId && packet.code === 4387)
      && received.some((packet) => packet.clientId === animalPlantClientId && packet.code === 115),
    child, diagnostics, 'Ranch animal placement and bag refresh');
    const animalPlaced = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === animalPlantClientId && packet.code === 4387).body,
    );
    assert.equal(animalPlaced.farmLandInfo[0].pos, 1000);
    assert.equal(animalPlaced.farmLandInfo[0].itemTemplateId, 2130201);

    // The Ranch growth button is a server operation, not a client-only timer
    // shortcut. Seed a fed animal in this isolated profile, then verify that
    // the native response and persisted state both cut its remaining timer in
    // half and set accelerateCount so the bundled animal timer reads the new
    // matureTime instead of originMatureTime.
    const animalAccelerationSetupDb = new DatabaseSync(databasePath);
    let animalAccelerationState = JSON.parse(animalAccelerationSetupDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    const animalCycleStart = Date.now() - 60_000;
    const animalCycleEnd = Date.now() + 8 * 60 * 60_000;
    const farmDateText = (value) => new Date(value).toISOString().replace('T', ' ').slice(0, 19);
    const beforeAnimalAcceleration = {
      ...animalAccelerationState.farm.pastures.find((land) => Number(land.pos) === 1000),
      feedSate: 1,
      actFeedTime: farmDateText(animalCycleStart),
      matureTime: farmDateText(animalCycleEnd),
      originMatureTime: farmDateText(animalCycleEnd),
      accelerateCount: 0,
    };
    animalAccelerationState.farm.pastures = animalAccelerationState.farm.pastures
      .map((land) => Number(land.pos) === 1000 ? beforeAnimalAcceleration : land);
    animalAccelerationSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(animalAccelerationState), accountId);
    animalAccelerationSetupDb.close();

    const animalMatureAtBeforeAcceleration = Date.parse(beforeAnimalAcceleration.matureTime.replace(' ', 'T'));
    const animalAccelerateSentAt = Date.now();
    const animalAccelerateClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: accountId, opType: 7, pos: 1000, payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === animalAccelerateClientId && packet.code === 4387)
      && received.some((packet) => packet.clientId === animalAccelerateClientId && packet.code === 3),
    child, diagnostics, 'Ranch animal growth acceleration and currency refresh');
    const acceleratedAnimalResponse = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === animalAccelerateClientId && packet.code === 4387).body,
    );
    const acceleratedAnimal = acceleratedAnimalResponse.farmLandInfo[0];
    const acceleratedAnimalMatureAt = Date.parse(String(acceleratedAnimal.matureTime).replace(' ', 'T'));
    const expectedAnimalMatureAt = animalAccelerateSentAt
      + Math.ceil((animalMatureAtBeforeAcceleration - animalAccelerateSentAt) / 2);
    assert.equal(Number(acceleratedAnimal.accelerateCount), 1);
    assert.equal(Number(acceleratedAnimal.feedSate), 1);
    assert.equal(String(acceleratedAnimal.originMatureTime), beforeAnimalAcceleration.originMatureTime,
      'the original time remains available for the Ranch growth-progress calculation');
    assert.ok(Math.abs(acceleratedAnimalMatureAt - expectedAnimalMatureAt) < 2000,
      'the live Ranch response cuts the remaining animal-production time in half');
    const animalAccelerationDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterAnimalAcceleration = JSON.parse(animalAccelerationDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    animalAccelerationDb.close();
    assert.equal(Number(afterAnimalAcceleration.farm.pastures.find((land) => Number(land.pos) === 1000).accelerateCount), 1,
      'the acceleration state persists for future client refreshes');
    assert.equal(Number(afterAnimalAcceleration.balens), Number(animalAccelerationState.balens) - 15,
      'the configured Balens acceleration cost is charged once');

    const friendFarmStateClientId = send(8231, gameProto.farm.FriendUserIdsMsg, {
      friendId: [friendAccountId],
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendFarmStateClientId && packet.code === 4157),
      child, diagnostics, 'Friend Farm state query');
    const friendFarmState = gameProto.farm.LoadFarmRsp.decode(
      received.find((packet) => packet.clientId === friendFarmStateClientId && packet.code === 4157).body,
    );
    assert.equal(Number(friendFarmState.farm.userId), accountId);
    assert.equal(friendFarmState.friendFarmState.length, 1);
    assert.equal(Number(friendFarmState.friendFarmState[0].userId), friendAccountId);
    assert.equal(friendFarmState.friendFarmState[0].isReap, true);
    assert.equal(friendFarmState.friendFarmState[0].isWorm, true);
    assert.equal(friendFarmState.friendFarmState[0].isFeedLivestock, true);
    assert.equal(friendFarmState.friendFarmState[0].isChargeEnergy, true);

    const friendStealClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: friendAccountId, opType: 5, pos: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendStealClientId && packet.code === 4387),
      child, diagnostics, 'Friend Farm crop steal');
    const stolenFarm = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === friendStealClientId && packet.code === 4387).body,
    );
    assert.equal(Number(stolenFarm.userId), friendAccountId);
    let friendFarmDb = new DatabaseSync(databasePath, { readOnly: true });
    let friendState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    let actorFarmState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    friendFarmDb.close();
    assert.equal(friendState.farm.plots[0].rewardCount, 2700);
    assert.equal(friendState.farm.plots[0].stolenCount, 1);
    assert.equal(actorFarmState.gold, 4300, 'the thief receives the configured share of the crop Gold');
    assert.equal(actorFarmState.farm.todayStolenCount, 1);

    const friendCureClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: friendAccountId, opType: 12, pos: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendCureClientId && packet.code === 4387),
      child, diagnostics, 'Friend Farm crop cure');
    friendFarmDb = new DatabaseSync(databasePath, { readOnly: true });
    friendState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    actorFarmState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    friendFarmDb.close();
    assert.equal(friendState.farm.plots[1].isWormParam1, false);
    assert.equal(actorFarmState.farm.todayFromFriendGp, 1);

    const friendFeedClientId = send(15044, gameProto.farm.FarmOperReqMsg, {
      friendId: friendAccountId, opType: 11, pos: 1000,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendFeedClientId && packet.code === 4387)
      && received.some((packet) => packet.clientId === friendFeedClientId && packet.code === 115),
    child, diagnostics, 'Friend Ranch feeding and forage consumption');
    friendFarmDb = new DatabaseSync(databasePath, { readOnly: true });
    friendState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    actorFarmState = JSON.parse(friendFarmDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    friendFarmDb.close();
    assert.equal(friendState.farm.pastures[0].feedSate, 1);
    assert.equal(actorFarmState.farm.todayFeedCount, 1);
    assert.equal(actorFarmState.inventory.some((item) => Number(item.templateId) === 2120500), false);
    assert.equal(actorFarmState.farm.todayFromFriendGp, 2);

    const houseOpenClientId = send(15058, gameProto.home.HomeHouseReq, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === houseOpenClientId && packet.code === 801),
      child, diagnostics, 'Home House panel state');
    const houseOpen = gameProto.home.HomeHouseResp.decode(
      received.find((packet) => packet.clientId === houseOpenClientId && packet.code === 801).body,
    );
    assert.equal(Number(houseOpen.owner), accountId);
    assert.equal(Number(houseOpen.houseLevel), 1);

    const furnitureBuyClientId = send(15058, gameProto.home.HomeHouseReq, { op: 6, buyId: 101011 });
    await waitFor(() => received.some((packet) => packet.clientId === furnitureBuyClientId && packet.code === 801)
      && received.some((packet) => packet.clientId === furnitureBuyClientId && packet.code === 115),
    child, diagnostics, 'Home furniture purchase and bag refresh');
    const houseAfterBuy = gameProto.home.HomeHouseResp.decode(
      received.find((packet) => packet.clientId === furnitureBuyClientId && packet.code === 801).body,
    );
    assert.ok(houseAfterBuy.furnitureList.some((item) => Number(item.templateId) === 101011));
    assert.ok(Number(houseAfterBuy.houseLevel) > 1, 'furniture purchase applies configured home experience');

    const furniture = houseAfterBuy.furnitureList.find((item) => Number(item.templateId) === 101011);
    const houseLayoutClientId = send(15058, gameProto.home.HomeHouseReq, {
      op: 2, furniture: [{ ...furniture, posX: 12, posY: -3, rotation: 90 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === houseLayoutClientId && packet.code === 801),
      child, diagnostics, 'Home House furniture layout save');
    const savedHouseLayout = gameProto.home.HomeHouseResp.decode(
      received.find((packet) => packet.clientId === houseLayoutClientId && packet.code === 801).body,
    );
    assert.equal(savedHouseLayout.furniture.length, 1);
    assert.equal(Number(savedHouseLayout.furniture[0].templateId), 101011);
    assert.equal(Number(savedHouseLayout.furniture[0].posX), 12);
    assert.equal(Number(savedHouseLayout.furniture[0].posY), -3);
    assert.equal(Number(savedHouseLayout.furniture[0].rotation), 90);

    const houseFriendStateClientId = send(15058, gameProto.home.HomeHouseReq, {
      op: 5, friendIds: [friendAccountId],
    });
    await waitFor(() => received.some((packet) => packet.clientId === houseFriendStateClientId && packet.code === 805),
      child, diagnostics, 'Home House friend visit state');
    const houseFriendState = gameProto.home.HomeHouseFriendStateResp.decode(
      received.find((packet) => packet.clientId === houseFriendStateClientId && packet.code === 805).body,
    );
    assert.equal(Number(houseFriendState.friendIds[String(friendAccountId)]), 0);

    const friendHouseVisitClientId = send(15058, gameProto.home.HomeHouseReq, {
      op: 1, friendId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendHouseVisitClientId && packet.code === 801),
      child, diagnostics, 'Home House visit state');
    const friendHouseVisit = gameProto.home.HomeHouseResp.decode(
      received.find((packet) => packet.clientId === friendHouseVisitClientId && packet.code === 801).body,
    );
    assert.equal(Number(friendHouseVisit.owner), friendAccountId,
      'visiting another account loads that owner’s House state');

    const admireHouseClientId = send(15058, gameProto.home.HomeHouseReq, {
      op: 4, friendId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === admireHouseClientId && packet.code === 801),
      child, diagnostics, 'Home House admiration');
    const admiredHouse = gameProto.home.HomeHouseResp.decode(
      received.find((packet) => packet.clientId === admireHouseClientId && packet.code === 801).body,
    );
    assert.equal(Number(admiredHouse.owner), friendAccountId);
    assert.equal(Number(admiredHouse.totalLike), 1);
    const admiredStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const admiredState = JSON.parse(admiredStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    admiredStateDb.close();
    assert.equal(Number(admiredState.home.house.totalLike), 1,
      'the House like persists on the visited owner’s character');

    const bonfireStartClientId = send(9069, gameProto.home.BonFireReq, { op: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === bonfireStartClientId && packet.code === 810),
      child, diagnostics, 'Bonfire start state');
    const bonfireStart = gameProto.home.BonFireCampaignStateMsg.decode(
      received.find((packet) => packet.clientId === bonfireStartClientId && packet.code === 810).body,
    );
    assert.equal(Number(bonfireStart.state), 1, 'Bonfire state 1 is the client preparation stage');

    // Use a second active client to verify the real invite/accept/leave flow,
    // including the server push to the invited character.
    friendSocket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    friendSocket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      friendSocket.addEventListener('open', resolve, { once: true });
      friendSocket.addEventListener('error', reject, { once: true });
    });
    const friendReceived = [];
    const friendPacketErrors = [];
    const friendRxKey = DEFAULT_KEY.slice();
    friendSocket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), friendRxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        friendReceived.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { friendPacketErrors.push(error); }
    });
    const friendTxKey = DEFAULT_KEY.slice();
    const sendFriend = (code, type, payload = {}) => {
      const clientId = 7000 + friendReceived.length;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      friendSocket.send(encodePacket(code, clientId, body, friendTxKey));
      return clientId;
    };
    const friendLoginClientId = sendFriend(20001, gameProto.player.LoginReqMsg, {
      playerId: friendAccountId, ekeys: DEFAULT_KEY,
    });
    friendTxKey.splice(0, friendTxKey.length, ...DEFAULT_KEY);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === friendLoginClientId && packet.code === 3),
      child, diagnostics, 'second Home participant login');

    const chatHallEnterId = send(9081);
    await waitFor(() => received.some((packet) => packet.clientId === chatHallEnterId && packet.code === 860),
      child, diagnostics, 'local Chat Hall entry snapshot');
    const chatHallEnter = gameProto.chathall.ChatHallInfoMsgRes.decode(received.find((packet) =>
      packet.clientId === chatHallEnterId && packet.code === 860).body);
    assert.equal(Number(chatHallEnter.curHallId), 1,
      'Chat Hall entry places the session in the local hall');
    assert.equal(Number(chatHallEnter.hallList && chatHallEnter.hallList['1']), 2,
      'Chat Hall roster reports the two authenticated local sessions');

    const simpleUserClientId = send(15038, gameProto.simple.InfoReqMsg, {
      otherId: friendAccountId, from: 0, otherSite: '',
    });
    await waitFor(() => received.some((packet) => packet.clientId === simpleUserClientId && packet.code === 4256),
      child, diagnostics, 'same-realm simple-user profile');
    const simpleUser = gameProto.simple.FriendInfoMsg.decode(received.find((packet) =>
      packet.clientId === simpleUserClientId && packet.code === 4256).body);
    assert.equal(Boolean(simpleUser.result), true);
    assert.equal(Number(simpleUser.userId), friendAccountId);
    assert.equal(simpleUser.nickName, 'ObservedFarmFriend');
    assert.equal(Number(simpleUser.onlineState), 1,
      'same-realm profile lookup reflects the authenticated peer session');
    assert.equal(Number(simpleUser.snsInfo.userId), friendAccountId);

    const unknownRealmProfileClientId = send(15038, gameProto.simple.InfoReqMsg, {
      otherId: friendAccountId, from: 1, otherSite: 'unknown-local-test-realm',
    });
    await waitFor(() => received.some((packet) => packet.clientId === unknownRealmProfileClientId
      && packet.code === 4256), child, diagnostics, 'unknown realm profile rejection');
    const unknownRealmProfile = gameProto.simple.FriendInfoMsg.decode(received.find((packet) =>
      packet.clientId === unknownRealmProfileClientId && packet.code === 4256).body);
    assert.equal(Boolean(unknownRealmProfile.result), false);
    assert.equal(unknownRealmProfile.addMsg, 'Unknown realm.');

    const chatStateClientId = send(15043, gameProto.chat.RecentContractsStateReqMsg, {
      userId: [friendAccountId, accountId, friendAccountId, 999999],
    });
    await waitFor(() => received.some((packet) => packet.clientId === chatStateClientId && packet.code === 4272),
      child, diagnostics, 'local contact chat-state lookup');
    const chatState = gameProto.chat.ChatStateListRspMsg.decode(received.find((packet) =>
      packet.clientId === chatStateClientId && packet.code === 4272).body);
    assert.deepEqual(chatState.chatState.map((entry) => Number(entry.userId)),
      [friendAccountId, accountId, 999999], 'chat-state lookup deduplicates requested contacts');
    assert.deepEqual(chatState.chatState.map((entry) => Number(entry.chatState)), [7, 7, 0],
      'online local contacts receive their current default state and offline IDs return zero');
    assert.ok(chatState.chatState.every((entry) => Number(entry.result) === 1));

    const chatHallSwitchId = send(9088, gameProto.chathall.ChatHallSwitchReq, { hallId: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === chatHallSwitchId && packet.code === 860),
      child, diagnostics, 'local Chat Hall switch snapshot');
    const chatHallSwitch = gameProto.chathall.ChatHallInfoMsgRes.decode(received.find((packet) =>
      packet.clientId === chatHallSwitchId && packet.code === 860).body);
    assert.equal(Number(chatHallSwitch.curHallId), 1,
      'switching to local hall 1 is accepted');

    const unavailableChatHallId = send(9088, gameProto.chathall.ChatHallSwitchReq, { hallId: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === unavailableChatHallId && packet.code === 860)
      && received.some((packet) => packet.clientId === unavailableChatHallId && packet.code === 111),
    child, diagnostics, 'unavailable Chat Hall rejection');
    const unavailableChatHall = gameProto.chathall.ChatHallInfoMsgRes.decode(received.find((packet) =>
      packet.clientId === unavailableChatHallId && packet.code === 860).body);
    assert.equal(Number(unavailableChatHall.curHallId), 1,
      'an unavailable hall does not move the session out of the local hall');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === unavailableChatHallId && packet.code === 111).body).encodeMsg,
    /Only the local Chat Hall is available/i);
    const chatHallAuditDb = new DatabaseSync(databasePath, { readOnly: true });
    const unhandledChatHall = chatHallAuditDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN (9081, 9088)
      LIMIT 1`).get();
    const chatHallEvents = chatHallAuditDb.prepare(`SELECT name FROM events
      WHERE name IN ('season-chat-hall-entered', 'chat-hall-switched', 'chat-hall-switch-rejected')
      ORDER BY id DESC LIMIT 3`).all().map((row) => row.name);
    chatHallAuditDb.close();
    assert.equal(unhandledChatHall, undefined, 'both Chat Hall request types are explicitly routed');
    assert.ok(chatHallEvents.includes('season-chat-hall-entered'));
    assert.ok(chatHallEvents.includes('chat-hall-switched'));
    assert.ok(chatHallEvents.includes('chat-hall-switch-rejected'));
    assert.equal(socket.readyState, WebSocket.OPEN, 'Chat Hall requests keep the game socket open');

    const privateChatSetupDb = new DatabaseSync(databasePath);
    privateChatSetupDb.exec('PRAGMA busy_timeout = 5000');
    const privateChatSenderState = JSON.parse(privateChatSetupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const privateChatRecipientState = JSON.parse(privateChatSetupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    const senderOriginalFriends = structuredClone(privateChatSenderState.socialFriends || []);
    const recipientOriginalFriends = structuredClone(privateChatRecipientState.socialFriends || []);
    const recipientOriginalBlacklist = structuredClone(privateChatRecipientState.socialBlacklist || []);
    privateChatSenderState.socialFriends = [{ userId: friendAccountId, groupId: 2 }];
    privateChatRecipientState.socialFriends = [{ userId: accountId, groupId: 2 }];
    privateChatSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(privateChatSenderState), accountId);
    privateChatSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(privateChatRecipientState), friendAccountId);
    privateChatSetupDb.close();
    const privateMessageText = 'Encrypted local private-chat audit message';
    const privateMessageStart = friendReceived.length;
    const privateChatClientId = send(15023, gameProto.chat.ChatFriendMsg, {
      toId: friendAccountId, encodeMsg: privateMessageText,
    });
    await waitFor(() => received.some((packet) => packet.clientId === privateChatClientId
      && packet.code === 4236)
      && friendReceived.slice(privateMessageStart).some((packet) => packet.code === 4231),
    child, diagnostics, 'same-realm private chat relay');
    const senderPrivateChat = gameProto.chat.ChatFriendMsg.decode(received.find((packet) =>
      packet.clientId === privateChatClientId && packet.code === 4236).body);
    const recipientPrivateChat = gameProto.chat.ChatFriendMsg.decode(friendReceived.slice(
      privateMessageStart).find((packet) => packet.code === 4231).body);
    for (const message of [senderPrivateChat, recipientPrivateChat]) {
      assert.equal(Number(message.fromId), accountId);
      assert.equal(Number(message.toId), friendAccountId);
      assert.equal(message.encodeMsg, privateMessageText);
      assert.equal(Number(message.result), 1);
      assert.ok(message.sendDate.length > 0);
    }
    const privateChatEventDb = new DatabaseSync(databasePath, { readOnly: true });
    const privateChatEventRow = privateChatEventDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-private-chat-delivered' ORDER BY id DESC LIMIT 1`).get();
    privateChatEventDb.close();
    assert.ok(privateChatEventRow);
    const privateChatEvent = JSON.parse(privateChatEventRow.details_json);
    assert.equal(Number(privateChatEvent.fromUserId), accountId);
    assert.equal(Number(privateChatEvent.toUserId), friendAccountId);
    assert.equal(Number(privateChatEvent.messageBytes), Buffer.byteLength(privateMessageText, 'utf8'));
    assert.equal(JSON.stringify(privateChatEvent).includes(privateMessageText), false,
      'private chat event logs message length and routing only, not the message text');

    const blockedChatDb = new DatabaseSync(databasePath);
    const blockedRecipientState = JSON.parse(blockedChatDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    blockedRecipientState.socialBlacklist = [...new Set([
      ...(Array.isArray(blockedRecipientState.socialBlacklist)
        ? blockedRecipientState.socialBlacklist.map(Number) : []), accountId,
    ])];
    blockedChatDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(blockedRecipientState), friendAccountId);
    blockedChatDb.close();
    const blockedDeliveryStart = friendReceived.length;
    const blockedPrivateChatClientId = send(15023, gameProto.chat.ChatFriendMsg, {
      toId: friendAccountId, encodeMsg: 'blocked message must not be delivered',
    });
    await waitFor(() => received.some((packet) => packet.clientId === blockedPrivateChatClientId
      && packet.code === 4236), child, diagnostics, 'blocked private-chat sender result');
    const blockedPrivateChat = gameProto.chat.ChatFriendMsg.decode(received.find((packet) =>
      packet.clientId === blockedPrivateChatClientId && packet.code === 4236).body);
    assert.equal(Number(blockedPrivateChat.result), -1);
    assert.equal(friendReceived.slice(blockedDeliveryStart).some((packet) => packet.code === 4231), false,
      'a recipient blacklist prevents private-chat delivery');
    const blockedChatAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const blockedChatEventRow = blockedChatAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-private-chat-rejected' ORDER BY id DESC LIMIT 1`).get();
    blockedChatAfterDb.close();
    assert.equal(JSON.parse(blockedChatEventRow.details_json).reason, 'blocked-by-social-settings');

    const blackListQueryBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const blackListQueryBeforeState = blackListQueryBeforeDb.prepare(
      'SELECT user_id, game_state FROM accounts WHERE user_id IN (?, ?) ORDER BY user_id',
    ).all(accountId, friendAccountId);
    blackListQueryBeforeDb.close();
    const blackListQueryA = sendFriend(15054, gameProto.chat.IsInBlackListMsg, { otherId: accountId });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === blackListQueryA && packet.code === 447),
      child, diagnostics, 'blocked-list preflight for the blocking character');
    const blockedListReply = gameProto.chat.IsInBlackListMsg.decode(friendReceived.find((packet) =>
      packet.clientId === blackListQueryA && packet.code === 447).body);
    assert.equal(Number(blockedListReply.otherId), accountId);
    assert.equal(Boolean(blockedListReply.isInBlackList), true,
      'the query matches the local character blacklist used by private chat');

    const blackListQueryB = send(15054, gameProto.chat.IsInBlackListMsg, { otherId: friendAccountId });
    await waitFor(() => received.some((packet) => packet.clientId === blackListQueryB && packet.code === 447),
      child, diagnostics, 'blocked-list preflight for an unblocked character');
    const unblockedListReply = gameProto.chat.IsInBlackListMsg.decode(received.find((packet) =>
      packet.clientId === blackListQueryB && packet.code === 447).body);
    assert.equal(Number(unblockedListReply.otherId), friendAccountId);
    assert.equal(Boolean(unblockedListReply.isInBlackList), false,
      'the query returns false when the selected character is not blocked');
    const blackListQueryAuditDb = new DatabaseSync(databasePath, { readOnly: true });
    const blackListQueryState = blackListQueryAuditDb.prepare(
      'SELECT user_id, game_state FROM accounts WHERE user_id IN (?, ?) ORDER BY user_id',
    ).all(accountId, friendAccountId);
    const unhandledBlackListQuery = blackListQueryAuditDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 15054 LIMIT 1`).get();
    blackListQueryAuditDb.close();
    assert.deepEqual(blackListQueryState, blackListQueryBeforeState,
      'blacklist preflight queries do not mutate either character');
    assert.equal(Number(JSON.parse(blackListQueryState.find((row) =>
      Number(row.user_id) === Number(friendAccountId)).game_state).socialBlacklist.includes(accountId)), 1);
    assert.equal(unhandledBlackListQuery, undefined, 'the blacklist preflight request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.equal(friendSocket.readyState, WebSocket.OPEN);

    const privateChatRestoreDb = new DatabaseSync(databasePath);
    privateChatSenderState.socialFriends = senderOriginalFriends;
    privateChatRecipientState.socialFriends = recipientOriginalFriends;
    privateChatRecipientState.socialBlacklist = recipientOriginalBlacklist;
    privateChatRestoreDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(privateChatSenderState), accountId);
    privateChatRestoreDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(privateChatRecipientState), friendAccountId);
    privateChatRestoreDb.close();

    const bonfireInviteClientId = send(9069, gameProto.home.BonFireReq, {
      op: 3, friendId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === bonfireInviteClientId && packet.code === 804)
      && friendReceived.some((packet) => packet.code === 804 && gameProto.home.BonFireInviteResp.decode(packet.body)
        .inviteList.some((invite) => Number(invite.inviteUserId) === accountId)),
    child, diagnostics, 'Bonfire invitation delivery');
    const incomingBonfireInvite = gameProto.home.BonFireInviteResp.decode(
      friendReceived.find((packet) => packet.code === 804 && gameProto.home.BonFireInviteResp.decode(packet.body)
        .inviteList.some((invite) => Number(invite.inviteUserId) === accountId)).body,
    );
    assert.equal(Number(incomingBonfireInvite.inviteList[0].inviteUserId), accountId);

    const bonfireAcceptClientId = sendFriend(9069, gameProto.home.BonFireReq, {
      op: 4, inviteUserId: accountId,
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === bonfireAcceptClientId && packet.code === 810)
      && received.some((packet) => packet.code === 810 && packet.clientId === 0),
    child, diagnostics, 'Bonfire invite acceptance and owner refresh');
    const acceptedBonfire = gameProto.home.BonFireCampaignStateMsg.decode(
      friendReceived.find((packet) => packet.clientId === bonfireAcceptClientId && packet.code === 810).body,
    );
    assert.equal(Number(acceptedBonfire.ownerId), accountId);
    assert.equal(Number(acceptedBonfire.isHold), 1);

    const bonfireLeaveClientId = sendFriend(9069, gameProto.home.BonFireReq, { op: 7 });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === bonfireLeaveClientId && packet.code === 810),
      child, diagnostics, 'Bonfire visitor leave');
    const bonfireVisitorAfterLeave = gameProto.home.BonFireCampaignStateMsg.decode(
      friendReceived.find((packet) => packet.clientId === bonfireLeaveClientId && packet.code === 810).body,
    );
    assert.equal(Number(bonfireVisitorAfterLeave.state), 0);
    assert.equal(Number(bonfireVisitorAfterLeave.isHold), 0);
    assert.deepEqual(friendPacketErrors, []);
    const bonfireOpenClientId = send(9069, gameProto.home.BonFireReq, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === bonfireOpenClientId && packet.code === 810),
      child, diagnostics, 'Bonfire panel status refresh');
    const bonfireOpened = gameProto.home.BonFireCampaignStateMsg.decode(
      received.find((packet) => packet.clientId === bonfireOpenClientId && packet.code === 810).body,
    );
    assert.equal(Number(bonfireOpened.state), 1);
    const bonfireFriendsClientId = send(9069, gameProto.home.BonFireReq, {
      op: 6, friendIds: [accountId],
    });
    await waitFor(() => received.some((packet) => packet.clientId === bonfireFriendsClientId && packet.code === 811),
      child, diagnostics, 'Bonfire friend invite state');
    const bonfireFriends = gameProto.home.BonFireFriendsStateResp.decode(
      received.find((packet) => packet.clientId === bonfireFriendsClientId && packet.code === 811).body,
    );
    assert.equal(Number(bonfireFriends.friendsState[String(accountId)]), 0);
    const bonfireReturnClientId = send(9069, gameProto.home.BonFireReq, { op: 7 });
    await waitFor(() => received.some((packet) => packet.clientId === bonfireReturnClientId && packet.code === 810),
      child, diagnostics, 'Bonfire panel return state');
    const bonfireAfterReturn = gameProto.home.BonFireCampaignStateMsg.decode(
      received.find((packet) => packet.clientId === bonfireReturnClientId && packet.code === 810).body,
    );
    assert.equal(Number(bonfireAfterReturn.state), 1,
      'leaving the Bonfire panel does not cancel the running event');

    const buildingInit = await requestAndDecode({
      name: 'native city building initialization', code: 8281, type: null, payload: {},
    }, 4155, gameProto.building.BuildOrderList, (message) => {
      const teams = message.buildOrder.filter((order) => Number(order.orderType) === 1);
      assert.equal(teams.length, 1, 'a new character receives one free construction team');
      assert.equal(Number(teams[0].remainTime), 0);
    });
    const initialTeamId = Number(buildingInit.buildOrder.find((order) => Number(order.orderType) === 1).orderId);
    let cityStateDb = new DatabaseSync(databasePath, { readOnly: true });
    let cityState = JSON.parse(cityStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    cityStateDb.close();
    assert.equal(cityState.constructionTeamCount, 1);
    assert.deepEqual(cityState.constructionTeamIds, [initialTeamId]);

    const addTeamClientId = nextClientId;
    const addTeam = await requestAndDecode({
      name: 'purchase second construction team', code: 5175, type: gameProto.player.PayTypeMsg,
      payload: { payType: 0 },
    }, 104, gameProto.building.OrderInfoMsg, (message) => {
      assert.equal(Number(message.orderType), 1);
      assert.notEqual(Number(message.orderId), initialTeamId);
      assert.equal(Number(message.remainTime), 0);
    });
    const addedTeamId = Number(addTeam.orderId);
    cityStateDb = new DatabaseSync(databasePath, { readOnly: true });
    cityState = JSON.parse(cityStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    cityStateDb.close();
    assert.equal(cityState.constructionTeamCount, 2);
    assert.deepEqual(cityState.constructionTeamIds, [initialTeamId, addedTeamId]);
    assert.equal(cityState.boundBalens, 0, 'bound Balens are spent before regular Balens');
    assert.equal(cityState.balens, 25, 'the remaining 100 Balens pay the rest of the 150 cost');
    await waitFor(() => received.some((packet) => packet.clientId === addTeamClientId && packet.code === 3),
      child, diagnostics, 'live player currency refresh after purchase');
    const liveCurrency = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === addTeamClientId && packet.code === 3).body,
    );
    assert.equal(Number(liveCurrency.point), 25);
    assert.equal(Number(liveCurrency.giftToken), 0);

    const refreshedOrders = await requestAndDecode({
      name: 'reload construction team order list', code: 8279, type: null, payload: {},
    }, 4187, gameProto.building.BuildOrderList, (message) => {
      const teams = message.buildOrder.filter((order) => Number(order.orderType) === 1);
      assert.equal(teams.length, 2);
      assert.deepEqual(teams.map((order) => Number(order.orderId)), [initialTeamId, addedTeamId]);
    });
    assert.equal(refreshedOrders.buildOrder.filter((order) => Number(order.orderType) === 1).length, 2);

    const cappedPurchaseId = send(5175, gameProto.player.PayTypeMsg, { payType: 1 });
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const rejection = eventDb.prepare("SELECT details_json FROM events WHERE name = 'construction-team-purchase-rejected' ORDER BY id DESC LIMIT 1")
        .get();
      eventDb.close();
      return rejection ? JSON.parse(rejection.details_json) : null;
    }, child, diagnostics, 'reject third construction team');
    const cappedPurchaseEvent = (() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const row = eventDb.prepare("SELECT details_json FROM events WHERE name = 'construction-team-purchase-rejected' ORDER BY id DESC LIMIT 1")
        .get();
      eventDb.close();
      return JSON.parse(row.details_json);
    })();
    assert.equal(cappedPurchaseEvent.reason, 'team-limit-reached');
    assert.equal(received.some((packet) => packet.clientId === cappedPurchaseId && packet.code === 104), false,
      'the third team is not granted');
    cityStateDb = new DatabaseSync(databasePath, { readOnly: true });
    cityState = JSON.parse(cityStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    cityStateDb.close();
    assert.equal(cityState.constructionTeamCount, 2);
    assert.equal(cityState.balens, 25, 'a rejected third-team purchase does not charge currency');

    const createMarketId = send(8202, gameProto.building.BuildingOptionReqMsg, { sonType: 1506 });
    await waitFor(() => received.some((packet) => packet.clientId === createMarketId && packet.code === 4130)
      && received.some((packet) => packet.clientId === createMarketId && packet.code === 3)
      && received.some((packet) => packet.clientId === createMarketId && packet.code === 109)
      && received.some((packet) => packet.clientId === createMarketId && packet.code === 112),
    child, diagnostics, 'native Market creation and live city refresh');
    const marketUpdate = gameProto.building.BuildingInfoListMsg.decode(
      received.find((packet) => packet.clientId === createMarketId && packet.code === 4130).body,
    );
    assert.equal(marketUpdate.result, true);
    assert.equal(Number(marketUpdate.building[0].sonType), 1506);
    assert.ok(Number(marketUpdate.building[0].buildingId) > 0,
      'the new building receives a valid unique city ID');
    const marketDb = new DatabaseSync(databasePath, { readOnly: true });
    let marketState = JSON.parse(marketDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    marketDb.close();
    assert.ok(marketState.buildings.some((building) => Number(building.sonType) === 1506
      && Number(building.buildingId) === Number(marketUpdate.building[0].buildingId)),
    'created Market persists under the same ID sent in the live city update');

    const duplicateMarketId = send(8202, gameProto.building.BuildingOptionReqMsg, { sonType: 1506 });
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const row = eventDb.prepare("SELECT details_json FROM events WHERE name = 'building-create-rejected' ORDER BY id DESC LIMIT 1")
        .get();
      eventDb.close();
      if (!row) return false;
      const event = JSON.parse(row.details_json);
      return event.userId === accountId && event.sonType === 1506 ? event : false;
    }, child, diagnostics, 'reject duplicate Market creation');
    const marketRejectDb = new DatabaseSync(databasePath, { readOnly: true });
    const marketRejectRow = marketRejectDb.prepare("SELECT details_json FROM events WHERE name = 'building-create-rejected' ORDER BY id DESC LIMIT 1")
      .get();
    marketState = JSON.parse(marketRejectDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    marketRejectDb.close();
    assert.equal(JSON.parse(marketRejectRow.details_json).reason, 'building-already-exists');
    assert.equal(received.some((packet) => packet.clientId === duplicateMarketId && packet.code === 4130), false,
      'the duplicate does not create another city building');
    assert.equal(marketState.buildings.filter((building) => Number(building.sonType) === 1506).length, 1);

    const treasuryUpgradeId = send(8203, gameProto.building.BuildingOptionReqMsg, { buildingId: 3 });
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const row = eventDb.prepare("SELECT details_json FROM events WHERE name = 'building-upgrade-rejected' ORDER BY id DESC LIMIT 1")
        .get();
      eventDb.close();
      if (!row) return false;
      const event = JSON.parse(row.details_json);
      return event.userId === accountId && event.buildingId === 3 ? event : false;
    }, child, diagnostics, 'reject Treasury above Town Hall');
    const capDb = new DatabaseSync(databasePath, { readOnly: true });
    const capEventRow = capDb.prepare("SELECT details_json FROM events WHERE name = 'building-upgrade-rejected' ORDER BY id DESC LIMIT 1")
      .get();
    cityState = JSON.parse(capDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    capDb.close();
    assert.equal(JSON.parse(capEventRow.details_json).reason, 'town-hall-level-cap');
    assert.equal(received.some((packet) => packet.clientId === treasuryUpgradeId && packet.code === 4130), false);
    assert.equal(cityState.buildings.find((building) => Number(building.buildingId) === 3).templateId, 30101);

    const townHallUpgradeId = nextClientId;
    send(8203, gameProto.building.BuildingOptionReqMsg, { buildingId: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === townHallUpgradeId && packet.code === 4130)
      && received.some((packet) => packet.clientId === townHallUpgradeId && packet.code === 109),
    child, diagnostics, 'Town Hall upgrade and live city-resource update');
    const townHallUpdate = gameProto.building.BuildingInfoListMsg.decode(
      received.find((packet) => packet.clientId === townHallUpgradeId && packet.code === 4130).body,
    );
    assert.equal(Number(townHallUpdate.building[0].templateId), 90102);
    let upgradedCityDb = new DatabaseSync(databasePath, { readOnly: true });
    cityState = JSON.parse(upgradedCityDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    upgradedCityDb.close();
    assert.equal(cityState.buildings.find((building) => Number(building.buildingId) === 1).templateId, 90102);

    const treasuryUpgradeAllowedId = nextClientId;
    send(8203, gameProto.building.BuildingOptionReqMsg, { buildingId: 3 });
    await waitFor(() => received.some((packet) => packet.clientId === treasuryUpgradeAllowedId && packet.code === 4130),
      child, diagnostics, 'Treasury upgrade at the Town Hall grade cap');
    const treasuryUpdate = gameProto.building.BuildingInfoListMsg.decode(
      received.find((packet) => packet.clientId === treasuryUpgradeAllowedId && packet.code === 4130).body,
    );
    assert.equal(Number(treasuryUpdate.building[0].templateId), 30102);
    upgradedCityDb = new DatabaseSync(databasePath, { readOnly: true });
    cityState = JSON.parse(upgradedCityDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    upgradedCityDb.close();
    assert.equal(cityState.buildings.find((building) => Number(building.buildingId) === 3).templateId, 30102);
    assert.equal(cityState.gold, 4050, 'both instant upgrades deduct their shipped costs exactly once');

    const upgradedTreasuryCapacity = await requestAndDecode({
      name: 'castle resource refresh after Treasury upgrade', code: 5015,
      type: gameProto.castle.CastleReqMsg, payload: {},
    }, 109, gameProto.castle.CastleYieldMsg,
    (message) => assert.equal(Number(message.goldMax), 25000000,
      'Treasury level 2 reports ten times its bundled Gold storage capacity'));
    assert.equal(Number(upgradedTreasuryCapacity.goldTotalCount), 4050);

    const sellClientId = send(5007, gameProto.item.ItemReqMsg, { beginPos: 11, count: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === sellClientId && packet.code === 115)
      && received.some((packet) => packet.clientId === sellClientId && packet.code === 3)
      && received.some((packet) => packet.clientId === sellClientId && packet.code === 109),
    child, diagnostics, 'bag sale and live state updates');
    const soldGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === sellClientId && packet.code === 109).body,
    );
    assert.equal(Number(soldGold.goldTotalCount), 4200,
      'selling one item uses its shipped 150-Gold SellGold value');
    const saleDb = new DatabaseSync(databasePath, { readOnly: true });
    const saleState = JSON.parse(saleDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    saleDb.close();
    assert.equal(saleState.gold, 4200, 'sale proceeds persist to the character');
    assert.equal(saleState.inventory.find((item) => Number(item.pos) === 11).count, 1,
      'a partial sale preserves the unselected stack quantity');

    const arrangeStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeArrangeState = JSON.parse(arrangeStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    arrangeStateDb.close();
    const arrangeBagItems = beforeArrangeState.inventory.filter((item) => Number(item.bagType ?? 1) === 1
      && (Number(item.objectId) || 0) === 0);
    assert.ok(arrangeBagItems.some((item) => Number(item.pos) === 11 && Number(item.templateId) === 1011002)
      && arrangeBagItems.some((item) => Number(item.pos) === 13 && Number(item.templateId) === 1011002),
    'bag arrange test has the expected gear stacks');
    const arrangeClientId = send(8220, gameProto.item.ArrangeReq, {
      isStackItem: false,
      bagType: 1,
      arrangeInfo: arrangeBagItems.map((item) => ({
        oldplace: Number(item.pos),
        newplace: Number(item.pos) === 11 ? 12
          : Number(item.pos) === 12 ? 13
            : Number(item.pos) === 13 ? 11 : Number(item.pos),
      })),
    });
    await waitFor(() => received.some((packet) => packet.clientId === arrangeClientId && packet.code === 115),
      child, diagnostics, 'native bag arrange response');
    const arrangeDb = new DatabaseSync(databasePath, { readOnly: true });
    let arrangedState = JSON.parse(arrangeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    arrangeDb.close();
    assert.equal(arrangedState.inventory.find((item) => Number(item.templateId) === 1011002
      && Number(item.count) === 1).pos, 12,
      'arranging the bag persists the requested new slot');

    const singleMoveToStorageId = send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 1, beginPos: 12, endBagType: 7, endPos: 20, count: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === singleMoveToStorageId && packet.code === 115),
      child, diagnostics, 'native single-item move into storage');
    let singleMoveDb = new DatabaseSync(databasePath, { readOnly: true });
    let singleMoveState = JSON.parse(singleMoveDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    singleMoveDb.close();
    assert.ok(singleMoveState.inventory.some((item) => Number(item.templateId) === 1011002
      && Number(item.bagType) === 7 && Number(item.pos) === 20),
    'the bundled single-move packet persists the selected item in storage');

    const singleMoveBackId = send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 7, beginPos: 20, endBagType: 1, endPos: 12, count: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === singleMoveBackId && packet.code === 115),
      child, diagnostics, 'native single-item move back to inventory');
    singleMoveDb = new DatabaseSync(databasePath, { readOnly: true });
    singleMoveState = JSON.parse(singleMoveDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    singleMoveDb.close();
    assert.ok(singleMoveState.inventory.some((item) => Number(item.templateId) === 1011002
      && Number(item.bagType) === 1 && Number(item.pos) === 12),
    'the bundled single-move packet restores the item to its original inventory slot');

    const moveToStorageId = send(8643, gameProto.item.ItemMoveReqMsg, {
      beginBagType: 1, endBagType: 7, moveItemInfos: [{ pos: 12, count: 1 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === moveToStorageId && packet.code === 115),
      child, diagnostics, 'batch move item into storage');
    let storageDb = new DatabaseSync(databasePath, { readOnly: true });
    let storageState = JSON.parse(storageDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    storageDb.close();
    let storedGear = storageState.inventory.find((item) => Number(item.templateId) === 1011002
      && Number(item.pos) === 0 && Number(item.bagType) === 7);
    assert.equal(storedGear.bagType, 7);
    assert.equal(storedGear.pos, 0);

    const retrieveFromStorageId = send(8643, gameProto.item.ItemMoveReqMsg, {
      beginBagType: 7, endBagType: 1, moveItemInfos: [{ pos: 0, count: 1 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === retrieveFromStorageId && packet.code === 115),
      child, diagnostics, 'batch retrieve item from storage');
    storageDb = new DatabaseSync(databasePath, { readOnly: true });
    storageState = JSON.parse(storageDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    storageDb.close();
    storedGear = storageState.inventory.find((item) => Number(item.templateId) === 1011002
      && Number(item.pos) === 0 && Number(item.bagType) === 1);
    assert.equal(storedGear.bagType, 1);
    assert.equal(storedGear.pos, 0);

    const batchSellId = send(8624, gameProto.item.ItemSellReqMsg, {
      selledItemInfos: [{ pos: 0, count: 1 }, { pos: 11, count: 2 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === batchSellId && packet.code === 115)
      && received.some((packet) => packet.clientId === batchSellId && packet.code === 3)
      && received.some((packet) => packet.clientId === batchSellId && packet.code === 109),
    child, diagnostics, 'batch sell and live state updates');
    const batchSoldGold = gameProto.castle.CastleYieldMsg.decode(
      received.find((packet) => packet.clientId === batchSellId && packet.code === 109).body,
    );
    assert.equal(Number(batchSoldGold.goldTotalCount), 4650,
      'batch sale sums the shipped SellGold for each selected stack');
    const batchSaleDb = new DatabaseSync(databasePath, { readOnly: true });
    const batchSaleState = JSON.parse(batchSaleDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    batchSaleDb.close();
    assert.equal(batchSaleState.gold, 4650, 'batch sale Gold is persisted');
    assert.deepEqual(batchSaleState.inventory.filter((item) => Number(item.templateId) === 1011002)
      .map((item) => [Number(item.pos), Number(item.count), Number(item.bagType)]), [[11, 1, 1]],
    'all selected stack quantities are applied atomically');

    const invalidBatchSellId = send(8624, gameProto.item.ItemSellReqMsg, {
      selledItemInfos: [{ pos: 11, count: 2 }, { pos: 999, count: 1 }],
    });
    await waitFor(() => received.some((packet) => packet.clientId === invalidBatchSellId && packet.code === 115),
      child, diagnostics, 'invalid batch sale reconciliation');
    assert.equal(received.some((packet) => packet.clientId === invalidBatchSellId && packet.code === 3), false,
      'a rejected batch sale does not report a currency grant');
    const invalidSaleDb = new DatabaseSync(databasePath, { readOnly: true });
    const invalidSaleState = JSON.parse(invalidSaleDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const invalidSaleEvent = invalidSaleDb.prepare(
      "SELECT details_json FROM events WHERE name = 'bag-batch-sale-rejected' ORDER BY id DESC LIMIT 1",
    ).get();
    invalidSaleDb.close();
    assert.equal(invalidSaleState.gold, 4650);
    assert.equal(invalidSaleState.inventory.find((item) => Number(item.pos) === 11).count, 1,
      'a rejected batch sale leaves all stacks unchanged');
    assert.equal(JSON.parse(invalidSaleEvent.details_json).reason, 'invalid-count');

    const requests = [
      {
        name: 'mount avatar initialization baseline', code: 8530, type: null, payload: {}, responseCode: 4427,
        responseType: gameProto.campaign.MountAvatarMsg,
        check: (message) => {
          assert.deepEqual(message.avatarInfo, []);
          assert.equal(Number(message.soulScore), 0);
        },
      },
      {
        name: 'world boss state', code: 8271, type: null, payload: {}, responseCode: 4182,
        responseType: gameProto.campaign.WorldBossStateMsg,
        check: (message) => {
          assert.deepEqual(message.worldBossInfo.map((entry) => Number(entry.campaignId)),
            [5001, 5002, 5003, 5004]);
          assert.ok(message.worldBossInfo.every((entry) => [0, 1, 2].includes(Number(entry.state))));
        },
      },
      {
        name: 'market order action safely declined without a local order book',
        code: 8448, type: gameProto.market.MarketOrderReqMsg,
        payload: { op: 1, type: 1, templateId: 1011002, count: 1, point: 10, orderId: 'local-test-order' },
        assertUnchangedState: true,
        unavailableService: 'market-orderbook',
        responseCode: 4352, responseType: gameProto.market.MarketOrderRespMsg,
        check: (message) => {
          assert.equal(Number(message.op), 1);
          assert.equal(Number(message.type), 1);
          assert.equal(message.result, false);
          assert.deepEqual(message.orderMsg, []);
        },
      },
      {
        name: 'market current orders snapshot', code: 8450, type: gameProto.market.MarketInfoReqMsg,
        payload: { op: 2 }, responseCode: 4354,
        responseType: gameProto.market.MarketOrderListMsg,
        check: (message) => {
          assert.equal(Number(message.op), 2);
          assert.deepEqual(message.orderList, []);
          assert.equal(Number(message.freeUseMarkeOrderCount), 0);
        },
      },
      {
        name: 'market completed orders snapshot', code: 8450, type: gameProto.market.MarketInfoReqMsg,
        payload: { op: 3 }, responseCode: 4354,
        responseType: gameProto.market.MarketOrderListMsg,
        check: (message) => {
          assert.equal(Number(message.op), 3);
          assert.deepEqual(message.orderList, []);
        },
      },
      {
        name: 'market sell summary', code: 8450, type: gameProto.market.MarketInfoReqMsg,
        payload: { op: 4, templateId: 1011002 }, responseCode: 4356,
        responseType: gameProto.market.MarketItemSellInfoMsg,
        check: (message) => {
          assert.equal(Number(message.templateId), 1011002);
          assert.equal(Number(message.sellTotal), 0);
          assert.equal(Number(message.sellMinPrice), 0);
          assert.equal(Number(message.purchaseMaxPrice), 0);
        },
      },
      {
        name: 'market purchase summary', code: 8450, type: gameProto.market.MarketInfoReqMsg,
        payload: { op: 5, templateId: 1011002 }, responseCode: 4357,
        responseType: gameProto.market.MarketItemPurchaseInfoMsg,
        check: (message) => {
          assert.equal(Number(message.templateId), 1011002);
          assert.equal(Number(message.sellTotal), 0);
          assert.equal(Number(message.purchaseTotal), 0);
          assert.deepEqual(message.sellPriceList, []);
          assert.deepEqual(message.purchasePriceList, []);
        },
      },
      {
        name: 'market item list snapshot', code: 8450, type: gameProto.market.MarketInfoReqMsg,
        payload: { op: 1 }, responseCode: 4353,
        responseType: gameProto.market.MarketItemListMsg,
        check: (message) => assert.deepEqual(message.list, []),
      },
      {
        name: 'client leed initialization', code: 8322, type: gameProto.leed.ClientReqMsg,
        payload: { templateId: 1 }, responseCode: 4152,
        responseType: gameProto.leed.LeedUpdatedRspMsg,
        check: (message) => {
          assert.equal(message.state, 0);
          assert.equal(message.totalNum, 40,
            'the login packet adds its release points to previously saved daily devotion progress');
          assert.equal(message.weekActive, 0);
        },
      },
      {
        name: 'guild battle order list empty-state bootstrap', code: 8477, type: null,
        payload: {}, responseCode: 4379,
        responseType: gameProto.guildcampaign.GuildChallengeOrderListMsg,
        check: (message) => {
          assert.deepEqual(message.info, []);
          assert.deepEqual(message.challenge, []);
          assert.equal(message.guildName, '');
          assert.equal(Number(message.guildOrder), 0);
        },
      },
      {
        name: 'Sky Trial panel snapshot', code: 8636,
        type: gameProto.skytrial.SkyTrialRequestMsg,
        payload: { op: 1 }, responseCode: 4552,
        responseType: gameProto.skytrial.SkyTrialInfoMsg,
        check: (message) => {
          assert.ok(message.layerList.length > 0,
            'the panel includes release-backed Sky Trial layers');
          assert.ok(message.layerList.some((layer) => layer.portalList.length > 0),
            'the panel includes release-backed portals with local progression state');
        },
      },
      {
        name: 'Sky Trial event-shop bag snapshot', code: 8636,
        type: gameProto.skytrial.SkyTrialRequestMsg,
        payload: { op: 15 }, responseCode: 4896,
        responseType: gameProto.skytrial.SkyShopInfoMsg,
        check: (message) => assert.deepEqual(message.item, [],
          'no event-shop items exist before an event-shop settlement'),
      },
      {
        name: 'Sky Trial unavailable search keeps current panel state', code: 8636,
        type: gameProto.skytrial.SkyTrialRequestMsg,
        payload: { op: 2, portalId: 1 }, responseCode: 4552,
        responseType: gameProto.skytrial.SkyTrialInfoMsg,
        check: (message) => assert.ok(message.layerList.length > 0,
          'unsupported search returns the current panel without fabricating progress'),
      },
      {
        name: 'Sky Trial lottery player snapshot', code: 8559,
        type: gameProto.skytrial.SkyLotteryReqInfoMsg,
        payload: { op: 4, type: 0 }, responseCode: 4997,
        responseType: gameProto.skytrial.SkyLotteryPlayerInfoMsg,
        check: (message) => {
          assert.ok(Number(message.dropGroupId) > 0);
          assert.ok(Number(message.dropPoint) >= 0);
          assert.ok(Number(message.resetTime) >= 0);
          assert.ok(Array.isArray(message.hasDrop));
        },
      },
      {
        name: 'daily activity reward rejection without fabricated grant',
        code: 8235, type: gameProto.leed.LeedFinishedReqMsg,
        payload: { site: 3, kind: 1 }, responseCode: 4150,
        responseType: gameProto.leed.LeedFinishedRspMsg,
        check: (message) => {
          assert.equal(message.result, false);
          assert.equal(message.site, 3);
          assert.equal(message.leedProcess, 0);
        },
      },
      {
        name: 'daily activity summary refresh', code: 8236, type: null, payload: {}, responseCode: 4152,
        responseType: gameProto.leed.LeedUpdatedRspMsg,
        check: (message) => {
          assert.equal(message.state, 0);
          assert.equal(message.totalNum, 40,
            'summary refresh preserves both saved task progress and the daily login points');
          assert.equal(message.weekActive, 0);
          const loginProgress = message.leed.find((row) => Number(row.templateId) === 10);
          const energyProgress = message.leed.find((row) => Number(row.templateId) === 80);
          assert.ok(loginProgress, 'the native snapshot includes the daily login task');
          assert.equal(Number(loginProgress.currentCount), 1);
          assert.equal(loginProgress.isComplete, true);
          assert.ok(energyProgress, 'the native snapshot retains saved energy-task progress');
          assert.equal(Number(energyProgress.currentCount), 3);
          assert.equal(energyProgress.isComplete, true);
          assert.equal(Number(message.leedProcess), 0);
        },
      },
      {
        name: 'daily activity repeated refresh remains idempotent', code: 8236, type: null,
        payload: {}, responseCode: 4152, responseType: gameProto.leed.LeedUpdatedRspMsg,
        check: (message) => {
          const loginProgress = message.leed.find((row) => Number(row.templateId) === 10);
          assert.equal(Number(message.totalNum), 40);
          assert.equal(Number(loginProgress && loginProgress.currentCount), 1,
            'repeated refresh does not count the same daily login twice');
        },
      },
      {
        name: 'daily click counter snapshot', code: 8518, type: null, payload: {}, responseCode: 4412,
        responseType: gameProto.leed.ClickDatasRspMsg,
        check: (message) => assert.deepEqual(message.info, []),
      },
      {
        name: 'account binding state', code: 8347, type: null, payload: {}, responseCode: 4867,
        responseType: gameProto.player.UserIsBind,
        assertNoStateMutation: true,
        check: (message) => {
          assert.equal(message.isBind, 1);
          assert.equal(message.isReward, true);
        },
      },
      {
        name: 'account upgrade reward is not duplicated', code: 8348, type: null,
        payload: {}, responseCode: 4868,
        responseType: gameProto.player.UserBindReward,
        assertNoStateMutation: true,
        check: (message) => assert.equal(message.ret, -2),
      },
      {
        name: 'activity package status', code: 8586,
        type: gameProto.active.SumActiveGetPackageMsg,
        payload: { activeId: 'local-test-activity', packageId: '', type: 1, count: 1 },
        responseCode: 4476, responseType: gameProto.active.SumActiveDataMsg,
        check: (message) => {
          assert.ok(message.datas.length > 0,
            'status includes activities built from configured release packages');
          assert.equal(new Set(message.datas.map((entry) => entry.activeId)).size, message.datas.length,
            'each release activity has one distinct status row');
          const newServerLogin = message.datas.find((entry) => Number(entry.type) === 131);
          assert.ok(newServerLogin,
            'Open Server SevenLogin is served as its own release-backed activity row');
          assert.equal(Number(newServerLogin.state), 0,
            'the phased new-server login keeps its native open-server state');
          assert.ok(newServerLogin.packdata.length > 0);
          assert.ok(newServerLogin.packdata.every((pack) => [0, 1, 2].includes(Number(pack.status))),
            'future, claimable, and claimed phase packages use their native status values');
        },
      },
      {
        name: 'unconfigured activity package claim is rejected', code: 8586,
        type: gameProto.active.SumActiveGetPackageMsg,
        payload: { activeId: 'local-test-activity', packageId: 'local-test-package', type: 2, count: 1 },
        responseCode: 4496, responseType: gameProto.active.SumActiveActivateRespMsg,
        check: (message) => {
          assert.equal(message.activeId, 'local-test-activity');
          assert.equal(message.ret, 0);
        },
      },
      {
        name: 'legacy growth fund status', code: 8791, type: null, payload: {}, responseCode: 4706,
        responseType: gameProto.fund.GrowthFundDataInfoRsp,
        check: (message) => {
          assert.equal(message.fundMsg.length, 14);
          assert.ok(message.fundMsg.every((entry) => Number(entry.status) === 1));
          assert.equal(message.isPay, 1);
          assert.equal(message.recNum, 0);
        },
      },
      {
        name: 'all-change view', code: 8800, type: gameProto.simple.PropertyMsg,
        payload: { param1: 3 }, responseCode: 4720,
        responseType: gameProto.active.AllExchangeMsg,
        check: (message) => {
          assert.equal(message.isopen, false);
          assert.equal(message.boxAward.length, 0);
          assert.equal(message.serverAward.length, 0);
        },
      },
      {
        name: 'voice token', code: 8801, type: gameProto.voice.FetchTokenReq,
        payload: { userId: `local_${accountId}` }, responseCode: 4721,
        responseType: gameProto.voice.FetchTokenRsp,
        check: (message) => assert.equal(message.token, ''),
      },
      {
        name: 'dragon crystal mining opens the local Mithril Mine room',
        code: 9071, type: gameProto.dragoncrystal.DragonCrystalMineReq,
        payload: { op: 0, mineId: 0, flag: 0 }, responseCode: 807,
        responseType: gameProto.dragoncrystal.DragonCrystalRoomRes,
        check: (message) => {
          assert.equal(message.mineList.length, 60,
            'the single-realm local room serves all 60 Mithril mines');
          assert.equal(Number(message.roomId), 1);
        },
      },
      {
        name: 'season shop state', code: 9078, type: gameProto.gamebox.SeasonShopReq,
        payload: { op: 0, shopId: 0, buyCount: 0, freeId: 0 }, responseCode: 822,
        responseType: gameProto.gamebox.SeasonShopInfoRes,
        check: (message) => {
          assert.deepEqual(message.shopRecords, {});
          assert.ok(Object.keys(message.giftRecords).length > 0,
            'the season panel returns initialized counters for configured gift packages');
          assert.ok(Object.values(message.giftRecords).every((count) => Number(count) === 0),
            'the unclaimed season gift counters remain zero');
        },
      },
      {
        name: 'crisis collection status returns the native catalog without granting rewards',
        code: 9079, type: gameProto.crisis.CrisisCollectReq, payload: { op: 1, id: 0 },
        responseCode: 823, responseType: gameProto.crisis.CrisisCollectTotalInfo,
        check: (message) => {
          assert.ok(message.infos.length > 0,
            'the status list includes the full bundled collection catalog');
          const collectIds = message.infos.map((info) => Number(info.collectId));
          assert.ok(collectIds.every((id) => id > 0));
          assert.equal(new Set(collectIds).size, collectIds.length,
            'each configured collection has one native status row');
          assert.ok(message.infos.every((info) => info.status === 0 && info.hasActive === ''));
        },
      },
      {
        name: 'incomplete crisis collection claim is rejected without changing status',
        code: 9079, type: gameProto.crisis.CrisisCollectReq, payload: { op: 2, id: 1 },
        responseCode: 823, responseType: gameProto.crisis.CrisisCollectTotalInfo,
        check: (message) => assert.ok(message.infos.every((info) => info.status === 0)),
      },
      {
        name: 'map boss data', code: 9525, type: gameProto.army.MapBossQuestMsg,
        payload: { mapId: 5 }, responseCode: 4938,
        responseType: gameProto.army.MapBossMsg,
        check: (message) => {
          assert.ok(message.bosslist.length > 0,
            'the requested Wilds map includes release-backed boss positions');
          assert.ok(message.bosslist.every((boss) => boss.bossName && boss.uuid
            && Number(boss.state) === 1
            && Number.isFinite(Number(boss.posX)) && Number.isFinite(Number(boss.posY))));
          assert.equal(message.count1, 0);
        },
      },
      {
        name: 'map box pickup safely declines without reward state',
        code: 9526, type: gameProto.army.BoxMsg,
        payload: { boxId: 'audit-no-reward', mapId: 5 }, responseCode: 111,
        responseType: gameProto.chat.ChatChannelMsg,
        assertUnchangedState: true,
        unavailableService: 'map-box-pickup',
        check: (message) => assert.match(message.encodeMsg, /no reward was granted/i),
      },
      {
        name: 'map boss revival safely declines without resource use',
        code: 9526, type: gameProto.army.MapBossQuestMsg,
        payload: { mapId: 5, uuid: 'wilds-5-audit-boss' }, responseCode: 111,
        responseType: gameProto.chat.ChatChannelMsg,
        assertUnchangedState: true,
        unavailableService: 'map-boss-revival',
        check: (message) => assert.match(message.encodeMsg, /no item or currency was consumed/i),
      },
      {
        name: 'outer-city node data', code: 9588, type: gameProto.worldmap.MapPhysicAttackMsg,
        payload: { op: 1 }, responseCode: 436,
        responseType: gameProto.army.OutCityAllInfoMsg,
        check: (message) => {
          // Below the Wilds unlock grade (15) the all-info list serves only
          // the attackable cities (4 static + 2 bot cities) so the level-1
          // "attack a city" quests (100/411) can complete; mines, bosses
          // and mobs stay gated until grade 15.
          assert.equal(message.allInfo.length, 6);
          assert.ok(message.allInfo.every((entry) => Number(entry.type) === 1));
        },
      },
      {
        name: 'discount mall state', code: 9628, type: gameProto.active.DiscountMallRequestMsg,
        payload: { op: 1, param1: 0, param2: 0 }, responseCode: 389,
        responseType: gameProto.active.DiscountMallMsg,
        check: (message) => {
          assert.equal(message.items.length, 0);
          assert.equal(message.scores.length, 0);
        },
      },
      {
        name: 'friend recommendations', code: 15013, type: null, payload: {}, responseCode: 85,
        responseType: gameProto.friend.RecommendListMsg,
        check: (message) => {
          const recommendations = [...message.girlList, ...message.boyList];
          assert.ok(recommendations.some((friend) => Number(friend.playerId) === friendAccountId));
        },
      },
      {
        name: 'chat exchange state', code: 15029, type: gameProto.chat.ChatStateMsg,
        payload: { chatState: 7, replayStr: '' }, responseCode: 4232,
        responseType: gameProto.chat.ChatStateMsg,
        check: (message) => {
          assert.equal(message.userId, accountId);
          assert.equal(message.chatState, 7);
          assert.equal(message.result, 1);
        },
      },
      {
        name: 'friend request inbox', code: 15050, type: gameProto.friend.FriendAddedMsgAct,
        payload: { op: 2, reqId: '' }, responseCode: 4712,
        responseType: gameProto.friend.FriendAddMsgList,
        check: (message) => assert.equal(message.list.length, 0),
      },
    ];

    for (const request of requests) {
      let beforeState;
      if (request.assertUnchangedState || request.assertNoStateMutation) {
        const beforeDb = new DatabaseSync(databasePath, { readOnly: true });
        beforeState = JSON.parse(beforeDb.prepare(
          'SELECT game_state FROM accounts WHERE user_id = ?',
        ).get(accountId).game_state || '{}');
        beforeDb.close();
      }
      await requestAndDecode(request, request.responseCode, request.responseType, request.check);
      if (request.assertUnchangedState) {
        const afterDb = new DatabaseSync(databasePath, { readOnly: true });
        const afterState = JSON.parse(afterDb.prepare(
          'SELECT game_state FROM accounts WHERE user_id = ?',
        ).get(accountId).game_state || '{}');
        const ignored = afterDb.prepare(`SELECT details_json FROM events
          WHERE name = 'local-service-ignored'
          AND json_extract(details_json, '$.service') = ?
          ORDER BY id DESC LIMIT 1`).get(request.unavailableService);
        afterDb.close();
        assert.deepEqual(afterState, beforeState,
          `${request.name} does not consume items, currency, or progression`);
        assert.ok(ignored, `${request.name} records its specific unavailable service`);
      } else if (request.assertNoStateMutation) {
        const afterDb = new DatabaseSync(databasePath, { readOnly: true });
        const afterState = JSON.parse(afterDb.prepare(
          'SELECT game_state FROM accounts WHERE user_id = ?',
        ).get(accountId).game_state || '{}');
        afterDb.close();
        assert.deepEqual(afterState, beforeState,
          `${request.name} reports local credential status without changing character state`);
      }
    }

    const sendVicePassword = async (payload, expectedResult, label) => {
      const requestId = send(8806, gameProto.player.VicePasswordMsg, payload);
      await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 4696),
        child, diagnostics, `${label} secondary password response`);
      const response = gameProto.player.VicePasswordMsg.decode(received.find((packet) =>
        packet.clientId === requestId && packet.code === 4696).body);
      assert.equal(Number(response.opType), Number(payload.opType));
      assert.equal(Number(response.result), expectedResult);
      return requestId;
    };
    await sendVicePassword({ opType: 2, inputPass: '314159', newPass: '314159' }, 1, 'set');
    const vicePasswordDb = new DatabaseSync(databasePath, { readOnly: true });
    let vicePasswordState = JSON.parse(vicePasswordDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    vicePasswordDb.close();
    assert.match(vicePasswordState.vicePassword.salt, /^[0-9a-f]{32}$/);
    assert.match(vicePasswordState.vicePassword.digest, /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(vicePasswordState.vicePassword).includes('314159'), false,
      'the password is stored as a salted digest, never plaintext');
    await sendVicePassword({ opType: 1, inputPass: '314159' }, 1, 'correct check');
    await sendVicePassword({ opType: 1, inputPass: '314158' }, 0, 'incorrect check');
    const vicePasswordBeforeInvalidChange = JSON.parse(JSON.stringify(vicePasswordState.vicePassword));
    await sendVicePassword({
      opType: 3, prePass: '000000', inputPass: '271828', newPass: '271828',
    }, 0, 'invalid current-password change');
    await sendVicePassword({
      opType: 3, prePass: '314159', inputPass: '271828', newPass: '271828',
    }, 1, 'valid change');
    const vicePasswordAfterChangeDb = new DatabaseSync(databasePath, { readOnly: true });
    vicePasswordState = JSON.parse(vicePasswordAfterChangeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    vicePasswordAfterChangeDb.close();
    assert.notDeepEqual(vicePasswordState.vicePassword, vicePasswordBeforeInvalidChange,
      'the successful password change rotates the salted digest');
    await sendVicePassword({ opType: 1, inputPass: '314159' }, 0, 'old password after change');
    await sendVicePassword({ opType: 1, inputPass: '271828' }, 1, 'new password after change');
    const vicePasswordBeforeReset = JSON.parse(JSON.stringify(vicePasswordState.vicePassword));
    await sendVicePassword({ opType: 4 }, 0, 'unsupported paid reset');
    const vicePasswordAfterResetDb = new DatabaseSync(databasePath, { readOnly: true });
    const vicePasswordAfterResetState = JSON.parse(vicePasswordAfterResetDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const vicePasswordResetEvent = vicePasswordAfterResetDb.prepare(`SELECT details_json FROM events
      WHERE name = 'vice-password-operation-rejected'
      AND json_extract(details_json, '$.reason') = 'paid-password-reset-unavailable'
      ORDER BY id DESC LIMIT 1`).get();
    vicePasswordAfterResetDb.close();
    assert.deepEqual(vicePasswordAfterResetState.vicePassword, vicePasswordBeforeReset,
      'the unsupported paid reset does not clear or alter the password');
    assert.ok(vicePasswordResetEvent, 'the unavailable paid reset is recorded without password text');

    const tokenPurchaseBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const tokenPurchaseBefore = JSON.parse(tokenPurchaseBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    tokenPurchaseBeforeDb.close();
    const tokenPurchaseClientId = send(8806, gameProto.charge.ChargeOrderReq, {
      productId: 'local-test-product', count: 1, templateId: 2120001, activeType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === tokenPurchaseClientId
      && packet.code === 4710), child, diagnostics, 'external token purchase safe-decline response');
    const tokenPurchaseResponse = gameProto.charge.ChargeOrderRsp.decode(received.find((packet) =>
      packet.clientId === tokenPurchaseClientId && packet.code === 4710).body);
    assert.equal(Number(tokenPurchaseResponse.result), 0);
    assert.equal(tokenPurchaseResponse.orderId, '');
    assert.equal(tokenPurchaseResponse.productId, 'local-test-product');
    await waitFor(() => received.some((packet) => packet.clientId === tokenPurchaseClientId
      && packet.code === 111), child, diagnostics, 'external payment unavailable notice');
    const tokenPurchaseAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const tokenPurchaseAfter = JSON.parse(tokenPurchaseAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const tokenPurchaseEvent = tokenPurchaseAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored'
      AND json_extract(details_json, '$.service') = 'external-token-payment'
      ORDER BY id DESC LIMIT 1`).get();
    tokenPurchaseAfterDb.close();
    assert.deepEqual(tokenPurchaseAfter, tokenPurchaseBefore,
      'the unavailable external purchase does not create an order or change account state');
    assert.ok(tokenPurchaseEvent, 'the external purchase is recorded as unavailable');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'both 8806 aliases leave the game connection open');

    const unavailableServiceBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableServiceBefore = JSON.parse(unavailableServiceBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unavailableServiceBeforeDb.close();
    // C_REBATE_DATA (8574) is no longer an unavailable stub: the server
    // implements the Recharge Gift Pack and answers with the rebate panel
    // (4461 RebateInfoMsg) for an unknown/expired event id, so it is
    // asserted on its own instead of in the unavailable-services list.
    const rechargeRebateId = send(8574, gameProto.rebate.RebateOpMsg, {
      id: 'local-rebate', packageid: 'local-package', op: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === rechargeRebateId
      && packet.code === 4461), child, diagnostics, 'recharge rebate panel response');
    const rechargeRebate = gameProto.rebate.RebateInfoMsg.decode(received.find((packet) =>
      packet.clientId === rechargeRebateId && packet.code === 4461).body);
    assert.equal(String(rechargeRebate.id), '',
      'an unknown rebate event id returns the empty panel that clears the client view');
    assert.equal(socket.readyState, WebSocket.OPEN);
    const unavailableServiceRequests = [
      { name: 'phone SMS check', code: 8524, type: null, payload: {}, responseCode: 4420 },
      {
        name: 'questionnaire submission', code: 8534,
        type: gameProto.questionnarie.QuestionDataRspMsg,
        payload: { id: 33, isFirst: 1, infolist: [{ questId: 7, answer: 'private-test-answer' }] },
      },
      {
        name: 'trial skill purchase', code: 8582, type: gameProto.battle.TrialInfoMsg,
        payload: { skillId: 100, count: 1, param1: 0 },
      },
      { name: 'cross-server weekly score reward claim', code: 8590, type: null, payload: {} },
      ...[
        { op: 1, attackId: accountId, attackName: 'Private Space Map Probe', defenceId: accountId + 1 },
        { op: 4, attackId: accountId, attackName: 'Private Space Map Probe', defenceId: accountId + 1 },
        { op: 2, attackId: accountId + 1, attackName: 'Private Space Map Probe', defenceId: accountId },
        { op: 3, attackId: accountId + 1, attackName: 'Private Space Map Probe', defenceId: accountId },
        { op: 5, attackId: accountId + 1, attackName: 'Private Space Map Probe', defenceId: accountId },
        { op: 6, attackId: accountId + 1, attackName: 'Private Space Map Probe', defenceId: accountId },
      ].map((payload) => ({
        name: `Space Map PvP operation ${payload.op}`, code: 9547,
        type: gameProto.campaign.HangupAttackMsg, payload,
      })),
      { name: 'Share-for-Gift info', code: 9575, type: gameProto.share.ShareForGiftReq,
        payload: { op: 0 }, responseCode: 794, responseType: gameProto.share.ShareForGiftRsp },
      { name: 'Share-for-Gift share completion', code: 9575, type: gameProto.share.ShareForGiftReq,
        payload: { op: 1 }, responseCode: 794, responseType: gameProto.share.ShareForGiftRsp },
      { name: 'Share-for-Gift reward claim', code: 9575, type: gameProto.share.ShareForGiftReq,
        payload: { op: 2, taskId: 1001 }, responseCode: 794, responseType: gameProto.share.ShareForGiftRsp },
      { name: 'Share-for-Gift friend list', code: 9575, type: gameProto.share.ShareForGiftReq,
        payload: { op: 3 }, responseCode: 795, responseType: gameProto.share.ShareForGiftInviteePlayerRsp },
      { name: 'Snow Fight panel info', code: 9971, type: gameProto.campaign.CampaignReqMsg,
        payload: { paraInt1: 4 } },
      { name: 'Snow Fight match start', code: 9971, type: gameProto.campaign.CampaignReqMsg,
        payload: { paraInt1: 1 } },
      { name: 'Snow Fight matched-state action', code: 9971, type: gameProto.campaign.CampaignReqMsg,
        payload: { paraInt1: 3 } },
      { name: 'Snow Fight panel cleanup', code: 9971, type: gameProto.campaign.CampaignReqMsg,
        payload: { paraInt1: 0 }, silent: true },
    ];
    for (const request of unavailableServiceRequests) {
      const requestId = send(request.code, request.type, request.payload);
      if (request.responseCode === 4420) {
        await waitFor(() => received.some((packet) => packet.clientId === requestId
          && packet.code === request.responseCode), child, diagnostics, `${request.name} native status`);
        const status = gameProto.player.CheckSend.decode(received.find((packet) =>
          packet.clientId === requestId && packet.code === request.responseCode).body);
        assert.equal(Number(status.canSend), -1,
          'the local phone verification provider reports native not-sent status');
      } else if (request.responseCode) {
        await waitFor(() => received.some((packet) => packet.clientId === requestId
          && packet.code === request.responseCode), child, diagnostics, `${request.name} native response`);
        const response = request.responseType.decode(received.find((packet) =>
          packet.clientId === requestId && packet.code === request.responseCode).body);
        if (request.payload.op === 3) {
          assert.deepEqual(response.player, [], 'friend-list query receives an empty native list');
        } else {
          assert.deepEqual(response.tasks, [], 'task query receives an empty native task list');
          assert.equal(Number(response.count), 0);
          assert.equal(Number(response.op), Number(request.payload.op));
        }
      }
      if (request.silent) {
        await waitFor(async () => {
          const eventDb = new DatabaseSync(databasePath, { readOnly: true });
          const found = eventDb.prepare(`SELECT 1 FROM events WHERE name = 'local-service-ignored'
            AND json_extract(details_json, '$.code') = ?
            AND json_extract(details_json, '$.action') = ?
            AND json_extract(details_json, '$.silent') = 1 LIMIT 1`).get(request.code, request.payload.paraInt1);
          eventDb.close();
          return Boolean(found);
        }, child, diagnostics, `${request.name} silent cleanup event`);
      } else {
        await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 111),
        child, diagnostics, `${request.name} unavailable notice`);
        const notice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
          packet.clientId === requestId && packet.code === 111).body);
        assert.match(notice.encodeMsg, /unavailable|not connected|cannot send|not available/i);
      }
      const afterDb = new DatabaseSync(databasePath, { readOnly: true });
      const afterState = JSON.parse(afterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const ignored = afterDb.prepare(`SELECT details_json FROM events
        WHERE name = 'local-service-ignored'
          AND json_extract(details_json, '$.code') = ?
        ORDER BY id DESC LIMIT 1`).get(request.code);
      const unhandled = afterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled'
          AND json_extract(details_json, '$.code') = ? LIMIT 1`).get(request.code);
      const requestEvents = afterDb.prepare(`SELECT details_json FROM events
        WHERE json_extract(details_json, '$.code') = ?`).all(request.code);
      afterDb.close();
      assert.deepEqual(afterState, unavailableServiceBefore,
        `${request.name} does not alter account state`);
      assert.ok(ignored, `${request.name} records its specific unavailable request`);
      assert.notEqual(JSON.parse(ignored.details_json).reason, '',
        `${request.name} has an explicit local-service reason`);
      assert.equal(unhandled, undefined, `${request.name} has an explicit dispatcher path`);
      if (request.code === 9547) {
        const event = JSON.parse(ignored.details_json);
        assert.equal(Number(event.op), Number(request.payload.op),
          `${request.name} retains the operation needed to distinguish invite, accept, and reject`);
        assert.equal(Number(event.attackerNameLength), request.payload.attackName.length,
          `${request.name} records name length without retaining the name`);
        assert.equal(ignored.details_json.includes(request.payload.attackName), false,
          `${request.name} does not persist the attacker's name`);
      }
      if (request.code === 9575) {
        const event = JSON.parse(ignored.details_json);
        assert.equal(Number(event.op), Number(request.payload.op));
        assert.equal(Number(event.taskId), Number(request.payload.taskId) || 0);
        assert.equal(Number(event.responseCode), Number(request.responseCode));
      }
      if (request.code === 9971) {
        const event = JSON.parse(ignored.details_json);
        assert.equal(Number(event.action), Number(request.payload.paraInt1));
        assert.equal(Number(event.campaignId), Number(request.payload.paraInt2) || 0);
        assert.equal(Boolean(event.silent), Boolean(request.silent));
      }
      if (request.code === 8590) {
        assert.equal(received.some((packet) => packet.clientId === requestId && packet.code === 4482), false,
          'unavailable weekly rewards do not send the success result that clears the claim flag');
        assert.equal(JSON.parse(ignored.details_json).reason, 'cross-realm-score-claim-ledger-unavailable');
      }
      if (request.code === 8534) {
        assert.equal(requestEvents.some((event) => event.details_json.includes('private-test-answer')), false,
          'questionnaire answer text is never persisted in protocol or service events');
      }
    }
    assert.equal(socket.readyState, WebSocket.OPEN,
      'external-provider safe declines leave the game connection open');

    // Exercise every supported Sky Trial lottery operation against a ready
    // release milestone and the configured draw token. Exploration is a
    // separate unsupported request; this fixture isolates the lottery's own
    // claim, draw, and refresh settlement paths.
    const skyLotterySeedDb = new DatabaseSync(databasePath);
    const skyLotterySeedRow = skyLotterySeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId);
    const skyLotterySeedState = JSON.parse(skyLotterySeedRow.game_state || '{}');
    const skyLotteryOriginalFields = {
      balens: skyLotterySeedState.balens,
      gold: skyLotterySeedState.gold,
      boundBalens: skyLotterySeedState.boundBalens,
      inventory: JSON.parse(JSON.stringify(skyLotterySeedState.inventory || [])),
      skyTrialLottery: JSON.parse(JSON.stringify(skyLotterySeedState.skyTrialLottery || null)),
    };
    skyLotterySeedState.balens = 100;
    skyLotterySeedState.skyTrialLottery = {
      dropGroupId: 1001, dropPoint: 100, hasDropPoint: 0, resetTime: 0, hasDrop: {},
    };
    skyLotterySeedState.inventory = Array.isArray(skyLotterySeedState.inventory)
      ? skyLotterySeedState.inventory : [];
    const usedSkyTokenPositions = new Set(skyLotterySeedState.inventory
      .filter((entry) => Number(entry.bagType ?? 1) === 1 && Number(entry.objectId || 0) === 0)
      .map((entry) => Number(entry.pos)));
    let skyTokenPosition = 0;
    while (usedSkyTokenPositions.has(skyTokenPosition)) skyTokenPosition += 1;
    skyLotterySeedState.inventory.push({
      templateId: 2125152, count: 20, bagType: 1, objectId: 0, pos: skyTokenPosition,
    });
    skyLotterySeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(skyLotterySeedState), accountId);
    skyLotterySeedDb.close();
    const skyLotteryState = () => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return JSON.parse(stateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
          .get(accountId).game_state || '{}');
      } finally {
        stateDb.close();
      }
    };
    const skyTokenCount = (state) => (state.inventory || [])
      .filter((entry) => Number(entry.templateId) === 2125152)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const skyLotteryRequest = async (payload, label) => {
      const clientId = send(8559, gameProto.skytrial.SkyLotteryReqInfoMsg, payload);
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 4997),
        child, diagnostics, label);
      return clientId;
    };
    const milestoneClientId = await skyLotteryRequest({ op: 2 }, 'Sky Trial lottery milestone claim');
    await waitFor(() => received.some((packet) => packet.clientId === milestoneClientId
      && packet.code === 4998), child, diagnostics, 'Sky Trial milestone reward delivery');
    const milestoneItems = gameProto.skytrial.SkyLotteryItemsInfoMsg.decode(
      received.find((packet) => packet.clientId === milestoneClientId && packet.code === 4998).body,
    );
    assert.ok(milestoneItems.items.some((item) => Number(item.itemId) === 2125152
      && Number(item.count) === 5));
    assert.equal(skyLotteryState().skyTrialLottery.hasDropPoint, 100);
    assert.equal(skyTokenCount(skyLotteryState()), 25);

    const duplicateMilestoneClientId = await skyLotteryRequest({ op: 2 },
      'Sky Trial duplicate milestone rejection');
    assert.equal(received.some((packet) => packet.clientId === duplicateMilestoneClientId
      && packet.code === 4998), false);
    assert.equal(skyTokenCount(skyLotteryState()), 25,
      'a duplicate milestone request does not deliver another reward');

    let skyDrawnTokenCount = 0;
    for (const [type, drawCount] of [[0, 1], [1, 10]]) {
      const drawClientId = send(8559, gameProto.skytrial.SkyLotteryReqInfoMsg, { op: 1, type });
      await waitFor(() => received.some((packet) => packet.clientId === drawClientId && packet.code === 4998),
        child, diagnostics, `Sky Trial lottery ${drawCount}-draw reward delivery`);
      const drawItems = gameProto.skytrial.SkyLotteryItemsInfoMsg.decode(
        received.find((packet) => packet.clientId === drawClientId && packet.code === 4998).body,
      );
      assert.ok(drawItems.items.length > 0);
      skyDrawnTokenCount += drawCount;
      assert.equal(skyTokenCount(skyLotteryState()), 25 - skyDrawnTokenCount,
        `the ${drawCount}-draw consumes the configured number of lottery tokens`);
    }
    const afterSkyDraws = skyLotteryState();
    assert.equal(afterSkyDraws.skyTrialLottery.dropPoint, 100);
    assert.equal(Object.values(afterSkyDraws.skyTrialLottery.hasDrop).reduce((sum, count) => sum + count, 0), 11);

    const freeSkyRefreshId = await skyLotteryRequest({ op: 3, type: 0 },
      'Sky Trial free lottery refresh');
    assert.deepEqual(skyLotteryState().skyTrialLottery.hasDrop, {});
    assert.equal(skyLotteryState().balens, 100);
    assert.ok(skyLotteryState().skyTrialLottery.resetTime > 0);
    const paidSkyRefreshId = await skyLotteryRequest({ op: 3, type: 1 },
      'Sky Trial paid lottery refresh');
    assert.deepEqual(skyLotteryState().skyTrialLottery.hasDrop, {});
    assert.equal(skyLotteryState().balens, 55,
      'the paid refresh charges the release-configured 45 Balens once');
    assert.ok(received.some((packet) => packet.clientId === freeSkyRefreshId && packet.code === 4997));
    assert.ok(received.some((packet) => packet.clientId === paidSkyRefreshId && packet.code === 4997));
    const skyLotteryRestoreDb = new DatabaseSync(databasePath);
    const skyLotteryRestoreRow = skyLotteryRestoreDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId);
    const skyLotteryRestoreState = JSON.parse(skyLotteryRestoreRow.game_state || '{}');
    skyLotteryRestoreState.balens = skyLotteryOriginalFields.balens;
    skyLotteryRestoreState.gold = skyLotteryOriginalFields.gold;
    skyLotteryRestoreState.boundBalens = skyLotteryOriginalFields.boundBalens;
    skyLotteryRestoreState.inventory = skyLotteryOriginalFields.inventory;
    if (skyLotteryOriginalFields.skyTrialLottery === null) delete skyLotteryRestoreState.skyTrialLottery;
    else skyLotteryRestoreState.skyTrialLottery = skyLotteryOriginalFields.skyTrialLottery;
    skyLotteryRestoreDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(skyLotteryRestoreState), accountId);
    skyLotteryRestoreDb.close();

    const passwordTestRoom = await requestAndDecode({
      name: 'local room for password operations', code: 5023, type: gameProto.room.RoomReqMsg,
      payload: { capacity: 1, roomType: 0, password: '' },
    }, 12, gameProto.room.RoomMsg, (message) => assert.ok(Number(message.roomId) > 0));
    const formationSnapshotId = send(8278, null);
    await waitFor(() => received.some((packet) => packet.clientId === formationSnapshotId && packet.code === 4186),
      child, diagnostics, 'local campaign room formation snapshot');
    const formationSnapshot = gameProto.army.ArmyFightPosEditListMsg.decode(
      received.find((packet) => packet.clientId === formationSnapshotId && packet.code === 4186).body,
    );
    assert.equal(Number(formationSnapshot.armyFightPos[0].heroPos), 5);
    const formationEditId = send(8277, gameProto.army.ArmyFightPosEditListMsg, {
      armyFightPos: [{ userId: accountId, heroPos: 2 }], serverName: 'Eternal Legends',
    });
    await waitFor(() => received.some((packet) => packet.clientId === formationEditId && packet.code === 4186),
      child, diagnostics, 'local campaign room formation update');
    const formationEdited = gameProto.army.ArmyFightPosEditListMsg.decode(
      received.find((packet) => packet.clientId === formationEditId && packet.code === 4186).body,
    );
    assert.equal(Number(formationEdited.armyFightPos[0].heroPos), 2);
    const formationPersistedDb = new DatabaseSync(databasePath, { readOnly: true });
    const formationPersisted = JSON.parse(formationPersistedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    formationPersistedDb.close();
    assert.equal(Number(formationPersisted.campaignRoomHeroPos), 2);
    const invalidFormationId = send(8277, gameProto.army.ArmyFightPosEditListMsg, {
      armyFightPos: [{ userId: accountId, heroPos: 4 }], serverName: 'Eternal Legends',
    });
    await waitFor(() => received.some((packet) => packet.clientId === invalidFormationId && packet.code === 4186),
      child, diagnostics, 'illegal campaign room formation update rejection');
    const invalidFormation = gameProto.army.ArmyFightPosEditListMsg.decode(
      received.find((packet) => packet.clientId === invalidFormationId && packet.code === 4186).body,
    );
    assert.equal(Number(invalidFormation.armyFightPos[0].heroPos), 2,
      'invalid formation slots preserve the last valid value');
    const restoreFormationId = send(8277, gameProto.army.ArmyFightPosEditListMsg, {
      armyFightPos: [{ userId: accountId, heroPos: 5 }], serverName: 'Eternal Legends',
    });
    await waitFor(() => received.some((packet) => packet.clientId === restoreFormationId && packet.code === 4186),
      child, diagnostics, 'restore the center slot after formation checks');
    const setRoomPasswordId = send(8344, gameProto.room.RoomEditMsg, {
      roomId: passwordTestRoom.roomId, roomPwd: 'audit-lock',
    });
    await waitFor(() => received.some((packet) => packet.clientId === setRoomPasswordId && packet.code === 32)
      && received.some((packet) => packet.clientId === setRoomPasswordId && packet.code === 4270),
    child, diagnostics, 'local room password set response');
    const setPasswordResponse = gameProto.room.EditRoomRspMsg.decode(
      received.find((packet) => packet.clientId === setRoomPasswordId && packet.code === 32).body,
    );
    const setPasswordRoom = gameProto.room.RoomMsg.decode(
      received.find((packet) => packet.clientId === setRoomPasswordId && packet.code === 4270).body,
    );
    assert.equal(setPasswordResponse.passWord, 'audit-lock');
    assert.equal(setPasswordRoom.isSetPassword, true);

    const lockedRoomList = await requestAndDecode({
      name: 'locked local room list', code: 5026, type: gameProto.room.RoomReqMsg,
      payload: { roomType: 0, nameKey: String(passwordTestRoom.campaignId || 9000) },
    }, 13, gameProto.room.RoomListRspMsg, (message) => {
      const row = message.room.find((entry) => Number(entry.roomId) === Number(passwordTestRoom.roomId));
      assert.ok(row);
      assert.equal(row.isSetPassword, true);
    });
    assert.ok(lockedRoomList.room.length > 0);

    const clearRoomPasswordId = send(8344, gameProto.room.RoomEditMsg, {
      roomId: passwordTestRoom.roomId, roomPwd: '',
    });
    await waitFor(() => received.some((packet) => packet.clientId === clearRoomPasswordId && packet.code === 32)
      && received.some((packet) => packet.clientId === clearRoomPasswordId && packet.code === 4270),
    child, diagnostics, 'local room password clear response');
    const clearPasswordResponse = gameProto.room.EditRoomRspMsg.decode(
      received.find((packet) => packet.clientId === clearRoomPasswordId && packet.code === 32).body,
    );
    const clearPasswordRoom = gameProto.room.RoomMsg.decode(
      received.find((packet) => packet.clientId === clearRoomPasswordId && packet.code === 4270).body,
    );
    assert.equal(clearPasswordResponse.passWord, '');
    assert.equal(clearPasswordRoom.isSetPassword, false);

    const passwordEventsDb = new DatabaseSync(databasePath, { readOnly: true });
    const passwordEvents = passwordEventsDb.prepare(`SELECT details_json FROM events
      WHERE name = 'campaign-room-password-updated' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json || '{}'));
    passwordEventsDb.close();
    assert.ok(passwordEvents.some((event) => Number(event.roomId) === Number(passwordTestRoom.roomId)
      && event.passwordEnabled === true && event.passwordLength === 10));
    assert.ok(passwordEvents.some((event) => Number(event.roomId) === Number(passwordTestRoom.roomId)
      && event.passwordEnabled === false && event.passwordLength === 0));
    assert.ok(passwordEvents.every((event) => !Object.hasOwn(event, 'password')),
      'room-password telemetry stores no password contents');

    const quickInviteBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const quickInviteBeforeState = JSON.parse(quickInviteBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    quickInviteBeforeDb.close();
    const friendChatStart = friendReceived.length;
    const quickInviteClientId = send(8353, gameProto.campaign.CaptainSpeakMsg, {
      cmapaignName: 'Local Dungeon', roomId: 12345, isLock: 0, type: 0,
      inviteContent: ['Join my room'],
    });
    await waitFor(() => received.some((packet) => packet.clientId === quickInviteClientId
      && packet.code === 83)
      && friendReceived.slice(friendChatStart).some((packet) => packet.clientId === 0
        && packet.code === 83), child, diagnostics, 'local Quick Invite broadcast');
    const senderQuickInvite = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === quickInviteClientId && packet.code === 83).body,
    );
    const recipientQuickInvite = gameProto.chat.ChatChannelMsg.decode(
      friendReceived.slice(friendChatStart).find((packet) => packet.clientId === 0 && packet.code === 83).body,
    );
    assert.equal(Number(senderQuickInvite.channel), 10);
    assert.equal(senderQuickInvite.encodeMsg, 'Join my room');
    assert.equal(recipientQuickInvite.encodeMsg, 'Join my room');
    assert.equal(recipientQuickInvite.name, 'ObservedRequestProbe');
    const quickInviteDb = new DatabaseSync(databasePath, { readOnly: true });
    const quickInviteState = JSON.parse(quickInviteDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const quickInviteEvents = quickInviteDb.prepare(`SELECT details_json FROM events
      WHERE name = 'bugle-chat-sent' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json || '{}'));
    quickInviteDb.close();
    assert.equal(quickInviteState.smallBugleFree.used, 1,
      'the valid Quick Invite consumes exactly one daily free send');
    assert.ok(quickInviteEvents.some((event) => event.source === 'captain-quick-invite'
      && event.messageLength === 'Join my room'.length));
    const quickInviteRestoreDb = new DatabaseSync(databasePath);
    const quickInviteRestoreRow = quickInviteRestoreDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId);
    const quickInviteRestoreState = JSON.parse(quickInviteRestoreRow.game_state || '{}');
    if (quickInviteBeforeState.smallBugleFree === undefined) delete quickInviteRestoreState.smallBugleFree;
    else quickInviteRestoreState.smallBugleFree = quickInviteBeforeState.smallBugleFree;
    quickInviteRestoreDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(quickInviteRestoreState), accountId);
    quickInviteRestoreDb.close();

    // Crisis Collection set 2 is a release-backed two-mount set and set 6 is
    // a release-backed clothing set. Seed both ownership sources in this
    // isolated fixture so request 9079 exercises mount, Fashion Book, and
    // claimed-set milestone progress as well as the incomplete-claim path.
    const crisisSeedDb = new DatabaseSync(databasePath);
    const crisisSeedAccount = crisisSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    const crisisSeedState = JSON.parse(crisisSeedAccount.game_state);
    if (!Array.isArray(crisisSeedState.mountAvatars)) crisisSeedState.mountAvatars = [];
    const seededMountIds = new Set((crisisSeedState.mountAvatars || [])
      .map((entry) => Number(entry && entry.mountTempId)));
    for (const mountTempId of [8321, 8199]) {
      if (!seededMountIds.has(mountTempId)) crisisSeedState.mountAvatars.push({ mountTempId });
    }
    crisisSeedState.unlockedFashionIds = [...new Set([
      ...(crisisSeedState.unlockedFashionIds || []).map(Number),
      1098257, 1128257, 1108257, 1118257,
    ])];
    const crisisRewardCount = (gameState, templateId) => (gameState.inventory || [])
      .filter((entry) => Number(entry.templateId) === templateId)
      .reduce((sum, entry) => sum + (Number(entry.count) || 0), 0);
    const crisisInitialRewardCounts = new Map([2126840, 2030102]
      .map((templateId) => [templateId, crisisRewardCount(crisisSeedState, templateId)]));
    const crisisInitialBalens = Number(crisisSeedState.balens) || 0;
    crisisSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(crisisSeedState), accountId);
    crisisSeedDb.close();

    const crisisClaimClientId = send(9079, gameProto.crisis.CrisisCollectReq, { op: 2, id: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === crisisClaimClientId && packet.code === 823)
      && received.some((packet) => packet.clientId === crisisClaimClientId && packet.code === 115),
    child, diagnostics, 'eligible crisis collection reward and native status refresh');
    let crisisClaimInfo = gameProto.crisis.CrisisCollectTotalInfo.decode(
      received.find((packet) => packet.clientId === crisisClaimClientId && packet.code === 823).body,
    );
    assert.equal(Number(crisisClaimInfo.infos.find((entry) => Number(entry.collectId) === 2).status), 2,
      'the eligible mount set becomes claimed');

    const crisisFashionClaimClientId = send(9079, gameProto.crisis.CrisisCollectReq, { op: 2, id: 6 });
    await waitFor(() => received.some((packet) => packet.clientId === crisisFashionClaimClientId && packet.code === 823)
      && received.some((packet) => packet.clientId === crisisFashionClaimClientId && packet.code === 115),
    child, diagnostics, 'eligible Fashion Book collection claim');
    crisisClaimInfo = gameProto.crisis.CrisisCollectTotalInfo.decode(
      received.find((packet) => packet.clientId === crisisFashionClaimClientId && packet.code === 823).body,
    );
    assert.equal(Number(crisisClaimInfo.infos.find((entry) => Number(entry.collectId) === 6).status), 2,
      'the eligible clothing set becomes claimed');
    assert.equal(Number(crisisClaimInfo.infos.find((entry) => Number(entry.collectId) === 10).status), 1,
      'the milestone becomes claimable after two clothing/mount set claims');

    const crisisMilestoneClaimClientId = send(9079, gameProto.crisis.CrisisCollectReq, { op: 2, id: 10 });
    await waitFor(() => received.some((packet) => packet.clientId === crisisMilestoneClaimClientId && packet.code === 823)
      && received.some((packet) => packet.clientId === crisisMilestoneClaimClientId && packet.code === 3),
    child, diagnostics, 'eligible crisis milestone Balens and item reward');
    crisisClaimInfo = gameProto.crisis.CrisisCollectTotalInfo.decode(
      received.find((packet) => packet.clientId === crisisMilestoneClaimClientId && packet.code === 823).body,
    );
    assert.equal(Number(crisisClaimInfo.infos.find((entry) => Number(entry.collectId) === 10).status), 2,
      'the eligible milestone becomes claimed');

    const crisisClaimedDb = new DatabaseSync(databasePath, { readOnly: true });
    const crisisClaimedState = JSON.parse(crisisClaimedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    crisisClaimedDb.close();
    assert.deepEqual(crisisClaimedState.crisisCollectionClaimedIds, [2, 6, 10]);
    for (const [templateId, expectedIncrease] of [[2126840, 3], [2030102, 150]]) {
      assert.equal(crisisRewardCount(crisisClaimedState, templateId),
        crisisInitialRewardCounts.get(templateId) + expectedIncrease,
      `mount and clothing collection rewards include item ${templateId}`);
    }
    assert.equal(Number(crisisClaimedState.balens), crisisInitialBalens + 1000,
      'the collection milestone -400 pseudo-item is credited as Balens');
    assert.equal(crisisRewardCount(crisisClaimedState, 2131181), 10,
      'the collection milestone grants its configured item reward');

    const crisisDuplicateClientId = send(9079, gameProto.crisis.CrisisCollectReq, { op: 2, id: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === crisisDuplicateClientId && packet.code === 823)
      && received.some((packet) => packet.clientId === crisisDuplicateClientId && packet.code === 111),
    child, diagnostics, 'duplicate crisis collection claim rejection');
    const crisisDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const crisisDuplicateState = JSON.parse(crisisDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    crisisDuplicateDb.close();
    assert.deepEqual(crisisDuplicateState.crisisCollectionClaimedIds, [2, 6, 10]);
    for (const [templateId, expectedIncrease] of [[2126840, 3], [2030102, 150]]) {
      assert.equal(crisisRewardCount(crisisDuplicateState, templateId),
        crisisInitialRewardCounts.get(templateId) + expectedIncrease,
      `duplicate collection claim does not grant item ${templateId} again`);
    }

    // Keep the later unrelated payment checks on their original fixture
    // balance; the milestone reward and persistence were asserted above.
    const crisisCleanupDb = new DatabaseSync(databasePath);
    const crisisCleanupState = JSON.parse(crisisCleanupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    crisisCleanupState.balens = crisisInitialBalens;
    if (crisisCleanupState.point !== undefined) crisisCleanupState.point = crisisInitialBalens;
    crisisCleanupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(crisisCleanupState), accountId);
    crisisCleanupDb.close();

    const elementShineClientId = send(9645, gameProto.cccactive.StarMoonRemainsReqInfo, {
      op: 1, type: 0, count: 0,
    }, 151);
    const elementShineCodes = [4986, 4988, 4990, 4989];
    await waitFor(() => elementShineCodes.every((code) => received.some((packet) =>
      packet.clientId === elementShineClientId && packet.code === code)),
    child, diagnostics, 'Element Shine native empty-state bootstrap');
    for (const [code, responseType] of [
      [4986, gameProto.cccactive.StarMoonRemainsTotalTempInfo],
      [4988, gameProto.cccactive.StarMoonRemainsPlayerInfo],
      [4990, gameProto.cccactive.StarMoonRemainsShopInfos],
      [4989, gameProto.cccactive.StarMoonRemainsLotteryRecordInfos],
    ]) {
      const responsePacket = received.find((packet) =>
        packet.clientId === elementShineClientId && packet.code === code);
      assert.equal(Number(responseType.decode(responsePacket.body).activeType), 151,
        `Element Shine response ${code} retains its route-specific activeType`);
    }

    // The release helper can send C_LEED_ADD, but this build has no active UI
    // caller. Confirm the local server consumes it and records the unavailable
    // counter source without changing the character's activity progress.
    const leedAddClientId = send(8234, gameProto.leed.AddClickDataReqMsg, { keys: 'farm_help' });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.service === 'daily-activity-click-counter'
        && event.keys === 'farm_help');
    }, child, diagnostics, 'one-way daily activity counter request handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `one-way daily activity request ${leedAddClientId} leaves the game session connected`);

    const localWarfieldBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const localWarfieldBefore = JSON.parse(localWarfieldBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    localWarfieldBeforeDb.close();
    const localWarfieldId = send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
    await waitFor(() => received.some((packet) => packet.clientId === localWarfieldId
      && packet.code === 157), child, diagnostics, 'local Warfield battle preparation');
    const localWarfieldPrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) =>
      packet.clientId === localWarfieldId && packet.code === 157).body);
    assert.ok(localWarfieldPrepare.battleId, 'the local Warfield battle has an id');
    assert.ok(localWarfieldPrepare.heros.some((hero) => Number(hero.side) === 2),
      'the local Warfield battle includes the bot opponent hero');
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'warfield-started'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => Number(event.userId) === Number(accountId)
        && Number(event.battlefieldId) === 4001);
    }, child, diagnostics, 'local Warfield started event');
    const localWarfieldAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const localWarfieldAfter = JSON.parse(localWarfieldAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const localWarfieldUnhandled = Number(localWarfieldAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8332`).get().count);
    localWarfieldAfterDb.close();
    assert.equal(Number(localWarfieldAfter.warfield && localWarfieldAfter.warfield.attemptsUsed), 1,
      'entering the local Warfield consumes the daily attempt');
    assert.equal(received.filter((packet) => packet.clientId === localWarfieldId
      && packet.code === 111).length, 0,
    'entering the local Warfield sends no unavailable-service notice');
    assert.equal(localWarfieldUnhandled, 0, 'the request is explicitly routed, not unhandled');
    const localWarfieldLoadId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: localWarfieldPrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === localWarfieldLoadId
      && packet.code === 156), child, diagnostics, 'local Warfield battle load completion');
    send(10508, gameProto.battle.BattleReqMsg, {
      battleId: localWarfieldPrepare.battleId, otherObj: 0,
    });
    const localWarfieldReportMatches = (packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(localWarfieldPrepare.battleId);
    await waitFor(() => received.some(localWarfieldReportMatches), child, diagnostics,
      'local Warfield fast-forward settlement', 15000);
    const localWarfieldReport = gameProto.battle.BattleReportMsg.decode(
      received.find(localWarfieldReportMatches).body,
    );
    assert.ok([1, 2].includes(Number(localWarfieldReport.battleResult)),
      'the local Warfield battle settles with a win or a loss');
    const localWarfieldFinishDb = new DatabaseSync(databasePath, { readOnly: true });
    const localWarfieldFinish = JSON.parse(localWarfieldFinishDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    localWarfieldFinishDb.close();
    // The events table is capped (retention pruning) and a single read can
    // race the WAL visibility of the just-written row, so poll for the
    // settlement event the same way the started event is awaited above.
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'warfield-finished'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => Number(event.userId) === Number(accountId)
        && Number(event.result) === Number(localWarfieldReport.battleResult));
    }, child, diagnostics, 'local Warfield finished event');
    assert.equal(Number(localWarfieldFinish.warfield && localWarfieldFinish.warfield.wins)
      + Number(localWarfieldFinish.warfield && localWarfieldFinish.warfield.losses), 1,
    'the local Warfield settlement records one finished battle');
    assert.ok(Number(localWarfieldFinish.warfield && localWarfieldFinish.warfield.honor) > 0,
      'the local Warfield settlement grants honor');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the local Warfield battle keeps the game socket open');

    const unavailableWarOrderId = send(8337, null);
    await waitFor(() => received.some((packet) => packet.clientId === unavailableWarOrderId
      && packet.code === 4255), child, diagnostics, 'native empty Warfield report list');
    const unavailableWarOrderList = gameProto.campaign.WarReportListMsg.decode(received.find((packet) =>
      packet.clientId === unavailableWarOrderId && packet.code === 4255).body);
    assert.deepEqual(unavailableWarOrderList.info, [],
      'the local realm returns the expected empty report snapshot without shared Warfield data');
    await waitFor(() => received.some((packet) => packet.clientId === unavailableWarOrderId
      && packet.code === 111), child, diagnostics, 'Warfield report unavailable notice');
    const unavailableWarOrderAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableWarOrderAfter = JSON.parse(unavailableWarOrderAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const unavailableWarOrderEvent = unavailableWarOrderAfterDb.prepare(`SELECT details_json
      FROM events WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8337
      ORDER BY rowid DESC LIMIT 1`).get();
    const unavailableWarOrderUnhandled = Number(unavailableWarOrderAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8337`).get().count);
    unavailableWarOrderAfterDb.close();
    assert.deepEqual(unavailableWarOrderAfter, localWarfieldFinish,
      'the unavailable shared Warfield report list leaves character state unchanged');
    assert.equal(JSON.parse(unavailableWarOrderEvent.details_json).reason,
      'shared-warfield-report-list-unavailable');
    assert.equal(unavailableWarOrderUnhandled, 0, 'Warfield reports have an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Warfield report fallback keeps the game socket open');

    const unavailableWarMaxHpId = send(8338, null);
    await waitFor(() => received.some((packet) => packet.clientId === unavailableWarMaxHpId
      && packet.code === 111), child, diagnostics, 'Warfield max-HP unavailable notice');
    const unavailableWarMaxHpNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === unavailableWarMaxHpId && packet.code === 111).body);
    assert.match(unavailableWarMaxHpNotice.encodeMsg, /max HP cannot be changed/i);
    const unavailableWarMaxHpDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableWarMaxHpAfter = JSON.parse(unavailableWarMaxHpDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const unavailableWarMaxHpEvent = unavailableWarMaxHpDb.prepare(`SELECT details_json
      FROM events WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8338
      ORDER BY rowid DESC LIMIT 1`).get();
    const unavailableWarMaxHpUnhandled = Number(unavailableWarMaxHpDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8338`).get().count);
    unavailableWarMaxHpDb.close();
    assert.deepEqual(unavailableWarMaxHpAfter, unavailableWarOrderAfter,
      'the unavailable shared Warfield max-HP operation leaves character state unchanged');
    assert.equal(JSON.parse(unavailableWarMaxHpEvent.details_json).reason,
      'shared-warfield-max-hp-state-unavailable');
    assert.equal(unavailableWarMaxHpUnhandled, 0, 'Warfield max-HP has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Warfield max-HP fallback keeps the game socket open');
    assert.equal(received.some((packet) => packet.clientId === unavailableWarMaxHpId
      && packet.code !== 111), false, 'the empty-body request has no native success response');

    const sharedWarRequestBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const sharedWarRequestBefore = JSON.parse(sharedWarRequestBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    sharedWarRequestBeforeDb.close();
    const sharedWarRequestCases = [
      { code: 25097, type: gameProto.simple.DetailReqMsg,
        payload: { userId: friendAccountId, otherId: friendAccountId },
        reason: 'shared-warfield-user-profile-service-unavailable' },
      { code: 25152, type: gameProto.room.RoomReqMsg, payload: {},
        reason: 'shared-warfield-votekill-service-unavailable' },
      { code: 25156, type: gameProto.room.RoomReqMsg, payload: {},
        reason: 'cross-realm-multicampaign-matchmaking-unavailable' },
      { code: 25157, type: gameProto.simple.PropertyMsg, payload: { param1: 1 },
        reason: 'cross-realm-multicampaign-room-service-unavailable' },
      { code: 25159, type: gameProto.room.RoomReqMsg, payload: {},
        reason: 'cross-realm-campaign-formation-service-unavailable' },
      { code: 25160, type: gameProto.army.ArmyFightPosEditMsg, payload: {},
        reason: 'cross-realm-campaign-formation-service-unavailable' },
      { code: 25160, type: gameProto.army.ArmyFightPosEditListMsg, payload: {},
        reason: 'cross-realm-campaign-formation-service-unavailable' },
    ];
    const sharedWarRequestIds = [];
    for (const testCase of sharedWarRequestCases) {
      const requestId = send(testCase.code, testCase.type, testCase.payload);
      sharedWarRequestIds.push(requestId);
      await waitFor(async () => {
        const eventDb = new DatabaseSync(databasePath, { readOnly: true });
        const row = eventDb.prepare(`SELECT details_json FROM events
          WHERE name = 'local-service-ignored'
            AND json_extract(details_json, '$.code') = ? ORDER BY id DESC LIMIT 1`)
          .get(testCase.code);
        eventDb.close();
        return Boolean(row && JSON.parse(row.details_json).reason === testCase.reason);
      }, child, diagnostics, `shared feature unavailable fallback ${testCase.code}`);
      await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 111),
        child, diagnostics, `visible local-unavailable notice ${testCase.code}`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === requestId && packet.code === 111).body).encodeMsg,
      /not available in the local realm/i);
    }
    const sharedWarRequestAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const sharedWarRequestAfter = JSON.parse(sharedWarRequestAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const sharedWarRequestUnhandled = Number(sharedWarRequestAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled'
        AND json_extract(details_json, '$.code') IN (25097,25152,25156,25157,25159,25160)`).get().count);
    sharedWarRequestAfterDb.close();
    assert.deepEqual(sharedWarRequestAfter, sharedWarRequestBefore,
      'unavailable shared Warfield and formation services do not mutate character state');
    assert.equal(sharedWarRequestUnhandled, 0, 'all shared-service candidates have explicit routes');
    assert.equal(socket.readyState, WebSocket.OPEN, 'shared-service fallbacks keep the game socket open');
    assert.equal(sharedWarRequestIds.length, 7, 'both 25160 request protobuf variants are covered');

    const activeVehicleRequestBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const activeVehicleRequestBefore = JSON.parse(activeVehicleRequestBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    activeVehicleRequestBeforeDb.close();
    const activeVehicleRequestCases = [
      { code: 25216, type: gameProto.vehicle.VehicleAttackReqMsg },
      { code: 25217, type: gameProto.vehicle.VehiclePickPropMsg },
      { code: 25218, type: gameProto.vehicle.VehicleMoveMsg },
      { code: 25218, type: gameProto.vehicle.Position },
      { code: 25220, type: gameProto.vehicle.VehicleMoveMsg },
    ];
    for (const testCase of activeVehicleRequestCases) {
      const requestId = send(testCase.code, testCase.type, {});
      await waitFor(async () => {
        const eventDb = new DatabaseSync(databasePath, { readOnly: true });
        const row = eventDb.prepare(`SELECT details_json FROM events
          WHERE name = 'local-service-ignored'
            AND json_extract(details_json, '$.code') = ? ORDER BY id DESC LIMIT 1`)
          .get(testCase.code);
        eventDb.close();
        return Boolean(row && JSON.parse(row.details_json).reason === 'active-vehicle-battle-session-unavailable');
      }, child, diagnostics, `active vehicle unavailable fallback ${testCase.code}`);
      await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 111),
        child, diagnostics, `active vehicle local-unavailable notice ${testCase.code}`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === requestId && packet.code === 111).body).encodeMsg,
      /not available in the local realm/i);
    }
    const activeVehicleRequestAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const activeVehicleRequestAfter = JSON.parse(activeVehicleRequestAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const activeVehicleRequestUnhandled = Number(activeVehicleRequestAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled'
        AND json_extract(details_json, '$.code') IN (25216,25217,25218,25220)`).get().count);
    activeVehicleRequestAfterDb.close();
    assert.deepEqual(activeVehicleRequestAfter, activeVehicleRequestBefore,
      'unsupported vehicle session operations do not mutate character state');
    assert.equal(activeVehicleRequestUnhandled, 0, 'vehicle requests have explicit unavailable-service routes');
    assert.equal(socket.readyState, WebSocket.OPEN, 'vehicle unavailable responses keep the game socket open');

    const unavailableGuildSpeakId = send(8335, gameProto.consortia.ConditionSpeakMsg, {
      speak: 'Local protocol audit fixture',
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8335
        && event.reason === 'shared-guild-consortia-service-unavailable'
        && event.operation === 'guild-chat'
        && event.speakLength === 'Local protocol audit fixture'.length);
    }, child, diagnostics, 'typed Guild chat fallback');
    const unavailableGuildSpeakAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableGuildSpeakAfter = JSON.parse(unavailableGuildSpeakAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const unavailableGuildSpeakEvent = unavailableGuildSpeakAfterDb.prepare(`SELECT details_json
      FROM events WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8335
      ORDER BY rowid DESC LIMIT 1`).get();
    const unavailableGuildSpeakUnhandled = Number(unavailableGuildSpeakAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8335`).get().count);
    unavailableGuildSpeakAfterDb.close();
    assert.deepEqual(unavailableGuildSpeakAfter, localWarfieldFinish,
      'unsupported Guild chat leaves account state unchanged');
    assert.equal(JSON.stringify(unavailableGuildSpeakEvent).includes('Local protocol audit fixture'), false,
      'Guild chat text is not copied into the audit event');
    assert.equal(unavailableGuildSpeakUnhandled, 0, 'Guild chat has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Guild chat fallback keeps the game socket open');
    assert.equal(received.some((packet) => packet.clientId === unavailableGuildSpeakId), false,
      'Guild chat fallback remains silent, matching the client interaction');

    const unavailableConsortiaLinkId = send(8343, gameProto.consortia.ConsortiaLinkReqMsg, {
      consortiaId: 781,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8343
        && event.reason === 'shared-guild-consortia-service-unavailable'
        && event.operation === 'link-consortium'
        && event.consortiaId === 781);
    }, child, diagnostics, 'typed consortium-link fallback');
    const unavailableConsortiaLinkAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableConsortiaLinkAfter = JSON.parse(unavailableConsortiaLinkAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const unavailableConsortiaLinkUnhandled = Number(unavailableConsortiaLinkAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8343`).get().count);
    unavailableConsortiaLinkAfterDb.close();
    assert.deepEqual(unavailableConsortiaLinkAfter, unavailableGuildSpeakAfter,
      'unsupported consortium linking leaves account state unchanged');
    assert.equal(unavailableConsortiaLinkUnhandled, 0, 'consortium linking has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'consortium-link fallback keeps the game socket open');
    assert.equal(received.some((packet) => packet.clientId === unavailableConsortiaLinkId), false,
      'unsupported consortium linking remains silent');

    const unavailableGuildCodes = [8471, 8472, 8473, 8481, 8541, 8542, 8546, 8547, 8548, 8549, 8550, 8743,
      8577, 8578, 8579, 8593];
    const unavailableGuildBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableGuildBefore = JSON.parse(unavailableGuildBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unavailableGuildBeforeDb.close();
    const unavailableGuildCampaignId = send(8471, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8471
        && event.operation === 'enter-guild-campaign'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'guild campaign unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `one-way guild campaign request ${unavailableGuildCampaignId} leaves the game session connected`);

    const unavailableGuildChallengeId = send(8472, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8472
        && event.operation === 'guild-challenge'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'guild challenge unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `one-way guild challenge request ${unavailableGuildChallengeId} leaves the game session connected`);

    const unavailableGuildTeamEditId = send(8473, gameProto.guildcampaign.TeamEditMsg, {
      op: 1, userId: accountId, param1: 1,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8473
        && event.operation === 'edit-guild-team'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'guild campaign team edit unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `guild team edit request ${unavailableGuildTeamEditId} leaves the game session connected`);

    const unavailableGuildFightId = send(8548, gameProto.guildcampaign.GuildMsg, {
      param1: friendAccountId,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8548
        && event.reason === 'shared-guild-fight-state-unavailable');
    }, child, diagnostics, 'Guild War player-fight unavailable-service handling');
    await waitFor(() => received.some((packet) => packet.clientId === unavailableGuildFightId && packet.code === 111),
      child, diagnostics, 'Guild War player-fight native notice');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'unsupported Guild War player-fight request leaves the game session connected');

    const unavailableAltarArriveId = send(8549, gameProto.campaign.ArriveAltarReqMsg, {
      nodeId: 101, uuId: 'local-guild-altar-audit',
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8549
        && event.reason === 'guild-altar-encounter-state-unavailable');
    }, child, diagnostics, 'Guild Campaign altar arrival unavailable-service handling');
    await waitFor(() => received.some((packet) => packet.clientId === unavailableAltarArriveId && packet.code === 111),
      child, diagnostics, 'Guild Campaign altar arrival notice');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'unsupported Guild Campaign altar arrival leaves the game session connected');

    const unavailableConsortiaVoteId = send(8481, gameProto.consortia.ConsortiaVotingReqMsg, {
      votingUser: accountId,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8481
        && event.operation === 'vote'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortia vote unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortia vote request ${unavailableConsortiaVoteId} leaves the game session connected`);

    const unavailableGuildAltarId = send(8541, gameProto.consortia.ConsortiaAltarOpenReqMsg, {
      altarType: 1, waveNum: 1,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8541
        && event.operation === 'open-consortium-altar'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium altar unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortium altar request ${unavailableGuildAltarId} leaves the game session connected`);

    const unavailableGuildAltarEntryId = send(8542, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8542
        && event.operation === 'enter-consortium-altar'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium altar entry unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortium altar entry ${unavailableGuildAltarEntryId} leaves the game session connected`);

    const unavailableGuildFarmNodeId = send(8743, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8743
        && event.operation === 'open-farm-lords-node'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'Guild Farm node unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `Guild Farm node request ${unavailableGuildFarmNodeId} leaves the game session connected`);

    const unavailableGuildGroupId = send(8546, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8546
        && event.operation === 'guild-group'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'guild group unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `guild group request ${unavailableGuildGroupId} leaves the game session connected`);

    const unavailableGuildBuffId = send(8547, gameProto.guildcampaign.GuildMsg, { param1: 1 });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8547
        && event.operation === 'buy-consortium-buff'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'Guild War buff unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `guild buff request ${unavailableGuildBuffId} leaves the game session connected`);

    const unavailableAltarBuffId = send(8550, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8550
        && event.operation === 'get-altar-buff'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium altar buff unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `altar buff request ${unavailableAltarBuffId} leaves the game session connected`);

    const unavailableGuildBoxCheckId = send(8577, null, {});
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8577
        && event.operation === 'consortium-box-check'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium box status unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortium box request ${unavailableGuildBoxCheckId} leaves the game session connected`);

    const unavailableGuildBoxConfirmId = send(8578, gameProto.consortia.ConsortiaTreasureBoxMsg, {
      consortiaId: 1,
      chairmanId: accountId,
      templateId: 1001,
      playerInfo: [{ userId: accountId, count: 1 }],
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8578
        && event.operation === 'consortium-box-confirm'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium box distribution confirmation unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortium box confirmation ${unavailableGuildBoxConfirmId} leaves the game session connected`);

    const unavailableGuildBoxInfoId = send(8579, gameProto.consortia.ConsortiaTreasureBoxMsg, {
      templateId: 1001,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8579
        && event.operation === 'consortium-box-info'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'consortium box details unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `consortium box info request ${unavailableGuildBoxInfoId} leaves the game session connected`);
    const unavailableAltarSkillId = send(8593, gameProto.consortia.ConsortiaAltarOpenReqMsg, {
      altarType: 1,
    });
    await waitFor(async () => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      eventDb.close();
      return events.some((event) => event.code === 8593
        && event.operation === 'buy-altar-scene'
        && event.reason === 'shared-guild-consortia-service-unavailable');
    }, child, diagnostics, 'Guild Demon altar skill unavailable-service handling');
    assert.equal(socket.readyState, WebSocket.OPEN,
      `altar skill request ${unavailableAltarSkillId} leaves the game session connected`);
    const unavailableGuildAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableGuildAfter = JSON.parse(unavailableGuildAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const unavailableGuildUnhandled = unavailableGuildAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled'
      AND json_extract(details_json, '$.code') IN (${unavailableGuildCodes.join(',')})`).get();
    unavailableGuildAfterDb.close();
    assert.deepEqual(unavailableGuildAfter, unavailableGuildBefore,
      'unavailable shared-guild operations do not change character state');
    assert.equal(Number(unavailableGuildUnhandled.count), 0,
      'all exercised shared-guild requests are recognized by the local dispatcher');

    const legacyRecoveryBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const legacyRecoveryBefore = JSON.parse(legacyRecoveryBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    legacyRecoveryBeforeDb.close();
    for (const payload of [
      { way: 1, type: 1 },
      { way: 2, type: 1, payType: 1 },
    ]) {
      const recoveryRequestId = send(9503, gameProto.recover.RecoverReqMsg, payload);
      await waitFor(async () => {
        const eventDb = new DatabaseSync(databasePath, { readOnly: true });
        const events = eventDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
          .all().map((row) => JSON.parse(row.details_json));
        eventDb.close();
        return events.some((event) => event.code === 9503
          && event.reason === 'activity-recovery-ledger-unavailable');
      }, child, diagnostics, `activity recovery safe-decline way=${payload.way}`);
      await waitFor(() => received.some((packet) => packet.clientId === recoveryRequestId && packet.code === 111),
        child, diagnostics, `activity recovery notice way=${payload.way}`);
    }
    const legacyRecoveryAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const legacyRecoveryAfter = JSON.parse(legacyRecoveryAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const legacyRecoveryUnhandled = Number(legacyRecoveryAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9503`).get().count);
    legacyRecoveryAfterDb.close();
    assert.deepEqual(legacyRecoveryAfter, legacyRecoveryBefore,
      'unsupported legacy recovery variants do not consume currency or create claims');
    assert.equal(legacyRecoveryUnhandled, 0, 'legacy recovery has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const warfieldCountBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const warfieldCountBefore = JSON.parse(warfieldCountBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    warfieldCountBeforeDb.close();
    // The earlier local Warfield battle in this test consumed the daily
    // attempt, so the count check now answers from the real state: no
    // free attempt remains today.
    const warfieldCountClientId = send(8599, gameProto.campaign.CampaignReqMsg, { paraInt1: 1201 });
    await waitFor(() => received.some((packet) => packet.clientId === warfieldCountClientId && packet.code === 4493),
      child, diagnostics, 'local Warfield depleted-attempt response');
    const warfieldCountResponse = gameProto.campaign.CampaignReqMsg.decode(received.find((packet) =>
      packet.clientId === warfieldCountClientId && packet.code === 4493).body);
    assert.equal(Number(warfieldCountResponse.paraInt1), 1201);
    assert.equal(Boolean(warfieldCountResponse.paraBool1), false,
      'the local Warfield reports no available free attempt after the daily battle');
    const warfieldCountAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const warfieldCountAfter = JSON.parse(warfieldCountAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const warfieldCountEventRow = warfieldCountAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'warfield-count-checked' AND json_extract(details_json, '$.userId') = ?
      ORDER BY id DESC LIMIT 1`).get(accountId);
    const warfieldCountUnhandled = Number(warfieldCountAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8599`).get().count);
    warfieldCountAfterDb.close();
    assert.deepEqual(warfieldCountAfter, warfieldCountBefore,
      'Warfield attempt query does not spend resources or change progress');
    assert.ok(warfieldCountEventRow, 'the Warfield attempt query logs its count check');
    assert.equal(Number(JSON.parse(warfieldCountEventRow.details_json).remainingAttempts), 0,
      'the count check records zero remaining attempts after the daily battle');
    assert.equal(warfieldCountUnhandled, 0);
    assert.equal(received.some((packet) => packet.clientId === warfieldCountClientId && packet.code === 111), false,
      'the native confirmation response replaces the generic notice');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const devotionBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const devotionBefore = JSON.parse(devotionBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    devotionBeforeDb.close();
    const devotionGoldBefore = Number(devotionBefore.gold) || 0;
    const devotionTokenCountBefore = (devotionBefore.inventory || [])
      .filter((item) => Number(item.templateId) === 208017)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0);

    const dailyDevotionClaimId = send(8235, gameProto.leed.LeedFinishedReqMsg, {
      site: 1, kind: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === dailyDevotionClaimId
      && packet.code === 4150), child, diagnostics, 'release-backed daily devotion chest claim');
    const dailyDevotionClaim = gameProto.leed.LeedFinishedRspMsg.decode(
      received.find((packet) => packet.clientId === dailyDevotionClaimId && packet.code === 4150).body,
    );
    assert.equal(dailyDevotionClaim.result, true);
    assert.equal(dailyDevotionClaim.site, 1);
    assert.equal(dailyDevotionClaim.leedProcess, 2,
      'the native result exposes the claimed first daily chest bit');

    const devotionClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const devotionClaimState = JSON.parse(devotionClaimDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const devotionClaimEvent = devotionClaimDb.prepare(`SELECT details_json FROM events
      WHERE name = 'daily-devotion-chest-claimed' ORDER BY id DESC LIMIT 1`).get();
    devotionClaimDb.close();
    assert.equal(Number(devotionClaimState.gold), devotionGoldBefore + 40_000,
      'the release Gold pseudo-drop is credited as currency');
    assert.equal(Number(devotionClaimState.dailyDevotion.dailyClaimed), 2,
      'the first daily chest claim persists exactly once');
    assert.equal((devotionClaimState.inventory || [])
      .filter((item) => Number(item.templateId) === 208017)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0), devotionTokenCountBefore + 3,
    'the release-backed item drop is delivered with the currency reward');
    assert.ok(devotionClaimEvent, 'the successful claim is recorded');
    assert.equal(JSON.parse(devotionClaimEvent.details_json).dropId, 13001);

    const duplicateDevotionClaimId = send(8235, gameProto.leed.LeedFinishedReqMsg, {
      site: 1, kind: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateDevotionClaimId
      && packet.code === 4150), child, diagnostics, 'duplicate devotion chest rejection');
    const duplicateDevotionClaim = gameProto.leed.LeedFinishedRspMsg.decode(
      received.find((packet) => packet.clientId === duplicateDevotionClaimId && packet.code === 4150).body,
    );
    assert.equal(duplicateDevotionClaim.result, false);
    assert.equal(duplicateDevotionClaim.leedProcess, 2);
    const duplicateDevotionDb = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateDevotionState = JSON.parse(duplicateDevotionDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    duplicateDevotionDb.close();
    assert.equal(Number(duplicateDevotionState.gold), devotionGoldBefore + 40_000);
    assert.equal((duplicateDevotionState.inventory || [])
      .filter((item) => Number(item.templateId) === 208017)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0), devotionTokenCountBefore + 3,
    'a duplicate request does not replay the release reward');

    const weeklyDevotionSeedDb = new DatabaseSync(databasePath);
    const weeklyDevotionSeedState = JSON.parse(weeklyDevotionSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    weeklyDevotionSeedState.dailyDevotion.weekKey = activityWeekKey(Date.now());
    weeklyDevotionSeedState.dailyDevotion.weeklyCounts = {
      280: 5, 290: 10, 300: 5, 310: 3, 320: 20, 330: 5, 340: 5, 370: 5, 700: 1,
    };
    weeklyDevotionSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(weeklyDevotionSeedState), accountId);
    weeklyDevotionSeedDb.close();
    const weeklyDevotionBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const weeklyDevotionBefore = JSON.parse(weeklyDevotionBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    weeklyDevotionBeforeDb.close();
    const weeklyGoldBefore = Number(weeklyDevotionBefore.gold) || 0;
    const itemCountBefore = (templateId) => (weeklyDevotionBefore.inventory || [])
      .filter((item) => Number(item.templateId) === templateId)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0);
    const weeklyRareItemBefore = itemCountBefore(2030102);
    const weeklyDevotionItemBefore = itemCountBefore(208023);
    const weeklyDevotionClaimId = send(8235, gameProto.leed.LeedFinishedReqMsg, {
      site: 1, kind: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === weeklyDevotionClaimId
      && packet.code === 4150), child, diagnostics, 'release-backed weekly devotion chest claim');
    const weeklyDevotionClaim = gameProto.leed.LeedFinishedRspMsg.decode(received.find((packet) =>
      packet.clientId === weeklyDevotionClaimId && packet.code === 4150).body);
    assert.equal(weeklyDevotionClaim.result, true);
    assert.equal(weeklyDevotionClaim.site, 1);
    assert.equal(weeklyDevotionClaim.leedProcess, 65538,
      'the native result exposes both the daily and weekly claimed bits');
    const weeklyDevotionAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const weeklyDevotionAfter = JSON.parse(weeklyDevotionAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const weeklyDevotionEvent = weeklyDevotionAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'daily-devotion-chest-claimed' ORDER BY id DESC LIMIT 1`).get();
    weeklyDevotionAfterDb.close();
    assert.equal(Number(weeklyDevotionAfter.dailyDevotion.weeklyClaimed), 65536);
    assert.equal(Number(weeklyDevotionAfter.gold), weeklyGoldBefore,
      'the configured weekly chest has no Gold pseudo-drop');
    assert.equal((weeklyDevotionAfter.inventory || [])
      .filter((item) => Number(item.templateId) === 2030102)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0), weeklyRareItemBefore + 1);
    assert.equal((weeklyDevotionAfter.inventory || [])
      .filter((item) => Number(item.templateId) === 208023)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0), weeklyDevotionItemBefore + 10);
    assert.ok(weeklyDevotionEvent);
    assert.equal(JSON.parse(weeklyDevotionEvent.details_json).dropId, 13101);

    const duplicateWeeklyDevotionClaimId = send(8235, gameProto.leed.LeedFinishedReqMsg, {
      site: 1, kind: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateWeeklyDevotionClaimId
      && packet.code === 4150), child, diagnostics, 'duplicate weekly devotion chest rejection');
    const duplicateWeeklyDevotionClaim = gameProto.leed.LeedFinishedRspMsg.decode(received.find(
      (packet) => packet.clientId === duplicateWeeklyDevotionClaimId && packet.code === 4150).body);
    assert.equal(duplicateWeeklyDevotionClaim.result, false);
    assert.equal(duplicateWeeklyDevotionClaim.leedProcess, 65538);
    const duplicateWeeklyDevotionDb = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateWeeklyDevotionState = JSON.parse(duplicateWeeklyDevotionDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    duplicateWeeklyDevotionDb.close();
    assert.equal((duplicateWeeklyDevotionState.inventory || [])
      .filter((item) => Number(item.templateId) === 2030102)
      .reduce((sum, item) => sum + (Number(item.count) || 0), 0), weeklyRareItemBefore + 1,
    'a duplicate weekly claim does not replay its configured items');

    const crisisDb = new DatabaseSync(databasePath, { readOnly: true });
    const crisisState = JSON.parse(crisisDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const rejectedCollectionClaim = crisisDb.prepare(`SELECT details_json FROM events
      WHERE name = 'crisis-collect-claim-rejected' ORDER BY id DESC`).all()
      .find((row) => JSON.parse(row.details_json || '{}').reason === 'collection-incomplete');
    crisisDb.close();
    assert.deepEqual(crisisState.crisisCollectionClaimedIds, [2, 6, 10],
      'an incomplete collection does not persist an additional claim');
    assert.ok(!crisisState.crisisCollectionClaimedIds.includes(1),
      'the incomplete collection ID remains unclaimed');
    assert.ok(rejectedCollectionClaim, 'the rejected claim is visible in the server event trace');
    assert.equal(JSON.parse(rejectedCollectionClaim.details_json).reason,
      'collection-incomplete');

    // Opening a system mail marks it read only. It must not silently move its
    // attachment to the bag; claiming that one mail uses reqType=0.
    const readMailClientId = send(5022, gameProto.mail.MailMsg, {
      reqType: 1, mailsIdArray: [1],
    });
    await waitFor(() => received.some((packet) => packet.clientId === readMailClientId && packet.code === 4854),
      child, diagnostics, 'mail read-state response');
    const readMailResponse = gameProto.mail.MailReadRspMsg.decode(
      received.find((packet) => packet.clientId === readMailClientId && packet.code === 4854).body,
    );
    assert.deepEqual(readMailResponse.mailId, [1]);
    assert.ok(readMailResponse.readDate.length > 0);
    assert.equal(readMailResponse.validityDate, 30);

    const readStateDb = new DatabaseSync(databasePath, { readOnly: true });
    let mailState = JSON.parse(readStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    readStateDb.close();
    assert.equal(mailState.mailbox[0].attachments[0].claimed, false);
    assert.equal((mailState.inventory || []).some((item) => Number(item.templateId) === 2030503), false);

    const claimOneClientId = send(5022, gameProto.mail.MailMsg, {
      reqType: 0, mailsIdArray: [1],
    });
    await waitFor(() => received.some((packet) => packet.clientId === claimOneClientId && packet.code === 114),
      child, diagnostics, 'single-mail attachment claim');
    const claimOne = gameProto.mail.MailPickupRspMsg.decode(
      received.find((packet) => packet.clientId === claimOneClientId && packet.code === 114).body,
    );
    assert.deepEqual(claimOne.pickupResult.map((entry) => ({
      mailId: entry.mailId, attachIndex: entry.attachIndex, result: entry.result,
    })), [{ mailId: 1, attachIndex: 1, result: true }]);

    // The bulk operation sends mail categories, not IDs. It should collect
    // STAR mail (type 4) while leaving the normal mail (type 1) untouched.
    const claimAllClientId = send(5022, gameProto.mail.MailMsg, {
      reqType: 3, mailsIdArray: [2, 4, 5],
    });
    await waitFor(() => received.some((packet) => packet.clientId === claimAllClientId && packet.code === 114),
      child, diagnostics, 'category attachment claim');
    const claimAll = gameProto.mail.MailPickupRspMsg.decode(
      received.find((packet) => packet.clientId === claimAllClientId && packet.code === 114).body,
    );
    assert.deepEqual(claimAll.pickupResult.map((entry) => ({
      mailId: entry.mailId, attachIndex: entry.attachIndex, result: entry.result,
    })), [{ mailId: 3, attachIndex: 1, result: true }]);
    const claimedStateDb = new DatabaseSync(databasePath, { readOnly: true });
    mailState = JSON.parse(claimedStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    claimedStateDb.close();
    assert.equal(mailState.mailbox[1].attachments[0].claimed, false);
    assert.equal(mailState.mailbox[2].attachments[0].claimed, true);
    assert.equal(mailState.inventory.filter((item) => Number(item.templateId) === 2030503)
      .reduce((total, item) => total + Number(item.count), 0), 5);

    // The native discard action removes the selected un-equipped bag stack,
    // returns the normal bag delta, and refuses equipment/storage-only types
    // outside the supported bag set.
    const discardTarget = mailState.inventory.find((item) => Number(item.templateId) === 2030503);
    assert.ok(discardTarget, 'mail attachment claim produced a discardable bag item');
    const discardBagType = Math.floor(Number(discardTarget.bagType ?? 1));
    const discardPos = Math.floor(Number(discardTarget.pos));
    const discardClientId = send(8346, gameProto.item.ItemRemoveMsg, {
      bagType: discardBagType, pos: discardPos,
    });
    await waitFor(() => received.some((packet) => packet.clientId === discardClientId && packet.code === 115),
      child, diagnostics, 'discarded item bag delta');
    const afterDiscardDb = new DatabaseSync(databasePath, { readOnly: true });
    let afterDiscardState = JSON.parse(afterDiscardDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    afterDiscardDb.close();
    assert.equal(afterDiscardState.inventory.some((item) => Number(item.pos) === discardPos
      && Math.floor(Number(item.bagType ?? 1)) === discardBagType), false,
    'discard removes the selected stack from persisted inventory');
    const protectedDeleteClientId = send(8346, gameProto.item.ItemRemoveMsg, {
      bagType: 4, pos: discardPos,
    });
    await waitFor(() => received.some((packet) => packet.clientId === protectedDeleteClientId && packet.code === 115),
      child, diagnostics, 'protected bag delete reconciliation');
    const protectedDeleteDb = new DatabaseSync(databasePath, { readOnly: true });
    const rejectedBagDelete = protectedDeleteDb.prepare(`SELECT details_json FROM events
      WHERE name = 'bag-item-remove-rejected' ORDER BY id DESC LIMIT 1`).get();
    afterDiscardState = JSON.parse(protectedDeleteDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    protectedDeleteDb.close();
    assert.equal(JSON.parse(rejectedBagDelete.details_json).reason, 'unsupported-bag-type');
    assert.equal(afterDiscardState.inventory.some((item) => Number(item.pos) === discardPos
      && Math.floor(Number(item.bagType ?? 1)) === discardBagType), false,
    'unsupported bag type cannot recreate or mutate a discarded item');

    const deleteSelectedClientId = send(8206, gameProto.mail.MailDelReqMsg, {
      reqType: 0, delList: [3],
    });
    await waitFor(() => received.some((packet) => packet.clientId === deleteSelectedClientId && packet.code === 4132),
      child, diagnostics, 'selected mail delete response');
    const deleteSelected = gameProto.mail.MailDelReqMsg.decode(
      received.find((packet) => packet.clientId === deleteSelectedClientId && packet.code === 4132).body,
    );
    assert.deepEqual(deleteSelected.delList, [3]);

    const readAttachmentMailClientId = send(5022, gameProto.mail.MailMsg, {
      reqType: 1, mailsIdArray: [2],
    });
    await waitFor(() => received.some((packet) => packet.clientId === readAttachmentMailClientId && packet.code === 4854),
      child, diagnostics, 'read mail with unclaimed attachment');
    const deleteReadClientId = send(8206, gameProto.mail.MailDelReqMsg, {
      reqType: 1, delList: [1, 2, 4, 5],
    });
    await waitFor(() => received.some((packet) => packet.clientId === deleteReadClientId && packet.code === 4132),
      child, diagnostics, 'bulk delete read mail response');
    const deleteRead = gameProto.mail.MailDelReqMsg.decode(
      received.find((packet) => packet.clientId === deleteReadClientId && packet.code === 4132).body,
    );
    assert.deepEqual(deleteRead.delList, [1, 2],
      'read mail is deleted even when its attachment is still unclaimed');

    const deletedStateDb = new DatabaseSync(databasePath, { readOnly: true });
    mailState = JSON.parse(deletedStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    deletedStateDb.close();
    assert.deepEqual(mailState.mailbox, [],
      'bulk delete removes the selected read mail and its unclaimed attachment');

    // Castle entry is a client scene notification; it should be consumed as a
    // one-way state signal and must not block the next correlated game reply.
    const castleClientId = send(8747, gameProto.simple.PropertyMsg, { param7: true });
    const afterCastle = {
      name: 'post-castle connection probe', code: 8271, type: null, payload: {},
    };
    const before = received.length;
    await requestAndDecode(afterCastle, 4182, gameProto.campaign.WorldBossStateMsg,
      (message) => assert.deepEqual(message.worldBossInfo.map((entry) => Number(entry.campaignId)),
        [5001, 5002, 5003, 5004]));
    assert.equal(received.slice(before).some((packet) => packet.clientId === castleClientId), false,
      'one-way castle notification does not receive a fabricated reply');

    // The remote accelerator service is unavailable in the local realm. Its
    // heartbeat is intentionally consumed without a fake result or disconnect.
    const acceleratorClientId = send(20010, null, {});
    await waitFor(() => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const ignored = stateDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
        .all().map((row) => JSON.parse(row.details_json));
      stateDb.close();
      return ignored.some((event) => event.service === 'accelerator-check'
        && event.reason === 'external-online-service-unavailable');
    }, child, diagnostics, 'accelerator heartbeat handling');
    assert.equal(received.some((packet) => packet.clientId === acceleratorClientId), false,
      'the unavailable online check receives no fabricated response');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'ignoring the remote accelerator check keeps the game connection open');

    const routedRequestAndCheck = async (routeId, type, payload, expected) => {
      const clientId = send(9645, type, payload, routeId);
      await waitFor(() => expected.every(({ code }) => received.some((packet) => (
        packet.clientId === clientId && packet.code === code
      ))), child, diagnostics, `routed request ${routeId} responses`);
      for (const { code, responseType, check } of expected) {
        const packet = received.find((entry) => entry.clientId === clientId && entry.code === code);
        check(responseType.decode(packet.body));
      }
      return clientId;
    };

    // The client writes a feature route ID at packet offset 12 to distinguish
    // these same-code request types. Read-only bootstrap requests receive the
    // release-schema empty state; mutating event actions are never fabricated.
    await routedRequestAndCheck(18, gameProto.cccactive.ChairsListMsg, { op: 0 }, [
      { code: 458, responseType: gameProto.cccactive.ChairsListMsg,
        check: (message) => assert.equal(message.totalChairsCount, 0) },
      { code: 457, responseType: gameProto.simple.PropertyMsg,
        check: (message) => assert.equal(message.param7, false) },
    ]);
    await routedRequestAndCheck(122, gameProto.cccactive.OptionalPacksActiveReqInfo, { op: 1 }, [
      { code: 4880, responseType: gameProto.cccactive.OptionalPacksActiveBoardInfo,
        check: (message) => assert.deepEqual(message.optionalPacksStateInfo, []) },
      { code: 4882, responseType: gameProto.cccactive.OptionalPacksActiveTotalTempInfo,
        check: (message) => assert.deepEqual(message.optionalPacksActiveTempInfo, []) },
    ]);
    await routedRequestAndCheck(134, gameProto.cccactive.StarMoonRemainsReqInfo,
      { op: 1, type: 134 }, [
        { code: 4986, responseType: gameProto.cccactive.StarMoonRemainsTotalTempInfo,
          check: (message) => assert.deepEqual(message.starInfos, []) },
        { code: 4988, responseType: gameProto.cccactive.StarMoonRemainsPlayerInfo,
          check: (message) => assert.equal(message.totalStarCnt, 0) },
        { code: 4990, responseType: gameProto.cccactive.StarMoonRemainsShopInfos,
          check: (message) => assert.deepEqual(message.info, []) },
        { code: 4989, responseType: gameProto.cccactive.StarMoonRemainsLotteryRecordInfos,
          check: (message) => assert.deepEqual(message.info, []) },
      ]);
    await routedRequestAndCheck(151, gameProto.cccactive.StarMoonRemainsReqInfo,
      { op: 1, type: 0, count: 0 }, [
        { code: 4986, responseType: gameProto.cccactive.StarMoonRemainsTotalTempInfo,
          check: (message) => {
            assert.equal(message.activeType, 151);
            assert.deepEqual(message.starInfos, []);
          } },
        { code: 4988, responseType: gameProto.cccactive.StarMoonRemainsPlayerInfo,
          check: (message) => {
            assert.equal(message.activeType, 151);
            assert.equal(message.totalStarCnt, 0);
          } },
        { code: 4990, responseType: gameProto.cccactive.StarMoonRemainsShopInfos,
          check: (message) => {
            assert.equal(message.activeType, 151);
            assert.deepEqual(message.info, []);
          } },
        { code: 4989, responseType: gameProto.cccactive.StarMoonRemainsLotteryRecordInfos,
          check: (message) => {
            assert.equal(message.activeType, 151);
            assert.deepEqual(message.info, []);
          } },
      ]);
    await routedRequestAndCheck(143, gameProto.cccactive.ChargePointLotteryV2RequestMsg,
      { op: 1, type: 1 }, [
        { code: 796, responseType: gameProto.cccactive.ChargePointLotteryV2TempMsg,
          check: (message) => assert.deepEqual(message.itemList, []) },
        { code: 797, responseType: gameProto.cccactive.ChargePointLotteryV2InfoMsg,
          check: (message) => assert.equal(message.totalCount, 0) },
      ]);
    await routedRequestAndCheck(143, gameProto.cccactive.ChargePointLotteryV2RequestMsg,
      { op: 3, type: 0 }, [
        { code: 798, responseType: gameProto.cccactive.ChargePointLotteryV2RecordsMsg,
          check: (message) => assert.deepEqual(message.record, []) },
      ]);
    await routedRequestAndCheck(200, gameProto.active.ChargePointLotteryMsg, { op: 1 }, [
      { code: 432, responseType: gameProto.active.ChargePointLotteryMsg,
        check: (message) => {
          assert.equal(message.op, 1);
          assert.deepEqual(message.reward, []);
          assert.equal(message.leftCount, 0);
        } },
      { code: 433, responseType: gameProto.simple.PropertyMsg,
        check: (message) => assert.equal(message.param7, false) },
    ]);
    const inactiveChargeLotteryClientId = send(9645, gameProto.active.ChargePointLotteryMsg,
      { op: 2, isOneKey: true }, 200);
    await waitFor(() => received.some((packet) => packet.clientId === inactiveChargeLotteryClientId
      && packet.code === 111)
      && received.some((packet) => packet.clientId === inactiveChargeLotteryClientId && packet.code === 433),
    child, diagnostics, 'reject a charge-lottery draw while the event is inactive');
    const inactiveChargeLotteryNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === inactiveChargeLotteryClientId && packet.code === 111).body,
    );
    assert.match(String(inactiveChargeLotteryNotice.encodeMsg), /not active in this local realm/);
    assert.equal(received.some((packet) => packet.clientId === inactiveChargeLotteryClientId && packet.code === 432),
      false, 'an inactive draw receives no fabricated reward result');
    await routedRequestAndCheck(147, gameProto.cccactive.PhantomColorReq, { op: 5 }, [
      { code: 819, responseType: gameProto.cccactive.PhantomColorTotalTempInfo,
        check: (message) => assert.deepEqual(message.drawItemInfo, []) },
      { code: 820, responseType: gameProto.cccactive.PhantomColorTotalPlayerTotalLotteryInfo,
        check: (message) => assert.deepEqual(message.lotteryInfo, []) },
      { code: 821, responseType: gameProto.cccactive.PhantomColorTotalPlayerTotalBuyInfo,
        check: (message) => assert.deepEqual(message.shopBuyInfo, []) },
    ]);
    await routedRequestAndCheck(147, gameProto.cccactive.PhantomColorReq, { op: 7 }, [
      { code: 826, responseType: gameProto.cccactive.PhantomColorRecordsMsg,
        check: (message) => assert.deepEqual(message.record, []) },
    ]);
    await routedRequestAndCheck(148, gameProto.active.RechargeRankPlayerInfoReq, { op: 0 }, [
      { code: 864, responseType: gameProto.active.RechargeRankTemplateRes,
        check: (message) => assert.deepEqual(message.awards, []) },
      { code: 865, responseType: gameProto.active.RechargeRankPlayerInfoRes,
        check: (message) => assert.deepEqual(message.others, []) },
    ]);
    await routedRequestAndCheck(149, gameProto.active.GachaMachineClientOpReq, { op: 0 }, [
      { code: 866, responseType: gameProto.active.GachaMachineTemplateRes,
        check: (message) => assert.deepEqual(message.prizes, []) },
      { code: 867, responseType: gameProto.active.GachaMachinePlayerInfoRes,
        check: (message) => assert.equal(message.drawCount, 0) },
    ]);
    await routedRequestAndCheck(150, gameProto.active.RecallRegressClientReq, { op: 1 }, [
      { code: 876, responseType: gameProto.active.RecallRegressActiveTemplateRes,
        check: (message) => assert.deepEqual(message.shopList, []) },
      { code: 877, responseType: gameProto.active.RecallPlayerInfoRes,
        check: (message) => assert.deepEqual(message.tasks, []) },
    ]);

    const growthFundRequest = async (op, giftId = 0) => {
      const clientId = send(9972, gameProto.growthfund.GrowthFundReq, { op, giftId });
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 512),
        child, diagnostics, `growth fund operation ${op}/${giftId}`);
      return {
        clientId,
        response: gameProto.growthfund.GrowthFundRes.decode(
          received.find((packet) => packet.clientId === clientId && packet.code === 512).body,
        ),
      };
    };
    const growthFundInitial = await growthFundRequest(0);
    assert.deepEqual(growthFundInitial.response.buyIds, []);
    assert.deepEqual(growthFundInitial.response.receiveIds, []);
    const growthFundClaim = await growthFundRequest(2, 1);
    assert.deepEqual(growthFundClaim.response.receiveIds, [1]);
    const lockedVipGift = await growthFundRequest(2, 17);
    assert.deepEqual(lockedVipGift.response.receiveIds, [1],
      'an account below the configured VIP threshold receives no VIP gift');

    // Use the isolated integration server's supported admin grant route to
    // fund the paid gift and cross its real VIP threshold. The live gateway
    // must adopt the same updated account state without a reconnect.
    const rechargeResponse = await fetch(`http://127.0.0.1:${adminPort}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accountId, characterId: accountId, currencies: { balens: 100 } }),
    });
    assert.equal(rechargeResponse.status, 200);
    const rechargeGrant = await rechargeResponse.json();
    assert.equal(rechargeGrant.rechargeCredited, true);
    const growthFundPurchase = await growthFundRequest(1, 9);
    assert.deepEqual(growthFundPurchase.response.buyIds, [9]);
    assert.deepEqual(growthFundPurchase.response.receiveIds, [1]);
    await waitFor(() => received.some((packet) => packet.clientId === growthFundPurchase.clientId
      && packet.code === 3), child, diagnostics, 'growth-fund live balance update');
    const growthFundPlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === growthFundPurchase.clientId && packet.code === 3).body,
    );
    assert.equal(growthFundPlayer.point, 26, 'the configured 99-Balens special gift is charged once');
    const unlockedVipGift = await growthFundRequest(2, 17);
    assert.deepEqual(unlockedVipGift.response.receiveIds, [1, 17],
      'a recharge that reaches VIP 1 unlocks the configured VIP level gift');
    const repeatedGrowthPurchase = await growthFundRequest(1, 9);
    assert.deepEqual(repeatedGrowthPurchase.response.buyIds, [9]);
    const growthFundDb = new DatabaseSync(databasePath, { readOnly: true });
    const savedGrowthFund = JSON.parse(growthFundDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    growthFundDb.close();
    assert.equal(savedGrowthFund.balens, 26);
    assert.equal(savedGrowthFund.gold, 1544650,
      'friend-farm loot, the devotion chest, and free level/VIP rewards grant configured Gold');
    assert.equal(savedGrowthFund.boundBalens, 200, 'the free level reward grants configured Bound Balens');
    assert.equal(savedGrowthFund.vipGp, 100, 'the admin recharge applies VIP experience live');
    assert.deepEqual(savedGrowthFund.growthFundClaims, { buyIds: [9], receiveIds: [1, 17] });
    assert.ok(savedGrowthFund.inventory.some((item) => Number(item.templateId) === 2060014));
    assert.ok(savedGrowthFund.inventory.some((item) => Number(item.templateId) === 2130005));
    assert.ok(savedGrowthFund.inventory.some((item) => Number(item.templateId) === 2040104));

    const claimVipDailyPack = () => send(8504, gameProto.vip.OpenGiftReq, { type: -1, grade: 1 });
    const vipDailyClaimId = claimVipDailyPack();
    await waitFor(() => received.some((packet) => packet.clientId === vipDailyClaimId && packet.code === 4409),
      child, diagnostics, 'VIP daily pack claim acknowledgement');
    const vipDailyClaim = gameProto.vip.OpenGiftRsp.decode(
      received.find((packet) => packet.clientId === vipDailyClaimId && packet.code === 4409).body,
    );
    assert.equal(Number(vipDailyClaim.ret), 1,
      'the first eligible daily VIP pack claim is accepted');
    const vipDailyClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterVipDailyClaim = JSON.parse(vipDailyClaimDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    vipDailyClaimDb.close();
    assert.ok(afterVipDailyClaim.gold > savedGrowthFund.gold,
      'the VIP daily pack grants the configured Gold into live character state');

    const duplicateVipDailyClaimId = claimVipDailyPack();
    await waitFor(() => received.some((packet) => packet.clientId === duplicateVipDailyClaimId && packet.code === 4409),
      child, diagnostics, 'duplicate VIP daily pack claim acknowledgement');
    const duplicateVipDailyClaim = gameProto.vip.OpenGiftRsp.decode(
      received.find((packet) => packet.clientId === duplicateVipDailyClaimId && packet.code === 4409).body,
    );
    assert.equal(Number(duplicateVipDailyClaim.ret), 0,
      'the same VIP daily pack cannot be claimed twice in one day');
    const duplicateVipDailyClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterDuplicateVipDailyClaim = JSON.parse(duplicateVipDailyClaimDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId).game_state);
    duplicateVipDailyClaimDb.close();
    assert.equal(afterDuplicateVipDailyClaim.gold, afterVipDailyClaim.gold,
      'a duplicate daily claim does not grant currency again');

    // An unknown/no-route packet is still visible and must not get a guessed
    // response. This also proves the socket remains usable after unknown input.
    const ambiguousClientId = nextClientId++;
    const ambiguousBody = Buffer.from([0x08, 0x00]);
    socket.send(encodePacket(9645, ambiguousClientId, ambiguousBody, txKey));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.some((packet) => packet.clientId === ambiguousClientId), false,
      'unknown route receives no speculative response');
    const afterAmbiguous = {
      name: 'post-ambiguous connection probe', code: 8271, type: null, payload: {},
    };
    await requestAndDecode(afterAmbiguous, 4182, gameProto.campaign.WorldBossStateMsg,
      (message) => assert.deepEqual(message.worldBossInfo.map((entry) => Number(entry.campaignId)),
        [5001, 5002, 5003, 5004]));

    // Wilds is a locally backed feature gated at the shipped level 15. Raise
    // only this isolated test character after the other grade-sensitive checks,
    // then exercise the grid request through the authenticated encrypted socket.
    const wildsGradeDb = new DatabaseSync(databasePath);
    wildsGradeDb.prepare('UPDATE accounts SET grade = 15 WHERE user_id = ?').run(accountId);
    wildsGradeDb.close();
    const wildsGrid = await requestAndDecode({
      name: 'unlocked Wilds grid', code: 8201, type: gameProto.army.PhysicUpdateReqMsg,
      payload: { mapId: 5, reqGrid: '16_8' },
    }, 4129, gameProto.army.PhysicListUpdateMsg, (message) => {
      assert.equal(message.reqGrid, '16_8');
      assert.ok(message.baseCastle.some((castle) => Number(castle.id) === 101),
        'the bundled base castle in the requested Wilds grid is returned');
      assert.ok(message.wildLand.every((entity) => Number(entity.mapId) === 5),
        'all returned Wilds entities belong to the requested map');
    });
    assert.ok(wildsGrid.baseCastle.length > 0);

    const returnedHomeBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const returnedHomeBeforeState = JSON.parse(returnedHomeBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    returnedHomeBeforeDb.close();
    const returnedHomeCurrencyBefore = Object.fromEntries(
      ['point', 'giftToken', 'gold', 'boundBalens', 'balens']
        .map((key) => [key, returnedHomeBeforeState[key] ?? null]),
    );
    const returnedHome = await requestAndDecode({
      name: 'outer-city army return home', code: 5161, type: gameProto.player.PayTypeMsg,
      // The active 4.2 small-map return-home click sends payType=1.
      payload: { payType: 1 },
    }, 5161, gameProto.outercity.OutercityRspMsg, (message) => {
      assert.equal(Number(message.curPosX), Number(message.endPosX));
      assert.equal(Number(message.curPosY), Number(message.endPosY));
    });
    const returnedHomeDb = new DatabaseSync(databasePath, { readOnly: true });
    const returnedHomeState = JSON.parse(returnedHomeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state).outerCityArmyPosition;
    const returnedHomeAfterGameState = JSON.parse(returnedHomeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    returnedHomeDb.close();
    assert.equal(Number(returnedHomeState.posX), Number(returnedHome.curPosX));
    assert.equal(Number(returnedHomeState.posY), Number(returnedHome.curPosY));
    assert.deepEqual(Object.fromEntries(
      ['point', 'giftToken', 'gold', 'boundBalens', 'balens']
        .map((key) => [key, returnedHomeAfterGameState[key] ?? null]),
    ), returnedHomeCurrencyBefore, 'the active return-home request has no payment contract');

    const ownProfile = await requestAndDecode({
      name: 'local character profile lookup', code: 8200, type: gameProto.simple.InfoReqMsg,
      payload: { otherId: accountId, from: 2 },
    }, 4128, gameProto.simple.InfoRspMsg, (message) => {
      assert.equal(message.from, 2);
      assert.equal(message.info.userId, accountId);
      assert.equal(message.info.nickName, 'ObservedRequestProbe');
      assert.equal(Number(message.info.isExist), 1);
      assert.equal(message.info.grades, 15);
      assert.ok(message.info.fightingCapacity > 0);
      assert.ok(message.info.heroTempId > 0);
      assert.equal(message.info.serverName, 'Eternal Legends');
    });
    assert.equal(ownProfile.info.state, 1, 'the requesting character is reported online');

    const ownPlayerSearch = await requestAndDecode({
      name: 'local character name search', code: 8257,
      type: gameProto.simple.SimplePlayerSearchReqMsg,
      payload: { otherNickname: 'observedrequestprobe' },
    }, 4170, gameProto.simple.SimplePlayerSearchRspMsg, (message) => {
      assert.equal(message.info.userId, accountId);
      assert.equal(message.info.nickName, 'ObservedRequestProbe');
      assert.equal(Number(message.info.isExist), 1);
      assert.equal(message.info.grades, 15);
      assert.ok(message.info.fightingCapacity > 0);
      assert.ok(message.info.heroTempId > 0);
      assert.equal(message.info.serverName, 'Eternal Legends');
    });
    assert.equal(ownPlayerSearch.info.state, 1);

    const missingPlayerSearch = await requestAndDecode({
      name: 'missing local character name search', code: 8257,
      type: gameProto.simple.SimplePlayerSearchReqMsg,
      payload: { otherNickname: 'NoSuchCharacter' },
    }, 4170, gameProto.simple.SimplePlayerSearchRspMsg, (message) => {
      assert.equal(Number(message.info.isExist), 0);
      assert.equal(message.info.nickName, '');
    });
    assert.equal(missingPlayerSearch.info.userId, 0);

    const missingProfile = await requestAndDecode({
      name: 'missing local character profile lookup', code: 8200, type: gameProto.simple.InfoReqMsg,
      payload: { otherId: 2147483000, from: 0 },
    }, 4128, gameProto.simple.InfoRspMsg, (message) => {
      assert.equal(message.info.userId, 2147483000);
      assert.equal(Number(message.info.isExist), 0);
      assert.equal(message.info.nickName, '');
    });
    assert.equal(missingProfile.from, 0);

    // The detail panel must reflect the SQL-backed equipped state and the
    // same derived totals shown by the character's own hero snapshot.
    const detailSeedDb = new DatabaseSync(databasePath);
    const detailSeedState = JSON.parse(detailSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    detailSeedState.inventory = [
      ...(Array.isArray(detailSeedState.inventory) ? detailSeedState.inventory : []),
      { id: 900001, templateId: 1011002, count: 1, pos: 0, bagType: 4,
        objectId: accountId, strengthenGrade: 2, join_1: 2050110 },
    ];
    detailSeedState.armyPawns = [{ site: 1, templateId: 2001, count: 10 }];
    detailSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(detailSeedState), accountId);
    detailSeedDb.close();
    const equipmentDetail = await requestAndDecode({
      name: 'local character and equipped gear detail', code: 8199,
      type: gameProto.simple.DetailReqMsg,
      payload: { otherId: accountId, itemInfo: true, armyInfo: true, heroInfo: true, pawnInfo: true },
    }, 4125, gameProto.simple.DetailRspMsg, (message) => {
      assert.equal(message.otherId, accountId);
      assert.equal(message.serverName, 'Eternal Legends');
      assert.equal(message.army.playerId, accountId);
      assert.equal(message.army.nickName, 'ObservedRequestProbe');
      assert.equal(message.army.storeGrade, 15);
      assert.equal(message.army.simpleHero.heroId, accountId);
      assert.equal(message.army.simpleHero.nickName, 'ObservedRequestProbe');
      assert.equal(message.army.armyPawn.length, 1);
      assert.equal(message.army.armyPawn[0].ownPawns, 10);
      assert.equal(message.army.armyPawn[0].attack, 28,
        'deployed troops use their release template combat stats');
      assert.ok(message.item.some((item) => Number(item.templateId) === 1011002
        && Number(item.bagType) === 4 && Number(item.objectId) === accountId
        && Number(item.strengthenGrade) === 2),
      'only this character’s equipped item and its enhancement state appear in the detail response');
      assert.equal(message.property.attack, message.army.simpleHero.totalPhyAttack);
      assert.equal(message.property.power, message.army.simpleHero.totalPower);
      assert.equal(Number(message.hideFashion), 0);
    });
    assert.equal(equipmentDetail.item.length, 1,
      'bag items are not mixed into the equipped gear panel');

    // Soul engraving applies the native gem-effect curve to equipped gems,
    // then refreshes both Battle Rating and the live hero attributes.
    const soulSeedDb = new DatabaseSync(databasePath);
    const soulSeedState = JSON.parse(soulSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    soulSeedState.inventory.push({ templateId: 208014, count: 50, pos: 14, bagType: 1, objectId: 0 });
    soulSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(soulSeedState), accountId);
    soulSeedDb.close();

    const soulRatingResponse = await fetch(
      `http://127.0.0.1:${adminPort}/api/admin/characters?accountId=${accountId}`,
    );
    assert.equal(soulRatingResponse.status, 200);
    const soulRatingBefore = Number((await soulRatingResponse.json()).characters[0].battlePower);
    const baselineHeroAttack = Number(equipmentDetail.army.simpleHero.totalPhyAttack);

    const soulCrystalClientId = send(8484, gameProto.item.ItemUseStoreReqMsg, { count: 12 });
    await waitFor(() => received.some((packet) => packet.clientId === soulCrystalClientId && packet.code === 3)
      && received.some((packet) => packet.clientId === soulCrystalClientId && packet.code === 115)
      && received.some((packet) => packet.clientId === soulCrystalClientId && packet.code === 113),
    child, diagnostics, 'Soul Crystal live state updates');
    const soulPlayerInfo = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === soulCrystalClientId && packet.code === 3).body,
    );
    assert.equal(soulPlayerInfo.storeGrade, 1);
    assert.equal(soulPlayerInfo.storeGp, 2);
    assert.equal(Number(soulPlayerInfo.fightingCapacity), soulRatingBefore + 21,
      'the 11-point socketed-gem ATK bonus is scaled by the captured 193% Battle Rating rate');
    const engravedHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.find((packet) => packet.clientId === soulCrystalClientId && packet.code === 113).body,
    );
    assert.equal(Number(engravedHero.totalPhyAttack), baselineHeroAttack + 11,
      'Soul Engraving refreshes the live hero stat packet along with PlayerMsg');
    const soulBagDelta = gameProto.item.ItemMovedListMsg.decode(
      received.find((packet) => packet.clientId === soulCrystalClientId && packet.code === 115).body,
    );
    assert.ok(soulBagDelta.moved.some((entry) => Number(entry.item.templateId) === 208014
      && Number(entry.item.count) === 38));
    const soulStateDb = new DatabaseSync(databasePath, { readOnly: true });
    let soulState = JSON.parse(soulStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    soulStateDb.close();
    assert.equal(soulState.storeGrade, 1);
    assert.equal(soulState.storeGp, 2);
    assert.equal(soulState.inventory.find((item) => Number(item.templateId) === 208014).count, 38);

    // A stale client quantity is rejected atomically and reconciles from the
    // persisted player and bag models without disconnecting the socket.
    const rejectedSoulClientId = send(8484, gameProto.item.ItemUseStoreReqMsg, { count: 39 });
    await waitFor(() => received.some((packet) => packet.clientId === rejectedSoulClientId && packet.code === 3)
      && received.some((packet) => packet.clientId === rejectedSoulClientId && packet.code === 115),
    child, diagnostics, 'rejected Soul Crystal state reconciliation');
    const rejectedSoulDb = new DatabaseSync(databasePath, { readOnly: true });
    soulState = JSON.parse(rejectedSoulDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const soulUseEvent = rejectedSoulDb.prepare("SELECT details_json FROM events WHERE name = 'soul-crystal-use-rejected'").get();
    rejectedSoulDb.close();
    assert.equal(soulState.storeGrade, 1);
    assert.equal(soulState.storeGp, 2);
    assert.equal(soulState.inventory.find((item) => Number(item.templateId) === 208014).count, 38);
    assert.equal(JSON.parse(soulUseEvent.details_json).reason, 'insufficient-soul-crystals');

    const heroOnlyDetail = await requestAndDecode({
      name: 'hero-only detail request', code: 8199, type: gameProto.simple.DetailReqMsg,
      payload: { otherId: accountId, itemInfo: false, armyInfo: false, heroInfo: true, pawnInfo: false },
    }, 4125, gameProto.simple.DetailRspMsg, (message) => {
      assert.equal(message.army.simpleHero.heroId, accountId);
      assert.equal(message.item.length, 0, 'itemInfo=false does not return the equipment list');
    });
    assert.equal(heroOnlyDetail.otherId, accountId);

    const missingDetail = await requestAndDecode({
      name: 'missing character detail request', code: 8199, type: gameProto.simple.DetailReqMsg,
      payload: { otherId: 2147483000, itemInfo: true, armyInfo: true, heroInfo: true, pawnInfo: true },
    }, 4125, gameProto.simple.DetailRspMsg, (message) => {
      assert.equal(message.otherId, 2147483000);
      assert.equal(message.item.length, 0);
      assert.equal(message.army, null, 'missing characters receive an empty detail response');
    });
    assert.equal(missingDetail.hideFashion, false);

    const freeBugleCount = await requestAndDecode({
      name: 'small bugle daily free-count lookup', code: 8705,
      type: gameProto.campaign.CampaignReqMsg, payload: {},
    }, 4500, gameProto.campaign.CampaignReqMsg, (message) => {
      assert.equal(message.paraInt1, 10);
    });
    assert.equal(freeBugleCount.paraInt1, 10);

    const freeWorldChatId = send(8198, gameProto.chat.ChatChannelMsg, {
      encodeMsg: 'Hello <script>alert(1)</script>',
    });
    await waitFor(() => received.some((packet) => packet.clientId === freeWorldChatId && packet.code === 4500)
      && received.some((packet) => packet.clientId === freeWorldChatId && packet.code === 83),
    child, diagnostics, 'free world chat and remaining count');
    const afterFreeChatCount = gameProto.campaign.CampaignReqMsg.decode(
      received.find((packet) => packet.clientId === freeWorldChatId && packet.code === 4500).body,
    );
    const freeWorldChat = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === freeWorldChatId && packet.code === 83).body,
    );
    assert.equal(afterFreeChatCount.paraInt1, 9, 'a free world message decrements the daily allowance once');
    assert.equal(freeWorldChat.channel, 10);
    assert.equal(freeWorldChat.encodeMsg, 'Hello &lt;script&gt;alert(1)&lt;/script&gt;',
      'chat markup is escaped before it reaches the client renderer');
    assert.equal(freeWorldChat.name, 'ObservedRequestProbe');

    const entityEncodedChatId = send(8198, gameProto.chat.ChatChannelMsg, {
      encodeMsg: '&lt;script&gt;encoded payload&lt;/script&gt;',
    });
    await waitFor(() => received.some((packet) => packet.clientId === entityEncodedChatId && packet.code === 4500)
      && received.some((packet) => packet.clientId === entityEncodedChatId && packet.code === 83),
    child, diagnostics, 'entity-encoded markup escaping');
    const entityEncodedChat = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === entityEncodedChatId && packet.code === 83).body,
    );
    assert.equal(entityEncodedChat.encodeMsg, '&amp;lt;script&amp;gt;encoded payload&amp;lt;/script&amp;gt;',
      'entity-encoded markup is escaped before the rich-text renderer can decode it');

    const tooLongChatId = send(8198, gameProto.chat.ChatChannelMsg, {
      encodeMsg: 'x'.repeat(181),
    });
    await waitFor(() => received.some((packet) => packet.clientId === tooLongChatId && packet.code === 83),
      child, diagnostics, 'overlength world chat rejection');
    assert.match(gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === tooLongChatId && packet.code === 83).body,
    ).encodeMsg, /too long/i);
    const countAfterRejectedChat = await requestAndDecode({
      name: 'free-count unchanged after rejected chat', code: 8705,
      type: gameProto.campaign.CampaignReqMsg, payload: {},
    }, 4500, gameProto.campaign.CampaignReqMsg, (message) => {
      assert.equal(message.paraInt1, 8);
    });
    assert.equal(countAfterRejectedChat.paraInt1, 8,
      'rejected chat does not spend the daily free-message allowance');

    const shopHistoryDb = new DatabaseSync(databasePath);
    const shopHistoryState = JSON.parse(shopHistoryDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const shopDay = new Date().toISOString().slice(0, 10);
    const shopDate = new Date(`${shopDay}T00:00:00.000Z`);
    const shopWeekDay = shopDate.getUTCDay() || 7;
    shopDate.setUTCDate(shopDate.getUTCDate() + 4 - shopWeekDay);
    const shopWeekYear = shopDate.getUTCFullYear();
    const shopWeek = `${shopWeekYear}-W${String(Math.ceil((((shopDate - new Date(Date.UTC(shopWeekYear, 0, 1))) / 86400000) + 1) / 7)).padStart(2, '0')}`;
    const shopMonth = shopDay.slice(0, 7);
    shopHistoryState.vipGrade = 0;
    shopHistoryState.shopPurchaseCounts = {
      daily: { [shopDay]: { 10001: 3 } },
      weekly: { [shopWeek]: { 10004: 2 } },
      monthly: { [shopMonth]: { 600001: 4 } },
    };
    shopHistoryDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(shopHistoryState), accountId);
    shopHistoryDb.close();
    const flashSaleId = send(8632, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === flashSaleId && packet.code === 4547),
      child, diagnostics, 'timed shop purchase-history refresh');
    const flashSale = gameProto.shop.ShopMsg.decode(
      received.find((packet) => packet.clientId === flashSaleId && packet.code === 4547).body,
    );
    assert.equal(Number(flashSale.hasDataInfo.find((entry) => Number(entry.itemId) === 10001).counts), 3,
      'daily purchase counts come from persisted player state');
    assert.equal(Number(flashSale.weeklyDataInfo.find((entry) => Number(entry.itemId) === 10004).counts), 2,
      'weekly purchase counts come from persisted player state');
    assert.equal(Number(flashSale.monthDataInfo.find((entry) => Number(entry.itemId) === 600001).counts), 4,
      'monthly purchase counts come from persisted player state');
    const shopHistoryCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    const shopHistoryAfter = JSON.parse(shopHistoryCheckDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    shopHistoryCheckDb.close();
    assert.deepEqual(shopHistoryAfter.shopPurchaseCounts, shopHistoryState.shopPurchaseCounts,
      'the refresh does not mutate saved purchase counters');
    assert.equal(typeof flashSale.refreshDate, 'string', 'the native refresh includes its timestamp');

    const discountCounterBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const discountCounterBefore = JSON.parse(discountCounterBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    discountCounterBeforeDb.close();
    const discountCounterId = send(8693, gameProto.shop.ShopMsg, {
      buyInfo: { goodId: 10001, count: 1, receiveId: 7, type: 1, isDiscount: true },
    });
    await waitFor(() => received.some((packet) => packet.clientId === discountCounterId && packet.code === 4599),
      child, diagnostics, 'timed discount purchase counter response');
    const discountCounter = gameProto.shop.ShopMsg.decode(received.find((packet) =>
      packet.clientId === discountCounterId && packet.code === 4599).body);
    assert.equal(Number(discountCounter.buyInfo.goodId), 10001);
    assert.equal(Number(discountCounter.buyInfo.count), 0,
      'an inactive timed discount reports no purchases');
    assert.equal(Number(discountCounter.buyInfo.receiveId), 7);
    const discountCounterAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const discountCounterAfter = JSON.parse(discountCounterAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    discountCounterAfterDb.close();
    assert.deepEqual(discountCounterAfter, discountCounterBefore,
      'the inactive discount counter query is read-only');

    const mineEntryStateBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineEntryStateBefore = JSON.parse(mineEntryStateBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    mineEntryStateBeforeDb.close();
    const mineEntryId = send(8633, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === mineEntryId && packet.code === 807),
      child, diagnostics, 'Mithril Mine entry room snapshot');
    const mineEntryRoom = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      received.find((packet) => packet.clientId === mineEntryId && packet.code === 807).body,
    );
    assert.equal(mineEntryRoom.mineList.length, 60,
      'entering the Mithril Mine serves the local room with all 60 mines');
    assert.equal(Number(mineEntryRoom.roomId), 1);
    assert.equal(received.some((packet) => packet.clientId === mineEntryId && packet.code === 111), false,
      'entering the Mithril Mine must not send the unavailable-group notice');
    const mineEntryStateAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineEntryStateAfter = JSON.parse(mineEntryStateAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const mineEntryUnhandled = mineEntryStateAfterDb.prepare(
      "SELECT 1 FROM events WHERE name='protocol-unhandled' AND json_extract(details_json, '$.code') = 8633",
    ).get();
    mineEntryStateAfterDb.close();
    assert.deepEqual(mineEntryStateAfter, mineEntryStateBefore,
      'entering the Mithril Mine room does not mutate local player state');
    assert.equal(mineEntryUnhandled, undefined, 'the request is explicitly routed');

    const selfChallengeBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const selfChallengeBefore = JSON.parse(selfChallengeBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    selfChallengeBeforeDb.close();
    const selfChallengeId = send(8635, gameProto.quest.QuestInfo, { templateId: 14001 });
    await waitFor(() => received.some((packet) => packet.clientId === selfChallengeId && packet.code === 111),
      child, diagnostics, 'self-challenge unavailable-service notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === selfChallengeId && packet.code === 111).body,
    ).encodeMsg, /needs its own encounter and reward settlement data/i);
    const selfChallengeAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const selfChallengeAfter = JSON.parse(selfChallengeAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const selfChallengeEvent = selfChallengeAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8635
      ORDER BY rowid DESC LIMIT 1`).get();
    const selfChallengeUnhandled = selfChallengeAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8635`).get();
    selfChallengeAfterDb.close();
    assert.deepEqual(selfChallengeAfter, selfChallengeBefore,
      'self-challenge fallback does not start combat or change progression');
    assert.equal(Number(JSON.parse(selfChallengeEvent.details_json).templateId), 14001,
      'the safe audit event retains only the typed quest template ID');
    assert.equal(selfChallengeUnhandled, undefined, 'the request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'self-challenge fallback keeps the socket open');

    const areaRewardBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const areaRewardBefore = JSON.parse(areaRewardBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    areaRewardBeforeDb.close();
    const areaRewardId = send(8637, gameProto.tollgate.RankInfoMsg, { index: 3 });
    await waitFor(() => received.some((packet) => packet.clientId === areaRewardId && packet.code === 111),
      child, diagnostics, 'Tollgate area reward unavailable-service notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === areaRewardId && packet.code === 111).body,
    ).encodeMsg, /not available in the local realm/i);
    const areaRewardAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const areaRewardAfter = JSON.parse(areaRewardAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const areaRewardEvent = areaRewardAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8637
      ORDER BY rowid DESC LIMIT 1`).get();
    const areaRewardUnhandled = areaRewardAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8637`).get();
    areaRewardAfterDb.close();
    assert.deepEqual(areaRewardAfter, areaRewardBefore,
      'missing Tollgate reward data does not grant items or update claims');
    assert.equal(Number(JSON.parse(areaRewardEvent.details_json).index), 3,
      'the safe event preserves the requested Tollgate area index');
    assert.equal(areaRewardUnhandled, undefined, 'the typed request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'area reward fallback keeps the socket open');

    const clientEventBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const clientEventBefore = JSON.parse(clientEventBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    clientEventBeforeDb.close();
    const clientEventId = send(8519, gameProto.clientevent.ClientEventReqMsg, {
      eventType: 7, eventData: 42,
    });
    let clientEvent;
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const rows = eventDb.prepare(`SELECT details_json FROM events
          WHERE name = 'client-event' ORDER BY id DESC LIMIT 20`).all();
        clientEvent = rows.map((row) => JSON.parse(row.details_json || '{}')).find((event) =>
          Number(event.userId) === Number(accountId)
          && Number(event.eventType) === 7 && Number(event.eventData) === 42);
        return Boolean(clientEvent);
      } finally { eventDb.close(); }
    }, child, diagnostics, `client event alias ${clientEventId}`);
    assert.equal(Number(clientEvent.eventType), 7);
    const clientEventAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const clientEventAfter = JSON.parse(clientEventAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const clientEventUnhandled = clientEventAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8519 LIMIT 1`).get();
    clientEventAfterDb.close();
    assert.deepEqual(clientEventAfter, clientEventBefore,
      'the one-way client telemetry event does not change player state');
    assert.equal(clientEventUnhandled, undefined,
      'the ClientEventReqMsg alias is routed independently from VIP Roulette');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the one-way client event leaves the game connection open');

    const vipRouletteBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const vipRouletteBefore = JSON.parse(vipRouletteBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    vipRouletteBeforeDb.close();
    const vipRouletteClientId = send(8519, gameProto.vip.VipRouletteMsg, { opType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === vipRouletteClientId
      && packet.code === 4415), child, diagnostics, 'VIP Roulette safe-decline response');
    const vipRouletteResponse = gameProto.vip.VipRouletteMsg.decode(received.find((packet) =>
      packet.clientId === vipRouletteClientId && packet.code === 4415).body);
    assert.equal(vipRouletteResponse.isStart, false);
    assert.equal(Number(vipRouletteResponse.opType), 0);
    await waitFor(() => received.some((packet) => packet.clientId === vipRouletteClientId
      && packet.code === 111), child, diagnostics, 'VIP Roulette unavailable notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === vipRouletteClientId && packet.code === 111).body).encodeMsg,
    /VIP Roulette is unavailable.*No attempt or item was consumed/i);
    const vipRouletteAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const vipRouletteAfter = JSON.parse(vipRouletteAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const vipRouletteService = vipRouletteAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored'
      AND json_extract(details_json, '$.service') = 'vip-roulette'
      ORDER BY id DESC LIMIT 1`).get();
    const vipRouletteUnhandled = vipRouletteAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8519 LIMIT 1`).get();
    vipRouletteAfterDb.close();
    assert.deepEqual(vipRouletteAfter, vipRouletteBefore,
      'VIP Roulette safe decline does not consume player resources or change event state');
    assert.ok(vipRouletteService, 'VIP Roulette decline records its unavailable local service');
    assert.equal(vipRouletteUnhandled, undefined,
      'the VipRouletteMsg alias is routed independently from client-event telemetry');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the VIP Roulette safe decline leaves the game connection open');

    const wishWallBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const wishWallBefore = JSON.parse(wishWallBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    wishWallBeforeDb.close();
    for (const [code, payload, expectedResponse] of [
      [8638, {}, 4553],
      [8639, { leftCount: 5, opType: 0 }, 4554],
      [8640, {}, 4553],
    ]) {
      const requestId = send(code, code === 8638 || code === 8640
        ? null : gameProto.vip.VipRouletteMsg, payload);
      await waitFor(() => received.some((packet) => packet.clientId === requestId
        && packet.code === expectedResponse), child, diagnostics, `Wish Wall ${code} empty native response`);
      const nativeResponse = gameProto.vip.VipRouletteMsg.decode(received.find((packet) =>
        packet.clientId === requestId && packet.code === expectedResponse).body);
      assert.deepEqual(nativeResponse.openIndex || [], [], `Wish Wall ${code} returns no card outcomes`);
      assert.deepEqual(nativeResponse.takeItem || [], [], `Wish Wall ${code} grants no unconfigured rewards`);
      assert.equal(Number(nativeResponse.leftCount), 0);
      await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 111),
        child, diagnostics, `Wish Wall ${code} unavailable-catalog notice`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === requestId && packet.code === 111).body).encodeMsg,
      /reward table.*not included/i);
    }
    const wishWallAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const wishWallAfter = JSON.parse(wishWallAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const wishWallUnhandled = Number(wishWallAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN (8638,8639,8640)`).get().count);
    wishWallAfterDb.close();
    assert.deepEqual(wishWallAfter, wishWallBefore,
      'Wish Wall fallback leaves horns, Balens, inventory, and claim state unchanged');
    assert.equal(wishWallUnhandled, 0, 'all Wish Wall requests have explicit safe routes');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Wish Wall fallbacks keep the socket open');

    const repeatRewardBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const repeatRewardBefore = JSON.parse(repeatRewardBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    repeatRewardBeforeDb.close();
    const repeatRewardId = send(8730, gameProto.simple.PropertyMsg, { param1: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === repeatRewardId && packet.code === 111),
      child, diagnostics, 'Ring Task immediate-completion unavailable-data notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === repeatRewardId && packet.code === 111).body).encodeMsg,
    /Ring Task rewards need the offer-reward catalog and claim\/progress ledger/i);
    const repeatRewardAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const repeatRewardAfter = JSON.parse(repeatRewardAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const repeatRewardEvent = repeatRewardAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8730
      ORDER BY rowid DESC LIMIT 1`).get();
    const repeatRewardUnhandled = repeatRewardAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8730`).get();
    repeatRewardAfterDb.close();
    assert.deepEqual(repeatRewardAfter, repeatRewardBefore,
      'Ring Task immediate completion does not update progress or grant reward');
    assert.equal(Number(JSON.parse(repeatRewardEvent.details_json).param1), 1,
      'the safe audit event retains the client immediate-completion selector');
    assert.equal(repeatRewardUnhandled, undefined, 'the active request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Ring Task fallback keeps the socket open');

    const collectionBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const collectionBefore = JSON.parse(collectionBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    collectionBeforeDb.close();
    const collectionFinishId = send(8733, gameProto.simple.PropertyMsg, { param1: 42 });
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return Boolean(eventDb.prepare(`SELECT 1 FROM events WHERE name='local-service-ignored'
          AND json_extract(details_json, '$.code') = 8733 AND json_extract(details_json, '$.nodeId') = 42`).get());
      } finally { eventDb.close(); }
    }, child, diagnostics, 'Space collection completion audit event');
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(received.some((packet) => packet.clientId === collectionFinishId), false,
      'the fire-and-forget completion does not send an unsolicited failure after the client animation');
    const collectionAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const collectionAfter = JSON.parse(collectionAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const collectionEvent = JSON.parse(collectionAfterDb.prepare(`SELECT details_json FROM events
      WHERE name='local-service-ignored' AND json_extract(details_json, '$.code') = 8733
      ORDER BY rowid DESC LIMIT 1`).get().details_json);
    const collectionUnhandled = collectionAfterDb.prepare(`SELECT 1 FROM events
      WHERE name='protocol-unhandled' AND json_extract(details_json, '$.code') = 8733`).get();
    collectionAfterDb.close();
    assert.deepEqual(collectionAfter, collectionBefore,
      'the missing collection reward contract grants no items or progress');
    assert.equal(Number(collectionEvent.nodeId), 42);
    assert.equal(collectionUnhandled, undefined, 'the client packet is handled intentionally');
    assert.equal(socket.readyState, WebSocket.OPEN, 'collection completion keeps the socket open');

    for (const request of [
      { opType: 1 },
      { opType: 2, refreshType: true, payType: 1 },
      { opType: 3, index: 1, payType: 1 },
      { opType: 4, index: 1, isReward: true },
      { opType: 5, index: 1 },
      { opType: 6 },
    ]) {
      const lostTreasureBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
      const lostTreasureBefore = JSON.parse(lostTreasureBeforeDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state);
      lostTreasureBeforeDb.close();
      const lostTreasureId = send(8744, gameProto.treasuremap.PlayerTreasureMsg, request);
      await waitFor(() => received.some((packet) => packet.clientId === lostTreasureId && packet.code === 111),
        child, diagnostics, `legacy Lost Treasure op ${request.opType} unavailable-data notice`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === lostTreasureId && packet.code === 111).body).encodeMsg,
      /legacy feature with no local map, operation, or reward data/i);
      const lostTreasureAfterDb = new DatabaseSync(databasePath, { readOnly: true });
      const lostTreasureAfter = JSON.parse(lostTreasureAfterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state);
      const lostTreasureEvent = lostTreasureAfterDb.prepare(`SELECT details_json FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8744
        ORDER BY rowid DESC LIMIT 1`).get();
      const lostTreasureUnhandled = lostTreasureAfterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8744`).get();
      lostTreasureAfterDb.close();
      assert.deepEqual(lostTreasureAfter, lostTreasureBefore,
        `legacy Lost Treasure op ${request.opType} spends no items or changes map progress`);
      const lostTreasureSummary = JSON.parse(lostTreasureEvent.details_json);
      for (const field of ['opType', 'index', 'refreshType', 'payType']) {
        assert.equal(Number(lostTreasureSummary[field]) || 0, Number(request[field]) || 0,
          `the safe event preserves Lost Treasure ${field} for op ${request.opType}`);
      }
      assert.equal(Boolean(lostTreasureSummary.isReward), Boolean(request.isReward),
        `the safe event preserves Lost Treasure isReward for op ${request.opType}`);
      assert.equal(lostTreasureUnhandled, undefined, 'the request is explicitly routed');
      assert.equal(socket.readyState, WebSocket.OPEN,
        `legacy Lost Treasure op ${request.opType} keeps the socket open`);
    }

    const treasureReinforceBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const treasureReinforceBefore = JSON.parse(treasureReinforceBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    treasureReinforceBeforeDb.close();
    const treasureReinforceId = send(8745, gameProto.guildcampaign.GuildMsg, {
      param1: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === treasureReinforceId && packet.code === 111),
      child, diagnostics, 'Lost Treasure reinforcement unavailable-service notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === treasureReinforceId && packet.code === 111).body).encodeMsg,
    /shared battle and reinforcement roster/i);
    const treasureReinforceAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const treasureReinforceAfter = JSON.parse(treasureReinforceAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const treasureReinforceEvent = treasureReinforceAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8745
      ORDER BY rowid DESC LIMIT 1`).get();
    const treasureReinforceUnhandled = treasureReinforceAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8745`).get();
    treasureReinforceAfterDb.close();
    assert.deepEqual(treasureReinforceAfter, treasureReinforceBefore,
      'unsupported reinforcement does not alter troops, items, or progression');
    assert.equal(Number(JSON.parse(treasureReinforceEvent.details_json).param1), friendAccountId,
      'the safe audit event retains the requested reinforcement target user ID');
    assert.equal(treasureReinforceUnhandled, undefined, 'the reinforcement request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'the reinforcement fallback keeps the socket open');

    for (const [tollgateCode, payload, expectedCode] of [
      [8753, { type: 0 }, 8753],
      [8755, { type: 0, tarUserId: accountId + 1 }, 8755],
    ]) {
      const tollgateBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
      const tollgateBefore = JSON.parse(tollgateBeforeDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      tollgateBeforeDb.close();
      const tollgateId = send(tollgateCode, gameProto.player.ChallengeMsg, payload);
      await waitFor(() => received.some((packet) => packet.clientId === tollgateId && packet.code === 111),
        child, diagnostics, `Tollgate ${tollgateCode} unavailable-data notice`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === tollgateId && packet.code === 111).body).encodeMsg,
      /Tollgate has no matching local area, progress, opponent, or reward data/i);
      const tollgateAfterDb = new DatabaseSync(databasePath, { readOnly: true });
      const tollgateAfter = JSON.parse(tollgateAfterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const tollgateEvent = tollgateAfterDb.prepare(`SELECT details_json FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = ?
        ORDER BY rowid DESC LIMIT 1`).get(expectedCode);
      const tollgateUnhandled = tollgateAfterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = ?`).get(expectedCode);
      tollgateAfterDb.close();
      assert.deepEqual(tollgateAfter, tollgateBefore,
        `Tollgate ${tollgateCode} does not grant items or progress without release data`);
      assert.equal(Number(JSON.parse(tollgateEvent.details_json).type), 0);
      assert.equal(tollgateUnhandled, undefined, `Tollgate ${tollgateCode} is explicitly routed`);
      assert.equal(socket.readyState, WebSocket.OPEN, `Tollgate ${tollgateCode} keeps the socket open`);
    }

    const vipCustomBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const vipCustomBefore = JSON.parse(vipCustomBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    vipCustomBeforeDb.close();
    const vipCustomId = send(8756, null);
    await waitFor(() => received.some((packet) => packet.clientId === vipCustomId && packet.code === 111),
      child, diagnostics, 'VIP Custom unavailable-entitlement notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === vipCustomId && packet.code === 111).body).encodeMsg,
    /VIP Custom requires a local VIP progression and entitlement contract/i);
    const vipCustomAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const vipCustomAfter = JSON.parse(vipCustomAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const vipCustomEvent = vipCustomAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8756
      ORDER BY rowid DESC LIMIT 1`).get();
    const vipCustomUnhandled = vipCustomAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8756`).get();
    vipCustomAfterDb.close();
    assert.deepEqual(vipCustomAfter, vipCustomBefore,
      'VIP Custom does not grant entitlements, items, or currency without local settlement data');
    assert.equal(JSON.parse(vipCustomEvent.details_json).reason,
      'vip-custom-add-provider-and-vip-exp-settlement-unavailable');
    assert.equal(vipCustomUnhandled, undefined, 'VIP Custom is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'VIP Custom fallback keeps the socket open');

    const supportQueryBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const supportQueryBefore = JSON.parse(supportQueryBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    supportQueryBeforeDb.close();
    const supportQueryId = send(8758, null);
    await waitFor(() => received.some((packet) => packet.clientId === supportQueryId && packet.code === 4870),
      child, diagnostics, 'customer support reply-status response');
    const supportQueryReply = gameProto.customer.CustomerIsReplyMsg.decode(received.find((packet) =>
      packet.clientId === supportQueryId && packet.code === 4870).body);
    assert.equal(Boolean(supportQueryReply.isreply), false,
      'without an external support provider, the native reply-status response is false');
    const supportQueryAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const supportQueryAfter = JSON.parse(supportQueryAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const supportQueryUnhandled = supportQueryAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8758`).get();
    supportQueryAfterDb.close();
    assert.deepEqual(supportQueryAfter, supportQueryBefore, 'the read-only support query changes no player state');
    assert.equal(supportQueryUnhandled, undefined, 'customer support status query is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'customer support status query keeps the socket open');

    const uiPlayBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlayBefore = JSON.parse(uiPlayBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    uiPlayBeforeDb.close();
    const uiPlayClaimId = send(8757, gameProto.uiplay.UiPlayChallengeMsg, {
      op: 1, playId: 100, levelID: 1000001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === uiPlayClaimId && packet.code === 111),
      child, diagnostics, 'UIPlay first-clear eligibility notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === uiPlayClaimId && packet.code === 111).body).encodeMsg,
    /that battle is locked for this character/i);
    const uiPlayAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlayAfter = JSON.parse(uiPlayAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const uiPlayUnhandled = uiPlayAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8757`).get();
    uiPlayAfterDb.close();
    assert.deepEqual(uiPlayAfter, uiPlayBefore,
      'an ineligible UIPlay first-clear claim changes no items, currency, or progression');
    assert.equal(uiPlayUnhandled, undefined, 'UIPlay challenge request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'UIPlay eligibility rejection keeps the socket open');

    // Exercise the playable request contract through battle settlement and
    // first-clear claim, not only the locked-stage guard above.
    const uiPlayGradeDb = new DatabaseSync(databasePath);
    const uiPlayCombatState = JSON.parse(uiPlayGradeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const uiPlayBattleGear = [2019101, 2019104, 2019103, 2019106, 2019117, 2019118]
      .map((templateId, pos) => ({
        id: `uiplay-battle-gear-${pos + 1}`,
        templateId,
        count: 1,
        pos,
        bagType: 4,
        objectId: accountId,
        strengthenGrade: 100,
      }));
    uiPlayCombatState.inventory = [
      ...(Array.isArray(uiPlayCombatState.inventory) ? uiPlayCombatState.inventory : []),
      ...uiPlayBattleGear,
    ];
    uiPlayGradeDb.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(uiPlayCombatState), accountId);
    uiPlayGradeDb.close();
    const uiPlayBattleClientId = send(8757, gameProto.uiplay.UiPlayChallengeMsg, {
      op: 0, playId: 100, levelID: 1000001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === uiPlayBattleClientId
      && packet.code === 157), child, diagnostics, 'UIPlay battle prepare');
    const uiPlayPrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) =>
      packet.clientId === uiPlayBattleClientId && packet.code === 157).body);
    assert.ok(uiPlayPrepare.battleId);
    assert.equal(Number(uiPlayPrepare.battleType), 40,
      'UIPlay battle entry uses the native UIPlay battle type');
    const uiPlayLoadClientId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: uiPlayPrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === uiPlayLoadClientId
      && packet.code === 156), child, diagnostics, 'UIPlay battle start after asset load');
    const uiPlayAutoModeClientId = send(10020, gameProto.battle.AttackModeMsg, {
      battleId: uiPlayPrepare.battleId,
      armyId: accountId,
      serverName: 'Local Realm',
      mode: 1,
    });
    send(10508, gameProto.battle.BattleReqMsg, {
      battleId: uiPlayPrepare.battleId, otherObj: 0,
    });
    const uiPlayReportMatches = (packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(uiPlayPrepare.battleId);
    await waitFor(() => received.some(uiPlayReportMatches), child, diagnostics,
      'UIPlay battle result settlement', 12000);
    const uiPlayReport = gameProto.battle.BattleReportMsg.decode(
      received.find(uiPlayReportMatches).body,
    );
    assert.equal(Number(uiPlayReport.battleResult), 1,
      'the release-backed combat profile wins the valid first UIPlay stage');
    const uiPlaySettledDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlaySettledState = JSON.parse(uiPlaySettledDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const uiPlayFinishEvent = uiPlaySettledDb.prepare(`SELECT details_json FROM events
      WHERE name = 'uiplay-battle-finished' AND json_extract(details_json, '$.battleId') = ?
      ORDER BY rowid DESC LIMIT 1`).get(String(uiPlayPrepare.battleId));
    uiPlaySettledDb.close();
    const uiPlayFinishDetails = JSON.parse(uiPlayFinishEvent.details_json);
    assert.ok(Array.isArray(uiPlayFinishDetails.rewards) && uiPlayFinishDetails.rewards.length > 0,
      'the released winning UIPlay stage grants its configured normal reward');
    const uiPlayNormalGold = uiPlayFinishDetails.rewards
      .filter((drop) => Number(drop.itemId) === -100)
      .reduce((sum, drop) => sum + Number(drop.count), 0);
    assert.equal(Number(uiPlaySettledState.gold) - Number(uiPlayBefore.gold), uiPlayNormalGold,
      'the configured normal UIPlay Gold reward reaches the character balance');
    const uiPlayExpectedNormalItems = new Map();
    for (const drop of uiPlayFinishDetails.rewards) {
      const itemId = Number(drop.itemId);
      if (itemId <= 0) continue;
      uiPlayExpectedNormalItems.set(itemId,
        (uiPlayExpectedNormalItems.get(itemId) || 0) + Number(drop.count));
    }
    for (const [itemId, expectedCount] of uiPlayExpectedNormalItems) {
      const count = (state) => (state.inventory || [])
        .filter((item) => Number(item.templateId) === itemId)
        .reduce((sum, item) => sum + Number(item.count), 0);
      assert.equal(count(uiPlaySettledState) - count(uiPlayBefore), expectedCount,
        `the configured normal UIPlay item reward ${itemId} reaches inventory`);
    }
    assert.deepEqual((uiPlayReport.baseItem || []).map((item) => ({
      templateId: Number(item.templateId), count: Number(item.count),
    })).sort((left, right) => left.templateId - right.templateId),
    [...uiPlayExpectedNormalItems].map(([templateId, count]) => ({ templateId, count }))
      .sort((left, right) => left.templateId - right.templateId),
    'the native battle result shows the exact item rewards granted');
    assert.equal(Number(uiPlayFinishDetails.playId), 100);
    assert.equal(Number(uiPlayFinishDetails.levelId), 1000001);
    assert.equal(Boolean(uiPlayFinishDetails.rewardConfigured), true);
    assert.equal(Boolean(uiPlayFinishDetails.rewardGrantFailed), false);
    assert.deepEqual(uiPlaySettledState.uiPlayProgress.plays['100'].clearedLevelSorts, [1]);
    assert.equal(Number(uiPlaySettledState.uiPlayProgress.plays['100'].levelSort),
      1,
    'UIPlay progression advances only after a real win');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'UIPlay battle load and settlement keep the game socket open');
    assert.ok(uiPlayAutoModeClientId > uiPlayLoadClientId);

    const uiPlayClaimBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlayClaimBefore = JSON.parse(uiPlayClaimBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    uiPlayClaimBeforeDb.close();
    const uiPlayFirstClaimClientId = send(8757, gameProto.uiplay.UiPlayChallengeMsg, {
      op: 1, playId: 100, levelID: 1000001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === uiPlayFirstClaimClientId
      && [111, 4744].includes(packet.code)), child, diagnostics, 'UIPlay first-clear claim response');
    const uiPlayFirstClaimResponse = received.find((packet) =>
      packet.clientId === uiPlayFirstClaimClientId && [111, 4744].includes(packet.code));
    assert.ok(uiPlayFirstClaimResponse,
      `UIPlay claim ${uiPlayFirstClaimClientId} returned no correlated response; `
      + `packets=${received.slice(-20).map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
    assert.equal(uiPlayFirstClaimResponse.code, 4744,
      uiPlayFirstClaimResponse.code === 111
        ? gameProto.chat.ChatChannelMsg.decode(uiPlayFirstClaimResponse.body).encodeMsg
        : 'UIPlay first-clear claim returns its native progression refresh');
    const uiPlayClaimAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlayClaimAfter = JSON.parse(uiPlayClaimAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const uiPlayClaimEvent = uiPlayClaimAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'uiplay-first-clear-reward-claimed'
        AND json_extract(details_json, '$.playId') = 100
        AND json_extract(details_json, '$.levelId') = 1000001
      ORDER BY rowid DESC LIMIT 1`).get();
    uiPlayClaimAfterDb.close();
    assert.ok(uiPlayClaimEvent, 'the configured first-clear reward is recorded after claim');
    const uiPlayClaimDrops = JSON.parse(uiPlayClaimEvent.details_json).rewards;
    assert.ok(Array.isArray(uiPlayClaimDrops) && uiPlayClaimDrops.length > 0);
    assert.deepEqual(uiPlayClaimAfter.uiPlayProgress.plays['100'].firstRewardSet, [1]);
    for (const drop of uiPlayClaimDrops) {
      if (Number(drop.itemId) === -100) {
        assert.equal(Number(uiPlayClaimAfter.gold) - Number(uiPlayClaimBefore.gold), Number(drop.count),
          'UIPlay Gold first-clear rewards reach the character balance');
      } else {
        const beforeCount = (uiPlayClaimBefore.inventory || [])
          .filter((item) => Number(item.templateId) === Number(drop.itemId))
          .reduce((sum, item) => sum + Number(item.count), 0);
        const afterCount = (uiPlayClaimAfter.inventory || [])
          .filter((item) => Number(item.templateId) === Number(drop.itemId))
          .reduce((sum, item) => sum + Number(item.count), 0);
        assert.equal(afterCount - beforeCount, Number(drop.count),
          `UIPlay first-clear item ${drop.itemId} matches its configured grant`);
      }
    }
    const uiPlayDuplicateClientId = send(8757, gameProto.uiplay.UiPlayChallengeMsg, {
      op: 1, playId: 100, levelID: 1000001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === uiPlayDuplicateClientId
      && packet.code === 111), child, diagnostics, 'UIPlay duplicate claim rejection');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === uiPlayDuplicateClientId && packet.code === 111).body).encodeMsg,
    /already been claimed/i);
    const uiPlayDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const uiPlayDuplicateState = JSON.parse(uiPlayDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const uiPlayClaimEventCount = Number(uiPlayDuplicateDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'uiplay-first-clear-reward-claimed'
        AND json_extract(details_json, '$.playId') = 100
        AND json_extract(details_json, '$.levelId') = 1000001`).get().count);
    uiPlayDuplicateDb.close();
    assert.deepEqual(uiPlayDuplicateState, uiPlayClaimAfter,
      'a duplicate UIPlay first-clear request cannot grant the reward twice');
    assert.equal(uiPlayClaimEventCount, 1);
    const uiPlayRestoreDb = new DatabaseSync(databasePath);
    uiPlayRestoreDb.prepare('UPDATE accounts SET grade = 12, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(uiPlayBefore), accountId);
    uiPlayRestoreDb.close();

    const chargeStatusBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const chargeStatusBefore = JSON.parse(chargeStatusBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    chargeStatusBeforeDb.close();
    const chargeStatusId = send(8798, gameProto.mall.ChargeOrderStatus, {
      orderId: 'local-integration-order', status: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === chargeStatusId && packet.code === 111),
      child, diagnostics, 'payment-order provider unavailable notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === chargeStatusId && packet.code === 111).body).encodeMsg,
    /Payment order status cannot be verified because no external charge provider is connected/i);
    const chargeStatusAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const chargeStatusAfter = JSON.parse(chargeStatusAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const chargeStatusEvent = chargeStatusAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8798
      ORDER BY rowid DESC LIMIT 1`).get();
    const chargeStatusUnhandled = chargeStatusAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8798`).get();
    chargeStatusAfterDb.close();
    assert.deepEqual(chargeStatusAfter, chargeStatusBefore,
      'payment status checks cannot change purchase, payment, or reward state');
    assert.equal(JSON.parse(chargeStatusEvent.details_json).orderIdPresent, true);
    assert.equal(Number(JSON.parse(chargeStatusEvent.details_json).status), 1);
    assert.equal(JSON.stringify(chargeStatusEvent).includes('local-integration-order'), false,
      'the private payment order identifier is not retained in the audit event');
    assert.equal(chargeStatusUnhandled, undefined, 'payment status query is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'payment status fallback keeps the socket open');

    for (const [monopolyCode, proto, payload] of [
      [8812, gameProto.campaign.RollDiceMsg, { type: 1, point: 6 }],
      [8815, gameProto.campaign.TriggerEventMsg, { userId: accountId, param1: 1, param2: 2 }],
      [8817, gameProto.campaign.TriggerEventMsg, { userId: accountId, param1: 1, param2: 2 }],
    ]) {
      const monopolyBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
      const monopolyBefore = JSON.parse(monopolyBeforeDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      monopolyBeforeDb.close();
      const monopolyId = send(monopolyCode, proto, payload);
      await waitFor(() => received.some((packet) => packet.clientId === monopolyId && packet.code === 111),
        child, diagnostics, `Monopoly ${monopolyCode} unavailable-board notice`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === monopolyId && packet.code === 111).body).encodeMsg,
      /legacy Monopoly Campaign route has no matching local board instance/i);
      const monopolyAfterDb = new DatabaseSync(databasePath, { readOnly: true });
      const monopolyAfter = JSON.parse(monopolyAfterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const monopolyEvent = monopolyAfterDb.prepare(`SELECT details_json FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = ?
        ORDER BY rowid DESC LIMIT 1`).get(monopolyCode);
      const monopolyUnhandled = monopolyAfterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = ?`).get(monopolyCode);
      monopolyAfterDb.close();
      assert.deepEqual(monopolyAfter, monopolyBefore,
        `Monopoly ${monopolyCode} does not change board, currency, items, or progress`);
      assert.ok(monopolyEvent, `Monopoly ${monopolyCode} records the explicit fallback reason`);
      assert.equal(monopolyUnhandled, undefined, `Monopoly ${monopolyCode} is explicitly routed`);
      assert.equal(socket.readyState, WebSocket.OPEN, `Monopoly ${monopolyCode} keeps the socket open`);
    }

    const mineCooldownBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineCooldownBefore = JSON.parse(mineCooldownBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    mineCooldownBeforeDb.close();
    const mineCooldownId = send(8852, gameProto.player.PayTypeMsg, { payType: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === mineCooldownId && packet.code === 111),
      child, diagnostics, 'Treasure Mine cooldown unavailable-ledger notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === mineCooldownId && packet.code === 111).body).encodeMsg,
    /Treasure Mine cooldown acceleration needs the mine battle service/i);
    const mineCooldownAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineCooldownAfter = JSON.parse(mineCooldownAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const mineCooldownEvent = mineCooldownAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8852
      ORDER BY rowid DESC LIMIT 1`).get();
    const mineCooldownUnhandled = mineCooldownAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8852`).get();
    mineCooldownAfterDb.close();
    assert.deepEqual(mineCooldownAfter, mineCooldownBefore,
      'unsupported cooldown acceleration spends no Balens or mine resources');
    assert.equal(Number(JSON.parse(mineCooldownEvent.details_json).payType), 1);
    assert.equal(mineCooldownUnhandled, undefined, 'Treasure Mine cooldown is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Treasure Mine cooldown fallback keeps the socket open');

    const mineCancelBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineCancelBefore = JSON.parse(mineCancelBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    mineCancelBeforeDb.close();
    const mineCancelId = send(8859, gameProto.building.BuildingReqMsg, { orderId: 7 });
    await waitFor(() => received.some((packet) => packet.clientId === mineCancelId && packet.code === 111),
      child, diagnostics, 'Treasure Mine cancellation unavailable-ledger notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === mineCancelId && packet.code === 111).body).encodeMsg,
    /Treasure Mine cancellation needs the authoritative occupation ledger/i);
    const mineCancelAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const mineCancelAfter = JSON.parse(mineCancelAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const mineCancelEvent = mineCancelAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8859
      ORDER BY rowid DESC LIMIT 1`).get();
    const mineCancelUnhandled = mineCancelAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8859`).get();
    mineCancelAfterDb.close();
    assert.deepEqual(mineCancelAfter, mineCancelBefore,
      'unsupported cancellation changes no mine ownership or player resources');
    assert.equal(Number(JSON.parse(mineCancelEvent.details_json).orderId), 7);
    assert.equal(mineCancelUnhandled, undefined, 'Treasure Mine cancellation is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Treasure Mine cancellation fallback keeps the socket open');

    const translationBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const translationBefore = JSON.parse(translationBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    translationBeforeDb.close();
    const privateTranslationText = '<b>Private chat sample</b>';
    const translationId = send(8861, gameProto.translate.TranslateReqMsg, {
      reqid: 'private-translation-request', content: privateTranslationText,
    });
    await waitFor(() => received.some((packet) => packet.clientId === translationId && packet.code === 4745),
      child, diagnostics, 'native translation provider unavailable response');
    const translationResponse = gameProto.translate.TranslateRespMsg.decode(received.find((packet) =>
      packet.clientId === translationId && packet.code === 4745).body);
    assert.equal(translationResponse.reqid, 'private-translation-request');
    assert.equal(Number(translationResponse.code), 503);
    assert.match(translationResponse.errorMsg,
      /Chat translation is unavailable because no translation provider is connected/i);
    assert.equal(translationResponse.content, '', 'the server does not echo private chat text');
    assert.equal(received.some((packet) => packet.clientId === translationId && packet.code === 111), false,
      'the native callback replaces the unrelated generic notice');
    const translationAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const translationAfter = JSON.parse(translationAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const translationEvent = translationAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8861
      ORDER BY rowid DESC LIMIT 1`).get();
    const translationUnhandled = translationAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8861`).get();
    translationAfterDb.close();
    const translationDetails = JSON.parse(translationEvent.details_json);
    assert.deepEqual(translationAfter, translationBefore, 'translation fallback does not edit chat or player state');
    assert.equal(translationDetails.requestIdPresent, true);
    assert.equal(Number(translationDetails.contentLength), Buffer.byteLength(privateTranslationText, 'utf8'));
    assert.equal(JSON.stringify(translationEvent).includes(privateTranslationText), false,
      'private chat text is not retained in the event stream');
    assert.equal(JSON.stringify(translationEvent).includes('private-translation-request'), false,
      'translation request ID is not retained in the event stream');
    assert.equal(translationUnhandled, undefined, 'translation query is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'translation fallback keeps the socket open');

    const shareStatusId = send(8863, null);
    await waitFor(() => received.some((packet) => packet.clientId === shareStatusId && packet.code === 4848),
      child, diagnostics, 'share reward status response');
    assert.equal(Boolean(gameProto.seventarget.ShareRewardInfo.decode(received.find((packet) =>
      packet.clientId === shareStatusId && packet.code === 4848).body).hasReward), false,
    'local realm reports no share reward without verifiable external proof');
    const ratingText = 'Local store rating integration feedback';
    const ratingId = send(8864, gameProto.storeratings.StoreRatingsReport, {
      rating: 5, comment: ratingText,
    });
    await waitFor(() => received.some((packet) => packet.clientId === ratingId && packet.code === 4850),
      child, diagnostics, 'store rating feedback response');
    assert.equal(Number(gameProto.storeratings.StoreRatingsResp.decode(received.find((packet) =>
      packet.clientId === ratingId && packet.code === 4850).body).result), 1,
    'valid store feedback is accepted locally');
    const ratingEventDb = new DatabaseSync(databasePath, { readOnly: true });
    const ratingEvent = ratingEventDb.prepare(`SELECT details_json FROM events
      WHERE name = 'store-rating-report' ORDER BY rowid DESC LIMIT 1`).get();
    const ratingUnhandled = ratingEventDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8864`).get();
    ratingEventDb.close();
    assert.equal(Number(JSON.parse(ratingEvent.details_json).rating), 5);
    assert.equal(JSON.parse(ratingEvent.details_json).comment, ratingText);
    assert.equal(ratingUnhandled, undefined, 'local feedback has no unhandled packet');
    const microStatusId = send(8865, null);
    await waitFor(() => received.some((packet) => packet.clientId === microStatusId && packet.code === 4851),
      child, diagnostics, 'micro-terminal reward status response');
    assert.equal(Boolean(gameProto.microterminal.MicroTerminalInfo.decode(received.find((packet) =>
      packet.clientId === microStatusId && packet.code === 4851).body).hasReward), false,
    'local realm reports no micro-terminal reward without platform eligibility');
    assert.equal(socket.readyState, WebSocket.OPEN, 'platform status and feedback requests keep the socket open');

    const petSuccinctBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const petSuccinctBefore = JSON.parse(petSuccinctBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    petSuccinctBeforeDb.close();
    const petSuccinctId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 999999, bagType: 28, pos: 0, op: 99,
    });
    await waitFor(() => received.some((packet) => packet.clientId === petSuccinctId && packet.code === 4501),
      child, diagnostics, 'Sylph equipment operation response');
    const petSuccinctReply = gameProto.pet.PetEquipRefreshRspMsg.decode(received.find((packet) =>
      packet.clientId === petSuccinctId && packet.code === 4501).body);
    assert.equal(Number(petSuccinctReply.op), 99);
    assert.equal(Boolean(petSuccinctReply.result), false);
    assert.equal(Number(petSuccinctReply.objectId), 999999);
    const petSuccinctAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const petSuccinctAfter = JSON.parse(petSuccinctAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const petSuccinctUnhandled = petSuccinctAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8866`).get();
    petSuccinctAfterDb.close();
    assert.deepEqual(petSuccinctAfter, petSuccinctBefore,
      'invalid Sylph equipment operations change no gear, items, or resources');
    assert.equal(petSuccinctUnhandled, undefined, 'Sylph equipment request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Sylph equipment rejection keeps the socket open');

    const honorEquipmentBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const honorEquipmentBefore = JSON.parse(honorEquipmentBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    honorEquipmentBeforeDb.close();
    const honorEquipmentId = send(8877, gameProto.simple.HonorEquipReq, { param1: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === honorEquipmentId && packet.code === 4556)
      && received.some((packet) => packet.clientId === honorEquipmentId && packet.code === 111),
    child, diagnostics, 'Honor equipment native rejection refresh');
    gameProto.simple.HonorEquipInfoMsg.decode(received.find((packet) =>
      packet.clientId === honorEquipmentId && packet.code === 4556).body);
    const honorEquipmentAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const honorEquipmentAfter = JSON.parse(honorEquipmentAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const honorEquipmentEvent = honorEquipmentAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'honor-equipment-action-rejected' ORDER BY rowid DESC LIMIT 1`).get();
    const honorEquipmentUnhandled = honorEquipmentAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8877`).get();
    honorEquipmentAfterDb.close();
    assert.deepEqual(honorEquipmentAfter, honorEquipmentBefore,
      'ineligible Honor ascent changes no honor, Gold, or items');
    assert.equal(Number(JSON.parse(honorEquipmentEvent.details_json).operation), 2);
    assert.equal(honorEquipmentUnhandled, undefined, 'Honor equipment request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Honor rejection keeps the socket open');

    const honorSuccessSeedDb = new DatabaseSync(databasePath);
    const honorSuccessSeed = JSON.parse(honorSuccessSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    honorSuccessSeed.geste = 1000;
    honorSuccessSeed.honor = 1000;
    honorSuccessSeed.gold = 50000;
    honorSuccessSeed.honorEquipLevel = 0;
    honorSuccessSeed.honorEquipStage = 0;
    const honorOccupiedPositions = new Set((honorSuccessSeed.inventory || [])
      .filter((item) => Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0)
      .map((item) => Number(item.pos)));
    let honorMaterialPosition = 0;
    while (honorOccupiedPositions.has(honorMaterialPosition)) honorMaterialPosition += 1;
    honorSuccessSeed.inventory.push({ id: 8877001, templateId: 208001, count: 100,
      pos: honorMaterialPosition, bagType: 1, objectId: 0, bind: false, used: false });
    honorSuccessSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(honorSuccessSeed), accountId);
    honorSuccessSeedDb.close();
    const honorAscendId = send(8877, gameProto.simple.HonorEquipReq, { param1: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === honorAscendId && packet.code === 4556)
      && received.some((packet) => packet.clientId === honorAscendId && packet.code === 3),
    child, diagnostics, 'Honor equipment stage success refresh');
    const honorAscendInfo = gameProto.simple.HonorEquipInfoMsg.decode(received.find((packet) =>
      packet.clientId === honorAscendId && packet.code === 4556).body);
    assert.equal(Number(honorAscendInfo.stage), 1,
      'the native Honor snapshot advances to the release-defined first rank');
    const honorLevelId = send(8877, gameProto.simple.HonorEquipReq, { param1: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === honorLevelId && packet.code === 4556)
      && received.some((packet) => packet.clientId === honorLevelId && packet.code === 3),
    child, diagnostics, 'Honor equipment level success refresh');
    const honorLevelInfo = gameProto.simple.HonorEquipInfoMsg.decode(received.find((packet) =>
      packet.clientId === honorLevelId && packet.code === 4556).body);
    assert.equal(Number(honorLevelInfo.level), 1,
      'the native Honor snapshot advances to the release-defined first level');
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const row = eventDb.prepare(`SELECT details_json FROM events
          WHERE name = 'honor-equipment-action-completed' ORDER BY rowid DESC LIMIT 1`).get();
        return row && Number(JSON.parse(row.details_json).operation) === 1;
      } finally { eventDb.close(); }
    }, child, diagnostics, 'Honor equipment level settlement event');
    const honorSuccessDb = new DatabaseSync(databasePath, { readOnly: true });
    const honorSuccessState = JSON.parse(honorSuccessDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const honorSuccessEvent = JSON.parse(honorSuccessDb.prepare(`SELECT details_json FROM events
      WHERE name = 'honor-equipment-action-completed' ORDER BY rowid DESC LIMIT 1`).get().details_json);
    const honorSuccessUnhandled = honorSuccessDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8877`).get();
    honorSuccessDb.close();
    assert.equal(Number(honorSuccessState.honorEquipStage), 1);
    assert.equal(Number(honorSuccessState.honorEquipLevel), 1);
    assert.equal(Number(honorSuccessState.geste), 0,
      'rank-up consumes exactly the configured 1,000 Honor');
    assert.equal(Number(honorSuccessState.gold), 40000,
      'the first release level consumes its configured 10,000 Gold cost');
    assert.equal(Number(honorSuccessState.inventory.find((item) => Number(item.id) === 8877001).count), 60,
      'the first release level consumes its configured 40 Honor Upgrade materials');
    assert.equal(Number(honorSuccessEvent.operation), 1);
    assert.equal(Number(honorSuccessEvent.level), 1);
    assert.equal(honorSuccessUnhandled, undefined);
    assert.equal(socket.readyState, WebSocket.OPEN, 'successful Honor operations keep the socket open');

    const qqGiftBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const qqGiftBefore = JSON.parse(qqGiftBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    qqGiftBeforeDb.close();
    const qqGiftId = send(8878, gameProto.qq.DaWanKaReq, { type: 2, grade: 3 });
    await waitFor(() => received.some((packet) => packet.clientId === qqGiftId && packet.code === 111),
      child, diagnostics, 'QQ gift unavailable-platform notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === qqGiftId && packet.code === 111).body).encodeMsg,
    /QQ benefit gifts require QQ account verification and a platform claim ledger/i);
    const qqGiftAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const qqGiftAfter = JSON.parse(qqGiftAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const qqGiftEvent = qqGiftAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8878
      ORDER BY rowid DESC LIMIT 1`).get();
    const qqGiftUnhandled = qqGiftAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8878`).get();
    qqGiftAfterDb.close();
    assert.deepEqual(qqGiftAfter, qqGiftBefore, 'QQ benefit claims do not grant items or currency');
    assert.equal(Number(JSON.parse(qqGiftEvent.details_json).type), 2);
    assert.equal(Number(JSON.parse(qqGiftEvent.details_json).grade), 3);
    assert.equal(qqGiftUnhandled, undefined, 'QQ benefit request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'QQ benefit fallback keeps the socket open');

    const mateShopBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const mateShopBefore = JSON.parse(mateShopBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    mateShopBeforeDb.close();
    const mateShopId = send(8974, gameProto.matelords.MateShopListMsg, { op: 1, templateId: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === mateShopId && packet.code === 365),
      child, diagnostics, 'Couple Competition release shop snapshot');
    const mateShop = gameProto.matelords.MateShopListMsg.decode(received.find((packet) =>
      packet.clientId === mateShopId && packet.code === 365).body);
    assert.equal(Number(mateShop.op), 1);
    assert.ok((mateShop.info || []).length > 0, 'shop query returns the release-backed skill catalog');
    const mateShopAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const mateShopAfter = JSON.parse(mateShopAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const mateShopUnhandled = mateShopAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8974`).get();
    mateShopAfterDb.close();
    assert.deepEqual(mateShopAfter, mateShopBefore, 'shop snapshot does not charge or alter progression');
    assert.equal(mateShopUnhandled, undefined, 'Mate shop query is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Mate shop query keeps the socket open');

    for (const [mountPayload, expected] of [
      [{ op: 1, inviteUserId: accountId + 1 }, { op: 1, inviteUserId: accountId + 1 }],
      [{ op: 2, agree: 0, uniqueKey: 'invite-key' }, { op: 2, agree: 0, uniqueKeyPresent: true }],
      [{ op: 3, kickOutId: accountId + 1 }, { op: 3, kickOutId: accountId + 1 }],
      [{ op: 4 }, { op: 4 }],
      [{ op: 6 }, { op: 6 }],
    ]) {
      const mountBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
      const mountBefore = JSON.parse(mountBeforeDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      mountBeforeDb.close();
      const mountId = send(8992, gameProto.campaign.DoubleMountMsg, mountPayload);
      await waitFor(() => received.some((packet) => packet.clientId === mountId && packet.code === 111),
        child, diagnostics, `Double Mount operation ${mountPayload.op} unavailable-partner notice`);
      assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === mountId && packet.code === 111).body).encodeMsg,
      /Double Mount operations need a co-located partner session and synchronized scene actors/i);
      const mountAfterDb = new DatabaseSync(databasePath, { readOnly: true });
      const mountAfter = JSON.parse(mountAfterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const mountEvent = mountAfterDb.prepare(`SELECT details_json FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8992
        ORDER BY rowid DESC LIMIT 1`).get();
      const mountUnhandled = mountAfterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8992`).get();
      mountAfterDb.close();
      const mountDetails = JSON.parse(mountEvent.details_json);
      assert.deepEqual(mountAfter, mountBefore, 'Double Mount fallback changes no mount or partner state');
      for (const [key, value] of Object.entries(expected)) assert.equal(mountDetails[key], value);
      assert.equal(JSON.stringify(mountEvent).includes('invite-key'), false,
        'the private invite key is not retained');
      assert.equal(mountUnhandled, undefined, 'Double Mount operation is explicitly routed');
      assert.equal(socket.readyState, WebSocket.OPEN, 'Double Mount fallback keeps the socket open');
    }

    const newYearBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const newYearBefore = JSON.parse(newYearBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    newYearBeforeDb.close();
    const newYearSearchId = send(8994, gameProto.simple.PropertyMsg, { param1: 3, param2: 7 });
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      try { return Boolean(eventDb.prepare(`SELECT 1 FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8994
          AND json_extract(details_json, '$.silent') = 1`).get()); }
      finally { eventDb.close(); }
    }, child, diagnostics, 'New Year background search no-op event');
    await new Promise((resolve) => setTimeout(resolve, 75));
    assert.equal(received.some((packet) => packet.clientId === newYearSearchId), false,
      'the client background search has no reply listener and receives no failure toast');
    const newYearSearchAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const newYearSearchAfter = JSON.parse(newYearSearchAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const newYearSearchEvent = newYearSearchAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8994
        AND json_extract(details_json, '$.silent') = 1 ORDER BY rowid DESC LIMIT 1`).get();
    newYearSearchAfterDb.close();
    assert.deepEqual(newYearSearchAfter, newYearBefore, 'New Year background search changes no event state');
    assert.equal(Number(JSON.parse(newYearSearchEvent.details_json).op), 3);
    assert.equal(Number(JSON.parse(newYearSearchEvent.details_json).nodeId), 7);

    const newYearClaimId = send(8994, gameProto.simple.PropertyMsg, { param1: 1, param2: 7 });
    await waitFor(() => received.some((packet) => packet.clientId === newYearClaimId && packet.code === 111),
      child, diagnostics, 'New Year claim unavailable-schedule notice');
    const newYearClaimAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const newYearClaimAfter = JSON.parse(newYearClaimAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const newYearClaimEvent = newYearClaimAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8994
        AND json_extract(details_json, '$.silent') IS NULL ORDER BY rowid DESC LIMIT 1`).get();
    const newYearClaimUnhandled = newYearClaimAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8994`).get();
    newYearClaimAfterDb.close();
    assert.deepEqual(newYearClaimAfter, newYearBefore, 'New Year claim does not grant unreleased rewards');
    assert.equal(Number(JSON.parse(newYearClaimEvent.details_json).op), 1);
    assert.equal(Number(JSON.parse(newYearClaimEvent.details_json).nodeId), 7);
    assert.equal(newYearClaimUnhandled, undefined, 'New Year event operations are explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'New Year event fallback keeps the socket open');

    const carnivalBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const carnivalBefore = JSON.parse(carnivalBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    carnivalBeforeDb.close();
    const carnivalId = send(9019, gameProto.player.PlayerOpMsg, { op: 1, id: 0, count: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === carnivalId && packet.code === 111),
      child, diagnostics, 'Carnival active-schedule unavailable notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === carnivalId && packet.code === 111).body).encodeMsg,
    /server-pushed active schedule and a per-player event ledger/i);
    const carnivalAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const carnivalAfter = JSON.parse(carnivalAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const carnivalEvent = carnivalAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 9019
      ORDER BY rowid DESC LIMIT 1`).get();
    const carnivalUnhandled = carnivalAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9019`).get();
    carnivalAfterDb.close();
    assert.deepEqual(carnivalAfter, carnivalBefore, 'Carnival cannot create event progress without schedule state');
    assert.equal(Number(JSON.parse(carnivalEvent.details_json).op), 1);
    assert.equal(Number(JSON.parse(carnivalEvent.details_json).count), 1);
    assert.equal(carnivalUnhandled, undefined, 'Carnival operation is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Carnival fallback keeps the socket open');

    const moleBaseInfoId = send(9021, gameProto.gamebox.MoleGameOpReq, { op: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === moleBaseInfoId && packet.code === 538),
      child, diagnostics, 'Mini Campaign Mole Game base info');
    const moleBaseInfo = gameProto.gamebox.MoleGameInfoRes.decode(received.find((packet) =>
      packet.clientId === moleBaseInfoId && packet.code === 538).body);
    assert.equal(Number(moleBaseInfo.score), 0);
    assert.equal(Number(moleBaseInfo.laveTimes), 2);
    const moleBaseDb = new DatabaseSync(databasePath, { readOnly: true });
    const moleBaseState = JSON.parse(moleBaseDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const moleBaseUnhandled = moleBaseDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9021`).get();
    moleBaseDb.close();
    assert.deepEqual([Number(moleBaseState.moleGame.score), Number(moleBaseState.moleGame.attempts)], [0, 2],
      'opening the base panel initializes its daily score and two free attempts');
    assert.equal(moleBaseUnhandled, undefined, 'Mole Game base-info request is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Mole Game base-info response keeps the socket open');

    for (const [skyCode, proto, payload, responseCode, responseType] of [
      [9025, gameProto.cccactive.SkyTreasureLotteryReq, { activeId: 1, count: 1 }, 547,
        gameProto.cccactive.SkyTreasurePlayerInfoRes],
      [9026, gameProto.cccactive.SkyTreasureLotteryRecordReq, { activeId: 1 }, 548,
        gameProto.cccactive.SkyTreasureLotteryRecordRes],
      [9027, gameProto.cccactive.SkyTreasureExchangeReq, { activeId: 1, templateId: 1, count: 1 }, 550,
        gameProto.cccactive.SkyTreasureExchangeRes],
      [9030, gameProto.cccactive.SkyTreasureRankInfoReq, {}, 545,
        gameProto.cccactive.SkyTreasureRankInfoRes],
      [9031, gameProto.cccactive.SkyTreasureRankHistoryReq, {}, 546,
        gameProto.cccactive.SkyTreasureAwardHistoryRes],
    ]) {
      const skyBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
      const skyBefore = JSON.parse(skyBeforeDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      skyBeforeDb.close();
      const skyId = send(skyCode, proto, payload);
      await waitFor(() => received.some((packet) => packet.clientId === skyId && packet.code === responseCode),
        child, diagnostics, `Sky Treasure ${skyCode} native empty response`);
      const skyResponse = responseType.decode(received.find((packet) =>
        packet.clientId === skyId && packet.code === responseCode).body);
      if (skyCode === 9025) assert.equal((skyResponse.info || []).length, 0);
      if (skyCode === 9026) {
        assert.equal((skyResponse.selfRecord || []).length, 0);
        assert.equal((skyResponse.serverRecord || []).length, 0);
      }
      if (skyCode === 9030 || skyCode === 9031) {
        assert.equal((skyResponse.info || []).length, 0,
          `Sky Treasure ${skyCode} returns the native empty ranking snapshot`);
      }
      const skyAfterDb = new DatabaseSync(databasePath, { readOnly: true });
      const skyAfter = JSON.parse(skyAfterDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const skyUnhandled = skyAfterDb.prepare(`SELECT 1 FROM events
        WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = ?`).get(skyCode);
      skyAfterDb.close();
      assert.deepEqual(skyAfter, skyBefore, `Sky Treasure ${skyCode} charges nothing and grants no reward`);
      assert.equal(skyUnhandled, undefined, `Sky Treasure ${skyCode} is explicitly routed`);
      assert.equal(socket.readyState, WebSocket.OPEN, `Sky Treasure ${skyCode} keeps the socket open`);
    }

    const recoveryBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const recoveryBefore = JSON.parse(recoveryBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    recoveryBeforeDb.close();
    const recoveryId = send(9032, gameProto.recover.NewRecoverOpReq, {
      op: 1, moduleId: 1, payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === recoveryId && packet.code === 111),
      child, diagnostics, 'activity recovery unavailable-ledger notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === recoveryId && packet.code === 111).body).encodeMsg,
    /missed-activity claim ledger and eligibility data/i);
    const recoveryAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const recoveryAfter = JSON.parse(recoveryAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const recoveryEvent = recoveryAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 9032
      ORDER BY rowid DESC LIMIT 1`).get();
    const recoveryUnhandled = recoveryAfterDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9032`).get();
    recoveryAfterDb.close();
    assert.deepEqual(recoveryAfter, recoveryBefore, 'activity recovery spends no resources or grants duplicate rewards');
    assert.equal(Number(JSON.parse(recoveryEvent.details_json).op), 1);
    assert.equal(Number(JSON.parse(recoveryEvent.details_json).moduleId), 1);
    assert.equal(Number(JSON.parse(recoveryEvent.details_json).payType), 1);
    assert.equal(recoveryUnhandled, undefined, 'activity recovery is explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN, 'activity recovery fallback keeps the socket open');

    const followBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const followBeforeState = JSON.parse(followBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    followBeforeDb.close();
    const followInfoId = send(9039, gameProto.follow_reward.ReqInfo, { op: 0, type: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === followInfoId && packet.code === 543),
      child, diagnostics, 'Follow Us status list');
    const followInfo = gameProto.follow_reward.AllStatusInfo.decode(received.find((packet) =>
      packet.clientId === followInfoId && packet.code === 543).body);
    assert.equal((followInfo.info || []).length, 6);
    const openedFollowId = send(9039, gameProto.follow_reward.ReqInfo, { op: 1, type: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === openedFollowId && packet.code === 543),
      child, diagnostics, 'Follow Us link opened status');
    const openedFollow = gameProto.follow_reward.AllStatusInfo.decode(received.find((packet) =>
      packet.clientId === openedFollowId && packet.code === 543).body);
    assert.equal(Number(openedFollow.info.find((entry) => Number(entry.type) === 1).status), 1);
    const claimedFollowId = send(9039, gameProto.follow_reward.ReqInfo, { op: 2, type: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === claimedFollowId && packet.code === 543),
      child, diagnostics, 'Follow Us release reward claim');
    const claimedFollow = gameProto.follow_reward.AllStatusInfo.decode(received.find((packet) =>
      packet.clientId === claimedFollowId && packet.code === 543).body);
    assert.equal(Number(claimedFollow.info.find((entry) => Number(entry.type) === 1).status), 2);
    const followAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const followAfterState = JSON.parse(followAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const followClaimEvent = followAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'follow-us-reward-claimed' AND json_extract(details_json, '$.type') = 1
      ORDER BY rowid DESC LIMIT 1`).get();
    followAfterDb.close();
    for (const [templateId, expectedDelta] of [[2060014, 3], [2030102, 1], [208056, 1]]) {
      const beforeCount = followBeforeState.inventory.filter((item) => Number(item.templateId) === templateId)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      const afterCount = followAfterState.inventory.filter((item) => Number(item.templateId) === templateId)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      assert.equal(afterCount - beforeCount, expectedDelta,
        `Follow Us claim grants the release-configured count of item ${templateId}`);
    }
    assert.deepEqual(JSON.parse(followClaimEvent.details_json).itemIds, [2060014, 2030102, 208056]);
    const repeatedFollowId = send(9039, gameProto.follow_reward.ReqInfo, { op: 2, type: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === repeatedFollowId && packet.code === 111),
      child, diagnostics, 'Follow Us duplicate-claim rejection');
    const followRepeatDb = new DatabaseSync(databasePath, { readOnly: true });
    const followRepeatState = JSON.parse(followRepeatDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    followRepeatDb.close();
    assert.deepEqual(followRepeatState.inventory, followAfterState.inventory,
      'a repeated Follow Us claim does not duplicate items');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Follow Us status/open/claim flow keeps the socket open');

    const guardDrawDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardDrawBefore = JSON.parse(guardDrawDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardDrawDb.close();
    const guardDrawInfoId = send(9059, gameProto.carnival.GuardDrawInfoReq, { op: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === guardDrawInfoId && packet.code === 4948),
      child, diagnostics, 'Guard recruitment info snapshot');
    const guardDrawInfo = gameProto.carnival.GuardDrawInfoRes.decode(received.find((packet) =>
      packet.clientId === guardDrawInfoId && packet.code === 4948).body);
    assert.ok(Array.isArray(guardDrawInfo.infos), 'Guard recruitment info returns its native snapshot');
    const guardDrawRecordsId = send(9059, gameProto.carnival.GuardDrawInfoReq, { op: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === guardDrawRecordsId && packet.code === 4949),
      child, diagnostics, 'Guard recruitment draw history');
    const guardDrawRecords = gameProto.carnival.GuardDrawRecordRes.decode(received.find((packet) =>
      packet.clientId === guardDrawRecordsId && packet.code === 4949).body);
    assert.ok(Array.isArray(guardDrawRecords.record), 'Guard recruitment history returns its native record list');
    const guardDrawAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardDrawAfter = JSON.parse(guardDrawAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardDrawAfterDb.close();
    assert.deepEqual(guardDrawAfter.inventory, guardDrawBefore.inventory,
      'Guard recruitment info and history do not consume items');
    assert.deepEqual(guardDrawAfter.guardDrawInfo, guardDrawBefore.guardDrawInfo,
      'Guard recruitment info query does not mutate draw progress');
    assert.deepEqual(guardDrawAfter.guardDrawRecords, guardDrawBefore.guardDrawRecords,
      'Guard recruitment history query does not mutate records');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'Guard recruitment info and history keep the socket open');

    const arenaInfoId = send(9060, gameProto.carnival.GuardArenaReq, { op: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === arenaInfoId && packet.code === 4950),
      child, diagnostics, 'Guard Arena local info snapshot');
    const arenaInfo = gameProto.carnival.GuardArenaInfoRes.decode(received.find((packet) =>
      packet.clientId === arenaInfoId && packet.code === 4950).body);
    assert.ok(Array.isArray(arenaInfo.opponent), 'Guard Arena info includes its local practice roster');
    const arenaRankId = send(9060, gameProto.carnival.GuardArenaReq, { op: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === arenaRankId && packet.code === 4951),
      child, diagnostics, 'Guard Arena local rank snapshot');
    const arenaRank = gameProto.carnival.GuardArenaRankRes.decode(received.find((packet) =>
      packet.clientId === arenaRankId && packet.code === 4951).body);
    assert.ok(Array.isArray(arenaRank.rankers), 'Guard Arena rank query returns local practice rankers');
    const arenaHistoryId = send(9060, gameProto.carnival.GuardArenaReq, { op: 4 });
    await waitFor(() => received.some((packet) => packet.clientId === arenaHistoryId && packet.code === 4952),
      child, diagnostics, 'Guard Arena local battle history');
    const arenaHistory = gameProto.carnival.GuardBattleResultRes.decode(received.find((packet) =>
      packet.clientId === arenaHistoryId && packet.code === 4952).body);
    assert.ok(Array.isArray(arenaHistory.reports), 'Guard Arena report query returns its local history');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'Guard Arena info, rank, and history requests keep the socket open');

    const guardPatrolInfoId = send(9091, gameProto.guardpatrol.GuardPatrolReq, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolInfoId && packet.code === 859),
      child, diagnostics, 'Guard Patrol release-backed task snapshot');
    const guardPatrolInfo = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolInfoId && packet.code === 859).body);
    assert.equal(Number(guardPatrolInfo.level), 1);
    assert.ok(guardPatrolInfo.totalInfo.task.length > 0);
    assert.ok(guardPatrolInfo.totalInfo.task.every((task) => Number(task.id) > 0
      && Number(task.taskId) > 0 && Number(task.state) === 0));
    const guardPatrolDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolState = JSON.parse(guardPatrolDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').guardPatrol;
    guardPatrolDb.close();
    assert.equal(guardPatrolState.tasks.length, guardPatrolInfo.totalInfo.task.length,
      'Guard Patrol info initializes and persists the release-backed local task roster');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Guard Patrol info keeps the socket open');

    const lostTowerInfoId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, { op: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerInfoId && packet.code === 4975),
      child, diagnostics, 'Lost Tower info snapshot');
    const lostTowerInfo = gameProto.uiplay.ConfusionTowerInfoRes.decode(received.find((packet) =>
      packet.clientId === lostTowerInfoId && packet.code === 4975).body);
    assert.ok(Number(lostTowerInfo.levelId) > 0, 'Lost Tower info initializes a valid next-stage snapshot');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Lost Tower info request keeps the socket open');

    const lostTowerBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const lostTowerBeforeGrade = Number(lostTowerBeforeDb.prepare(
      'SELECT grade FROM accounts WHERE user_id = ?',
    ).get(accountId).grade);
    const lostTowerBeforeState = JSON.parse(lostTowerBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    lostTowerBeforeDb.close();
    const lostTowerSeedDb = new DatabaseSync(databasePath);
    lostTowerSeedDb.prepare('UPDATE accounts SET grade = 80 WHERE user_id = ?').run(accountId);
    lostTowerSeedDb.close();
    const lostTowerBattleClientId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerBattleClientId
      && packet.code === 157), child, diagnostics, 'Lost Tower challenge battle preparation');
    const lostTowerPrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) =>
      packet.clientId === lostTowerBattleClientId && packet.code === 157).body);
    assert.equal(Number(lostTowerPrepare.battleType), 3898);
    assert.equal(Number(lostTowerPrepare.battleId.length) > 0, true);
    const lostTowerLoadClientId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: lostTowerPrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerLoadClientId
      && packet.code === 156), child, diagnostics, 'Lost Tower battle asset-load completion');
    send(10508, gameProto.battle.BattleReqMsg, {
      battleId: lostTowerPrepare.battleId, otherObj: 0,
    });
    const lostTowerReportMatches = (packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(lostTowerPrepare.battleId);
    await waitFor(() => received.some(lostTowerReportMatches), child, diagnostics,
      'Lost Tower battle result and progression settlement', 12000);
    const lostTowerReport = gameProto.battle.BattleReportMsg.decode(
      received.find(lostTowerReportMatches).body,
    );
    const lostTowerAfterBattleDb = new DatabaseSync(databasePath, { readOnly: true });
    const lostTowerAfterBattleState = JSON.parse(lostTowerAfterBattleDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const lostTowerFinishEvent = lostTowerAfterBattleDb.prepare(`SELECT details_json FROM events
      WHERE name = 'lost-tower-battle-finished'
        AND json_extract(details_json, '$.battleId') = ?
      ORDER BY rowid DESC LIMIT 1`).get(String(lostTowerPrepare.battleId));
    lostTowerAfterBattleDb.close();
    assert.ok(lostTowerFinishEvent);
    assert.equal(Number(JSON.parse(lostTowerFinishEvent.details_json).result),
      Number(lostTowerReport.battleResult));
    if (Number(lostTowerReport.battleResult) === 1) {
      assert.ok(Number(lostTowerAfterBattleState.confusedTower.levelId) > Number(lostTowerInfo.levelId),
        'Lost Tower advances its current stage only after a reward-backed win');
      assert.equal(Number(lostTowerAfterBattleState.confusedTower.challengeTimes), 1,
        'a successful normal challenge consumes one Lucidity');
    } else {
      assert.equal(Number(lostTowerAfterBattleState.confusedTower.levelId), Number(lostTowerInfo.levelId),
        'a Lost Tower defeat leaves stage progression unchanged');
      assert.equal(Number(lostTowerAfterBattleState.confusedTower.challengeTimes), 0,
        'a Lost Tower defeat does not consume Lucidity');
    }
    const lostTowerRaidUpgradeId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, { op: 4 });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerRaidUpgradeId
      && packet.code === 4975), child, diagnostics, 'Lost Tower raid bonus increase');
    const lostTowerRaidInfo = gameProto.uiplay.ConfusionTowerInfoRes.decode(received.find((packet) =>
      packet.clientId === lostTowerRaidUpgradeId && packet.code === 4975).body);
    assert.equal(Number(lostTowerRaidInfo.surplusTimes), 1,
      'one raid bonus level is persisted and returned to the native client');
    const lostTowerRaidBattleId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, { op: 3 });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerRaidBattleId
      && packet.code === 157), child, diagnostics, 'Lost Tower raid challenge battle preparation');
    const lostTowerRaidPrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) =>
      packet.clientId === lostTowerRaidBattleId && packet.code === 157).body);
    assert.equal(Number(lostTowerRaidPrepare.battleType), 3898);
    const lostTowerRaidLoadId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: lostTowerRaidPrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerRaidLoadId
      && packet.code === 156), child, diagnostics, 'Lost Tower raid battle asset-load completion');
    send(10508, gameProto.battle.BattleReqMsg, {
      battleId: lostTowerRaidPrepare.battleId, otherObj: 0,
    });
    const lostTowerRaidReportMatches = (packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(lostTowerRaidPrepare.battleId);
    await waitFor(() => received.some(lostTowerRaidReportMatches), child, diagnostics,
      'Lost Tower raid result settlement', 12000);
    const lostTowerRaidReport = gameProto.battle.BattleReportMsg.decode(
      received.find(lostTowerRaidReportMatches).body,
    );
    const lostTowerRaidAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const lostTowerRaidAfter = JSON.parse(lostTowerRaidAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    lostTowerRaidAfterDb.close();
    if (Number(lostTowerRaidReport.battleResult) === 1) {
      assert.equal(Number(lostTowerRaidAfter.confusedTower.raidNum), 0,
        'winning a Lost Tower raid consumes the saved bonus');
      assert.ok(Number(lostTowerRaidAfter.confusedTower.levelId) > Number(lostTowerRaidInfo.levelId));
    } else {
      assert.equal(Number(lostTowerRaidAfter.confusedTower.raidNum), 1,
        'a Lost Tower raid defeat preserves the bonus for another attempt');
      assert.equal(Number(lostTowerRaidAfter.confusedTower.levelId), Number(lostTowerRaidInfo.levelId));
    }
    const lostTowerShopSeedState = {
      ...lostTowerRaidAfter,
      balens: 0,
      boundBalens: 500,
      confusedTower: {
        ...(lostTowerRaidAfter.confusedTower || {}),
        levelId: 2110005,
        challengeTimes: 0,
        raidNum: 0,
        buyRecord: {},
      },
    };
    const lostTowerShopSeedDb = new DatabaseSync(databasePath);
    lostTowerShopSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(lostTowerShopSeedState), accountId);
    lostTowerShopSeedDb.close();
    const lostTowerShopBeforeItemCount = (lostTowerShopSeedState.inventory || [])
      .filter((entry) => Number(entry.templateId) === 2060601)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const lostTowerShopBuyId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, {
      op: 2, shopId: 2101001, buyNum: 1, flag: true,
    });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerShopBuyId
      && packet.code === 4975), child, diagnostics, 'Lost Tower release shop purchase');
    const lostTowerShopAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const lostTowerShopAfter = JSON.parse(lostTowerShopAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    lostTowerShopAfterDb.close();
    assert.equal(Number(lostTowerShopAfter.boundBalens), 0,
      'the bound-Balens purchase mode pays from the bound balance');
    assert.equal(Number(lostTowerShopAfter.balens), 0,
      'the shop does not charge unbound Balens when bound points cover the price');
    assert.equal(Number(lostTowerShopAfter.confusedTower.buyRecord['2101001']), 1,
      'the Lost Tower purchase limit is persisted');
    const lostTowerShopAfterItemCount = (lostTowerShopAfter.inventory || [])
      .filter((entry) => Number(entry.templateId) === 2060601)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const lostTowerShopMailedCount = (lostTowerShopAfter.mailbox || []).flatMap((mail) =>
      Array.isArray(mail.attachments) ? mail.attachments : [])
      .filter((entry) => Number(entry.templateId) === 2060601 && !entry.claimed)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    assert.equal(lostTowerShopAfterItemCount + lostTowerShopMailedCount - lostTowerShopBeforeItemCount, 1,
      'the configured Lost Tower shop item reaches the bag or overflow mail exactly once');
    const lostTowerShopLimitId = send(9063, gameProto.uiplay.ConfusionTowerOpReq, {
      op: 2, shopId: 2101001, buyNum: 1, flag: true,
    });
    await waitFor(() => received.some((packet) => packet.clientId === lostTowerShopLimitId
      && packet.code === 111)
      && received.some((packet) => packet.clientId === lostTowerShopLimitId && packet.code === 4975),
    child, diagnostics, 'Lost Tower purchase limit rejection');
    const lostTowerShopLimitDb = new DatabaseSync(databasePath, { readOnly: true });
    const lostTowerShopLimitState = JSON.parse(lostTowerShopLimitDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    lostTowerShopLimitDb.close();
    assert.deepEqual(lostTowerShopLimitState, lostTowerShopAfter,
      'a purchase at the Lost Tower limit cannot charge or grant twice');
    const lostTowerRestoreDb = new DatabaseSync(databasePath);
    lostTowerRestoreDb.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(lostTowerBeforeGrade, JSON.stringify(lostTowerBeforeState), accountId);
    lostTowerRestoreDb.close();

    const emptyCartId = send(9070, gameProto.shop.ShopCarMsg, {
      carBuyInfo: [], discountTempId: 0, result: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === emptyCartId && packet.code === 806),
      child, diagnostics, 'empty shop-cart rejection');
    const emptyCartResponse = gameProto.shop.ShopCarMsg.decode(received.find((packet) =>
      packet.clientId === emptyCartId && packet.code === 806).body);
    assert.equal(Number(emptyCartResponse.result), 5, 'empty cart is rejected by the native response');
    const afterEmptyCartDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterEmptyCart = JSON.parse(afterEmptyCartDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterEmptyCartDb.close();
    assert.deepEqual(afterEmptyCart.inventory, guardDrawAfter.inventory,
      'rejected empty cart cannot change inventory');
    assert.equal(afterEmptyCart.gold, guardDrawAfter.gold,
      'rejected empty cart cannot change Gold');
    assert.equal(afterEmptyCart.balens, guardDrawAfter.balens,
      'rejected empty cart cannot change Balens');
    assert.equal(socket.readyState, WebSocket.OPEN, 'shop-cart rejection keeps the socket open');

    const crisisId = send(9077, gameProto.crisis.CrisisReq, { op: 1, nodeId: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === crisisId && packet.code === 111),
      child, diagnostics, 'Crisis Campaign unavailable-settlement notice');
    const afterCrisisDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterCrisis = JSON.parse(afterCrisisDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterCrisisDb.close();
    assert.deepEqual(afterCrisis.inventory, afterEmptyCart.inventory,
      'Crisis Campaign fallback cannot change inventory');
    assert.equal(afterCrisis.gold, afterEmptyCart.gold,
      'Crisis Campaign fallback cannot change Gold');
    assert.equal(afterCrisis.balens, afterEmptyCart.balens,
      'Crisis Campaign fallback cannot change Balens');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Crisis Campaign fallback keeps the socket open');

    const twilightId = send(9066, gameProto.treasuremine.TwilightLandEnterReq, { campaignId: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === twilightId && packet.code === 111),
      child, diagnostics, 'Twilight Land unavailable-schedule notice');
    const afterTwilightDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterTwilight = JSON.parse(afterTwilightDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterTwilightDb.close();
    assert.deepEqual(afterTwilight.inventory, afterCrisis.inventory,
      'Twilight Land fallback cannot change inventory');
    assert.equal(afterTwilight.gold, afterCrisis.gold,
      'Twilight Land fallback cannot change Gold');
    assert.equal(afterTwilight.balens, afterCrisis.balens,
      'Twilight Land fallback cannot change Balens');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Twilight Land fallback keeps the socket open');

    const unavailableEventRequests = [
      { code: 9089, type: gameProto.minigame.MineGameStepReq, payload: { rowInt: 1 } },
      { code: 9504, type: gameProto.simple.PropertyMsg, payload: { param1: 1 } },
      { code: 9506, type: gameProto.outercity.OutercityReqMsg, payload: { mapId: 1, type: 1 } },
      ...[9520, 9521, 9522].map((code) => ({
        code,
        type: gameProto.goldenroad.GoldenRoadClientRequestMsg,
        payload: { consumeType: 1, diceType: 1, refreshType: 0, requestBroadcast: false,
          bagOPType: 0, isBatch: false },
      })),
    ];
    const unavailableEventsBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableEventsBefore = JSON.parse(unavailableEventsBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unavailableEventsBeforeDb.close();
    for (const request of unavailableEventRequests) {
      const requestId = send(request.code, request.type, request.payload);
      await waitFor(() => received.some((packet) => packet.clientId === requestId && packet.code === 111),
        child, diagnostics, `typed unavailable event ${request.code} decline`);
    }
    const unavailableEventsAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unavailableEventsAfter = JSON.parse(unavailableEventsAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unavailableEventsAfterDb.close();
    assert.deepEqual(unavailableEventsAfter, unavailableEventsBefore,
      'unavailable seasonal event requests leave the full account state unchanged');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'typed unavailable seasonal event requests keep the socket open');

    const navigationShopId = send(9062, gameProto.navigation.NavigationOpMsg, {
      op: 13, param1: '', param2: '', param3: 0, param4: 0, param5: [], param6: [],
    });
    await waitFor(() => received.some((packet) => packet.clientId === navigationShopId && packet.code === 341),
      child, diagnostics, 'Navigation shop-main snapshot');
    const navigationShop = gameProto.navigation.NavigationResMsg.decode(received.find((packet) =>
      packet.clientId === navigationShopId && packet.code === 341).body);
    assert.equal(Number(navigationShop.op), 13, 'Navigation response echoes the shop-main operation');
    assert.ok(navigationShop.data && navigationShop.data.info,
      'Navigation shop-main response includes the native state payload');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Navigation shop-main query keeps the socket open');

    const navigationSeedDb = new DatabaseSync(databasePath);
    const navigationSeed = JSON.parse(navigationSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const navigationOriginalBalances = {
      balens: navigationSeed.balens,
      boundBalens: navigationSeed.boundBalens,
    };
    navigationSeed.balens = 1000;
    navigationSeed.boundBalens = 0;
    navigationSeed.navigation = {
      ...(navigationSeed.navigation || {}),
      boats: [],
      strength: 0,
      dayBuyStrengthNum: 0,
    };
    navigationSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(navigationSeed), accountId);
    navigationSeedDb.close();

    const navigationActivateId = send(9062, gameProto.navigation.NavigationOpMsg, {
      op: 0, param1: '', param2: '', param3: 0, param4: 0, param5: [], param6: [],
    });
    await waitFor(() => received.some((packet) => packet.clientId === navigationActivateId && packet.code === 341),
      child, diagnostics, 'Navigation boat activation acknowledgement');
    const navigationActivate = gameProto.navigation.NavigationResMsg.decode(received.find((packet) =>
      packet.clientId === navigationActivateId && packet.code === 341).body);
    assert.equal(Number(navigationActivate.op), 0, 'Navigation activation response echoes the operation');
    assert.ok(navigationActivate.data && navigationActivate.data.info,
      'Navigation activation returns the native state payload');
    const navigationActivatedDb = new DatabaseSync(databasePath, { readOnly: true });
    const navigationActivated = JSON.parse(navigationActivatedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    navigationActivatedDb.close();
    assert.equal(navigationActivated.balens, 250, 'boat activation charges the configured 750 Balens once');
    assert.equal(navigationActivated.navigation.boats.length, 1, 'boat activation persists one boat');
    assert.equal(String(navigationActivated.navigation.boats[0].boatId), '1',
      'the first activated boat receives the first available boat ID');

    const navigationStrengthId = send(9062, gameProto.navigation.NavigationOpMsg, {
      op: 8, param1: '', param2: '', param3: 0, param4: 0, param5: [], param6: [],
    });
    await waitFor(() => received.some((packet) => packet.clientId === navigationStrengthId && packet.code === 341),
      child, diagnostics, 'Navigation strength purchase acknowledgement');
    const navigationStrengthResponse = gameProto.navigation.NavigationResMsg.decode(received.find((packet) =>
      packet.clientId === navigationStrengthId && packet.code === 341).body);
    assert.equal(Number(navigationStrengthResponse.op), 8, 'Navigation strength response echoes the operation');
    const navigationStrengthDb = new DatabaseSync(databasePath, { readOnly: true });
    const navigationStrengthState = JSON.parse(navigationStrengthDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    navigationStrengthDb.close();
    assert.equal(navigationStrengthState.balens, 100, 'strength purchase charges the configured 150 Balens once');
    assert.equal(navigationStrengthState.navigation.strength, 100,
      'strength purchase restores the configured amount');
    assert.equal(navigationStrengthState.navigation.dayBuyStrengthNum, 1,
      'strength purchase increments the daily purchase counter');
    const navigationRestoreDb = new DatabaseSync(databasePath);
    const navigationRestored = JSON.parse(navigationRestoreDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    navigationRestored.balens = navigationOriginalBalances.balens;
    navigationRestored.boundBalens = navigationOriginalBalances.boundBalens;
    navigationRestoreDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(navigationRestored), accountId);
    navigationRestoreDb.close();
    assert.equal(socket.readyState, WebSocket.OPEN, 'Navigation purchases keep the socket open');

    const qqBenefitsBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const qqBenefitsBefore = JSON.parse(qqBenefitsBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    qqBenefitsBeforeDb.close();
    const qqBenefitsId = send(4969, gameProto.qq.UserQQDaWanKaMsg, {});
    await waitFor(() => received.some((packet) => packet.clientId === qqBenefitsId && packet.code === 4969),
      child, diagnostics, 'QQ DaWanKa native empty benefit snapshot');
    const qqBenefits = gameProto.qq.UserQQDaWanKaMsg.decode(received.find((packet) =>
      packet.clientId === qqBenefitsId && packet.code === 4969).body);
    assert.equal(Number(qqBenefits.score), 0);
    assert.equal(Number(qqBenefits.level), 0);
    assert.equal(Boolean(qqBenefits.binding), false);
    assert.equal(Number(qqBenefits.discount), 0);
    assert.equal(Number(qqBenefits.payReturnCount), 0);
    assert.equal(Boolean(qqBenefits.isUsingCard), false);
    assert.equal(Number(qqBenefits.realLevel), 0);
    assert.deepEqual(qqBenefits.giftState || [], [],
      'missing QQ identity returns no fabricated gift claims');
    const qqBenefitsAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const qqBenefitsAfter = JSON.parse(qqBenefitsAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    qqBenefitsAfterDb.close();
    assert.deepEqual(qqBenefitsAfter, qqBenefitsBefore,
      'QQ DaWanKa query does not mutate account state');
    assert.equal(socket.readyState, WebSocket.OPEN, 'QQ DaWanKa query keeps the socket open');

    const bugleSeedDb = new DatabaseSync(databasePath);
    const bugleSeedState = JSON.parse(bugleSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    bugleSeedState.inventory.push(
      { templateId: 208003, count: 2, pos: 14, bagType: 1, objectId: 0 },
      { templateId: 208002, count: 1, pos: 15, bagType: 1, objectId: 0 },
      { templateId: 208025, count: 2, pos: 16, bagType: 1, objectId: 0 },
    );
    bugleSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(bugleSeedState), accountId);
    bugleSeedDb.close();

    const restrictedBugleId = send(8198, gameProto.chat.ChatChannelMsg, { encodeMsg: 'Too early' });
    await waitFor(() => received.some((packet) => packet.clientId === restrictedBugleId && packet.code === 83),
      child, diagnostics, 'bullhorn level restriction');
    assert.match(gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === restrictedBugleId && packet.code === 83).body,
    ).encodeMsg, /Reach level 20/);

    const gradeUpDb = new DatabaseSync(databasePath);
    gradeUpDb.prepare('UPDATE accounts SET grade = 20 WHERE user_id = ?').run(accountId);
    gradeUpDb.close();
    const itemWorldChatId = send(8198, gameProto.chat.ChatChannelMsg, { encodeMsg: 'Small bullhorn works' });
    await waitFor(() => received.some((packet) => packet.clientId === itemWorldChatId && packet.code === 115)
      && received.some((packet) => packet.clientId === itemWorldChatId && packet.code === 83),
    child, diagnostics, 'small bullhorn consumption');
    const itemWorldChat = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === itemWorldChatId && packet.code === 83).body,
    );
    assert.equal(itemWorldChat.channel, 10);

    const bigBugleId = send(5011, gameProto.chat.ChatChannelMsg, { encodeMsg: 'Large bullhorn works' });
    await waitFor(() => received.some((packet) => packet.clientId === bigBugleId && packet.code === 115)
      && received.some((packet) => packet.clientId === bigBugleId && packet.code === 83),
    child, diagnostics, 'large bullhorn consumption');
    const bigBugleChat = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === bigBugleId && packet.code === 83).body,
    );
    assert.equal(bigBugleChat.channel, 1);

    const crossBugleId = send(8623, gameProto.cross.CrossBigBugleMsg, {
      content: 'Cross realm hello',
    });
    await waitFor(() => received.some((packet) => packet.clientId === crossBugleId && packet.code === 115)
      && received.some((packet) => packet.clientId === crossBugleId && packet.code === 4541),
    child, diagnostics, 'cross-server bullhorn consumption and broadcast');
    const crossBugleMessage = gameProto.cross.CrossBigBugleMsg.decode(
      received.find((packet) => packet.clientId === crossBugleId && packet.code === 4541).body,
    );
    assert.equal(crossBugleMessage.content, 'Cross realm hello');
    assert.equal(Number(crossBugleMessage.userId), Number(accountId));
    assert.equal(crossBugleMessage.nickName, 'ObservedRequestProbe');

    const bugleStateCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    const bugleStateCheck = JSON.parse(bugleStateCheckDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    assert.equal(bugleStateCheck.smallBugleFree.used, 2,
      'item-based chat does not consume the daily free-message allowance');
    assert.equal(bugleStateCheck.inventory.find((item) => Number(item.templateId) === 208003).count, 1);
    assert.equal(bugleStateCheck.inventory.some((item) => Number(item.templateId) === 208002), false,
      'a large bullhorn is consumed once');
    assert.equal(bugleStateCheck.inventory.find((item) => Number(item.templateId) === 208025).count, 1,
      'a cross-server bullhorn is consumed exactly once');
    bugleStateCheckDb.close();

    const expiredBugleStateDb = new DatabaseSync(databasePath);
    const expiredBugleState = JSON.parse(expiredBugleStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    expiredBugleState.smallBugleFree = { day: '1900-01-01', used: 10 };
    expiredBugleStateDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(expiredBugleState), accountId);
    expiredBugleStateDb.close();
    const resetBugleCount = await requestAndDecode({
      name: 'small bugle free-count daily rollover', code: 8705,
      type: gameProto.campaign.CampaignReqMsg, payload: {},
    }, 4500, gameProto.campaign.CampaignReqMsg, (message) => {
      assert.equal(message.paraInt1, 10);
    });
    assert.equal(resetBugleCount.paraInt1, 10);
    const rolledOverBugleDb = new DatabaseSync(databasePath, { readOnly: true });
    const rolledOverBugleState = JSON.parse(rolledOverBugleDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    assert.equal(rolledOverBugleState.smallBugleFree.used, 0,
      'the daily allowance rolls over and resets persisted usage');
    rolledOverBugleDb.close();

    // Complete the five standard levies through the game protocol. Editing
    // SQLite here would only change the persisted copy while this socket keeps
    // its already-loaded account state, producing a false paid-levy failure.
    for (let levy = 1; levy <= 5; levy += 1) {
      const standardLevyId = send(8327, gameProto.simple.GoldImposeReqMsg, { op: 0, payType: 0 });
      await waitFor(() => received.some((packet) => packet.clientId === standardLevyId && packet.code === 4242)
        && received.some((packet) => packet.clientId === standardLevyId && packet.code === 3),
      child, diagnostics, `standard City Gold Levy ${levy}`);
      const standardLevyReply = gameProto.simple.GoldImposeMsg.decode(
        received.find((packet) => packet.clientId === standardLevyId && packet.code === 4242).body,
      );
      assert.equal(standardLevyReply.leftImpose, levy);
      assert.equal(standardLevyReply.maxImpose, 5);
      assert.equal(standardLevyReply.payImpose, 0);
    }
    const beforePaidLevyDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforePaidLevy = JSON.parse(beforePaidLevyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const goldBeforePaidLevy = Number(beforePaidLevy.gold) || 0;
    const boundBalensBeforePaidLevy = Number(beforePaidLevy.boundBalens) || 0;
    beforePaidLevyDb.close();
    const goldLevyId = send(8327, gameProto.simple.GoldImposeReqMsg, { op: 1, payType: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === goldLevyId && packet.code === 4242)
      && received.some((packet) => packet.clientId === goldLevyId && packet.code === 3),
    child, diagnostics, 'native City Gold Levy claim');
    const goldLevyReply = gameProto.simple.GoldImposeMsg.decode(
      received.find((packet) => packet.clientId === goldLevyId && packet.code === 4242).body,
    );
    assert.equal(goldLevyReply.payImpose, 1);
    assert.equal(goldLevyReply.leftImpose, 5);
    assert.equal(goldLevyReply.maxImpose, 5);
    const levyStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const levyState = JSON.parse(levyStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    assert.ok(levyState.gold > goldBeforePaidLevy,
      'the release-defined extra levy credits Gold after all standard levies are used');
    assert.equal(levyState.boundBalens, boundBalensBeforePaidLevy - 10);
    assert.equal(levyState.buildings.find((building) => Number(building.sonType) === 901).levyNum, 1);
    assert.ok(levyState.goldLevyDay, 'extra levy use persists a daily counter key');
    levyStateDb.close();

    const quickOrderDb = new DatabaseSync(databasePath);
    const quickOrderState = JSON.parse(quickOrderDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const quickNow = Date.now();
    quickOrderState.balens = 500;
    quickOrderState.boundBalens = 500;
    quickOrderState.buildings = [
      { buildingId: 1, templateId: 90114, sonType: 901 },
      { buildingId: 2, templateId: 10114, sonType: 101 },
    ];
    quickOrderState.buildingOrders = [{
      orderId: accountId * 1000 + 1,
      orderType: 1,
      operation: 'upgrade',
      buildingId: 1,
      sourceTemplateId: 90114,
      targetTemplateId: 90115,
      startedAt: quickNow,
      completeAt: quickNow + 650000,
    }];
    quickOrderDb.prepare('UPDATE accounts SET grade = 14, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(quickOrderState), accountId);
    quickOrderDb.close();
    const quickOrderId = accountId * 1000 + 1;
    const quickOrderClientId = send(5172, gameProto.building.BuildingReqMsg, {
      orderId: quickOrderId,
      index: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === quickOrderClientId && packet.code === 102)
      && received.some((packet) => packet.clientId === quickOrderClientId && packet.code === 151)
      && received.some((packet) => packet.clientId === quickOrderClientId && packet.code === 4130),
    child, diagnostics, 'native construction order quickening');
    const quickOrderReply = gameProto.building.OrderQuickRspMsg.decode(
      received.find((packet) => packet.clientId === quickOrderClientId && packet.code === 102).body,
    );
    assert.deepEqual(quickOrderReply.orderInfo.map((order) => [order.orderId, order.remainTime]),
      [[quickOrderId, 0]]);
    const quickOrderStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const quickOrderFinalState = JSON.parse(quickOrderStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    quickOrderStateDb.close();
    assert.equal(quickOrderFinalState.balens, 496,
      'QuickenOrder_Price is charged per rounded-up ten minutes from Balens');
    assert.equal(quickOrderFinalState.boundBalens, 500,
      'the regular Balens choice does not consume bound Balens');
    assert.equal(quickOrderFinalState.buildings.find((building) => Number(building.sonType) === 901).templateId,
      90115, 'the accelerated Town Hall upgrade completes through the normal building validator');
    assert.deepEqual(quickOrderFinalState.buildingOrders, []);

    const castleSpawnDb = new DatabaseSync(databasePath, { readOnly: true });
    const castleSpawnState = JSON.parse(castleSpawnDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    castleSpawnDb.close();
    const initialOuterCityPosition = await requestAndDecode({
      name: 'outer-city army position sync', code: 8328, type: null, payload: {},
    }, 4241, gameProto.army.ArmyPositionMsg, (message) => {
      assert.equal(message.mapId, 5);
      assert.equal(message.posX, castleSpawnState.wildsCastlePosition.posX);
      assert.equal(message.posY, castleSpawnState.wildsCastlePosition.posY);
    });
    assert.equal(initialOuterCityPosition.leftEnergy, 0);
    const armyGrid = await requestAndDecode({
      name: 'outer-city army grid', code: 5181, type: gameProto.outercity.OutercityReqMsg,
      payload: { mapId: 5, files: '16_8,17_8' },
    }, 169, gameProto.army.ArmyUpdatedGridMsg, (message) => {
      assert.equal(message.updatedArmy.length, 1,
        'the grid includes this player’s army even when no remote army is simulated');
      assert.equal(message.updatedArmy[0].playerId, accountId);
      assert.equal(message.updatedArmy[0].curPosX, castleSpawnState.wildsCastlePosition.posX);
      assert.equal(message.updatedArmy[0].curPosY, castleSpawnState.wildsCastlePosition.posY);
      assert.ok(message.updatedArmy[0].armyPawn.some((pawn) => Number(pawn.id) === 2001
        && Number(pawn.ownPawns) === 10));
    });
    assert.equal(armyGrid.updatedArmy.length, 1);
    const friendArmyGridClientId = sendFriend(5181, gameProto.outercity.OutercityReqMsg, {
      mapId: 5, files: '',
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === friendArmyGridClientId
      && packet.code === 169), child, diagnostics, 'friend outer-city army grid');
    const friendArmyGrid = gameProto.army.ArmyUpdatedGridMsg.decode(friendReceived.find((packet) => (
      packet.clientId === friendArmyGridClientId && packet.code === 169)).body);
    const friendOwnArmy = friendArmyGrid.updatedArmy.find((army) => (
      Number(army.playerId) === Number(friendAccountId)
    ));
    assert.ok(friendOwnArmy,
      'the second level-15 character receives its own army after entering local Wilds');
    const friendOuterCityGridKey = worldGridKey(
      friendOwnArmy.curPosX, friendOwnArmy.curPosY,
    );
    const visibleFriendArmyClientId = send(5181, gameProto.outercity.OutercityReqMsg, {
      mapId: 5, files: friendOuterCityGridKey,
    });
    await waitFor(() => received.some((packet) => packet.clientId === visibleFriendArmyClientId
      && packet.code === 169), child, diagnostics, 'visible local friend army');
    const visibleFriendArmy = gameProto.army.ArmyUpdatedGridMsg.decode(received.find((packet) => (
      packet.clientId === visibleFriendArmyClientId && packet.code === 169)).body);
    assert.deepEqual(visibleFriendArmy.updatedArmy.map((army) => Number(army.playerId)).sort((a, b) => a - b),
      [Number(accountId), Number(friendAccountId)].sort((a, b) => a - b),
    'the request includes the other active local character when its grid is visible');
    const hiddenFriendArmyClientId = send(5181, gameProto.outercity.OutercityReqMsg, {
      mapId: 5, files: '999_999',
    });
    await waitFor(() => received.some((packet) => packet.clientId === hiddenFriendArmyClientId
      && packet.code === 169), child, diagnostics, 'off-screen local friend filtering');
    const hiddenFriendArmy = gameProto.army.ArmyUpdatedGridMsg.decode(received.find((packet) => (
      packet.clientId === hiddenFriendArmyClientId && packet.code === 169)).body);
    assert.deepEqual(hiddenFriendArmy.updatedArmy.map((army) => Number(army.playerId)), [Number(accountId)],
      'a stale viewport restores the requester while excluding an off-screen local character');
    const vehicleList = await requestAndDecode({
      name: 'outer-city vehicle list', code: 9682, type: gameProto.outercity.VehicleReqMsg,
      payload: {},
    }, 448, gameProto.outercity.VehicleAllInfoMsg, (message) => {
      assert.deepEqual(message.allVehicleInfo, [], 'no local vehicle records are configured');
    });
    assert.deepEqual(vehicleList.allVehicleInfo, []);
    const viewportClientId = send(5004, gameProto.outercity.OutercityReqMsg, {
      mapId: 5,
      position: '16_8,17_8',
    });
    const relocationClientId = send(8326, gameProto.army.ArmyPositionMsg, {
      posX: 700,
      posY: 300,
      payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === relocationClientId && packet.code === 4237)
      && received.some((packet) => packet.clientId === relocationClientId && packet.code === 4241)
      && received.some((packet) => packet.clientId === relocationClientId && packet.code === 3),
    child, diagnostics, 'outer-city army relocation');
    const relocation = gameProto.army.ArmyPositionMsg.decode(
      received.find((packet) => packet.clientId === relocationClientId && packet.code === 4241).body,
    );
    assert.equal(relocation.mapId, 5);
    assert.equal(relocation.posX, 700);
    assert.equal(relocation.posY, 300);
    const outerCityDb = new DatabaseSync(databasePath, { readOnly: true });
    const relocatedState = JSON.parse(outerCityDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const outerCityEvents = outerCityDb.prepare('SELECT name, details_json FROM events WHERE name LIKE ?')
      .all('outer-city-%').map((row) => ({ name: row.name, ...JSON.parse(row.details_json) }));
    outerCityDb.close();
    assert.equal(relocatedState.balens, 396, 'the client-selected regular-Balens move costs 100');
    assert.equal(relocatedState.boundBalens, 500, 'regular-Balens relocation leaves bound Balens untouched');
    assert.deepEqual(relocatedState.outerCityArmyPosition,
      { mapId: 5, posX: 700, posY: 300, leftEnergy: 0 });
    assert.ok(outerCityEvents.some((event) => event.name === 'outer-city-screen-request'
      && event.mapId === 5 && event.gridCount === 2));
    assert.ok(outerCityEvents.some((event) => event.name === 'outer-city-army-grid-served'
      && event.mapId === 5 && event.gridCount === 2 && event.armyCount === 1
      && event.includedRequestingPlayer === true));
    assert.ok(outerCityEvents.some((event) => event.name === 'outer-city-army-position-updated'
      && event.posX === 700 && event.posY === 300 && event.balensSpent === 100));
    assert.ok(viewportClientId > 0);
    await requestAndDecode({
      name: 'outer-city army position refresh', code: 8328, type: null, payload: {},
    }, 4241, gameProto.army.ArmyPositionMsg, (message) => {
      assert.equal(message.mapId, 5);
      assert.equal(message.posX, 700);
      assert.equal(message.posY, 300);
    });
    const boundRelocationClientId = send(8326, gameProto.army.ArmyPositionMsg, {
      posX: 701,
      posY: 300,
      payType: 2,
    });
    await waitFor(() => received.some((packet) => packet.clientId === boundRelocationClientId && packet.code === 4237)
      && received.some((packet) => packet.clientId === boundRelocationClientId && packet.code === 4241),
    child, diagnostics, 'outer-city bound-Balens relocation');
    const invalidRelocationClientId = send(8326, gameProto.army.ArmyPositionMsg, {
      posX: 100000,
      posY: 300,
      payType: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === invalidRelocationClientId && packet.code === 4263),
      child, diagnostics, 'out-of-map relocation rejection');
    const outerCityFinalDb = new DatabaseSync(databasePath, { readOnly: true });
    const outerCityFinalState = JSON.parse(outerCityFinalDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    outerCityFinalDb.close();
    assert.equal(outerCityFinalState.balens, 396, 'bound-Balens relocation did not spend regular Balens');
    assert.equal(outerCityFinalState.boundBalens, 400, 'bound Balens pay before regular Balens');
    assert.deepEqual(outerCityFinalState.outerCityArmyPosition,
      { mapId: 5, posX: 701, posY: 300, leftEnergy: 0 });

    const cloudCitySeedDb = new DatabaseSync(databasePath);
    const cloudCitySeedRow = cloudCitySeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId);
    const cloudCitySeedState = JSON.parse(cloudCitySeedRow.game_state);
    cloudCitySeedState.inventory.push(
      { templateId: 1011002, count: 1, pos: 0, bagType: 4, objectId: accountId },
      { templateId: 1041002, count: 1, pos: 1, bagType: 4, objectId: accountId },
    );
    cloudCitySeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(cloudCitySeedState), accountId);
    cloudCitySeedDb.close();

    const cloudCityEnterId = send(8688, gameProto.simple.PropertyMsg, { param1: 10000 });
    await waitFor(() => received.some((packet) => packet.clientId === cloudCityEnterId && packet.code === 4595),
      child, diagnostics, 'native Cloud City scene creation');
    const cloudCityEntry = gameProto.room.RoomEnterMsg.decode(
      received.find((packet) => packet.clientId === cloudCityEnterId && packet.code === 4595).body,
    );
    assert.equal(cloudCityEntry.result, 1);
    assert.equal(Number(cloudCityEntry.player[0].playerId), accountId);
    assert.equal(Number(cloudCityEntry.player[0].campaignId), 10000);
    assert.ok(Number.isInteger(Number(cloudCityEntry.player[0].curPosX))
      && Number(cloudCityEntry.player[0].curPosX) >= 0);
    assert.ok(Number.isInteger(Number(cloudCityEntry.player[0].curPosY))
      && Number(cloudCityEntry.player[0].curPosY) >= 0);
    assert.equal(cloudCityEntry.player[0].arm, '/warrior_arms001');
    assert.equal(cloudCityEntry.player[0].cloth, '/warrior_body023');
    const cloudCitySpawn = {
      x: Number(cloudCityEntry.player[0].curPosX),
      y: Number(cloudCityEntry.player[0].curPosY),
    };

    const cloudCityMoveId = send(8690, gameProto.campaign.SpacePlayerMoveMsg, {
      players: [{ playerId: accountId, state: 1, path: [{ x: 239, y: 178 }] }],
      isVisualFollow: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(received.some((packet) => packet.clientId === cloudCityMoveId && packet.code === 4594), false,
      'locally predicted Cloud City movement is not echoed back to its sender');
    const cloudCityMovedDb = new DatabaseSync(databasePath, { readOnly: true });
    const cloudCityMovedState = JSON.parse(cloudCityMovedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    cloudCityMovedDb.close();
    assert.deepEqual(cloudCityMovedState.cloudCityPosition, cloudCitySpawn,
      'per-frame movement does not write to the profile; the current endpoint stays on the active session');

    const cloudCityNodeId = send(8692, gameProto.simple.PropertyMsg, { param1: 6 });
    await waitFor(() => received.some((packet) => packet.clientId === cloudCityNodeId && packet.code === 4601),
      child, diagnostics, 'Cloud City node selection acknowledgement');
    assert.equal(gameProto.simple.PropertyMsg.decode(
      received.find((packet) => packet.clientId === cloudCityNodeId && packet.code === 4601).body,
    ).param1, 6);

    const cloudCityLeaveId = send(8689, gameProto.simple.PropertyMsg, { param1: 10000 });
    await waitFor(() => received.some((packet) => packet.clientId === cloudCityLeaveId && packet.code === 4593),
      child, diagnostics, 'native Cloud City leave acknowledgement');
    assert.equal(Number(gameProto.campaign.CampaignExitMsg.decode(
      received.find((packet) => packet.clientId === cloudCityLeaveId && packet.code === 4593).body,
    ).playerId), accountId);

    const cloudCityReenterId = send(8688, gameProto.simple.PropertyMsg, { param1: 10000 });
    await waitFor(() => received.some((packet) => packet.clientId === cloudCityReenterId && packet.code === 4595),
      child, diagnostics, 'Cloud City re-entry preserves the last walkable position');
    const cloudCityReentry = gameProto.room.RoomEnterMsg.decode(
      received.find((packet) => packet.clientId === cloudCityReenterId && packet.code === 4595).body,
    );
    assert.equal(Number(cloudCityReentry.player[0].curPosX), 239);
    assert.equal(Number(cloudCityReentry.player[0].curPosY), 178);

    const rejectedCloudCityMoveId = send(8690, gameProto.campaign.SpacePlayerMoveMsg, {
      players: [{ playerId: accountId, state: 1, path: [{ x: 112, y: 267 }] }],
      isVisualFollow: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(received.some((packet) => packet.clientId === rejectedCloudCityMoveId && packet.code === 4594), false,
      'invalid Cloud City movement is ignored without sending a self-correction path');
    const cloudCityReentryDb = new DatabaseSync(databasePath, { readOnly: true });
    const cloudCityReentryState = JSON.parse(cloudCityReentryDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    cloudCityReentryDb.close();
    assert.deepEqual(cloudCityReentryState.cloudCityPosition, { x: 239, y: 178 });
    const cloudCityFinalLeaveId = send(8689, gameProto.simple.PropertyMsg, { param1: 10000 });
    await waitFor(() => received.some((packet) => packet.clientId === cloudCityFinalLeaveId && packet.code === 4593),
      child, diagnostics, 'Cloud City leave after spawn recovery');

    const luckExchangeBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const luckExchangeBefore = JSON.parse(luckExchangeBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    luckExchangeBeforeDb.close();
    const luckExchangeId = send(9610, gameProto.active.LuckExchangeOpMsg,
      { exchangeId: 1, exchangeCount: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === luckExchangeId && packet.code === 111),
      child, diagnostics, 'Luck Exchange unavailable-service notice');
    const luckExchangeNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === luckExchangeId && packet.code === 111).body);
    assert.match(luckExchangeNotice.encodeMsg, /not available in the local realm/i);
    const luckExchangeAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const luckExchangeAfter = JSON.parse(luckExchangeAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const luckExchangeEvent = luckExchangeAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 9610
      ORDER BY rowid DESC LIMIT 1`).get();
    const luckExchangeUnhandled = Number(luckExchangeAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9610`).get().count);
    luckExchangeAfterDb.close();
    assert.deepEqual(luckExchangeAfter, luckExchangeBefore,
      'Luck Exchange fallback does not spend currency or change progress');
    assert.equal(JSON.parse(luckExchangeEvent.details_json).reason,
      'luck-exchange-reward-catalog-and-player-ledger-unavailable');
    assert.equal(luckExchangeUnhandled, 0, 'Luck Exchange has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'Luck Exchange fallback keeps the game socket open');

    const worldBossLiveBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const worldBossLiveBefore = JSON.parse(worldBossLiveBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    worldBossLiveBeforeDb.close();
    for (const payType of [0, 1]) {
      const worldBossLiveId = send(8264, gameProto.player.PayTypeMsg, { payType });
      await waitFor(() => received.some((packet) => packet.clientId === worldBossLiveId && packet.code === 111),
        child, diagnostics, `World Boss live action ${payType} unavailable-service notice`);
      const worldBossLiveNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === worldBossLiveId && packet.code === 111).body);
      assert.match(worldBossLiveNotice.encodeMsg, /entry and revival both use this PayTypeMsg/i);
    }
    const worldBossLiveAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const worldBossLiveAfter = JSON.parse(worldBossLiveAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const worldBossLiveEvents = worldBossLiveAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8264
      ORDER BY rowid`).all().map((row) => JSON.parse(row.details_json));
    const worldBossLiveUnhandled = Number(worldBossLiveAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8264`).get().count);
    worldBossLiveAfterDb.close();
    assert.deepEqual(worldBossLiveAfter, worldBossLiveBefore,
      'ambiguous World Boss live action does not change player state');
    assert.ok([0, 1].every((payType) => worldBossLiveEvents.some((event) =>
      Number(event.payType) === payType)),
    'the safe fallback records each numeric selector without logging sensitive payload data');
    assert.equal(worldBossLiveUnhandled, 0, 'World Boss live action has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'World Boss live fallback keeps the game socket open');

    const worldBossServicesBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const worldBossServicesBefore = JSON.parse(worldBossServicesBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    worldBossServicesBeforeDb.close();
    const worldBossBufferId = send(8470, gameProto.campaign.WorldBossBufferMsg, { op: 1, type: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === worldBossBufferId && packet.code === 111),
      child, diagnostics, 'World Boss buff purchase unavailable-service notice');
    const worldBossBufferNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === worldBossBufferId && packet.code === 111).body);
    assert.match(worldBossBufferNotice.encodeMsg, /without an active boss session/i);
    for (const op of [1, 2]) {
      const helperId = send(8526, gameProto.campaign.OprateReplacemntMsg, { op, campaignId: 5001 });
      await waitFor(() => received.some((packet) => packet.clientId === helperId && packet.code === 111),
        child, diagnostics, `World Boss replacement-helper operation ${op} unavailable notice`);
      const helperNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
        packet.clientId === helperId && packet.code === 111).body);
      assert.match(helperNotice.encodeMsg, /replacement helpers need an active event/i);
    }
    const worldBossServicesAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const worldBossServicesAfter = JSON.parse(worldBossServicesAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const worldBossBufferEvent = worldBossServicesAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8470
      ORDER BY id DESC LIMIT 1`).get();
    const worldBossHelperEvents = worldBossServicesAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8526
      ORDER BY id`).all().map((row) => JSON.parse(row.details_json));
    const worldBossServiceUnhandled = Number(worldBossServicesAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN (8470, 8526)`)
      .get().count);
    worldBossServicesAfterDb.close();
    assert.deepEqual(worldBossServicesAfter, worldBossServicesBefore,
      'World Boss buff and replacement-helper fallbacks do not change balances, inventory, or progress');
    assert.deepEqual({ op: Number(JSON.parse(worldBossBufferEvent.details_json).op),
      type: Number(JSON.parse(worldBossBufferEvent.details_json).type) }, { op: 1, type: 1 });
    assert.deepEqual(worldBossHelperEvents.slice(-2).map((event) => [Number(event.op), Number(event.campaignId),
      event.reason]), [[1, 5001, 'world-boss-helper-state-unavailable'],
      [2, 5001, 'world-boss-helper-state-unavailable']]);
    assert.equal(worldBossServiceUnhandled, 0,
      'World Boss buff and replacement-helper packets have explicit typed fallback routes');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'World Boss buff and replacement-helper fallbacks keep the game socket open');

    const mapPvpBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const mapPvpBefore = JSON.parse(mapPvpBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    mapPvpBeforeDb.close();
    const mapPvpInviteId = send(8525, gameProto.campaign.HangupAttackMsg, {
      op: 1, attackId: accountId, attackName: 'ObservedRequestProbe', defenceId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === mapPvpInviteId && packet.code === 111),
      child, diagnostics, 'map PvP invite unavailable-service notice');
    const mapPvpNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === mapPvpInviteId && packet.code === 111).body);
    assert.match(mapPvpNotice.encodeMsg, /map PvP invitations need a local target-invite ledger/i);
    const mapPvpAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const mapPvpAfter = JSON.parse(mapPvpAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const mapPvpEvent = mapPvpAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8525
      ORDER BY id DESC LIMIT 1`).get();
    const mapPvpUnhandled = Number(mapPvpAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8525`).get().count);
    mapPvpAfterDb.close();
    assert.deepEqual(mapPvpAfter, mapPvpBefore,
      'map PvP invitation fallback does not alter player state');
    const mapPvpDetails = JSON.parse(mapPvpEvent.details_json);
    assert.deepEqual([Number(mapPvpDetails.op), Number(mapPvpDetails.attackerId),
      Number(mapPvpDetails.attackerNameLength), Number(mapPvpDetails.defenderId), mapPvpDetails.reason],
    [1, accountId, 'ObservedRequestProbe'.length, friendAccountId,
      'map-pvp-invitation-and-duel-settlement-unavailable']);
    assert.equal(Object.hasOwn(mapPvpDetails, 'attackName'), false,
      'the fallback stores only attacker-name length, not the supplied name');
    assert.equal(mapPvpUnhandled, 0, 'map PvP invite uses an explicit typed fallback route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'map PvP invite fallback keeps the game socket open');

    const ccBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const ccBefore = JSON.parse(ccBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const ccIgnoredBefore = Number(ccBeforeDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8598`).get().count);
    ccBeforeDb.close();
    const ccCallbackId = send(8598, gameProto.simple.PropertyMsg, {
      param1: 1, param2: 2, param3: 3,
    });
    await waitFor(() => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8598`).get().count);
      db.close();
      return count > ccIgnoredBefore;
    }, child, diagnostics, 'C_CC callback consumption');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ccAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const ccAfter = JSON.parse(ccAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const ccEvent = ccAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8598
      ORDER BY id DESC LIMIT 1`).get();
    const ccUnhandled = Number(ccAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8598`).get().count);
    ccAfterDb.close();
    const ccDetails = JSON.parse(ccEvent.details_json);
    assert.deepEqual(ccAfter, ccBefore, 'C_CC callback does not change player state');
    assert.deepEqual([ccDetails.param1, ccDetails.param2, ccDetails.param3,
      ccDetails.param4, ccDetails.param5, ccDetails.param6], [1, 2, 3, 0, 0, 0]);
    assert.equal(ccDetails.silent, true, 'C_CC callback is logged without a player-facing warning');
    assert.equal(received.some((packet) => packet.clientId === ccCallbackId), false,
      'C_CC callback has no response packet contract');
    assert.equal(ccUnhandled, 0, 'C_CC callback is recognized by the explicit route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'C_CC callback keeps the game socket open');

    const specialBossBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const specialBossBefore = JSON.parse(specialBossBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    specialBossBeforeDb.close();
    const specialBossId = send(8251, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === specialBossId && packet.code === 111),
      child, diagnostics, 'special-boss encounter unavailable-service notice');
    const specialBossNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === specialBossId && packet.code === 111).body);
    assert.match(specialBossNotice.encodeMsg, /special-boss encounter needs its own battle setup/i);
    const specialBossAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const specialBossAfter = JSON.parse(specialBossAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const specialBossEvent = specialBossAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8251
      ORDER BY rowid DESC LIMIT 1`).get();
    const specialBossUnhandled = Number(specialBossAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8251`).get().count);
    specialBossAfterDb.close();
    assert.deepEqual(specialBossAfter, specialBossBefore,
      'unsupported special-boss action does not change troops, inventory, or progress');
    assert.equal(JSON.parse(specialBossEvent.details_json).reason,
      'special-boss-encounter-and-troop-queue-unavailable');
    assert.equal(specialBossUnhandled, 0, 'special-boss request has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'special-boss safe decline keeps the game socket open');

    const reinforceBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const reinforceBefore = JSON.parse(reinforceBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    reinforceBeforeDb.close();
    const reinforceClientId = send(8255, gameProto.campaign.CampaignNodeMsg, { campDataId: 14001 });
    await waitFor(() => received.some((packet) => packet.clientId === reinforceClientId && packet.code === 111),
      child, diagnostics, 'campaign reinforcement unavailable-service notice');
    const reinforceNotice = gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === reinforceClientId && packet.code === 111).body);
    assert.match(reinforceNotice.encodeMsg, /joining another player.s campaign battle requires/i);
    const reinforceAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const reinforceAfter = JSON.parse(reinforceAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const reinforceEvent = reinforceAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 8255
      ORDER BY rowid DESC LIMIT 1`).get();
    const reinforceUnhandled = Number(reinforceAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8255`).get().count);
    reinforceAfterDb.close();
    assert.deepEqual(reinforceAfter, reinforceBefore,
      'unsupported reinforcement does not alter campaign battle or character state');
    assert.equal(Number(JSON.parse(reinforceEvent.details_json).campDataId), 14001);
    assert.equal(JSON.parse(reinforceEvent.details_json).reason,
      'shared-campaign-reinforcement-service-unavailable');
    assert.equal(reinforceUnhandled, 0, 'reinforcement request has an explicit local-service route');
    assert.equal(socket.readyState, WebSocket.OPEN, 'reinforcement safe decline keeps the game socket open');

    const domainSetupDb = new DatabaseSync(databasePath);
    const domainAccount = JSON.parse(domainSetupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    domainAccount.embattleDomain = {
      secretId: 101,
      curLayer: 1,
      maxLayer: 0,
      curStatus: 1,
      eventId: 100255,
      passSecret: [],
      treasure: {},
      entryDate: new Date().toISOString().slice(0, 10),
      enterNum: 0,
      freeEntryBonus: 0,
      pendingOptionId: 0,
      pendingRewardDrops: [],
      dropItem: '',
      dropType: 0,
    };
    domainSetupDb.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(domainAccount), accountId);
    domainSetupDb.close();

    const domainInfo = await requestAndDecode({
      name: 'Domain info', code: 9686, type: null, payload: {},
    }, 452, gameProto.secret.AllSecretInfoMsg, (response) => {
      assert.equal(response.allSecretInfoMsg.length, 1);
      assert.equal(Number(response.allSecretInfoMsg[0].secretId), 101);
      assert.equal(Number(response.allSecretInfoMsg[0].curLayer), 1);
      assert.equal(Number(response.allSecretInfoMsg[0].eventId), 100255);
    });
    assert.equal(domainInfo.allSecretInfoMsg[0].curStatus, 1);
    const domainRecord = await requestAndDecode({
      name: 'Domain record', code: 9693, type: null, payload: {},
    }, 455, gameProto.secret.AllSecretInfoMsg, (response) => {
      assert.equal(response.allSecretInfoMsg.length, 1);
      assert.equal(Number(response.allSecretInfoMsg[0].secretId), 101);
      assert.equal(Number(response.allSecretInfoMsg[0].maxLayer), 0);
    });
    assert.equal(Number(domainRecord.allSecretInfoMsg[0].maxLayer), 0);

    const domainPacketsBeforeSkip = received.length;
    send(9687, gameProto.secret.SecretReqMsg, {
      secretId: 101,
      optionId: 1002550,
      curLayer: 1,
      isSkip: true,
    });
    await waitFor(() => received.slice(domainPacketsBeforeSkip).some((packet) => packet.code === 452),
      child, diagnostics, 'release-backed Domain skip state refresh');
    const domainSkipPacket = received.slice(domainPacketsBeforeSkip)
      .find((packet) => packet.code === 452);
    const domainSkip = gameProto.secret.AllSecretInfoMsg.decode(domainSkipPacket.body);
    assert.equal(Number(domainSkip.allSecretInfoMsg[0].curStatus), 4);
    const domainAfterSkipDb = new DatabaseSync(databasePath, { readOnly: true });
    const domainAfterSkip = JSON.parse(domainAfterSkipDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').embattleDomain;
    const domainSkipEvent = domainAfterSkipDb.prepare(`SELECT details_json FROM events
      WHERE name = 'domain-battle-skipped' ORDER BY rowid DESC LIMIT 1`).get();
    domainAfterSkipDb.close();
    assert.equal(Number(domainAfterSkip.curStatus), 4);
    assert.equal(Number(domainAfterSkip.maxLayer), 1);
    assert.ok(domainSkipEvent, 'the valid release event option is settled through its skip operation');

    const domainAdvanceClientId = send(9688, gameProto.secret.SecretReqMsg,
      { secretId: 101, opType: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === domainAdvanceClientId
      && packet.code === 452), child, diagnostics, 'Domain next-layer state refresh');
    const domainAdvance = gameProto.secret.AllSecretInfoMsg.decode(received.find((packet) => (
      packet.clientId === domainAdvanceClientId && packet.code === 452)).body);
    assert.equal(Number(domainAdvance.allSecretInfoMsg[0].curLayer), 2);
    assert.equal(Number(domainAdvance.allSecretInfoMsg[0].curStatus), 1);
    assert.ok(Number(domainAdvance.allSecretInfoMsg[0].eventId) > 0,
      'advancing after a clear selects a release-backed event for the next layer');

    const domainGiveUpClientId = send(9688, gameProto.secret.SecretReqMsg,
      { secretId: 101, opType: 2 });
    const domainGiveUp = gameProto.secret.AllSecretInfoMsg.decode((await waitFor(() => received.some(
      (packet) => packet.clientId === domainGiveUpClientId && packet.code === 452),
    child, diagnostics, 'Domain give-up state refresh'), received.find((packet) => (
      packet.clientId === domainGiveUpClientId && packet.code === 452)).body));
    assert.equal(Number(domainGiveUp.allSecretInfoMsg[0].curLayer), 1);
    assert.equal(Number(domainGiveUp.allSecretInfoMsg[0].curStatus), 1);
    assert.equal(Number(domainGiveUp.allSecretInfoMsg[0].eventId), 0);
    const domainAfterGiveUpDb = new DatabaseSync(databasePath, { readOnly: true });
    const domainAfterGiveUp = JSON.parse(domainAfterGiveUpDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').embattleDomain;
    domainAfterGiveUpDb.close();
    assert.equal(Number(domainAfterGiveUp.curLayer), 1);
    assert.equal(Number(domainAfterGiveUp.curStatus), 1);
    assert.equal(Number(domainAfterGiveUp.eventId), 0);

    // Cover the remaining release-backed Domain option paths: a real battle
    // option, a treasure exchange, and a paid revive after a failed battle.
    const domainExchangeSetupDb = new DatabaseSync(databasePath);
    const domainExchangeAccount = JSON.parse(domainExchangeSetupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    domainExchangeAccount.embattleDomain = {
      ...domainAfterGiveUp,
      secretId: 101,
      curLayer: 1,
      maxLayer: 0,
      curStatus: 1,
      eventId: 200001,
      passSecret: [],
      treasure: {},
      pendingOptionId: 0,
      pendingRewardDrops: [],
      dropItem: '',
      dropType: 0,
    };
    domainExchangeSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(domainExchangeAccount), accountId);
    domainExchangeSetupDb.close();

    const domainExchangeClientId = send(9687, gameProto.secret.SecretReqMsg, {
      secretId: 101, optionId: 2000101, curLayer: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === domainExchangeClientId
      && packet.code === 452), child, diagnostics, 'release-backed Domain treasure exchange');
    const domainExchangeResponse = gameProto.secret.AllSecretInfoMsg.decode(received.find((packet) => (
      packet.clientId === domainExchangeClientId && packet.code === 452)).body);
    assert.equal(Number(domainExchangeResponse.allSecretInfoMsg[0].curLayer), 2);
    const domainAfterExchangeDb = new DatabaseSync(databasePath, { readOnly: true });
    const domainAfterExchange = JSON.parse(domainAfterExchangeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').embattleDomain;
    const domainExchangeEvent = domainAfterExchangeDb.prepare(`SELECT details_json FROM events
      WHERE name = 'domain-treasure-option-selected' ORDER BY rowid DESC LIMIT 1`).get();
    domainAfterExchangeDb.close();
    assert.equal(Number(domainAfterExchange.treasure['101']), 1,
      'the release-defined exchange grants its configured Domain treasure');
    assert.equal(Number(domainAfterExchange.curLayer), 2,
      'the treasure exchange advances to the next release-backed layer');
    assert.ok(domainExchangeEvent, 'the treasure exchange is recorded once');

    const domainBattleClientId = send(9687, gameProto.secret.SecretReqMsg, {
      secretId: 101, optionId: 1002550, curLayer: 2, isSkip: false,
    });
    await waitFor(() => received.some((packet) => packet.clientId === domainBattleClientId
      && packet.code === 157), child, diagnostics, 'Domain battle option preparation');
    const domainBattlePrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) => (
      packet.clientId === domainBattleClientId && packet.code === 157)).body);
    assert.equal(Number(domainBattlePrepare.battleType), 22,
      'a non-skip Domain option starts the native Domain battle type');
    const domainBattleLoadClientId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: domainBattlePrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === domainBattleLoadClientId
      && packet.code === 156), child, diagnostics, 'Domain battle asset-load completion');
    const domainWithdrawClientId = send(10518, gameProto.battle.BattleReqMsg, {
      battleId: domainBattlePrepare.battleId, otherObj: 0,
    });
    const domainBattleReport = gameProto.battle.BattleReportMsg.decode(await waitFor(() => received.some(
      (packet) => packet.clientId === domainWithdrawClientId && packet.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
          === String(domainBattlePrepare.battleId)),
    child, diagnostics, 'Domain loss result from an explicit withdrawal').then(() => received.find((packet) => (
      packet.clientId === domainWithdrawClientId && packet.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
          === String(domainBattlePrepare.battleId))).body));
    assert.equal(Number(domainBattleReport.battleResult), 2,
      'withdrawing from the active Domain fight settles a loss');
    const domainFailedDb = new DatabaseSync(databasePath, { readOnly: true });
    const domainFailedState = JSON.parse(domainFailedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    domainFailedDb.close();
    assert.equal(Number(domainFailedState.embattleDomain.curStatus), 3,
      'a lost Domain battle persists the revive-eligible state');

    const domainReviveBefore = (Number(domainFailedState.balens) || 0)
      + (Number(domainFailedState.boundBalens) || 0);
    const domainReviveClientId = send(9688, gameProto.secret.SecretReqMsg,
      { secretId: 101, opType: 3 });
    await waitFor(() => received.some((packet) => packet.clientId === domainReviveClientId
      && packet.code === 157), child, diagnostics, 'paid Domain battle revive');
    const domainRevivePrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) => (
      packet.clientId === domainReviveClientId && packet.code === 157)).body);
    assert.equal(Number(domainRevivePrepare.battleType), 22);
    const domainRevivedDb = new DatabaseSync(databasePath, { readOnly: true });
    const domainRevivedState = JSON.parse(domainRevivedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    domainRevivedDb.close();
    assert.equal(Number(domainRevivedState.embattleDomain.curStatus), 2,
      'revive restarts the pending Domain encounter');
    assert.equal((Number(domainRevivedState.balens) || 0)
      + (Number(domainRevivedState.boundBalens) || 0), domainReviveBefore - 5,
    'revive consumes the configured five-Balens cost exactly once, bound-first');
    const domainReviveLoadClientId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: domainRevivePrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === domainReviveLoadClientId
      && packet.code === 156), child, diagnostics, 'revived Domain battle load');
    const domainReviveWithdrawClientId = send(10518, gameProto.battle.BattleReqMsg, {
      battleId: domainRevivePrepare.battleId, otherObj: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === domainReviveWithdrawClientId
      && packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(domainRevivePrepare.battleId)), child, diagnostics,
    'revived Domain encounter cleanup');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'Domain battle, exchange, and revive operations keep the socket open');

    const serviceRankBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const serviceRankBefore = serviceRankBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state;
    serviceRankBeforeDb.close();
    const serviceRankClientId = send(9695, gameProto.active.OpenServiceRankInfoReq, {
      type: 510,
      time: '2026-11-29',
    });
    await waitFor(() => received.some((packet) => packet.clientId === serviceRankClientId
      && packet.code === 456), child, diagnostics, 'open-service ranking snapshot');
    const serviceRankReply = gameProto.active.OpenServiceRankInfoRes.decode(received.find((packet) => (
      packet.clientId === serviceRankClientId && packet.code === 456)).body);
    assert.equal(Number(serviceRankReply.type), 510);
    assert.equal(serviceRankReply.time, '2026-11-29');
    assert.deepEqual(serviceRankReply.info, [],
      'without a historical ranking ledger the server returns the native empty snapshot');
    const serviceRankAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const serviceRankAfter = serviceRankAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state;
    const serviceRankEvent = serviceRankAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'open-service-history-ranking-snapshot-returned'
      ORDER BY rowid DESC LIMIT 1`).get();
    const serviceRankUnhandled = Number(serviceRankAfterDb.prepare(`SELECT COUNT(*) AS count
      FROM events WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 9695`).get().count);
    serviceRankAfterDb.close();
    assert.equal(serviceRankAfter, serviceRankBefore, 'ranking lookup does not mutate account state');
    assert.equal(JSON.parse(serviceRankEvent.details_json).reason,
      'historical-ranking-ledger-unavailable');
    assert.equal(serviceRankUnhandled, 0);
    assert.equal(socket.readyState, WebSocket.OPEN);

    assert.equal(socket.readyState, WebSocket.OPEN, 'Domain requests keep the game socket connected');

    assert.deepEqual(packetErrors, []);
    const finalDb = new DatabaseSync(databasePath, { readOnly: true });
    const unhandled = finalDb.prepare("SELECT details_json FROM events WHERE name = 'protocol-unhandled'").all()
      .map((row) => JSON.parse(row.details_json));
    const unhandledCodes = unhandled.map((row) => Number(row.code));
    for (const request of requests) {
      assert.equal(unhandledCodes.includes(request.code), false,
        `${request.name} was logged as an unhandled request`);
    }
    assert.equal(unhandledCodes.includes(5008), false, 'fashion visibility is a recognized request');
    assert.equal(unhandledCodes.includes(5010), false, 'player bag expansion is a recognized request');
    assert.equal(unhandledCodes.includes(5005), false, 'single-item bag moves are recognized');
    for (const code of [8688, 8689, 8690, 8692]) {
      assert.equal(unhandledCodes.includes(code), false, `Cloud City request ${code} is recognized`);
    }
    assert.equal(unhandledCodes.includes(5007), false, 'bag item sale is a recognized request');
    assert.equal(unhandledCodes.includes(8484), false, 'Soul Crystal use is a recognized request');
    assert.equal(unhandledCodes.includes(8624), false, 'batch bag sale is a recognized request');
    assert.equal(unhandledCodes.includes(8220), false, 'bag arrange is a recognized request');
    assert.equal(unhandledCodes.includes(8643), false, 'batch bag move is a recognized request');
    assert.equal(unhandledCodes.includes(8346), false, 'bag deletion is a recognized request');
    assert.equal(unhandledCodes.includes(15044), false, 'farm operations are a recognized request');
    assert.equal(unhandledCodes.includes(8747), false, 'castle entry is recognized as one-way');
    assert.equal(unhandledCodes.includes(9645), true, 'unknown route remains visible for diagnosis');
    assert.equal(unhandled.some((row) => Number(row.code) === 9645 && Number(row.routeId) === 200), false,
      'the charge-lottery bootstrap route is recognized');
    assert.equal(unhandledCodes.includes(8513), false, 'local VIP panel open is recognized');
    assert.equal(unhandledCodes.includes(8530), false, 'mount avatar initialization is recognized');
    assert.equal(unhandledCodes.includes(8199), false, 'equipment detail lookup is recognized');
    assert.equal(unhandledCodes.includes(8257), false, 'local character name search is recognized');
    assert.equal(unhandledCodes.includes(8705), false, 'small bugle count lookup is recognized');
    assert.equal(unhandledCodes.includes(8198), false, 'small bugle chat is recognized');
    assert.equal(unhandledCodes.includes(5011), false, 'large bugle chat is recognized');
    assert.equal(unhandledCodes.includes(8327), false, 'local City Gold Levy requests are recognized');
    assert.equal(unhandledCodes.includes(5172), false, 'building order quickening is recognized');
    assert.equal(unhandled.find((row) => Number(row.code) === 9645).name,
      'C_CCCACTIVE_CLIENTOP');
    const inactiveChargeLotteryEvent = finalDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
      .all().map((row) => JSON.parse(row.details_json))
      .find((event) => event.service === 'charge-lottery');
    assert.equal(inactiveChargeLotteryEvent && inactiveChargeLotteryEvent.reason,
      'no-active-local-schedule-or-reward-table');
    const ignoredLeedEvents = finalDb.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'")
      .all().map((row) => JSON.parse(row.details_json));
    assert.ok(ignoredLeedEvents.some((event) => event.service === 'daily-activity-click-counter'
      && event.reason === 'no-active-client-caller-or-local-counter-source'));
    const devotionRejections = finalDb.prepare(`SELECT details_json FROM events
      WHERE name = 'daily-devotion-chest-claim-rejected'`).all()
      .map((row) => JSON.parse(row.details_json));
    const rejectedWeeklyDevotionChest = devotionRejections.find((event) => event.kind === 1
      && event.site === 3 && event.reason === 'not-enough-points');
    assert.ok(rejectedWeeklyDevotionChest,
      'an ineligible weekly chest is rejected through its own claim path');
    assert.ok(devotionRejections.some((event) => event.kind === 0 && event.site === 1
      && event.reason === 'already-claimed'),
    'a repeated successful daily chest is rejected as already claimed');
    const inbound = finalDb.prepare("SELECT details_json FROM events WHERE name = 'protocol-inbound'").all()
      .map((row) => JSON.parse(row.details_json));
    const traceNames = new Map([
      [8513, 'C_VIP_OPEN'],
      [8271, 'C_WORLDBOSS_STATE'], [8322, 'C_LEED_CLIENT'],
      [8234, 'C_LEED_ADD'], [8235, 'C_LEED_FINISH'],
      [8236, 'C_DEGREE_ACTIVITY_DATA_REFRESH'], [8518, 'C_CLICKDATALIST'],
      [8530, 'C_MOUNT_AVATARLIST'],
      [8201, 'C_PHYSICLIST_BYGRID'],
      [8200, 'C_SIMPLEUSER_INFO'],
      [8257, 'C_PLAYER_SEARCH'],
      [8199, 'C_BAG_EQUIPLOOK'],
      [8705, 'C_SMALL_BUGLE_FREE_COUNT'],
      [8198, 'C_BAG_USESMALLBUGLE'], [5011, 'C_BAG_USEBIGBUGLE'],
      [8327, 'C_GOLD_IMPOSE'],
      [5172, 'U_C_BUILDING_ORDER_QUICK'],
      [15044, 'CH_FARM_OPER_CHECK'],
      [5015, 'U_C_CASTLE_UPDATE'], [20010, 'C_CHECK_ACCELERATOR'],
      [8347, 'C_USER_BIND_QUERY'], [8586, 'C_SUMACTIVE_GATE'], [8791, 'C_GROWTH_FUND_INFO'],
      [8800, 'C_ALL_CHANGE_OP'], [8801, 'C_FETCH_TOKEN'],
      [9071, 'C_DRAGON_CRYSTAL_MINING'], [9078, 'C_SEASON_SHOP_REQ'],
      [9079, 'C_CRISIS_COLLECT'],
      [9525, 'C_MAPBOSS_DATAS'], [9588, 'C_OUT_CITY_GOLDN_LIST'],
      [8688, 'C_PLAYER_SPACE_ENTER'], [8689, 'C_PLAYER_SPACE_LEAVE'],
      [8690, 'C_PLAYER_SPACE_MOVE'], [8692, 'C_PLAYER_SPACE_NODE_TRIGGER'],
      [9628, 'C_DISCOUNT_MALL_OP'], [15013, 'U_CH_RECOMMENDLIST'],
      [15029, 'CH_EXCHANGE_STATE'], [15050, 'CH_FRIEND_REQMSG_ACT'],
      [8747, 'C_ENTER_CASTLE'],
      [5008, 'U_C_HERO_UPDATE_EQUIPMENT'], [8346, 'C_BAG_REMOVE'],
      [5005, 'U_C_BAG_MOVE'],
      [5010, 'U_C_BAG_BUY'],
      [8484, 'C_BAG_USESTORE'],
      [5007, 'U_C_BAG_SELL'],
      [8624, 'C_BAG_BATCH_SELL'],
      [8220, 'C_BAG_ARRANGE'], [8643, 'C_BAG_BATCH_MOVE'],
      [5022, 'U_C_MAILITEM_MOVE'],
      [8206, 'U_C_MAIL_DEL'],
    ]);
    for (const [code, name] of traceNames) {
      assert.ok(inbound.some((row) => Number(row.code) === code && row.name === name),
        `${name} was not traced by the server`);
    }
    for (const [routeId, name] of [
      [18, 'C_CHAIRS_CLIENT_OP'], [122, 'C_OPTION_PACKS_REQ'],
      [134, 'U_C_STAR_MOON_RUINS_REQUEST'], [143, 'C_CHARGE_LOTTERY_V2_ACTIVE_REQ'],
      [151, 'U_C_STAR_MOON_RUINS_REQUEST:ELEMENT_SHINE'],
      [200, 'C_CCCACTIVE_CLIENTOP:CHARGELOTTERY'],
      [147, 'C_CCCACTIVE_CLIENTOP:PHANTOM_COLOR'],
      [148, 'C_CCCACTIVE_CLIENTOP:RECHARGE_RANK'],
      [149, 'C_CCCACTIVE_CLIENTOP:GACHA_MACHINE'],
      [150, 'C_CCCACTIVE_CLIENTOP:RECALL_REGRESS'],
    ]) {
      assert.ok(inbound.some((row) => Number(row.code) === 9645
        && Number(row.routeId) === routeId && row.name === name),
      `multiplexed request route ${routeId} is logged as ${name}`);
    }
    finalDb.close();

    // Smoke every unique non-login client command ID through an isolated
    // authenticated gateway. Empty protobuf messages are valid wire payloads;
    // this verifies routing/rejection safety and that optional remote services
    // do not tear down the session. Login and 9645 multiplex routes have their
    // own schema-specific end-to-end coverage above and in login-flow tests.
    const separatelyTestedCodes = new Set([
      20001, 9645,
      8234, 8235, 8236, 8518,
      8688, 8689, 8690, 8692,
      8504,
      // Home requests can mutate daily counters, balances, timers and
      // inventory. Cover them with their schema-specific cases rather than
      // sending an extra empty-payload copy in the catalog smoke sweep.
      8219, 15017, 5178, 8773, 15044, 15058, 9069,
      28672, 28674, 28676, 28678, 28680,
    ]);
    const catalogSweepCodes = [...CLIENT_REQUESTS_BY_CODE.keys()]
      .filter((code) => !separatelyTestedCodes.has(Number(code)));
    for (const code of catalogSweepCodes) send(Number(code), null, {});
    const afterCatalogSweep = {
      name: 'post-catalog-sweep connection probe', code: 8271, type: null, payload: {}, timeoutMs: 12000,
    };
    await requestAndDecode(afterCatalogSweep, 4182, gameProto.campaign.WorldBossStateMsg,
      (message) => assert.deepEqual(message.worldBossInfo.map((entry) => Number(entry.campaignId)),
        [5001, 5002, 5003, 5004]));
    assert.equal(socket.readyState, WebSocket.OPEN,
      `all ${catalogSweepCodes.length} unique game command IDs leave the gateway usable`);

    // Enter the release-backed Worg campaign to provide the active-map
    // context used by C_PLAYER_NODE_STATE. The test exercises only the native
    // node-state acknowledgement and its ownership/map validation.
    const nodeStateSetupDb = new DatabaseSync(databasePath);
    // The catalog smoke sweep dispatches many valid protobuf requests without
    // awaiting each one. Some handlers may still be committing account state
    // when this test seeds the campaign precondition; wait for those short
    // transactions instead of failing immediately with SQLITE_BUSY.
    nodeStateSetupDb.exec('PRAGMA busy_timeout = 5000');
    const nodeStateSetupRow = nodeStateSetupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    const nodeStateSetup = JSON.parse(nodeStateSetupRow.game_state);
    nodeStateSetup.weary = 120;
    nodeStateSetup.wearyRecoveryAt = Date.now();
    nodeStateSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(nodeStateSetup), accountId);
    nodeStateSetupDb.close();
    const nodeStateSetupClientId = send(5039, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 0,
      paraInt2: 1001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === nodeStateSetupClientId && packet.code === 125)
      && received.some((packet) => packet.clientId === nodeStateSetupClientId && packet.code === 127),
    child, diagnostics, 'campaign scene setup for node-state request');

    const nodeStateClientId = send(8301, gameProto.campaign.PlayerNodeStateMsg, {
      armyId: accountId,
      isStand: false,
      mapId: 1021,
      nodeId: 102101,
    });
    await waitFor(() => received.some((packet) => packet.clientId === nodeStateClientId && packet.code === 4208),
      child, diagnostics, 'campaign player node-state acknowledgement');
    const nodeStateReply = gameProto.campaign.PlayerNodeStateMsg.decode(
      received.find((packet) => packet.clientId === nodeStateClientId && packet.code === 4208).body,
    );
    assert.equal(Number(nodeStateReply.armyId), accountId);
    assert.equal(Number(nodeStateReply.mapId), 1021);
    assert.equal(Number(nodeStateReply.nodeId), 102101);
    assert.equal(nodeStateReply.isStand, false);
    const nodeStateTraceDb = new DatabaseSync(databasePath, { readOnly: true });
    const nodeStateTraces = nodeStateTraceDb.prepare(`SELECT details_json FROM events
      WHERE name = 'protocol-inbound'`).all()
      .map((row) => JSON.parse(row.details_json))
      .filter((event) => Number(event.code) === 8301);
    nodeStateTraceDb.close();
    assert.ok(nodeStateTraces.some((event) => event.name === 'C_PLAYER_NODE_STATE'
      && Number(event.payload.armyId) === accountId && Number(event.payload.nodeId) === 102101));

    const wrongArmyNodeStateClientId = send(8301, gameProto.campaign.PlayerNodeStateMsg, {
      armyId: accountId + 1,
      isStand: false,
      mapId: 1021,
      nodeId: 102101,
    });
    await waitFor(() => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const rejected = stateDb.prepare(`SELECT details_json FROM events
        WHERE name = 'campaign-player-node-state-rejected'`).all()
        .map((row) => JSON.parse(row.details_json));
      stateDb.close();
      return rejected.some((event) => event.reason === 'army-does-not-belong-to-player');
    }, child, diagnostics, 'invalid campaign node-state ownership rejection');
    assert.equal(received.some((packet) => packet.clientId === wrongArmyNodeStateClientId && packet.code === 4208),
      false, 'the server does not echo a node-state update for another player army');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'valid and rejected node-state updates keep the game connection open');

    const batterCountId = send(8282, gameProto.campaign.BatterLastInfoMsg, { count: 7 });
    await waitFor(() => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const stateRow = stateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId);
      stateDb.close();
      return Number(JSON.parse(stateRow.game_state || '{}').lastCampaignBattleBatterCount?.count) === 7;
    }, child, diagnostics, 'campaign maximum-combo report persistence');
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      const eventRow = eventDb.prepare(`SELECT details_json FROM events
        WHERE name = 'campaign-battle-combo-reported' ORDER BY id DESC LIMIT 1`).get();
      eventDb.close();
      return Boolean(eventRow);
    }, child, diagnostics, 'campaign maximum-combo report event');
    const batterCountDb = new DatabaseSync(databasePath, { readOnly: true });
    const batterCountState = JSON.parse(batterCountDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const batterCountEvents = batterCountDb.prepare(`SELECT details_json FROM events
      WHERE name = 'campaign-battle-combo-reported' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json));
    batterCountDb.close();
    assert.equal(Number(batterCountState.lastCampaignBattleBatterCount.count), 7);
    assert.equal(Number(batterCountState.lastCampaignBattleBatterCount.mapId), 1021,
      'combo report is associated with the active campaign map');
    assert.ok(batterCountEvents.some((event) => Number(event.count) === 7
      && Number(event.mapId) === 1021));
    assert.equal(received.some((packet) => packet.clientId === batterCountId), false,
      'the client contract is one-way and has no response packet');
    const invalidBatterCountId = send(8282, gameProto.campaign.BatterLastInfoMsg, { count: 2 });
    await waitFor(() => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const stateRow = stateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId);
      const rejected = stateDb.prepare(`SELECT details_json FROM events
        WHERE name = 'campaign-battle-combo-report-rejected' ORDER BY id DESC LIMIT 1`).get();
      stateDb.close();
      return Number(JSON.parse(stateRow.game_state || '{}').lastCampaignBattleBatterCount?.count) === 7
        && Boolean(rejected);
    }, child, diagnostics, 'invalid campaign maximum-combo report rejection');
    assert.equal(received.some((packet) => packet.clientId === invalidBatterCountId), false);
    assert.equal(socket.readyState, WebSocket.OPEN,
      'valid and rejected one-way combo reports keep the game connection open');

    const renameSetupDb = new DatabaseSync(databasePath);
    const renameSetupRow = renameSetupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    const renameSetupState = JSON.parse(renameSetupRow.game_state);
    renameSetupState.inventory.push({ templateId: 208018, count: 1, pos: 14, bagType: 1, objectId: 0 });
    renameSetupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(renameSetupState), accountId);
    renameSetupDb.close();

    const invalidRenameId = send(8345, gameProto.player.PlayerRenameReqMsg, {
      nickName: 'Bad/name', type: 1, pos: 14,
    });
    await waitFor(() => received.some((packet) => packet.clientId === invalidRenameId && packet.code === 4271),
      child, diagnostics, 'invalid rename rejection');
    assert.equal(gameProto.player.PlayerRenameRspMsg.decode(
      received.find((packet) => packet.clientId === invalidRenameId && packet.code === 4271).body,
    ).result, false);

    const renameId = send(8345, gameProto.player.PlayerRenameReqMsg, {
      nickName: 'ObsProbe', type: 1, pos: 14,
    });
    await waitFor(() => received.some((packet) => packet.clientId === renameId && packet.code === 4271)
      && received.some((packet) => packet.clientId === renameId && packet.code === 3)
      && received.some((packet) => packet.clientId === renameId && packet.code === 113)
      && received.some((packet) => packet.clientId === renameId && packet.code === 115),
    child, diagnostics, 'rename card consumption and live character refresh');
    assert.equal(gameProto.player.PlayerRenameRspMsg.decode(
      received.find((packet) => packet.clientId === renameId && packet.code === 4271).body,
    ).result, true);
    assert.equal(gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === renameId && packet.code === 3).body,
    ).nickName, 'ObsProbe');
    assert.equal(gameProto.army.SimpleHeroInfoMsg.decode(
      received.find((packet) => packet.clientId === renameId && packet.code === 113).body,
    ).nickName, 'ObsProbe');
    const renameDb = new DatabaseSync(databasePath, { readOnly: true });
    const renamedAccount = renameDb.prepare('SELECT nick_name, game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    renameDb.close();
    const renamedState = JSON.parse(renamedAccount.game_state);
    assert.equal(renamedAccount.nick_name, 'ObsProbe');
    assert.equal(renamedState.inventory.some((item) => Number(item.templateId) === 208018), false,
      'success consumes exactly the selected Rename Card');

    const duplicateRenameId = send(8345, gameProto.player.PlayerRenameReqMsg, {
      nickName: 'SecondName', type: 1, pos: 14,
    });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateRenameId && packet.code === 4271),
      child, diagnostics, 'missing rename card rejection');
    assert.equal(gameProto.player.PlayerRenameRspMsg.decode(
      received.find((packet) => packet.clientId === duplicateRenameId && packet.code === 4271).body,
    ).result, false);

    // Exercise the Home Tree response as the game client does. The result
    // message must decode and be nonempty (the client skips its animation when
    // this list is empty), while FarmInfo supplies the refreshed tree model.
    const treeWaterClientId = send(15017, gameProto.building.BuildingReqMsg, { userId: accountId });
    await waitFor(() => received.some((packet) => packet.clientId === treeWaterClientId && packet.code === 147)
      && received.some((packet) => packet.clientId === treeWaterClientId && packet.code === 4386)
      && received.some((packet) => packet.clientId === treeWaterClientId && packet.code === 109),
    child, diagnostics, 'Home Tree energize result, state refresh, and Gold refresh');
    const treeWater = gameProto.farm.TreeUpdateRsp.decode(
      received.find((packet) => packet.clientId === treeWaterClientId && packet.code === 147).body,
    );
    assert.equal(Number(treeWater.tree[0].waterCount), 1);
    assert.equal(treeWater.harvestMsg.length, 1,
      'the client needs a result message to play the energize animation and update its progress view');
    assert.match(treeWater.harvestMsg[0], /Tree energized/);
    const farmAfterWater = gameProto.farm.FarmInfoRspMsg.decode(
      received.find((packet) => packet.clientId === treeWaterClientId && packet.code === 4386).body,
    );
    assert.equal(Number(farmAfterWater.treeInfo.waterCount), 1,
      'FarmInfo carries the updated Home Tree state for the normal Farm model refresh');

    const afterFirstTreeWaterDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterFirstTreeWater = JSON.parse(afterFirstTreeWaterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterFirstTreeWaterDb.close();
    const repeatTreeWaterId = send(15017, gameProto.building.BuildingReqMsg, { userId: accountId });
    await waitFor(() => received.some((packet) => packet.clientId === repeatTreeWaterId && packet.code === 111)
      && received.some((packet) => packet.clientId === repeatTreeWaterId && packet.code === 4386),
    child, diagnostics, 'Home Tree self-energize cooldown rejection');
    const repeatTreeWaterNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === repeatTreeWaterId && packet.code === 111).body,
    );
    assert.match(repeatTreeWaterNotice.encodeMsg, /10 minutes/i);
    const afterRepeatTreeWaterDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterRepeatTreeWater = JSON.parse(afterRepeatTreeWaterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterRepeatTreeWaterDb.close();
    assert.equal(afterRepeatTreeWater.homeTree.waterCount, afterFirstTreeWater.homeTree.waterCount);
    assert.equal(afterRepeatTreeWater.farm.gp, afterFirstTreeWater.farm.gp,
      'a cooldown rejection grants no extra Home EXP');

    const friendTreeWaterId = send(15017, gameProto.building.BuildingReqMsg, {
      userId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendTreeWaterId && packet.code === 147)
      && received.some((packet) => packet.clientId === friendTreeWaterId && packet.code === 4386)
      && received.some((packet) => packet.clientId === friendTreeWaterId && packet.code === 109),
    child, diagnostics, 'friend Home Tree energize');
    const friendTreeWater = gameProto.farm.TreeUpdateRsp.decode(
      received.find((packet) => packet.clientId === friendTreeWaterId && packet.code === 147).body,
    );
    assert.equal(Number(friendTreeWater.tree[0].userId), friendAccountId);
    assert.equal(Number(friendTreeWater.tree[0].waterCount), 1);
    const friendTreeWaterStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const friendTreeWaterActorState = JSON.parse(friendTreeWaterStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const friendTreeWaterTargetState = JSON.parse(friendTreeWaterStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    friendTreeWaterStateDb.close();
    assert.ok(friendTreeWaterActorState.homeTreeHelp.userIds.includes(friendAccountId),
      'the friend energize daily limit is saved on the helping character');
    assert.equal(friendTreeWaterTargetState.homeTree.waterCount, 1,
      'friend energizing advances the selected friend’s tree');

    const friendTreeClientId = send(8219, gameProto.farm.FriendTreeReq, { friendId: [accountId] });
    await waitFor(() => received.some((packet) => packet.clientId === friendTreeClientId && packet.code === 4146),
      child, diagnostics, 'Home Tree panel owner state');
    const friendTree = gameProto.farm.FriendTreeRsp.decode(
      received.find((packet) => packet.clientId === friendTreeClientId && packet.code === 4146).body,
    );
    assert.equal(friendTree.treeInfo.length, 1);
    assert.equal(Number(friendTree.treeInfo[0].waterCount), 1);

    const invalidTreeSlotBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const invalidTreeSlotBefore = JSON.parse(invalidTreeSlotBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    invalidTreeSlotBeforeDb.close();
    const invalidTreeSlotId = send(5178, gameProto.building.BuildingReqMsg, { index: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === invalidTreeSlotId && packet.code === 111)
      && received.some((packet) => packet.clientId === invalidTreeSlotId && packet.code === 4386),
    child, diagnostics, 'unsupported Home Tree harvest slot rejection');
    const invalidTreeSlotNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === invalidTreeSlotId && packet.code === 111).body,
    );
    assert.match(invalidTreeSlotNotice.encodeMsg, /slot is unavailable/i);
    const invalidTreeSlotAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const invalidTreeSlotAfter = JSON.parse(invalidTreeSlotAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    invalidTreeSlotAfterDb.close();
    assert.deepEqual(invalidTreeSlotAfter.homeTree, invalidTreeSlotBefore.homeTree,
      'unsupported slots do not alter the tree or create a reward');

    const unripeTreeSeedDb = new DatabaseSync(databasePath);
    const unripeTreeState = JSON.parse(unripeTreeSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unripeTreeState.homeTree.fruitCount = 0;
    unripeTreeState.homeTree.nextPickAt = Date.now() + 60_000;
    unripeTreeSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(unripeTreeState), accountId);
    unripeTreeSeedDb.close();
    const unripeTreePickId = send(5178, gameProto.building.BuildingReqMsg, { index: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === unripeTreePickId && packet.code === 111)
      && received.some((packet) => packet.clientId === unripeTreePickId && packet.code === 4386),
    child, diagnostics, 'unripe Home Tree harvest rejection');
    const unripeTreeNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === unripeTreePickId && packet.code === 111).body,
    );
    assert.match(unripeTreeNotice.encodeMsg, /not ready to harvest/i);
    const unripeTreeAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const unripeTreeAfter = JSON.parse(unripeTreeAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    unripeTreeAfterDb.close();
    assert.equal(unripeTreeAfter.homeTree.fruitCount, 0,
      'an unripe harvest does not claim fruit or fabricate currency');
    assert.equal(unripeTreeAfter.homeTree.nextPickAt, unripeTreeState.homeTree.nextPickAt);

    const preHarvestDb = new DatabaseSync(databasePath);
    const preHarvestState = JSON.parse(preHarvestDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    preHarvestState.homeTree.fruitCount = 1;
    preHarvestState.homeTree.nextPickAt = Date.now();
    preHarvestDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(preHarvestState), accountId);
    preHarvestDb.close();
    const treePickClientId = send(5178, gameProto.building.BuildingReqMsg, { index: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === treePickClientId && packet.code === 147)
      && received.some((packet) => packet.clientId === treePickClientId && packet.code === 4386)
      && received.some((packet) => packet.clientId === treePickClientId && packet.code === 109),
    child, diagnostics, 'Home Tree harvest result, state refresh, and Gold refresh');
    const treePick = gameProto.farm.TreeUpdateRsp.decode(
      received.find((packet) => packet.clientId === treePickClientId && packet.code === 147).body,
    );
    assert.equal(treePick.tree[0].fruitCount, 0);
    assert.equal(treePick.pickMsg.length, 1,
      'the client needs a pick result message to animate and report a Home Tree harvest');

    const beforeIrrigationDb = new DatabaseSync(databasePath, { readOnly: true });
    const beforeIrrigation = JSON.parse(beforeIrrigationDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    beforeIrrigationDb.close();
    const expectedBoundAfterIrrigation = Math.max(0, Number(beforeIrrigation.boundBalens) - 15);
    const expectedBalensAfterIrrigation = Number(beforeIrrigation.balens)
      - Math.max(0, 15 - Number(beforeIrrigation.boundBalens));
    const divineTreeClientId = send(8773, gameProto.farm.DivineTreeReqMsg, { opType: 1, payType: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === divineTreeClientId && packet.code === 4987)
      && received.some((packet) => packet.clientId === divineTreeClientId && packet.code === 3),
    child, diagnostics, 'Ranch Miracle Tree irrigation and currency refresh');
    const divineTree = gameProto.farm.DivineTreeRspMsg.decode(
      received.find((packet) => packet.clientId === divineTreeClientId && packet.code === 4987).body,
    );
    assert.equal(Number(divineTree.data.treeGp), 10);
    const treePlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.clientId === divineTreeClientId && packet.code === 3).body,
    );
    assert.equal(Number(treePlayer.giftToken), expectedBoundAfterIrrigation,
      'Ranch Miracle Tree irrigation spends Bound Balens and immediately refreshes the player HUD');
    const afterIrrigationDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterIrrigation = JSON.parse(afterIrrigationDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    afterIrrigationDb.close();
    assert.equal(Number(afterIrrigation.balens), expectedBalensAfterIrrigation);

    const stagedTreeDb = new DatabaseSync(databasePath);
    const stagedTreeState = JSON.parse(stagedTreeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    stagedTreeState.divineTree.treeStateValue = 0;
    stagedTreeState.divineTree.nextTrainTime = 0;
    stagedTreeState.inventory.push({ id: 'miracle-tree-staged-test', templateId: 208073,
      count: 3, pos: 0, bagType: 0, objectId: 0 });
    stagedTreeDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(stagedTreeState), accountId);
    stagedTreeDb.close();
    const miracleTrainId = send(8773, gameProto.farm.DivineTreeReqMsg, { opType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === miracleTrainId && packet.code === 4987)
      && received.some((packet) => packet.clientId === miracleTrainId && packet.code === 115),
    child, diagnostics, 'Miracle Tree staged-item cultivation');
    const miracleTraining = gameProto.farm.DivineTreeRspMsg.decode(
      received.find((packet) => packet.clientId === miracleTrainId && packet.code === 4987).body,
    );
    assert.equal(Number(miracleTraining.data.treeStateValue), 3);
    const trainedTreeDb = new DatabaseSync(databasePath, { readOnly: true });
    const trainedTreeState = JSON.parse(trainedTreeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    trainedTreeDb.close();
    assert.equal(trainedTreeState.inventory.some((item) => item.id === 'miracle-tree-staged-test'), false,
      'cultivation consumes staged Miracle Tree items through the protocol handler');
    assert.equal(Number(trainedTreeState.gold), Number(stagedTreeState.gold) - 3000,
      'cultivation charges the release-configured Gold cost');

    const claimTreeDb = new DatabaseSync(databasePath);
    trainedTreeState.divineTree.treeStateValue = 1000;
    trainedTreeState.divineTree.nextTrainTime = 0;
    claimTreeDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(trainedTreeState), accountId);
    claimTreeDb.close();
    const miracleClaimId = send(8773, gameProto.farm.DivineTreeReqMsg, { opType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === miracleClaimId && packet.code === 4987)
      && received.some((packet) => packet.clientId === miracleClaimId && packet.code === 115),
    child, diagnostics, 'Miracle Tree reward claim');
    const miracleClaim = gameProto.farm.DivineTreeRspMsg.decode(
      received.find((packet) => packet.clientId === miracleClaimId && packet.code === 4987).body,
    );
    assert.equal(Number(miracleClaim.data.treeStateValue), 0);
    const claimedTreeDb = new DatabaseSync(databasePath, { readOnly: true });
    const claimedTreeState = JSON.parse(claimedTreeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    claimedTreeDb.close();
    assert.ok(claimedTreeState.inventory.some((item) => Number(item.templateId) === 2060909
      && Number(item.count) >= 10), 'the level-zero Miracle Tree reward is delivered to the bag');

    // Personal mail costs the release-defined 100 Gold, persists for the
    // recipient, and is pushed immediately to an online inbox.
    const mailSenderSeedDb = new DatabaseSync(databasePath);
    const mailSenderSeed = JSON.parse(mailSenderSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    mailSenderSeed.gold = 100;
    mailSenderSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(mailSenderSeed), friendAccountId);
    mailSenderSeedDb.close();
    const playerMailClientId = sendFriend(8205, gameProto.mail.MailSendReqMsg, {
      receiverUserId: [accountId],
      title: 'Packet audit mail',
      contents: '8205 personal mail integration check',
      sendType: 1,
      payType: 0,
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === playerMailClientId && packet.code === 3)
      && friendReceived.some((packet) => packet.clientId === playerMailClientId && packet.code === 109)
      && received.some((packet) => packet.code === 4131 && gameProto.mail.ReceiveMailMsg.decode(packet.body)
        .mailInfos.some((mailInfo) => mailInfo.title === 'Packet audit mail')),
    child, diagnostics, 'personal mail send, Gold update, and recipient inbox push');
    const senderMailGold = gameProto.castle.CastleYieldMsg.decode(
      friendReceived.find((packet) => packet.clientId === playerMailClientId && packet.code === 109).body,
    );
    assert.equal(Number(senderMailGold.goldTotalCount), 0, 'sending mail updates the sender Gold HUD');
    const receivedPlayerMail = gameProto.mail.ReceiveMailMsg.decode(
      received.find((packet) => packet.code === 4131 && gameProto.mail.ReceiveMailMsg.decode(packet.body)
        .mailInfos.some((mailInfo) => mailInfo.title === 'Packet audit mail')).body,
    );
    assert.equal(Number(receivedPlayerMail.mailInfos[0].mailType), 1);
    assert.equal(Number(receivedPlayerMail.mailInfos[0].sendId), friendAccountId);
    assert.equal(receivedPlayerMail.mailInfos[0].contents, '8205 personal mail integration check');
    const persistedPlayerMailDb = new DatabaseSync(databasePath, { readOnly: true });
    const persistedPlayerMailState = JSON.parse(persistedPlayerMailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const persistedMailSenderState = JSON.parse(persistedPlayerMailDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    persistedPlayerMailDb.close();
    const persistedPlayerMail = persistedPlayerMailState.mailbox.find((mailInfo) => mailInfo.title === 'Packet audit mail');
    assert.ok(persistedPlayerMail, 'the recipient inbox persists the sent message');
    assert.equal(Number(persistedMailSenderState.gold), 0);

    const rejectedPlayerMailClientId = sendFriend(8205, gameProto.mail.MailSendReqMsg, {
      receiverUserId: [accountId], title: 'No funds', contents: 'Must not be delivered', sendType: 1, payType: 0,
    });
    await waitFor(() => {
      const stateDb = new DatabaseSync(databasePath, { readOnly: true });
      const rejected = stateDb.prepare("SELECT details_json FROM events WHERE name = 'mail-send-rejected'").all()
        .map((row) => JSON.parse(row.details_json));
      stateDb.close();
      return rejected.some((event) => Number(event.userId) === friendAccountId
        && event.reason === 'insufficient-gold');
    }, child, diagnostics, 'personal mail rejects insufficient Gold');
    assert.equal(friendSocket.readyState, WebSocket.OPEN,
      'an unaffordable mail send is handled without dropping the connection');
    assert.equal(rejectedPlayerMailClientId > 0, true);
    const noFundsCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    const stateAfterNoFundsMail = JSON.parse(noFundsCheckDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    noFundsCheckDb.close();
    assert.equal(stateAfterNoFundsMail.mailbox.filter((mailInfo) => mailInfo.title === 'No funds').length, 0);

    // The client reuses staging bag type 0 for temporary Blacksmith/Fashion
    // selections. It commonly sends a one-item return from a stack, and bag
    // positions are local, so 0 -> 0 across bag types must still move.
    const stageSeedDb = new DatabaseSync(databasePath);
    const stageSeedState = JSON.parse(stageSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const nextItemId = Math.max(0, ...stageSeedState.inventory.map((item) => Number(item.id) || 0)) + 1;
    stageSeedState.inventory.push({
      id: nextItemId, templateId: 208005, count: 25, pos: 0, bagType: 0, objectId: 0,
    });
    stageSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(stageSeedState), accountId);
    stageSeedDb.close();

    const stageReturnId = send(5005, gameProto.item.ItemReqMsg, {
      beginBagType: 0, beginObjId: 0, beginPos: 0,
      endBagType: 1, endObjId: 0, endPos: 0, count: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === stageReturnId && packet.code === 115),
      child, diagnostics, 'one-click full stack return from a temporary staging slot');
    const returnedStageDb = new DatabaseSync(databasePath, { readOnly: true });
    const returnedStageState = JSON.parse(returnedStageDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    returnedStageDb.close();
    assert.equal(returnedStageState.inventory.some((item) => Number(item.bagType) === 0), false);
    assert.equal(returnedStageState.inventory
      .filter((item) => Number(item.bagType) === 1 && Number(item.templateId) === 208005)
      .reduce((total, item) => total + Number(item.count || 0), 0), 25,
    'the single client return request clears the staging slot and returns all 25 items');

    const nicknameSearchId = send(15049, gameProto.simple.FriendSearchNickNameReqMsg, {
      nickName: 'ObservedFarmFriend',
    });
    await waitFor(() => received.some((packet) => packet.clientId === nicknameSearchId && packet.code === 4274),
      child, diagnostics, 'friend nickname search');
    const nicknameSearch = gameProto.friend.FriendSearchNickNameRspMsg.decode(
      received.find((packet) => packet.clientId === nicknameSearchId && packet.code === 4274).body,
    );
    assert.ok(nicknameSearch.list.some((friend) => Number(friend.playerId) === friendAccountId));

    const profileSearchId = send(15042, gameProto.simple.FriendSearchConditionReqMsg, {
      pageIndex: 0, sex: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === profileSearchId && packet.code === 4273),
      child, diagnostics, 'friend profile search');
    const profileSearch = gameProto.simple.FriendSearchRspMsg.decode(
      received.find((packet) => packet.clientId === profileSearchId && packet.code === 4273).body,
    );
    assert.ok(profileSearch.snsInfo.some((player) => Number(player.userId || player.id) === friendAccountId));

    const addFriendId = send(15003, gameProto.friend.FriendRelationMsg, {
      nickName: 'ObservedFarmFriend', relation: 1, reqId: 'isolated-friend-request',
    });
    await waitFor(() => received.some((packet) => packet.clientId === addFriendId && packet.code === 78)
      && friendReceived.some((packet) => packet.code === 84)
      && friendReceived.some((packet) => packet.code === 4712),
    child, diagnostics, 'friend request reaches the target and inbox');
    const requestInboxId = sendFriend(15050, gameProto.friend.FriendAddedMsgAct, { op: 2, reqId: '' });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === requestInboxId && packet.code === 4712),
      child, diagnostics, 'friend request inbox returns pending request');
    const requestInbox = gameProto.friend.FriendAddMsgList.decode(
      friendReceived.find((packet) => packet.clientId === requestInboxId && packet.code === 4712).body,
    );
    assert.ok(requestInbox.list.some((entry) => Number(entry.userId) === accountId));

    const acceptFriendId = sendFriend(15012, gameProto.friend.FriendRelationMsg, {
      otherId: accountId, nickName: 'ObservedRequestProbe', relation: 1,
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === acceptFriendId && packet.code === 78)
      && received.some((packet) => packet.clientId === 0 && packet.code === 78)
      && received.some((packet) => packet.clientId === 0 && packet.code === 4156)
      && friendReceived.some((packet) => packet.clientId === acceptFriendId && packet.code === 4156),
    child, diagnostics, 'accepting a friend request establishes and refreshes both sides');

    const friendPlayerInfo = gameProto.player.PlayerMsg.decode(
      friendReceived.find((packet) => packet.clientId === friendLoginClientId && packet.code === 3).body,
    );
    const friendRelationPacket = received.slice().reverse().find((packet) => packet.code === 4156);
    const friendRelation = gameProto.simple.FriendRelationList.decode(friendRelationPacket.body)
      .relationList.find((entry) => Number(entry.player && entry.player.userId) === friendAccountId);
    assert.ok(friendRelation, 'the accepted character appears in the native friends list');
    assert.equal(Number(friendRelation.player.state), 1, 'an active friend is shown online');
    assert.equal(Number(friendRelation.player.grades), Number(friendPlayerInfo.grades),
      'the friend row carries the same character level as the character HUD');
    assert.equal(Number(friendRelation.player.fightingCapacity), Number(friendPlayerInfo.fightingCapacity),
      'the friend row uses the same calculated battle rating as the character HUD');

    // The client uses 15050 ops 2/3 to populate its invitation roster and
    // ops 0/1 to dismiss one invitation or clear the whole roster. Exercise
    // those native request/reply paths against persisted inbox rows.
    const inboxSeedDb = new DatabaseSync(databasePath);
    const inboxSeedState = JSON.parse(inboxSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    inboxSeedState.socialFriendRequests = [
      { userId: friendAccountId, reqId: 'dismiss-one' },
      { userId: friendAccountId, reqId: 'dismiss-all' },
    ];
    inboxSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(inboxSeedState), accountId);
    inboxSeedDb.close();
    for (const op of [2, 3]) {
      const inboxListId = send(15050, gameProto.friend.FriendAddedMsgAct, { op, reqId: '' });
      await waitFor(() => received.some((packet) => packet.clientId === inboxListId && packet.code === 4712),
        child, diagnostics, `friend inbox op ${op}`);
      const inboxList = gameProto.friend.FriendAddMsgList.decode(
        received.find((packet) => packet.clientId === inboxListId && packet.code === 4712).body,
      );
      assert.equal(inboxList.list.length, 2);
    }
    const dismissOneId = send(15050, gameProto.friend.FriendAddedMsgAct, {
      op: 0, reqId: 'dismiss-one',
    });
    await waitFor(() => received.some((packet) => packet.clientId === dismissOneId && packet.code === 4713),
      child, diagnostics, 'dismiss one friend invitation');
    const dismissOne = gameProto.friend.FriendAddedMsgAct.decode(
      received.find((packet) => packet.clientId === dismissOneId && packet.code === 4713).body,
    );
    assert.equal(dismissOne.op, 0);
    assert.equal(dismissOne.reqId, 'dismiss-one');
    const afterDismissOneDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterDismissOneState = JSON.parse(afterDismissOneDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterDismissOneDb.close();
    assert.deepEqual(afterDismissOneState.socialFriendRequests.map((entry) => entry.reqId), ['dismiss-all']);
    const dismissAllId = send(15050, gameProto.friend.FriendAddedMsgAct, { op: 1, reqId: '' });
    await waitFor(() => received.some((packet) => packet.clientId === dismissAllId && packet.code === 4713),
      child, diagnostics, 'dismiss all friend invitations');
    const afterDismissAllDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterDismissAllState = JSON.parse(afterDismissAllDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    afterDismissAllDb.close();
    assert.deepEqual(afterDismissAllState.socialFriendRequests, []);

    // Rose gifts raise both characters' friendship points. The list's level
    // and the friendship progress bar must be derived from the release Type 6
    // friendship thresholds instead of returning a constant grade of zero.
    const roseSeedDb = new DatabaseSync(databasePath);
    const roseSeedState = JSON.parse(roseSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    roseSeedState.inventory = Array.isArray(roseSeedState.inventory) ? roseSeedState.inventory : [];
    const usedRosePositions = new Set(roseSeedState.inventory
      .filter((entry) => Number(entry.bagType ?? 1) === 1)
      .map((entry) => Number(entry.pos)));
    const rosePos = Array.from({ length: 100 }, (_, index) => index + 1)
      .find((position) => !usedRosePositions.has(position));
    assert.ok(rosePos, 'the isolated character has a free main-bag slot for a test rose');
    roseSeedState.inventory.push({ templateId: 2170002, count: 1, pos: rosePos, bagType: 1, objectId: 0 });
    // Existing relationship saves can be asymmetric after an interrupted gift;
    // the higher known total should be retained when another Rose is sent.
    roseSeedState.socialFriendship = { ...(roseSeedState.socialFriendship || {}), [String(friendAccountId)]: 5 };
    const roseRecipientState = JSON.parse(roseSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    roseRecipientState.socialFriendship = { ...(roseRecipientState.socialFriendship || {}), [String(accountId)]: 12 };
    roseSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(roseRecipientState), friendAccountId);
    roseSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(roseSeedState), accountId);
    roseSeedDb.close();
    const giftRoseId = send(5006, gameProto.item.ItemUseMsg, {
      pos: rosePos, bagType: 1, count: 1, friendId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === giftRoseId && packet.code === 4156)
      && friendReceived.some((packet) => packet.clientId === 0 && packet.code === 4156),
    child, diagnostics, 'a Rose gift refreshes friendship grade and progress on both sides');
    const senderFriendship = gameProto.simple.FriendRelationList.decode(
      received.slice().reverse().find((packet) => packet.clientId === giftRoseId && packet.code === 4156).body,
    ).relationList.find((entry) => Number(entry.player && entry.player.userId) === friendAccountId);
    const receiverFriendship = gameProto.simple.FriendRelationList.decode(
      friendReceived.slice().reverse().find((packet) => packet.clientId === 0 && packet.code === 4156).body,
    ).relationList.find((entry) => Number(entry.player && entry.player.userId) === accountId);
    assert.equal(Number(senderFriendship.friendRp), 23);
    assert.equal(Number(senderFriendship.friendGrade), 3,
      '11 friendship points add to the higher existing score and advance to release-config level 3');
    assert.equal(Number(receiverFriendship.friendRp), 23);
    assert.equal(Number(receiverFriendship.friendGrade), 3,
      'the recipient sees the same friendship points and level');

    // Exercise the native proposal/accept flow against the isolated database.
    // The engagement ring is restored only in this test profile.
    const marriageSeedDb = new DatabaseSync(databasePath);
    const marriageSeed = JSON.parse(marriageSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    marriageSeed.inventory = Array.isArray(marriageSeed.inventory) ? marriageSeed.inventory : [];
    marriageSeed.inventory = marriageSeed.inventory.filter((entry) => Number(entry.templateId) !== 208033);
    marriageSeed.inventory.push({ templateId: 208033, count: 1, pos: 99, bagType: 1, objectId: 0 });
    marriageSeedDb.prepare('UPDATE accounts SET grade = 25, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(marriageSeed), accountId);
    // Marriage is level-gated by the release's Marry_Level setting. Keep both
    // participants at the configured level after the earlier leveling fixtures.
    marriageSeedDb.prepare('UPDATE accounts SET grade = 25 WHERE user_id = ?').run(friendAccountId);
    marriageSeedDb.close();
    const marriageInfoId = send(9712, gameProto.marriage.MarriageOpReq, { op: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === marriageInfoId && packet.code === 466)
      && received.some((packet) => packet.clientId === marriageInfoId && packet.code === 465),
    child, diagnostics, 'marriage snapshot and proposal list');
    const initialMarriageInfo = gameProto.marriage.MarriageMsg.decode(
      received.find((packet) => packet.clientId === marriageInfoId && packet.code === 466).body,
    );
    assert.equal(Number(initialMarriageInfo.state), 0);
    assert.equal(Number(initialMarriageInfo.mateId), 0);
    const initialProposalList = gameProto.marriage.EngageMsg.decode(
      received.find((packet) => packet.clientId === marriageInfoId && packet.code === 465).body,
    );
    assert.deepEqual(initialProposalList.engageInfos, [], 'an unmarried character has no pending proposal');

    const marriageProfileId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 4, engageId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === marriageProfileId && packet.code === 467),
      child, diagnostics, 'marriage profile lookup');
    const marriageProfile = gameProto.marriage.EngageInfoMsg.decode(received.find((packet) =>
      packet.clientId === marriageProfileId && packet.code === 467).body);
    assert.equal(Number(marriageProfile.tarUserId), friendAccountId);
    assert.equal(Number(marriageProfile.isGetMarry), 1,
      'profile lookup reports that the eligible single friend can marry');
    assert.equal(String(marriageProfile.nickName), 'ObservedFarmFriend',
      'profile lookup returns the target character name');
    const marriageRecommendId = send(9712, gameProto.marriage.MarriageOpReq, { op: 17 });
    await waitFor(() => received.some((packet) => packet.clientId === marriageRecommendId && packet.code === 477),
      child, diagnostics, 'marriage candidate recommendations');
    const marriageRecommendations = gameProto.friend.RecommendListMsg.decode(received.find((packet) =>
      packet.clientId === marriageRecommendId && packet.code === 477).body);
    assert.ok([...(marriageRecommendations.girlList || []), ...(marriageRecommendations.boyList || [])]
      .some((candidate) => Number(candidate.playerId) === friendAccountId),
    'eligible confirmed friends appear in the marriage recommendation list');

    const heartWithoutMarriageId = send(9713, gameProto.marriage.MarriageHeartReq, { op: 3001 });
    await waitFor(() => received.some((packet) => packet.clientId === heartWithoutMarriageId && packet.code === 111),
      child, diagnostics, 'reject Heartfelt without an active marriage');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === heartWithoutMarriageId && packet.code === 111).body).encodeMsg,
    /Heartfelt requires an active marriage/i);

    const ceremonyWithoutRoomId = send(9714, gameProto.marriage.MarriageCampaignOpReq, { op: 101 });
    await waitFor(() => received.some((packet) => packet.clientId === ceremonyWithoutRoomId && packet.code === 111),
      child, diagnostics, 'reject ceremony start without a reserved room');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === ceremonyWithoutRoomId && packet.code === 111).body).encodeMsg,
    /Enter an open reserved wedding room/i);
    const proposalId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 1, engageId: friendAccountId, msg: 'Isolated marriage integration check',
    });
    await waitFor(() => received.some((packet) => packet.clientId === proposalId && packet.code === 111)
      && friendReceived.some((packet) => packet.code === 465),
    child, diagnostics, 'marriage proposal is delivered to the selected friend');
    const proposalList = gameProto.marriage.EngageMsg.decode(
      friendReceived.slice().reverse().find((packet) => packet.code === 465).body,
    );
    assert.equal(Number(proposalList.engageInfos[0].userIdA), accountId);
    const ownProposalSnapshotCount = received.filter((packet) => packet.code === 465).length;
    const friendProposalSnapshotCount = friendReceived.filter((packet) => packet.code === 465).length;
    const cancelProposalId = send(9712, gameProto.marriage.MarriageOpReq, { op: 9 });
    await waitFor(() => received.filter((packet) => packet.code === 465).length > ownProposalSnapshotCount
      && friendReceived.filter((packet) => packet.code === 465).length > friendProposalSnapshotCount
      && received.some((packet) => packet.clientId === cancelProposalId && packet.code === 111),
    child, diagnostics, 'cancel the pending marriage proposal');
    const cancelledOwnProposalList = gameProto.marriage.EngageMsg.decode(
      received.slice().reverse().find((packet) => packet.code === 465).body,
    );
    const cancelledFriendProposalList = gameProto.marriage.EngageMsg.decode(
      friendReceived.slice().reverse().find((packet) => packet.code === 465).body,
    );
    assert.deepEqual(cancelledOwnProposalList.engageInfos, []);
    assert.deepEqual(cancelledFriendProposalList.engageInfos, []);
    const cancelledMarriageDb = new DatabaseSync(databasePath, { readOnly: true });
    const cancelledProposerState = JSON.parse(cancelledMarriageDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const cancelledRecipientState = JSON.parse(cancelledMarriageDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    cancelledMarriageDb.close();
    assert.equal((cancelledProposerState.inventory || []).find((item) => Number(item.templateId) === 208033).count, 1,
      'cancelling the proposal preserves the Engagement Ring');
    assert.equal(cancelledProposerState.relationshipMarriage.outgoingProposal, null);
    assert.equal(cancelledRecipientState.relationshipMarriage.incomingProposal, null);
    const retryProposalId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 1, engageId: friendAccountId, msg: 'Second isolated marriage proposal check',
    });
    await waitFor(() => received.some((packet) => packet.clientId === retryProposalId && packet.code === 111)
      && friendReceived.filter((packet) => packet.code === 465).length > friendProposalSnapshotCount + 1,
    child, diagnostics, 'send a proposal after cancellation');
    const retriedProposalList = gameProto.marriage.EngageMsg.decode(
      friendReceived.slice().reverse().find((packet) => packet.code === 465).body,
    );
    assert.equal(Number(retriedProposalList.engageInfos[0].userIdA), accountId,
      'cancellation releases both characters for a new proposal');
    const declineProposalId = sendFriend(9712, gameProto.marriage.MarriageOpReq, {
      op: 2, replyEngageId: accountId, isAgree: false,
    });
    await waitFor(() => received.filter((packet) => packet.code === 465).length > ownProposalSnapshotCount
      && friendReceived.some((packet) => packet.clientId === declineProposalId && packet.code === 466),
    child, diagnostics, 'decline the pending marriage proposal');
    const declinedProposalDb = new DatabaseSync(databasePath, { readOnly: true });
    const declinedProposer = JSON.parse(declinedProposalDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const declinedRecipient = JSON.parse(declinedProposalDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    declinedProposalDb.close();
    assert.equal(declinedProposer.relationshipMarriage.outgoingProposal, null);
    assert.equal(declinedRecipient.relationshipMarriage.incomingProposal, null);
    assert.equal((declinedProposer.inventory || []).find((item) => Number(item.templateId) === 208033).count, 1,
      'declining a proposal does not consume the Engagement Ring');
    const finalProposalId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 1, engageId: friendAccountId, msg: 'Final isolated marriage proposal check',
    });
    await waitFor(() => received.some((packet) => packet.clientId === finalProposalId && packet.code === 111)
      && friendReceived.filter((packet) => packet.code === 465).length > friendProposalSnapshotCount + 2,
    child, diagnostics, 'send a proposal after the recipient declines');
    // The native marriage acceptance path requires both players in one party.
    const refusalToggleId = sendFriend(8746, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === refusalToggleId && packet.code === 4635),
      child, diagnostics, 'team invite refusal enabled');
    assert.equal(Boolean(gameProto.player.RefuseFriendRspMsg.decode(friendReceived.find((packet) =>
      packet.clientId === refusalToggleId && packet.code === 4635).body).result), true);
    const refusedPartyInviteId = send(8738, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /not accepting party invitations/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
      child, diagnostics, 'party invite refusal notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) => packet.code === 111
      && /not accepting party invitations/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)).body).encodeMsg,
    /not accepting party invitations/i);
    assert.equal(friendReceived.some((packet) => packet.code === 4620), false,
      'refusing party invites prevents the native invitation from being delivered');
    const refusalDisabledId = sendFriend(8746, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === refusalDisabledId && packet.code === 4635),
      child, diagnostics, 'team invite refusal disabled');
    assert.equal(Boolean(gameProto.player.RefuseFriendRspMsg.decode(friendReceived.find((packet) =>
      packet.clientId === refusalDisabledId && packet.code === 4635).body).result), false);
    const acceptWithoutInviteId = sendFriend(8734, gameProto.simple.PropertyMsg, {
      param1: accountId, param7: true,
    });
    await waitFor(() => friendReceived.some((packet) => packet.code === 111
      && /That party invitation has expired/i
        .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject accepting a missing party invitation');
    assert.equal(friendReceived.some((packet) => packet.clientId === acceptWithoutInviteId && packet.code === 4622), false,
      'an accept packet without a pending invite does not join the party');
    const partyInviteId = send(8738, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => friendReceived.some((packet) => packet.code === 4620),
      child, diagnostics, 'marriage party invitation delivery');
    const partyInvite = gameProto.team.InviteTeamMsg.decode(
      friendReceived.slice().reverse().find((packet) => packet.code === 4620).body,
    );
    assert.equal(Number(partyInvite.inviterId), Number(accountId));
    assert.equal(partyInvite.inviterName, 'ObsProbe');
    assert.ok(Number(partyInvite.teamId) > 0);
    const declinePartyInviteId = sendFriend(8734, gameProto.simple.PropertyMsg, {
      param1: accountId, param7: false,
    });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /declined the party invitation/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'decline the pending party invitation');
    assert.equal(friendReceived.some((packet) => packet.clientId === declinePartyInviteId && packet.code === 4622), false,
      'declining a party invitation does not join the party');
    const partyInviteRetryId = send(8738, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => friendReceived.filter((packet) => packet.code === 4620).length > 1,
      child, diagnostics, 'send a fresh party invitation after decline');
    const partyJoinId = sendFriend(8734, gameProto.simple.PropertyMsg, {
      param1: accountId, param7: true,
    });
    await waitFor(() => received.some((packet) => packet.code === 4622)
      && friendReceived.some((packet) => packet.code === 4622),
    child, diagnostics, 'marriage participants join the same party');
    assert.ok(partyInviteId > 0 && declinePartyInviteId > 0 && partyInviteRetryId > 0 && partyJoinId > 0);
    const partyJoinSnapshot = gameProto.team.TeamInfoMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyJoinId && packet.code === 4622).body);
    assert.ok([...(partyJoinSnapshot.memberId || [])].map(Number).includes(Number(accountId)));
    assert.ok([...(partyJoinSnapshot.memberId || [])].map(Number).includes(Number(friendAccountId)),
      'the accepted invite returns a roster containing both local party members');
    const partyInviteCountAfterJoin = friendReceived.filter((packet) => packet.code === 4620).length;
    const duplicatePartyInviteId = send(8738, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /already in your party/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject inviting a character already in the party');
    assert.equal(friendReceived.filter((packet) => packet.code === 4620).length, partyInviteCountAfterJoin,
      'an existing party member receives no duplicate invitation');
    const nonLeaderInviteId = sendFriend(8738, gameProto.simple.PropertyMsg, { param1: accountId });
    await waitFor(() => friendReceived.some((packet) => packet.code === 111
      && /Only the party leader can invite players/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject party invitations from a non-leader');
    const offlineInviteId = send(8738, gameProto.simple.PropertyMsg, { param1: 999999 });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /must be online to join your party/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject an invitation to an offline character');
    assert.ok(duplicatePartyInviteId > 0 && nonLeaderInviteId > 0 && offlineInviteId > 0);
    const marriageSnapshotCount = friendReceived.filter((packet) => packet.clientId === 0 && packet.code === 466).length;
    const relationSnapshotCount = received.filter((packet) => packet.clientId === 0 && packet.code === 4156).length;
    const marriageAcceptId = sendFriend(9712, gameProto.marriage.MarriageOpReq, {
      op: 2, replyEngageId: accountId, isAgree: true,
    });
    await waitFor(() => friendReceived.filter((packet) => packet.clientId === 0 && packet.code === 466).length > marriageSnapshotCount
      && received.filter((packet) => packet.clientId === 0 && packet.code === 4156).length > relationSnapshotCount,
    child, diagnostics, 'accepting the proposal persists marriage and refreshes the social row');
    const acceptedMarriage = gameProto.marriage.MarriageMsg.decode(
      friendReceived.slice().reverse().find((packet) => packet.clientId === 0 && packet.code === 466).body,
    );
    assert.equal(Number(acceptedMarriage.state), 1);
    assert.equal(Number(acceptedMarriage.mateId), accountId);

    // The local battle system exposes the active Wedding Ring skill in the
    // native battle payload and accepts its dedicated request only on a live
    // hero turn. Seed a release-defined level-1 skill for both spouses, then
    // exercise one valid use and the per-battle use limit over encrypted game
    // packets.
    const marriageBattleSeedDb = new DatabaseSync(databasePath);
    for (const [userId, spouseId] of [[accountId, friendAccountId], [friendAccountId, accountId]]) {
      const state = JSON.parse(marriageBattleSeedDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state || '{}');
      state.relationshipMarriage = {
        ...(state.relationshipMarriage || {}),
        state: 1,
        spouseId,
        ringTemplateId: 208033,
        ringLevel: 1,
        selectId: 9990,
      };
      if (Number(userId) === Number(accountId)) state.weary = 200;
      if (Number(userId) === Number(accountId)) {
        state.heroRunes = [{
          runeId: 101, runeGp: 0, swallowCount: 0, runeHole: '', tempHole: '',
          newSkillTempId: 0, baseProperties: {},
        }];
        state.heroRuneKey = '101,-1,-1';
      }
      marriageBattleSeedDb.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
        .run(Number(userId) === Number(accountId) ? 80 : 25, JSON.stringify(state), userId);
    }
    marriageBattleSeedDb.close();
    const marriageBattleId = send(8757, gameProto.uiplay.UiPlayChallengeMsg, {
      op: 0, playId: 100, levelID: 1000001,
    });
    await waitFor(() => received.some((packet) => packet.clientId === marriageBattleId && packet.code === 157),
      child, diagnostics, 'marriage skill battle preparation');
    const marriageBattlePrepare = gameProto.battle.BattlePrepareMsg.decode(received.find((packet) =>
      packet.clientId === marriageBattleId && packet.code === 157).body);
    const marriageLoadId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: marriageBattlePrepare.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === marriageLoadId && packet.code === 156),
      child, diagnostics, 'marriage skill battle start');
    await waitFor(async () => {
      const battleTurnDb = new DatabaseSync(databasePath, { readOnly: true });
      const row = battleTurnDb.prepare(`SELECT 1 FROM events
        WHERE name = 'tutorial-battle-awaiting-player-action'
          AND json_extract(details_json, '$.battleId') = ? LIMIT 1`)
        .get(String(marriageBattlePrepare.battleId));
      battleTurnDb.close();
      return Boolean(row);
    }, child, diagnostics, 'Wedding Ring hero turn', 5000);
    const marriageBattleFirstTurnDb = new DatabaseSync(databasePath, { readOnly: true });
    const marriageBattleFirstTurnCount = Number(marriageBattleFirstTurnDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'tutorial-battle-awaiting-player-action'
        AND json_extract(details_json, '$.battleId') = ?`)
      .get(String(marriageBattlePrepare.battleId)).count);
    marriageBattleFirstTurnDb.close();
    assert.ok(marriageBattleFirstTurnCount > 0);
    const marriageSkillId = send(10506, gameProto.battle.BattleItemMsg, {
      userId: accountId,
      battleId: marriageBattlePrepare.battleId,
      skillTempId: 9990,
    });
    await waitFor(() => received.some((packet) => packet.clientId === marriageSkillId && packet.code === 153),
      child, diagnostics, 'Wedding Ring skill attack order');
    const marriageSkillUsedDb = new DatabaseSync(databasePath, { readOnly: true });
    const marriageSkillUsedRow = marriageSkillUsedDb.prepare(`SELECT details_json FROM events
      WHERE name = 'marriage-skill-used'
        AND json_extract(details_json, '$.battleId') = ? ORDER BY id DESC LIMIT 1`)
      .get(String(marriageBattlePrepare.battleId));
    marriageSkillUsedDb.close();
    assert.ok(marriageSkillUsedRow, 'the valid Wedding Ring skill is recorded as used');
    const marriageSkillUsed = JSON.parse(marriageSkillUsedRow.details_json);
    assert.equal(Number(marriageSkillUsed.skillId), 9990);
    assert.equal(Number(marriageSkillUsed.uses), 1);
    assert.equal(Number(marriageSkillUsed.useLimit), 1);

    const duplicateMarriageSkillId = send(10506, gameProto.battle.BattleItemMsg, {
      userId: accountId,
      battleId: marriageBattlePrepare.battleId,
      skillTempId: 9990,
    });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateMarriageSkillId && packet.code === 111),
      child, diagnostics, 'reject duplicate Wedding Ring skill use');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === duplicateMarriageSkillId && packet.code === 111).body).encodeMsg,
    /reached its use limit for this battle/i);
    assert.equal(received.some((packet) => packet.clientId === duplicateMarriageSkillId && packet.code === 153), false,
      'a duplicate Wedding Ring request does not emit a second attack order');
    const marriageSkillUseCountDb = new DatabaseSync(databasePath, { readOnly: true });
    const marriageSkillUseCount = marriageSkillUseCountDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'marriage-skill-used'
        AND json_extract(details_json, '$.battleId') = ?`)
      .get(String(marriageBattlePrepare.battleId)).count;
    marriageSkillUseCountDb.close();
    assert.equal(Number(marriageSkillUseCount), 1,
      'the per-battle use limit persists through duplicate requests');

    await waitFor(async () => {
      const battleTurnDb = new DatabaseSync(databasePath, { readOnly: true });
      const count = Number(battleTurnDb.prepare(`SELECT COUNT(*) AS count FROM events
        WHERE name = 'tutorial-battle-awaiting-player-action'
          AND json_extract(details_json, '$.battleId') = ?`)
        .get(String(marriageBattlePrepare.battleId)).count);
      battleTurnDb.close();
      return count > marriageBattleFirstTurnCount;
    }, child, diagnostics, 'next hero turn for rune hotbar', 8000);
    const rejectedRuneId = send(10499, gameProto.battle.BattleItemMsg, {
      userId: accountId, battleId: marriageBattlePrepare.battleId, skillTempId: 9999,
    });
    await waitFor(() => received.some((packet) => packet.clientId === rejectedRuneId && packet.code === 158),
      child, diagnostics, 'reject unequipped rune hotbar skill');
    const rejectedRune = gameProto.battle.ItemUseResultMsg.decode(received.find((packet) =>
      packet.clientId === rejectedRuneId && packet.code === 158).body);
    assert.equal(Number(rejectedRune.result), 1);
    assert.equal(Number(rejectedRune.tempId), 9999);
    const rejectedRuneDb = new DatabaseSync(databasePath, { readOnly: true });
    const rejectedRuneEventRow = rejectedRuneDb.prepare(`SELECT details_json FROM events
      WHERE name = 'battle-rune-use-rejected'
        AND json_extract(details_json, '$.battleId') = ? ORDER BY id DESC LIMIT 1`)
      .get(String(marriageBattlePrepare.battleId));
    rejectedRuneDb.close();
    assert.equal(JSON.parse(rejectedRuneEventRow.details_json).reason, 'rune-not-equipped');

    const runeUseId = send(10499, gameProto.battle.BattleItemMsg, {
      userId: accountId, battleId: marriageBattlePrepare.battleId, skillTempId: 9101,
    });
    await waitFor(() => received.some((packet) => packet.clientId === runeUseId && packet.code === 158)
      && received.some((packet) => packet.clientId === runeUseId && packet.code === 153),
    child, diagnostics, 'equipped Rage Rune battle action');
    const runeUse = gameProto.battle.ItemUseResultMsg.decode(received.find((packet) =>
      packet.clientId === runeUseId && packet.code === 158).body);
    assert.equal(Number(runeUse.result), 0);
    assert.equal(Number(runeUse.uItemId), 101);
    assert.equal(Number(runeUse.bagPos), 0);
    assert.equal(Number(runeUse.tempId), 9101);
    assert.equal(Number(runeUse.type), 1);
    const usedRuneDb = new DatabaseSync(databasePath, { readOnly: true });
    const usedRuneEventRow = usedRuneDb.prepare(`SELECT details_json FROM events
      WHERE name = 'battle-rune-used'
        AND json_extract(details_json, '$.battleId') = ? ORDER BY id DESC LIMIT 1`)
      .get(String(marriageBattlePrepare.battleId));
    usedRuneDb.close();
    assert.ok(usedRuneEventRow);
    assert.equal(Number(JSON.parse(usedRuneEventRow.details_json).skillTemplateId), 9101);

    const trialBattleItemBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const trialBattleItemBefore = JSON.parse(trialBattleItemBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    trialBattleItemBeforeDb.close();
    const trialBattleItemId = send(10507, gameProto.battle.BattleItemMsg, {
      userId: accountId, battleId: marriageBattlePrepare.battleId, skillTempId: 9101,
    });
    await waitFor(() => received.some((packet) => packet.clientId === trialBattleItemId && packet.code === 158),
      child, diagnostics, 'unsupported Trial battle item response');
    const trialBattleItemResponse = gameProto.battle.ItemUseResultMsg.decode(received.find((packet) =>
      packet.clientId === trialBattleItemId && packet.code === 158).body);
    assert.equal(Number(trialBattleItemResponse.result), 1);
    assert.equal(Number(trialBattleItemResponse.type), 2);
    assert.equal(Number(trialBattleItemResponse.tempId), 9101);
    const trialBattleItemAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const trialBattleItemAfter = JSON.parse(trialBattleItemAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const trialBattleItemEventRow = trialBattleItemAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 10507
      ORDER BY id DESC LIMIT 1`).get();
    const trialBattleItemUnhandled = Number(trialBattleItemAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 10507`).get().count);
    trialBattleItemAfterDb.close();
    assert.deepEqual(trialBattleItemAfter, trialBattleItemBefore,
      'unavailable Trial battle props do not consume items or alter the character');
    assert.equal(JSON.parse(trialBattleItemEventRow.details_json).reason,
      'no-local-trial-prop-inventory-or-effect-table');
    assert.equal(trialBattleItemUnhandled, 0);
    const battleChatText = 'Local battle chat should not be stored or echoed';
    const battleChatBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const battleChatBefore = JSON.parse(battleChatBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    battleChatBeforeDb.close();
    const battleChatId = send(10509, gameProto.chat.ChatChannelMsg, {
      channel: 0, type: 0, battleId: marriageBattlePrepare.battleId, encodeMsg: battleChatText,
    });
    assert.ok(battleChatId > trialBattleItemId);
    await waitFor(() => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 10509`).get().count);
      db.close();
      return count > 0;
    }, child, diagnostics, 'local battle chat request consumption');
    const battleChatAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const battleChatAfter = JSON.parse(battleChatAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const battleChatEventRow = battleChatAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 10509
      ORDER BY id DESC LIMIT 1`).get();
    const battleChatUnhandled = Number(battleChatAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 10509`).get().count);
    battleChatAfterDb.close();
    assert.deepEqual(battleChatAfter, battleChatBefore,
      'local battle chat is not persisted into character state');
    assert.equal(JSON.parse(battleChatEventRow.details_json).reason,
      'local-battles-have-no-remote-chat-participants');
    assert.equal(JSON.parse(battleChatEventRow.details_json).messageLength, battleChatText.length);
    assert.equal(battleChatEventRow.details_json.includes(battleChatText), false,
      'chat message content is not persisted in event details');
    assert.equal(battleChatUnhandled, 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'local battle chat keeps the game socket open');
    const reinforcementBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const reinforcementBefore = JSON.parse(reinforcementBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    reinforcementBeforeDb.close();
    const reinforcementAcceptId = send(10518, gameProto.battle.BattleReqMsg, {
      battleId: marriageBattlePrepare.battleId, otherObj: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === reinforcementAcceptId && packet.code === 111),
      child, diagnostics, 'decline unavailable battle reinforcement acceptance');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === reinforcementAcceptId && packet.code === 111).body).encodeMsg,
    /reinforcements from other players are unavailable/i);
    const reinforcementDeclineId = send(10518, gameProto.battle.BattleReqMsg, {
      battleId: marriageBattlePrepare.battleId, otherObj: 2,
    });
    assert.ok(reinforcementDeclineId > reinforcementAcceptId);
    await waitFor(() => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM events
        WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 10518`).get().count);
      db.close();
      return count >= 2;
    }, child, diagnostics, 'consume both unavailable battle reinforcement responses');
    const reinforcementAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const reinforcementAfter = JSON.parse(reinforcementAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const reinforcementRows = reinforcementAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' AND json_extract(details_json, '$.code') = 10518
      ORDER BY id DESC LIMIT 2`).all();
    const reinforcementUnhandled = Number(reinforcementAfterDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 10518`).get().count);
    reinforcementAfterDb.close();
    assert.deepEqual(reinforcementAfter, reinforcementBefore,
      'unavailable remote reinforcement choices do not mutate battle-character state');
    assert.deepEqual(reinforcementRows.map((row) => JSON.parse(row.details_json).reason), [
      'local-battles-have-no-remote-reinforcement-participants',
      'local-battles-have-no-remote-reinforcement-participants',
    ]);
    assert.equal(reinforcementUnhandled, 0);
    const marriageBattleWithdrawId = send(10518, gameProto.battle.BattleReqMsg, {
      battleId: marriageBattlePrepare.battleId,
      otherObj: 0,
    });
    await waitFor(() => received.some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
        === String(marriageBattlePrepare.battleId)),
    child, diagnostics, 'withdrawal settles the marriage battle as a defeat', 12000);
    assert.ok(marriageBattleWithdrawId > duplicateMarriageSkillId);
    const marriageWithdrawReport = gameProto.battle.BattleReportMsg.decode(received.find((packet) =>
      packet.code === 4103
        && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId)
          === String(marriageBattlePrepare.battleId)).body);
    assert.equal(Number(marriageWithdrawReport.battleResult), 2,
      'withdrawal follows the regular defeat settlement path');
    const marriageWithdrawDb = new DatabaseSync(databasePath, { readOnly: true });
    const marriageWithdrawEvent = marriageWithdrawDb.prepare(`SELECT details_json FROM events
      WHERE name = 'battle-withdrawn'
        AND json_extract(details_json, '$.battleId') = ? ORDER BY id DESC LIMIT 1`)
      .get(String(marriageBattlePrepare.battleId));
    marriageWithdrawDb.close();
    assert.ok(marriageWithdrawEvent);
    assert.equal(JSON.parse(marriageWithdrawEvent.details_json).settled, true);
    assert.equal(socket.readyState, WebSocket.OPEN, 'marriage battle skill requests keep the game socket open');

    const marriageAppointmentSeedDb = new DatabaseSync(databasePath);
    for (const userId of [accountId, friendAccountId]) {
      const state = JSON.parse(marriageAppointmentSeedDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state);
      state.boundBalens = 0;
      state.giftToken = 0;
      state.balens = 520;
      state.point = 520;
      const marriage = state.relationshipMarriage || {};
      state.relationshipMarriage = { ...marriage, happy: 400, mateHappy: 400 };
      marriageAppointmentSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), userId);
    }
    marriageAppointmentSeedDb.close();
    const selectCeremonyId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 3, templateId: 3,
    });
    await waitFor(() => received.some((packet) => packet.clientId === selectCeremonyId && packet.code === 111),
      child, diagnostics, 'select the release-defined Common Wedding ceremony');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === selectCeremonyId && packet.code === 111).body).encodeMsg,
    /Ceremony selected: Common Wedding\./i);
    const selectedCeremonyDb = new DatabaseSync(databasePath, { readOnly: true });
    const selectedCeremonyA = JSON.parse(selectedCeremonyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const selectedCeremonyB = JSON.parse(selectedCeremonyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    selectedCeremonyDb.close();
    assert.equal(selectedCeremonyA.relationshipMarriage.specTemplateId, 3);
    assert.equal(selectedCeremonyB.relationshipMarriage.specTemplateId, 3);
    assert.equal(selectedCeremonyA.balens, 0, 'ceremony selection charges the configured 520 Balens once');
    assert.equal(selectedCeremonyA.point, 0);

    const reserveAppointmentId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 5, marryTimeId: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === reserveAppointmentId && packet.code === 481)
      && received.some((packet) => packet.clientId === reserveAppointmentId && packet.code === 480)
      && friendReceived.some((packet) => packet.code === 480),
    child, diagnostics, 'reserve and synchronize a release wedding appointment');
    const appointmentNotice = gameProto.marriage.MarriageReserveMsg.decode(received.find((packet) =>
      packet.clientId === reserveAppointmentId && packet.code === 481).body);
    assert.equal(Number(appointmentNotice.templateId), 1);
    assert.equal(Number(appointmentNotice.specTemplateId), 3);
    const reservedMarriageDb = new DatabaseSync(databasePath, { readOnly: true });
    const reservedMarriageA = JSON.parse(reservedMarriageDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const reservedMarriageB = JSON.parse(reservedMarriageDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    reservedMarriageDb.close();
    assert.equal(Number(reservedMarriageA.relationshipMarriage.reservation.marryTimeId), 1);
    assert.equal(Number(reservedMarriageB.relationshipMarriage.reservation.marryTimeId), 1);
    assert.equal(reservedMarriageA.relationshipMarriage.reservation.createdAt,
      reservedMarriageB.relationshipMarriage.reservation.createdAt);
    const appointmentListId = send(9712, gameProto.marriage.MarriageOpReq, { op: 18 });
    await waitFor(() => received.some((packet) => packet.clientId === appointmentListId && packet.code === 480),
      child, diagnostics, 'query the reserved wedding appointment');
    const appointmentList = gameProto.marriage.MarriageReserveInfoRes.decode(received.find((packet) =>
      packet.clientId === appointmentListId && packet.code === 480).body);
    assert.equal(appointmentList.infos.length, 1);
    assert.equal(Number(appointmentList.infos[0].templateId), 1);
    assert.equal(Number(appointmentList.infos[0].specTemplateId), 3);
    assert.equal(Number(appointmentList.infos[0].userIdA), accountId);
    assert.equal(Number(appointmentList.infos[0].userIdB), friendAccountId);

    const heartfeltStartId = send(9713, gameProto.marriage.MarriageHeartReq, { op: 3001 });
    await waitFor(() => received.some((packet) => packet.clientId === heartfeltStartId && packet.code === 474)
      && friendReceived.some((packet) => packet.code === 474),
    child, diagnostics, 'start Heartfelt with both married partners online');
    const heartfeltAcceptId = sendFriend(9713, gameProto.marriage.MarriageHeartReq, { op: 3002 });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === heartfeltAcceptId && packet.code === 475)
      && received.some((packet) => packet.code === 475),
    child, diagnostics, 'start the first Heartfelt question');
    for (let order = 1; order <= 10; order += 1) {
      const currentHeartPacket = received.slice().reverse().find((packet) => packet.code === 475);
      assert.ok(currentHeartPacket, `Heartfelt question ${order} is sent to the proposer`);
      const currentHeartState = gameProto.marriage.MarriageHeartMsg.decode(currentHeartPacket.body);
      assert.equal(Number(currentHeartState.curQuestion.order), order);
      assert.ok(currentHeartState.curQuestion.options.length >= 2);
      const firstAnswerId = send(9713, gameProto.marriage.MarriageHeartReq, {
        op: 3003, order, option: 0,
      });
      await waitFor(() => received.some((packet) => packet.clientId === firstAnswerId && packet.code === 475),
        child, diagnostics, `record the first spouse's Heartfelt answer ${order}`);
      const secondAnswerId = sendFriend(9713, gameProto.marriage.MarriageHeartReq, {
        op: 3003, order, option: 0,
      });
      await waitFor(() => friendReceived.some((packet) => packet.clientId === secondAnswerId && packet.code === 475),
        child, diagnostics, `record the second spouse's Heartfelt answer ${order}`);
      await waitFor(() => {
        const latest = received.slice().reverse().find((packet) => packet.code === 475);
        if (!latest) return false;
        const updated = gameProto.marriage.MarriageHeartMsg.decode(latest.body);
        return order < 10
          ? Number(updated.curQuestion && updated.curQuestion.order) > order
          : !updated.curQuestion;
      }, child, diagnostics, `refresh the proposer's Heartfelt state after answer ${order}`);
    }
    await waitFor(() => received.some((packet) => packet.code === 4131
      && gameProto.mail.ReceiveMailMsg.decode(packet.body).mailInfos.some((mail) => mail.title === 'Heartfelt Daily Reward'))
      && friendReceived.some((packet) => packet.code === 4131
        && gameProto.mail.ReceiveMailMsg.decode(packet.body).mailInfos.some((mail) => mail.title === 'Heartfelt Daily Reward')),
    child, diagnostics, 'deliver Heartfelt rewards to both spouses');
    await waitFor(() => received.some((packet) => packet.code === 111
      && /Heartfelt completed: 10 answers matched\. Rewards were sent by mail/i
        .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg))
      && friendReceived.some((packet) => packet.code === 111
        && /Heartfelt completed: 10 answers matched\. Rewards were sent by mail/i
          .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'confirm Heartfelt settlement to both spouses');
    const heartfeltMailA = gameProto.mail.ReceiveMailMsg.decode(received.slice().reverse().find((packet) =>
      packet.code === 4131 && gameProto.mail.ReceiveMailMsg.decode(packet.body)
        .mailInfos.some((mail) => mail.title === 'Heartfelt Daily Reward')).body).mailInfos
      .find((mail) => mail.title === 'Heartfelt Daily Reward');
    const heartfeltMailB = gameProto.mail.ReceiveMailMsg.decode(friendReceived.slice().reverse().find((packet) =>
      packet.code === 4131 && gameProto.mail.ReceiveMailMsg.decode(packet.body)
        .mailInfos.some((mail) => mail.title === 'Heartfelt Daily Reward')).body).mailInfos
      .find((mail) => mail.title === 'Heartfelt Daily Reward');
    for (const mail of [heartfeltMailA, heartfeltMailB]) {
      assert.equal(Number(mail.annex1Name), 208034);
      assert.equal(Number(mail.annex1Count), 20);
      assert.equal(Number(mail.annex2Name), 208036);
      assert.equal(Number(mail.annex2Count), 10);
    }
    const heartfeltStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const heartfeltStateA = JSON.parse(heartfeltStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const heartfeltStateB = JSON.parse(heartfeltStateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    heartfeltStateDb.close();
    assert.equal(heartfeltStateA.relationshipMarriage.heartActivity.status, 'completed');
    assert.equal(Number(heartfeltStateA.relationshipMarriage.heartActivity.matched), 10);
    assert.equal(heartfeltStateA.relationshipMarriage.heartActivity.rewardSent, true);
    assert.equal(heartfeltStateB.relationshipMarriage.heartActivity.rewardSent, true);
    const duplicateHeartStartId = send(9713, gameProto.marriage.MarriageHeartReq, { op: 3001 });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateHeartStartId && packet.code === 111),
      child, diagnostics, 'reject a duplicate daily Heartfelt attempt');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === duplicateHeartStartId && packet.code === 111).body).encodeMsg,
    /completed once per day/i);
    const heartfeltDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const heartfeltDuplicateA = JSON.parse(heartfeltDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const heartfeltDuplicateB = JSON.parse(heartfeltDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    heartfeltDuplicateDb.close();
    assert.equal(heartfeltDuplicateA.mailbox.filter((mail) => mail.title === 'Heartfelt Daily Reward').length, 1);
    assert.equal(heartfeltDuplicateB.mailbox.filter((mail) => mail.title === 'Heartfelt Daily Reward').length, 1);

    const weddingNow = Date.now();
    const weddingReservation = {
      marryTimeId: 1,
      specTemplateId: 3,
      createdAt: weddingNow,
      startAt: weddingNow - 60_000,
      endAt: weddingNow + 120_000,
    };
    const weddingSeedDb = new DatabaseSync(databasePath);
    for (const userId of [accountId, friendAccountId]) {
      const state = JSON.parse(weddingSeedDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state);
      const marriage = state.relationshipMarriage || {};
      state.relationshipMarriage = {
        ...marriage,
        specTemplateId: 3,
        marryTimeId: 1,
        happy: 400,
        mateHappy: 400,
        reservation: weddingReservation,
        weddingRoom: null,
      };
      weddingSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), userId);
    }
    weddingSeedDb.close();
    const weddingRoomEntryId = send(9712, gameProto.marriage.MarriageOpReq, { op: 6 });
    await waitFor(() => received.some((packet) => packet.clientId === weddingRoomEntryId && packet.code === 482)
      && received.some((packet) => packet.clientId === weddingRoomEntryId && packet.code === 470)
      && friendReceived.some((packet) => packet.code === 482)
      && friendReceived.some((packet) => packet.code === 470),
    child, diagnostics, 'enter the reserved wedding room as a married party');
    const weddingRoomTip = gameProto.marriage.MarriageCreateTipsRes.decode(received.find((packet) =>
      packet.clientId === weddingRoomEntryId && packet.code === 482).body);
    assert.equal(Number(weddingRoomTip.op), 2);
    assert.ok(weddingRoomTip.campaignKey);
    const weddingRoomKey = String(weddingRoomTip.campaignKey);
    const weddingRoomSnapshot = gameProto.marriage.MarriageCampaignProMsg.decode(received.find((packet) =>
      packet.clientId === weddingRoomEntryId && packet.code === 470).body);
    assert.equal(String(weddingRoomSnapshot.baseInfo.userKey), weddingRoomKey);
    assert.equal(Number(weddingRoomSnapshot.baseInfo.curMarId), 4301);
    assert.equal(Number(weddingRoomSnapshot.state), 0);

    const joinWeddingRoomId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 10, userKey: weddingRoomKey,
    });
    await waitFor(() => received.some((packet) => packet.clientId === joinWeddingRoomId && packet.code === 470),
      child, diagnostics, 'join the wedding room using its native user key');
    const joinedWeddingRoom = gameProto.marriage.MarriageCampaignProMsg.decode(received.find((packet) =>
      packet.clientId === joinWeddingRoomId && packet.code === 470).body);
    assert.equal(String(joinedWeddingRoom.baseInfo.userKey), weddingRoomKey);
    const joinWeddingRoomDb = new DatabaseSync(databasePath, { readOnly: true });
    const joinWeddingRoomEvent = joinWeddingRoomDb.prepare(`SELECT details_json FROM events
      WHERE name = 'marriage-campaign-room-entered' ORDER BY id DESC LIMIT 1`).get();
    joinWeddingRoomDb.close();
    assert.equal(Number(JSON.parse(joinWeddingRoomEvent.details_json).userId), Number(accountId),
      'room entry persists the requesting character as a participant');

    const ceremonyStartId = send(9714, gameProto.marriage.MarriageCampaignOpReq, { op: 101 });
    await waitFor(() => received.some((packet) => packet.clientId === ceremonyStartId && packet.code === 470)
      && received.some((packet) => packet.code === 472)
      && friendReceived.some((packet) => packet.code === 472),
    child, diagnostics, 'start the reserved wedding ceremony');
    const startedCeremony = gameProto.marriage.MarriageCampaignProMsg.decode(received.find((packet) =>
      packet.clientId === ceremonyStartId && packet.code === 470).body);
    assert.equal(Number(startedCeremony.state), 1);
    assert.equal(Boolean(startedCeremony.oathFinish), true);
    assert.equal(String(startedCeremony.baseInfo.userKey), weddingRoomKey);
    const countTemplate = (state, templateId) => (state.inventory || [])
      .filter((entry) => Number(entry.templateId) === templateId)
      .reduce((sum, entry) => sum + Number(entry.count || 0), 0);
    const weddingBeforeA = JSON.parse(JSON.stringify(heartfeltDuplicateA));
    const weddingBeforeB = JSON.parse(JSON.stringify(heartfeltDuplicateB));

    const expireWeddingDb = new DatabaseSync(databasePath);
    for (const userId of [accountId, friendAccountId]) {
      const state = JSON.parse(expireWeddingDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state);
      state.relationshipMarriage.weddingRoom.startedAt = Date.now() - 16 * 60_000;
      expireWeddingDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), userId);
    }
    expireWeddingDb.close();
    const settleCeremonyId = send(9714, gameProto.marriage.MarriageCampaignOpReq, { op: 101 });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /Wedding ceremony rewards were delivered/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg))
      && friendReceived.some((packet) => packet.code === 111
        && /Wedding ceremony rewards were delivered/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg))
      && received.some((packet) => packet.clientId === settleCeremonyId && packet.code === 470),
    child, diagnostics, 'settle wedding rewards for both spouses');
    const settledWeddingDb = new DatabaseSync(databasePath, { readOnly: true });
    const settledWeddingA = JSON.parse(settledWeddingDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const settledWeddingB = JSON.parse(settledWeddingDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    settledWeddingDb.close();
    assert.equal(settledWeddingA.marriageCampaignRewardKey, weddingRoomKey);
    assert.equal(settledWeddingB.marriageCampaignRewardKey, weddingRoomKey);
    assert.equal(settledWeddingA.relationshipMarriage.weddingRoom.closeReason, 'ceremony-complete');
    assert.equal(settledWeddingB.relationshipMarriage.weddingRoom.closeReason, 'ceremony-complete');
    assert.ok(settledWeddingA.relationshipMarriage.weddingRoom.rewardSentUserIds.includes(accountId));
    assert.ok(settledWeddingA.relationshipMarriage.weddingRoom.rewardSentUserIds.includes(friendAccountId));
    assert.equal(countTemplate(settledWeddingA, 208034) - countTemplate(weddingBeforeA, 208034), 25);
    assert.equal(countTemplate(settledWeddingB, 208034) - countTemplate(weddingBeforeB, 208034), 25);
    const duplicateSettlementId = send(9714, gameProto.marriage.MarriageCampaignOpReq, { op: 101 });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateSettlementId && packet.code === 111),
      child, diagnostics, 'return the closed wedding-room state without duplicate rewards');
    const duplicateWeddingDb = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateWeddingA = JSON.parse(duplicateWeddingDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const duplicateWeddingB = JSON.parse(duplicateWeddingDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state);
    duplicateWeddingDb.close();
    assert.equal(countTemplate(duplicateWeddingA, 208034), countTemplate(settledWeddingA, 208034));
    assert.equal(countTemplate(duplicateWeddingB, 208034), countTemplate(settledWeddingB, 208034));

    const partyCaptainId = send(8736, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => received.some((packet) => packet.clientId === partyCaptainId && packet.code === 4622)
      && friendReceived.some((packet) => packet.clientId === 0 && packet.code === 4622),
    child, diagnostics, 'party leadership transfer refreshes both member snapshots');
    const transferredParty = gameProto.team.TeamInfoMsg.decode(received.find((packet) =>
      packet.clientId === partyCaptainId && packet.code === 4622).body);
    assert.equal(Number(transferredParty.captainId), Number(friendAccountId));
    const nonLeaderTransferId = send(8736, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /Only the party leader can transfer leadership/i
        .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject a leadership transfer from a non-leader');
    assert.equal(received.some((packet) => packet.clientId === nonLeaderTransferId && packet.code === 4622), false,
      'a rejected transfer does not return a changed team roster');
    const partyFormationId = sendFriend(8737, gameProto.team.MemberFightPosListMsg, {
      isGet: false,
      memberPos: [
        { memberId: friendAccountId, pos: 2 },
        { memberId: accountId, pos: 3 },
        { memberId: 999999, pos: 4 },
        { memberId: accountId, pos: 5 },
        { memberId: friendAccountId, pos: 300 },
      ],
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === partyFormationId && packet.code === 4628)
      && received.some((packet) => packet.clientId === 0 && packet.code === 4628),
    child, diagnostics, 'party formation update is broadcast to all connected members');
    const savedPartyFormation = gameProto.team.MemberFightPosListMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyFormationId && packet.code === 4628).body);
    assert.deepEqual((savedPartyFormation.memberPos || []).map((entry) => [Number(entry.memberId), Number(entry.pos)]), [
      [friendAccountId, 2], [accountId, 3],
    ]);

    // Verify a successful Couple Competition signup after the native marriage
    // and two-member party flows establish the required eligibility.
    const coupleSignupSchedule = coupleCompetitionSchedule(Date.now(), 5, '20:00,21:00');
    const coupleSignupEventKey = coupleSignupSchedule.eventKey;
    const coupleSignupGold = 10_000_000;
    const coupleSignupSeedDb = new DatabaseSync(databasePath);
    const coupleSignupFriendState = JSON.parse(coupleSignupSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    coupleSignupFriendState.gold = coupleSignupGold;
    coupleSignupSeedDb.prepare('UPDATE accounts SET grade = 50, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(coupleSignupFriendState), friendAccountId);
    coupleSignupSeedDb.prepare('UPDATE accounts SET grade = 50 WHERE user_id = ?').run(accountId);
    const coupleSignupAccountState = JSON.parse(coupleSignupSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const coupleSignupAccountGold = Number(coupleSignupAccountState.gold) || 0;
    coupleSignupSeedDb.close();
    const coupleSignupId = sendFriend(8975, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === coupleSignupId
      && packet.code === 4799), child, diagnostics, 'eligible Couple Competition signup');
    const coupleSignupInfo = gameProto.matelords.MateLordsListMsg.decode(friendReceived.find((packet) =>
      packet.clientId === coupleSignupId && packet.code === 4799).body);
    const coupleSignupFailurePacket = friendReceived.find((packet) =>
      packet.clientId === coupleSignupId && packet.code === 111);
    assert.equal(Boolean(coupleSignupInfo.isSign), true, coupleSignupFailurePacket
      ? gameProto.chat.ChatChannelMsg.decode(coupleSignupFailurePacket.body).encodeMsg
      : 'Couple Competition signup returns a registered state');
    assert.equal(Number(coupleSignupInfo.masterUserId), Number(friendAccountId));
    assert.equal(String(coupleSignupInfo.teamUid), `${Math.min(accountId, friendAccountId)}:${Math.max(accountId, friendAccountId)}`);
    const coupleSignupVerifyDb = new DatabaseSync(databasePath, { readOnly: true });
    const coupleSignupSavedFriend = JSON.parse(coupleSignupVerifyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    const coupleSignupSavedAccount = JSON.parse(coupleSignupVerifyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    coupleSignupVerifyDb.close();
    const coupleSignupRecord = coupleSignupSavedFriend.matelords.events[coupleSignupEventKey];
    assert.ok(coupleSignupRecord, 'the active event registration is persisted for the captain');
    assert.deepEqual(coupleSignupSavedAccount.matelords.events[coupleSignupEventKey], coupleSignupRecord,
      'both married partners persist the same registered team record');
    assert.equal(Number(coupleSignupRecord.captainId), Number(friendAccountId));
    assert.equal(Number(coupleSignupRecord.spouseId), Number(accountId));
    assert.equal(Number(coupleSignupSavedFriend.gold), coupleSignupGold - 2_000_000,
      'the party captain pays the release-configured two-million Gold signup fee once');
    assert.equal(Number(coupleSignupSavedAccount.gold) || 0, coupleSignupAccountGold,
      'the spouse is not charged for the captain\'s registration');
    const duplicateCoupleSignupId = sendFriend(8975, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === duplicateCoupleSignupId
      && packet.code === 4799)
      && friendReceived.some((packet) => packet.clientId === duplicateCoupleSignupId && packet.code === 111),
    child, diagnostics, 'duplicate Couple Competition signup rejection');
    assert.match(gameProto.chat.ChatChannelMsg.decode(friendReceived.find((packet) =>
      packet.clientId === duplicateCoupleSignupId && packet.code === 111).body).encodeMsg,
    /already registered/i);
    const duplicateCoupleSignupDb = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateCoupleSignupState = JSON.parse(duplicateCoupleSignupDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    duplicateCoupleSignupDb.close();
    assert.equal(Number(duplicateCoupleSignupState.gold), coupleSignupGold - 2_000_000,
      're-registering an existing couple cannot charge Gold again');

    const getPartyFormationId = send(8737, gameProto.team.MemberFightPosListMsg, {
      isGet: true, memberPos: [],
    });
    await waitFor(() => received.some((packet) => packet.clientId === getPartyFormationId && packet.code === 4628),
      child, diagnostics, 'party formation lookup returns saved positions');
    const loadedPartyFormation = gameProto.team.MemberFightPosListMsg.decode(received.find((packet) =>
      packet.clientId === getPartyFormationId && packet.code === 4628).body);
    assert.deepEqual((loadedPartyFormation.memberPos || []).map((entry) => [Number(entry.memberId), Number(entry.pos)]), [
      [friendAccountId, 2], [accountId, 3],
    ]);
    const nonLeaderKickId = send(8739, gameProto.simple.PropertyMsg, { param1: friendAccountId });
    await waitFor(() => received.some((packet) => packet.code === 111
      && /Only the party leader can remove another member/i
        .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject a party removal request from a non-leader');
    assert.equal(received.some((packet) => packet.clientId === nonLeaderKickId && packet.code === 4630), false,
      'a rejected removal does not notify the target as removed');
    const partyKickId = sendFriend(8739, gameProto.simple.PropertyMsg, { param1: accountId });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === partyKickId && packet.code === 4622)
      && received.some((packet) => packet.code === 4630),
    child, diagnostics, 'party kick updates the roster and removes the target from its client model');
    const partyKickNotice = gameProto.simple.PropertyMsg.decode(received.slice().reverse()
      .find((packet) => packet.code === 4630).body);
    assert.equal(Number(partyKickNotice.param1), Number(accountId));
    const partyAfterKick = gameProto.team.TeamInfoMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyKickId && packet.code === 4622).body);
    assert.deepEqual((partyAfterKick.memberId || []).map(Number), [Number(friendAccountId)]);
    const partyReinvitePreferenceDb = new DatabaseSync(databasePath, { readOnly: true });
    const partyReinviteAccountState = JSON.parse(partyReinvitePreferenceDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    partyReinvitePreferenceDb.close();
    if (Boolean(partyReinviteAccountState.refuseTeamInvite)) {
      const allowPartyReinviteId = send(8746, null, null);
      await waitFor(() => received.some((packet) => packet.clientId === allowPartyReinviteId && packet.code === 4635),
        child, diagnostics, 'allow the removed member to receive a fresh party invite');
      assert.equal(Boolean(gameProto.player.RefuseFriendRspMsg.decode(received.find((packet) =>
        packet.clientId === allowPartyReinviteId && packet.code === 4635).body).result), false);
    }
    const partyReinviteNoticeCount = friendReceived.filter((packet) => packet.code === 111).length;
    const partyReinviteId = sendFriend(8738, gameProto.simple.PropertyMsg, { param1: accountId });
    await waitFor(() => received.some((packet) => packet.code === 4620
      && Number(gameProto.team.InviteTeamMsg.decode(packet.body).inviterId) === Number(friendAccountId))
      || friendReceived.filter((packet) => packet.code === 111).length > partyReinviteNoticeCount,
      child, diagnostics, 're-invite the removed member to test leader departure');
    const partyReinvite = received.slice().reverse().find((packet) => packet.code === 4620
      && Number(gameProto.team.InviteTeamMsg.decode(packet.body).inviterId) === Number(friendAccountId));
    assert.ok(partyReinvite, partyReinvite
      ? 'the removed member receives an invite from the remaining party leader'
      : gameProto.chat.ChatChannelMsg.decode(friendReceived.slice().reverse().find((packet) =>
        packet.code === 111).body).encodeMsg);
    const partyRejoinId = send(8734, gameProto.simple.PropertyMsg, {
      param1: friendAccountId, param7: true,
    });
    await waitFor(() => received.some((packet) => packet.clientId === partyRejoinId && packet.code === 4622)
      && friendReceived.some((packet) => packet.clientId === 0 && packet.code === 4622),
    child, diagnostics, 'rejoin the removed member before party leader departure');
    assert.ok(partyReinviteId > 0);
    const partyAwayId = sendFriend(8740, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === partyAwayId && packet.code === 4621)
      && friendReceived.some((packet) => packet.clientId === partyAwayId && packet.code === 4622),
    child, diagnostics, 'temporary party leave announces and refreshes away status');
    assert.equal(Number(gameProto.simple.PropertyMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyAwayId && packet.code === 4621).body).param1), Number(friendAccountId));
    let awayParty = gameProto.team.TeamInfoMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyAwayId && packet.code === 4622).body);
    assert.equal(Boolean(awayParty.memberDetail[0].hasLeftForNow), true);
    const partyReturnId = sendFriend(8740, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === partyReturnId && packet.code === 4622),
      child, diagnostics, 'temporary party return clears away status');
    awayParty = gameProto.team.TeamInfoMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyReturnId && packet.code === 4622).body);
    assert.equal(Boolean(awayParty.memberDetail[0].hasLeftForNow), false);
    const partyQuitId = sendFriend(8741, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === partyQuitId && packet.code === 4622),
      child, diagnostics, 'party quit clears the client team model');
    await waitFor(() => received.some((packet) => packet.clientId === 0 && packet.code === 4622),
      child, diagnostics, 'party leader departure transfers captain and refreshes the remaining roster');
    const quitParty = gameProto.team.TeamInfoMsg.decode(friendReceived.find((packet) =>
      packet.clientId === partyQuitId && packet.code === 4622).body);
    assert.equal(Number(quitParty.teamId), 0);
    assert.deepEqual(quitParty.memberId || [], []);
    const remainingParty = gameProto.team.TeamInfoMsg.decode(received.slice().reverse().find((packet) =>
      packet.clientId === 0 && packet.code === 4622).body);
    assert.equal(Number(remainingParty.captainId), Number(accountId));
    assert.deepEqual((remainingParty.memberId || []).map(Number), [Number(accountId)]);
    const lastMemberQuitId = send(8741, null, null);
    await waitFor(() => received.some((packet) => packet.clientId === lastMemberQuitId && packet.code === 4622),
      child, diagnostics, 'last party member leaves and clears the local team');
    const lastQuitSnapshot = gameProto.team.TeamInfoMsg.decode(received.find((packet) =>
      packet.clientId === lastMemberQuitId && packet.code === 4622).body);
    assert.equal(Number(lastQuitSnapshot.teamId), 0);
    assert.deepEqual(lastQuitSnapshot.memberId || [], []);
    const awayPacketsBeforeNoParty = friendReceived.filter((packet) => packet.code === 4621).length;
    const snapshotsBeforeNoParty = friendReceived.filter((packet) => packet.code === 4622).length;
    const awayWithoutPartyId = sendFriend(8740, null, null);
    await waitFor(() => friendReceived.some((packet) => packet.code === 111
      && /You are not in a party/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject temporary party leave without a party');
    assert.equal(friendReceived.filter((packet) => packet.code === 4621).length, awayPacketsBeforeNoParty);
    assert.equal(friendReceived.filter((packet) => packet.code === 4622).length, snapshotsBeforeNoParty,
      'a rejected temporary leave does not broadcast a fabricated party update');
    assert.ok(awayWithoutPartyId > 0);
    const repeatQuitId = send(8741, null, null);
    await waitFor(() => received.some((packet) => packet.code === 111
      && /You are not in a party/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject a repeated party leave after the team is gone');
    assert.equal(received.some((packet) => packet.clientId === repeatQuitId && packet.code === 4622), false,
      'a repeated leave does not fabricate a team snapshot');
    const formationWithoutPartyId = sendFriend(8737, gameProto.team.MemberFightPosListMsg, {
      isGet: true,
    });
    await waitFor(() => friendReceived.some((packet) => packet.code === 111
      && /Join a party before changing party formation/i
        .test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)),
    child, diagnostics, 'reject a formation query without a party');
    assert.equal(friendReceived.some((packet) => packet.clientId === formationWithoutPartyId && packet.code === 4628), false,
      'a character outside a party receives no fabricated formation snapshot');
    const marriedRelationPacket = received.slice().reverse().find((packet) => packet.code === 4156 && packet.clientId === 0);
    const marriedRelation = gameProto.simple.FriendRelationList.decode(marriedRelationPacket.body)
      .relationList.find((entry) => Number(entry.player && entry.player.userId) === friendAccountId);
    assert.equal(Number(marriedRelation.player.marState), 1);
    assert.equal(marriedRelation.player.mateName, acceptedMarriage.mateNick);
    const ringCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    const proposerState = JSON.parse(ringCheckDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    ringCheckDb.close();
    assert.equal(proposerState.inventory.some((entry) => Number(entry.templateId) === 208033), false,
      'the engagement ring is consumed when the proposal is accepted');

    const groupCreateId = send(15025, gameProto.simple.FriendGroupMsg, { groupName: 'Raid Team' });
    await waitFor(() => received.some((packet) => packet.clientId === groupCreateId && packet.code === 4227),
      child, diagnostics, 'create friend group');
    const groupCreated = gameProto.simple.FriendGroupMsg.decode(
      received.find((packet) => packet.clientId === groupCreateId && packet.code === 4227).body,
    );
    assert.equal(groupCreated.result, 1);
    const moveFriendId = send(15028, gameProto.friend.MoveFriendReqMsg, {
      firendId: friendAccountId, groupId: groupCreated.groupId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === moveFriendId && packet.code === 4230),
      child, diagnostics, 'move friend into custom group');
    assert.equal(gameProto.friend.MoveFriendReqMsg.decode(
      received.find((packet) => packet.clientId === moveFriendId && packet.code === 4230).body,
    ).result, 1);
    const renameGroupId = send(15027, gameProto.simple.FriendGroupMsg, {
      groupId: groupCreated.groupId, groupName: 'Guild Team',
    });
    await waitFor(() => received.some((packet) => packet.clientId === renameGroupId && packet.code === 4229),
      child, diagnostics, 'rename friend group');
    const renamedGroup = gameProto.simple.FriendGroupMsg.decode(
      received.find((packet) => packet.clientId === renameGroupId && packet.code === 4229).body,
    );
    assert.equal(renamedGroup.result, 1);
    assert.equal(renamedGroup.groupName, 'Guild Team');
    const deleteGroupId = send(15026, gameProto.simple.FriendGroupMsg, { groupId: groupCreated.groupId });
    await waitFor(() => received.some((packet) => packet.clientId === deleteGroupId && packet.code === 4228),
      child, diagnostics, 'delete friend group');
    assert.equal(gameProto.simple.FriendGroupMsg.decode(
      received.find((packet) => packet.clientId === deleteGroupId && packet.code === 4228).body,
    ).result, 1);

    // Presence changes are pushed to existing friends, not only reflected the
    // next time they open the friends panel.
    const listCountBeforeDisconnect = received.filter((packet) => packet.code === 4156).length;
    friendSocket.close();
    await waitFor(() => received.filter((packet) => packet.code === 4156).length > listCountBeforeDisconnect
      && Number(gameProto.simple.FriendRelationList.decode(
        received.slice().reverse().find((packet) => packet.code === 4156).body,
      ).relationList.find((entry) => Number(entry.player && entry.player.userId) === friendAccountId)?.player.state) === 0,
    child, diagnostics, 'friend presence changes to offline after their final session closes');

    friendSocket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    friendSocket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      friendSocket.addEventListener('open', resolve, { once: true });
      friendSocket.addEventListener('error', reject, { once: true });
    });
    friendRxKey.splice(0, friendRxKey.length, ...DEFAULT_KEY);
    friendTxKey.splice(0, friendTxKey.length, ...DEFAULT_KEY);
    friendSocket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), friendRxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        friendReceived.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { friendPacketErrors.push(error); }
    });
    const friendReconnectId = sendFriend(20001, gameProto.player.LoginReqMsg, {
      playerId: friendAccountId, ekeys: DEFAULT_KEY,
    });
    friendTxKey.splice(0, friendTxKey.length, ...DEFAULT_KEY);
    const listCountBeforeReconnect = received.filter((packet) => packet.code === 4156).length;
    await waitFor(() => friendReceived.some((packet) => packet.clientId === friendReconnectId && packet.code === 3)
      && received.filter((packet) => packet.code === 4156).length > listCountBeforeReconnect
      && Number(gameProto.simple.FriendRelationList.decode(
        received.slice().reverse().find((packet) => packet.code === 4156).body,
      ).relationList.find((entry) => Number(entry.player && entry.player.userId) === friendAccountId)?.player.state) === 1,
    child, diagnostics, 'friend presence changes back to online at login');

    const removeFriendId = send(15004, gameProto.friend.FriendRelationMsg, {
      otherId: friendAccountId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === removeFriendId && packet.code === 79)
      && received.some((packet) => packet.clientId === removeFriendId && packet.code === 4156)
      && friendReceived.some((packet) => packet.clientId === 0 && packet.code === 4156),
    child, diagnostics, 'removing a friend refreshes both players');
    const socialDb = new DatabaseSync(databasePath, { readOnly: true });
    const mainSocialState = JSON.parse(socialDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    const friendSocialState = JSON.parse(socialDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(friendAccountId).game_state);
    socialDb.close();
    assert.equal(mainSocialState.socialFriends.some((entry) => Number(entry.userId) === friendAccountId), false);
    assert.equal(friendSocialState.socialFriends.some((entry) => Number(entry.userId) === accountId), false);
    assert.equal(mainSocialState.socialFriendGroups.some((group) => Number(group.groupId) === groupCreated.groupId), false);

    const blockFriendId = send(15003, gameProto.friend.FriendRelationMsg, {
      nickName: 'ObservedFarmFriend', relation: 2,
    });
    await waitFor(() => received.some((packet) => packet.clientId === blockFriendId && packet.code === 78),
      child, diagnostics, 'block friend response');
    const blockedResult = gameProto.simple.FriendInfoMsg.decode(
      received.find((packet) => packet.clientId === blockFriendId && packet.code === 78).body,
    );
    assert.equal(blockedResult.result, true);
    assert.equal(blockedResult.relation, 2);
    const blockedSearchId = send(15049, gameProto.simple.FriendSearchNickNameReqMsg, {
      nickName: 'ObservedFarmFriend',
    });
    await waitFor(() => received.some((packet) => packet.clientId === blockedSearchId && packet.code === 4274),
      child, diagnostics, 'blocked character is excluded from friend search');
    assert.equal(gameProto.friend.FriendSearchNickNameRspMsg.decode(
      received.find((packet) => packet.clientId === blockedSearchId && packet.code === 4274).body,
    ).list.length, 0);
    const unblockId = send(15004, gameProto.friend.FriendRelationMsg, { otherId: friendAccountId });
    await waitFor(() => received.some((packet) => packet.clientId === unblockId && packet.code === 79),
      child, diagnostics, 'unblock/remove friend');
    const unblockDb = new DatabaseSync(databasePath, { readOnly: true });
    const unblockedState = JSON.parse(unblockDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountId).game_state);
    unblockDb.close();
    assert.equal(unblockedState.socialBlacklist.includes(friendAccountId), false);

    const wildsReleaseConfigDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
    const loadWildsReleaseRows = (name) => {
      const filename = fs.readdirSync(wildsReleaseConfigDir)
        .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
      assert.ok(filename, `${name} release config is available for mine release coverage`);
      return JSON.parse(fs.readFileSync(path.join(wildsReleaseConfigDir, filename), 'utf8'))[name];
    };
    const wildsMapRows = loadWildsReleaseRows('t_s_map').filter((row) => Number(row.Id) === 5);
    const wildsMineCatalog = expandWildsMineSites(
      loadWildsReleaseRows('t_s_mapphysicposition'), loadWildsReleaseRows('t_s_mapmine'),
    );
    const mineSite = wildsMineCatalog.positionRows.find((row) => Number(row.Type) === 3
      && wildsMineCatalog.mapMineRows.some((mineRow) => Number(mineRow.Positionid) === Number(row.ID)));
    assert.ok(mineSite, 'the current release contains a Wilds mine site');
    const minePosition = wildsStaticPositionById({
      mapId: 5, type: 3, id: mineSite.ID, mapRows: wildsMapRows,
      positionRows: wildsMineCatalog.positionRows,
    }).position;
    const mine = wildsMineCatalog.mapMineRows.find((row) => Number(row.Positionid) === Number(mineSite.ID));
    const minePositionText = `${minePosition.posX},${minePosition.posY}`;
    const seededMineDb = new DatabaseSync(databasePath);
    const seededMineState = JSON.parse(seededMineDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const mineIncomeStartedAt = Math.floor(Date.now() / 60_000) * 60_000 - 60 * 60_000;
    const goldBeforeMineRelease = Number(seededMineState.gold) || 0;
    const expectedMineIncome = Math.max(0, Math.floor(Number(mine.ResourcesNumPerhour) || 0));
    seededMineState.wildsMineOccupations = [{
      mapId: 5, positionId: Number(mineSite.ID), nodeId: Number(mine.ID), sonNodeId: 1,
      startedAt: mineIncomeStartedAt,
      lastIncomeAt: mineIncomeStartedAt,
      incomeRemainder: 0,
    }];
    seededMineDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(seededMineState), accountId);
    seededMineDb.close();
    await requestAndDecode({
      name: 'outer-city mine detail', code: 9588, type: gameProto.worldmap.MapPhysicAttackMsg,
      payload: {
        op: 0, mapId: 5, posX: minePosition.posX, posY: minePosition.posY, nodeId: Number(mine.ID),
      },
    }, 438, gameProto.army.OutCityGoldNodeInfoMsg, (message) => {
      assert.equal(Number(message.posId), Number(mineSite.ID));
      assert.equal(Number(message.nodeId), Number(mine.ID));
      assert.equal(Number(message.posX), Number(minePosition.posX));
      assert.equal(Number(message.posY), Number(minePosition.posY));
      assert.ok(message.count > 0);
      assert.ok(message.nodeMineInfo.length > 0,
        'the selected release-backed mine tier has native occupancy detail');
    });
    const releasedMineId = send(5179, gameProto.building.BuildingReqMsg, {
      position: minePositionText, nodeId: Number(mine.ID), sonNodeId: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === releasedMineId && packet.code === 5179)
      && received.some((packet) => packet.clientId === releasedMineId && packet.code === 109),
    child, diagnostics, 'local Wilds mine release and currency refresh');
    const releasedMine = gameProto.building.GiveupWildLandMsg.decode(
      received.find((packet) => packet.clientId === releasedMineId && packet.code === 5179).body,
    );
    assert.equal(releasedMine.wildLandPos, minePositionText);
    const releasedMineDb = new DatabaseSync(databasePath, { readOnly: true });
    const releasedMineState = JSON.parse(releasedMineDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const releasedMineEvents = releasedMineDb.prepare(`SELECT details_json FROM events
      WHERE name = 'wilds-mine-released' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json));
    releasedMineDb.close();
    assert.deepEqual(releasedMineState.wildsMineOccupations, []);
    assert.equal(Number(releasedMineState.gold), goldBeforeMineRelease + expectedMineIncome,
      'mine release settles exactly one hour of the release-configured Gold rate');
    assert.ok(releasedMineEvents.some((event) => Number(event.positionId) === Number(mineSite.ID)
      && Number(event.nodeId) === Number(mine.ID) && Number(event.sonNodeId) === 1));
    const duplicateMineReleaseId = send(5179, gameProto.building.BuildingReqMsg, {
      position: minePositionText, nodeId: Number(mine.ID), sonNodeId: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === duplicateMineReleaseId
      && packet.code === 5179), child, diagnostics, 'duplicate Wilds mine release rejection');
    const duplicateMineRelease = gameProto.building.GiveupWildLandMsg.decode(
      received.find((packet) => packet.clientId === duplicateMineReleaseId && packet.code === 5179).body,
    );
    assert.equal(duplicateMineRelease.wildLandPos, '',
      'a release request without a matching owned site returns the native empty-position result');
    const afterDuplicateMineReleaseDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterDuplicateMineReleaseState = JSON.parse(afterDuplicateMineReleaseDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state);
    const afterDuplicateMineReleaseEvents = afterDuplicateMineReleaseDb.prepare(`SELECT details_json FROM events
      WHERE name = 'wilds-mine-released' ORDER BY id`).all();
    afterDuplicateMineReleaseDb.close();
    assert.equal(Number(afterDuplicateMineReleaseState.gold), goldBeforeMineRelease + expectedMineIncome,
      'duplicate release does not settle mine income twice');
    assert.equal(afterDuplicateMineReleaseEvents.length, releasedMineEvents.length,
      'duplicate release does not emit a second release event');

    let wildsEnemy = wildsGrid.wildLand.find((entity) => Number(entity.mapId) === 5
      && [4, 5, 6].includes(Number(entity.type)));
    // Mob density is intentionally release-scaled, so the fixed `16_8`
    // viewport is not guaranteed to contain an encounter. Scan map-height
    // strips in valid comma-separated grid requests until the local viewport
    // returns a real release-backed target.
    for (let gridY = 0; !wildsEnemy && gridY < 30; gridY += 1) {
      const strip = Array.from({ length: 30 }, (_, gridX) => `${gridX}_${gridY}`).join(',');
      const stripResponse = await requestAndDecode({
        name: `Wilds target search strip ${gridY}`, code: 8201, type: gameProto.army.PhysicUpdateReqMsg,
        payload: { mapId: 5, reqGrid: strip },
      }, 4129, gameProto.army.PhysicListUpdateMsg, () => {});
      wildsEnemy = stripResponse.wildLand.find((entity) => Number(entity.mapId) === 5
        && [4, 5, 6].includes(Number(entity.type)));
    }
    assert.ok(wildsEnemy, 'a Wilds map viewport contains a release-backed combat target');
    const wildsBattleGradeDb = new DatabaseSync(databasePath);
    wildsBattleGradeDb.prepare('UPDATE accounts SET grade = 80 WHERE user_id = ?').run(accountId);
    wildsBattleGradeDb.close();
    const wildsAttack = await requestAndDecode({
      name: 'outer-city Wilds attack', code: 5160, type: gameProto.worldmap.MapPhysicAttackMsg,
      payload: {
        mapId: 5, posX: wildsEnemy.posX, posY: wildsEnemy.posY,
        nodeId: wildsEnemy.id, sonNodeId: 0,
      },
    }, 157, gameProto.battle.BattlePrepareMsg, (message) => {
      assert.ok(message.battleId);
      assert.ok(message.heros.some((hero) => Number(hero.side) === 2)
        || message.soldiers.some((soldier) => Number(soldier.side) === 2),
      'the local Wilds battle includes the selected release-backed enemy');
    });
    const wildsAttackDb = new DatabaseSync(databasePath, { readOnly: true });
    const wildsAttackEvents = wildsAttackDb.prepare(`SELECT details_json FROM events
      WHERE name = 'wilds-attack-started' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json));
    wildsAttackDb.close();
    assert.ok(wildsAttackEvents.some((event) => Number(event.targetId) === Number(wildsEnemy.id)));
    const wildsLoadClientId = send(10007, gameProto.battle.LoadOverMsg, {
      battleId: wildsAttack.battleId,
    });
    await waitFor(() => received.some((packet) => packet.clientId === wildsLoadClientId
      && packet.code === 156), child, diagnostics, 'local Wilds battle load completion');
    assert.equal(gameProto.battle.BattleStartMsg.decode(received.find((packet) =>
      packet.clientId === wildsLoadClientId && packet.code === 156).body).frame, 0);
    send(10508, gameProto.battle.BattleReqMsg, {
      battleId: wildsAttack.battleId, otherObj: 0,
    });
    const wildsReportMatches = (packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(wildsAttack.battleId);
    await waitFor(() => received.some(wildsReportMatches), child, diagnostics,
      'local Wilds fast-forward settlement', 12000);
    const wildsReport = gameProto.battle.BattleReportMsg.decode(
      received.find(wildsReportMatches).body,
    );
    assert.equal(String(wildsReport.battleId), String(wildsAttack.battleId));
    assert.ok([1, 2].includes(Number(wildsReport.battleResult)));
    assert.deepEqual(wildsReport.baseItem, [],
      'the local Wilds settlement does not synthesize drops for a normal enemy encounter');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'Wilds battle load and fast-forward keep the game socket open');
    const wildsFinishDb = new DatabaseSync(databasePath, { readOnly: true });
    const wildsFinishEvents = wildsFinishDb.prepare(`SELECT details_json FROM events
      WHERE name = 'wilds-battle-finished' ORDER BY id`).all()
      .map((row) => JSON.parse(row.details_json));
    wildsFinishDb.close();
    assert.ok(wildsFinishEvents.some((event) => Number(event.targetId) === Number(wildsEnemy.id)
      && Number(event.result) === Number(wildsReport.battleResult)));
    assert.ok(wildsAttack);

    const friendWildsPositionId = sendFriend(8328, null);
    await waitFor(() => friendReceived.some((packet) => packet.clientId === friendWildsPositionId
      && packet.code === 4241), child, diagnostics, 'second local character joins Wilds map');
    const friendWildsPosition = gameProto.army.ArmyPositionMsg.decode(friendReceived.find((packet) =>
      packet.clientId === friendWildsPositionId && packet.code === 4241).body);
    assert.equal(Number(friendWildsPosition.mapId), 5);

    const wildsMoveClientId = send(8254, gameProto.worldmap.PosMoveMsg, {
      mapId: 5,
      armyId: accountId,
      routes: [{ x: 160, y: 180 }, { x: 260, y: 280 }],
      gridStr: '16_8',
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === 0 && packet.code === 4167),
      child, diagnostics, 'Wilds path broadcast to another local character');
    const wildsMoveBroadcast = gameProto.worldmap.PosMoveMsg.decode(friendReceived.find((packet) =>
      packet.clientId === 0 && packet.code === 4167).body);
    assert.equal(Number(wildsMoveBroadcast.mapId), 5);
    assert.equal(Number(wildsMoveBroadcast.armyId), accountId);
    assert.deepEqual(wildsMoveBroadcast.routes.map((point) => [Number(point.x), Number(point.y)]),
      [[160, 180], [260, 280]]);
    assert.equal(Number(wildsMoveBroadcast.userId[0]), accountId);
    await waitFor(async () => {
      const moveDb = new DatabaseSync(databasePath, { readOnly: true });
      const moveState = JSON.parse(moveDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const moveEvents = moveDb.prepare(`SELECT details_json FROM events
        WHERE name = 'outer-city-move-path-applied' AND json_extract(details_json, '$.userId') = ?`)
        .all(accountId).map((row) => JSON.parse(row.details_json));
      moveDb.close();
      return Number(moveState.outerCityArmyPosition?.posX) === 13
        && Number(moveState.outerCityArmyPosition?.posY) === 14
        && moveEvents.some((event) => Number(event.routePoints) === 2
          && Number(event.posX) === 13 && Number(event.posY) === 14);
    }, child, diagnostics, 'persisted local Wilds route destination');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(received.some((packet) => packet.clientId === wildsMoveClientId), false,
      'the moving client animates its own requested path without a server echo');
    assert.equal(socket.readyState, WebSocket.OPEN, 'local Wilds movement keeps the game socket open');

    const invalidWildsMoveClientId = send(8254, gameProto.worldmap.PosMoveMsg, {
      mapId: 5, armyId: accountId, routes: [{ x: -1, y: 280 }],
    });
    await waitFor(async () => {
      const moveDb = new DatabaseSync(databasePath, { readOnly: true });
      const moveState = JSON.parse(moveDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(accountId).game_state || '{}');
      const rejected = Number(moveDb.prepare(`SELECT COUNT(*) AS count FROM events
        WHERE name = 'outer-city-move-path-rejected'
          AND json_extract(details_json, '$.userId') = ?
          AND json_extract(details_json, '$.reason') = 'invalid-map-army-or-route'`).get(accountId).count);
      moveDb.close();
      return rejected > 0 && Number(moveState.outerCityArmyPosition?.posX) === 13
        && Number(moveState.outerCityArmyPosition?.posY) === 14;
    }, child, diagnostics, 'invalid Wilds route rejection without mutation');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(received.some((packet) => packet.clientId === invalidWildsMoveClientId), false,
      'invalid Wilds route gets no movement broadcast');
    assert.equal(socket.readyState, WebSocket.OPEN, 'invalid Wilds movement keeps the game socket open');

    const equipmentPromotionSeedDb = new DatabaseSync(databasePath);
    const equipmentPromotionSeed = JSON.parse(equipmentPromotionSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    equipmentPromotionSeed.gold = 1_000_000;
    const occupiedEquipmentPromotionPositions = new Set((equipmentPromotionSeed.inventory || [])
      .filter((item) => Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0)
      .map((item) => Number(item.pos)));
    let soulCrystalPosition = 0;
    while (occupiedEquipmentPromotionPositions.has(soulCrystalPosition)) soulCrystalPosition += 1;
    occupiedEquipmentPromotionPositions.add(soulCrystalPosition);
    let universalStonePosition = 0;
    while (occupiedEquipmentPromotionPositions.has(universalStonePosition)) universalStonePosition += 1;
    occupiedEquipmentPromotionPositions.add(universalStonePosition);
    let refreshStonePosition = 0;
    while (occupiedEquipmentPromotionPositions.has(refreshStonePosition)) refreshStonePosition += 1;
    occupiedEquipmentPromotionPositions.add(refreshStonePosition);
    let reforgeStonePosition = 0;
    while (occupiedEquipmentPromotionPositions.has(reforgeStonePosition)) reforgeStonePosition += 1;
    equipmentPromotionSeed.inventory.push(
      { id: 8866001, templateId: 5010105, count: 1, pos: 100, bagType: 27, objectId: 0,
        strengthenGrade: 0, bind: false, used: false },
      { id: 8866002, templateId: -910, count: 3000, pos: soulCrystalPosition, bagType: 1, objectId: 0,
        bind: false, used: false },
      { id: 8866003, templateId: 2127200, count: 10, pos: universalStonePosition, bagType: 1,
        objectId: 0, bind: false, used: false },
      { id: 8866004, templateId: 2127106, count: 5, pos: refreshStonePosition, bagType: 1,
        objectId: 0, bind: false, used: false },
      { id: 8866005, templateId: 2127299, count: 1, pos: reforgeStonePosition, bagType: 1,
        objectId: 0, bind: false, used: false },
    );
    equipmentPromotionSeedDb.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(equipmentPromotionSeed), accountId);
    equipmentPromotionSeedDb.close();
    const sylphEquipmentInfoId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 0, bagType: 27, pos: 100, op: 2,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentInfoId
      && packet.code === 4501), child, diagnostics, 'Sylph equipment info response');
    const sylphEquipmentInfo = gameProto.pet.PetEquipRefreshRspMsg.decode(received.find((packet) =>
      packet.clientId === sylphEquipmentInfoId && packet.code === 4501).body);
    assert.equal(Number(sylphEquipmentInfo.op), 2);
    assert.equal(sylphEquipmentInfo.result, true);
    const sylphEquipmentPromotionId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 0, bagType: 27, pos: 100, op: 3, attrPos: 1002, type: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentPromotionId
      && packet.code === 4501), child, diagnostics, 'Sylph equipment promotion response');
    const sylphEquipmentPromotionResponse = gameProto.pet.PetEquipRefreshRspMsg.decode(
      received.find((packet) => packet.clientId === sylphEquipmentPromotionId && packet.code === 4501).body,
    );
    assert.equal(Number(sylphEquipmentPromotionResponse.op), 3);
    assert.equal(sylphEquipmentPromotionResponse.result, true);
    assert.equal(Number(sylphEquipmentPromotionResponse.petEntryId), 1002);
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentPromotionId
      && packet.code === 115) && received.some((packet) => packet.clientId === sylphEquipmentPromotionId
      && packet.code === 3), child, diagnostics, 'Sylph promotion bag and player refresh');
    await waitFor(() => {
      const eventDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return Boolean(eventDb.prepare(`SELECT 1 FROM events
          WHERE name = 'sylph-equipment-promoted' AND json_extract(details_json, '$.userId') = ?`)
          .get(accountId));
      } finally { eventDb.close(); }
    }, child, diagnostics, 'Sylph equipment promotion settlement');
    const equipmentPromotionResultDb = new DatabaseSync(databasePath, { readOnly: true });
    const equipmentPromotionResult = JSON.parse(equipmentPromotionResultDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const equipmentPromotionEvent = JSON.parse(equipmentPromotionResultDb.prepare(`SELECT details_json FROM events
      WHERE name = 'sylph-equipment-promoted' AND json_extract(details_json, '$.userId') = ?
      ORDER BY rowid DESC LIMIT 1`).get(accountId).details_json);
    const equipmentPromotionUnhandled = equipmentPromotionResultDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 8866`).get();
    equipmentPromotionResultDb.close();
    assert.equal(Number(equipmentPromotionResult.inventory.find((item) => Number(item.id) === 8866001).templateId),
      5010106, 'the selected SSS equipment advances to the release-defined EX template');
    assert.equal(Number(equipmentPromotionResult.inventory.find((item) => Number(item.id) === 8866001).entryId), 1002);
    assert.equal(Number(equipmentPromotionResult.gold), 0,
      'equipment promotion consumes its release-defined 1,000,000 Gold cost');
    assert.equal(equipmentPromotionResult.inventory.some((item) => Number(item.id) === 8866002
      || Number(item.id) === 8866003), false,
    'promotion consumes the exact Soul Crystal and configured universal material stacks');
    assert.equal(Number(equipmentPromotionEvent.templateId), 5010106);
    assert.equal(Number(equipmentPromotionEvent.entryId), 1002);
    assert.equal(Number(equipmentPromotionEvent.materialMode), 1);
    assert.equal(equipmentPromotionUnhandled, undefined);

    const sylphEquipmentEntryId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 0, bagType: 27, pos: 100, op: 4, attrPos: 1003,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentEntryId
      && packet.code === 4501), child, diagnostics, 'Sylph equipment entry change response');
    const sylphEquipmentEntryResponse = gameProto.pet.PetEquipRefreshRspMsg.decode(received.find((packet) =>
      packet.clientId === sylphEquipmentEntryId && packet.code === 4501).body);
    assert.equal(Number(sylphEquipmentEntryResponse.op), 4);
    assert.equal(sylphEquipmentEntryResponse.result, true);
    assert.equal(Number(sylphEquipmentEntryResponse.petEntryId), 1003);
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentEntryId
      && packet.code === 115), child, diagnostics, 'Sylph equipment entry-change bag refresh');

    const sylphEquipmentRefineId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 0, bagType: 27, pos: 100, op: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentRefineId
      && packet.code === 4501), child, diagnostics, 'Sylph equipment refinement preview');
    const sylphEquipmentRefinePreview = gameProto.pet.PetEquipRefreshRspMsg.decode(received.find((packet) =>
      packet.clientId === sylphEquipmentRefineId && packet.code === 4501).body);
    assert.equal(Number(sylphEquipmentRefinePreview.op), 0);
    assert.equal(sylphEquipmentRefinePreview.result, true);
    assert.ok(sylphEquipmentRefinePreview.masterAttr.length > 0);
    assert.ok(sylphEquipmentRefinePreview.sonAttr.length > 0);
    const sylphEquipmentConfirmId = send(8866, gameProto.pet.PetEquipReqMsg, {
      petId: 0, bagType: 27, pos: 100, op: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === sylphEquipmentConfirmId
      && packet.code === 4501), child, diagnostics, 'Sylph equipment refinement confirmation');
    const sylphEquipmentConfirm = gameProto.pet.PetEquipRefreshRspMsg.decode(received.find((packet) =>
      packet.clientId === sylphEquipmentConfirmId && packet.code === 4501).body);
    assert.equal(Number(sylphEquipmentConfirm.op), 1);
    assert.equal(sylphEquipmentConfirm.result, true);
    assert.equal(sylphEquipmentConfirm.masterAttr, sylphEquipmentRefinePreview.masterAttr);
    assert.equal(sylphEquipmentConfirm.sonAttr, sylphEquipmentRefinePreview.sonAttr,
      'confirmation applies the exact attributes returned by the preview');
    const finalEquipmentPromotionDb = new DatabaseSync(databasePath, { readOnly: true });
    const finalEquipmentPromotionState = JSON.parse(finalEquipmentPromotionDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    finalEquipmentPromotionDb.close();
    const finalPromotedItem = finalEquipmentPromotionState.inventory.find((item) => Number(item.id) === 8866001);
    assert.equal(Number(finalPromotedItem.entryId), 1003);
    assert.equal(finalPromotedItem.masterAttr, sylphEquipmentRefinePreview.masterAttr);
    assert.equal(finalPromotedItem.sonAttr, sylphEquipmentRefinePreview.sonAttr);
    assert.deepEqual(finalEquipmentPromotionState.sylphEquipmentRefinements, {},
      'refinement confirmation clears the pending preview');
    assert.equal(finalEquipmentPromotionState.inventory.some((item) => Number(item.id) === 8866004
      || Number(item.id) === 8866005), false,
    'refinement and entry change consume their configured release items');
    assert.equal(socket.readyState, WebSocket.OPEN, 'successful equipment promotion keeps the client socket open');

    // Exercise every stateful Guard Patrol operation last so its legitimate
    // reward and currency changes cannot alter the earlier baseline checks.
    const guardPatrolSeedDb = new DatabaseSync(databasePath);
    const seededGuardPatrolState = JSON.parse(guardPatrolSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    seededGuardPatrolState.boundBalens = Math.max(1000, Number(seededGuardPatrolState.boundBalens) || 0);
    seededGuardPatrolState.guardMasteryGuards = [{
      guardId: 1, guardName: 'Sacred Knight', guardStar: 3, guardStage: 0,
      skills: '', talentLv: 0, equipInfos: [],
    }];
    Object.assign(seededGuardPatrolState.guardPatrol, {
      dayPatrolCount: 0, freeCount: 3, refreshCount: 0,
      tasks: seededGuardPatrolState.guardPatrol.tasks.map((task, index) => ({
        ...task, taskId: index === 0 ? 1 : task.taskId, finishTime: 0, state: 0, guardIds: '',
      })),
    });
    guardPatrolSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(seededGuardPatrolState), accountId);
    guardPatrolSeedDb.close();

    const guardPatrolStartId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 2, id: 1, guardId: '1',
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolStartId && packet.code === 859),
      child, diagnostics, 'Guard Patrol task dispatch');
    const startedPatrol = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolStartId && packet.code === 859).body);
    const startedTask = startedPatrol.totalInfo.task.find((task) => Number(task.id) === 1);
    assert.equal(Number(startedTask.taskId), 1, 'dispatch retains the selected release mission');
    assert.equal(Number(startedTask.state), 1, 'dispatch starts the mission');
    assert.equal(startedTask.guardIds, '1', 'dispatch persists the selected Guard roster');
    assert.equal(Number(startedPatrol.totalInfo.dayPatrolCount), 1, 'dispatch increments today’s count');

    const guardPatrolSpeedId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 3, id: 1, payType: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolSpeedId && packet.code === 859),
      child, diagnostics, 'Guard Patrol speed-up');
    const spedPatrol = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolSpeedId && packet.code === 859).body);
    assert.equal(Number(spedPatrol.totalInfo.task.find((task) => Number(task.id) === 1).state), 2,
      'speed-up makes the task claimable');
    const guardPatrolAfterSpeedDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolAfterSpeed = JSON.parse(guardPatrolAfterSpeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardPatrolAfterSpeedDb.close();
    assert.ok(Number(guardPatrolAfterSpeed.boundBalens) < Number(seededGuardPatrolState.boundBalens),
      'speed-up consumes the configured bound-Balens cost');

    const guardPatrolClaimId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 4, id: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolClaimId && packet.code === 859),
      child, diagnostics, 'Guard Patrol reward claim');
    const claimedPatrol = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolClaimId && packet.code === 859).body);
    assert.equal(Number(claimedPatrol.totalCount), 1, 'claim increments the completed patrol count');
    assert.equal(Number(claimedPatrol.totalInfo.task.find((task) => Number(task.id) === 1).state), 3,
      'claim marks the dispatched task complete');
    const guardPatrolAfterClaimDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolAfterClaim = JSON.parse(guardPatrolAfterClaimDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardPatrolAfterClaimDb.close();
    const patrolRewardCount = (state) => state.inventory
      .filter((item) => Number(item.templateId) === 208098)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    assert.equal(patrolRewardCount(guardPatrolAfterClaim) - patrolRewardCount(guardPatrolAfterSpeed), 300,
      'claim grants exactly the release-defined Guard Patrol reward');

    const guardPatrolDuplicateId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 4, id: 1,
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolDuplicateId && packet.code === 111)
      && received.some((packet) => packet.clientId === guardPatrolDuplicateId && packet.code === 859),
    child, diagnostics, 'Guard Patrol duplicate reward rejection');
    const guardPatrolAfterDuplicateDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolAfterDuplicate = JSON.parse(guardPatrolAfterDuplicateDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardPatrolAfterDuplicateDb.close();
    assert.equal(patrolRewardCount(guardPatrolAfterDuplicate), patrolRewardCount(guardPatrolAfterClaim),
      'a completed patrol cannot grant its reward a second time');

    const guardPatrolRefreshId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 5, payType: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolRefreshId && packet.code === 859),
      child, diagnostics, 'Guard Patrol free task refresh');
    const refreshedPatrol = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolRefreshId && packet.code === 859).body);
    assert.equal(Number(refreshedPatrol.freeCount), Number(claimedPatrol.freeCount) - 1,
      'refresh consumes one free refresh and returns the updated roster');

    const guardPatrolPaidSeedDb = new DatabaseSync(databasePath);
    const paidRefreshSeed = JSON.parse(guardPatrolPaidSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    paidRefreshSeed.boundBalens = 1000;
    paidRefreshSeed.guardPatrol.freeCount = 0;
    guardPatrolPaidSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(paidRefreshSeed), accountId);
    guardPatrolPaidSeedDb.close();
    const guardPatrolPaidRefreshId = send(9091, gameProto.guardpatrol.GuardPatrolReq, {
      op: 5, payType: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === guardPatrolPaidRefreshId && packet.code === 859),
      child, diagnostics, 'Guard Patrol paid task refresh');
    const paidRefreshedPatrol = gameProto.guardpatrol.GuardPatrolBaseCampMsg.decode(received.find((packet) =>
      packet.clientId === guardPatrolPaidRefreshId && packet.code === 859).body);
    const guardPatrolAfterPaidRefreshDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolAfterPaidRefresh = JSON.parse(guardPatrolAfterPaidRefreshDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    guardPatrolAfterPaidRefreshDb.close();
    assert.equal(Number(paidRefreshedPatrol.freeCount), 0,
      'paid refresh does not consume a free refresh');
    assert.ok(Number(guardPatrolAfterPaidRefresh.boundBalens) < Number(paidRefreshSeed.boundBalens),
      'paid refresh consumes the configured bound-Balens cost');

    // Verify the official free-divorce sequence (request, consult, decline,
    // then request and accept) over the encrypted client sockets. Keep it at
    // the end because acceptance correctly clears the marriage for both users.
    const freeDivorceSeedDb = new DatabaseSync(databasePath);
    for (const [userId, spouseId] of [[accountId, friendAccountId], [friendAccountId, accountId]]) {
      const state = JSON.parse(freeDivorceSeedDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state || '{}');
      state.relationshipMarriage = {
        ...(state.relationshipMarriage || {}),
        state: 1, spouseId, divorceRequestFrom: 0,
        specTemplateId: 1, ringLevel: 1, ringExp: 999, selectId: 9990,
        happy: 0, mateHappy: 0, happyHelp: 0, giftRecord: '{}',
      };
      state.marriagePreviewAward = 0;
      if (Number(userId) === Number(accountId)) {
        state.balens = 10000;
        state.boundBalens = 1000;
        const inventory = Array.isArray(state.inventory) ? state.inventory : [];
        inventory.push(
          { templateId: 208034, count: 10, pos: 24, bagType: 1, objectId: 0 },
          { templateId: 208036, count: 10, pos: 25, bagType: 1, objectId: 0 },
        );
        state.inventory = inventory;
      }
      freeDivorceSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), userId);
    }
    freeDivorceSeedDb.close();

    const marriageItemCount = (state, templateId) => (Array.isArray(state.inventory) ? state.inventory : [])
      .filter((item) => Number(item.templateId) === Number(templateId))
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    const marriageOpsSeedSnapshotDb = new DatabaseSync(databasePath, { readOnly: true });
    const marriageSeedA = JSON.parse(marriageOpsSeedSnapshotDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsSeedSnapshotDb.close();
    const rosyHeartSeedCount = marriageItemCount(marriageSeedA, 208034);
    const eternityHeartSeedCount = marriageItemCount(marriageSeedA, 208036);

    const rideHorseId = send(9712, gameProto.marriage.MarriageOpReq, { op: 7 });
    await waitFor(() => received.some((packet) => packet.clientId === rideHorseId && packet.code === 469)
      && friendReceived.some((packet) => packet.code === 469),
    child, diagnostics, 'ride the selected release wedding procession');
    const weddingHorse = gameProto.marriage.MarriageHorseMsg.decode(received.find((packet) =>
      packet.clientId === rideHorseId && packet.code === 469).body);
    assert.equal(Number(weddingHorse.userIdA), accountId);
    assert.equal(Number(weddingHorse.userIdB), friendAccountId);
    assert.match(String(weddingHorse.path), /,/,
      'the release ceremony supplies the procession route');

    const rosyHeartId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 15, happyTemplateId: 208034, count: 2,
    });
    await waitFor(() => received.some((packet) => packet.clientId === rosyHeartId && packet.code === 111),
      child, diagnostics, 'raise marriage happiness with Rosy Hearts');
    let marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    let marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    let marriageOpsB = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.relationshipMarriage.happy), 10);
    assert.equal(Number(marriageOpsB.relationshipMarriage.mateHappy), 10);
    assert.equal(marriageItemCount(marriageOpsA, 208034), rosyHeartSeedCount - 2);

    const marriageHelpId = send(9712, gameProto.marriage.MarriageOpReq, { op: 16, payType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === marriageHelpId && packet.code === 111),
      child, diagnostics, 'help the spouse gain release-configured happiness');
    marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsB = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.boundBalens), 990,
      'Happiness Help consumes the release-configured 10 bound Balens');
    assert.equal(Number(marriageOpsA.relationshipMarriage.happyHelp), 1);
    assert.equal(Number(marriageOpsB.relationshipMarriage.happy), 25,
      '10 bound Balens add 25 Happiness to the spouse under the release config');

    const ringUpgradeId = send(9712, gameProto.marriage.MarriageOpReq, { op: 19, count: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === ringUpgradeId && packet.code === 466),
      child, diagnostics, 'upgrade Wedding Ring from the release experience row');
    marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.relationshipMarriage.ringLevel), 2);
    assert.equal(Number(marriageOpsA.relationshipMarriage.ringExp), 1,
      'the second requested Heart of Eternity begins progress toward level 3');
    assert.equal(marriageItemCount(marriageOpsA, 208036), eternityHeartSeedCount - 2,
      'the request consumes exactly two Hearts of Eternity');

    const selectRingSkillId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 20, skillId: 9991,
    });
    await waitFor(() => received.some((packet) => packet.clientId === selectRingSkillId && packet.code === 466),
      child, diagnostics, 'select unlocked level-2 Wedding Ring skill');
    marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.relationshipMarriage.selectId), 9991);

    const previewRewardId = send(9712, gameProto.marriage.MarriageOpReq, { op: 21 });
    await waitFor(() => received.some((packet) => packet.clientId === previewRewardId && packet.code === 484),
      child, diagnostics, 'claim the release-backed level-25 Romantic Wedding preview');
    const previewReward = gameProto.marriage.MarriagePreviewAwardRes.decode(received.find((packet) =>
      packet.clientId === previewRewardId && packet.code === 484).body);
    assert.equal(Number(previewReward.flag), 1);
    marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.marriagePreviewAward), 1);
    assert.ok(marriageOpsA.inventory.some((item) => Number(item.templateId) === 208051 && Number(item.count) === 1));
    assert.ok(marriageOpsA.inventory.some((item) => Number(item.templateId) === 208001 && Number(item.count) === 200));

    const marriageGiftId = send(9712, gameProto.marriage.MarriageOpReq, { op: 22, giftId: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === marriageGiftId && packet.code === 466),
      child, diagnostics, 'purchase the first release marriage gift pack');
    marriageOpsDb = new DatabaseSync(databasePath, { readOnly: true });
    marriageOpsA = JSON.parse(marriageOpsDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    marriageOpsDb.close();
    assert.equal(Number(marriageOpsA.balens), 9501,
      'the first gift pack charges its configured 499 Balens exactly once');
    assert.equal(Number(JSON.parse(marriageOpsA.relationshipMarriage.giftRecord)['1']), 1);
    assert.equal(marriageItemCount(marriageOpsA, 208034), rosyHeartSeedCount - 2 + 30);
    assert.equal(marriageItemCount(marriageOpsA, 208036), eternityHeartSeedCount - 2 + 25);

    const freeDivorceSpouseStart = friendReceived.length;
    const freeDivorceRequestId = send(9712, gameProto.marriage.MarriageOpReq, { op: 11 });
    await waitFor(() => friendReceived.slice(freeDivorceSpouseStart).some((packet) => packet.code === 478)
      && received.some((packet) => packet.clientId === freeDivorceRequestId && packet.code === 466),
    child, diagnostics, 'free divorce request reaches both spouses');
    const divorceRequestSeedDb = new DatabaseSync(databasePath, { readOnly: true });
    const divorceRequesterState = JSON.parse(divorceRequestSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const divorceRecipientState = JSON.parse(divorceRequestSeedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    divorceRequestSeedDb.close();
    assert.equal(Number(divorceRequesterState.relationshipMarriage.divorceRequestFrom), accountId);
    assert.equal(Number(divorceRecipientState.relationshipMarriage.divorceRequestFrom), accountId,
      'both spouse records retain the pending requester');

    const consultDivorceStart = friendReceived.length;
    const consultDivorceId = sendFriend(9712, gameProto.marriage.MarriageOpReq, { op: 12, mateId: -1 });
    await waitFor(() => friendReceived.slice(consultDivorceStart).some((packet) =>
      packet.clientId === consultDivorceId && (packet.code === 478 || packet.code === 111)),
      child, diagnostics, 'spouse consults marriage state during divorce request');
    const consultDivorcePacket = friendReceived.slice(consultDivorceStart).find((packet) =>
      packet.clientId === consultDivorceId && packet.code === 478);
    assert.ok(consultDivorcePacket, consultDivorcePacket ? '' : gameProto.chat.ChatChannelMsg.decode(
      friendReceived.slice(consultDivorceStart).find((packet) =>
        packet.clientId === consultDivorceId && packet.code === 111).body).encodeMsg);
    const consultDivorce = gameProto.marriage.MarriageDataMsg.decode(consultDivorcePacket.body);
    assert.equal(Number(consultDivorce.marriageState), 1,
      'consult reports that the spouse is still married while the request is pending');

    const requesterCannotAcceptId = send(9712, gameProto.marriage.MarriageOpReq, {
      op: 13, mateId: friendAccountId, agreeDivorces: true,
    });
    await waitFor(() => received.some((packet) => packet.clientId === requesterCannotAcceptId && packet.code === 111),
      child, diagnostics, 'divorce requester cannot confirm their own request');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.find((packet) =>
      packet.clientId === requesterCannotAcceptId && packet.code === 111).body).encodeMsg,
    /spouse must respond/i);

    const declineDivorceId = sendFriend(9712, gameProto.marriage.MarriageOpReq, {
      op: 13, mateId: accountId, agreeDivorces: false,
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === declineDivorceId && packet.code === 478)
      && received.some((packet) => packet.code === 478),
    child, diagnostics, 'spouse declines a free divorce request');
    const divorceDeclineDb = new DatabaseSync(databasePath, { readOnly: true });
    const divorceDeclinedA = JSON.parse(divorceDeclineDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').relationshipMarriage;
    const divorceDeclinedB = JSON.parse(divorceDeclineDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}').relationshipMarriage;
    divorceDeclineDb.close();
    assert.equal(Number(divorceDeclinedA.spouseId), friendAccountId);
    assert.equal(Number(divorceDeclinedB.spouseId), accountId);
    assert.equal(Number(divorceDeclinedA.divorceRequestFrom), 0);
    assert.equal(Number(divorceDeclinedB.divorceRequestFrom), 0);

    const acceptedDivorceRequestId = send(9712, gameProto.marriage.MarriageOpReq, { op: 11 });
    await waitFor(() => received.some((packet) => packet.clientId === acceptedDivorceRequestId && packet.code === 466)
      && friendReceived.some((packet) => packet.code === 478),
    child, diagnostics, 'second free divorce request reaches both spouses');
    const acceptDivorceId = sendFriend(9712, gameProto.marriage.MarriageOpReq, {
      op: 13, mateId: accountId, agreeDivorces: true,
    });
    await waitFor(() => friendReceived.some((packet) => packet.clientId === acceptDivorceId && packet.code === 480)
      && received.some((packet) => packet.code === 480),
    child, diagnostics, 'spouse accepts a free divorce request');
    const divorceAcceptedDb = new DatabaseSync(databasePath, { readOnly: true });
    const divorceAcceptedA = JSON.parse(divorceAcceptedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}').relationshipMarriage;
    const divorceAcceptedB = JSON.parse(divorceAcceptedDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}').relationshipMarriage;
    divorceAcceptedDb.close();
    assert.equal(Number(divorceAcceptedA.spouseId), 0);
    assert.equal(Number(divorceAcceptedB.spouseId), 0);
    assert.equal(Number(divorceAcceptedA.divorceRequestFrom), 0);
    assert.equal(Number(divorceAcceptedB.divorceRequestFrom), 0);

    // Forced divorce is a separate op=8 path with its own configured fee.
    const forcedDivorceSeedDb = new DatabaseSync(databasePath);
    for (const [userId, spouseId] of [[accountId, friendAccountId], [friendAccountId, accountId]]) {
      const state = JSON.parse(forcedDivorceSeedDb.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(userId).game_state || '{}');
      state.relationshipMarriage = {
        ...(state.relationshipMarriage || {}),
        state: 1, spouseId, specTemplateId: 3, marryTimeId: 0,
        divorceRequestFrom: 0, reservation: null, weddingRoom: null,
      };
      if (Number(userId) === Number(accountId)) state.boundBalens = 1000;
      forcedDivorceSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), userId);
    }
    forcedDivorceSeedDb.close();
    const forcedDivorceId = send(9712, gameProto.marriage.MarriageOpReq, { op: 8, payType: 0 });
    await waitFor(() => received.some((packet) => packet.clientId === forcedDivorceId && packet.code === 480),
      child, diagnostics, 'forced divorce clears both marriages');
    const forcedDivorceDb = new DatabaseSync(databasePath, { readOnly: true });
    const forcedDivorceState = JSON.parse(forcedDivorceDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(accountId).game_state || '{}');
    const forcedDivorceSpouse = JSON.parse(forcedDivorceDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(friendAccountId).game_state || '{}');
    const forcedDivorceEvents = Number(forcedDivorceDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'marriage-forced-divorce' AND json_extract(details_json, '$.userId') = ?`)
      .get(accountId).count);
    forcedDivorceDb.close();
    assert.equal(Number(forcedDivorceState.boundBalens), 250,
      'forced divorce charges the configured 750 bound-Balen price once');
    assert.equal(Number(forcedDivorceState.relationshipMarriage.spouseId), 0);
    assert.equal(Number(forcedDivorceSpouse.relationshipMarriage.spouseId), 0);
    assert.equal(forcedDivorceEvents, 1);

    const guardPatrolUnhandledDb = new DatabaseSync(databasePath, { readOnly: true });
    const guardPatrolUnhandled = guardPatrolUnhandledDb.prepare(`SELECT 1 FROM events
      WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') IN (9091, 9712) LIMIT 1`).get();
    guardPatrolUnhandledDb.close();
    assert.equal(guardPatrolUnhandled, undefined,
      'Guard Patrol and Marriage operations are explicitly routed');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'Guard Patrol dispatch, speed-up, claim, free refresh, and paid refresh keep the socket open');
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (friendSocket && friendSocket.readyState < WebSocket.CLOSING) friendSocket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 2500).unref();
    });
  }
});
