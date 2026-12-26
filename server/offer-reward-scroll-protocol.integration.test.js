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
const BOUNTY_SCROLL_TEMPLATE_ID = 2130005;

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
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, label, diagnostics) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('bundled item-use packet opens an Enhanced Bounty Scroll as a native orange bounty offer', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-bounty-scroll-'));
  const logDir = path.join(dataDir, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const adminBase = `http://127.0.0.1:${adminPort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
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
  const diagnostics = () => {
    const notices = received.filter((packet) => packet.code === 111).map((packet) => {
      try { return gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg; } catch { return '<decode failed>'; }
    });
    let recentEvents = [];
    if (fs.existsSync(databasePath)) {
      try {
        const database = new DatabaseSync(databasePath, { readOnly: true });
        recentEvents = database.prepare("SELECT name, details_json FROM events WHERE name LIKE 'bag-item-use%' ORDER BY id DESC LIMIT 5")
          .all().map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
        database.close();
      } catch (error) { recentEvents = [{ error: error.message }]; }
    }
    return `output=${output}\nreceived=${received.map((packet) => packet.code).join(',')}\n`
      + `notices=${JSON.stringify(notices)}\nevents=${JSON.stringify(recentEvents)}\n`
      + `packetErrors=${packetErrors.map((error) => error.message).join(';')}`;
  };
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, 'isolated game server health', diagnostics);

    const login = await registerAndLogin(gameBase, `bounty-scroll-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account, token } = await login.json();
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
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 81);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child,
      'game gateway login', diagnostics);

    const gradeResponse = await fetch(`${gameBase}/api/profile`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ grade: 30 }),
    });
    assert.equal(gradeResponse.status, 200, await gradeResponse.text());

    const requestOffers = async (clientId, isButton, payType = 0) => {
      const start = received.length;
      send(8290, gameProto.reward.RewardFreshReqMsg, { isButton, payType }, clientId);
      await waitFor(() => received.slice(start).some((packet) => packet.clientId === clientId && packet.code === 4197),
        child, `bounty list response ${clientId}`, diagnostics);
      return gameProto.reward.RewardFreshRspMsg.decode(
        received.slice(start).find((packet) => packet.clientId === clientId && packet.code === 4197).body,
      );
    };
    const initialOffers = await requestOffers(84, false);
    assert.equal(initialOffers.templateId.length, 5, 'initial panel request returns five standard offers');
    assert.equal(initialOffers.freeTimes, 0, 'opening the board does not consume a free refresh');
    const reopenedOffers = await requestOffers(85, false);
    assert.deepEqual(reopenedOffers.templateId, initialOffers.templateId,
      'reopening the board preserves the saved offer list');
    const firstFreeRefresh = await requestOffers(86, true);
    assert.equal(firstFreeRefresh.freeTimes, 1);
    const secondFreeRefresh = await requestOffers(87, true);
    assert.equal(secondFreeRefresh.freeTimes, 2);
    const paidWithoutBalance = await requestOffers(88, true);
    assert.equal(paidWithoutBalance.freeTimes, 2,
      'an unaffordable paid refresh returns the existing list and keeps the count stable');
    assert.equal(socket.readyState, WebSocket.OPEN, 'refresh rejection leaves the client connected');

    const grant = await fetch(`${adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        item: { templateId: BOUNTY_SCROLL_TEMPLATE_ID, count: 2 },
      }),
    });
    assert.equal(grant.status, 200, await grant.text());
    const stateResponse = await fetch(`${gameBase}/api/game/save`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const state = (await stateResponse.json()).state;
    const mail = state.mailbox.find((entry) => (entry.attachments || []).some((attachment) =>
      Number(attachment.templateId) === BOUNTY_SCROLL_TEMPLATE_ID));
    assert.ok(mail, 'admin delivery arrives as an in-game mail attachment');
    send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: [mail.id] }, 82);
    await waitFor(() => received.some((packet) => packet.clientId === 82 && packet.code === 114), child,
      'claim scroll attachment', diagnostics);

    const claimedResponse = await fetch(`${gameBase}/api/game/save`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const claimedState = (await claimedResponse.json()).state;
    const scroll = claimedState.inventory.find((entry) => Number(entry.templateId) === BOUNTY_SCROLL_TEMPLATE_ID
      && (Number(entry.bagType) || 1) === 1);
    assert.ok(scroll, 'claimed scroll is present in the player bag');

    const start = received.length;
    send(5006, gameProto.item.ItemUseMsg, {
      bagType: Number(scroll.bagType) || 1,
      pos: Number(scroll.pos),
      count: 1,
    }, 83);
    await waitFor(() => received.slice(start).some((packet) => packet.clientId === 83 && packet.code === 4197)
      && received.slice(start).some((packet) => packet.clientId === 83 && packet.code === 115),
    child, 'native bounty refresh response and bag update', diagnostics);

    const response = received.slice(start).find((packet) => packet.clientId === 83 && packet.code === 4197);
    const offers = gameProto.reward.RewardFreshRspMsg.decode(response.body);
    assert.equal(offers.templateId.length, 5);
    assert.equal(offers.qualitys.length, 5);
    assert.equal(offers.isIsValid.length, 5);
    assert.ok(offers.additionalReward);
    assert.ok(Number(offers.additionalReward.quality) > 4, 'the extra task is marked orange');
    assert.equal(new Set([...offers.templateId, offers.additionalReward.id]).size, 6,
      'the six offered task slots are unique');
    assert.equal(socket.readyState, WebSocket.OPEN, 'using the scroll does not disconnect the client');

    const savedResponse = await fetch(`${gameBase}/api/game/save`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const saved = (await savedResponse.json()).state;
    const remaining = saved.inventory.find((entry) => Number(entry.templateId) === BOUNTY_SCROLL_TEMPLATE_ID
      && (Number(entry.bagType) || 1) === 1);
    assert.equal(Number(remaining && remaining.count), 1, 'exactly one scroll is consumed');
    assert.deepEqual(saved.offerRewardOffers.templateId, offers.templateId,
      'the exact offer list is saved for the character');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 4000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
