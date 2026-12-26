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
const REALM_TOKEN = 'cross-room-protocol-test-shared-token';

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

async function waitFor(predicate, child, label, diagnostics, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`${label}: process exited: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('C_CROSS_ROOM_OP encrypted lobby operations reach the real coordinator', {
  timeout: 60000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-cross-room-protocol-'));
  const [gamePort, adminPort, remoteGamePort, remoteAdminPort, coordinatorPort] = await Promise.all([
    freePort(), freePort(), freePort(), freePort(), freePort(),
  ]);
  const realmConfigPath = path.join(dataDir, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    coordinator: { host: '127.0.0.1', port: coordinatorPort },
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite',
        baseUrl: `http://127.0.0.1:${gamePort}`, priority: 1 },
      { id: 'ragezone1', siteId: 2, name: 'RageZone1', siteName: 'RageZone1', databaseFile: 'remote.sqlite',
        baseUrl: `http://127.0.0.1:${remoteGamePort}`, priority: 2 },
    ],
    groups: [{ id: 'local-pair', realmIds: ['ragezone', 'ragezone1'] }],
  }));
  const coordinatorDbPath = path.join(dataDir, 'interrealm.sqlite');
  const spawnOptions = {
    cwd: path.resolve(__dirname, '..'),
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const coordinatorChild = spawn(process.execPath, [path.join(__dirname, 'interrealm-coordinator.js')], {
    ...spawnOptions,
    env: {
      ...process.env,
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_COORDINATOR_HOST: '127.0.0.1',
      WARTUNE_COORDINATOR_PORT: String(coordinatorPort),
      WARTUNE_COORDINATOR_DATA_FILE: coordinatorDbPath,
      WARTUNE_INTERREALM_SECRET: REALM_TOKEN,
    },
  });
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    ...spawnOptions,
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_REALM_MODE: 'multi',
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_COORDINATOR_URL: `http://127.0.0.1:${coordinatorPort}`,
      WARTUNE_INTERREALM_TOKEN: REALM_TOKEN,
    },
  });
  const remoteGameBase = `http://127.0.0.1:${remoteGamePort}`;
  const remoteChild = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    ...spawnOptions,
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'remote-logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(remoteGamePort),
      WARTUNE_ADMIN_PORT: String(remoteAdminPort),
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_REALM_MODE: 'multi',
      WARTUNE_REALM_ID: 'ragezone1',
      WARTUNE_COORDINATOR_URL: `http://127.0.0.1:${coordinatorPort}`,
      WARTUNE_INTERREALM_TOKEN: REALM_TOKEN,
    },
  });
  let coordinatorOutput = '';
  let output = '';
  let remoteOutput = '';
  for (const [processChild, sink] of [[coordinatorChild, 'coordinator'], [child, 'realm'], [remoteChild, 'remote realm']]) {
    processChild.stdout.setEncoding('utf8').on('data', (chunk) => {
      if (sink === 'coordinator') coordinatorOutput += chunk;
      else if (sink === 'remote realm') remoteOutput += chunk;
      else output += chunk;
    });
    processChild.stderr.setEncoding('utf8').on('data', (chunk) => {
      if (sink === 'coordinator') coordinatorOutput += chunk;
      else if (sink === 'remote realm') remoteOutput += chunk;
      else output += chunk;
    });
  }
  let socket;
  let remoteSocket;
  try {
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${coordinatorPort}/health`)).ok; } catch { return false; }
    }, coordinatorChild, 'isolated coordinator health', () => coordinatorOutput);
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, 'isolated realm health', () => output);
    await waitFor(async () => {
      try { return (await fetch(`${remoteGameBase}/health`)).ok; } catch { return false; }
    }, remoteChild, 'isolated remote realm health', () => remoteOutput);

    const login = await registerAndLogin(gameBase, `cross-room-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const received = [];
    const packetErrors = [];
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 1;
    const send = (code, type, payload = {}) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    const loginId = send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    txKey = DEFAULT_KEY.slice();
    await waitPacket(loginId, 3, 'game login');

    const remoteLogin = await registerAndLogin(remoteGameBase, `cross-room-remote-${Date.now()}`);
    assert.equal(remoteLogin.status, 200);
    const { account: remoteAccount } = await remoteLogin.json();
    remoteSocket = new WebSocket(`ws://127.0.0.1:${remoteGamePort}/ws/game`);
    remoteSocket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      remoteSocket.addEventListener('open', resolve, { once: true });
      remoteSocket.addEventListener('error', reject, { once: true });
    });
    const remoteReceived = [];
    const remotePacketErrors = [];
    const remoteRxKey = DEFAULT_KEY.slice();
    remoteSocket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), remoteRxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        remoteReceived.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { remotePacketErrors.push(error); }
    });
    let remoteTxKey = DEFAULT_KEY.slice();
    let remoteNextClientId = 1;
    const sendRemote = (code, type, payload = {}) => {
      const clientId = remoteNextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      remoteSocket.send(encodePacket(code, clientId, body, remoteTxKey));
      return clientId;
    };
    const waitRemotePacket = async (clientId, code, label) => {
      await waitFor(() => remoteReceived.some((packet) => packet.clientId === clientId && packet.code === code),
        remoteChild, label, () => `${remoteOutput}\nreceived: ${remoteReceived.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return remoteReceived.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    const remoteLoginId = sendRemote(20001, gameProto.player.LoginReqMsg,
      { playerId: remoteAccount.userId, ekeys: DEFAULT_KEY });
    remoteTxKey = DEFAULT_KEY.slice();
    await waitRemotePacket(remoteLoginId, 3, 'remote game login');

    const actorKey = `ragezone:${Number(account.userId)}`;
    const createId = send(9087, gameProto.room.CrossRoomReq, { op: 1, roomType: 1 });
    const created = gameProto.room.CrossRoomRsp.decode((await waitPacket(createId, 836,
      'cross-room create response')).body);
    const rosterPacket = await waitPacket(createId, 848, 'cross-room roster snapshot');
    const roster = gameProto.room.CrossRoomMsg.decode(rosterPacket.body);
    assert.equal(Number(created.op), 1);
    assert.equal(Number(created.ret), 1);
    assert.equal(Number(created.roomType), 1);
    assert.equal(created.armyKey, actorKey);
    assert.equal(Number(roster.roomType), 1);
    assert.equal(Number(roster.count), 1);
    assert.equal(roster.selfKey, actorKey);
    assert.equal(roster.roomPlayer[0].armyKey, actorKey);
    assert.equal(Number(roster.roomPlayer[0].playerState), 2);
    const roomId = String(roster.roomId);
    assert.ok(roomId);

    const soloStartId = send(9087, gameProto.room.CrossRoomReq, { op: 6, roomType: 1, roomId });
    const soloStartRejected = gameProto.room.CrossRoomRsp.decode((await waitPacket(soloStartId, 836,
      'solo room start response')).body);
    assert.equal(Number(soloStartRejected.ret), 2);
    const soloStartNotice = await waitPacket(soloStartId, 111, 'solo room start notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(soloStartNotice.body).encodeMsg,
      /at least two players must join/i);
    const soloRoomDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
    const soloRoomRow = soloRoomDb.prepare('SELECT state,room_json FROM cross_rooms WHERE room_id=?')
      .get(roomId);
    const soloRoom = JSON.parse(soloRoomRow.room_json);
    soloRoomDb.close();
    assert.equal(soloRoom.players.length, 1, 'a one-player start rejection does not mutate the lobby');
    assert.equal(soloRoomRow.state, 'waiting');

    let remotePresence = null;
    await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${coordinatorPort}/v1/cross-rooms/presence/lookup`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${REALM_TOKEN}`,
            'X-Wartune-Realm': 'ragezone',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ realmId: 'ragezone1', userId: Number(remoteAccount.userId) }),
        });
        remotePresence = await response.json();
        return response.ok && remotePresence.found;
      } catch { return false; }
    }, remoteChild, 'remote realm presence publication', () => remoteOutput);
    const remoteActorKey = `ragezone1:${Number(remoteAccount.userId)}`;
    assert.equal(remotePresence.profile.userId, Number(remoteAccount.userId));

    const inviteListId = send(9087, gameProto.room.CrossRoomReq, { op: 9, roomType: 1 });
    await waitPacket(inviteListId, 836, 'cross-realm invite list acknowledgement');
    const inviteList = gameProto.room.CrossRoomInviterListRes.decode(
      (await waitPacket(inviteListId, 838, 'cross-realm invitee list')).body,
    );
    assert.ok(inviteList.inviterList.some((entry) => entry.armyKey === remoteActorKey),
      'the online invite picker includes a player from the other configured realm');

    const inviteId = send(9087, gameProto.room.CrossRoomReq, {
      op: 2, roomType: 1, roomId, armyKey: remoteActorKey,
    });
    const inviteResult = gameProto.room.CrossRoomRsp.decode(
      (await waitPacket(inviteId, 836, 'cross-realm invite result')).body,
    );
    assert.equal(Number(inviteResult.ret), 1);
    await waitPacket(inviteId, 848, 'host roster after cross-realm invite');
    await waitFor(() => remoteReceived.some((packet) => packet.code === 841 && packet.clientId === 0),
      remoteChild, 'remote invitation push',
      () => `${remoteOutput}\nreceived: ${remoteReceived.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
    const invitePush = gameProto.room.CrossRoomInviteMsg.decode(
      remoteReceived.find((packet) => packet.code === 841 && packet.clientId === 0).body,
    );
    assert.equal(String(invitePush.roomId), roomId);

    const joinId = sendRemote(9087, gameProto.room.CrossRoomReq, {
      op: 8, roomType: 1, roomId,
    });
    const joinResult = gameProto.room.CrossRoomRsp.decode(
      (await waitRemotePacket(joinId, 836, 'cross-realm invited join result')).body,
    );
    assert.equal(Number(joinResult.ret), 1);
    const remoteRoster = gameProto.room.CrossRoomMsg.decode(
      (await waitRemotePacket(joinId, 848, 'remote member cross-room roster')).body,
    );
    assert.equal(Number(remoteRoster.count), 2);
    assert.ok(remoteRoster.roomPlayer.some((entry) => entry.armyKey === actorKey));
    await waitFor(() => received.some((packet) => packet.code === 848
      && Number(gameProto.room.CrossRoomMsg.decode(packet.body).count) === 2),
    child, 'host roster synchronization after remote join',
    () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);

    const snapshotId = send(9087, gameProto.room.CrossRoomReq, { op: 0, roomType: 1, roomId });
    const snapshotResult = gameProto.room.CrossRoomRsp.decode(
      (await waitPacket(snapshotId, 836, 'cross-realm room snapshot response')).body,
    );
    assert.equal(Number(snapshotResult.ret), 1);
    const snapshot = gameProto.room.CrossRoomMsg.decode(
      (await waitPacket(snapshotId, 848, 'cross-realm room snapshot')).body,
    );
    assert.equal(Number(snapshot.count), 2);
    assert.equal(Number(snapshot.roomReady), 1);

    const rewardToggleId = send(9087, gameProto.room.CrossRoomReq, {
      op: 11, roomType: 1, roomId,
    });
    const rewardEnabled = gameProto.room.CrossRoomMsg.decode((await waitPacket(rewardToggleId, 848,
      'shared reward-selection toggle')).body);
    assert.equal(Boolean(rewardEnabled.checkReward), true);

    const rewardDisableId = send(9087, gameProto.room.CrossRoomReq, {
      op: 12, roomType: 1, roomId,
    });
    const rewardDisabled = gameProto.room.CrossRoomMsg.decode((await waitPacket(rewardDisableId, 848,
      'shared reward-selection reset')).body);
    assert.equal(Boolean(rewardDisabled.checkReward), false);

    const unsupportedInviteId = send(9087, gameProto.room.CrossRoomReq, {
      op: 10, roomType: 1, roomId,
    });
    const unsupportedInvite = gameProto.room.CrossRoomRsp.decode((await waitPacket(unsupportedInviteId, 836,
      'unsupported room-wide invite response')).body);
    assert.equal(Number(unsupportedInvite.ret), 2);
    const unsupportedInviteNotice = gameProto.chat.ChatChannelMsg.decode(
      (await waitPacket(unsupportedInviteId, 111, 'unsupported room-wide invite notice')).body,
    );
    assert.match(unsupportedInviteNotice.encodeMsg, /room-wide invitation messages are not supported/i);

    const readyId = sendRemote(9087, gameProto.room.CrossRoomReq, { op: 4, roomType: 1, roomId });
    const readyRoster = gameProto.room.CrossRoomMsg.decode(
      (await waitRemotePacket(readyId, 848, 'remote member ready state')).body,
    );
    assert.equal(Number(readyRoster.roomReady), 2);
    const supportedLobbyStartId = send(9087, gameProto.room.CrossRoomReq,
      { op: 6, roomType: 1, roomId });
    const supportedLobbyStart = gameProto.room.CrossRoomRsp.decode(
      (await waitPacket(supportedLobbyStartId, 836, 'no-release-settlement start rejection')).body,
    );
    assert.equal(Number(supportedLobbyStart.ret), 2);
    const settlementNotice = gameProto.chat.ChatChannelMsg.decode(
      (await waitPacket(supportedLobbyStartId, 111, 'missing-round-settlement notice')).body,
    );
    assert.match(settlementNotice.encodeMsg, /round settlement is not configured/i);
    const readyRoomDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
    const readyRoomRow = readyRoomDb.prepare('SELECT state,room_json FROM cross_rooms WHERE room_id=?')
      .get(roomId);
    const readyRoom = JSON.parse(readyRoomRow.room_json);
    readyRoomDb.close();
    assert.equal(readyRoom.players.length, 2);
    assert.equal(readyRoomRow.state, 'waiting', 'an unavailable round never starts or consumes the room');

    const cancelReadyId = sendRemote(9087, gameProto.room.CrossRoomReq, { op: 5, roomType: 1, roomId });
    const canceledReadyRoster = gameProto.room.CrossRoomMsg.decode(
      (await waitRemotePacket(cancelReadyId, 848, 'remote member cancel-ready state')).body,
    );
    assert.equal(Number(canceledReadyRoster.roomReady), 1);

    const kickId = send(9087, gameProto.room.CrossRoomReq, {
      op: 3, roomType: 1, roomId, armyKey: remoteActorKey,
    });
    const kicked = gameProto.room.CrossRoomRsp.decode(
      (await waitPacket(kickId, 836, 'cross-realm guest kick result')).body,
    );
    assert.equal(Number(kicked.ret), 1);
    await waitFor(() => remoteReceived.some((packet) => packet.code === 837),
      remoteChild, 'cross-realm guest kick notification',
      () => `${remoteOutput}\nreceived: ${remoteReceived.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
    await waitFor(() => received.some((packet) => packet.code === 848
      && Number(gameProto.room.CrossRoomMsg.decode(packet.body).count) === 1),
    child, 'host roster synchronization after remote kick',
    () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);

    const leaveId = send(9087, gameProto.room.CrossRoomReq, { op: 7, roomType: 1, roomId });
    const left = gameProto.room.CrossRoomRsp.decode((await waitPacket(leaveId, 836,
      'leader leave response')).body);
    assert.equal(Number(left.ret), 1);
    const coordinatorDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
    const remaining = Number(coordinatorDb.prepare('SELECT COUNT(*) AS count FROM cross_rooms').get().count);
    coordinatorDb.close();
    assert.equal(remaining, 0, 'leaving the last player removes the coordinator lobby');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.equal(remoteSocket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
    assert.deepEqual(remotePacketErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (remoteSocket && remoteSocket.readyState < WebSocket.CLOSING) remoteSocket.close();
    for (const processChild of [child, remoteChild, coordinatorChild]) {
      if (processChild.exitCode !== null || processChild.signalCode !== null) continue;
      processChild.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (processChild.exitCode === null) processChild.kill('SIGKILL');
        }, 2500);
        timer.unref();
        processChild.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});
