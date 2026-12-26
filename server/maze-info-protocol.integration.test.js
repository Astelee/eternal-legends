'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { dayStartAtReset } = require('./daily-sign');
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

function checksum(packet) {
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

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(0, 4);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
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

async function waitForHealth(url, child, diagnostics) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${diagnostics()}`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${diagnostics()}`);
}

async function waitForPacket(packets, predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${diagnostics()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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

test('Maze info, Start, Continue, item costs, and resume use native packets without disconnecting', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'maze-info');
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
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    const health = await waitForHealth(baseUrl, child, diagnostics);
    assert.equal(Number(health.runtime.pid), child.pid);
    const authResponse = await registerAndLogin(baseUrl, 'maze-info-protocol');
    assert.equal(authResponse.status, 200);
    const { account } = await authResponse.json();

    const seedDatabase = new DatabaseSync(databasePath);
    const seededProgress = {
      0: {
        dailyResetAt: dayStartAtReset(Date.now()),
        enterCount: 1,
        maxEnterCount: 2,
        freeEnterCount: 1,
        towerIndex: 2,
        maxIndex: 1,
        order: 3,
        totalGp: 12345,
        itemTempIds: '208009,1',
        firstHitId: 9001,
        firstHitName: 'MazeTester',
        passIndex: 1,
        pass: 1,
      },
      2: {
        dailyResetAt: dayStartAtReset(Date.now()),
        enterCount: 0,
        maxEnterCount: 1,
        towerIndex: 0,
        maxIndex: 0,
      },
      1: {
        dailyResetAt: dayStartAtReset(Date.now()),
        enterCount: 1,
        maxEnterCount: 1,
        towerIndex: 0,
        maxIndex: 1,
      },
    };
    try {
      const row = seedDatabase.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      gameState.mazeProgress = seededProgress;
      gameState.releaseCampaignRuns = { '8101': { attempts: 1, completed: false, activeRun: {
        runId: 'maze-info-existing-necropolis-run',
        attempt: 1,
        status: 'active',
        mapId: 8102,
        mapIds: [8102],
        mapIndex: 0,
        clearedNodeIds: [],
      } } };
      gameState.inventory = [{ id: 1, pos: 1, bagType: 1, objectId: 0, templateId: 208037, count: 3 }];
      gameState.weary = 200;
      gameState.tutorialCompletedAt = Date.now();
      gameState.questProgress = { active: [], completed: [45] };
      seedDatabase.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('MazeTester', JSON.stringify(gameState), account.userId);
      seedDatabase.prepare('UPDATE accounts SET grade = 80 WHERE user_id = ?').run(account.userId);
    } finally {
      seedDatabase.close();
    }

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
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
    const send = (code, proto, payload, clientId) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    }, 11);
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPacket(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'initial player info');
    await waitForPacket(received, (packets) => packets.filter((packet) => packet.code === 4205
      && packet.clientId === 11).length >= 3,
    child, diagnostics, 'initial persisted Maze shop progress');

    const expected = [
      { campaignId: 8001, enterCount: 1, maxEnterCount: 2, freeEnterCount: 1,
        towerIndex: 2, maxIndex: 1, order: 3, totalGp: 12345, itemTempIds: '208009,1',
        firstHitId: 9001, firstHitName: 'MazeTester', passIndex: 1, pass: 1 },
      { campaignId: 8101, enterCount: 1, maxEnterCount: 1, freeEnterCount: 0,
        towerIndex: 2, maxIndex: 1, order: 0, totalGp: 0, itemTempIds: '',
        firstHitId: 0, firstHitName: '', passIndex: 1, pass: 0 },
      { campaignId: 8301, enterCount: 0, maxEnterCount: 1, freeEnterCount: 0,
        towerIndex: 0, maxIndex: 0, order: 0, totalGp: 0, itemTempIds: '',
        firstHitId: 0, firstHitName: '', passIndex: 0, pass: 0 },
    ];
    const initialMazePackets = received.filter((packet) => packet.code === 4205 && packet.clientId === 11);
    assert.equal(initialMazePackets.length, 3);
    for (let index = 0; index < initialMazePackets.length; index += 1) {
      const decoded = gameProto.campaign.TowerInfoMsg.decode(initialMazePackets[index].body);
      assert.equal(Number(decoded.index), index);
      assert.equal(Number(decoded.maxIndex), expected[index].maxIndex,
        `login primes cached Crypt/Maze progress for index ${index}`);
    }

    for (let index = 0; index < expected.length; index += 1) {
      const clientId = 40 + index;
      const before = received.length;
      send(8297, gameProto.campaign.TowerInfoReqMsg, { index }, clientId);
      await waitForPacket(received, (packets) => packets.slice(before)
        .some((packet) => packet.code === 4205 && packet.clientId === clientId),
      child, diagnostics, `Maze ${index} info response`);
      const reply = received.slice(before).find((packet) => packet.code === 4205 && packet.clientId === clientId);
      const decoded = gameProto.campaign.TowerInfoMsg.decode(reply.body);
      assert.equal(Number(decoded.index), index);
      for (const [field, value] of Object.entries(expected[index])) {
        assert.equal(typeof value === 'number' ? Number(decoded[field]) : decoded[field], value, `${field} for Maze ${index}`);
      }
      assert.equal(socket.readyState, WebSocket.OPEN);
    }

    assert.deepEqual(readGameState(databasePath, account.userId).mazeProgress, seededProgress);

    const startClientId = 80;
    const startBefore = received.length;
    send(8296, gameProto.campaign.EnterTowerInfoMsg, {
      campaignId: 8001,
      chooseIndex: 1,
      isDouble: 1,
    }, startClientId);
    await waitForPacket(received, (packets) => packets.slice(startBefore)
      .some((packet) => packet.code === 127 && packet.clientId === startClientId),
    child, diagnostics, 'Maze start scene');
    await waitForPacket(received, (packets) => packets.slice(startBefore)
      .some((packet) => packet.code === 129 && packet.clientId === startClientId),
    child, diagnostics, 'Maze start auto-path target');
    await waitForPacket(received, (packets) => packets.slice(startBefore)
      .some((packet) => packet.code === 4205 && packet.clientId === startClientId),
    child, diagnostics, 'Maze start progress refresh');
    const startPackets = received.slice(startBefore).filter((packet) => packet.clientId === startClientId);
    for (const code of [6, 125, 21, 127, 129, 4205]) {
      assert.ok(startPackets.some((packet) => packet.code === code), `Maze start returns ${code}`);
    }
    const afterStart = readGameState(databasePath, account.userId);
    assert.equal(afterStart.releaseCampaignRuns['8001'].activeRun.mapId, 8002,
      'a new attempt resumes at the first uncleared floor');
    assert.equal(afterStart.releaseCampaignRuns['8001'].activeRun.attempt, 1);
    assert.equal(afterStart.mazeProgress['0'].enterCount, 2);
    assert.equal(afterStart.weary, 200, 'Maze entry does not consume stamina');
    assert.equal(afterStart.inventory[0].count, 3, 'Ground Maze first entry does not consume a Maze Stone');

    const inSceneResetBefore = received.length;
    send(8299, gameProto.campaign.TowerInfoReqMsg, { index: 0 }, 88);
    await waitForPacket(received, (packets) => packets.slice(inSceneResetBefore)
      .some((packet) => packet.code === 126 && packet.clientId === 88),
    child, diagnostics, 'Maze reset rejection while still in the Maze scene');
    const unchangedInSceneReset = readGameState(databasePath, account.userId);
    assert.equal(unchangedInSceneReset.mazeProgress['0'].enterCount, 2);
    assert.equal(unchangedInSceneReset.releaseCampaignRuns['8001'].activeRun.status, 'active');
    assert.equal(socket.readyState, WebSocket.OPEN);

    const exitBeforeReset = received.length;
    send(5025, gameProto.room.RoomExitMsg, { playerId: account.userId }, 84);
    await waitForPacket(received, (packets) => packets.slice(exitBeforeReset)
      .some((packet) => packet.code === 15 && packet.clientId === 84),
    child, diagnostics, 'Maze exit before reset');

    const resetClientId = 87;
    const resetBefore = received.length;
    send(8299, gameProto.campaign.TowerInfoReqMsg, { index: 0 }, resetClientId);
    await waitForPacket(received, (packets) => packets.slice(resetBefore)
      .some((packet) => packet.code === 4205 && packet.clientId === resetClientId),
    child, diagnostics, 'Maze reset response');
    const resetState = readGameState(databasePath, account.userId);
    assert.equal(resetState.mazeProgress['0'].enterCount, 1,
      'reset refunds only the unfinished attempt');
    assert.equal(resetState.mazeProgress['0'].towerIndex, 0);
    assert.equal(resetState.mazeProgress['0'].maxIndex, 1,
      'reset preserves the highest cleared floor');
    assert.equal(resetState.releaseCampaignRuns['8001'].activeRun.status, 'abandoned');
    assert.deepEqual(resetState.campaignPositions, undefined,
      'reset clears stale positions for Maze maps in the abandoned run');
    const resetReply = received.slice(resetBefore)
      .find((packet) => packet.code === 4205 && packet.clientId === resetClientId);
    assert.equal(Number(gameProto.campaign.TowerInfoMsg.decode(resetReply.body).enterCount), 1);
    assert.equal(socket.readyState, WebSocket.OPEN);

    const restartClientId = 85;
    const restartBefore = received.length;
    send(8296, gameProto.campaign.EnterTowerInfoMsg, {
      campaignId: 8001, chooseIndex: 1, isDouble: 1,
    }, restartClientId);
    await waitForPacket(received, (packets) => packets.slice(restartBefore)
      .some((packet) => packet.code === 127 && packet.clientId === restartClientId),
    child, diagnostics, 'Maze start after reset');
    const restarted = readGameState(databasePath, account.userId);
    assert.equal(restarted.mazeProgress['0'].enterCount, 2);
    assert.equal(restarted.releaseCampaignRuns['8001'].activeRun.attempt, 2);
    assert.equal(restarted.releaseCampaignRuns['8001'].activeRun.mapId, 8002,
      'reset restarts at the first uncleared floor');

    const duplicateBefore = received.length;
    send(8296, gameProto.campaign.EnterTowerInfoMsg, {
      campaignId: 8001, chooseIndex: 1, isDouble: 1,
    }, 81);
    await waitForPacket(received, (packets) => packets.slice(duplicateBefore)
      .some((packet) => packet.code === 126 && packet.clientId === 81),
    child, diagnostics, 'duplicate Maze start rejection');
    assert.equal(readGameState(databasePath, account.userId).releaseCampaignRuns['8001'].activeRun.attempt, 2);

    const continueBefore = received.length;
    send(8296, gameProto.campaign.EnterTowerInfoMsg, {
      campaignId: 8001, chooseIndex: 0, isDouble: 2,
    }, 82);
    await waitForPacket(received, (packets) => packets.slice(continueBefore)
      .some((packet) => packet.code === 127 && packet.clientId === 82),
    child, diagnostics, 'Maze continue scene');
    const afterContinue = readGameState(databasePath, account.userId);
    assert.equal(afterContinue.mazeProgress['0'].enterCount, 2, 'Continue does not spend another daily entry');
    assert.equal(afterContinue.releaseCampaignRuns['8001'].activeRun.attempt, 2);

    const walletBeforeUnrequestedRevive = {
      balens: afterContinue.balens,
      boundBalens: afterContinue.boundBalens,
    };
    const reviveBefore = received.length;
    send(8300, gameProto.player.PayTypeMsg, { payType: 0 }, 86);
    await waitForPacket(received, (packets) => packets.slice(reviveBefore)
      .some((packet) => packet.code === 126 && packet.clientId === 86),
    child, diagnostics, 'revive rejection without a Maze defeat');
    const afterRejectedRevive = readGameState(databasePath, account.userId);
    assert.equal(afterRejectedRevive.balens, walletBeforeUnrequestedRevive.balens);
    assert.equal(afterRejectedRevive.boundBalens, walletBeforeUnrequestedRevive.boundBalens);
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.equal(socket.readyState, WebSocket.OPEN);

    const purgatoryBefore = received.length;
    send(8296, gameProto.campaign.EnterTowerInfoMsg, {
      campaignId: 8301, chooseIndex: 1, isDouble: 1,
    }, 83);
    await waitForPacket(received, (packets) => packets.slice(purgatoryBefore)
      .some((packet) => packet.code === 127 && packet.clientId === 83),
    child, diagnostics, 'Purgatory entry scene');
    await waitForPacket(received, (packets) => packets.slice(purgatoryBefore)
      .some((packet) => packet.code === 115 && packet.clientId === 83),
    child, diagnostics, 'Purgatory Maze Stone bag update');
    const afterPurgatory = readGameState(databasePath, account.userId);
    assert.equal(afterPurgatory.releaseCampaignRuns['8301'].activeRun.mapId, 8301);
    assert.equal(afterPurgatory.mazeProgress['2'].enterCount, 1);
    assert.deepEqual(afterPurgatory.inventory, [], 'Purgatory consumes its three required stones');
    assert.ok(received.slice(purgatoryBefore).some((packet) => packet.code === 115 && packet.clientId === 83),
      'the consumed Maze Stones update the bag live');
    assert.equal(socket.readyState, WebSocket.OPEN);
    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
