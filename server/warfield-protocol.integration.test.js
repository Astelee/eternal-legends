'use strict';

// Wire-level tests for the local Warfield (Campo de Batalha):
//  - C_CHECK_WARFIELD_COUNT (8599) answers from the real daily-attempt
//    state (paraBool1 true while an attempt remains, false once used),
//    instead of always reporting "no free attempts".
//  - C_ENTER_WARFIELD (8332) starts a local bot battle (BattlePrepareMsg
//    157) against an opponent scaled to the player, consumes one daily
//    attempt, and settles with the configured honor rewards on finish
//    (BattleReportMsg 4103 + warfield-finished event).
//  - A second entry with no attempts left is rejected with a visible
//    notice instead of starting another battle.
//
// Each test spawns its own isolated local server (same harness as
// battle-crit-rejection.integration.test.js) and plays the Warfield over
// the real encrypted protocol. The battle is fast-forwarded with
// B_BATTLE_OVER (10508), the same mechanism the observed-requests test
// uses for the Wilds battle.

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function encryptPacket(plain, key) {
  const encrypted = Buffer.alloc(plain.length);
  for (let index = 0; index < plain.length; index += 1) {
    if (index === 0) encrypted[index] = plain[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      encrypted[index] = ((plain[index] ^ key[index % 8]) + encrypted[index - 1]) & 0xff;
    }
  }
  return encrypted;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      key[index % 8] = (key[index % 8] + encrypted[index - 1] ^ index) & 0xff;
      plain[index] = (encrypted[index] - encrypted[index - 1] ^ key[index % 8]) & 0xff;
    }
  }
  return plain;
}

function encodeGamePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(calculateChecksum(packet), 4);
  return encryptPacket(packet, key);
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

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitForEvent(databasePath, child, getOutput, predicate, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let rows;
    try {
      rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 80').all();
    } finally {
      database.close();
    }
    const event = rows.find((row) => predicate(row.name, JSON.parse(row.details_json || '{}')));
    if (event) return JSON.parse(event.details_json || '{}');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
}

function readGameState(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    return JSON.parse(row.game_state || '{}');
  } finally {
    database.close();
  }
}

