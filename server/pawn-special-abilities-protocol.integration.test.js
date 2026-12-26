'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const test = require('node:test');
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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readState(databasePath, userId) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state || '{}');
  } finally {
    db.close();
  }
}

test('troop Enlighten matches displayed quick cost, rerolls max grade, and saves once', {
  timeout: 35000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'pawn-special-abilities-protocol');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${gamePort}`;
  const configPath = path.join(tempRoot, 'realms.json');
  const realmConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'realms.local.json'), 'utf8'));
  realmConfig.realms = [{
    ...realmConfig.realms[0], host: '127.0.0.1', port: gamePort, adminPort, baseUrl,
    dataDir, databaseFile: 'game.sqlite', logDir,
  }];
  fs.writeFileSync(configPath, JSON.stringify(realmConfig));
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      CLIENT_PROTOCOL_VERSION: '4.2.0.0',
      CLIENT_ASSET_VERSION: '4.2.0.3',
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_CONFIG_FILE: configPath,
      WARTUNE_REALM_ID: 'ragezone',
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const received = [];
  let packetError = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket error: ${packetError}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'isolated realm health');
    const login = await registerAndLogin(baseUrl, `pawnability${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const db = new DatabaseSync(databasePath);
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'PawnAbilityProbe', JSON.stringify({
        tutorialCompletedAt: Date.now(),
        gold: 1000000,
        inventory: [],
        mailbox: [],
        troopLevels: { 101: 10110, 102: 10210 },
        troopStock: [{ templateId: 10110, count: 1 }, { templateId: 10210, count: 1 }],
        pawnSpecialAbilities: {
          101: { specialAbility: 110, tempSpecial: 0, blessNum: 7 },
          102: { specialAbility: 201, tempSpecial: 0, blessNum: 4 },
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
      try {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({
          code: packet.readUInt16BE(6),
          clientId: packet.readInt32BE(8),
          body: packet.subarray(20),
        });
      } catch (error) {
        packetError = error.message;
      }
    });

    let txKey = DEFAULT_KEY.slice();
    socket.send(encodePacket(20001, 51, Buffer.from(gameProto.player.LoginReqMsg.encode({
      playerId: userId, ekeys: DEFAULT_KEY,
    }).finish()), txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics,
      'authenticated troop account');

    const configDirectory = path.resolve(__dirname, '..', 'res', 'release', 'config');
    const configFilename = fs.readdirSync(configDirectory)
      .find((filename) => filename.startsWith('t_s_config-') && filename.endsWith('.json'));
    assert.ok(configFilename);
    const releaseConfigRows = JSON.parse(fs.readFileSync(path.join(configDirectory, configFilename), 'utf8'))
      .t_s_config;
    const comprehendCost = Number(releaseConfigRows.find((row) => row.ConfigName === 'Special_Stretgy')
      .ConfigValue);
    assert.ok(comprehendCost > 0);

    const send = (code, payload, clientId) => {
      const body = Buffer.from(gameProto.army.ComprehendMsg.encode(payload).finish());
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const beforeReroll = received.length;
    send(8455, { templateId: 10110, quick: false }, 52);
    await waitFor(() => received.slice(beforeReroll).some((packet) => packet.code === 116
      && packet.clientId === 52)
      && received.slice(beforeReroll).some((packet) => packet.code === 3 && packet.clientId === 52),
    child, diagnostics, 'grade-10 troop Enlighten reroll');
    const rerolledPawn = gameProto.army.ArmyPawnInfoMsg.decode(
      received.find((packet, index) => index >= beforeReroll && packet.code === 116
        && packet.clientId === 52).body,
    );
    assert.equal(Number(rerolledPawn.tempateId), 10110);
    assert.equal(rerolledPawn.specialTempIds, '110');
    assert.ok([120, 130, 140, 150].includes(Number(rerolledPawn.comprehednTempIds)));
    assert.equal(Number(rerolledPawn.blessNum), 7);
    const pendingSpecialId = Number(rerolledPawn.comprehednTempIds);
    const afterReroll = readState(databasePath, userId);
    assert.equal(afterReroll.gold, 1000000 - comprehendCost);
    assert.deepEqual(afterReroll.pawnSpecialAbilities['101'], {
      specialAbility: 110, tempSpecial: pendingSpecialId, blessNum: 7,
    });

    const beforeSave = received.length;
    send(8456, { templateId: 10110, quick: false }, 53);
    await waitFor(() => received.slice(beforeSave).some((packet) => packet.code === 116
      && packet.clientId === 53)
      && received.slice(beforeSave).some((packet) => packet.code === 3 && packet.clientId === 53),
    child, diagnostics, 'grade-10 troop Enlighten save');
    const savedPawn = gameProto.army.ArmyPawnInfoMsg.decode(
      received.find((packet, index) => index >= beforeSave && packet.code === 116
        && packet.clientId === 53).body,
    );
    assert.equal(savedPawn.specialTempIds, String(pendingSpecialId));
    assert.equal(savedPawn.comprehednTempIds, '');
    assert.equal(Number(savedPawn.blessNum), 0);
    const saved = readState(databasePath, userId);
    assert.equal(saved.gold, 1000000 - comprehendCost,
      'saving a pending specialty does not charge a second time');
    assert.deepEqual(saved.pawnSpecialAbilities['101'], {
      specialAbility: pendingSpecialId, tempSpecial: 0, blessNum: 0,
    });

    const beforeQuick = received.length;
    send(8455, { templateId: 10210, quick: true }, 54);
    await waitFor(() => received.slice(beforeQuick).some((packet) => packet.code === 116
      && packet.clientId === 54)
      && received.slice(beforeQuick).some((packet) => packet.code === 3 && packet.clientId === 54),
    child, diagnostics, 'quick Enlighten through the displayed pity cost');
    const quickPawn = gameProto.army.ArmyPawnInfoMsg.decode(
      received.find((packet, index) => index >= beforeQuick && packet.code === 116
        && packet.clientId === 54).body,
    );
    assert.equal(Number(quickPawn.tempateId), 10210);
    assert.equal(quickPawn.specialTempIds, '201');
    const quickSpecialId = Number(quickPawn.comprehednTempIds);
    const quickSpecialRow = JSON.parse(fs.readFileSync(path.join(configDirectory,
      fs.readdirSync(configDirectory).find((filename) => filename.startsWith('t_s_specialtemplate-')
        && filename.endsWith('.json'))), 'utf8')).t_s_specialtemplate
      .find((row) => Number(row.TemplateId) === quickSpecialId);
    assert.ok(quickSpecialRow);
    assert.equal(Number(quickSpecialRow.Grades), 2,
      'the second quick attempt crosses the displayed next-grade pity boundary');
    assert.equal(Number(quickPawn.blessNum), 0,
      'the pity counter resets on the guaranteed grade-up');
    const afterQuick = readState(databasePath, userId);
    assert.equal(afterQuick.gold, 1000000 - comprehendCost * 3,
      'the grade-10 single roll and the two-attempt quick roll charge exactly three rolls total');
    assert.deepEqual(afterQuick.pawnSpecialAbilities['102'], {
      specialAbility: 201, tempSpecial: quickSpecialId, blessNum: 0,
    });

    const beforeQuickSave = received.length;
    send(8456, { templateId: 10210, quick: false }, 55);
    await waitFor(() => received.slice(beforeQuickSave).some((packet) => packet.code === 116
      && packet.clientId === 55)
      && received.slice(beforeQuickSave).some((packet) => packet.code === 3 && packet.clientId === 55),
    child, diagnostics, 'quick-roll specialty save');
    const quickSavedPawn = gameProto.army.ArmyPawnInfoMsg.decode(
      received.find((packet, index) => index >= beforeQuickSave && packet.code === 116
        && packet.clientId === 55).body,
    );
    assert.equal(quickSavedPawn.specialTempIds, String(quickSpecialId));
    assert.equal(quickSavedPawn.comprehednTempIds, '');

    const beforeSingle = received.length;
    send(8455, { templateId: 10210, quick: false }, 56);
    await waitFor(() => received.slice(beforeSingle).some((packet) => packet.code === 116
      && packet.clientId === 56)
      && received.slice(beforeSingle).some((packet) => packet.code === 3 && packet.clientId === 56),
    child, diagnostics, 'single lower-grade Enlighten roll');
    const singlePawn = gameProto.army.ArmyPawnInfoMsg.decode(
      received.find((packet, index) => index >= beforeSingle && packet.code === 116
        && packet.clientId === 56).body,
    );
    assert.equal(Number(singlePawn.tempateId), 10210);
    assert.ok(Number(singlePawn.comprehednTempIds) > 0);
    assert.equal(Number(singlePawn.blessNum), 1,
      'one ordinary roll increments the lower-grade pity counter once');
    const afterSingle = readState(databasePath, userId);
    assert.equal(afterSingle.gold, 1000000 - comprehendCost * 4,
      'single, quick, and max-grade rolls charge four total displayed attempts');
    assert.equal(afterSingle.pawnSpecialAbilities['102'].blessNum, 1);
    assert.equal(packetError, '');
  } finally {
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 2000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
});
