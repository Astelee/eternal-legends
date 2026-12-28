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
const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');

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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('multiplayer Blitz: solo, duo readiness, per-member attempts, missions, and replay protection', {
  timeout: 60000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'multiplayer-blitz');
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
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let ownerSocket;
  let memberSocket;
  let after;

  const readAccount = (userId) => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db.prepare('SELECT game_state, grade FROM accounts WHERE user_id = ?').get(userId);
    db.close();
    const gameState = JSON.parse(row.game_state || '{}');
    return { gameState, gold: Number(gameState.gold) || 0, grade: Number(row.grade) || 0 };
  };
  const attemptCount = (gameState) => Number(
    gameState && gameState.multiplayerCampaignAttempts
      && gameState.multiplayerCampaignAttempts.campaignCount) || 0;
  const inventoryCount = (gameState) => (Array.isArray(gameState.inventory) ? gameState.inventory : [])
    .reduce((sum, item) => sum + (Number(item && item.count) || 0), 0);

  try {
    const healthDeadline = Date.now() + 12000;
    let healthy = false;
    while (!healthy && Date.now() < healthDeadline) {
      try { healthy = (await fetch(`${baseUrl}/health`)).ok; } catch {}
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(healthy, true, `isolated server did not become healthy: ${diagnostics()}`);

    const ownerLogin = await registerAndLogin(baseUrl, `blitz-owner-${Date.now()}`);
    assert.equal(ownerLogin.status, 200);
    const owner = (await ownerLogin.json()).account;
    const memberLogin = await registerAndLogin(baseUrl, `blitz-member-${Date.now()}`);
    assert.equal(memberLogin.status, 200);
    const member = (await memberLogin.json()).account;

    // Both players are level 30 (Hall of Heroes 9000 needs 20+), with the
    // tutorial done and 5 reward attempts each so the scenarios can run
    // without waiting for the daily reset.
    const dayKey = campaignAttemptDayKey(Date.now());
    const seed = new DatabaseSync(databasePath);
    for (const account of [owner, member]) {
      seed.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        account.userId === owner.userId ? 'BlitzOwner' : 'BlitzMember',
        JSON.stringify({
          tutorialCompletedAt: Date.now(),
          armyPawns: [{ site: 1, templateId: 10101, count: 25 }],
          inventory: [],
          questProgress: { active: [{ templateId: 313 }, { templateId: 371 }], completed: [] },
          questCounters: {},
          multiplayerCampaignAttempts: {
            dayKey, campaignCount: 5, campaignMaxcount: 5, counterVersion: 2,
          },
        }), account.userId,
      );
    }
    seed.close();

    const connect = async (account) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
      socket.binaryType = 'arraybuffer';
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      const rxKey = DEFAULT_KEY.slice();
      socket.addEventListener('message', (event) => {
        try {
          const packet = transformPacket(Buffer.from(event.data), rxKey, false);
          received.push({
            code: packet.readUInt16BE(6),
            clientId: packet.readInt32BE(8),
            body: packet.subarray(20),
            userId: account.userId,
          });
        } catch (error) { packetErrors.push(error); }
      });
      let txKey = DEFAULT_KEY.slice();
      let nextClientId = 1;
      const send = (code, proto, payload) => {
        const clientId = nextClientId++;
        const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
        socket.send(encodePacket(code, clientId, body, txKey));
        return clientId;
      };
      const waitResponse = async (clientId, code, label) => {
        await waitFor(() => received.some((packet) => packet.clientId === clientId
          && packet.code === code && packet.userId === account.userId), child, diagnostics, label);
        return received.find((packet) => packet.clientId === clientId
          && packet.code === code && packet.userId === account.userId);
      };
      const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
        playerId: account.userId, ekeys: DEFAULT_KEY,
      });
      txKey = DEFAULT_KEY.slice();
      await waitResponse(loginClientId, 3, `gateway game login for ${account.userId}`);
      return { socket, send, waitResponse };
    };
    const sendBlitz = (connection, requestId, isNoGet = false) => connection.send(
      8600, gameProto.campaign.CampaignReqMsg,
      { paraInt1: requestId, paraBool1: Boolean(isNoGet) },
    );
    const questCounter = (gameState, questId) => Number(
      gameState && gameState.questCounters
        && gameState.questCounters[String(questId) + ':1']) || 0;
    const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    const ownerConn = await connect(owner);
    ownerSocket = ownerConn.socket;
    const memberConn = await connect(member);
    memberSocket = memberConn.socket;

    // The owner creates a Hall of Heroes (Floresta do Submundo, 9000) room.
    const createClientId = ownerConn.send(5023, gameProto.room.RoomReqMsg,
      { capacity: 3, roomType: 0, password: '', campaignId: 9000 });
    const createdPacket = await ownerConn.waitResponse(createClientId, 12, 'Blitz room creation');
    const room = gameProto.room.RoomMsg.decode(createdPacket.body);
    assert.equal(room.campaignId, 9000);
    assert.equal(room.capacity, 3, 'the room takes the dungeon capacity (Hall of Heroes seats 3)');
    await ownerConn.waitResponse(createClientId, 120, 'Blitz room roster');

    // --- Scenario 1: solo Blitz with gains. No Pronto needed. ---
    const ownerBeforeSolo = readAccount(owner.userId);
    const soloRequestId = 11001;
    const soloClientId = sendBlitz(ownerConn, soloRequestId);
    const soloNoticePacket = await ownerConn.waitResponse(soloClientId, 111, 'solo Blitz result notice');
    const soloNotice = gameProto.chat.ChatChannelMsg.decode(soloNoticePacket.body);
    assert.match(soloNotice.encodeMsg, /Modo Blitz concluído/);
    // The Blitz settles asynchronously after the notice; wait for the
    // database to reflect the settlement.
    await waitFor(() => {
      const state = readAccount(owner.userId);
      return (state.gameState.completedCampaignIds || []).includes(9000);
    }, child, diagnostics, 'solo Blitz mission completion');
    const ownerAfterSolo = readAccount(owner.userId);
    assert.ok((ownerAfterSolo.gameState.completedCampaignIds || []).includes(9000),
      'solo Blitz completes the linked mission');
    assert.equal(attemptCount(ownerAfterSolo.gameState),
      attemptCount(ownerBeforeSolo.gameState) - 1, 'solo Blitz with gains consumes 1 attempt');
    assert.ok(inventoryCount(ownerAfterSolo.gameState) > inventoryCount(ownerBeforeSolo.gameState),
      'solo Blitz delivers loot to the bag');
    assert.ok(Number(ownerAfterSolo.gameState.gp || 0) > Number(ownerBeforeSolo.gameState.gp || 0),
      'solo Blitz grants EXP');
    assert.equal(questCounter(ownerAfterSolo.gameState, 371), 1,
      'solo Blitz advances the Clear any MP Dungeon objective');
    assert.equal(questCounter(ownerAfterSolo.gameState, 313), 0,
      'solo Blitz does not advance the ordinary campaign-clear objective');
    // Gold comes from the completion drop table and is not guaranteed on
    // every roll; the gold-credit mechanism itself is covered by the unit
    // tests (roll splits gold out, grantCampaignDrop credits itemId 1).
    assert.ok(ownerAfterSolo.gold >= ownerBeforeSolo.gold, 'solo Blitz never removes gold');
    await delay(2100);
    const ownerBeforeSoloReplay = readAccount(owner.userId);
    const soloReplayClientId = sendBlitz(ownerConn, soloRequestId);
    const soloReplayNotice = gameProto.chat.ChatChannelMsg.decode(
      (await ownerConn.waitResponse(soloReplayClientId, 111, 'durable solo Blitz replay rejection')).body);
    assert.match(soloReplayNotice.encodeMsg, /já foi processado/,
      'the same request nonce is rejected after the short cooldown expires');
    assert.equal(attemptCount(readAccount(owner.userId).gameState),
      attemptCount(ownerBeforeSoloReplay.gameState), 'a replay after cooldown does not consume another attempt');
    assert.equal(inventoryCount(readAccount(owner.userId).gameState),
      inventoryCount(ownerBeforeSoloReplay.gameState), 'a replay after cooldown does not duplicate loot');

    // --- Scenario 2: duo, the other player has NOT clicked Pronto. ---
    const joinClientId = memberConn.send(5024, gameProto.room.RoomReqMsg,
      { roomId: room.roomId, roomType: 0, password: '' });
    const joinPacket = await memberConn.waitResponse(joinClientId, 14, 'member joins the Blitz room');
    assert.equal(gameProto.room.RoomEnterMsg.decode(joinPacket.body).result, 1,
      'the member can join the Hall room');
    const joinRosterPacket = await memberConn.waitResponse(joinClientId, 120, 'duo room roster');
    const joinRoster = gameProto.room.RoomPlayerListMsg.decode(joinRosterPacket.body).roomPlayer;
    assert.equal(joinRoster.length, 2, 'the duo room roster has both members');
    // Regression (room rendered empty after the Blitz commit): every roster
    // entry was built with currentRoomIndex 0, so the client stacked both
    // members on platform 0 and the room showed no models or free slots.
    // Each member must occupy a distinct platform slot.
    assert.deepEqual(
      joinRoster.map((entry) => Number(entry.currentRoomIndex)).sort((a, b) => a - b),
      [0, 1],
      'each room member occupies a distinct platform slot (currentRoomIndex)');
    assert.equal(joinRoster.find((entry) => Number(entry.playerId) === Number(owner.userId)).currentRoomIndex, 0,
      'the owner stays on platform 0');
    // Regression (room showed a blank dungeon name/photo and no member
    // models for the JOINER): joining (5024) only sent RoomEnterMsg (14)
    // + the roster (120), never the RoomMsg (12) that carries the room's
    // campaignId/name. The client turns RoomMsg into the dungeon name/photo
    // (mapName/campaignId) and uses it to initialise the room panel
    // (_roomInfo); without it the panel stays blank and the roster update
    // is dropped, so the joiner sees an empty room. The joiner must get
    // the same RoomMsg the creator gets.
    const joinerRoomMsgs = received.filter((packet) => packet.code === 12
      && packet.userId === member.userId);
    assert.ok(joinerRoomMsgs.length >= 1,
      'the joiner receives a RoomMsg(12) with the room campaignId/name');
    const joinerRoom = gameProto.room.RoomMsg.decode(joinerRoomMsgs[0].body);
    assert.equal(joinerRoom.campaignId, 9000,
      'the joiner RoomMsg carries the dungeon campaignId');
    assert.ok(String(joinerRoom.name || '').length > 0,
      'the joiner RoomMsg carries a non-blank dungeon name');
    const ownerBeforeBlocked = readAccount(owner.userId);
    const blockedClientId = sendBlitz(ownerConn, 11005);
    const blockedNotice = gameProto.chat.ChatChannelMsg.decode(
      (await ownerConn.waitResponse(blockedClientId, 111, 'blocked Blitz notice')).body);
    assert.match(blockedNotice.encodeMsg, /Pronto/, 'Blitz is locked until the other player clicks Pronto');
    const ownerAfterBlocked = readAccount(owner.userId);
    assert.equal(attemptCount(ownerAfterBlocked.gameState),
      attemptCount(ownerBeforeBlocked.gameState), 'a blocked Blitz consumes no attempt');
    assert.equal(inventoryCount(ownerAfterBlocked.gameState),
      inventoryCount(ownerBeforeBlocked.gameState), 'a blocked Blitz delivers nothing');

    // --- Scenario 3: duo, the other player clicked Pronto. Both receive. ---
    const ownerReadyClientId = ownerConn.send(5036, gameProto.room.RoomReqMsg,
      { roomId: room.roomId, state: 1, isGet: false });
    await ownerConn.waitResponse(ownerReadyClientId, 24, 'owner selects reward attempt');
    const readyClientId = memberConn.send(5036, gameProto.room.RoomReqMsg,
      { roomId: room.roomId, state: 1, isGet: false });
    const readyPacket = await memberConn.waitResponse(readyClientId, 24, 'member ready state');
    const readyStates = gameProto.room.PlayerReadyRspMsg.decode(readyPacket.body).readyState;
    assert.ok(readyStates.some((entry) => Number(entry.playerId) === Number(member.userId)
      && Number(entry.readyState) === 1), 'the member is marked ready');
    const ownerBeforeNonOwnerBlitz = readAccount(owner.userId);
    const memberBeforeNonOwnerBlitz = readAccount(member.userId);
    const nonOwnerBlitzClientId = sendBlitz(memberConn, 11002);
    const nonOwnerBlitzNotice = gameProto.chat.ChatChannelMsg.decode(
      (await memberConn.waitResponse(nonOwnerBlitzClientId, 111, 'non-owner Blitz rejection')).body);
    assert.match(nonOwnerBlitzNotice.encodeMsg, /Somente o líder/,
      'a ready room member cannot start Blitz when they are not the owner');
    assert.equal(attemptCount(readAccount(owner.userId).gameState),
      attemptCount(ownerBeforeNonOwnerBlitz.gameState), 'a non-owner request consumes no owner attempt');
    assert.equal(attemptCount(readAccount(member.userId).gameState),
      attemptCount(memberBeforeNonOwnerBlitz.gameState), 'a non-owner request consumes no member attempt');

    const ownerBeforeDuo = readAccount(owner.userId);
    const memberBeforeDuo = readAccount(member.userId);
    const duoRequestId = 11003;
    const duoClientId = sendBlitz(ownerConn, duoRequestId);
    await ownerConn.waitResponse(duoClientId, 111, 'duo Blitz result notice');
    await waitFor(() => {
      const state = readAccount(member.userId);
      return (state.gameState.completedCampaignIds || []).includes(9000);
    }, child, diagnostics, 'duo Blitz mission completion for the member');
    const ownerAfterDuo = readAccount(owner.userId);
    const memberAfterDuo = readAccount(member.userId);
    await delay(2100);
    const duplicateBlitzClientId = sendBlitz(ownerConn, duoRequestId);
    const duplicateBlitzNotice = gameProto.chat.ChatChannelMsg.decode(
      (await ownerConn.waitResponse(duplicateBlitzClientId, 111, 'duplicate Blitz rejection')).body);
    assert.match(duplicateBlitzNotice.encodeMsg, /já foi processado/,
      'a replay of the same room Blitz is rejected after the cooldown');
    const ownerAfterDuplicate = readAccount(owner.userId);
    const memberAfterDuplicate = readAccount(member.userId);
    assert.equal(attemptCount(ownerAfterDuplicate.gameState), attemptCount(ownerAfterDuo.gameState),
      'duplicate Blitz does not consume a second owner attempt');
    assert.equal(attemptCount(memberAfterDuplicate.gameState), attemptCount(memberAfterDuo.gameState),
      'duplicate Blitz does not consume a second member attempt');
    assert.equal(inventoryCount(ownerAfterDuplicate.gameState), inventoryCount(ownerAfterDuo.gameState),
      'duplicate Blitz does not duplicate owner rewards');
    assert.equal(inventoryCount(memberAfterDuplicate.gameState), inventoryCount(memberAfterDuo.gameState),
      'duplicate Blitz does not duplicate member rewards');
    assert.ok((memberAfterDuo.gameState.completedCampaignIds || []).includes(9000),
      'the ready member also completes the mission');
    assert.equal(attemptCount(ownerAfterDuo.gameState),
      attemptCount(ownerBeforeDuo.gameState) - 1, 'duo Blitz consumes 1 attempt for the owner');
    assert.equal(attemptCount(memberAfterDuo.gameState),
      attemptCount(memberBeforeDuo.gameState) - 1, 'duo Blitz consumes 1 attempt for the member');
    assert.ok(inventoryCount(ownerAfterDuo.gameState) > inventoryCount(ownerBeforeDuo.gameState),
      'the owner receives loot in the duo Blitz');
    assert.ok(inventoryCount(memberAfterDuo.gameState) > inventoryCount(memberBeforeDuo.gameState),
      'the member receives loot in the duo Blitz');
    assert.ok(Number(memberAfterDuo.gameState.gp || 0) > Number(memberBeforeDuo.gameState.gp || 0),
      'the member receives EXP in the duo Blitz');

    // --- Scenario 4: the owner opts out of consuming a daily attempt.
    // Normal loot, EXP and mission progress still apply to every member. ---
    await delay(2100);
    const noAttemptOwnerReadyClientId = ownerConn.send(5036, gameProto.room.RoomReqMsg,
      { roomId: room.roomId, state: 1, isGet: false });
    await ownerConn.waitResponse(noAttemptOwnerReadyClientId, 24, 'owner remains opted in on the room roster');
    const memberReadyAgainClientId = memberConn.send(5036, gameProto.room.RoomReqMsg,
      { roomId: room.roomId, state: 1, isGet: false });
    await memberConn.waitResponse(memberReadyAgainClientId, 24, 'member selects daily attempt again');
    const ownerBeforeNoGain = readAccount(owner.userId);
    const memberBeforeNoGain = readAccount(member.userId);
    const blitzNoGainRequestId = 11004;
    const blitzNoGainClientId = sendBlitz(ownerConn, blitzNoGainRequestId, true);
    const noGainNoticePacket = await ownerConn.waitResponse(blitzNoGainClientId, 111, 'attempt opt-out Blitz notice');
    const noGainNotice = gameProto.chat.ChatChannelMsg.decode(noGainNoticePacket.body);
    assert.match(noGainNotice.encodeMsg, /tentativa diária não foi consumida/,
      'the opt-out notice says the owner kept the daily attempt');
    assert.match(noGainNotice.encodeMsg, /EXP/,
      'opting out of the attempt does not suppress experience');
    await waitFor(() => {
      const state = readAccount(member.userId);
      return inventoryCount(state.gameState) > inventoryCount(memberBeforeNoGain.gameState)
        && inventoryCount(readAccount(owner.userId).gameState) > inventoryCount(ownerBeforeNoGain.gameState);
    }, child, diagnostics, 'normal loot for both participants when the owner opts out of the attempt');
    const ownerAfterNoGain = readAccount(owner.userId);
    const memberAfterNoGain = readAccount(member.userId);
    assert.equal(attemptCount(ownerAfterNoGain.gameState),
      attemptCount(ownerBeforeNoGain.gameState), 'opting out consumes no attempt for the owner');
    assert.ok(inventoryCount(ownerAfterNoGain.gameState) > inventoryCount(ownerBeforeNoGain.gameState),
      'the owner still receives ordinary loot when preserving the attempt');
    assert.ok(Number(ownerAfterNoGain.gameState.gp || 0) > Number(ownerBeforeNoGain.gameState.gp || 0),
      'the owner still receives EXP when preserving the attempt');
    assert.equal(questCounter(ownerAfterNoGain.gameState, 371),
      questCounter(ownerBeforeNoGain.gameState, 371),
      'the already-completed MP dungeon mission remains complete when preserving the attempt');
    assert.equal(questCounter(ownerAfterNoGain.gameState, 313),
      questCounter(ownerBeforeNoGain.gameState, 313),
      'the attempt opt-out does not increment ordinary campaign missions');
    assert.equal(attemptCount(memberAfterNoGain.gameState),
      attemptCount(memberBeforeNoGain.gameState) - 1, 'the member still consumes 1 attempt');
    assert.ok(inventoryCount(memberAfterNoGain.gameState) > inventoryCount(memberBeforeNoGain.gameState),
      'the member still receives loot while the owner opted out');
    assert.ok(Number(memberAfterNoGain.gameState.gp || 0) > Number(memberBeforeNoGain.gameState.gp || 0),
      'the member still receives EXP while the owner opted out');

    // --- Scenario 5: the existing normal-entry opt-out still works.
    // paraBool1 (isNoGet) prevents consuming a daily attempt on clear. ---
    const ownerBeforeEntry = readAccount(owner.userId);
    const enterClientId = ownerConn.send(5039, gameProto.campaign.CampaignReqMsg,
      { paraBool1: true, paraInt2: 9000 });
    const enteredPacket = await ownerConn.waitResponse(enterClientId, 125,
      'attempt opt-out dungeon entry scene');
    assert.equal(gameProto.room.RoomCreatedMsg.decode(enteredPacket.body).room.campaignId, 2091,
      'the owner enters the Hall map with the attempt opt-out flag');
    await ownerConn.waitResponse(enterClientId, 21, 'no-gains dungeon player entry');
    const ownerAfterEntry = readAccount(owner.userId);
    assert.equal(attemptCount(ownerAfterEntry.gameState),
      attemptCount(ownerBeforeEntry.gameState),
      'entering with the attempt opt-out consumes no attempt');
    after = new DatabaseSync(databasePath, { readOnly: true });
    const readEvents = () => after.prepare('SELECT name, details_json FROM events').all()
      .map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
    await waitFor(() => readEvents().some((event) => event.name === 'hall-of-heroes-reward-attempt-selected'
      && Number(event.details.campaignId) === 9000 && event.details.selected === false),
    child, diagnostics, 'attempt opt-out reward-attempt event');
    const events = readEvents();
    assert.ok(events.some((event) => event.name === 'hall-of-heroes-reward-attempt-selected'
      && Number(event.details.campaignId) === 9000 && event.details.selected === false),
    'the existing reward-attempt event records the opt-out entry (selected=false)');
    assert.ok(events.some((event) => event.name === 'room-campaign-blitz-completed'
      && Number(event.details.campaignId) === 9000),
    'the Blitz completions are recorded as events');
    after.close();
    after = null;
    assert.deepEqual(packetErrors, [], 'all encrypted response packets decode cleanly');
  } finally {
    if (ownerSocket && ownerSocket.readyState < WebSocket.CLOSING) ownerSocket.close();
    if (memberSocket && memberSocket.readyState < WebSocket.CLOSING) memberSocket.close();
    if (after) after.close();
    if (child.exitCode === null) child.kill();
    if (!child.closed) await new Promise((resolve) => child.once('close', resolve));
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
