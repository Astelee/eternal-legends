'use strict';

// The formation panel ("Ajustar de Formação") promises two layouts, and the
// battle must render them exactly as the panel shows (client
// FormationExWnd, bundle 4.2.1.0; client rolePointByPos: the player's side
// uses the middle column 2/5/8 as its front side and the back column 3/6/9
// as its back side; the true front column 1/4/7 is never used by the
// player's side — the official Endless Path capture has troops at 3 and 9
// with the hero at 5, i.e. exactly the panel's Traseira):
//   Frontal  (heroPos 3, pawnPos 2): both troops in front of the hero.
//   Traseira (heroPos 2, pawnPos 3): both troops behind the hero.
// The old battle code treated the board's horizontal rows (2/3 top, 5/6
// middle, 8/9 bottom) as front/back rows, so troops landed on the top or
// bottom edge ("na lateral") instead of in front of or behind the hero.

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { ORC_PLAINS_CAMPAIGN_ID } = require('./orc-plains-campaign');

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

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 15000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Starts an Orc Plains battle with the given saved formation and returns
// the player hero position and the allied troop squad positions from the
// BattlePrepareMsg the server sends.
async function battlePositionsWithFormation(t, label, heroPos, pawnPos) {
  const tempRoot = createTestWorkspace(t, `formation-positions-${label}`);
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
  let socket;
  let accountId = 0;
  const readSavedState = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(accountId);
    db.close();
    return JSON.parse(row.game_state);
  };

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'health endpoint');
    const login = await registerAndLogin(baseUrl, `formation-positions-${label}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    accountId = Number(account.userId);

    const database = new DatabaseSync(databasePath);
    database.prepare('UPDATE accounts SET grade = 100, game_state = ? WHERE user_id = ?').run(
      JSON.stringify({
        tutorialCompletedAt: Date.now(),
        weary: 200,
        completedCampaignIds: [1004],
        armyPawns: [{ site: 0, templateId: 10101, count: 1000000 }],
        troopStock: [{ templateId: 10101, count: 300 }],
        curPopulation: 400,
        campaignPositions: {
          1081: { x: 9999, y: 8888 },
          1082: { x: 9999, y: 8888 },
          1083: { x: 9999, y: 8888 },
        },
      }),
      Number(account.userId),
    );
    database.close();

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
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 51, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'login');

    // Save the formation exactly as the panel does (C_ARMYPOS_EDIT).
    send(8276, gameProto.army.ArmyFightPosEditMsg, {
      userId: Number(account.userId), heroPos, pawnPos,
    });
    await waitFor(() => readSavedState().armyFightPositions?.heroPos === heroPos
      && readSavedState().armyFightPositions?.pawnPos === pawnPos,
    child, diagnostics, 'formation persistence');

    // Enter Orc Plains and take the auto-path combat node.
    const beforeEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: ORC_PLAINS_CAMPAIGN_ID });
    await waitFor(() => received.slice(beforeEntry).some((packet) => packet.code === 127)
      && received.slice(beforeEntry).some((packet) => packet.code === 21)
      && received.slice(beforeEntry).some((packet) => packet.code === 129)
      && received.slice(beforeEntry).some((packet) => packet.code === 109),
    child, diagnostics, 'Orc Plains entry');
    const targetNodeId = Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      received.slice(beforeEntry).find((packet) => packet.code === 129).body,
    ).nodeId);
    assert.ok(Number.isInteger(targetNodeId) && targetNodeId > 0, 'auto-path picks a combat node');

    const nodeLockRequest = {
      nodeId: targetNodeId,
      lock: true,
      serverName: 'Local Realm',
      userIds: [account.userId],
    };
    const lockPackets = received.length;
    send(8196, gameProto.campaign.NodeLockReqMsg, nodeLockRequest);
    await waitFor(() => received.slice(lockPackets).some((packet) => packet.code === 4105),
      child, diagnostics, 'campaign mob aggro');

    const beforeBattle = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: targetNodeId });
    await waitFor(() => received.slice(beforeBattle).some((packet) => packet.code === 157),
      child, diagnostics, 'battle start');
    const battle = gameProto.battle.BattlePrepareMsg.decode(
      received.slice(beforeBattle).find((packet) => packet.code === 157).body,
    );
    const playerHero = (battle.heros || []).find((hero) => (
      Number(hero.side) === 1 && Number(hero.userId) === Number(account.userId)
    ));
    assert.ok(playerHero, 'battle payload includes the player hero');
    const troopPositions = (battle.soldiers || [])
      .filter((soldier) => Number(soldier.side) === 1)
      .map((soldier) => Number(soldier.pos));
    assert.equal(troopPositions.length, 2, 'one troop type fields two squads');
    assert.deepEqual(packetErrors, []);
    return { heroPos: Number(playerHero.pos), troopPositions };
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    const tempBase = path.resolve(__dirname);
    const resolvedTempRoot = path.resolve(tempRoot);
    if (resolvedTempRoot.startsWith(`${tempBase}${path.sep}`)
      && path.basename(resolvedTempRoot).startsWith('wartune-formation-positions-')) {
      fs.rmSync(resolvedTempRoot, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 100,
      });
    }
  }
}

test('Frontal formation puts both troops in front of the hero', {
  timeout: 60000,
}, async (t) => {
  const { heroPos, troopPositions } = await battlePositionsWithFormation(t, 'frontal', 3, 2);
  assert.equal(heroPos, 6, 'Frontal hero stands in the back column middle (panel figureItem5)');
  assert.deepEqual([...troopPositions].sort((a, b) => a - b), [2, 8],
    'Frontal troops stand in the front column, top and bottom (panel figureItem1/3)');
});

test('Traseira formation puts both troops behind the hero', {
  timeout: 60000,
}, async (t) => {
  const { heroPos, troopPositions } = await battlePositionsWithFormation(t, 'traseira', 2, 3);
  assert.equal(heroPos, 5, 'Traseira hero stands in the front column middle (panel figureItem2)');
  assert.deepEqual([...troopPositions].sort((a, b) => a - b), [3, 9],
    'Traseira troops stand in the back column, top and bottom (panel figureItem4/6)');
});
