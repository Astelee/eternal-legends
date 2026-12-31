'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const REALM_TOKEN = 'mithril-mine-protocol-test-shared-token';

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

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function waitFor(predicate, child, label, getOutput, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Mithril Mine packet delegates to coordinator, delivers claims, and acknowledges them', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mithril-protocol-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const claimId = 'c0ffee00-0000-4000-8000-000000000001';
  const requests = [];
  let pendingBody = null;
  const coordinator = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    requests.push({ path: req.url, body, auth: req.headers.authorization, realm: req.headers['x-wartune-realm'] });
    if (req.url === '/v1/mithril-mine') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      pendingBody = body;
      res.end(JSON.stringify({
        ok: true,
        groupId: 'local-pair',
        room: {
          roomId: 7,
          mineList: [{ mineId: 1, quality: 1, configId: 1, occupiedTime: 0, endTime: 0,
            plunderCount: 0, lossCount: {}, state: 0, startProtectTime: 0, protectSecond: 0 }],
          selfData: null,
          todayPreyTimes: 0,
          todayBuyTimes: 0,
          todayOccupyTimes: 0,
          buyOccupyTimes: 0,
        },
        claims: [{ claimId, rewards: [{ itemId: 3040001, count: 3 }] }],
        records: [],
        purchase: null,
        outcome: null,
      }));
    } else if (req.url === '/v1/mithril-mine/ack') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else {
      // The game server heartbeats the coordinator every 5 s
      // (/v1/realms/<id>/heartbeat); the mock only implements the
      // Mithril Mine routes, so anything else gets a clean 404.
      res.writeHead(404);
      res.end('{}');
    }
  });
  const coordinatorPort = await listen(coordinator);
  const realmConfigPath = path.join(dataDir, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite',
        baseUrl: 'http://127.0.0.1:8899', priority: 1 },
      { id: 'ragezone1', siteId: 2, name: 'RageZone1', siteName: 'RageZone1', databaseFile: 'remote.sqlite',
        baseUrl: 'http://127.0.0.1:8901', priority: 2 },
    ],
    groups: [{ id: 'local-pair', realmIds: ['ragezone', 'ragezone1'] }],
  }));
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
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_REALM_MODE: 'multi',
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_COORDINATOR_URL: `http://127.0.0.1:${coordinatorPort}`,
      WARTUNE_INTERREALM_TOKEN: REALM_TOKEN,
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
    }, child, 'isolated realm health', () => output);
    const login = await registerAndLogin(base, `mithril-${Date.now()}`);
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitPacket(1, 3, 'game login');
    send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 0, mineId: 0, flag: 0, itemId: 0, itemCount: 0,
    }, 2);
    const room = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(2, 807, 'coordinator-backed Mithril Mine room')).body,
    );
    assert.equal(Number(room.roomId), 7);
    assert.equal(room.mineList.length, 1);
    assert.equal(Number(pendingBody.op), 0);
    assert.equal(pendingBody.groupId, 'local-pair');
    assert.equal(Number(pendingBody.userId), Number(account.userId));
    assert.equal(pendingBody.member.site, 'RageZone');
    assert.equal(requests[0].auth, `Bearer ${REALM_TOKEN}`);
    assert.equal(requests[0].realm, 'ragezone');

    // The 807 is sent just before the completion event is written, so poll
    // for the row instead of assuming it is visible in the same instant.
    await waitFor(async () => {
      const pollDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      try {
        return pollDb.prepare(`SELECT 1 FROM events
          WHERE name='mithril-mine-request-completed' ORDER BY id DESC LIMIT 1`).get() !== undefined;
      } finally { pollDb.close(); }
    }, child, 'Mithril Mine completion event', () => output);
    const eventDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const state = JSON.parse(eventDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const completion = JSON.parse(eventDb.prepare(`SELECT details_json FROM events
      WHERE name='mithril-mine-request-completed' ORDER BY id DESC LIMIT 1`).get().details_json);
    eventDb.close();
    assert.ok(state.mithrilMineClaimIds.includes(claimId));
    assert.ok(state.inventory.some((item) => Number(item.templateId) === 3040001 && Number(item.count) === 3));
    assert.deepEqual(completion.delivered, [{ itemId: 3040001, count: 3 }]);
    await waitFor(() => requests.some((entry) => entry.path === '/v1/mithril-mine/ack'),
      child, 'Mithril Mine claim acknowledgement', () => JSON.stringify(requests));
    const acknowledgement = requests.find((entry) => entry.path === '/v1/mithril-mine/ack');
    assert.deepEqual(acknowledgement.body.claimIds, [claimId]);
    assert.equal(Number(acknowledgement.body.userId), Number(account.userId));
    assert.deepEqual(packetErrors, [], `protocol packet errors: ${packetErrors.map((error) => error.message).join('; ')}`);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise((resolve) => coordinator.close(() => resolve()));
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});

