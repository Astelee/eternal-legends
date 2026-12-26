'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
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
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, output, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${output()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('campaign room lookup finds active same-realm rooms for another character', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-room-find');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outputText = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { outputText += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { outputText += chunk; });
  const output = () => outputText;
  const sockets = [];

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, output, 'isolated server health');
    const now = Date.now();
    const loginResults = await Promise.all([
      registerAndLogin(baseUrl, `roomfindowner${now}`),
      registerAndLogin(baseUrl, `roomfindvisitor${now}`),
    ]);
    const accounts = await Promise.all(loginResults.map(async (response) => {
      assert.equal(response.status, 200);
      return (await response.json()).account;
    }));
    const db = new DatabaseSync(databasePath);
    accounts.forEach((account, index) => {
      db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        index === 0 ? 'RoomFindOwner' : 'RoomFindVisitor',
        JSON.stringify({ tutorialCompletedAt: Date.now(), weary: 120 }), Number(account.userId),
      );
    });
    db.close();

    const openClient = async (account) => {
      const packets = [];
      const rxKey = DEFAULT_KEY.slice();
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
      sockets.push(socket);
      socket.binaryType = 'arraybuffer';
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      socket.addEventListener('message', (event) => {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        packets.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      });
      let txKey = DEFAULT_KEY.slice();
      let nextClientId = 100;
      const send = (code, type, payload) => {
        const clientId = nextClientId++;
        socket.send(encodePacket(code, clientId, Buffer.from(type.encode(payload).finish()), txKey));
        return clientId;
      };
      const loginId = send(20001, gameProto.player.LoginReqMsg, {
        playerId: account.userId, ekeys: DEFAULT_KEY,
      });
      txKey = DEFAULT_KEY.slice();
      await waitFor(() => packets.some((packet) => packet.code === 3 && packet.clientId === loginId),
        child, output, 'character login');
      return { packets, send };
    };

    const [owner, visitor] = await Promise.all(accounts.map(openClient));
    const missingRoomId = visitor.send(8465, gameProto.room.RoomReqMsg, {
      roomId: 987654, roomType: 0,
    });
    await waitFor(() => visitor.packets.some((packet) => packet.clientId === missingRoomId && packet.code === 4370)
      && visitor.packets.some((packet) => packet.clientId === missingRoomId && packet.code === 111),
    child, output, 'native no-match response and notice');
    const missingRoom = gameProto.room.RoomMsg.decode(
      visitor.packets.find((packet) => packet.clientId === missingRoomId && packet.code === 4370).body,
    );
    assert.equal(Number(missingRoom.roomId), 0);
    assert.equal(Number(missingRoom.roomType), 0);

    const createRoomId = owner.send(5023, gameProto.room.RoomReqMsg, {
      capacity: 1, roomType: 0, password: '', campaignId: 9001,
    });
    await waitFor(() => owner.packets.some((packet) => packet.clientId === createRoomId && packet.code === 12)
      && owner.packets.some((packet) => packet.clientId === createRoomId && packet.code === 120),
    child, output, 'native local room creation');
    const createdRoom = gameProto.room.RoomMsg.decode(
      owner.packets.find((packet) => packet.clientId === createRoomId && packet.code === 12).body,
    );

    const findRoomId = visitor.send(8465, gameProto.room.RoomReqMsg, {
      roomId: createdRoom.roomId, roomType: createdRoom.roomType,
    });
    await waitFor(() => visitor.packets.some((packet) => packet.clientId === findRoomId && packet.code === 4370),
      child, output, 'another character finds the active local room');
    const foundRoom = gameProto.room.RoomMsg.decode(
      visitor.packets.find((packet) => packet.clientId === findRoomId && packet.code === 4370).body,
    );
    assert.equal(Number(foundRoom.roomId), Number(createdRoom.roomId));
    assert.equal(Number(foundRoom.roomType), Number(createdRoom.roomType));
    assert.equal(Number(foundRoom.campaignId), 9001);
    assert.equal(foundRoom.name, 'Claristun');
  } finally {
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
