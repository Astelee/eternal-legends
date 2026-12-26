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

test('friend recommendation batch adds each selected same-realm character', { timeout: 30000 }, async (t) => {
  const tempRoot = createTestWorkspace(t, 'friend-batch-add');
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
    const senderLogin = await registerAndLogin(baseUrl, `batchsender${now}`);
    const recipientLogin = await registerAndLogin(baseUrl, `batchrecipient${now}`);
    const sender = (await senderLogin.json()).account;
    const recipient = (await recipientLogin.json()).account;
    const db = new DatabaseSync(databasePath);
    for (const [account, nickName] of [[sender, 'BatchSender'], [recipient, 'BatchRecipient']]) {
      db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 20,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        nickName, JSON.stringify({ tutorialCompletedAt: Date.now() }), Number(account.userId),
      );
    }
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
        packets.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      });
      let txKey = DEFAULT_KEY.slice();
      let clientId = 100;
      const send = (code, type, payload) => {
        const id = clientId++;
        socket.send(encodePacket(code, id, Buffer.from(type.encode(payload).finish()), txKey));
        return id;
      };
      const loginId = send(20001, gameProto.player.LoginReqMsg, {
        playerId: account.userId, ekeys: DEFAULT_KEY,
      });
      txKey = DEFAULT_KEY.slice();
      await waitFor(() => packets.some((packet) => packet.code === 3 && packet.clientId === loginId),
        child, output, 'character login');
      return { packets, send };
    };

    const senderClient = await openClient(sender);
    const recipientClient = await openClient(recipient);
    const batchId = senderClient.send(15024, gameProto.friend.BatchFriendRelationMsg, {
      relation: 1,
      otherId: [Number(recipient.userId), Number(recipient.userId)],
    });
    await waitFor(() => senderClient.packets.some((packet) => packet.clientId === batchId && packet.code === 78)
      && recipientClient.packets.some((packet) => packet.code === 84)
      && recipientClient.packets.some((packet) => packet.code === 4712),
    child, output, 'batch invitation and native replies');

    const response = gameProto.simple.FriendInfoMsg.decode(
      senderClient.packets.find((packet) => packet.clientId === batchId && packet.code === 78).body,
    );
    assert.equal(Number(response.userId), Number(recipient.userId));
    assert.equal(response.result, false, 'the invitation remains pending until accepted');
    assert.equal(senderClient.packets.filter((packet) => packet.clientId === batchId && packet.code === 78).length, 1,
      'duplicate selected IDs produce one native response');
    const request = gameProto.friend.FriendRelationMsg.decode(
      recipientClient.packets.find((packet) => packet.code === 84).body,
    );
    assert.equal(Number(request.otherId), Number(sender.userId));
    assert.equal(Number(request.relation), 3);
    const inbox = gameProto.friend.FriendAddMsgList.decode(
      recipientClient.packets.find((packet) => packet.code === 4712).body,
    );
    assert.equal(inbox.list.filter((entry) => Number(entry.userId) === Number(sender.userId)).length, 1);
    assert.equal(senderClient.packets.some((packet) => packet.code === 79), false);
  } finally {
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
