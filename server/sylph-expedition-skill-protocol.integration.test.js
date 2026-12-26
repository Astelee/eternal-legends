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
const { createTestWorkspace } = require('./test-support/test-workspace');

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

function transform(input, key, encrypt) {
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
  return transform(packet, key, true);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitForEvent(databasePath, child, diagnostics, predicate, label) {
  let result;
  await waitFor(() => {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 50').all();
      const row = rows.find((entry) => predicate(entry.name, JSON.parse(entry.details_json || '{}')));
      if (!row) return false;
      result = JSON.parse(row.details_json || '{}');
      return true;
    } finally { database.close(); }
  }, child, diagnostics, label);
  return result;
}

test('Sylph Expedition friend, formation, sweep, stage, and skill requests follow local contracts', {
  timeout: 30000,
}, async (t) => {
  const root = createTestWorkspace(t, 'sylph-expedition-skill');
  const dataDir = path.join(root, 'data');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [port, adminPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '6000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const received = [];
  const packetErrors = [];
  let socket;
  const diagnostics = () => `${output}\nreceived: ${received.map((packet) => packet.code).join(',')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;

  try {
    await waitFor(() => {
      try { return fs.existsSync(databasePath) && child.exitCode === null; } catch { return false; }
    }, child, diagnostics, 'isolated data directory');
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');

    const login = await registerAndLogin(baseUrl, `exp-skill-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const friendLogin = await registerAndLogin(baseUrl, `exp-friend-${Date.now()}`);
    assert.equal(friendLogin.status, 200);
    const { account: friendAccount } = await friendLogin.json();
    const petIds = [1, 2, 3];
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      weary: 200,
      stamina: 200,
      socialFriends: [{ userId: Number(friendAccount.userId), groupId: 2 }],
      sylphs: petIds.map((petId, index) => ({
        petId, templateId: 101101 + index * 100, isFight: index === 0,
      })),
      petChallengeFormation: '1,-1,2,-1,-1,3',
      petChallengeFightIndex: '1,2,3',
      sylphExpedition: { clearedStageIds: [1] },
    };
    const setup = new DatabaseSync(databasePath);
    try {
      setup.prepare('UPDATE accounts SET grade = 160, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(state), Number(account.userId));
      setup.prepare('UPDATE accounts SET grade = 80, has_character = 1, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify({
          ...(friendAccount.gameState || {}),
          tutorialCompletedAt: Date.now(),
          sylphs: [{ petId: 41, templateId: 101101, isFight: true }],
        }), Number(friendAccount.userId));
    } finally { setup.close(); }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transform(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 51;
    const send = (code, proto, payload) => {
      const clientId = nextClientId++;
      const body = Buffer.from(proto.encode(payload).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
      return clientId;
    };
    const loginClientId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.clientId === loginClientId && packet.code === 3),
      child, diagnostics, 'game login');

    const infoClientId = send(9544, gameProto.remotepet.RemotePetOpMsg, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === infoClientId && packet.code === 4964),
      child, diagnostics, 'Sylph Expedition info snapshot');
    const initialInfo = gameProto.remotepet.RemotePetMsg.decode(received.find((packet) =>
      packet.clientId === infoClientId && packet.code === 4964).body);
    assert.equal(Number(initialInfo.userId), Number(account.userId));
    assert.equal(Number(initialInfo.nowIndex), 1,
      'the release-backed snapshot restores the seeded first-stage clear');
    assert.equal(Number(initialInfo.MaxIndex), 2,
      'the snapshot unlocks only the next sequential stage');
    assert.deepEqual(String(initialInfo.pets).split('|').sort(), ['1,1', '2,2', '3,3']);

    const friendListClientId = send(15057, gameProto.remotepet.RemoteFriendPetOpMsg, { op: 1 });
    await waitFor(() => received.some((packet) => packet.clientId === friendListClientId
      && packet.code === 4965), child, diagnostics, 'Expedition friend Sylph list');
    const friendList = gameProto.remotepet.RemoteFriendPetMsg.decode(received.find((packet) =>
      packet.clientId === friendListClientId && packet.code === 4965).body);
    assert.ok(friendList.pets.some((pet) => Number(pet.friendId) === Number(friendAccount.userId)
      && Number(pet.petId) === 41));
    const friendSelectClientId = send(15057, gameProto.remotepet.RemoteFriendPetOpMsg, {
      op: 2, friendId: Number(friendAccount.userId), petId: 41,
    });
    await waitFor(() => received.some((packet) => packet.clientId === friendSelectClientId
      && packet.code === 4966), child, diagnostics, 'Expedition friend Sylph selection');
    const selectedFriendPet = gameProto.pet.PetInfoMsg.decode(received.find((packet) =>
      packet.clientId === friendSelectClientId && packet.code === 4966).body);
    assert.equal(Number(selectedFriendPet.petId), 41);

    const formationClientId = send(9544, gameProto.remotepet.RemotePetOpMsg, {
      op: 2,
      pets: [
        { site: 1, petId: 3, skills: '' },
        { site: 2, petId: 1, skills: '' },
        { site: 3, petId: 2, skills: '' },
        { site: 7, petId: 41, skills: '' },
      ],
      pos: '3,0,1,0,0,2,0,0,0,0,0,0',
      isFirst: true,
    });
    await waitFor(() => received.some((packet) => packet.clientId === formationClientId && packet.code === 4964),
      child, diagnostics, 'Sylph Expedition saved formation snapshot');
    const formationInfo = gameProto.remotepet.RemotePetMsg.decode(received.find((packet) =>
      packet.clientId === formationClientId && packet.code === 4964).body);
    assert.equal(String(formationInfo.pets), '1,3|2,1|3,2|7,41');
    assert.equal(String(formationInfo.pos), '3,0,1,0,0,2,0,0,0,0,0,0');
    const formationDb = new DatabaseSync(databasePath, { readOnly: true });
    const savedFormationState = JSON.parse(formationDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state || '{}');
    formationDb.close();
    assert.deepEqual(savedFormationState.sylphExpedition.petSlots, { 1: 3, 2: 1, 3: 2 });
    assert.deepEqual(savedFormationState.sylphExpedition.friendPet,
      { friendId: Number(friendAccount.userId), petId: 41 });
    assert.equal(savedFormationState.sylphExpedition.isFirst, true);

    const readExpeditionState = () => {
      const database = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return JSON.parse(database.prepare(
          'SELECT game_state FROM accounts WHERE user_id = ?',
        ).get(Number(account.userId)).game_state || '{}');
      } finally { database.close(); }
    };
    const sweepStartClientId = send(9544, gameProto.remotepet.RemotePetOpMsg,
      { op: 7, sweepIndex: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === sweepStartClientId
      && packet.code === 4964), child, diagnostics, 'Expedition sweep start snapshot');
    const sweepStarted = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'sylph-expedition-sweep-started'
        && Number(details.userId) === Number(account.userId)
        && Number(details.targetIndex) === 2,
      'Expedition sweep start event');
    assert.equal(Number(sweepStarted.firstIndex), 2);
    assert.equal(Number(readExpeditionState().sylphExpedition.sweepIndex), 2);

    const sweepCancelClientId = send(9544, gameProto.remotepet.RemotePetOpMsg, { op: 9 });
    await waitFor(() => received.some((packet) => packet.clientId === sweepCancelClientId
      && packet.code === 4964), child, diagnostics, 'Expedition sweep cancel snapshot');
    let sweepState = readExpeditionState();
    assert.equal(Number(sweepState.sylphExpedition.sweepIndex), 0);
    assert.equal(sweepState.sylphExpedition.pendingSweep, null);
    assert.equal(Number(sweepState.weary), 200, 'canceling a sweep spends no stamina');

    const settleSweepStartClientId = send(9544, gameProto.remotepet.RemotePetOpMsg,
      { op: 7, sweepIndex: 2 });
    await waitFor(() => received.some((packet) => packet.clientId === settleSweepStartClientId
      && packet.code === 4964), child, diagnostics, 'Expedition sweep restart snapshot');
    const settleSweepClientId = send(9544, gameProto.remotepet.RemotePetOpMsg, { op: 10 });
    await waitFor(() => received.some((packet) => packet.clientId === settleSweepClientId
      && packet.code === 4967), child, diagnostics, 'Expedition sweep reward packet');
    const sweepFinished = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'sylph-expedition-sweep-finished'
        && Number(details.userId) === Number(account.userId)
        && Number(details.targetIndex) === 2,
      'Expedition sweep settlement event');
    assert.equal(Number(sweepFinished.firstIndex), 2);
    assert.deepEqual(sweepFinished.stages, [2]);
    assert.equal(Number(sweepFinished.staminaSpent), 30);
    assert.ok(Array.isArray(sweepFinished.rewards) && sweepFinished.rewards.length > 0);
    sweepState = readExpeditionState();
    assert.equal(Number(sweepState.weary), 170);
    assert.ok(sweepState.sylphExpedition.clearedStageIds.includes(2));
    assert.equal(Number(sweepState.sylphExpedition.lastOrder), 2);
    const sweepReward = gameProto.remotepet.RemoteItemMsg.decode(received.find((packet) =>
      packet.clientId === settleSweepClientId && packet.code === 4967).body);
    assert.equal(Number(sweepReward.type), 2);
    assert.equal(Number(sweepReward.count), 2);
    const challengeClientId = send(9544, gameProto.remotepet.RemotePetOpMsg,
      { op: 6, index: 2, isSpecial: false });
    await waitFor(() => received.some((packet) => packet.clientId === challengeClientId
      && packet.code === 157), child, diagnostics,
      'stage 2 battle prepare');
    const prepare = gameProto.battle.BattlePrepareMsg.decode(
      received.find((packet) => packet.clientId === challengeClientId && packet.code === 157).body,
    );
    assert.equal(Number(prepare.battleType), 3844);
    assert.equal(Number(prepare.pets.length), 3,
      'Expedition battle includes all three selected Sylph roles');
    const battleId = String(prepare.battleId);

    send(10007, gameProto.battle.LoadOverMsg, { battleId });
    await waitFor(() => received.some((packet) => packet.code === 156), child, diagnostics,
      'Expedition battle start');
    await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-battle-awaiting-player-action'
        && Number(details.userId) === Number(account.userId)
        && details.battleId === battleId,
      'Expedition player action turn');

    send(14001, gameProto.battle.UseSkillMsg, { battleId, heroId: 1, skillId: 1110020 });
    const rejected = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'sylph-expedition-skill-rejected'
        && Number(details.userId) === Number(account.userId)
        && details.battleId === battleId && Number(details.skillId) === 1110020,
      'locked Expedition skill rejection');
    assert.equal(rejected.reason, 'skill-not-unlocked');
    assert.equal(received.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battleId && Number(attack.orderId) === 1110020;
    }), false, 'a locked skill does not create an attack or consume the player turn');

    const start = received.length;
    send(14001, gameProto.battle.UseSkillMsg, { battleId, heroId: 1, skillId: 1110010 });
    await waitFor(() => received.slice(start).some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battleId && Number(attack.orderId) === 1110010;
    }), child, diagnostics, 'release-defined Expedition skill attack');
    const action = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-battle-action'
        && Number(details.userId) === Number(account.userId)
        && details.battleId === battleId && Number(details.skillId) === 1110010,
      'server-accepted Expedition skill action');
    assert.equal(String(action.battleId), battleId);

    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2500).unref();
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});
