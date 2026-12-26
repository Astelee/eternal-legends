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
const REALM_TOKEN = 'cross-bugle-relay-test-token-123456';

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

async function waitFor(predicate, children, diagnostics, label, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    const exited = children.find((child) => child.exitCode !== null);
    if (exited) throw new Error(`${label}: child process exited: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function connectClient(url, clientId, errors) {
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const received = [];
  const rxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
        body: packet.subarray(20) });
    } catch (error) { errors.push(error); }
  });
  const open = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let txKey = DEFAULT_KEY.slice();
  const send = (code, schema, payload = {}) => {
    const body = schema ? Buffer.from(schema.encode(payload).finish()) : Buffer.alloc(0);
    socket.send(encodePacket(code, clientId, body, txKey));
    if (code === 20001) txKey = DEFAULT_KEY.slice();
  };
  return { socket, received, open, send };
}

test('C_SEND_CROSS_BIGBUGLE reaches an authenticated second realm over the coordinator', {
  timeout: 50000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'cross-bugle-relay');
  const dataA = path.join(tempRoot, 'ragezone');
  const dataB = path.join(tempRoot, 'ragezone1');
  const logA = path.join(tempRoot, 'logs-ragezone');
  const logB = path.join(tempRoot, 'logs-ragezone1');
  fs.mkdirSync(dataA, { recursive: true });
  fs.mkdirSync(dataB, { recursive: true });
  const [gamePortA, gamePortB, adminPortA, adminPortB, coordinatorPort] = await Promise.all(
    Array.from({ length: 5 }, () => freePort()),
  );
  const gameUrlA = `http://127.0.0.1:${gamePortA}`;
  const gameUrlB = `http://127.0.0.1:${gamePortB}`;
  const coordinatorUrl = `http://127.0.0.1:${coordinatorPort}`;
  const realmConfigPath = path.join(tempRoot, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    coordinator: { host: '127.0.0.1', port: coordinatorPort },
    realms: [
      { id: 'ragezone', siteId: 1, name: 'RageZone', siteName: 'RageZone', databaseFile: 'game.sqlite',
        baseUrl: gameUrlA, priority: 1 },
      { id: 'ragezone1', siteId: 2, name: 'RageZone1', siteName: 'RageZone1', databaseFile: 'game.sqlite',
        baseUrl: gameUrlB, priority: 2 },
    ],
    groups: [{ id: 'local-pair', realmIds: ['ragezone', 'ragezone1'] }],
  }));

  const commonSpawn = { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] };
  const coordinator = spawn(process.execPath, [path.join(__dirname, 'interrealm-coordinator.js')], {
    ...commonSpawn,
    env: { ...process.env, WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_COORDINATOR_HOST: '127.0.0.1', WARTUNE_COORDINATOR_PORT: String(coordinatorPort),
      WARTUNE_COORDINATOR_DATA_FILE: path.join(tempRoot, 'interrealm.sqlite'),
      WARTUNE_INTERREALM_SECRET: REALM_TOKEN },
  });
  const spawnRealm = (realmId, dataDir, logDir, port, adminPort) => spawn(
    process.execPath, [path.join(__dirname, 'index.js')], {
      ...commonSpawn,
      env: { ...process.env, WARTUNE_DATA_DIR: dataDir, WARTUNE_LOG_DIR: logDir,
        WARTUNE_HOST: '127.0.0.1', WARTUNE_PORT: String(port), WARTUNE_ADMIN_PORT: String(adminPort),
        WARTUNE_REALM_CONFIG_FILE: realmConfigPath, WARTUNE_REALM_MODE: 'multi',
        WARTUNE_REALM_ID: realmId, WARTUNE_COORDINATOR_URL: coordinatorUrl,
        WARTUNE_INTERREALM_TOKEN: REALM_TOKEN },
    },
  );
  const realmA = spawnRealm('ragezone', dataA, logA, gamePortA, adminPortA);
  const realmB = spawnRealm('ragezone1', dataB, logB, gamePortB, adminPortB);
  const children = [coordinator, realmA, realmB];
  const output = new Map(children.map((child) => [child, '']));
  for (const child of children) {
    child.stdout.setEncoding('utf8').on('data', (chunk) => output.set(child, output.get(child) + chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => output.set(child, output.get(child) + chunk));
  }
  const diagnostics = () => children.map((child) => output.get(child)).join('\n');
  const sockets = [];
  const packetErrors = [];

  try {
    await waitFor(async () => {
      try { return (await fetch(`${coordinatorUrl}/health`)).ok; } catch { return false; }
    }, children, diagnostics, 'coordinator health');
    await Promise.all([[gameUrlA, realmA], [gameUrlB, realmB]].map(([url, child]) => waitFor(async () => {
      try { return (await fetch(`${url}/health`)).ok; } catch { return false; }
    }, [coordinator, child], diagnostics, `${url} realm health`)));

    const [loginA, loginB] = await Promise.all([
      registerAndLogin(gameUrlA, `cross-bugle-a-${Date.now()}`),
      registerAndLogin(gameUrlB, `cross-bugle-b-${Date.now()}`),
    ]);
    assert.equal(loginA.status, 200);
    assert.equal(loginB.status, 200);
    const [{ account: accountA }, { account: accountB }] = await Promise.all([loginA.json(), loginB.json()]);

    const senderDbPath = path.join(dataA, 'game.sqlite');
    const seedDb = new DatabaseSync(senderDbPath);
    const row = seedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountA.userId);
    const state = JSON.parse(row.game_state);
    state.tutorialCompletedAt = Date.now();
    state.weary = 120;
    state.inventory = [{ id: 1, templateId: 208025, count: 1, bagType: 1, objectId: 0, pos: 0 }];
    seedDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80, game_state = ?
      WHERE user_id = ?`).run('CrossBugleSender', JSON.stringify(state), accountA.userId);
    seedDb.close();
    const receiverDb = new DatabaseSync(path.join(dataB, 'game.sqlite'));
    receiverDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80
      WHERE user_id = ?`).run('CrossBugleReceiver', accountB.userId);
    receiverDb.close();

    const sender = connectClient(`ws://127.0.0.1:${gamePortA}/ws/game`, 31, packetErrors);
    const receiver = connectClient(`ws://127.0.0.1:${gamePortB}/ws/game`, 32, packetErrors);
    sockets.push(sender.socket, receiver.socket);
    await Promise.all([sender.open, receiver.open]);
    sender.send(20001, gameProto.player.LoginReqMsg, { playerId: accountA.userId, ekeys: DEFAULT_KEY });
    receiver.send(20001, gameProto.player.LoginReqMsg, { playerId: accountB.userId, ekeys: DEFAULT_KEY });
    await waitFor(() => sender.received.some((packet) => packet.code === 3)
      && receiver.received.some((packet) => packet.code === 3), children, diagnostics,
    'sender and receiver game-session login');
    await new Promise((resolve) => setTimeout(resolve, 5500));

    sender.send(15038, gameProto.simple.InfoReqMsg, {
      otherId: accountB.userId, from: 0, otherSite: 'RageZone1',
    });
    await waitFor(() => sender.received.some((packet) => packet.code === 4256 && packet.clientId === 31),
      children, diagnostics, 'realm-qualified online character lookup');
    const remoteProfile = gameProto.simple.FriendInfoMsg.decode(sender.received.find((packet) =>
      packet.code === 4256 && packet.clientId === 31).body);
    assert.equal(Boolean(remoteProfile.result), true);
    assert.equal(Number(remoteProfile.userId), Number(accountB.userId));
    assert.equal(remoteProfile.nickName, 'CrossBugleReceiver');
    assert.ok(Number(remoteProfile.grades) >= 1,
      'remote profile lookup returns a valid character level from published presence');
    assert.equal(Number(remoteProfile.onlineState), 1);
    assert.equal(Number(remoteProfile.relationGp), 0,
      'remote profile lookup does not invent a shared friendship-point ledger');

    const sendId = 31;
    sender.send(8623, gameProto.cross.CrossBigBugleMsg, { content: 'Verified cross-realm greeting' });
    const relayDiagnostics = () => {
      const realmDb = new DatabaseSync(senderDbPath, { readOnly: true });
      const realmEvents = realmDb.prepare(`SELECT name, details_json FROM events ORDER BY id DESC LIMIT 10`)
        .all().map((row) => `${row.name}:${row.details_json}`).join('\n');
      realmDb.close();
      const relayDb = new DatabaseSync(path.join(tempRoot, 'interrealm.sqlite'), { readOnly: true });
      const relayRows = relayDb.prepare(`SELECT sequence,message_type AS kind,realm_id AS origin_realm,payload_json
        FROM interrealm_world_chat ORDER BY sequence DESC LIMIT 5`)
        .all().map((row) => JSON.stringify(row)).join('\n');
      relayDb.close();
      return `${diagnostics()}\nsender packets: ${sender.received
      .map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`
      + `\nreceiver packets: ${receiver.received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`
      + `\nrealm events:\n${realmEvents}\ncoordinator relay rows:\n${relayRows}`;
    };
    await waitFor(() => sender.received.some((packet) => packet.code === 4541 && packet.clientId === sendId)
      && sender.received.some((packet) => packet.code === 115 && packet.clientId === sendId)
      && receiver.received.some((packet) => packet.code === 4541 && packet.clientId === 0),
    children, relayDiagnostics, 'local purchase and remote native broadcast');

    const localMessage = gameProto.cross.CrossBigBugleMsg.decode(sender.received.find((packet) => (
      packet.code === 4541 && packet.clientId === sendId)).body);
    const remoteMessage = gameProto.cross.CrossBigBugleMsg.decode(receiver.received.find((packet) => (
      packet.code === 4541 && packet.clientId === 0)).body);
    const identity = (message) => ({
      content: message.content,
      userId: Number(message.userId),
      serverName: message.serverName,
      nickName: message.nickName,
      isLookInfo: Boolean(message.isLookInfo),
      headId: Number(message.headId),
    });
    assert.deepEqual(identity(remoteMessage), identity(localMessage),
      'remote realm receives the exact native cross-bugle identity and content');
    assert.equal(remoteMessage.content, 'Verified cross-realm greeting');
    assert.equal(Number(remoteMessage.userId), Number(accountA.userId));
    assert.equal(remoteMessage.serverName, 'RageZone');
    assert.equal(remoteMessage.nickName, 'CrossBugleSender');

    const savedDb = new DatabaseSync(senderDbPath, { readOnly: true });
    const savedState = JSON.parse(savedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(accountA.userId).game_state);
    const sentCount = Number(savedDb.prepare(`SELECT COUNT(*) AS count FROM events
      WHERE name = 'cross-bugle-sent' AND json_extract(details_json, '$.userId') = ?`)
      .get(accountA.userId).count);
    savedDb.close();
    assert.equal(savedState.inventory.some((item) => Number(item.templateId) === 208025), false,
      'the sender realm consumes exactly one release bullhorn');
    assert.equal(sentCount, 1);
    assert.deepEqual(packetErrors, []);
    assert.equal(sender.socket.readyState, WebSocket.OPEN);
    assert.equal(receiver.socket.readyState, WebSocket.OPEN);
  } finally {
    for (const socket of sockets) {
      if (socket.readyState < WebSocket.CLOSING) {
        try { socket.close(); } catch {}
      }
    }
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 2500);
        timer.unref();
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  }
});
