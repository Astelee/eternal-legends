'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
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
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, packets, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${diagnostics()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Outer Temple Mystery Box uses a Skeleton Key only on accepted claim and refreshes the map and bag', {
  timeout: 35000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-temple-box-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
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
  const packets = [];
  const packetErrors = [];
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, packets, child, diagnostics, 'health endpoint');
    const registration = await registerAndLogin(base, `temple-box-${Date.now()}`);
    assert.equal(registration.status, 200);
    const { account } = await registration.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const gameState = {
      tutorialCompletedAt: Date.now(),
      completedCampaignIds: [1002],
      weary: 100,
      inventory: [{
        id: 1, templateId: 208005, count: 2, bagType: 1, objectId: 0, pos: 0, bind: true,
      }],
    };
    db.prepare('UPDATE accounts SET grade = 9, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), Number(account.userId));
    db.close();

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
        packets.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, proto, payload, clientId = 21) => {
      socket.send(encodePacket(code, clientId,
        Buffer.from(proto.encode(payload).finish()), txKey));
    };
    send(20001, gameProto.player.LoginReqMsg,
      { playerId: account.userId, ekeys: DEFAULT_KEY });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => packets.some((packet) => packet.code === 3),
      packets, child, diagnostics, 'player login');

    const beforeEntry = packets.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 1003 });
    await waitFor(() => packets.slice(beforeEntry).some((packet) => packet.code === 127)
      && packets.slice(beforeEntry).some((packet) => packet.code === 129),
    packets, child, diagnostics, 'Temple entry and map nodes');
    const nodeList = gameProto.campaign.CampaignNodeListMsg.decode(
      packets.slice(beforeEntry).find((packet) => packet.code === 127).body,
    );
    assert.ok(nodeList.node.some((node) => Number(node.nodeId) === 103108),
      'the first-map Mystery Box is visible in the native campaign node list');

    send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 1031,
      armyId: account.userId,
      routes: [{ x: 510, y: 1091 }],
      userId: [account.userId],
      serverName: 'Local Realm',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const beforeOpen = packets.length;
    send(8692, gameProto.simple.PropertyMsg, { param1: 103108 });
    await waitFor(() => packets.slice(beforeOpen).some((packet) => packet.code === 5033),
      packets, child, diagnostics, 'native Skeleton Key confirmation');
    const prompt = gameProto.campaign.CampaignConfirmMsg.decode(
      packets.slice(beforeOpen).find((packet) => packet.code === 5033).body,
    );
    assert.equal(Number(prompt.mapId), 1031);
    assert.equal(Number(prompt.nodeId), 103108);
    assert.equal(Number(prompt.itemTempId), 208005);
    assert.equal(Number(prompt.itemCount), 1);
    assert.equal(Number(prompt.type), 0);

    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 1031, paraInt2: 103108, paraBool1: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    let verifyDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    let persisted = JSON.parse(verifyDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    verifyDb.close();
    assert.equal(persisted.inventory.find((item) => Number(item.templateId) === 208005).count, 2,
      'declining the confirmation never consumes a key');
    assert.ok(persisted.templeIbalizeOuter.activeRun.pendingMysteryBoxDrops,
      'the roll stays attached to this attempt if confirmation is declined');

    const beforeClaim = packets.length;
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 1031, paraInt2: 103108, paraBool1: true,
    });
    await waitFor(() => packets.slice(beforeClaim).some((packet) => packet.code === 115)
      && packets.slice(beforeClaim).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === 103108
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 8)
      && packets.slice(beforeClaim).some((packet) => packet.code === 127),
    packets, child, diagnostics, 'claim reward, bag update, and box removal');

    verifyDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    persisted = JSON.parse(verifyDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state || '{}');
    verifyDb.close();
    assert.equal(persisted.inventory.find((item) => Number(item.templateId) === 208005).count, 1);
    assert.ok(persisted.templeIbalizeOuter.activeRun.claimedDropNodeIds.includes(103108));
    assert.equal(persisted.templeIbalizeOuter.activeRun.pendingMysteryBoxDrops, null);
    assert.ok(persisted.inventory.some((item) => Number(item.templateId) === 2129001));
    assert.ok(persisted.inventory.some((item) => [2040106, 2040107].includes(Number(item.templateId))));
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timeout = setTimeout(resolve, 2000);
      child.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