test('Mithril Mine encrypted requests reach the live coordinator service', {
  timeout: 50000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mithril-live-coordinator-'));
  const [gamePort, adminPort, coordinatorPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const realmConfigPath = path.join(dataDir, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    coordinator: { host: '127.0.0.1', port: coordinatorPort },
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite',
        baseUrl: `http://127.0.0.1:${gamePort}`, priority: 1 },
      { id: 'ragezone1', siteId: 2, name: 'RageZone1', siteName: 'RageZone1', databaseFile: 'remote.sqlite',
        baseUrl: 'http://127.0.0.1:8901', priority: 2 },
    ],
    groups: [{ id: 'local-pair', realmIds: ['ragezone', 'ragezone1'] }],
  }));
  const coordinatorDbPath = path.join(dataDir, 'interrealm.sqlite');
  const coordinatorChild = spawn(process.execPath, [path.join(__dirname, 'interrealm-coordinator.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_COORDINATOR_HOST: '127.0.0.1',
      WARTUNE_COORDINATOR_PORT: String(coordinatorPort),
      WARTUNE_COORDINATOR_DATA_FILE: coordinatorDbPath,
      WARTUNE_INTERREALM_SECRET: REALM_TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let coordinatorOutput = '';
  coordinatorChild.stdout.setEncoding('utf8').on('data', (chunk) => { coordinatorOutput += chunk; });
  coordinatorChild.stderr.setEncoding('utf8').on('data', (chunk) => { coordinatorOutput += chunk; });
  let child;
  let output = '';
  let socket;
  const received = [];
  const packetErrors = [];
  const stop = async (processChild) => {
    if (!processChild || processChild.exitCode !== null || processChild.signalCode !== null) return;
    processChild.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (processChild.exitCode === null) processChild.kill('SIGKILL');
      }, 2500);
      timer.unref();
      processChild.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  };
  try {
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${coordinatorPort}/health`)).ok; } catch { return false; }
    }, coordinatorChild, 'isolated interrealm coordinator health', () => coordinatorOutput);
    const gameBase = `http://127.0.0.1:${gamePort}`;
    child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        WARTUNE_DATA_DIR: dataDir,
        WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
        WARTUNE_HOST: '127.0.0.1',
        WARTUNE_PORT: String(gamePort),
        WARTUNE_ADMIN_PORT: String(adminPort),
        WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
        WARTUNE_REALM_MODE: 'multi',
        WARTUNE_REALM_ID: 'ragezone',
        WARTUNE_COORDINATOR_URL: `http://127.0.0.1:${coordinatorPort}`,
        WARTUNE_INTERREALM_TOKEN: REALM_TOKEN,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, 'isolated game server health', () => output);
    const login = await registerAndLogin(gameBase, `mithril-live-${Date.now()}`);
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 1;
    const send = (code, type, payload = {}) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitPacket(loginId, 3, 'game login');

    // The client opens the same mine room through the legacy empty-body
    // C_ENTER_MINE_FIELD request before it sends detailed 9071 operations.
    const legacyEntryId = send(8633, null);
    const legacyEntered = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(legacyEntryId, 807, 'legacy mine-field room snapshot')).body,
    );
    assert.equal(legacyEntered.mineList.length, 60);
    assert.equal(Number(legacyEntered.roomId), 1);
    assert.equal(received.some((packet) => packet.clientId === legacyEntryId && packet.code === 111), false);
    assert.equal(socket.readyState, WebSocket.OPEN);

    const entryId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 0, mineId: 0, flag: 0, itemId: 0, itemCount: 0,
    });
    const entered = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(entryId, 807, 'active coordinator mine-room snapshot')).body,
    );
    assert.equal(entered.mineList.length, 60);
    assert.equal(Number(entered.roomId), 1);

    const occupyId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 2, mineId: 1, flag: 0, itemId: 0, itemCount: 0,
    });
    const occupied = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(occupyId, 807, 'active coordinator occupation result')).body,
    );
    assert.equal(Number(occupied.selfData.mineId), 1);
    assert.equal(Number(occupied.todayOccupyTimes), 1);

    // Seed after login and initial room operations so the production handler
    // reads this wallet from the same authoritative account row as the purchase.
    const seedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const seedState = JSON.parse(seedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    seedState.boundBalens = 200;
    seedState.giftToken = 200;
    seedState.balens = 0;
    seedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(seedState), Number(account.userId));
    seedDb.close();

    const purchaseId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 7, mineId: 0, flag: 0, itemId: 0, itemCount: 0,
    });
    await waitFor(() => received.some((packet) => packet.clientId === purchaseId
      && [807, 111].includes(packet.code)), child, 'active coordinator attempt purchase',
    () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
    const purchaseFailure = received.find((packet) => packet.clientId === purchaseId && packet.code === 111);
    assert.equal(purchaseFailure, undefined, purchaseFailure
      ? gameProto.chat.ChatChannelMsg.decode(purchaseFailure.body).encodeMsg
      : 'coordinator did not return a mine snapshot');
    const purchased = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      received.find((packet) => packet.clientId === purchaseId && packet.code === 807).body,
    );
    const player = gameProto.player.PlayerMsg.decode((await waitPacket(purchaseId, 3,
      'active coordinator purchase balance refresh')).body);
    assert.equal(Number(purchased.buyOccupyTimes), 1);
    assert.equal(Number(player.giftToken), 50, 'the configured 150-Balens purchase spends bound Balens first');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
    const resultDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const state = JSON.parse(resultDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    const completion = JSON.parse(resultDb.prepare(`SELECT details_json FROM events
      WHERE name = 'mithril-mine-request-completed' ORDER BY rowid DESC LIMIT 1`).get().details_json);
    resultDb.close();
    assert.equal(Number(state.boundBalens), 50);
    assert.equal(Number(state.giftToken), 50);
    assert.equal(Number(completion.purchase.price), 150);
    assert.equal(Number(completion.purchase.fromBound), 150);

    // Seed a ripe opposing mine in the live coordinator so the encrypted
    // plunder request exercises its real reward-claim and acknowledgement path.
    const coordinatorDb = new DatabaseSync(coordinatorDbPath);
    const targetSite = coordinatorDb.prepare(`SELECT group_id,week_key,room_id,mine_id
      FROM mithril_mine_sites WHERE group_id='local-pair' AND room_id=1 AND mine_id=2
      ORDER BY updated_at DESC LIMIT 1`).get();
    assert.ok(targetSite, 'the coordinator initializes all visible mine slots');
    const now = Date.now();
    coordinatorDb.prepare(`UPDATE mithril_mine_sites SET owner_realm_id='ragezone1',owner_user_id=9001,
      owner_json=?,occupied_at=?,end_at=?,start_protect_at=?,protect_seconds=0,updated_at=?
      WHERE group_id=? AND week_key=? AND room_id=? AND mine_id=?`).run(
      JSON.stringify({ nickName: 'Coordinator Test Owner' }), now - 7 * 60 * 60 * 1000,
      now + 60 * 60 * 1000, now - 2 * 60 * 60 * 1000, now,
      targetSite.group_id, targetSite.week_key, targetSite.room_id, targetSite.mine_id,
    );
    coordinatorDb.close();

    const plunderId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 1, mineId: 2, flag: 0, itemId: 0, itemCount: 0,
    });
    const plunderSnapshot = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(plunderId, 807, 'live coordinator plunder result and claims')).body,
    );
    assert.equal(Number(plunderSnapshot.roomId), 1);
    await waitFor(() => {
      const stateDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
      try {
        return Number(stateDb.prepare(`SELECT COUNT(*) AS count FROM mithril_mine_claims
          WHERE realm_id='ragezone' AND user_id=? AND acknowledged_at>0`).get(Number(account.userId)).count) > 0;
      } finally { stateDb.close(); }
    }, coordinatorChild, 'live coordinator claim acknowledgement', () => coordinatorOutput);
    // The coordinator ack can land BEFORE the server writes the
    // mithril-mine-request-completed event (the ack is sent first), so
    // reading the latest event immediately after the ack can return the
    // previous request's event (op=7 purchase, delivered: []). Poll for
    // the op=1 plunder completion event itself — same pattern as the
    // 807/completion poll above — instead of assuming it is visible.
    await waitFor(() => {
      const pollDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      try {
        const row = pollDb.prepare(`SELECT details_json FROM events
          WHERE name='mithril-mine-request-completed' ORDER BY rowid DESC LIMIT 1`).get();
        if (!row) return false;
        const details = JSON.parse(row.details_json);
        return Array.isArray(details.delivered)
          && details.delivered.some((reward) => [208101, 208102].includes(Number(reward.itemId))
            && Number(reward.count) > 0);
      } finally { pollDb.close(); }
    }, child, 'Mithril Mine plunder completion event', () => output);
    const claimStateDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const claimedState = JSON.parse(claimStateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    const claimCompletion = JSON.parse(claimStateDb.prepare(`SELECT details_json FROM events
      WHERE name='mithril-mine-request-completed' ORDER BY rowid DESC LIMIT 1`).get().details_json);
    claimStateDb.close();
    assert.ok(claimedState.mithrilMineClaimIds.length > 0, 'claim id is persisted before acknowledgement');
    assert.ok(claimedState.inventory.some((entry) => [208101, 208102].includes(Number(entry.templateId))
      && Number(entry.count) > 0), 'plunder claim rewards are delivered to inventory');
    assert.ok(claimCompletion.delivered.some((reward) => [208101, 208102].includes(Number(reward.itemId))
      && Number(reward.count) > 0));
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    await stop(child);
    await stop(coordinatorChild);
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});

