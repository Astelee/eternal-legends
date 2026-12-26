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
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('nickname-check packet resolves only existing local characters', { timeout: 30000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-nickname-check-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const base = `http://127.0.0.1:${gamePort}`;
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
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, 'isolated game server health');

    const senderLogin = await registerAndLogin(base, `nickname-sender-${Date.now()}`);
    assert.equal(senderLogin.status, 200);
    const { account: sender } = await senderLogin.json();
    const receiverLogin = await registerAndLogin(base, `nickname-target-${Date.now()}`);
    assert.equal(receiverLogin.status, 200);
    const { account: receiver } = await receiverLogin.json();

    const databasePath = path.join(dataDir, 'game.sqlite');
    const setupDb = new DatabaseSync(databasePath);
    const senderState = { tutorialCompletedAt: Date.now() };
    const receiverState = { tutorialCompletedAt: Date.now() };
    try {
      const update = setupDb.prepare(`UPDATE accounts SET nick_name = ?, has_character = 1,
        grade = 20, sex = 1, job = 1, game_state = ? WHERE user_id = ?`);
      update.run('LookupSender', JSON.stringify(senderState), sender.userId);
      update.run('LookupTarget', JSON.stringify(receiverState), receiver.userId);
    } finally {
      setupDb.close();
    }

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
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = Buffer.from(messageType.encode(payload).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg,
      { playerId: sender.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, 'game login');
    await new Promise((resolve) => setTimeout(resolve, 350));

    const readCharacterState = () => {
      const readDb = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return readDb.prepare(`SELECT user_id, nick_name, game_state, grade, has_character
          FROM accounts WHERE user_id IN (?, ?) ORDER BY user_id`).all(sender.userId, receiver.userId)
          .map((row) => ({
            id: Number(row.user_id),
            nickName: row.nick_name,
            gameState: row.game_state,
            grade: Number(row.grade),
            hasCharacter: Number(row.has_character),
          }));
      } finally {
        readDb.close();
      }
    };
    const stateBeforeLookups = readCharacterState();

    const responseFor = async (clientId, nickName, label) => {
      send(8223, gameProto.player.CheckNickMsg, { nickName }, clientId);
      await waitFor(() => received.some((packet) => packet.code === 4148
        && packet.clientId === clientId), child, label);
      const packet = received.find((entry) => entry.code === 4148
        && entry.clientId === clientId);
      return gameProto.player.CheckNickMsg.decode(packet.body);
    };

    const found = await responseFor(71, 'lookupTarget', 'case-insensitive recipient lookup');
    assert.equal(found.nickName, 'LookupTarget');
    assert.equal(found.playerId, receiver.userId);

    const missing = await responseFor(72, 'NoSuchLocalCharacter', 'missing recipient lookup');
    assert.equal(missing.nickName, 'NoSuchLocalCharacter');
    assert.equal(missing.playerId, -1);

    const self = await responseFor(73, 'LOOKUPSENDER', 'self recipient lookup');
    assert.equal(self.nickName, 'LookupSender');
    assert.equal(self.playerId, sender.userId);

    assert.deepEqual(packetErrors, [], output);
    assert.deepEqual(readCharacterState(), stateBeforeLookups,
      'nickname lookups do not mutate sender or recipient state');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
