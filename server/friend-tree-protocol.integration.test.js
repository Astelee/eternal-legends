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
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Friend Tree request returns self and saved local friends, excluding strangers', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-friend-tree-'));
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
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  let socket;
  const received = [];
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const accounts = [];
    for (const name of ['owner', 'friend', 'stranger']) {
      const response = await registerAndLogin(gameBase, `ft${name}${Date.now()}${accounts.length}`);
      assert.equal(response.status, 200);
      accounts.push((await response.json()).account);
    }
    const [owner, friend, stranger] = accounts.map((account) => Number(account.userId));
    const db = new DatabaseSync(databasePath);
    for (const [account, nickName, friends] of [
      [owner, 'TreeOwner', [friend]],
      [friend, 'TreeFriend', [owner]],
      [stranger, 'TreeStranger', []],
    ]) {
      db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 12,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        nickName,
        JSON.stringify({ tutorialCompletedAt: Date.now(), socialFriends: friends.map((userId) => ({ userId, groupId: 2 })) }),
        account,
      );
    }
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = Buffer.from(messageType.encode(payload).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: owner, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated game session');

    send(8219, gameProto.farm.FriendTreeReq, {
      friendId: [owner, friend, stranger, 999999],
    }, 52);
    await waitFor(() => received.some((packet) => packet.code === 4146 && packet.clientId === 52),
      child, diagnostics, 'native FriendTreeRsp');
    const response = gameProto.farm.FriendTreeRsp.decode(
      received.find((packet) => packet.code === 4146 && packet.clientId === 52).body,
    );
    assert.deepEqual(response.treeInfo.map((entry) => Number(entry.userId)), [owner, friend]);
    assert.equal(response.treeInfo[0].canWater, true);
    assert.equal(response.treeInfo[1].canWater, true);
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
