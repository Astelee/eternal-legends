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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Advanced Dragon Tattoo improvement refreshes live hero power like the basic one', {
  timeout: 60000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-dragon-tattoo-'));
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
    const login = await registerAndLogin(gameBase, `dragon-tattoo-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();

    const setup = new DatabaseSync(databasePath);
    try {
      const state = {
        ...(account.gameState || {}),
        tutorialCompletedAt: Date.now(),
        dragonTattoo: {
          coreStep: 1,
          holes: Array.from({ length: 8 }, (_, hole) => ({
            hole,
            active: hole === 1
              ? { addProperty: 2, addingValue: 40, reduceProperty: 5, reduceValue: -40, stage: 1 }
              : { addProperty: -1, addingValue: 0, reduceProperty: -1, reduceValue: 0, stage: 1 },
            candidate: null,
          })),
        },
        inventory: [
          { id: 1, templateId: 208052, count: 20, bagType: 1, objectId: 0, pos: 0 },
          { id: 2, templateId: 208053, count: 20, bagType: 1, objectId: 0, pos: 1 },
        ],
      };
      setup.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 60,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('DragonTattooTester', JSON.stringify(state), Number(account.userId));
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
    const heroOf = (packet) => gameProto.army.SimpleHeroInfoMsg.decode(packet.body);

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 51);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3),
      child, diagnostics, 'login player state');

    send(8224, gameProto.player.PlayerDataMsg, { army: true }, 52);
    await waitFor(() => received.some((packet) => packet.code === 113),
      child, diagnostics, 'login hero snapshot');
    const heroBefore = heroOf(received.filter((packet) => packet.code === 113).at(-1));

    // Advanced improvement below the step cap: hole 1 goes 40 -> 50 (Agility)
    // and -40 -> -50 (Captain). The client must receive the refreshed hero
    // (code 113) with the new stats and a higher Battle Rating, exactly like
    // the basic improvement does.
    const beforeAdvanced = received.length;
    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 6, param2: 1 }, 61);
    await waitFor(() => received.slice(beforeAdvanced)
      .some((packet) => packet.code === 274 && packet.clientId === 61)
      && received.slice(beforeAdvanced).some((packet) => packet.code === 115)
      && received.slice(beforeAdvanced).some((packet) => packet.code === 113),
    child, diagnostics, 'Tattoo advanced refresh');
    const advanced = gameProto.player.TattooHoleRspMsg.decode(
      received.slice(beforeAdvanced).find((packet) => packet.code === 274 && packet.clientId === 61).body,
    );
    assert.equal(Number(advanced.holeInfo[1].NewAddingValue), 50);
    assert.equal(Number(advanced.holeInfo[1].NewReduceValue), -50);
    const heroAfterAdvanced = heroOf(
      received.slice(beforeAdvanced).find((packet) => packet.code === 113),
    );
    assert.equal(Number(heroAfterAdvanced.totalAgility) - Number(heroBefore.totalAgility), 10);
    assert.equal(Number(heroAfterAdvanced.totalCaptain) - Number(heroBefore.totalCaptain), -10);
    assert.equal(Number(heroAfterAdvanced.totalPhyDefence) - Number(heroBefore.totalPhyDefence), 40);
    assert.equal(Number(heroAfterAdvanced.totalMagicDefence) - Number(heroBefore.totalMagicDefence), 40);
    assert.ok(
      Number(heroAfterAdvanced.fightingCapacity) > Number(heroBefore.fightingCapacity),
      `advanced improvement must raise Battle Rating (${heroBefore.fightingCapacity} -> ${heroAfterAdvanced.fightingCapacity})`,
    );

    // Advanced improvement on the now-capped hole (50/50): rejected, no glass
    // spent, no hero refresh, hole unchanged.
    const beforeCapped = received.length;
    send(9568, gameProto.player.TattooHoleReqMsg, { opType: 6, param2: 1 }, 62);
    await waitFor(() => received.slice(beforeCapped)
      .some((packet) => packet.code === 274 && packet.clientId === 62),
    child, diagnostics, 'Tattoo advanced at cap answered');
    await sleep(1000);
    const capped = gameProto.player.TattooHoleRspMsg.decode(
      received.slice(beforeCapped).find((packet) => packet.code === 274 && packet.clientId === 62).body,
    );
    assert.equal(Number(capped.holeInfo[1].NewAddingValue), 50);
    assert.equal(Number(capped.holeInfo[1].NewReduceValue), -50);
    assert.equal(
      received.slice(beforeCapped).filter((packet) => packet.code === 113).length,
      0,
      'a rejected advanced improvement must not refresh the hero',
    );

    const saved = readSavedAccount(databasePath, account.userId);
    assert.equal(saved.grade, 60);
    assert.equal(saved.gameState.dragonTattoo.holes[1].active.addingValue, 50);
    assert.equal(saved.gameState.dragonTattoo.holes[1].active.reduceValue, -50);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 208053).count, 10);
    assert.equal(saved.gameState.inventory.find((item) => item.templateId === 208052).count, 20);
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
