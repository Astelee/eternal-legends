'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
  let lastError = 'server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function readAccount(databasePath, userId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = database.prepare('SELECT grade, game_state FROM accounts WHERE user_id = ?').get(userId);
    return { grade: Number(row.grade), gameState: JSON.parse(row.game_state || '{}') };
  } finally {
    database.close();
  }
}

async function waitForEvent(databasePath, child, getOutput, predicate, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let rows;
    try {
      rows = database.prepare('SELECT id, name, details_json FROM events ORDER BY id').all();
    } finally {
      database.close();
    }
    const event = rows.find((row) => predicate(row.name, JSON.parse(row.details_json || '{}')));
    if (event) return { event, rows };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}: ${getOutput()}`);
}

test('tutorial quest claims enter the city and apply the shipped level progression live', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-tutorial-finish-'));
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
  const diagnostics = () => {
    if (!fs.existsSync(databasePath)) return output;
    let database;
    try {
      database = new DatabaseSync(databasePath, { readOnly: true });
      const events = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 8').all();
      return `${output}\nrecent events: ${JSON.stringify(events)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) {
      return `${output}\nevents unavailable: ${error.message}`;
    } finally {
      database?.close();
    }
  };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    // Allocate UID 1 first so this new tutorial character uses UID 2, matching
    // the real Kerrigan profile and guarding against account-ID assumptions.
    const precedingGuest = await registerAndLogin(baseUrl, 'tutorial-finish-uid-one');
    assert.equal(precedingGuest.status, 200);
    const guestResponse = await registerAndLogin(baseUrl, 'tutorial-finish-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();
    assert.equal(account.userId, 2, 'the tutorial handoff works for a non-first character UID');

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
        assert.ok(packet.length >= 20, `short protocol packet (${packet.length} bytes)`);
        assert.equal(packet.readUInt16BE(0), 29099, 'protocol packet has the expected magic');
        assert.equal(packet.readUInt16BE(2), packet.length, 'protocol packet length matches');
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet), 'protocol checksum matches');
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
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = Buffer.from(proto.encode(payload).finish());
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };
    const sendEmpty = (code) => {
      socket.send(encodeGamePacket(code, clientId, Buffer.alloc(0), clientTxKey));
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, diagnostics, 'gateway player record');

    // The bundled client reports each saved tutorial-guide node through the
    // legacy-named U_C_PLAYER_NOVICE request (5017). Persist this independently
    // of campaign quest claims so a reconnect does not replay completed steps.
    send(5017, gameProto.novice.NoviceReqMsgMsg, { newNoviceProcess: 11000 });
    const noviceProgress = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'novice-progress'
        && Number(details.nodeId) === 11000 && Number(details.userId) === Number(account.userId),
      'tutorial guide progress persistence');
    assert.ok(noviceProgress.rows.length > 0);
    assert.equal(readAccount(databasePath, account.userId).gameState.newNoviceProcess, '11000');
    assert.equal(socket.readyState, WebSocket.OPEN, 'saving novice progress keeps the game connection open');
    const beforeNoviceRefresh = received.length;
    sendEmpty(5016);
    await waitForPackets(received, (packets) => packets.slice(beforeNoviceRefresh)
      .some((packet) => packet.code === 3), child, diagnostics, 'novice progress player refresh');
    const refreshedNovicePlayer = gameProto.player.PlayerMsg.decode(
      received.slice(beforeNoviceRefresh).find((packet) => packet.code === 3).body,
    );
    assert.equal(refreshedNovicePlayer.newNoviceProcess, '11000',
      'the next native PlayerMsg exposes the saved guide node');

    // The normal login handler restarts unfinished tutorials. Seed the
    // post-Tauren precondition afterward so this test covers only the
    // claim/reward/finish protocol slice without changing its real setup.
    const database = new DatabaseSync(databasePath);
    database.exec('PRAGMA busy_timeout = 5000');
    const gameState = {
      weary: 200,
      gold: 123,
      gp: 0,
      inventory: [],
      completedCampaignNodes: [1000106, 1000205],
      questProgress: {
        active: [{ templateId: 50, conditions: [0, 0, 0, 0], addDate: '2026-10-26 00:00:00' }],
        completed: [10, 20, 30, 40, 45],
      },
    };
    database.prepare('UPDATE accounts SET grade = 5, job = 1, sex = 1, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();

    send(5127, gameProto.campaign.CampaignReqMsg, {});
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 125
      && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10001),
    child, diagnostics, 'first tutorial map');
    send(5032, gameProto.campaign.CallBackReqMsg, { mapId: 10001, nodeId: 1000106, cmd: 2 });
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 125
      && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10002),
    child, diagnostics, 'second tutorial map');

    const beforePrematureFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: -1 });
    const rejected = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-campaign-finish-request' && details.accepted === false,
      'pre-claim finish rejection');
    assert.equal(received.slice(beforePrematureFinish).some((packet) => packet.code === 134), false,
      'the client receives no campaign-finish response before claiming quest 50');
    assert.equal(received.slice(beforePrematureFinish).some((packet) => packet.code === 6
      && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2), false,
    'the city login state is not sent before the claim');
    assert.equal(readAccount(databasePath, account.userId).gameState.tutorialCompletedAt, undefined);
    assert.ok(rejected.rows.some((row) => row.name === 'tutorial-campaign-map-entered'),
      'the second map was entered before the rejected finish request');

    const beforeClaim = received.length;
    // The pinned client reports its stale Dinah node when the user clicks the
    // completed Reclaim the City task. That packet claims quest 50; the server
    // must then hand off to the city on this same connection because this
    // client does not reliably send the separate finish command.
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000107 });
    await waitForPackets(received, (packets) => {
      const claimPackets = packets.slice(beforeClaim);
      return claimPackets.some((packet) => packet.code === 52
        && Number(gameProto.quest.QuestFinishedRspMsg.decode(packet.body).templateId) === 50)
        && claimPackets.some((packet) => packet.code === 134)
        && claimPackets.some((packet) => packet.code === 6
          && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2);
    }, child, diagnostics, 'quest claim and live city handoff');
    assert.deepEqual(packetErrors, []);
    const claimPackets = received.slice(beforeClaim);
    const claimAckIndex = claimPackets.findIndex((packet) => packet.code === 52
      && Number(gameProto.quest.QuestFinishedRspMsg.decode(packet.body).templateId) === 50);
    const cityFinishIndex = claimPackets.findIndex((packet) => packet.code === 134);
    const cityStateIndex = claimPackets.findIndex((packet) => packet.code === 6
      && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2);
    assert.ok(claimAckIndex >= 0 && claimAckIndex < cityFinishIndex && cityFinishIndex < cityStateIndex,
      'the reward claim is acknowledged before the campaign-finish and city-state packets');
    assert.deepEqual(
      gameProto.campaign.CampaignFinishReqMsg.decode(claimPackets[cityFinishIndex].body).userId.map(Number),
      [account.userId],
    );
    const finalCityHeroInfo = claimPackets.filter((packet) => packet.code === 113).at(-1);
    assert.ok(finalCityHeroInfo, 'the city handoff sends a final authoritative hero skill record');
    const finalCitySkills = gameProto.army.SimpleHeroInfoMsg.decode(finalCityHeroInfo.body);
    assert.ok(String(finalCitySkills.skillScript).split(',').map(Number).includes(10811),
      'the Knight intro skill remains learned in the post-intro hero record');

    const afterClaim = readAccount(databasePath, account.userId);
    assert.ok(afterClaim.gameState.questProgress.completed.includes(50));
    assert.ok(Number(afterClaim.gameState.tutorialCompletedAt) > 0,
      'the tutorial completion is persisted with the live city transition');
    assert.equal(String(afterClaim.gameState.newNoviceProcess).split('_').includes('150'), true);
    assert.equal(afterClaim.gameState.gold, 123);
    assert.equal(afterClaim.gameState.gp, 0);
    assert.deepEqual(afterClaim.gameState.inventory, []);

    // The pinned Ultra client sends later quest claims on 5014 (0x1396),
    // while its native QuestManage finish listener still listens on response
    // code 52. Re-seed the shipped Preparation objective to cover both enums.
    const preparationDatabase = new DatabaseSync(databasePath);
    const preparationRow = preparationDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId);
    const preparationState = JSON.parse(preparationRow.game_state || '{}');
    preparationState.questProgress = {
      active: [{ templateId: 52, conditions: [200, 0, 0, 0], addDate: '2026-10-26 00:00:00' }],
      completed: [10, 20, 30, 40, 45, 50, 51],
    };
    preparationDatabase.prepare('UPDATE accounts SET grade = 6, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(preparationState), account.userId);
    preparationDatabase.close();

    const beforePreparationClaim = received.length;
    send(5014, gameProto.quest.QuestFinishedReqMsg, {
      templateId: 52,
      rewardItemId: 0,
      isPass: false,
    });
    await waitForPackets(received, (packets) => packets.slice(beforePreparationClaim).some((packet) => (
      packet.code === 52
      && Number(gameProto.quest.QuestFinishedRspMsg.decode(packet.body).templateId) === 52
    )), child, diagnostics, 'current-client Preparation claim acknowledgement');
    assert.equal(received.slice(beforePreparationClaim).some((packet) => packet.code === 5014), false,
      'the finish response uses the code consumed by the bundled client');
    assert.deepEqual(packetErrors, []);
    const preparationAfterClaim = readAccount(databasePath, account.userId);
    assert.ok(preparationAfterClaim.gameState.questProgress.completed.includes(52),
      'the 200/200 Preparation quest is completed from protocol 5014');
    assert.ok(preparationAfterClaim.grade >= 6,
      'Preparation applies its shipped 4,000 Player GP reward');

    assert.equal(received.slice(beforePreparationClaim).some((packet) => packet.code === 134), false,
      'an unrelated later quest does not repeat the already completed city handoff');

    const completed = readAccount(databasePath, account.userId);
    assert.ok(Number(completed.gameState.tutorialCompletedAt) > 0);
    assert.ok(completed.gameState.questProgress.completed.includes(50));
    assert.equal(String(completed.gameState.newNoviceProcess).split('_').includes('150'), true);
    assert.equal(completed.gameState.tutorialBlessingGranted, true,
      'finishing the intro persists Dinah’s free second skill unlock');
    const events = new DatabaseSync(databasePath, { readOnly: true });
    let rows;
    try {
      rows = events.prepare('SELECT id, name, details_json FROM events ORDER BY id').all();
    } finally {
      events.close();
    }
    const claimed = rows.find((row) => row.name === 'tutorial-reclaim-city-claimed');
    const cityEntered = rows.find((row) => row.name === 'tutorial-city-entered');
    assert.ok(claimed && cityEntered);
    assert.ok(claimed.id < cityEntered.id, 'the reward claim is recorded before the city transition');

    // Exercise the level-4 -> level-5 starter reward through the authenticated
    // native quest packet. The configured Tauren kill and the five opening
    // campaign rewards are represented in this isolated pre-claim snapshot;
    // the packet itself must perform the quest validation, grant, persistence,
    // live player/hero/bag refresh, and native acknowledgement.
    const earlyQuestDatabase = new DatabaseSync(databasePath);
    const earlyQuestRow = earlyQuestDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId);
    const earlyQuestState = JSON.parse(earlyQuestRow.game_state || '{}');
    earlyQuestState.gp = 3500;
    earlyQuestState.gold = 0;
    earlyQuestState.inventory = [];
    earlyQuestState.completedCampaignNodes = [1000103, 1000104, 1000106, 1000203, 1000205];
    earlyQuestState.questCounters = { ...(earlyQuestState.questCounters || {}), '45:1': 1 };
    earlyQuestState.questProgress = {
      active: [{ templateId: 45, conditions: [1, 0, 0, 0], addDate: '2026-10-26 00:00:00' }],
      completed: [10, 20, 30, 40],
    };
    earlyQuestDatabase.prepare(
      'UPDATE accounts SET grade = 4, job = 1, sex = 1, game_state = ? WHERE user_id = ?',
    ).run(JSON.stringify(earlyQuestState), account.userId);
    earlyQuestDatabase.close();

    const beforeEarlyQuestClaim = received.length;
    send(5014, gameProto.quest.QuestFinishedReqMsg, {
      templateId: 45,
      rewardItemId: 0,
      isPass: false,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeEarlyQuestClaim).some((packet) => (
      packet.code === 52
      && Number(gameProto.quest.QuestFinishedRspMsg.decode(packet.body).templateId) === 45
    )), child, diagnostics, 'level-5 starter quest acknowledgement');

    const earlyQuestPackets = received.slice(beforeEarlyQuestClaim);
    const levelFivePlayer = earlyQuestPackets.find((packet) => packet.code === 3);
    assert.ok(levelFivePlayer, 'the live player record is sent during the quest claim');
    assert.equal(Number(gameProto.player.PlayerMsg.decode(levelFivePlayer.body).grades), 5,
      'the live player packet reflects the level gained from the shipped quest EXP');
    assert.ok(earlyQuestPackets.some((packet) => packet.code === 112),
      'the active quest list is refreshed immediately');
    assert.ok(earlyQuestPackets.some((packet) => packet.code === 113),
      'the newly equipped starter gear refreshes the hero record immediately');

    const afterEarlyQuestClaim = readAccount(databasePath, account.userId);
    assert.equal(afterEarlyQuestClaim.grade, 5);
    assert.equal(afterEarlyQuestClaim.gameState.gp, 3500);
    assert.equal(afterEarlyQuestClaim.gameState.gold, 10000);
    assert.ok(afterEarlyQuestClaim.gameState.questProgress.completed.includes(45));
    assert.deepEqual(afterEarlyQuestClaim.gameState.questProgress.active, [],
      'the finish packet clears the old task before the client requests the next one');
    assert.deepEqual(afterEarlyQuestClaim.gameState.inventory
      .map((item) => Number(item.templateId)).sort((a, b) => a - b),
    [1011002, 1030002, 1041002, 1060002],
    'the four class-specific reward items are persisted in equipped slots');

    const beforeNextQuestRequest = received.length;
    send(5012, gameProto.quest.QuestAddedMsg, { questId: [50] });
    await waitForPackets(received, (packets) => packets.slice(beforeNextQuestRequest).some((packet) => (
      packet.code === 5012
      && gameProto.quest.QuestAddedMsg.decode(packet.body).questId.map(Number).includes(50)
    )), child, diagnostics, 'next tutorial quest acceptance');
    const afterNextQuestRequest = readAccount(databasePath, account.userId);
    assert.equal(afterNextQuestRequest.gameState.questProgress.active[0].templateId, 50,
      'the server accepts the next quest through the native 5012 request');

    const guideSeedDatabase = new DatabaseSync(databasePath);
    const guideSeedState = readAccount(databasePath, account.userId).gameState;
    guideSeedState.boundBalens = 7;
    guideSeedState.soloArena = {
      ...(guideSeedState.soloArena || {}),
      challengeLog: [{ battleId: 1 }, { battleId: 2 }],
      challengeCount: 2,
      winCount: 1,
    };
    guideSeedDatabase.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(guideSeedState), account.userId);
    guideSeedDatabase.close();
    const beforeGuideInfo = received.length;
    send(9037, gameProto.guide.GuideRequestInfoMsg, { op: 0, id: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeGuideInfo).some((packet) => (
      packet.code === 533
      && Number(gameProto.guide.GuideInfoMsg.decode(packet.body).id) === 2
    )), child, diagnostics, 'completed Solo Arena beginner guide snapshot');
    const guideInfo = gameProto.guide.GuideInfoMsg.decode(
      received.slice(beforeGuideInfo).find((packet) => packet.code === 533).body,
    );
    assert.equal(Number(guideInfo.status), 1);
    assert.deepEqual(guideInfo.guideTask.map((task) => [Number(task.id), Number(task.value), Number(task.status)]),
      [[4, 2, 1], [5, 1, 1]]);

    const beforeGuideClaim = received.length;
    send(9037, gameProto.guide.GuideRequestInfoMsg, { op: 1, id: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeGuideClaim).some((packet) => (
      packet.code === 533
      && Number(gameProto.guide.GuideInfoMsg.decode(packet.body).id) === 2
      && Number(gameProto.guide.GuideInfoMsg.decode(packet.body).status) === 2
    )), child, diagnostics, 'Solo Arena guide reward claim');
    const afterGuideClaim = readAccount(databasePath, account.userId);
    assert.equal(Number(afterGuideClaim.gameState.boundBalens), 27);
    assert.ok(afterGuideClaim.gameState.beginnerGuide.claimedSystemIds.includes(2));

    const beforeDuplicateGuideClaim = received.length;
    send(9037, gameProto.guide.GuideRequestInfoMsg, { op: 1, id: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeDuplicateGuideClaim).some((packet) => (
      packet.code === 533
      && Number(gameProto.guide.GuideInfoMsg.decode(packet.body).id) === 2
    )), child, diagnostics, 'duplicate beginner guide claim response');
    assert.equal(Number(readAccount(databasePath, account.userId).gameState.boundBalens), 27,
      'a repeated claim does not grant the configured Bound Balens again');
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
    // Windows can hold the isolated SQLite file handle briefly after the
    // server process exits. Retry transient cleanup locks without masking
    // failures from the protocol assertions above.
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error && error.code)) throw error;
    }
  }
});
