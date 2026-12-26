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

test('Guild Chamber entry syncs arrivals across same-realm guild members', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'guild-chamber-entry-sync');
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
    const logins = await Promise.all([
      registerAndLogin(baseUrl, `chamberowner${now}`),
      registerAndLogin(baseUrl, `chambermember${now}`),
    ]);
    const accounts = await Promise.all(logins.map(async (response) => {
      assert.equal(response.status, 200);
      return (await response.json()).account;
    }));
    const userIds = accounts.map((account) => Number(account.userId));
    const db = new DatabaseSync(databasePath);
    userIds.forEach((userId, index) => {
      db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        index === 0 ? 'ChamberOwner' : 'ChamberMember',
        JSON.stringify({ tutorialCompletedAt: Date.now(), weary: 120 }), userId,
      );
    });
    const guildInsert = db.prepare(`INSERT INTO local_guilds
      (name, creator_id, leader_id, level, created_at, updated_at)
      VALUES ('Chamber Test Guild', ?, ?, 1, ?, ?)`)
      .run(userIds[0], userIds[0], Date.now(), Date.now());
    const guildId = Number(guildInsert.lastInsertRowid);
    const insertMember = db.prepare(`INSERT INTO local_guild_members
      (guild_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`);
    insertMember.run(guildId, userIds[0], 0, Date.now());
    insertMember.run(guildId, userIds[1], 1, Date.now() + 1);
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
        packets.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      });
      let txKey = DEFAULT_KEY.slice();
      const loginId = 51;
      socket.send(encodePacket(20001, loginId,
        Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: account.userId, ekeys: DEFAULT_KEY }).finish()),
        txKey));
      txKey = DEFAULT_KEY.slice();
      await waitFor(() => packets.some((packet) => packet.code === 3 && packet.clientId === loginId),
        child, output, 'authenticated character session');
      return { packets, send: (code, clientId) => socket.send(encodePacket(code, clientId, Buffer.alloc(0), txKey)) };
    };

    const [owner, member] = await Promise.all(accounts.map(openClient));
    owner.send(8537, 60);
    await waitFor(() => [125, 21, 127].every((code) => owner.packets.some((packet) =>
      packet.clientId === 60 && packet.code === code)), child, output, 'owner enters Guild Chamber');
    const ownerRoom = gameProto.room.RoomCreatedMsg.decode(
      owner.packets.find((packet) => packet.clientId === 60 && packet.code === 125).body,
    );
    assert.equal(Number(ownerRoom.createdType), 3);
    assert.equal(Number(ownerRoom.room.campaignId), 7501);
    const ownerInitialRoom = gameProto.room.RoomEnterMsg.decode(
      owner.packets.find((packet) => packet.clientId === 60 && packet.code === 21).body,
    );
    assert.deepEqual(ownerInitialRoom.player.map((player) => Number(player.playerId)), [userIds[0]]);

    const ownerUpdateStart = owner.packets.length;
    member.send(8537, 61);
    await waitFor(() => [125, 21, 127].every((code) => member.packets.some((packet) =>
      packet.clientId === 61 && packet.code === code))
      && owner.packets.slice(ownerUpdateStart).some((packet) => packet.code === 21 && packet.clientId === 0),
    child, output, 'member enters and notifies the existing Chamber client');
    const memberRoom = gameProto.room.RoomCreatedMsg.decode(
      member.packets.find((packet) => packet.clientId === 61 && packet.code === 125).body,
    );
    assert.equal(Number(memberRoom.createdType), 3);
    assert.equal(Number(memberRoom.room.roomId), Number(ownerRoom.room.roomId));
    assert.deepEqual(memberRoom.room.roomPlayer.map((player) => Number(player.playerId)).sort(), [...userIds].sort());
    const memberRoomEnter = gameProto.room.RoomEnterMsg.decode(
      member.packets.find((packet) => packet.clientId === 61 && packet.code === 21).body,
    );
    assert.deepEqual(memberRoomEnter.player.map((player) => Number(player.playerId)).sort(), [...userIds].sort());
    const ownerArrival = gameProto.room.RoomEnterMsg.decode(
      owner.packets.slice(ownerUpdateStart).find((packet) => packet.code === 21 && packet.clientId === 0).body,
    );
    assert.equal(Number(ownerArrival.result), 1);
    assert.deepEqual(ownerArrival.player.map((player) => Number(player.playerId)), [userIds[1]]);
    assert.deepEqual(owner.packets.filter((packet) => packet.code === 125).length, 1,
      'the existing client stays in its current Chamber scene');
  } finally {
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