// Start an isolated server and log a fresh character in, returning the
// live session and the packet helpers. The caller owns closing the socket
// and killing the child (via `cleanup`).
async function startWarfieldSession(t) {
  const tempRoot = createTestWorkspace(t, 'warfield-protocol');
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
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '5',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '400',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const diagnostics = () => {
    if (!fs.existsSync(databasePath)) return output;
    let database;
    try {
      database = new DatabaseSync(databasePath, { readOnly: true });
      const rows = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 8').all();
      return `${output}\nrecent events: ${JSON.stringify(rows)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) {
      return `${output}\nevents unavailable: ${error.message}`;
    } finally {
      database?.close();
    }
  };

  const cleanup = async (socket) => {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  await waitForHealth(baseUrl, child, diagnostics);
  const response = await registerAndLogin(baseUrl, 'warfield-test');
  assert.equal(response.status, 200);
  const account = (await response.json()).account;
  assert.ok(account);

  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  const serverRxKey = DEFAULT_KEY.slice();
  socket.addEventListener('message', (event) => {
    try {
      const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
      assert.ok(packet.length >= 20);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
      received.push({
        code: packet.readUInt16BE(6),
        clientId: packet.readInt32BE(8),
        body: packet.subarray(20),
      });
    } catch (error) {
      packetErrors.push(error);
    }
  });

  let clientTxKey = DEFAULT_KEY.slice();
  let nextClientId = 1;
  const send = (code, proto, payload) => {
    const clientId = nextClientId;
    nextClientId += 1;
    const body = Buffer.from(proto.encode(payload).finish());
    socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    return clientId;
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
  clientTxKey = DEFAULT_KEY.slice();
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
    child, diagnostics, 'character login');

  return {
    account, received, packetErrors, child, diagnostics, databasePath, send, cleanup, socket,
    waitForPackets: (predicate, label, timeoutMs) => waitForPackets(
      received, predicate, child, diagnostics, label, timeoutMs,
    ),
    waitForEvent: (predicate, label, timeoutMs) => waitForEvent(
      databasePath, child, diagnostics, predicate, label, timeoutMs,
    ),
    gameState: () => readGameState(databasePath, account.userId),
  };
}

test('the local Warfield answers the attempt check, starts a bot battle, and settles honor rewards', {
  timeout: 60000,
}, async (t) => {
  const session = await startWarfieldSession(t);
  try {
    // 1. Attempt check with a fresh day: one free attempt remains.
    const countClientId = session.send(8599, gameProto.campaign.CampaignReqMsg, { paraInt1: 4001 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === countClientId
      && packet.code === 4493), 'Warfield attempt check response');
    const countResponse = gameProto.campaign.CampaignReqMsg.decode(session.received.find((packet) => packet.clientId === countClientId
      && packet.code === 4493).body);
    assert.equal(Number(countResponse.paraInt1), 4001, 'the count response echoes the battlefield id');
    assert.equal(Boolean(countResponse.paraBool1), true,
      'a fresh character has a free Warfield attempt today');
    const countEvent = await session.waitForEvent(
      (name, details) => name === 'warfield-count-checked'
        && Number(details.userId) === session.account.userId,
      'Warfield count check event');
    assert.equal(Number(countEvent.remainingAttempts), 1);

    // 2. Enter: a real bot battle starts and the attempt is consumed.
    const enterClientId = session.send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === enterClientId
      && packet.code === 157), 'Warfield battle preparation');
    const prepare = gameProto.battle.BattlePrepareMsg.decode(session.received.find((packet) => packet.clientId === enterClientId
      && packet.code === 157).body);
    assert.ok(prepare.battleId, 'the Warfield battle has an id');
    assert.ok(prepare.heros.some((hero) => Number(hero.side) === 2),
      'the Warfield battle includes the bot opponent hero');
    const startedEvent = await session.waitForEvent(
      (name, details) => name === 'warfield-started'
        && Number(details.userId) === session.account.userId,
      'Warfield started event');
    assert.equal(Number(startedEvent.battlefieldId), 4001);
    assert.ok(String(startedEvent.opponentName).length > 0, 'the bot opponent has a name');
    const afterEnter = session.gameState();
    assert.equal(Number(afterEnter.warfield.attemptsUsed), 1,
      'entering the Warfield consumes the daily attempt');
    assert.equal(session.received.filter((packet) => packet.clientId === enterClientId
      && packet.code === 111).length, 0,
    'entering the Warfield sends no unavailable-service notice');

    // 3. Load the battle, fast-forward it, and wait for the settlement.
    session.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await session.waitForPackets((packets) => packets.some((packet) => packet.code === 156),
      'Warfield battle start');
    session.send(10508, gameProto.battle.BattleReqMsg, {
      battleId: prepare.battleId, otherObj: 0,
    });
    await session.waitForPackets((packets) => packets.some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)),
    'Warfield battle report', 30000);
    const report = gameProto.battle.BattleReportMsg.decode(session.received.find((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)).body);
    assert.ok([1, 2].includes(Number(report.battleResult)),
      'the Warfield battle settles with a win or a loss');
    const finishedEvent = await session.waitForEvent(
      (name, details) => name === 'warfield-finished'
        && Number(details.userId) === session.account.userId,
      'Warfield finished event');
    assert.equal(Number(finishedEvent.result), Number(report.battleResult));
    const afterFinish = session.gameState();
    const victory = Number(report.battleResult) === 1;
    assert.equal(Number(afterFinish.warfield.wins), victory ? 1 : 0);
    assert.equal(Number(afterFinish.warfield.losses), victory ? 0 : 1);
    const expectedHonor = victory ? 160 : 60;
    const expectedHonorItem = victory ? 18 : 6;
    assert.equal(Number(afterFinish.warfield.honor), expectedHonor,
      'the Warfield records the honor earned from the settlement');
    assert.equal(Number(finishedEvent.honor), expectedHonor);
    assert.equal(String(finishedEvent.rewards), `208001x${expectedHonor}|2032202x${expectedHonorItem}`,
      'the settlement uses the configured Battlefield rewards');
    const honorItem = (afterFinish.inventory || []).find((entry) => Number(entry.templateId) === 208001);
    assert.ok(honorItem, 'the honor currency from the Warfield settlement reaches the bag');
    assert.ok(Number(honorItem.count) >= expectedHonor,
      'the bag holds at least the victory/defeat honor amount');

    // 4. The attempt is spent: the count check now says no attempts left,
    // and a second entry is rejected instead of starting another battle.
    const countAgainClientId = session.send(8599, gameProto.campaign.CampaignReqMsg, { paraInt1: 4001 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === countAgainClientId
      && packet.code === 4493), 'Warfield attempt check after the battle');
    const countAgain = gameProto.campaign.CampaignReqMsg.decode(session.received.find((packet) => packet.clientId === countAgainClientId
      && packet.code === 4493).body);
    assert.equal(Boolean(countAgain.paraBool1), false,
      'the daily Warfield attempt is spent after one battle');
    const secondEnterClientId = session.send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === secondEnterClientId
      && packet.code === 111), 'Warfield no-attempts rejection notice');
    const rejection = gameProto.chat.ChatChannelMsg.decode(session.received.find((packet) => packet.clientId === secondEnterClientId
      && packet.code === 111).body);
    assert.match(rejection.encodeMsg, /tentativa diária/i,
      'the rejection tells the player the daily attempt is used up');
    assert.equal(session.received.filter((packet) => packet.clientId === secondEnterClientId
      && packet.code === 157).length, 0,
    'a rejected Warfield entry starts no second battle');
    assert.equal(Number(session.gameState().warfield.attemptsUsed), 1,
      'a rejected entry does not consume another attempt');
    assert.equal(session.socket.readyState, WebSocket.OPEN,
      'the Warfield flow keeps the game socket open');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});
