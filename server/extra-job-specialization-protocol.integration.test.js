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

test('Codex, Amulet and other-player requests return native packets and persist upgrades', {
  timeout: 40000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-specialization-'));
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
    const login = await registerAndLogin(gameBase, `specialization-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const setup = new DatabaseSync(databasePath);
    try {
      const state = {
        ...(account.gameState || {}),
        tutorialCompletedAt: Date.now(),
        gold: 100_000_000,
        inventory: [
          { id: 1, templateId: 208076, count: 50, bagType: 1, objectId: 0, pos: 0 },
          { id: 2, templateId: 208073, count: 10, bagType: 1, objectId: 0, pos: 1 },
          { id: 3, templateId: 2050101, count: 2, bagType: 1, objectId: 0, pos: 2 },
        ],
        extraJobs: [],
        // Start with a previously saved Amulet so the login snapshot check
        // proves refresh restores persisted progression, not just defaults.
        extraJobEquips: [{
          equipType: 6,
          equipLevel: 3,
          strengthenLevel: 2,
          join1: 0,
          join2: 0,
          join3: 0,
          join4: 0,
        }],
      };
      setup.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 80,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('SpecializationTester', JSON.stringify(state), Number(account.userId));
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
    const matching = (code, clientId, since = 0) => received.slice(since)
      .find((packet) => packet.code === code && packet.clientId === clientId);

    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3) && matching(450, 51),
      child, diagnostics, 'login state and persisted Amulet snapshot');
    const loginAmulets = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 51).body);
    assert.equal(loginAmulets.equipList.length, 6,
      'login restores all six Amulet entries instead of leaving client defaults');
    assert.equal(Number(loginAmulets.equipList[0].equipLevel), 0);
    assert.equal(Number(loginAmulets.equipList[5].equipLevel), 3,
      'login includes progression already saved before the client refresh');
    assert.equal(Number(loginAmulets.equipList[5].strengthenLevel), 2);

    const vehicleAliasBeforeDb = new DatabaseSync(databasePath, { readOnly: true });
    const vehicleAliasBeforeState = JSON.parse(vehicleAliasBeforeDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state || '{}');
    vehicleAliasBeforeDb.close();
    send(8608, null, {}, 56);
    await waitFor(() => matching(111, 56), child, diagnostics, 'vehicle quick-start unavailable notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(matching(111, 56).body).encodeMsg,
      /No queue was created/i);
    send(8609, null, {}, 57);
    await waitFor(() => matching(111, 57), child, diagnostics, 'vehicle quick-cancel unavailable notice');
    assert.match(gameProto.chat.ChatChannelMsg.decode(matching(111, 57).body).encodeMsg,
      /no queue to cancel/i);
    const vehicleAliasAfterDb = new DatabaseSync(databasePath, { readOnly: true });
    const vehicleAliasAfterState = JSON.parse(vehicleAliasAfterDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state || '{}');
    const vehicleAliasEvents = vehicleAliasAfterDb.prepare(`SELECT details_json FROM events
      WHERE name = 'local-service-ignored' ORDER BY id DESC LIMIT 2`).all()
      .map((row) => JSON.parse(row.details_json));
    vehicleAliasAfterDb.close();
    for (const key of ['gold', 'balens', 'boundBalens', 'inventory', 'extraJobs', 'extraJobEquips']) {
      assert.deepEqual(vehicleAliasAfterState[key], vehicleAliasBeforeState[key],
        `empty vehicle alias requests do not change ${key}`);
    }
    assert.deepEqual(vehicleAliasEvents.map((event) => ({
      requestTypes: event.requestTypes,
      operation: event.operation,
      reason: event.reason,
    })), [
      { requestTypes: ['C_VEHICLE_QUICK_PLAY_CANCEL'], operation: 'cancel', reason: 'vehicle-campaign-service-unavailable' },
      { requestTypes: ['C_VEHICLE_QUICK_PLAY'], operation: 'start', reason: 'vehicle-campaign-service-unavailable' },
    ]);
    assert.equal(socket.readyState, WebSocket.OPEN);

    send(8608, gameProto.extrajob.ExtraJobReqMsg, { op: 0, jobType: 42 }, 52);
    await waitFor(() => matching(449, 52) && matching(450, 52), child, diagnostics, 'Codex and Amulet query');
    const initialAmulets = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 52).body);
    assert.equal(initialAmulets.equipList.length, 6);
    assert.equal(Number(initialAmulets.equipList[0].equipLevel), 0);

    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 50);
    await waitFor(() => matching(150, 50), child, diagnostics, 'base hero stats before Amulet activation');
    const baselineHero = gameProto.army.ArmyMsg.decode(matching(150, 50).body).simpleHeroInfo;

    send(8608, gameProto.extrajob.ExtraJobReqMsg, { op: 1, jobType: 42 }, 53);
    await waitFor(() => matching(449, 53), child, diagnostics, 'Codex activation');
    const activeCodexes = gameProto.extrajob.ExtraJobMsg.decode(matching(449, 53).body);
    assert.deepEqual(activeCodexes.activeList.map((entry) => Number(entry.jobType)), [42]);
    assert.equal(Boolean(matching(450, 53)), false,
      'Codex mutations do not emit unrelated Amulet changes that move the selected slot');

    let start = received.length;
    send(8609, gameProto.extrajob.ExtraJobEquipReqMsg, { op: 1, equipType: 1 }, 54);
    await waitFor(() => matching(450, 54, start) && matching(113, 54, start),
      child, diagnostics, 'Amulet activation and stat refresh');
    let amuletResponse = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 54, start).body);
    assert.equal(amuletResponse.equipList.length, 1);
    assert.equal(Number(amuletResponse.equipList[0].equipType), 1);
    assert.equal(Number(amuletResponse.equipList[0].equipLevel), 1);
    const activatedHero = gameProto.army.SimpleHeroInfoMsg.decode(matching(113, 54, start).body);
    assert.ok(Number(activatedHero.totalPhyAttack) > Number(activatedHero.basePhyAttack),
      'Amulet activation contributes its release-configured attack immediately');
    assert.ok(Number(activatedHero.fightingCapacity) > Number(baselineHero.fightingCapacity),
      'Amulet activation immediately increases Battle Rating');

    start = received.length;
    send(8609, gameProto.extrajob.ExtraJobEquipReqMsg, { op: 2, equipType: 1 }, 55);
    await waitFor(() => matching(450, 55, start) && matching(115, 55, start)
      && matching(113, 55, start), child, diagnostics, 'Amulet upgrade and stat refresh');
    amuletResponse = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 55, start).body);
    assert.equal(amuletResponse.equipList.length, 1);
    assert.equal(Number(amuletResponse.equipList[0].equipType), 1);
    assert.equal(Number(amuletResponse.equipList[0].equipLevel), 2);
    const upgradedHero = gameProto.army.SimpleHeroInfoMsg.decode(matching(113, 55, start).body);
    assert.ok(Number(upgradedHero.totalPhyAttack) > Number(activatedHero.totalPhyAttack));
    assert.ok(Number(upgradedHero.fightingCapacity) > Number(activatedHero.fightingCapacity),
      'Amulet upgrades immediately increase Battle Rating');

    start = received.length;
    send(8609, gameProto.extrajob.ExtraJobEquipReqMsg, { op: 3, equipType: 1 }, 56);
    await waitFor(() => matching(450, 56, start), child, diagnostics, 'Amulet strengthening');
    amuletResponse = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 56, start).body);
    assert.equal(Number(amuletResponse.equipList[0].strengthenLevel), 1);

    start = received.length;
    send(8609, gameProto.extrajob.ExtraJobEquipReqMsg,
      { op: 4, equipType: 1, bagType: 1, bagPos: 2, pos: 1 }, 57);
    await waitFor(() => matching(450, 57, start) && matching(115, 57, start)
      && matching(113, 57, start), child, diagnostics, 'Amulet gem inlay');
    amuletResponse = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 57, start).body);
    assert.equal(Number(amuletResponse.equipList[0].join1), 2050101);
    const socketedHero = gameProto.army.SimpleHeroInfoMsg.decode(matching(113, 57, start).body);
    assert.ok(Number(socketedHero.totalPhyAttack) > Number(upgradedHero.totalPhyAttack));
    assert.ok(Number(socketedHero.fightingCapacity) > Number(upgradedHero.fightingCapacity),
      'Amulet gem sockets immediately increase Battle Rating');

    send(8610, gameProto.extrajob.UserExtraJobReqMsg, { targetUserid: account.userId }, 58);
    await waitFor(() => matching(451, 58), child, diagnostics, 'other-player specialization query');
    const inspected = gameProto.extrajob.UserExtraJobMsg.decode(matching(451, 58).body);
    assert.equal(Number(inspected.targetUserid), Number(account.userId));
    assert.equal(Number(inspected.equipList[0].join1), 2050101);

    start = received.length;
    send(8609, gameProto.extrajob.ExtraJobEquipReqMsg, { op: 5, equipType: 1, pos: 1 }, 59);
    await waitFor(() => matching(450, 59, start) && matching(115, 59, start),
      child, diagnostics, 'Amulet gem removal');
    amuletResponse = gameProto.extrajob.ExtraJobEquipMsg.decode(matching(450, 59, start).body);
    assert.equal(Number(amuletResponse.equipList[0].join1), 0);

    // These wire IDs also carry empty vehicle queue commands; do not mistake
    // the empty alias payloads for an Amulet operation or data query.
    start = received.length;
    send(8608, null, null, 60);
    send(8609, null, null, 61);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(Boolean(matching(449, 60, start) || matching(450, 60, start)), false);
    assert.equal(Boolean(matching(450, 61, start)), false);

    const saved = readSavedAccount(databasePath, account.userId);
    assert.equal(saved.grade, 80);
    assert.equal(saved.gameState.extraJobs.find((entry) => entry.jobType === 42).jobLevel, 1);
    assert.equal(saved.gameState.extraJobEquips[0].equipLevel, 2);
    assert.equal(saved.gameState.extraJobEquips[0].strengthenLevel, 1);
    assert.equal(saved.gameState.extraJobEquips[0].join1, 0);
    assert.equal(saved.gameState.gold, 91_500_000);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 208076).count, 35);
    assert.equal(saved.gameState.inventory.some((item) => item.templateId === 208073), false);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 2050101).count, 2);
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
