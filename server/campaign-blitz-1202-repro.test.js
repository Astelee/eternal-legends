'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;

const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function calculateChecksum(packet) {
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

function encodeGamePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(calculateChecksum(packet), 4);
  return encryptPacket(packet, key);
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

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated Blitz server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('isolated Blitz server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Blitz on 1202 with Mystery Box and a full bag settles and confirms', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'campaign-blitz-1202');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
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
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let socket;
  let database;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'campaign-blitz-1202');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.weary = 250;
    gameState.tutorialCompletedAt = Date.now();
    // 1201 cleared so 1202 is available.
    gameState.completedCampaignIds = [1103, 1104, 1105, 1201];
    gameState.starterKitGranted = true;
    // Full bag: capacity 100 base + 300 bonus = 400, filled with 400 slots
    // (399 filler stacks + one Skeleton Key stack), so Blitz rewards must
    // fall back to mail.
    gameState.bagCount = 300;
    const inventory = [];
    for (let i = 0; i < 399; i += 1) {
      inventory.push({ id: i + 1, templateId: 2040105, count: 1, bagType: 1, objectId: 0, pos: i, bind: true });
    }
    inventory.push({ id: 400, templateId: 208005, count: 50, bagType: 1, objectId: 0, pos: 399, bind: true });
    gameState.inventory = inventory;
    database.prepare('UPDATE accounts SET grade = 160, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();
    database = null;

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
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20), bodyLength: packet.length });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 45;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, 'gateway login');

    const sendSweep = (opType, count = 0, campaignId = 1202, openSecretBox = false) => send(
      8528, gameProto.campaign.CampaignSweepReq,
      { sweepType: 1, opType, campaignId, count, enterType: 1, openSecretBox },
    );
    const readSweepResponses = (from) => received.slice(from)
      .filter((packet) => packet.code === 4425)
      .map((packet) => gameProto.campaign.CampaignSweepRsp.decode(packet.body));

    let from = received.length;
    sendSweep(1, 2, 1202, true);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 1),
      child, '1202 Mystery Box start');
    // Poll like the bundled client does while the Blitz runs.
    sendSweep(3, 2, 1202, true);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 10),
      child, '1202 Mystery Box settlement', 15000);
    const settled = readSweepResponses(from);
    console.log('1202 statuses:', settled.map((entry) => entry.status).join(','));
    const last = settled[settled.length - 1];
    console.log('1202 final result types:', (last.result || []).map((r) => r.type).join(','));
    assert.equal(settled.filter((entry) => entry.status === 10).length, 1, 'exactly one status 10');

    from = received.length;
    sendSweep(4, 2, 1202, true);
    await waitForPackets(received, (packets) => readSweepResponses(from).some((entry) => entry.status === 9),
      child, '1202 confirm ack');

    database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const updated = JSON.parse(database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state);
    console.log('1202 sweep:', updated.campaignSweep.status,
      'ack:', !!updated.campaignSweep.resultAcknowledgedAt,
      'delivered:', !!updated.campaignSweep.resultDeliveredAt,
      'weary:', updated.weary);
    assert.equal(updated.campaignSweep.status, 'complete');
    assert.ok(updated.campaignSweep.resultAcknowledgedAt);
    database.close();
    database = null;

    assert.deepEqual(packetErrors, []);
  } finally {
    database?.close();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2500);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
