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
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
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

function readSavedAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

test('Fate training and Dragon Tattoo requests persist and refresh live client state', {
  timeout: 40000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-fate-tattoo-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const gamePort = await freePort();
  const adminPort = await freePort();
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
    const login = await registerAndLogin(gameBase, `fate-tattoo-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const setup = new DatabaseSync(databasePath);
    try {
      const state = {
        ...(account.gameState || {}),
        tutorialCompletedAt: Date.now(),
        balens: 200,
        boundBalens: 100,
        dragonTattoo: {
          coreStep: 1,
          holes: Array.from({ length: 8 }, (_, hole) => ({
            hole,
            active: hole < 3
              ? { addProperty: hole + 1, addingValue: 50, reduceProperty: 5, reduceValue: -50, stage: 8 }
              : { addProperty: -1, addingValue: 0, reduceProperty: -1, reduceValue: 0, stage: 1 },
            candidate: null,
          })),
        },
        inventory: [
          { id: 1, templateId: 208024, count: 58, bagType: 1, objectId: 0, pos: 0 },
          { id: 2, templateId: 208052, count: 20, bagType: 1, objectId: 0, pos: 1 },
          { id: 3, templateId: 208053, count: 10, bagType: 1, objectId: 0, pos: 2 },
        ],
      };
      setup.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 60,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('FateTattooTester', JSON.stringify(state), Number(account.userId));
    } finally {
      setup.close();
    }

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
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, proto, payload, clientId) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3),
      child, diagnostics, 'login player state');

    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 52);
    await waitFor(() => received.some((packet) => packet.code === 150 && packet.clientId === 52)
      && received.some((packet) => packet.code === 4544 && packet.clientId === 52)
      && received.some((packet) => packet.code === 274 && packet.clientId === 52),
    child, diagnostics, 'login Fate and Tattoo snapshots after army');
    const loginTattoo = gameProto.player.TattooHoleRspMsg.decode(
      received.find((packet) => packet.code === 274 && packet.clientId === 52).body,
    );
    assert.equal(loginTattoo.holeInfo.length, 8);
    assert.equal(Number(loginTattoo.param1), 1);

    send(8628, gameProto.fate.FateEditMsg, {}, 53);
    await waitFor(() => received.some((packet) => packet.code === 4544 && packet.clientId === 53),
      child, diagnostics, 'Fate query');
    const beforeTraining = received.length;
    const heroBeforeFate = gameProto.army.SimpleHeroInfoMsg.decode(
      received.find((packet) => packet.code === 113).body,
    );
    send(8626, gameProto.fate.FateEditMsg, { skillSonType: 2000, useItemCount: 58 }, 54);
    await waitFor(() => received.slice(beforeTraining).some((packet) => packet.code === 4544 && packet.clientId === 54)
      && received.slice(beforeTraining).some((packet) => packet.code === 113)
      && received.slice(beforeTraining).some((packet) => packet.code === 115),
    child, diagnostics, 'Fate training and passive stat refresh');
    const fate = gameProto.fate.FateListMsg.decode(
      received.slice(beforeTraining).find((packet) => packet.code === 4544 && packet.clientId === 54).body,
    );
    const attackFate = fate.fateInfo.find((entry) => Number(entry.fateTypes) === 2000);
    assert.equal(Number(attackFate.grades), 1);
    assert.equal(Number(attackFate.totalGp), 58);
    assert.equal(fate.fateSkills, '2001,2100,');
    const heroAfterFate = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeTraining).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(heroAfterFate.totalPhyAttack) - Number(heroBeforeFate.totalPhyAttack), 100);
    assert.equal(Number(heroAfterFate.totalMagicAttack) - Number(heroBeforeFate.totalMagicAttack), 100);
    assert.equal(Number(heroAfterFate.totalLive) - Number(heroBeforeFate.totalLive), 1000);
    assert.equal(
      Number(heroAfterFate.fightingCapacity) - Number(heroBeforeFate.fightingCapacity),
      405,
      'Fate attack and HP bonuses use the same weights in Battle Rating as in hero stats',
    );

    send(8641, gameProto.fate.FateEditMsg, { isDisable: true }, 59);
    await waitFor(() => received.some((packet) => packet.code === 4544 && packet.clientId === 59),
      child, diagnostics, 'Fate effect visibility update');
    const hiddenFate = gameProto.fate.FateListMsg.decode(
      received.find((packet) => packet.code === 4544 && packet.clientId === 59).body,
    );
    assert.equal(Boolean(hiddenFate.fateInfo[0].hide), true);

    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 4 }, 60);
    await waitFor(() => received.some((packet) => packet.code === 274 && packet.clientId === 60),
      child, diagnostics, 'Tattoo core advance');
    const advancedTattoo = gameProto.player.TattooHoleRspMsg.decode(
      received.find((packet) => packet.code === 274 && packet.clientId === 60).body,
    );
    assert.equal(Number(advancedTattoo.param1), 2);

    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 1 }, 55);
    await waitFor(() => received.some((packet) => packet.code === 274 && packet.clientId === 55),
      child, diagnostics, 'Tattoo info request');
    const beforeTattoo = received.length;
    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 2, param2: 0 }, 56);
    await waitFor(() => received.slice(beforeTattoo).some((packet) => packet.code === 274 && packet.clientId === 56)
      && received.slice(beforeTattoo).some((packet) => packet.code === 113)
      && received.slice(beforeTattoo).some((packet) => packet.code === 115),
    child, diagnostics, 'Tattoo refresh and stat refresh');
    const refreshedTattoo = gameProto.player.TattooHoleRspMsg.decode(
      received.slice(beforeTattoo).find((packet) => packet.code === 274 && packet.clientId === 56).body,
    );
    assert.ok(Number(refreshedTattoo.holeInfo[0].NewAddingValue) > 50
      && Number(refreshedTattoo.holeInfo[0].NewAddingValue) <= 64);
    assert.ok(Number(refreshedTattoo.holeInfo[0].NewReduceValue) < -50
      && Number(refreshedTattoo.holeInfo[0].NewReduceValue) >= -64);
    const heroAfterTattoo = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeTattoo).find((packet) => packet.code === 113).body,
    );
    const weightedTattooDelta = 5 * (Number(heroAfterTattoo.totalPower) - Number(heroAfterFate.totalPower))
      + 8 * (Number(heroAfterTattoo.totalAgility) - Number(heroAfterFate.totalAgility))
      + Math.floor(Number(heroAfterTattoo.totalIntellect) * 5.2)
      - Math.floor(Number(heroAfterFate.totalIntellect) * 5.2)
      + 4 * (Number(heroAfterTattoo.totalPhysique) - Number(heroAfterFate.totalPhysique))
      + (Number(heroAfterTattoo.totalCaptain) - Number(heroAfterFate.totalCaptain))
    assert.equal(
      Number(heroAfterTattoo.fightingCapacity) - Number(heroAfterFate.fightingCapacity),
      weightedTattooDelta,
      'Dragon Tattoo signed attribute changes use the correct Battle Rating weights',
    );

    const beforeAdvancedRefresh = received.length;
    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 6, param2: 1 }, 61);
    await waitFor(() => received.slice(beforeAdvancedRefresh)
      .some((packet) => packet.code === 274 && packet.clientId === 61)
      && received.slice(beforeAdvancedRefresh).some((packet) => packet.code === 115),
    child, diagnostics, 'Tattoo advanced refresh');
    const advancedRefresh = gameProto.player.TattooHoleRspMsg.decode(
      received.slice(beforeAdvancedRefresh).find((packet) => packet.code === 274 && packet.clientId === 61).body,
    );
    assert.equal(Number(advancedRefresh.holeInfo[1].NewAddingValue), 60);
    assert.equal(Number(advancedRefresh.holeInfo[1].NewReduceValue), -60);

    const beforeBaptize = received.length;
    send(9568, gameProto.player.TattooHoleReqMsg,
      { opType: 7, param2: 0, materialPayType: 2 }, 57);
    await waitFor(() => received.slice(beforeBaptize).some((packet) => packet.code === 274 && packet.clientId === 57)
      && received.slice(beforeBaptize).some((packet) => packet.code === 3),
    child, diagnostics, 'Tattoo preview and bound Balens charge');
    const previewTattoo = gameProto.player.TattooHoleRspMsg.decode(
      received.slice(beforeBaptize).find((packet) => packet.code === 274 && packet.clientId === 57).body,
    );
    assert.ok(Number(previewTattoo.holeInfo[0].NewAddingValue) > 0);
    assert.equal(Number(previewTattoo.holeInfo[0].NewAddingValue),
      Number(refreshedTattoo.holeInfo[0].NewAddingValue));
    assert.equal(Number(previewTattoo.holeInfo[0].NewReduceValue),
      Number(refreshedTattoo.holeInfo[0].NewReduceValue));

    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 3, param2: 0 }, 58);
    await waitFor(() => received.some((packet) => packet.code === 274 && packet.clientId === 58),
      child, diagnostics, 'Tattoo accept preview');

    const acceptedValue = Number(previewTattoo.holeInfo[0].NewAddingValue);
    send(9568, gameProto.player.TattooHoleReqMsg,
      { opType: 7, param2: 0, materialPayType: 2 }, 62);
    await waitFor(() => received.some((packet) => packet.code === 274 && packet.clientId === 62),
      child, diagnostics, 'Tattoo second preview');
    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 5, param2: 0 }, 63);
    await waitFor(() => received.some((packet) => packet.code === 274 && packet.clientId === 63),
      child, diagnostics, 'Tattoo preview discard');

    const saved = readSavedAccount(databasePath, account.userId);
    assert.equal(saved.grade, 60);
    assert.equal(saved.gameState.fate.gp[2000], 58);
    assert.equal(saved.gameState.fate.hide, 1);
    assert.equal(saved.gameState.dragonTattoo.coreStep, 2);
    assert.equal(saved.gameState.dragonTattoo.holes[0].active.addingValue, acceptedValue);
    assert.equal(saved.gameState.dragonTattoo.holes[0].candidate, null);
    assert.equal(saved.gameState.boundBalens, 0);
    assert.equal(saved.gameState.balens, 150);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 208024), undefined);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 208052).count, 10);
    assert.equal(saved.gameState.inventory.some((item) => item.templateId === 208053), false);
    assert.deepEqual(packetErrors.map((error) => error.message), []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
