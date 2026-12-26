'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('local recharge and online rewards claim once over encrypted game packets', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-online-rewards-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminBaseUrl = `http://127.0.0.1:${adminPort}`;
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
      WARTUNE_ONLINE_REWARD_CHECKPOINT_MS: '25',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'health endpoint');
    const response = await registerAndLogin(baseUrl, 'online-reward-protocol-smoke');
    assert.equal(response.status, 200);
    const { account } = await response.json();

    const now = Date.now();
    const dayKey = new Date(now).toISOString().slice(0, 10);
    const database = new DatabaseSync(databasePath);
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?').run(
      JSON.stringify({
        ...(account.gameState || {}),
        tutorialCompletedAt: now,
        onlineRewardProgress: {
          dayKey,
          onlineMs: 40 * 60 * 1000,
          claimedDraws: 0,
          pendingReward: null,
        },
      }),
      account.userId,
    );
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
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
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 51, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');
    await waitFor(() => received.some((packet) => packet.code === 4410)
      && received.some((packet) => packet.code === 537)
      && received.filter((packet) => packet.code === 173).length >= 2,
    child, diagnostics, 'login VIP and first-recharge state');
    const initialVip = gameProto.vip.VipInfoMsg.decode(received.find((packet) => packet.code === 4410).body);
    assert.equal(Number(initialVip.vipGp), 0);
    assert.equal(Number(initialVip.vipGrade), 0);
    const loginRechargeStates = new Map(received.filter((packet) => packet.code === 173)
      .map((packet) => gameProto.active.FirstChargeAwardMsg.decode(packet.body))
      .map((message) => [Number(message.type), message]));
    const initialFirstCharge = loginRechargeStates.get(1);
    const initialSecondCharge = loginRechargeStates.get(2);
    assert.ok(initialFirstCharge);
    assert.ok(initialSecondCharge);
    assert.deepEqual(initialFirstCharge.awardInfo.map((row) => Number(row.state)), [3, 3, 3]);
    assert.equal(Number(initialSecondCharge.type), 2);
    assert.deepEqual(initialSecondCharge.awardInfo.map((row) => Number(row.state)), [3, 3, 3]);

    let start = received.length;
    const adminGrant = await fetch(`${adminBaseUrl}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: account.userId,
        characterId: account.userId,
        currencies: { balens: 100 },
      }),
    });
    assert.equal(adminGrant.status, 200);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4410)
      && received.slice(start).filter((packet) => packet.code === 173).length >= 2,
    child, diagnostics, 'live VIP and first-recharge update after admin Balens grant');
    const rechargePackets = received.slice(start);
    const rechargedVip = gameProto.vip.VipInfoMsg.decode(
      rechargePackets.find((packet) => packet.code === 4410).body,
    );
    assert.equal(Number(rechargedVip.vipGp), 100);
    assert.equal(Number(rechargedVip.vipGrade), 1);
    const rechargeStates = new Map(rechargePackets.filter((packet) => packet.code === 173)
      .map((packet) => gameProto.active.FirstChargeAwardMsg.decode(packet.body))
      .map((message) => [Number(message.type), message]));
    const rechargedFirstCharge = rechargeStates.get(1);
    const rechargedSecondCharge = rechargeStates.get(2);
    assert.deepEqual(rechargedFirstCharge.awardInfo.map((row) => Number(row.state)), [1, 3, 3]);
    assert.deepEqual(rechargedSecondCharge.awardInfo.map((row) => Number(row.state)), [1, 3, 3]);

    const readGameState = () => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      const state = JSON.parse(database.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(account.userId).game_state);
      database.close();
      return state;
    };
    const writeOnlineProgress = (onlineMs) => {
      const database = new DatabaseSync(databasePath);
      const current = JSON.parse(database.prepare(
        'SELECT game_state FROM accounts WHERE user_id = ?',
      ).get(account.userId).game_state);
      current.onlineRewardProgress = {
        dayKey: new Date().toISOString().slice(0, 10),
        onlineMs,
        claimedDraws: 0,
        pendingReward: null,
      };
      database.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(current), account.userId);
      database.close();
    };
    const beforeSecondPack = readGameState();
    start = received.length;
    send(8704, gameProto.active.TakeFirstChargeAwardReq, { type: 2 });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).filter((packet) => packet.code === 173).some((packet) => {
        const message = gameProto.active.FirstChargeAwardMsg.decode(packet.body);
        return Number(message.type) === 2 && Number(message.awardInfo[0].state) === 2;
      }), child, diagnostics, 'second-recharge reward claim and bag/state refresh');
    const afterSecondPack = readGameState();
    assert.deepEqual(afterSecondPack.secondRechargeClaimedDays, [1]);
    assert.deepEqual(afterSecondPack.firstRechargeClaimedDays, [],
      'the type-2 claim must not consume the type-1 first-charge pack');
    assert.equal(afterSecondPack.gold, (Number(beforeSecondPack.gold) || 0) + 300000);

    start = received.length;
    send(8704, gameProto.active.TakeFirstChargeAwardReq, { type: 2 });
    await waitFor(() => received.slice(start).filter((packet) => packet.code === 173).some((packet) => {
      const message = gameProto.active.FirstChargeAwardMsg.decode(packet.body);
      return Number(message.type) === 2 && Number(message.awardInfo[0].state) === 2;
    }), child, diagnostics, 'duplicate second-recharge claim resync');
    const afterDuplicateSecondPack = readGameState();
    assert.equal(afterDuplicateSecondPack.gold, afterSecondPack.gold,
      'a duplicate type-2 claim cannot grant Gold twice');
    assert.deepEqual(afterDuplicateSecondPack.inventory, afterSecondPack.inventory,
      'a duplicate type-2 claim cannot duplicate items');

    start = received.length;
    send(8704, gameProto.active.TakeFirstChargeAwardReq, { type: 1 });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).filter((packet) => packet.code === 173).some((packet) => {
        const message = gameProto.active.FirstChargeAwardMsg.decode(packet.body);
        return Number(message.type) === 1 && Number(message.awardInfo[0].state) === 2;
      }), child, diagnostics, 'first-charge reward claim and bag/state refresh');
    const afterFirstPack = readGameState();
    assert.deepEqual(afterFirstPack.firstRechargeClaimedDays, [1]);
    assert.deepEqual(afterFirstPack.secondRechargeClaimedDays, [1]);
    assert.equal(afterFirstPack.gold, (Number(afterSecondPack.gold) || 0) + 300000);

    writeOnlineProgress(0);
    await waitFor(() => Number(readGameState().onlineRewardProgress?.onlineMs) > 0,
      child, diagnostics, 'periodic online-time checkpoint');
    writeOnlineProgress(40 * 60 * 1000);

    start = received.length;
    send(8782, gameProto.active.OnlinerewardReq, { op: 1 });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4697),
      child, diagnostics, 'online reward panel data');
    const list = gameProto.active.OnlineRewardInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4697).body,
    );
    assert.equal(Number(list.op), 1);
    assert.equal(Number(list.rewardTime), 8);
    assert.equal(Number(list.leftTime), -1);
    assert.ok(list.allItem.length >= 1);
    const rewardTable = new Map(list.allItem.map((row) => [Number(row.id), row]));

    start = received.length;
    send(8782, gameProto.active.OnlinerewardReq, { op: 2 });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4697),
      child, diagnostics, 'online reward draw');
    const draw = gameProto.active.OnlineRewardInfoRsp.decode(
      received.slice(start).find((packet) => packet.code === 4697).body,
    );
    assert.equal(Number(draw.op), 2);
    assert.equal(Number(draw.rewardTime), 7);
    const selected = rewardTable.get(Number(draw.id));
    assert.ok(selected, 'the selected reward id belongs to the shipped server table');

    start = received.length;
    send(8788, gameProto.active.AddItemReq, {
      reward: [{ id: selected.id, itemId: selected.itemId, num: selected.num, weight: selected.weight }],
    });
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4697),
      child, diagnostics, 'online reward claim and refreshed draw count');
    const afterClaim = received.slice(start);
    const finalInfo = gameProto.active.OnlineRewardInfoRsp.decode(
      afterClaim.find((packet) => packet.code === 4697).body,
    );
    assert.equal(Number(finalInfo.op), 1);
    assert.equal(Number(finalInfo.rewardTime), 7);

    const claimedDatabase = new DatabaseSync(databasePath, { readOnly: true });
    const state = JSON.parse(claimedDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    claimedDatabase.close();
    assert.equal(state.onlineRewardProgress.claimedDraws, 1);
    assert.equal(state.onlineRewardProgress.pendingReward, null);
    if (Number(selected.itemId) === -500) {
      assert.equal(state.boundBalens, Number(selected.num));
      assert.ok(afterClaim.some((packet) => packet.code === 3), 'currency claim refreshes player info');
    } else if (Number(selected.itemId) === -5500) {
      assert.equal(state.vipGp, 100 + Number(selected.num));
      assert.ok(afterClaim.some((packet) => packet.code === 4410), 'VIP EXP claim refreshes VIP info');
    } else {
      const inventoryTotal = (state.inventory || [])
        .filter((item) => Number(item.templateId) === Number(selected.itemId))
        .reduce((sum, item) => sum + Number(item.count), 0);
      assert.equal(inventoryTotal, Number(selected.num));
      assert.ok(afterClaim.some((packet) => packet.code === 115), 'item claim refreshes the bag');
    }

    start = received.length;
    send(8788, gameProto.active.AddItemReq, {
      reward: [{ id: selected.id, itemId: selected.itemId, num: selected.num, weight: selected.weight }],
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const duplicateDatabase = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateState = JSON.parse(duplicateDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    duplicateDatabase.close();
    assert.equal(duplicateState.onlineRewardProgress.claimedDraws, 1,
      'replayed claim packets cannot increment or grant the draw twice');
    assert.deepEqual(duplicateState.inventory, state.inventory,
      'replayed item claims cannot duplicate a bag reward');
    assert.equal(duplicateState.boundBalens, state.boundBalens,
      'replayed currency claims cannot pay twice');
    assert.equal(duplicateState.vipGp, state.vipGp,
      'replayed VIP EXP claims cannot pay twice');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 3000).unref();
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
