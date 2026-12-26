'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const fs = require('node:fs');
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
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, output, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${output()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

test('Guild Battle order list returns the ordered coordinator roster', { timeout: 30000 }, async (t) => {
  const tempRoot = createTestWorkspace(t, 'guild-battle-order-list');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const coordinatorPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const coordinatorUrl = `http://127.0.0.1:${coordinatorPort}`;
  const token = 'guild-battle-test-token-at-least-24-chars';
  const coordinatorRequests = [];
  const registrations = [
    {
      eventId: 'provided-by-server', realmId: 'ragezone1', entityId: 'ragezone1:44',
      displayName: 'Cross Realm Guild', createdAt: 100,
      registration: {
        guildId: 'ragezone1:44', guildName: 'Cross Realm Guild', memberCount: 2,
        leaderUserId: '204', roster: [
          { id: '204', name: 'Cross Leader', fightingCapacity: 1200 },
          { id: '205', name: 'Member Two', fightingCapacity: 800 },
        ],
      },
    },
    {
      eventId: 'provided-by-server', realmId: 'ragezone', entityId: 'ragezone:1',
      displayName: 'Local League', createdAt: 200,
      registration: {
        guildId: 'ragezone:1', guildName: 'Local League', memberCount: 2,
        leaderUserId: 'replace-after-account-creation', roster: [
          { id: 'replace-after-account-creation', name: 'Local Captain', fightingCapacity: 3000 },
          { id: '102', name: 'Local Mate', fightingCapacity: 2500 },
        ],
      },
    },
  ];
  const coordinator = http.createServer((request, response) => {
    coordinatorRequests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      realm: request.headers['x-wartune-realm'],
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, registrations }));
  });
  await new Promise((resolve, reject) => {
    coordinator.once('error', reject);
    coordinator.listen(coordinatorPort, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => coordinator.close(resolve)));

  const realmConfigPath = path.join(tempRoot, 'realms.json');
  fs.writeFileSync(realmConfigPath, JSON.stringify({
    guildBattleEntryLeadMs: 300000,
    groups: [{ id: 'nearby-1', scope: 'regional', realmIds: ['ragezone', 'ragezone1'] }],
    realms: [
      {
        id: 'ragezone', siteId: 1, name: 'RageZone', host: '127.0.0.1',
        port, adminPort, baseUrl, priority: 100, dataDir: 'data',
        databaseFile: 'game.sqlite', logDir: 'logs',
      },
      {
        id: 'ragezone1', siteId: 2, name: 'RageZone1', host: '127.0.0.1',
        port: port + 1, adminPort: adminPort + 1, baseUrl: 'http://127.0.0.1:1',
        priority: 200, dataDir: 'data2', databaseFile: 'main1.sqlite', logDir: 'logs2',
      },
    ],
  }));

  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_REALM_MODE: 'multi',
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_COORDINATOR_URL: coordinatorUrl,
      WARTUNE_INTERREALM_TOKEN: token,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_COORDINATOR_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let outputText = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { outputText += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { outputText += chunk; });
  const output = () => outputText;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, output, 'isolated server health');
    const login = await registerAndLogin(baseUrl, `guildorder${Date.now()}`);
    assert.equal(login.status, 200);
    const account = (await login.json()).account;
    const userId = Number(account.userId);
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = 'Local Captain', grade = 30,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      JSON.stringify({ tutorialCompletedAt: Date.now(), weary: 120 }), userId,
    );
    const guildInsert = db.prepare(`INSERT INTO local_guilds
      (name, creator_id, leader_id, level, wealth, created_at, updated_at)
      VALUES ('Local League', ?, ?, 5, 600, ?, ?)`)
      .run(userId, userId, Date.now(), Date.now());
    const guildId = Number(guildInsert.lastInsertRowid);
    db.prepare(`INSERT INTO local_guild_members (guild_id, user_id, role, offer, joined_at)
      VALUES (?, ?, 0, 0, ?)`).run(guildId, userId, Date.now());
    // Keep the mock coordinator's entity ID aligned with this isolated database's guild row.
    registrations[1].entityId = `ragezone:${guildId}`;
    registrations[1].registration.guildId = `ragezone:${guildId}`;
    registrations[1].registration.leaderUserId = String(userId);
    registrations[1].registration.roster[0].id = String(userId);
    db.close();

    const received = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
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
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
    });
    let txKey = DEFAULT_KEY.slice();
    socket.send(encodePacket(20001, 51,
      Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: userId, ekeys: DEFAULT_KEY }).finish()), txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3 && packet.clientId === 51),
      child, output, 'authenticated character session');

    socket.send(encodePacket(8477, 52, Buffer.alloc(0), txKey));
    await waitFor(() => received.some((packet) => packet.code === 4379 && packet.clientId === 52),
      child, output, 'Guild Battle roster response');
    const responsePacket = received.find((packet) => packet.code === 4379 && packet.clientId === 52);
    const roster = gameProto.guildcampaign.GuildChallengeOrderListMsg.decode(responsePacket.body);
    assert.equal(roster.info.length, 2);
    assert.deepEqual(roster.info.map((entry) => entry.name), ['Cross Realm Guild', 'Local League']);
    assert.deepEqual(roster.info.map((entry) => Number(entry.order)), [1, 2]);
    assert.deepEqual(roster.info.map((entry) => Number(entry.id)), [44, guildId]);
    assert.deepEqual(roster.info.map((entry) => Number(entry.count)), [2, 2]);
    assert.deepEqual(roster.info.map((entry) => Number(entry.power)), [2000, 5500]);
    assert.deepEqual(roster.info.map((entry) => entry.chairmanName), ['Cross Leader', 'Local Captain']);
    assert.equal(roster.guildName, 'Local League');
    assert.equal(Number(roster.guildGrade), 5);
    assert.equal(Number(roster.guildOffer), 600);
    assert.equal(Number(roster.guildOrder), 2);
    assert.equal(Number(roster.guildFighPower), 5500);
    assert.deepEqual(roster.challenge, []);
    assert.ok(coordinatorRequests.some((request) => request.method === 'GET'
      && request.url.includes('/v1/events/') && request.url.includes('/registrations?groupId=nearby-1')
      && request.authorization === `Bearer ${token}` && request.realm === 'ragezone'),
    'the request queries the authorized local realm group registration roster');
  } finally {
    if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
