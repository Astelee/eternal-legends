'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { totalSkillPointsAtGrade } = require('./skill-points');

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

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return encryptPacket(packet, key);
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
  let lastError = 'isolated server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${diagnostics()}`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${diagnostics()}`);
}

async function waitForPackets(packets, predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${diagnostics()}`);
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

test('native skill reset, new activations, and local mail/shop requests use bundled packets', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'skill-protocol');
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
    const guestResponse = await registerAndLogin(baseUrl, 'skill-protocol-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();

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
        assert.ok(packet.length >= 20, `short protocol packet (${packet.length} bytes)`);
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

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 29;
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    const beforeHeartbeat = received.length;
    send(20008, null, {});
    await waitForPackets(received, (packets) => packets.slice(beforeHeartbeat)
      .some((packet) => packet.code === 4234 && packet.clientId === clientId),
    child, diagnostics, 'correlated synchronized-time heartbeat');
    const synchronizedTime = gameProto.player.SynchronizedTimeMsg.decode(
      received.slice(beforeHeartbeat).find((packet) => packet.code === 4234
        && packet.clientId === clientId).body,
    );
    assert.match(synchronizedTime.sysCurtime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.ok(Number(synchronizedTime.sysMillisecond) > 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'the heartbeat keeps the game socket connected');

    const beforeAccelerator = readAccount(databasePath, account.userId);
    const beforeAcceleratorPackets = received.length;
    send(20009, gameProto.simple.PropertyMsg, { param1: 0 });
    send(20009, gameProto.simple.PropertyMsg, { param1: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.length, beforeAcceleratorPackets,
      'unavailable accelerator operations do not fabricate a success response');
    assert.equal(socket.readyState, WebSocket.OPEN, 'accelerator requests keep the game socket connected');
    assert.deepEqual(readAccount(databasePath, account.userId), beforeAccelerator,
      'accelerator requests do not change local character progression or inventory');
    const acceleratorEvents = (() => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return database.prepare(`SELECT details_json FROM events WHERE name = 'local-service-ignored'
          ORDER BY id`).all().map((event) => JSON.parse(event.details_json));
      } finally {
        database.close();
      }
    })();
    assert.deepEqual(acceleratorEvents.map((event) => [event.service, event.operation, event.reason]), [
      ['gateway-accelerator', 0, 'external-accelerator-service-unavailable'],
      ['gateway-accelerator', 1, 'external-accelerator-service-unavailable'],
    ]);

    const beforeMicroBridgeState = readAccount(databasePath, account.userId);
    const beforeMicroBridgePackets = received.length;
    send(5041, gameProto.simple.PropertyMsg, {
      param4: 'invite',
      param5: 'friend-id',
      param6: 'room-id',
      param12: 'opaque-share-payload',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.length, beforeMicroBridgePackets,
      'the external micro-client bridge does not fabricate a success response');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'an unavailable micro-client bridge request keeps the game socket connected');
    assert.deepEqual(readAccount(databasePath, account.userId), beforeMicroBridgeState,
      'micro-client bridge requests do not alter local character state');
    const microBridgeEvents = (() => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return database.prepare(`SELECT details_json FROM events WHERE name = 'local-service-ignored'
          ORDER BY id`).all().map((event) => JSON.parse(event.details_json))
          .filter((event) => event.service === 'micro-client-bridge');
      } finally {
        database.close();
      }
    })();
    assert.deepEqual(microBridgeEvents, [{
      userId: account.userId,
      service: 'micro-client-bridge',
      reason: 'external-micro-client-service-unavailable',
      fieldLengths: { 4: 6, 5: 9, 6: 7, 12: 20 },
    }], 'only payload field lengths are logged, not opaque share contents');
    const microBridgeUnhandledCount = (() => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return Number(database.prepare(`SELECT COUNT(*) AS count FROM events
          WHERE name = 'protocol-unhandled' AND json_extract(details_json, '$.code') = 5041`).get().count);
      } finally {
        database.close();
      }
    })();
    assert.equal(microBridgeUnhandledCount, 0, 'the unavailable bridge is recognized, not unhandled');

    const beforeCampaignRoomState = readAccount(databasePath, account.userId);
    const invalidRoomPackets = received.length;
    send(5024, gameProto.room.RoomReqMsg, { roomId: 987654, roomType: 0, password: '' });
    await waitForPackets(received, (packets) => packets.slice(invalidRoomPackets)
      .some((packet) => packet.code === 14 && packet.clientId === clientId)
        && packets.slice(invalidRoomPackets)
          .some((packet) => packet.code === 111 && packet.clientId === clientId),
    child, diagnostics, 'invalid solo-room entry rejection');
    const invalidRoomEntry = received.slice(invalidRoomPackets)
      .find((packet) => packet.code === 14 && packet.clientId === clientId);
    assert.equal(gameProto.room.RoomEnterMsg.decode(invalidRoomEntry.body).result, 0,
      'a missing local room is rejected without claiming that multiplayer matchmaking is unavailable');
    assert.match(gameProto.chat.ChatChannelMsg.decode(received.slice(invalidRoomPackets)
      .find((packet) => packet.code === 111 && packet.clientId === clientId).body).encodeMsg,
    /local campaign room is no longer available/i);
    assert.equal(socket.readyState, WebSocket.OPEN,
      'an invalid local room entry keeps the game socket connected');

    const campaignRoomNotices = [];
    for (const [code, operation, proto, request, expectedNotice] of [
      [5027, 'invite-list', null, null, /shared multiplayer service.*unavailable/i],
      [5028, 'invite', gameProto.room.RoomReqMsg, { userId: 44 }, /shared multiplayer service.*unavailable/i],
      [5029, 'placement-state', gameProto.room.RoomReqMsg, { index: 1, open: true }, /create or enter your solo campaign room first/i],
      [5030, 'change-master', gameProto.campaign.CampaignReqMsg, { paraInt1: 44 }, /shared multiplayer service.*unavailable/i],
      [5031, 'kick-player', gameProto.room.RoomReqMsg, { userId: 44 }, /shared multiplayer service.*unavailable/i],
      [5034, 'edit', gameProto.room.RoomReqMsg, { roomId: 987654, dungeonId: 1001, campaignId: 1001 }, /create or enter your solo campaign room first/i],
      [5036, 'ready-state', gameProto.room.RoomReqMsg, { state: 1, isGet: false }, /create or enter your solo campaign room first/i],
      [5037, 'room-state', gameProto.room.RoomReqMsg, { state: 1 }, /create or enter your solo campaign room first/i],
    ]) {
      const beforeRequest = received.length;
      send(code, proto, request);
      await waitForPackets(received, (packets) => packets.slice(beforeRequest)
        .some((packet) => packet.code === 111 && packet.clientId === clientId),
      child, diagnostics, `campaign room ${operation} unavailable notice`);
      const noticePacket = received.slice(beforeRequest)
        .find((packet) => packet.code === 111 && packet.clientId === clientId);
      const notice = gameProto.chat.ChatChannelMsg.decode(noticePacket.body);
      assert.match(notice.encodeMsg, expectedNotice);
      campaignRoomNotices.push(notice.encodeMsg);
      assert.equal(socket.readyState, WebSocket.OPEN,
        `unavailable campaign room ${operation} keeps the game socket connected`);
    }
    assert.equal(campaignRoomNotices.length, 8);
    assert.deepEqual(readAccount(databasePath, account.userId), beforeCampaignRoomState,
      'unavailable campaign room operations do not change character state');
    const campaignRoomEvents = (() => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return database.prepare(`SELECT details_json FROM events WHERE name = 'local-service-ignored'
          ORDER BY id`).all().map((event) => JSON.parse(event.details_json))
          .filter((event) => event.service === 'campaign-room-matchmaking');
      } finally {
        database.close();
      }
    })();
    assert.deepEqual(campaignRoomEvents.map((event) => [event.operation, event.reason]), [
      ['invite-list', 'shared-campaign-room-service-unavailable'],
      ['invite', 'shared-campaign-room-service-unavailable'],
      ['change-master', 'shared-campaign-room-service-unavailable'],
      ['kick-player', 'shared-campaign-room-service-unavailable'],
    ]);
    const campaignRoomUnhandledCount = (() => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return Number(database.prepare(`SELECT COUNT(*) AS count FROM events
          WHERE name = 'protocol-unhandled'
            AND json_extract(details_json, '$.code') IN (5023, 5024, 5027, 5028, 5029, 5030, 5031, 5034, 5036, 5037)`)
          .get().count);
      } finally {
        database.close();
      }
    })();
    assert.equal(campaignRoomUnhandledCount, 0,
      'local campaign-room requests are recognized and explained, not left unhandled');

    const soloRoomPackets = received.length;
    send(5023, gameProto.room.RoomReqMsg, {
      capacity: 1, roomType: 0, password: 'solo-pass', campaignId: 9000,
    });
    await waitForPackets(received, (packets) => packets.slice(soloRoomPackets)
      .some((packet) => packet.code === 12 && packet.clientId === clientId)
        && packets.slice(soloRoomPackets)
          .some((packet) => packet.code === 120 && packet.clientId === clientId),
    child, diagnostics, 'local solo campaign room creation for placement state');
    const soloRoom = gameProto.room.RoomMsg.decode(received.slice(soloRoomPackets)
      .find((packet) => packet.code === 12 && packet.clientId === clientId).body);
    assert.equal(Number(soloRoom.roomType), 0);
    assert.equal(Number(soloRoom.count), 1);
    assert.equal(Number(soloRoom.capacity), 1);
    assert.equal(Boolean(soloRoom.isSetPassword), true);
    const wrongPasswordPackets = received.length;
    send(5024, gameProto.room.RoomReqMsg, {
      roomId: soloRoom.roomId, roomType: 0, password: 'wrong',
    });
    await waitForPackets(received, (packets) => packets.slice(wrongPasswordPackets)
      .some((packet) => packet.code === 14 && packet.clientId === clientId)
        && packets.slice(wrongPasswordPackets)
          .some((packet) => packet.code === 111 && packet.clientId === clientId),
    child, diagnostics, 'solo-room wrong-password rejection');
    const wrongPasswordEntry = gameProto.room.RoomEnterMsg.decode(received.slice(wrongPasswordPackets)
      .find((packet) => packet.code === 14 && packet.clientId === clientId).body);
    assert.equal(Number(wrongPasswordEntry.result), 0,
      'a mismatched local room password cannot enter the solo room');
    const ownerEntryPackets = received.length;
    send(5024, gameProto.room.RoomReqMsg, {
      roomId: soloRoom.roomId, roomType: 0, password: 'solo-pass',
    });
    await waitForPackets(received, (packets) => packets.slice(ownerEntryPackets)
      .some((packet) => packet.code === 14 && packet.clientId === clientId)
        && packets.slice(ownerEntryPackets)
          .some((packet) => packet.code === 120 && packet.clientId === clientId),
    child, diagnostics, 'solo-room owner re-entry');
    const ownerEntry = gameProto.room.RoomEnterMsg.decode(received.slice(ownerEntryPackets)
      .find((packet) => packet.code === 14 && packet.clientId === clientId).body);
    assert.equal(Number(ownerEntry.result), 1,
      'the session that created a local solo room can re-enter it');
    assert.deepEqual(ownerEntry.userIds.map(Number), [Number(account.userId)]);
    assert.equal(gameProto.room.RoomPlayerListMsg.decode(received.slice(ownerEntryPackets)
      .find((packet) => packet.code === 120 && packet.clientId === clientId).body).roomPlayer.length, 1);
    const placementPackets = received.length;
    send(5029, gameProto.room.RoomReqMsg, {
      roomId: soloRoom.roomId, index: 1, open: true,
    });
    await waitForPackets(received, (packets) => packets.slice(placementPackets)
      .some((packet) => packet.code === 17 && packet.clientId === clientId),
    child, diagnostics, 'solo-room placement-state snapshot');
    const placementPacket = received.slice(placementPackets)
      .find((packet) => packet.code === 17 && packet.clientId === clientId);
    assert.deepEqual(gameProto.room.PlaceStateRspMsg.decode(placementPacket.body).placeState, [],
      'one-player campaign rooms return the native empty formation placement list');
    assert.equal(socket.readyState, WebSocket.OPEN,
      'the local placement-state snapshot keeps the game socket connected');

    const beforeDawankaState = readAccount(databasePath, account.userId);
    const beforeDawankaPackets = received.length;
    send(4969, null, null);
    await waitForPackets(received, (packets) => packets.slice(beforeDawankaPackets)
      .some((packet) => packet.code === 4969 && packet.clientId === clientId),
    child, diagnostics, 'native inactive QQ benefits snapshot');
    const dawankaPacket = received.slice(beforeDawankaPackets)
      .find((packet) => packet.code === 4969 && packet.clientId === clientId);
    const dawanka = gameProto.qq.UserQQDaWanKaMsg.decode(dawankaPacket.body);
    assert.deepEqual({
      score: Number(dawanka.score),
      level: Number(dawanka.level),
      binding: Boolean(dawanka.binding),
      discount: Number(dawanka.discount),
      payReturnCount: Number(dawanka.payReturnCount),
      isUsingCard: Boolean(dawanka.isUsingCard),
      realLevel: Number(dawanka.realLevel),
      giftState: dawanka.giftState,
    }, {
      score: 0,
      level: 0,
      binding: false,
      discount: 0,
      payReturnCount: 0,
      isUsingCard: false,
      realLevel: 0,
      giftState: [],
    }, 'the local realm returns no QQ-bound benefits or claimable gifts');
    assert.deepEqual(readAccount(databasePath, account.userId), beforeDawankaState,
      'refreshing QQ benefits does not change character state');
    assert.equal(socket.readyState, WebSocket.OPEN, 'QQ-benefit refresh keeps the game socket connected');

    // Set up an isolated grade-8 Knight with spent points, tutorial skills,
    // and equipped hotkeys. This never touches the live save.
    const database = new DatabaseSync(databasePath);
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE accounts SET grade = 8, sex = 1, job = 1, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify({
        weary: 200,
        tutorialCompletedAt: Date.now(),
        tutorialBlessingGranted: true,
        completedCampaignNodes: [1000106],
        skillTree: { 2: 10111 },
        skillPointsSpent: 1,
        skillFastKey: '101,107,108,-1,-1,-1',
        }), account.userId);
    } finally {
      database.close();
    }

    const beforeAttributeReset = received.length;
    send(5170, gameProto.army.HeroAddPointReqMsg, {});
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeAttributeReset);
      return replies.some((packet) => packet.code === 5171)
        && replies.some((packet) => packet.code === 113);
    }, child, diagnostics, 'hero attribute reset acknowledgement and hero refresh');
    const attributeResetReplies = received.slice(beforeAttributeReset);
    const resetPoints = gameProto.army.HeroAddPointReqMsg.decode(
      attributeResetReplies.find((packet) => packet.code === 5171).body,
    );
    assert.deepEqual({
      powerPoint: Number(resetPoints.powerPoint),
      agilityPoint: Number(resetPoints.agilityPoint),
      intellectPoint: Number(resetPoints.intellectPoint),
      captainPoint: Number(resetPoints.captainPoint),
      physiquePoint: Number(resetPoints.physiquePoint),
    }, { powerPoint: 0, agilityPoint: 0, intellectPoint: 0, captainPoint: 0, physiquePoint: 0 });
    const attributeResetHero = gameProto.army.SimpleHeroInfoMsg.decode(
      attributeResetReplies.find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(attributeResetHero.remainPoint), 0);
    assert.equal(Number(attributeResetHero.powerPoint), 0);
    assert.equal(Number(attributeResetHero.agilityPoint), 0);
    assert.equal(Number(attributeResetHero.intellectPoint), 0);
    assert.equal(Number(attributeResetHero.captainPoint), 0);
    assert.equal(Number(attributeResetHero.physiquePoint), 0);

    const beforeReset = received.length;
    send(5184, gameProto.player.PayTypeMsg, { payType: 0, type: 0 });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeReset);
      return replies.some((packet) => packet.code === 61)
        && replies.some((packet) => packet.code === 113);
    }, child, diagnostics, 'full reset acknowledgement and empty hero refresh');

    // Ignore an unrelated packet that can arrive from the initial load while
    // the reset acknowledgement and hero refresh are being collected.
    const resetReplies = received.slice(beforeReset).filter((packet) => [61, 113].includes(packet.code));
    assert.deepEqual(resetReplies.map((packet) => packet.code), [61, 113]);
    assert.equal(gameProto.army.UpdatedSkillMsg.decode(resetReplies[0].body).resetResult, true);
    const resetHero = gameProto.army.SimpleHeroInfoMsg.decode(resetReplies[1].body);
    const afterReset = readAccount(databasePath, account.userId);
    const pointsAfterReset = totalSkillPointsAtGrade(afterReset.grade);
    assert.equal(Number(resetHero.skillPoint), pointsAfterReset);
    assert.equal(resetHero.skillScript, '');
    assert.equal(resetHero.fastKey, '-1,-1,-1,-1,-1,-1');
    assert.deepEqual(afterReset.gameState.skillTree, {});
    assert.equal(afterReset.gameState.skillPointsSpent, 0);
    assert.equal(afterReset.gameState.skillResetApplied, true);
    assert.equal(afterReset.gameState.skillFastKey, '-1,-1,-1,-1,-1,-1');

    for (const [index, skillTempId] of [10711, 10811, 10411, 11011].entries()) {
      const beforeActivation = received.length;
      send(5185, gameProto.army.HeroAddPointReqMsg, { skillTempId, type: 0, subType: 0 });
      await waitForPackets(received, (packets) => {
        const replies = packets.slice(beforeActivation);
        return replies.some((packet) => packet.code === 113)
          && replies.some((packet) => packet.code === 60
            && Number(gameProto.army.UpdatedSkillMsg.decode(packet.body).templateId) === skillTempId);
      }, child, diagnostics, `activation of skill ${skillTempId}`);

      const replies = received.slice(beforeActivation);
      assert.deepEqual(replies.map((packet) => packet.code), [60, 113]);
      const learned = gameProto.army.UpdatedSkillMsg.decode(replies[0].body);
      assert.equal(Number(learned.templateId), skillTempId);
      const hero = gameProto.army.SimpleHeroInfoMsg.decode(replies[1].body);
      assert.equal(Number(hero.skillPoint), pointsAfterReset - index - 1);
      assert.ok(String(hero.skillScript).split(',').map(Number).includes(skillTempId));
      const saved = readAccount(databasePath, account.userId);
      assert.equal(Number(saved.gameState.skillPointsSpent), index + 1);
      assert.ok(Object.values(saved.gameState.skillTree).map(Number).includes(skillTempId));
    }

    const beforeFastKey = received.length;
    send(5167, gameProto.army.HeroFastKeyMsg, { fastKey: '104,107,108,110' });
    await waitForPackets(received, (packets) => packets.slice(beforeFastKey)
      .some((packet) => packet.code === 64), child, diagnostics, 'passive hotkey rejection');
    const fastKeyReplies = received.slice(beforeFastKey);
    assert.deepEqual(fastKeyReplies.map((packet) => packet.code), [64, 113]);
    const fastKey = gameProto.army.HeroFastKeyMsg.decode(fastKeyReplies[0].body);
    assert.equal(fastKey.fastKey, '-1,107,108,110,-1,-1');
    assert.equal(fastKey.fastKey.split(',').map(Number).includes(104), false);
    const refreshedFastKeyHero = gameProto.army.SimpleHeroInfoMsg.decode(fastKeyReplies[1].body);
    assert.equal(refreshedFastKeyHero.fastKey, '-1,107,108,110,-1,-1');
    assert.equal(readAccount(databasePath, account.userId).gameState.skillFastKey,
      '-1,107,108,110,-1,-1');

    // The tutorial raises this test account's grade while the skill tree is
    // exercised. Give it both bars only after that progression is complete.
    const setupDatabase = new DatabaseSync(databasePath);
    try {
      const row = setupDatabase.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      gameState.doubleSkillUnlocked = true;
      setupDatabase.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
        .run(38, JSON.stringify(gameState), account.userId);
    } finally {
      setupDatabase.close();
    }

    const beforeSecondBar = received.length;
    send(8480, gameProto.army.HeroSkillChangeMsg, { index: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondBar)
      .some((packet) => packet.code === 113), child, diagnostics, 'switch to second skill bar');
    let secondBarHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondBar).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(secondBarHero.skillIndex), 1,
      `second skill bar was not activated: ${JSON.stringify({
        heroIndex: secondBarHero.skillIndex,
        gameState: readAccount(databasePath, account.userId).gameState,
      })}`);
    assert.equal(secondBarHero.fastKey, '-1,-1,-1,-1,-1,-1',
      'a reset skill tree leaves both bars empty until the player configures them');

    const secondBarKey = '110,107,108,-1,-1,-1';
    const beforeSecondBarSave = received.length;
    send(5167, gameProto.army.HeroFastKeyMsg, { fastKey: secondBarKey });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondBarSave)
      .some((packet) => packet.code === 113), child, diagnostics, 'save second skill bar');
    const secondBarSaveReplies = received.slice(beforeSecondBarSave);
    assert.deepEqual(secondBarSaveReplies.map((packet) => packet.code), [64, 113]);
    assert.equal(gameProto.army.SimpleHeroInfoMsg.decode(secondBarSaveReplies[1].body).fastKey,
      secondBarKey);
    assert.equal(readAccount(databasePath, account.userId).gameState.skillFastKeys['1'], secondBarKey);

    const beforePrimaryRestore = received.length;
    send(8480, gameProto.army.HeroSkillChangeMsg, { index: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforePrimaryRestore)
      .some((packet) => packet.code === 113), child, diagnostics, 'restore first skill bar');
    let primaryBarHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforePrimaryRestore).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(primaryBarHero.skillIndex), 0);
    assert.equal(primaryBarHero.fastKey, '-1,107,108,110,-1,-1');

    const beforeSecondRestore = received.length;
    send(8480, gameProto.army.HeroSkillChangeMsg, { index: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondRestore)
      .some((packet) => packet.code === 113), child, diagnostics, 'restore second skill bar');
    secondBarHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondRestore).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(secondBarHero.skillIndex), 1);
    assert.equal(secondBarHero.fastKey, secondBarKey);

    const beforeSkillEditRead = received.length;
    send(8851, gameProto.skilledit.SkillEditReqMsg, { op: 3 });
    await waitForPackets(received, (packets) => packets.slice(beforeSkillEditRead)
      .some((packet) => packet.code === 4740), child, diagnostics, 'skill edit profile list');
    const defaultSkillEdit = gameProto.skilledit.SkillEditResMsg.decode(
      received.slice(beforeSkillEditRead).find((packet) => packet.code === 4740).body,
    );
    assert.deepEqual(defaultSkillEdit.skillInfo.map(({ job, percent, defaultSkill }) => [
      Number(job), Number(percent), Number(defaultSkill),
    ]), [[1, 50, 107], [2, 50, 207], [3, 50, 307]]);
    assert.equal(defaultSkillEdit.isOpen, false);

    for (const job of [1, 2, 3]) {
      const beforeSkillEditSave = received.length;
      send(8851, gameProto.skilledit.SkillEditReqMsg, {
        op: 1,
        job,
        percent: 70,
        normalSkill: '1:10711',
        specialSkill: '1:10811',
        petId: 0,
        isOpen: false,
      });
      await waitForPackets(received, (packets) => packets.slice(beforeSkillEditSave)
        .some((packet) => packet.code === 4740), child, diagnostics, `skill edit save for job ${job}`);
      const savedInfo = gameProto.skilledit.SkillEditResMsg.decode(
        received.slice(beforeSkillEditSave).find((packet) => packet.code === 4740).body,
      );
      assert.equal(savedInfo.skillInfo[job - 1].normalSkill, '1:10711');
      assert.equal(savedInfo.skillInfo[job - 1].specialSkill, '1:10811');
    }

    const beforeSkillEditEnable = received.length;
    send(8851, gameProto.skilledit.SkillEditReqMsg, { op: 4, isOpen: true });
    await waitForPackets(received, (packets) => packets.slice(beforeSkillEditEnable)
      .some((packet) => packet.code === 4740), child, diagnostics, 'enable configured skill edit');
    const enabledSkillEdit = gameProto.skilledit.SkillEditResMsg.decode(
      received.slice(beforeSkillEditEnable).find((packet) => packet.code === 4740).body,
    );
    assert.equal(enabledSkillEdit.isOpen, true);

    const beforeBadSkillEdit = received.length;
    send(8851, gameProto.skilledit.SkillEditReqMsg, {
      op: 1,
      job: 1,
      percent: 70,
      normalSkill: '1:10111',
      specialSkill: '1:10811',
      petId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeBadSkillEdit)
      .some((packet) => packet.code === 4740), child, diagnostics, 'reject passive skill in skill edit');
    const rejectedSkillEdit = gameProto.skilledit.SkillEditResMsg.decode(
      received.slice(beforeBadSkillEdit).find((packet) => packet.code === 4740).body,
    );
    assert.equal(rejectedSkillEdit.isOpen, true);
    assert.equal(rejectedSkillEdit.skillInfo[0].normalSkill, '1:10711');

    const beforeSkillEditReset = received.length;
    send(8851, gameProto.skilledit.SkillEditReqMsg, { op: 2, job: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeSkillEditReset)
      .some((packet) => packet.code === 4740), child, diagnostics, 'reset one skill edit profile');
    const resetSkillEdit = gameProto.skilledit.SkillEditResMsg.decode(
      received.slice(beforeSkillEditReset).find((packet) => packet.code === 4740).body,
    );
    assert.equal(resetSkillEdit.skillInfo[0].normalSkill, '1:10711');
    assert.equal(resetSkillEdit.skillInfo[1].normalSkill, '');
    assert.equal(resetSkillEdit.isOpen, false);
    const savedSkillEdit = readAccount(databasePath, account.userId).gameState.skillEdit;
    assert.equal(savedSkillEdit.skillInfo[1].specialSkill, '');


    const beforeMailList = received.length;
    send(8204, gameProto.mail.MailListReqMsg, { reqType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeMailList)
      .some((packet) => packet.code === 4131), child, diagnostics, 'empty native mail list');
    const mailReplies = received.slice(beforeMailList);
    assert.equal(mailReplies[0].code, 4131);
    assert.deepEqual(mailReplies.slice(1).map((packet) => packet.code), [4151]);
    const mailList = gameProto.mail.MailListRspMsg.decode(mailReplies[0].body);
    assert.deepEqual(mailList.mailInfos, []);
    assert.equal(Number(mailList.curPage), 0);
    assert.equal(Number(mailList.maxPage), 0);

    const beforeShopState = received.length;
    send(8218, null, null);
    await waitForPackets(received, (packets) => packets.slice(beforeShopState)
      .some((packet) => packet.code === 4145), child, diagnostics, 'empty native shop purchase state');
    const shopReplies = received.slice(beforeShopState);
    assert.deepEqual(shopReplies.map((packet) => packet.code), [4145]);
    const shopState = gameProto.shop.ShopMsg.decode(shopReplies[0].body);
    assert.ok([...shopState.hasDataInfo, ...shopState.weeklyDataInfo, ...shopState.monthDataInfo]
      .every((entry) => Number(entry.counts) === 0),
    'configured shop history rows show zero purchases for a new character');
    assert.ok(Date.parse(shopState.refreshDate), 'shop refresh date is valid');

    assert.equal(readAccount(databasePath, account.userId).gameState.skillPointsSpent, 4);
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
    // Windows may keep the SQLite file handle briefly after the child exits.
    // A transient cleanup lock must not turn passing protocol assertions into
    // a failed test; the isolated .tmp-skill-protocol-* directory is safe to
    // remove after the test process releases its handle.
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
