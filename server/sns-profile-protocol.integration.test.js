'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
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

test('SNS profile update persists editable fields and rejects foreign identity changes', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'sns-profile');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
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
    const login = await registerAndLogin(baseUrl, `snsprofile${Date.now()}`);
    const account = (await login.json()).account;
    const accountId = Number(account.userId);
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, head_id = 17,
      grade = 20, job = 2, sex = 2, game_state = ? WHERE user_id = ?`).run(
      'SNSProfileProbe', JSON.stringify({ tutorialCompletedAt: Date.now(), ownedAvatars: [1000] }), accountId,
    );
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const packets = [];
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      packets.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    });
    let txKey = DEFAULT_KEY.slice();
    let nextClientId = 100;
    const send = (code, type, payload) => {
      const clientId = nextClientId++;
      socket.send(encodePacket(code, clientId, Buffer.from(type.encode(payload).finish()), txKey));
      return clientId;
    };
    const loginId = send(20001, gameProto.player.LoginReqMsg, {
      playerId: accountId, ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => packets.some((packet) => packet.code === 3 && packet.clientId === loginId),
      child, output, 'character login');

    const fullUpdateId = send(15033, gameProto.simple.SNSInfoMsg, {
      userId: accountId,
      nickname: 'ClientAttemptedNickname',
      headId: 99,
      job: 1,
      sex: 1,
      signDesc: '  Looking for friends\n  ',
      birthdayType: 2,
      birthYear: 2001,
      birthMonth: 6,
      birthDay: 15,
      starId: 4,
      bloodType: 3,
      country: 1,
      province: 2,
      city: 3,
    });
    await waitFor(() => packets.some((packet) => packet.clientId === fullUpdateId && packet.code === 4239),
      child, output, 'full SNS profile update');
    const fullUpdate = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === fullUpdateId && packet.code === 4239).body,
    );
    assert.equal(fullUpdate.result, 1);
    assert.deepEqual({
      userId: Number(fullUpdate.snsInfo.userId), nickname: fullUpdate.snsInfo.nickname,
      headId: Number(fullUpdate.snsInfo.headId), job: Number(fullUpdate.snsInfo.job),
      sex: Number(fullUpdate.snsInfo.sex), signDesc: fullUpdate.snsInfo.signDesc,
      birthdayType: Number(fullUpdate.snsInfo.birthdayType), birthYear: Number(fullUpdate.snsInfo.birthYear),
      birthMonth: Number(fullUpdate.snsInfo.birthMonth), birthDay: Number(fullUpdate.snsInfo.birthDay),
      starId: Number(fullUpdate.snsInfo.starId), bloodType: Number(fullUpdate.snsInfo.bloodType),
      country: Number(fullUpdate.snsInfo.country), province: Number(fullUpdate.snsInfo.province),
      city: Number(fullUpdate.snsInfo.city),
    }, {
      userId: accountId, nickname: 'SNSProfileProbe', headId: 17, job: 2, sex: 2,
      signDesc: 'Looking for friends', birthdayType: 2, birthYear: 2001, birthMonth: 6,
      birthDay: 15, starId: 4, bloodType: 3, country: 1, province: 2, city: 3,
    });

    const autoSaveId = send(15033, gameProto.simple.SNSInfoMsg, {
      signDesc: '  Updated\u0000 status  ',
    });
    await waitFor(() => packets.some((packet) => packet.clientId === autoSaveId && packet.code === 4239),
      child, output, 'sign-only profile autosave');
    const autoSave = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === autoSaveId && packet.code === 4239).body,
    );
    assert.equal(autoSave.result, 1);
    assert.equal(autoSave.snsInfo.signDesc, 'Updated  status');
    assert.equal(Number(autoSave.snsInfo.starId), 4, 'sign-only saves preserve other profile fields');

    const rejectedId = send(15033, gameProto.simple.SNSInfoMsg, {
      userId: accountId + 999, signDesc: 'must not save',
    });
    await waitFor(() => packets.some((packet) => packet.clientId === rejectedId && packet.code === 4239),
      child, output, 'foreign profile identity rejection');
    const rejected = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === rejectedId && packet.code === 4239).body,
    );
    assert.equal(rejected.result, 0);
    assert.equal(rejected.snsInfo.signDesc, 'Updated  status');

    const resetId = nextClientId++;
    socket.send(encodePacket(15036, resetId, Buffer.alloc(0), txKey));
    await waitFor(() => packets.some((packet) => packet.clientId === resetId && packet.code === 4239),
      child, output, 'empty-body SNS profile reset');
    const reset = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === resetId && packet.code === 4239).body,
    );
    assert.equal(Number(reset.result), 1);
    assert.equal(Number(reset.snsInfo.userId), accountId);
    assert.equal(reset.snsInfo.nickname, 'SNSProfileProbe');
    assert.equal(Number(reset.snsInfo.headId), 17);
    assert.equal(Number(reset.snsInfo.job), 2);
    assert.equal(Number(reset.snsInfo.sex), 2);
    assert.equal(reset.snsInfo.signDesc, '');
    assert.equal(Number(reset.snsInfo.starId), 0);

    const savedDb = new DatabaseSync(databasePath, { readOnly: true });
    const savedAccount = savedDb.prepare('SELECT nick_name, head_id, job, sex, game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    savedDb.close();
    const savedState = JSON.parse(savedAccount.game_state);
    assert.equal(Object.hasOwn(savedState, 'snsProfile'), false,
      'reset removes the persisted editable SNS profile');
    assert.equal(savedAccount.nick_name, 'SNSProfileProbe');
    assert.equal(Number(savedAccount.head_id), 17);
    assert.equal(Number(savedAccount.job), 2);
    assert.equal(Number(savedAccount.sex), 2);

    // The avatar panel confirms a portrait by sending CH_SNS_UPDATE with
    // only headId set. An owned item avatar (1000, unlocked above) is
    // accepted and persists as both the profile portrait and usingAvatar.
    const avatarId = send(15033, gameProto.simple.SNSInfoMsg, {
      userId: accountId,
      headId: 1000,
    });
    await waitFor(() => packets.some((packet) => packet.clientId === avatarId && packet.code === 4239),
      child, output, 'owned avatar portrait change');
    const avatarUpdate = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === avatarId && packet.code === 4239).body,
    );
    assert.equal(avatarUpdate.result, 1);
    assert.equal(Number(avatarUpdate.snsInfo.headId), 1000);
    const avatarDb = new DatabaseSync(databasePath, { readOnly: true });
    const avatarAccount = avatarDb.prepare('SELECT head_id, game_state FROM accounts WHERE user_id = ?')
      .get(accountId);
    avatarDb.close();
    assert.equal(Number(avatarAccount.head_id), 1000);
    assert.equal(Number(JSON.parse(avatarAccount.game_state).usingAvatar), 1000);

    // An unowned item avatar is ignored, not applied: the portrait stays.
    const unownedId = send(15033, gameProto.simple.SNSInfoMsg, {
      userId: accountId,
      headId: 1001,
    });
    await waitFor(() => packets.some((packet) => packet.clientId === unownedId && packet.code === 4239),
      child, output, 'unowned avatar portrait ignored');
    const unownedUpdate = gameProto.simple.SNSUpdatedMsg.decode(
      packets.find((packet) => packet.clientId === unownedId && packet.code === 4239).body,
    );
    assert.equal(unownedUpdate.result, 1);
    assert.equal(Number(unownedUpdate.snsInfo.headId), 1000, 'unowned portrait is ignored, update still succeeds');

    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else { child.once('exit', resolve); setTimeout(resolve, 2500).unref(); }
    });
  }
});
