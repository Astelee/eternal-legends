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

test('campaign room, world-map, Out City War, and unavailable guild actions are handled locally', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-room');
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
  let socket;
  let after;

  try {
    const healthDeadline = Date.now() + 12000;
    let healthy = false;
    while (!healthy && Date.now() < healthDeadline) {
      try { healthy = (await fetch(`${baseUrl}/health`)).ok; } catch {}
      if (!healthy) await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(healthy, true, `isolated server did not become healthy: ${diagnostics()}`);

    const login = await registerAndLogin(baseUrl, `campaign-room-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const roomFashionIds = [1090201, 1100201, 1110201, 1120201];
    const database = new DatabaseSync(databasePath);
    database.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'CampaignRoomProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(), weary: 120,
        armyPawns: [{ site: 1, templateId: 10101, count: 25 }],
        inventory: [...roomFashionIds.map((templateId, pos) => ({
          id: pos + 1, templateId, count: 1, bagType: 1, objectId: 0, pos,
        })), {
          id: roomFashionIds.length + 1, templateId: 208005, count: 2,
          bagType: 1, objectId: 0, pos: roomFashionIds.length,
        }],
        unlockedFashionIds: roomFashionIds,
        fashionAppearance: {
          wingAvata: 1090201, hatAvata: 1100201,
          armAvata: 1110201, clothAvata: 1120201,
        },
      }), account.userId,
    );
    database.close();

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
    let nextClientId = 1;
    const send = (code, proto, payload) => {
      const clientId = nextClientId++;
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const waitResponse = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId
        && packet.code === code), child, diagnostics, label);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };

    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    const loginPacket = await waitResponse(loginClientId, 3, 'gateway game login');
    const loggedInPlayer = gameProto.player.PlayerMsg.decode(loginPacket.body);
    assert.deepEqual([loggedInPlayer.campaignCount, loggedInPlayer.campaignMaxcount], [1, 1],
      'the server initializes the daily reward attempt as available');

    const listClientId = send(5026, gameProto.room.RoomReqMsg, { roomType: 0, nameKey: '0' });
    const listPacket = await waitResponse(listClientId, 13, 'campaign room list response');
    assert.deepEqual(gameProto.room.RoomListRspMsg.decode(listPacket.body).room, []);

    const searchClientId = send(8465, gameProto.room.RoomReqMsg, { roomId: 987654, roomType: 0 });
    const searchPacket = await waitResponse(searchClientId, 4370, 'campaign room search response');
    assert.equal(gameProto.room.RoomMsg.decode(searchPacket.body).roomId, 0);
    await waitResponse(searchClientId, 111, 'no-local-room notice');

    const claristunCreateClientId = send(5023, gameProto.room.RoomReqMsg,
      { capacity: 1, roomType: 0, password: '', campaignId: 9001 });
    const claristunCreatedPacket = await waitResponse(claristunCreateClientId, 12,
      'selected Claristun solo room creation');
    const claristunRoom = gameProto.room.RoomMsg.decode(claristunCreatedPacket.body);
    assert.equal(claristunRoom.campaignId, 9001,
      'the highlighted Claristun campaign ID is carried in the create-room request');
    assert.equal(claristunRoom.name, 'Claristun');
    await waitResponse(claristunCreateClientId, 120, 'Claristun solo room roster');
    const refindRoomClientId = send(8465, gameProto.room.RoomReqMsg, {
      roomId: claristunRoom.roomId,
      roomType: claristunRoom.roomType,
    });
    const refoundRoom = gameProto.room.RoomMsg.decode(
      (await waitResponse(refindRoomClientId, 4370, 'find the active local campaign room')).body,
    );
    assert.equal(Number(refoundRoom.roomId), Number(claristunRoom.roomId));
    assert.equal(Number(refoundRoom.campaignId), 9001);
    const exitClaristunRoomClientId = send(5025, gameProto.room.RoomExitMsg, {});
    await waitResponse(exitClaristunRoomClientId, 15, 'Claristun lobby exit');

    const hallListClientId = send(5026, gameProto.room.RoomReqMsg,
      { roomType: 0, nameKey: '9000' });
    const hallListPacket = await waitResponse(hallListClientId, 13,
      'Hall of Heroes local room list');
    assert.deepEqual(gameProto.room.RoomListRspMsg.decode(hallListPacket.body).room, []);

    const createRoomClientId = send(5023, gameProto.room.RoomReqMsg,
      { capacity: 1, roomType: 0, password: '' });
    const createdRoomPacket = await waitResponse(createRoomClientId, 12,
      'solo Hall of Heroes room creation');
    const createdRoom = gameProto.room.RoomMsg.decode(createdRoomPacket.body);
    assert.ok(createdRoom.roomId > 0);
    assert.equal(createdRoom.campaignId, 9000,
      'room creation inherits the Hall dungeon selected by the preceding room-list request');
    assert.equal(createdRoom.capacity, 3,
      'PVE room capacity comes from the dungeon (Hall of Heroes seats 3)');
    assert.equal(createdRoom.count, 1);
    const createdRosterPacket = await waitResponse(createRoomClientId, 120,
      'solo room player roster');
    const createdRoster = gameProto.room.RoomPlayerListMsg.decode(createdRosterPacket.body);
    assert.equal(createdRoster.roomPlayer.length, 1);
    assert.equal(createdRoster.roomPlayer[0].playerId, account.userId);
    assert.equal(createdRoster.roomPlayer[0].wing, '/wing_angle_big01');
    assert.equal(createdRoster.roomPlayer[0].hat, '/fashion_hat_death01');
    assert.equal(createdRoster.roomPlayer[0].fashionArm, '/fashion_weapon_death01');
    assert.equal(createdRoster.roomPlayer[0].fashionCloth, '/fashion_cloth_death01');

    const ownerJoinClientId = send(5024, gameProto.room.RoomReqMsg, {
      roomId: createdRoom.roomId, roomType: 0, password: '',
    });
    const ownerJoinPacket = await waitResponse(ownerJoinClientId, 14,
      'solo room owner re-entry');
    const ownerJoin = gameProto.room.RoomEnterMsg.decode(ownerJoinPacket.body);
    assert.equal(ownerJoin.result, 1, 'the room owner can re-enter a local solo room');
    assert.deepEqual(ownerJoin.userIds.map(Number), [Number(account.userId)]);
    const ownerRosterPacket = await waitResponse(ownerJoinClientId, 120,
      'solo room owner re-entry roster');
    assert.equal(gameProto.room.RoomPlayerListMsg.decode(ownerRosterPacket.body).roomPlayer.length, 1);

    const populatedListClientId = send(5026, gameProto.room.RoomReqMsg,
      { roomType: 0, nameKey: '9000' });
    const populatedListPacket = await waitResponse(populatedListClientId, 13,
      'local solo room appears in campaign room list');
    const populatedRooms = gameProto.room.RoomListRspMsg.decode(populatedListPacket.body).room;
    assert.equal(populatedRooms.length, 1);
    assert.equal(populatedRooms[0].roomId, createdRoom.roomId);

    const editRoomClientId = send(5034, gameProto.room.RoomReqMsg,
      { roomId: createdRoom.roomId, dungeonId: 1, campaignId: 9000 });
    const editRoomPacket = await waitResponse(editRoomClientId, 32,
      'solo room dungeon selection');
    assert.equal(gameProto.room.EditRoomRspMsg.decode(editRoomPacket.body).startCampaignId, 9000);

    const readyClientId = send(5036, gameProto.room.RoomReqMsg,
      { roomId: createdRoom.roomId, state: 1, isGet: false });
    const readyPacket = await waitResponse(readyClientId, 24,
      'solo room ready state');
    const readyStates = gameProto.room.PlayerReadyRspMsg.decode(readyPacket.body).readyState;
    assert.equal(readyStates.length, 1);
    assert.equal(readyStates[0].playerId, account.userId);
    assert.equal(readyStates[0].readyState, 1);

    const roomStateClientId = send(5037, gameProto.room.RoomReqMsg,
      { roomId: createdRoom.roomId, state: 0 });
    const roomStatePacket = await waitResponse(roomStateClientId, 25,
      'solo room state');
    assert.equal(gameProto.room.RoomStateRspMsg.decode(roomStatePacket.body).roomState, 0);

    const startHallClientId = send(5039, gameProto.campaign.CampaignReqMsg,
      { paraInt2: 9000, paraBool1: false });
    const startedCampaignPacket = await waitResponse(startHallClientId, 125,
      'solo Nether Forest campaign scene');
    assert.equal(gameProto.room.RoomCreatedMsg.decode(startedCampaignPacket.body)
      .room.campaignId, 2091);
    const campaignRoomEnter = await waitResponse(startHallClientId, 21,
      'solo Nether Forest player entry');
    assert.equal(gameProto.room.RoomEnterMsg.decode(campaignRoomEnter.body).result, 1);
    const campaignNodeList = await waitResponse(startHallClientId, 127,
      'solo Nether Forest node list');
    const hallNodes = gameProto.campaign.CampaignNodeListMsg.decode(campaignNodeList.body).node;
    assert.ok(hallNodes.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(received.some((packet) => packet.clientId === startHallClientId && packet.code === 129), false,
      'Hall of Heroes does not auto-path; the player chooses a route manually');

    send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 2091, armyId: account.userId,
      routes: [{ x: 1309, y: 369 }], userId: [account.userId], serverName: 'Local Realm',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const vipChestClick = send(8692, gameProto.simple.PropertyMsg, { param1: 209109 });
    const vipPromptPacket = await waitResponse(vipChestClick, 5033, 'Hall VIP chest prompt');
    const vipPrompt = gameProto.campaign.CampaignConfirmMsg.decode(vipPromptPacket.body);
    assert.equal(Number(vipPrompt.mapId), 2091);
    assert.equal(Number(vipPrompt.nodeId), 209109);
    assert.equal(Number(vipPrompt.type), 16, 'the free VIP chest uses native auto-confirm');
    await waitResponse(vipChestClick, 115, 'Hall VIP chest bag update');
    await waitResponse(vipChestClick, 128, 'Hall VIP chest removal');

    send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 2091, armyId: account.userId,
      routes: [{ x: 1248, y: 1249 }], userId: [account.userId], serverName: 'Local Realm',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const mysteryChestClick = send(8692, gameProto.simple.PropertyMsg, { param1: 209106 });
    const mysteryPromptPacket = await waitResponse(mysteryChestClick, 5033,
      'Hall Mystery Box key prompt');
    const mysteryPrompt = gameProto.campaign.CampaignConfirmMsg.decode(mysteryPromptPacket.body);
    assert.equal(Number(mysteryPrompt.nodeId), 209106);
    assert.equal(Number(mysteryPrompt.itemTempId), 208005);
    assert.equal(Number(mysteryPrompt.type), 0);
    const mysteryPromptCount = received.filter((packet) => packet.code === 5033).length;
    send(8692, gameProto.simple.PropertyMsg, { param1: 209106 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.filter((packet) => packet.code === 5033).length, mysteryPromptCount,
      'repeated chest arrivals must not reopen the key confirmation while it is already pending');
    const claimMysteryClientId = send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 2091, paraInt2: 209106, paraBool1: true,
    });
    await waitResponse(claimMysteryClientId, 115, 'Hall Mystery Box reward and key update');
    await waitResponse(claimMysteryClientId, 128, 'Hall Mystery Box removal');
    await waitResponse(claimMysteryClientId, 127, 'Hall Mystery Box updated node list');
    const chestDb = new DatabaseSync(databasePath, { readOnly: true });
    const chestState = JSON.parse(chestDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    chestDb.close();
    assert.equal(chestState.inventory.find((item) => Number(item.templateId) === 208005).count, 1,
      'a Hall Mystery Box consumes one Skeleton Key only after acceptance');
    assert.equal(chestState.inventory.find((item) => Number(item.templateId) === 2129001).count, 6,
      'the VIP and Mystery Box guaranteed contents both reach the bag');

    const firstHallEncounter = hallNodes.find((node) => Number(node.nodeId) === 209102);
    assert.ok(firstHallEncounter, 'the first Hall encounter is present in the manually loaded node list');
    send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 2091, armyId: account.userId,
      routes: [{ x: Number(firstHallEncounter.fixX), y: Number(firstHallEncounter.fixY) }],
      userId: [account.userId], serverName: 'Local Realm',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const arriveHallNodeClientId = send(5125, gameProto.campaign.CampaignReqMsg,
      { paraInt1: 209102 });
    const hallBattlePreparePacket = await waitResponse(arriveHallNodeClientId, 157,
      'Hall encounter battle prepare');
    const hallBattlePrepare = gameProto.battle.BattlePrepareMsg.decode(hallBattlePreparePacket.body);
    assert.ok(hallBattlePrepare.battleId, 'the Hall encounter starts a battle with an ID');
    assert.ok(hallBattlePrepare.soldiers.some((soldier) => Number(soldier.side) === 2)
      || hallBattlePrepare.heros.some((hero) => Number(hero.side) === 2),
    'the encounter battle includes enemy actors');
    assert.equal(hallBattlePrepare.soldiers.some((soldier) => Number(soldier.side) === 1), false,
      'Hall of Heroes does not summon the character’s recruited troops');
    const loadHallBattleClientId = send(10007, gameProto.battle.LoadOverMsg,
      { battleId: hallBattlePrepare.battleId });
    await waitResponse(loadHallBattleClientId, 154, 'Hall battle assets load complete');
    await waitResponse(loadHallBattleClientId, 156, 'Hall battle starts after assets load');
    await waitResponse(loadHallBattleClientId, 153, 'Hall battle emits its first attack');

    const clearedListClientId = send(5026, gameProto.room.RoomReqMsg,
      { roomType: 0, nameKey: '9000' });
    const clearedListPacket = await waitResponse(clearedListClientId, 13,
      'started room removed from available rooms');
    assert.deepEqual(gameProto.room.RoomListRspMsg.decode(clearedListPacket.body).room, []);

    const beforeOutCityDb = new DatabaseSync(databasePath, { readOnly: true });
    const gameStateBeforeOutCity = beforeOutCityDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state;
    beforeOutCityDb.close();
    const outCityWarCodes = [9589, 9590, 9593, 9602, 9603, 9604, 9605, 9606,
      9607, 9608, 9679, 9680, 9681, 9683, 9684, 9685];
    const outCityNodesClientId = send(9592, null, null);
    const outCityNodesResponse = await waitResponse(outCityNodesClientId, 436,
      'native empty Out City War node list');
    assert.deepEqual(gameProto.army.OutCityAllInfoMsg.decode(outCityNodesResponse.body).allInfo, [],
      'the read-only node-list request completes with a native empty response on this local realm');
    for (const code of outCityWarCodes) {
      const clientId = send(code, null, null);
      const notice = await waitResponse(clientId, 111, `Out City War unavailable notice for ${code}`);
      assert.ok(notice.body.length > 0, `Out City War request ${code} receives a readable local-service notice`);
      assert.equal(socket.readyState, WebSocket.OPEN, `Out City War request ${code} keeps the session connected`);
    }

    const guildListResponses = [
      [8209, 4135, gameProto.consortia.ConsortiaInviteInfoListRspMsg, 'info'],
      [8210, 4136, gameProto.consortia.ConsortiaEventListRspMsg, 'eventInfo'],
      [8211, 4137, gameProto.consortia.ConsortiaDutyListRspMsg, 'dutyInfo'],
    ];
    for (const [requestCode, responseCode, schema, listField] of guildListResponses) {
      const clientId = send(requestCode, null, null);
      const response = await waitResponse(clientId, responseCode,
        `native empty consortium ${listField} response`);
      assert.deepEqual(schema.decode(response.body)[listField], [],
        `${requestCode} receives the expected native empty ${listField} list`);
      assert.equal(socket.readyState, WebSocket.OPEN,
        `consortium list request ${requestCode} keeps the session connected`);
    }

    const guildCodes = [8197, 8241, 8335, 8343, 8471, 8472, 8473, 8477, 8481,
      8541, 8542, 8545, 8546, 8547, 8550, 8577, 8578, 8579, 8593, 8699,
      8743, 8846, 8847];
    for (const code of guildCodes) {
      send(code, null, null);
      assert.equal(socket.readyState, WebSocket.OPEN, `Guild request ${code} keeps the session connected`);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));

    const stackHeadClientId = send(9599, gameProto.stackhead.StackHeadRequestMsg, { op: 1 });
    const stackHeadState = await waitResponse(stackHeadClientId, 306, 'Guild Battle schedule state');
    assert.ok(gameProto.stackhead.StackHeadStateMsg.decode(stackHeadState.body));
    const stackHeadFull = await waitResponse(stackHeadClientId, 307, 'Guild Battle panel bootstrap');
    assert.equal(gameProto.stackhead.StackHeadFullMsg.decode(stackHeadFull.body).op, 1);
    const stackHeadSelf = await waitResponse(stackHeadClientId, 311, 'Guild Battle player state');
    assert.ok(gameProto.stackhead.StackHeadSelfMsg.decode(stackHeadSelf.body));

    const stackHeadHeartbeatId = send(9599, gameProto.stackhead.StackHeadRequestMsg, { op: 2 });
    const stackHeadHeartbeat = await waitResponse(stackHeadHeartbeatId, 306, 'Guild Battle heartbeat status');
    assert.ok(Number(gameProto.stackhead.StackHeadStateMsg.decode(stackHeadHeartbeat.body).timestamp) > 0);
    assert.equal(socket.readyState, WebSocket.OPEN, 'Guild Battle heartbeat keeps the session connected');

    const stackHeadCloseId = send(9599, gameProto.stackhead.StackHeadRequestMsg, { op: 3 });
    const stackHeadClose = await waitResponse(stackHeadCloseId, 313, 'Guild Battle panel close result');
    const stackHeadCloseResult = gameProto.stackhead.StackHeadRespMsg.decode(stackHeadClose.body);
    assert.equal(stackHeadCloseResult.op, 3);
    assert.equal(stackHeadCloseResult.result, true);

    const crossGuildClientId = send(8779, gameProto.crossguild.CrossGuildRequestMsg, { op: 2 });
    const crossGuildMain = await waitResponse(crossGuildClientId, 516, 'Cross Guild Battle main panel');
    assert.equal(gameProto.crossguild.CrossGuildGroupBordInfoMsg.decode(crossGuildMain.body).state, 0);

    const worldMapRequests = [
      [5160, gameProto.worldmap.MapPhysicAttackMsg,
        { mapId: 1, posX: 10, posY: 10, nodeId: 1, sonNodeId: 0 }, 111],
      [5161, gameProto.player.PayTypeMsg, { payType: 0 }, 5161],
      [5179, gameProto.building.BuildingReqMsg,
        { position: 1, nodeId: 1, sonNodeId: 0 }, 5179],
    ];
    for (const [code, proto, payload, responseCode] of worldMapRequests) {
      const clientId = send(code, proto, payload);
      const response = await waitResponse(clientId, responseCode, `world-map response for ${code}`);
      assert.ok(response.body.length > 0, `World-map request ${code} receives its native response`);
      assert.equal(socket.readyState, WebSocket.OPEN, `World-map request ${code} keeps the session connected`);
    }

    after = new DatabaseSync(databasePath, { readOnly: true });
    const events = after.prepare('SELECT name, details_json FROM events').all()
      .map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
    assert.ok(events.some((event) => event.name === 'campaign-room-list-served'
      && Number(event.details.userId) === Number(account.userId)));
    assert.ok(events.some((event) => event.name === 'campaign-room-search-empty'
      && Number(event.details.requestedRoomId) === 987654));
    assert.ok(events.some((event) => event.name === 'campaign-room-created'
      && Number(event.details.campaignId) === 9000 && Number(event.details.capacity) === 3
      && event.details.solo === false),
    'the Hall of Heroes room records its dungeon capacity (3, not solo)');
    assert.ok(events.some((event) => event.name === 'campaign-room-created'
      && Number(event.details.campaignId) === 9001
      && Number(event.details.requestedCampaignId) === 9001),
    'the selected Claristun ID is recorded as the campaign requested by the client');
    assert.ok(events.some((event) => event.name === 'release-campaign-entered'
      && Number(event.details.campaignId) === 9000));
    assert.ok(events.some((event) => event.name === 'hall-of-heroes-reward-attempt-selected'
      && Number(event.details.campaignId) === 9000 && event.details.selected === true),
    'the room reward-attempt checkbox is carried into the solo Hall run');
    const ignoredOutCityWar = events.filter((event) => event.name === 'local-service-ignored'
      && event.details.service === 'out-city-war');
    assert.deepEqual(ignoredOutCityWar.map((event) => Number(event.details.code)).sort((a, b) => a - b),
      outCityWarCodes.slice().sort((a, b) => a - b));
    assert.ok(ignoredOutCityWar.every((event) => event.details.reason === 'shared-guild-war-service-unavailable'));
    const ignoredGuild = events.filter((event) => event.name === 'local-service-ignored'
      && event.details.service === 'guild-consortia');
    const nativeGuildCodes = [8209, 8210, 8211, 8545];
    assert.deepEqual(ignoredGuild.map((event) => Number(event.details.code)).sort((a, b) => a - b),
      [...guildCodes.filter((code) => !nativeGuildCodes.includes(code)),
        ...guildListResponses.map(([code]) => code).filter((code) => !nativeGuildCodes.includes(code))]
        .sort((a, b) => a - b));
    assert.ok(ignoredGuild.every((event) => event.details.reason === 'shared-guild-consortia-service-unavailable'));
    const ignoredWorldMap = events.filter((event) => event.name === 'local-service-ignored'
      && event.details.service === 'shared-world-map');
    assert.deepEqual(ignoredWorldMap.map((event) => Number(event.details.code)).sort((a, b) => a - b), [5160]);
    assert.ok(ignoredWorldMap.every((event) => event.details.reason === 'shared-world-map-service-unavailable'));
    const gameStateAfterOutCity = after.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    const {
      outerCityArmyPosition: ignoredPreviousPosition,
      wildsCastlePosition: ignoredPreviousWildsPosition,
      ...beforeOutCityStableState
    } = JSON.parse(gameStateBeforeOutCity);
    const {
      outerCityArmyPosition: returnedHomePosition,
      wildsCastlePosition: returnedWildsPosition,
      ...afterOutCityStableState
    } = JSON.parse(gameStateAfterOutCity);
    assert.deepEqual(afterOutCityStableState, beforeOutCityStableState,
      'the unavailable Out City War actions leave unrelated character state unchanged');
    assert.ok(returnedHomePosition && Number.isFinite(Number(returnedHomePosition.posX))
      && Number.isFinite(Number(returnedHomePosition.posY)),
    'the supported return-home action persists the local army home position');
    assert.ok(returnedWildsPosition && Number.isFinite(Number(returnedWildsPosition.posX))
      && Number.isFinite(Number(returnedWildsPosition.posY)),
    'the supported Wilds return action persists the local castle position');
    assert.ok(!events.some((event) => event.name === 'protocol-unhandled'
      && [5026, 8465, 5160, 5161, 5179, ...outCityWarCodes, ...guildCodes,
        ...guildListResponses.map(([code]) => code), ...nativeGuildCodes]
        .includes(Number(event.details.code))));
    after.close();
    after = null;
    assert.deepEqual(packetErrors, [], 'all encrypted local-service response packets decode cleanly');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (after) after.close();
    if (child.exitCode === null) child.kill();
    if (!child.closed) await new Promise((resolve) => child.once('close', resolve));
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