test('Mithril Mine works locally with no coordinator: entry, occupy, and snapshot', {
  timeout: 50000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-mithril-local-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const realmConfigPath = path.join(dataDir, 'realms.json');
  // A single realm with no groups and no coordinator: the exact production
  // shape. The local 'local' mine group is the only one that can serve it.
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite',
        baseUrl: `http://127.0.0.1:${gamePort}`, priority: 1 },
    ],
  }));
  let child;
  let output = '';
  let socket;
  const received = [];
  const packetErrors = [];
  const stop = async (processChild) => {
    if (!processChild || processChild.exitCode !== null || processChild.signalCode !== null) return;
    processChild.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (processChild.exitCode === null) processChild.kill('SIGKILL');
      }, 2500);
      timer.unref();
      processChild.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  };
  try {
    const gameBase = `http://127.0.0.1:${gamePort}`;
    child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        WARTUNE_DATA_DIR: dataDir,
        WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
        WARTUNE_HOST: '127.0.0.1',
        WARTUNE_PORT: String(gamePort),
        WARTUNE_ADMIN_PORT: String(adminPort),
        WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
        WARTUNE_REALM_ID: 'ragezone',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, 'isolated game server health', () => output);
    const login = await registerAndLogin(gameBase, `mithril-local-${Date.now()}`);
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 1;
    const send = (code, type, payload = {}) => {
      const clientId = nextClientId++;
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitPacket(loginId, 3, 'game login');

    // Entering the mine field must serve the local room, not the old
    // "not connected to its shared mine group" chat spam.
    const legacyEntryId = send(8633, null);
    const legacyEntered = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(legacyEntryId, 807, 'local mine-field room snapshot')).body,
    );
    assert.equal(legacyEntered.mineList.length, 60);
    assert.equal(Number(legacyEntered.roomId), 1);
    assert.equal(received.some((packet) => packet.clientId === legacyEntryId && packet.code === 111), false,
      'entering the Mithril Mine must not send the unavailable-group notice');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const occupyId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 2, mineId: 1, flag: 0, itemId: 0, itemCount: 0,
    });
    const occupied = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(occupyId, 807, 'local occupation result')).body,
    );
    assert.equal(Number(occupied.selfData.mineId), 1);
    assert.equal(Number(occupied.todayOccupyTimes), 1);

    // A fresh snapshot shows the mine occupied by this account.
    const snapshotId = send(9071, gameProto.dragoncrystal.DragonCrystalMineReq, {
      op: 0, mineId: 0, flag: 0, itemId: 0, itemCount: 0,
    });
    const snapshot = gameProto.dragoncrystal.DragonCrystalRoomRes.decode(
      (await waitPacket(snapshotId, 807, 'local snapshot after occupation')).body,
    );
    assert.equal(snapshot.mineList.length, 60);
    assert.equal(Number(snapshot.selfData.mineId), 1);
    const occupiedMine = snapshot.mineList.find((mine) => Number(mine.mineId) === 1);
    assert.ok(occupiedMine && occupiedMine.occupied, 'the occupied mine is marked occupied in the room');
    assert.equal(Number(occupiedMine.occupied.fightPower) >= 0, true);
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    await stop(child);
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});
