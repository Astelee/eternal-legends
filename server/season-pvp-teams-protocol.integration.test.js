'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const REALM_TOKEN = 'season-pvp-teams-test-shared-token';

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

async function waitFor(predicate, child, label, diagnostics, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`${label}: process exited: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('C_LANDER_RANK_REQ local team roster operations reach the real coordinator', {
  timeout: 40000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-season-pvp-team-protocol-'));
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
  const spawnOptions = { cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'] };
  const coordinatorChild = spawn(process.execPath, [path.join(__dirname, 'interrealm-coordinator.js')], {
    ...spawnOptions,
    env: {
      ...process.env,
      WARTUNE_REALM_CONFIG_FILE: realmConfigPath,
      WARTUNE_COORDINATOR_HOST: '127.0.0.1',
      WARTUNE_COORDINATOR_PORT: String(coordinatorPort),
      WARTUNE_COORDINATOR_DATA_FILE: coordinatorDbPath,
      WARTUNE_INTERREALM_SECRET: REALM_TOKEN,
    },
  });
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    ...spawnOptions,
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
  });
  let coordinatorOutput = '';
  let output = '';
  for (const [processChild, sink] of [[coordinatorChild, 'coordinator'], [child, 'realm']]) {
    processChild.stdout.setEncoding('utf8').on('data', (chunk) => {
      if (sink === 'coordinator') coordinatorOutput += chunk;
      else output += chunk;
    });
    processChild.stderr.setEncoding('utf8').on('data', (chunk) => {
      if (sink === 'coordinator') coordinatorOutput += chunk;
      else output += chunk;
    });
  }
  let socket;
  try {
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${coordinatorPort}/health`)).ok; } catch { return false; }
    }, coordinatorChild, 'isolated coordinator health', () => coordinatorOutput);
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, 'isolated realm health', () => output);

    const login = await registerAndLogin(gameBase, `season-pvp-team-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const received = [];
    const packetErrors = [];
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
    const send = (payload) => {
      const clientId = nextClientId++;
      const body = Buffer.from(gameProto.gamebox.SeasonPvpReqMsg.encode(payload).finish());
      socket.send(encodePacket(9080, clientId, body, txKey));
      return clientId;
    };
    const sendLogin = () => {
      const clientId = nextClientId++;
      const body = Buffer.from(gameProto.player.LoginReqMsg.encode({
        playerId: account.userId, ekeys: DEFAULT_KEY,
      }).finish());
      socket.send(encodePacket(20001, clientId, body, txKey));
      txKey = DEFAULT_KEY.slice();
      return clientId;
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => received.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\nreceived: ${received.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return received.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    const loginId = sendLogin();
    await waitPacket(loginId, 3, 'game login');

    const createId = send({ op: 1, teamName: 'Audit Roster' });
    const createdResponse = gameProto.gamebox.SeasonPvpTeamTotalMsg.decode(
      (await waitPacket(createId, 832, 'create team snapshot')).body,
    );
    assert.equal(Number(createdResponse.op), 7);
    assert.equal(createdResponse.teamInfos.length, 1);
    const createdTeam = createdResponse.teamInfos[0];
    assert.equal(createdTeam.teamName, 'Audit Roster');
    assert.equal(Number(createdTeam.leaderId), Number(account.userId));
    assert.equal(Number(createdTeam.num), 1);
    assert.equal(createdTeam.members.length, 1);
    assert.equal(Number(createdTeam.members[0].userId), Number(account.userId));

    const coordinatorDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
    const storedTeam = coordinatorDb.prepare(`SELECT team_id,realm_id,leader_user_id,team_name,
      members_json FROM season_pvp_teams WHERE team_id=?`).get(createdTeam.teamId);
    coordinatorDb.close();
    assert.ok(storedTeam, 'team create persists in the shared coordinator database');
    assert.equal(storedTeam.realm_id, 'ragezone');
    assert.equal(Number(storedTeam.leader_user_id), Number(account.userId));
    assert.equal(storedTeam.team_name, 'Audit Roster');

    const selfInfoId = send({ op: 11 });
    const selfInfo = gameProto.gamebox.SeasonPvpTeamTotalMsg.decode(
      (await waitPacket(selfInfoId, 832, 'self-team info snapshot')).body,
    );
    assert.equal(Number(selfInfo.op), 11);
    assert.equal(selfInfo.teamInfos[0].teamId, createdTeam.teamId);
    const applications = gameProto.gamebox.SeasonPvpTeamInviteTotalMsg.decode(
      (await waitPacket(selfInfoId, 825, 'self-team applications snapshot')).body,
    );
    assert.equal(applications.inviteInfos.length, 0);
    assert.equal(Boolean(applications.isLeader), true);

    const listId = send({ op: 6, teamName: 'audit' });
    const listed = gameProto.gamebox.SeasonPvpTeamTotalMsg.decode(
      (await waitPacket(listId, 832, 'filtered team list')).body,
    );
    assert.equal(Number(listed.op), 6);
    assert.equal(listed.teamInfos.length, 1);
    assert.equal(listed.teamInfos[0].teamId, createdTeam.teamId);

    const dissolveId = send({ op: 10 });
    const dissolved = gameProto.gamebox.SeasonPvpTeamTotalMsg.decode(
      (await waitPacket(dissolveId, 832, 'dissolve team snapshot')).body,
    );
    assert.equal(Number(dissolved.op), 7);
    assert.equal(dissolved.teamInfos.length, 0);
    const afterDb = new DatabaseSync(coordinatorDbPath, { readOnly: true });
    const remaining = Number(afterDb.prepare('SELECT COUNT(*) AS count FROM season_pvp_teams').get().count);
    afterDb.close();
    assert.equal(remaining, 0, 'leader dissolution removes the team from the shared coordinator');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    for (const processChild of [child, coordinatorChild]) {
      if (processChild.exitCode !== null || processChild.signalCode !== null) continue;
      processChild.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (processChild.exitCode === null) processChild.kill('SIGKILL');
        }, 2500);
        timer.unref();
        processChild.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});
