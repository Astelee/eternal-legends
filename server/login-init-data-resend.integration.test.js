'use strict';

// Regression test for the "Preparando dados 0%" freeze (Diego, 2 Jan
// 2027): the startup loader (EY, step 2) sends ONE WebSocket request,
// C_LONIG_LOAD_REQ (8224, castle=true), and waits for 10 responses
// counted by the yY batch object. The batch has no timeout, so if the
// first copy's replies are lost on a flaky connection the screen stays
// at "Preparando dados 0%" forever. The server used to answer only the
// FIRST castle request per session (session.initialDataSent guard), so
// even a re-sent request got nothing. The server must now re-send the
// init responses (4153, 4154, 4155, 4156, 4157, 4160, 4173, 4176, 4233,
// 4245, plus the non-counting snapshots) on EVERY castle load request.

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  let lastError = 'server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('the server re-sends the login init responses on every castle load request', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-init-data-resend-'));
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
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const diagnostics = () => output;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const guestResponse = await registerAndLogin(baseUrl, 'init-data-resend-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();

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
        assert.ok(packet.length >= 20, `short protocol packet (${packet.length} bytes)`);
        assert.equal(packet.readUInt16BE(0), 29099, 'protocol packet has the expected magic');
        assert.equal(packet.readUInt16BE(2), packet.length, 'protocol packet length matches');
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet), 'protocol checksum matches');
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = Buffer.from(proto.encode(payload).finish());
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    // The gateway login resets the stream cipher: the encryption key
    // advanced while encoding the login packet, so reset it (same as the
    // quest-announce test) or the server cannot decrypt the next packet.
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    // First castle load request: the 10 init responses arrive.
    const beforeFirstLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { castle: true });
    await waitForPackets(received, (packets) => packets.slice(beforeFirstLoad)
      .some((packet) => packet.code === 4153),
    child, diagnostics, 'first LOAD_CASTLE 4153');
    const firstLoadCodes = received.slice(beforeFirstLoad).map((packet) => packet.code);
    for (const code of [4153, 4154, 4155, 4156, 4157, 4160, 4173, 4176, 4233, 4245]) {
      assert.ok(firstLoadCodes.includes(code), `first load sends ${code}`);
    }

    // Second castle load request (the client's re-send after a stalled
    // batch, or its second copy): the same 10 responses must come again.
    const beforeSecondLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { castle: true });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondLoad)
      .filter((packet) => packet.code === 4153).length >= 1,
    child, diagnostics, 'second LOAD_CASTLE 4153');
    // Give the burst a moment to land, then count the whole second batch.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const secondLoadCodes = received.slice(beforeSecondLoad).map((packet) => packet.code);
    for (const code of [4153, 4154, 4155, 4156, 4157, 4160, 4173, 4176, 4233, 4245]) {
      assert.ok(secondLoadCodes.includes(code), `second load re-sends ${code}`);
    }
    assert.deepEqual(packetErrors, []);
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
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
