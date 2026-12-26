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

test('phone/email binding status is served without claiming unverifiable external rewards', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-phone-binding-'));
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
    const login = await registerAndLogin(base, `phone-binding-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const responseFor = async (clientId, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 337), child, label);
      const packet = received.find((entry) => entry.clientId === clientId && entry.code === 337);
      return gameProto.player.MailCheckMsg.decode(packet.body);
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, 'game login');

    send(9587, gameProto.player.VertifyReqMsg, { type: 1, op: 1 }, 10);
    const phone = await responseFor(10, 'phone state');
    assert.equal(phone.type, 1);
    assert.equal(phone.state, 0);
    assert.equal(phone.isFirstOpen, true);

    send(9587, gameProto.player.VertifyReqMsg, { type: 1, op: 4 }, 16);
    const phoneAlert = await responseFor(16, 'phone first-open alert state');
    assert.equal(phoneAlert.type, 1);
    assert.equal(phoneAlert.state, 0);
    assert.equal(phoneAlert.isFirstOpen, true);

    send(9587, gameProto.player.VertifyReqMsg, { type: 2, op: 1 }, 11);
    const email = await responseFor(11, 'email state');
    assert.equal(email.type, 2);
    assert.equal(email.state, 0);
    assert.equal(email.isFirstOpen, true);
    assert.equal(email.agree, false);

    send(9587, gameProto.player.VertifyReqMsg, { type: 2, op: 3 }, 17);
    const emailFirstOpen = await responseFor(17, 'email tab first-open state');
    assert.equal(emailFirstOpen.type, 2);
    assert.equal(emailFirstOpen.isFirstOpen, false);
    assert.equal(emailFirstOpen.agree, false);

    send(9587, gameProto.player.VertifyReqMsg, { type: 1, op: 3 }, 12);
    assert.equal((await responseFor(12, 'phone tab first-open state')).isFirstOpen, false);
    send(9587, gameProto.player.VertifyReqMsg, { type: 2, op: 6 }, 13);
    assert.equal((await responseFor(13, 'email privacy state')).agree, true);
    send(9587, gameProto.player.VertifyReqMsg, { type: 1, op: 2 }, 14);
    const unclaimedReward = await responseFor(14, 'unverified phone-binding reward rejection');
    assert.equal(unclaimedReward.state, 0);

    for (const [op, clientId] of [[2, 18], [5, 19], [7, 20]]) {
      send(9587, gameProto.player.VertifyReqMsg, { type: 2, op }, clientId);
      const emailReward = await responseFor(clientId, `unverified email-binding reward rejection (${op})`);
      assert.equal(emailReward.type, 2);
      assert.equal(emailReward.state, 0);
      assert.equal(emailReward.isFirstOpen, false);
      assert.equal(emailReward.agree, true);
    }

    send(8352, gameProto.player.UserPin, { pin: 123456 }, 15);
    await waitFor(() => received.some((packet) => packet.clientId === 15 && packet.code === 111),
      child, 'local PIN-verification unavailable notice');
    const pinNotice = gameProto.chat.ChatChannelMsg.decode(
      received.find((packet) => packet.clientId === 15 && packet.code === 111).body,
    );
    assert.match(pinNotice.encodeMsg, /local realm/i);

    const probeEmail = 'audit-probe@example.invalid';
    const probePin = '789246';
    for (const [op, clientId, label] of [
      [1, 21, 'send email verification code'],
      [2, 22, 'submit email verification code'],
    ]) {
      send(9591, gameProto.player.MailCheckMsg,
        { op, mail: probeEmail, pin: probePin, agree: true }, clientId);
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === 111),
        child, `${label} unavailable notice`);
      const notice = gameProto.chat.ChatChannelMsg.decode(
        received.find((packet) => packet.clientId === clientId && packet.code === 111).body,
      );
      assert.match(notice.encodeMsg, /local realm/i);
    }

    const database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(Number(account.userId));
    const state = JSON.parse(row.game_state || '{}');
    const events = database.prepare("SELECT details_json FROM events WHERE name = 'local-service-ignored'").all()
      .map((event) => JSON.parse(event.details_json || '{}'));
    const protocolEvents = database.prepare("SELECT details_json FROM events WHERE name = 'protocol-inbound'").all()
      .map((event) => JSON.parse(event.details_json || '{}'));
    const unhandledEvents = database.prepare("SELECT details_json FROM events WHERE name = 'protocol-unhandled'").all()
      .map((event) => JSON.parse(event.details_json || '{}'));
    database.close();
    assert.equal(state.bindPhoneTabFirstOpen, false);
    assert.equal(state.bindMailPrivacyAgreed, true);
    assert.equal((state.inventory || []).length, (account.gameState.inventory || []).length);
    assert.equal(Number(state.balens || 0), Number(account.gameState.balens || 0));
    assert.ok(events.some((event) => event.service === 'verified-account-binding-reward' && event.granted === false));
    assert.ok(events.some((event) => event.code === 8352
      && event.reason === 'external-pin-verification-unavailable'));
    assert.ok(events.some((event) => event.code === 9591
      && event.reason === 'external-mail-verification-unavailable'));
    assert.equal(JSON.stringify([...events, ...protocolEvents]).includes('123456'), false,
      'PIN contents are not stored in local protocol or unavailable-service events');
    assert.equal(JSON.stringify([...events, ...protocolEvents]).includes(probeEmail), false,
      'email addresses are not stored in local protocol or unavailable-service events');
    assert.equal(JSON.stringify([...events, ...protocolEvents]).includes(probePin), false,
      'email verification codes are not stored in local protocol or unavailable-service events');
    assert.deepEqual(unhandledEvents, [], 'phone and email binding packets use their explicit handlers');
    assert.deepEqual(packetErrors, [], `packet errors: ${packetErrors.map((error) => error.message).join('; ')}\n${output}`);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) fs.rmSync(resolvedDataDir, { recursive: true, force: true });
  }
});
