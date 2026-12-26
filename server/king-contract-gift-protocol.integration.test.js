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

test('King Contract gift charges a reciprocal local friend and refreshes both profiles', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'king-contract-gift');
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
      registerAndLogin(baseUrl, `kingbuyer${now}`),
      registerAndLogin(baseUrl, `kingfriend${now}`),
      registerAndLogin(baseUrl, `kingstranger${now}`),
    ]);
    const accounts = await Promise.all(logins.map(async (response) => {
      assert.equal(response.status, 200);
      return (await response.json()).account;
    }));
    const userIds = accounts.map((account) => Number(account.userId));
    const db = new DatabaseSync(databasePath);
    accounts.forEach((account, index) => {
      const socialFriends = index < 2
        ? [{ userId: userIds[index === 0 ? 1 : 0], groupId: 1 }] : [];
      db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
        job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
        ['KingBuyer', 'KingFriend', 'KingStranger'][index],
        JSON.stringify({
          tutorialCompletedAt: Date.now(), weary: 120,
          balens: index === 0 ? 50 : 0, point: index === 0 ? 50 : 0,
          socialFriends,
        }), Number(account.userId),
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
        packets.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      });
      let txKey = DEFAULT_KEY.slice();
      socket.send(encodePacket(20001, 51,
        Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: account.userId, ekeys: DEFAULT_KEY }).finish()),
        txKey));
      txKey = DEFAULT_KEY.slice();
      await waitFor(() => packets.some((packet) => packet.code === 3 && packet.clientId === 51),
        child, output, 'authenticated character session');
      return { packets, send: (code, clientId, payload) => socket.send(encodePacket(code, clientId,
        Buffer.from(gameProto.player.KingContractBuyMsg.encode(payload).finish()), txKey)) };
    };
    const [buyer, friend, stranger] = await Promise.all(accounts.map(openClient));

    const initialRequestStart = friend.packets.length;
    buyer.send(8543, 60, {
      ids: [7], use: false, friendId: userIds[1], friendname: accounts[1].nickName,
    });
    await waitFor(() => buyer.packets.some((packet) => packet.code === 3 && packet.clientId === 60)
      && buyer.packets.some((packet) => packet.code === 4434 && packet.clientId === 60)
      && friend.packets.slice(initialRequestStart).some((packet) => packet.code === 4434 && packet.clientId === 0),
    child, output, 'buyer debit and recipient contract refresh');
    const recipientRefresh = gameProto.player.KingContractMsg.decode(
      friend.packets.slice(initialRequestStart).find((packet) => packet.code === 4434 && packet.clientId === 0).body,
    );
    assert.ok(recipientRefresh.kingContractInfos.some((entry) => Number(entry.contractId) === 7),
      'the online friend receives their updated King Contract snapshot');
    const buyerPlayer = gameProto.player.PlayerMsg.decode(
      buyer.packets.find((packet) => packet.code === 3 && packet.clientId === 60).body,
    );
    assert.equal(Number(buyerPlayer.point), 0, 'the buyer pays the release 50-Balen price');

    const savedAfterGift = new DatabaseSync(databasePath, { readOnly: true });
    const friendStateAfterGift = JSON.parse(savedAfterGift.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userIds[1]).game_state);
    const giftedExpiry = Number(friendStateAfterGift.kingContractEnds['7']);
    savedAfterGift.close();
    const friendAfterGiftStart = friend.packets.length;
    buyer.send(8543, 61, {
      ids: [7], use: false, friendId: userIds[1], friendname: accounts[1].nickName,
    });
    await waitFor(() => buyer.packets.some((packet) => packet.code === 111 && packet.clientId === 61)
      && buyer.packets.some((packet) => packet.code === 4434 && packet.clientId === 61),
    child, output, 'underfunded repeat gift rejection');
    assert.equal(friend.packets.slice(friendAfterGiftStart).some((packet) => packet.code === 4434), false,
      'an underfunded gift does not refresh or change the recipient');

    const strangerRequestStart = stranger.packets.length;
    buyer.send(8543, 62, {
      ids: [7], use: false, friendId: userIds[2], friendname: accounts[2].nickName,
    });
    await waitFor(() => buyer.packets.some((packet) => packet.code === 111 && packet.clientId === 62),
      child, output, 'non-friend gift rejection');
    await waitFor(() => buyer.packets.some((packet) => packet.code === 4434 && packet.clientId === 62),
      child, output, 'non-friend request leaves buyer snapshot available');
    assert.equal(stranger.packets.slice(strangerRequestStart).some((packet) => packet.code === 4434), false,
      'the non-friend receives no contract update');

    const saved = new DatabaseSync(databasePath, { readOnly: true });
    const buyerState = JSON.parse(saved.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userIds[0]).game_state);
    const friendState = JSON.parse(saved.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userIds[1]).game_state);
    const strangerState = JSON.parse(saved.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userIds[2]).game_state);
    const giftEvent = saved.prepare(`SELECT details_json FROM events WHERE name='king-contracts-gifted'
      ORDER BY rowid DESC LIMIT 1`).get();
    const rejectionEvent = saved.prepare(`SELECT details_json FROM events
      WHERE name='king-contract-purchase-rejected' ORDER BY rowid DESC LIMIT 1`).get();
    saved.close();
    assert.equal(Number(buyerState.balens), 0);
    assert.equal(Number(friendState.balens), 0, 'the recipient is not charged');
    assert.equal(Number(friendState.kingContractEnds['7']), giftedExpiry,
      'an unaffordable repeat leaves the recipient original gifted expiry unchanged');
    assert.equal(strangerState.kingContractEnds, undefined, 'a non-friend has no saved contract change');
    assert.ok(giftEvent);
    assert.deepEqual(JSON.parse(giftEvent.details_json).contractIds, [7]);
    assert.equal(JSON.parse(rejectionEvent.details_json).reason, 'recipient-not-a-local-friend');
  } finally {
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
