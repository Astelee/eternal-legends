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

function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return encryptPacket(packet, key);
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

async function waitForHealth(url, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated farm-shop server exited early');
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('isolated farm-shop server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label, diagnostics = () => '') {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${packets.map((p) => p.code)}\n${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('native Farm Shop purchase returns ShopMsg and updates Gold and inventory live', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'farm-shop');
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    const health = await waitForHealth(baseUrl, child);
    assert.equal(Number(health.runtime.pid), child.pid);
    assert.deepEqual(health.runtime.changedSourceFiles, []);
    const login = await registerAndLogin(baseUrl, 'farm-shop-packet-smoke');
    assert.equal(login.status, 200);
    const { account } = await login.json();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 31;
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'player info');

    // Gateway login initializes a brand-new character's tutorial state. Use
    // the same live grant path as the admin tool after bootstrap, so the test
    // wallet and active socket stay in sync.
    const grantResponse = await fetch(`${baseUrl}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { gold: 1000000 },
      }),
    });
    const grantBody = await grantResponse.text();
    assert.equal(grantResponse.status, 200, grantBody);
    const grant = JSON.parse(grantBody);
    assert.equal(Number(grant.balances.gold), 1000000);

    const before = received.length;
    send(5154, gameProto.shop.ShopMsg, {
      hasDataInfo: [], weeklyDataInfo: [], monthDataInfo: [],
      buyInfo: { goodId: 60002, count: 1, receiveId: account.userId, isDiscount: false, type: 1 },
      payType: 1,
      discountTempId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(before)
      .some((packet) => packet.code === 5154),
    child, 'native U_C_SHOP_BUY purchase response', () => output);
    const replies = received.slice(before);
    const shopReplyPacket = replies.find((packet) => packet.code === 5154);
    const shopReply = gameProto.shop.ShopMsg.decode(shopReplyPacket.body);
    assert.equal(Number(shopReply.buyInfo.result), 1,
      `native Farm Shop rejected the purchase: ${JSON.stringify(shopReply.buyInfo)}\n${output}`);
    const purchaseUpdates = replies.filter((packet) => [109, 115, 4131, 4145, 5154].includes(packet.code));
    assert.deepEqual(purchaseUpdates.map((packet) => packet.code), [109, 115, 5154],
      `unexpected native packet sequence: ${replies.map((packet) => packet.code).join(',')}\n${output}`);
    assert.equal(replies.some((packet) => packet.code === 4145), false,
      'a purchase result must not be sent as the separate shop-history response');
    assert.equal(Number(shopReply.buyInfo.goodId), 60002);
    const saved = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = saved.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(state.gold, 999700);
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 2160112).count, 1);
    } finally {
      saved.close();
    }

    const shopSetup = new DatabaseSync(databasePath);
    try {
      const row = shopSetup.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      state.boundBalens = 500;
      shopSetup.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      shopSetup.close();
    }
    const normalShopStart = received.length;
    send(5154, gameProto.shop.ShopMsg, {
      hasDataInfo: [], weeklyDataInfo: [], monthDataInfo: [],
      buyInfo: { goodId: 10001, count: 1, receiveId: account.userId, isDiscount: false, type: 1 },
      payType: 0,
      discountTempId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(normalShopStart).some((packet) => packet.code === 5154),
      child, 'native city ShopType 1 purchase response', () => output);
    const normalShopReplies = received.slice(normalShopStart);
    const normalShopResponsePacket = normalShopReplies.find((packet) => packet.code === 5154);
    const normalShopResponse = gameProto.shop.ShopMsg.decode(normalShopResponsePacket.body);
    assert.equal(Number(normalShopResponse.buyInfo.goodId), 10001);
    assert.equal(Number(normalShopResponse.buyInfo.result), 1);
    assert.equal(normalShopReplies.some((packet) => packet.code === 3), true,
      'the live player packet refreshes the Balens display');
    assert.equal(normalShopReplies.some((packet) => packet.code === 115), true,
      'the live bag packet refreshes the purchased item');

    const cityShopDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = cityShopDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(state.boundBalens, 401);
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 2030503).count, 1);
    } finally {
      cityShopDb.close();
    }

    const rosySetup = new DatabaseSync(databasePath);
    try {
      const row = rosySetup.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      const paidBalensKey = state.balens == null && state.point != null ? 'point' : 'balens';
      state[paidBalensKey] = 5000;
      rosySetup.prepare('UPDATE accounts SET grade = 25, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      rosySetup.close();
    }

    const rosyStart = received.length;
    send(5154, gameProto.shop.ShopMsg, {
      hasDataInfo: [], weeklyDataInfo: [], monthDataInfo: [],
      // The unchecked Bound Balens option sends payType=1. Rosy Heart's
      // release row is GiftToken-priced, but the client allows paid Balens.
      buyInfo: { goodId: 10041, count: 999, receiveId: account.userId, isDiscount: false, type: 1 },
      payType: 1,
      discountTempId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(rosyStart)
      .some((packet) => packet.code === 5154), child, 'Rosy Heart purchase response', () => output);
    const rosyReplies = received.slice(rosyStart);
    const rosyResponsePacket = rosyReplies.find((packet) => packet.code === 5154);
    const rosyResponse = gameProto.shop.ShopMsg.decode(rosyResponsePacket.body);
    assert.equal(Number(rosyResponse.buyInfo.result), 1,
      `unchecked Bound Balens purchase failed: ${JSON.stringify(rosyResponse.buyInfo)}\n${output}`);
    assert.ok(rosyReplies.some((packet) => packet.code === 115),
      'the live bag update includes all purchased Rosy Hearts');
    const rosyDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = rosyDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(Number(state[state.balens == null && state.point != null ? 'point' : 'balens']), 3002);
      assert.equal(Number(state.boundBalens), 401);
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 208034).count, 999);
    } finally {
      rosyDb.close();
    }

    const twilightSetup = new DatabaseSync(databasePath);
    try {
      const row = twilightSetup.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      state.inventory.push({
        id: Math.max(0, ...state.inventory.map((item) => Number(item.id) || 0)) + 1,
        templateId: 208090, count: 12000, bagType: 1, objectId: 0,
        pos: Math.max(-1, ...state.inventory.map((item) => Number(item.pos) || 0)) + 1,
      });
      twilightSetup.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      twilightSetup.close();
    }

    const twilightStart = received.length;
    send(5154, gameProto.shop.ShopMsg, {
      hasDataInfo: [], weeklyDataInfo: [], monthDataInfo: [],
      // The release sends the active ShopController type. For Twilight this
      // differs from the catalogue's ShopType 1021; the unique offer ID must
      // resolve the authoritative row and its 6,000 insignia price.
      buyInfo: { goodId: 1021019, count: 1, receiveId: account.userId, isDiscount: false, type: 1 },
      payType: 0,
      discountTempId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(twilightStart)
      .some((packet) => packet.code === 5154), child, 'Twilight Shop purchase response', () => output);
    const twilightReplies = received.slice(twilightStart);
    const twilightResponsePacket = twilightReplies.find((packet) => packet.code === 5154);
    const twilightResponse = gameProto.shop.ShopMsg.decode(twilightResponsePacket.body);
    assert.equal(Number(twilightResponse.buyInfo.result), 1,
      `Twilight purchase failed: ${JSON.stringify(twilightResponse.buyInfo)}\n${output}`);
    assert.ok(twilightReplies.some((packet) => packet.code === 115),
      'the live bag update includes the purchased Twilight reward');

    const twilightDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = twilightDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 208090).count, 6000,
        'the configured Twilight insignia cost is consumed once');
      assert.equal(state.inventory.find((item) => Number(item.templateId) === 30100001).count, 1,
        'the configured Twilight shop reward is granted');
    } finally {
      twilightDb.close();
    }

    let arenaInsigniaBefore = 0;
    let arenaRewardBefore = 0;
    const arenaSetup = new DatabaseSync(databasePath);
    try {
      const row = arenaSetup.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      const bagItems = state.inventory.filter((item) => Number(item.bagType ?? 1) === 1
        && (Number(item.objectId) || 0) === 0);
      arenaInsigniaBefore = bagItems
        .filter((item) => Number(item.templateId) === 208001)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      arenaRewardBefore = bagItems
        .filter((item) => Number(item.templateId) === 2129002)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      state.inventory.push({
        id: Math.max(0, ...state.inventory.map((item) => Number(item.id) || 0)) + 1,
        templateId: 208001, count: 40, bagType: 1, objectId: 0,
        pos: Math.max(-1, ...state.inventory.map((item) => Number(item.pos) || 0)) + 1,
      });
      state.geste = 5000;
      arenaSetup.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), account.userId);
    } finally {
      arenaSetup.close();
    }

    const arenaStart = received.length;
    send(5154, gameProto.shop.ShopMsg, {
      hasDataInfo: [], weeklyDataInfo: [], monthDataInfo: [],
      buyInfo: { goodId: 300101, count: 1, receiveId: account.userId, isDiscount: false, type: 1 },
      payType: 0,
      discountTempId: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(arenaStart)
      .some((packet) => packet.code === 5154), child, 'Arena Shop purchase response', () => output);
    const arenaReplies = received.slice(arenaStart);
    const arenaResponsePacket = arenaReplies.find((packet) => packet.code === 5154);
    const arenaResponse = gameProto.shop.ShopMsg.decode(arenaResponsePacket.body);
    assert.equal(Number(arenaResponse.buyInfo.result), 1,
      `Arena purchase failed: ${JSON.stringify(arenaResponse.buyInfo)}\n${output}`);
    assert.ok(arenaReplies.some((packet) => packet.code === 115),
      'the live bag update refreshes the Insignia balance');

    const arenaDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = arenaDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const state = JSON.parse(row.game_state);
      const insigniaAfter = state.inventory
        .filter((item) => Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0
          && Number(item.templateId) === 208001)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      const rewardAfter = state.inventory
        .filter((item) => Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0
          && Number(item.templateId) === 2129002)
        .reduce((sum, item) => sum + Number(item.count || 0), 0);
      assert.equal(state.geste, 5000, 'Arena Shop does not charge Honor points');
      assert.equal(insigniaAfter, arenaInsigniaBefore + 30,
        'Arena Shop consumes 10 Insignia from the 40 added to the test account');
      assert.equal(rewardAfter, arenaRewardBefore + 1,
        'Arena Shop grants the configured reward item');
    } finally {
      arenaDb.close();
    }

    const historyStart = received.length;
    send(8218, null, {});
    await waitForPackets(received, (packets) => packets.slice(historyStart).some((packet) => packet.code === 4145),
      child, 'native shop purchase history response', () => output);
    const historyPacket = received.slice(historyStart).find((packet) => packet.code === 4145);
    const history = gameProto.shop.ShopMsg.decode(historyPacket.body);
    assert.equal(history.hasDataInfo.some((entry) => Number(entry.itemId) === 10001
      && Number(entry.counts) === 1), true, 'history reports the daily purchase limit usage');
    assert.deepEqual(packetErrors, [], output);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
    }
  }
});
