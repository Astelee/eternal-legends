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

function readState(databasePath, userId) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state || '{}');
  } finally {
    db.close();
  }
}

test('Monthly Pass request covers panel snapshots, daily claims, and exact-once settlement', {
  timeout: 45000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-monthly-pass-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.0.3',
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
    const login = await registerAndLogin(gameBase, `monthpass${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const now = Date.now();
    const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
    const expiresAt = now + 30 * 86_400_000;
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 81,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'MonthlyPassProbe', JSON.stringify({
        tutorialCompletedAt: now,
        gold: 0,
        balens: 0,
        boundBalens: 3,
        vipGp: 0,
        vipGrade: 0,
        inventory: [],
        mailbox: [],
        monthlyPasses: {
          1: { expiresAt, lastClaimDate: yesterday },
          2: { expiresAt, lastClaimDate: yesterday },
          10: { expiresAt, lastClaimDate: yesterday },
        },
      }), userId,
    );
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
    const send = (payload, clientId) => {
      const body = Buffer.from(gameProto.active.MonthCardReqMsg.encode(payload).finish());
      socket.send(encodePacket(8783, clientId, body, txKey));
    };
    const request = async (payload, clientId, label) => {
      const from = received.length;
      send(payload, clientId);
      await waitFor(() => received.slice(from).some((packet) => packet.code === 4698
        && packet.clientId === clientId), child, diagnostics, label);
      return gameProto.active.MonthCardRsp.decode(
        received.find((packet, index) => index >= from && packet.code === 4698
          && packet.clientId === clientId).body,
      );
    };
    const loginBody = Buffer.from(gameProto.player.LoginReqMsg.encode({
      playerId: userId,
      ekeys: DEFAULT_KEY,
    }).finish());
    socket.send(encodePacket(20001, 51, loginBody, txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 553), child, diagnostics,
      'authenticated game session');

    const basicInfo = await request({ op: 1 }, 52, 'Basic and Premium pass panel snapshot');
    assert.deepEqual(basicInfo.info.map((entry) => Number(entry.cardType)), [1, 2]);
    assert.ok(basicInfo.info.every((entry) => entry.isPay && !entry.isReceive));

    const basicClaim = await request({ op: 2 }, 53, 'Basic pass daily claim');
    assert.equal(basicClaim.info.find((entry) => Number(entry.cardType) === 1).isReceive, true);
    assert.equal(readState(databasePath, userId).boundBalens, 78,
      'the configured Basic daily reward adds 75 bound Balens exactly once');
    await request({ op: 2 }, 54, 'duplicate Basic pass daily claim');
    assert.equal(readState(databasePath, userId).boundBalens, 78,
      'a same-day duplicate does not credit a second reward');

    await request({ op: 3 }, 55, 'Premium pass daily claim');
    assert.equal(readState(databasePath, userId).boundBalens, 378,
      'the configured Premium daily reward adds 300 bound Balens');

    const rareInfo = await request({ op: 4 }, 56, 'Rare Weapon pass panel snapshot');
    assert.equal(Number(rareInfo.mainType), 2);
    assert.equal(Number(rareInfo.info[0].cardType), 10);
    assert.equal(rareInfo.info[0].isPay, true);

    const rareClaim = await request({ op: 5, cardType: 10 }, 57, 'Rare Weapon pass daily claim');
    assert.equal(rareClaim.info[0].isReceive, true);
    const afterRareClaim = readState(databasePath, userId);
    assert.ok(afterRareClaim.inventory.some((entry) => entry.templateId === 208301 && entry.count === 1));
    assert.ok(afterRareClaim.inventory.some((entry) => entry.templateId === 2273250 && entry.count === 15));
    assert.ok(afterRareClaim.inventory.some((entry) => entry.templateId === 9020001 && entry.count === 200));
    const rareInventoryAfterFirstClaim = structuredClone(afterRareClaim.inventory);
    await request({ op: 5, cardType: 10 }, 58, 'duplicate Rare Weapon pass daily claim');
    assert.deepEqual(readState(databasePath, userId).inventory, rareInventoryAfterFirstClaim,
      'a same-day duplicate does not deliver another rare pass reward');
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
