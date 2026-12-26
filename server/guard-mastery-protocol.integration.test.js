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
  await new Promise((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readSavedState(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    return JSON.parse(row.game_state || '{}');
  } finally {
    database.close();
  }
}

test('Guard Mastery packet sends initial state and consumes Dust only after a valid expertise upgrade', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-guard-mastery-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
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
  const received = [];
  const packetErrors = [];
  let socket;
  const diagnostics = () => `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}`
    + `\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated server health');
    const login = await registerAndLogin(gameBase, `guard-mastery-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const setup = new DatabaseSync(databasePath);
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      gold: 7500000,
      inventory: [
        { id: 1, templateId: 209101, count: 101, bagType: 1, objectId: 0, pos: 0 },
        { id: 2, templateId: 2272011, count: 150, bagType: 1, objectId: 0, pos: 1 },
        { id: 3, templateId: 2271001, count: 5, bagType: 1, objectId: 0, pos: 2 },
        { id: 4, templateId: 2269002, count: 40, bagType: 1, objectId: 0, pos: 3 },
      ],
      guardMasteryGuards: [],
    };
    setup.prepare('UPDATE accounts SET grade = 30, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(state), Number(account.userId));
    setup.close();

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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3)
      && received.some((packet) => packet.code === 4919)
      && received.some((packet) => packet.code === 4944)
      && received.some((packet) => packet.code === 5), child, diagnostics, 'login Guard Mastery state');
    const initialPlayerInfo = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.code === 3).body,
    );
    let allInfo = gameProto.carnival.GuardTotalInfoMsg.decode(
      received.find((packet) => packet.code === 4919).body,
    );
    assert.equal(allInfo.guard.length, 0, 'the initial push is valid for an account without unlocked Guards');

    let start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 1, guardId: 1 }, 52);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'Guard unlock');
    let guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.guardId, 1);
    assert.equal(guard.equipInfos.length, 8);
    let saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => item.templateId === 209101).count, 51);
    assert.equal(saved.guardMasteryGuards[0].guardId, 1);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 0 }, 59);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4919),
      child, diagnostics, 'query Guard roster');
    allInfo = gameProto.carnival.GuardTotalInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4919).body,
    );
    assert.equal(allInfo.guard.length, 1);
    assert.equal(allInfo.guard[0].guardId, 1);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 5, guardId: 1, newSkillId: 10010101 }, 61);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'learn first Guard skill rank');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.skills, '10010101');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 7000000);
    assert.equal(saved.inventory.find((item) => item.templateId === 2269002).count, 35);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 8, guardId: 1, sonTypes: '100101,-1' }, 65);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 113),
      child, diagnostics, 'select learned Guard skill');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.firstKey, '100101,-1');

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 5, guardId: 1, oldSkillId: 10010101, newSkillId: 10010102 }, 62);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'upgrade Guard skill rank');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.skills, '10010102');
    assert.equal(guard.firstKey, '100101,-1', 'the selected combat skill SonType should survive rank upgrades');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 6300000);
    assert.equal(saved.inventory.find((item) => item.templateId === 2269002).count, 28);

    const beforeSkippedRank = structuredClone(saved);
    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 5, guardId: 1, oldSkillId: 10010102, newSkillId: 10010104 }, 63);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 111),
      child, diagnostics, 'reject skipped Guard skill rank');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, beforeSkippedRank.gold);
    assert.deepEqual(saved.inventory, beforeSkippedRank.inventory,
      'a skipped rank must not consume materials');
    assert.equal(saved.guardMasteryGuards[0].skills, '10010102');

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 5, guardId: 1, newSkillId: 10010103 }, 64);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 113),
    child, diagnostics, 'upgrade Guard skill with implicit previous rank');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.skills, '10010103');
    assert.equal(guard.firstKey, '100101,-1');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 5400000);
    assert.equal(saved.inventory.find((item) => item.templateId === 2269002).count, 19);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 13, targetId: account.userId, guardId: 1 }, 60);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4937),
      child, diagnostics, 'inspect Guard profile');
    const inspected = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4937).body,
    );
    assert.equal(inspected.guardId, 1);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, {
      op: 11,
      challengePos: '1,-1,-1,-1,-1,-1',
      fightIndex: '1,-1,-1',
    }, 57);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4944)
      && received.slice(start).some((packet) => packet.code === 5),
    child, diagnostics, 'save Guard formations');
    const challenge = gameProto.carnival.ChallengeGuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4944).body,
    );
    assert.equal(challenge.chaPos, '1,-1,-1,-1,-1,-1');
    assert.equal(challenge.fightIndex, '1,-1,-1');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardChallengePos, challenge.chaPos);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg,
      { op: 16, guardId: 1, equipType: 1 }, 58);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3 && packet.clientId === 58),
    child, diagnostics, 'resolve Guard fragments');
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.inventory.find((item) => item.templateId === 209101).count, 50);
    assert.equal(saved.inventory.find((item) => item.templateId === 208099).count, 150);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 12, guardId: 1, isFight: true }, 53);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 4919)
      && received.slice(start).some((packet) => packet.code === 3 && packet.clientId === 53),
    child, diagnostics, 'set Guard active');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.isFight, true);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.guardMasteryGuards[0].isFight, true,
      'the active Guard assignment must be persisted before its rating is included');
    const activatedPlayerInfo = gameProto.player.PlayerMsg.decode(
      received.slice(start).find((packet) => packet.code === 3 && packet.clientId === 53).body,
    );
    const activeRoster = gameProto.carnival.GuardTotalInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4919).body,
    );
    assert.ok(activeRoster.guard[0].fighting > 0,
      `the active Guard roster should contain the calculated rating (got ${activeRoster.guard[0].fighting})`);
    assert.ok(activatedPlayerInfo.fightingCapacity > initialPlayerInfo.fightingCapacity,
      `activating a Guard should push its rating into the character Battle Rating `
        + `(before ${initialPlayerInfo.fightingCapacity}, after ${activatedPlayerInfo.fightingCapacity}, `
        + `guard rating ${guard.fighting})`);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 2, guardId: 1 }, 55);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => received.slice(start).some((p) => p.code === 3)),
    child, diagnostics, 'Guard star-up');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.guardStar, 1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 4400000);
    assert.equal(saved.inventory.find((item) => item.templateId === 209101), undefined);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 4, guardId: 1, equipType: 7 }, 56);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'Guard equipment strengthening');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.equipInfos.find((equip) => equip.equipType === 7).equipLv, 1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 4320000);
    assert.equal(saved.inventory.find((item) => item.templateId === 2271001), undefined);

    start = received.length;
    send(9057, gameProto.carnival.GuardReqInfoMsg, { op: 14, guardId: 1 }, 54);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 4918)
      && received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'Dust of Battle expertise');
    guard = gameProto.carnival.GuardInfoMsg.decode(
      received.slice(start).find((packet) => packet.code === 4918).body,
    );
    assert.equal(guard.talentLv, 1);
    saved = readSavedState(databasePath, account.userId);
    assert.equal(saved.gold, 3320000);
    assert.equal(saved.inventory.find((item) => item.templateId === 2272011).count, 50);
    assert.equal(saved.guardMasteryGuards[0].talentLv, 1);
    assert.equal(packetErrors.length, 0, diagnostics());
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
