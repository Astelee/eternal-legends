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

async function waitFor(predicate, child, diagnostics, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('consortium voting-list request is safely consumed without inventing shared roster state', {
  timeout: 25000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'guild-voting-list');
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitFor(() => {
      try { return (fs.existsSync(path.join(dataDir, 'game.sqlite'))); } catch { return false; }
    }, child, diagnostics, 'local database initialization', 12000);
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'local server health', 12000);

    const login = await registerAndLogin(baseUrl, `guild-vote-probe-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, schema, payload) => {
      const body = schema ? Buffer.from(schema.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 31, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics,
      'authenticated gateway game login');
    await new Promise((resolve) => setTimeout(resolve, 200));

    const beforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const before = beforeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    beforeDb.close();

    send(8241, null, null);
    await waitFor(() => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const events = db.prepare(`SELECT details_json FROM events
          WHERE name = 'local-service-ignored' ORDER BY id DESC LIMIT 10`).all();
        return events.some((row) => {
          const event = JSON.parse(row.details_json || '{}');
          return Number(event.code) === 8241
            && event.service === 'guild-consortia'
            && event.operation === 'voting-list'
            && event.reason === 'shared-guild-consortia-service-unavailable'
            && Number(event.payloadBytes) === 0;
        });
      } finally { db.close(); }
    }, child, diagnostics, 'typed non-mutating voting-list fallback event');
    await new Promise((resolve) => setTimeout(resolve, 100));

    const afterDb = new DatabaseSync(databasePath, { readOnly: true });
    const after = afterDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state;
    const eventRows = afterDb.prepare(`SELECT name, details_json FROM events
      WHERE json_extract(details_json, '$.code') = 8241 ORDER BY id`).all();
    afterDb.close();

    assert.equal(after, before, 'the request does not mutate character progression or rewards');
    assert.equal(eventRows.some((row) => row.name === 'protocol-unhandled'), false,
      'the request is explicitly routed instead of falling through as unhandled');
    assert.equal(received.some((packet) => packet.code === 111), false,
      'the unavailable shared roster does not fabricate a service result');
    assert.equal(socket.readyState, WebSocket.OPEN, 'the unsupported roster request keeps the session open');
    assert.deepEqual(packetErrors, [], diagnostics());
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
  }
});
