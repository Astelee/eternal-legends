'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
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
  let lastError = 'isolated server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${diagnostics()}`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return response.json();
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${diagnostics()}`);
}

async function waitForPackets(packets, predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${diagnostics()}`);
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

test('native talent and advanced-talent packets update saved state, stats, and live client state', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'talents-protocol');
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
    const authResponse = await registerAndLogin(baseUrl, 'talents-protocol');
    assert.equal(authResponse.status, 200);
    const { account } = await authResponse.json();

    const seedDatabase = new DatabaseSync(databasePath);
    try {
      seedDatabase.exec('PRAGMA busy_timeout = 5000');
      const row = seedDatabase.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      Object.assign(gameState, {
        gold: 1000000,
        gp: 6000000,
        balens: 700,
        boundBalens: 600,
        doubleSkillUnlocked: false,
        skillIndex: 0,
        talentGrade: 0,
        talentPoint: 0,
        talentSkill: '',
        talentTrees: {},
        talentIndex: 0,
        isActiveSecond: false,
        tutorialCompletedAt: Date.now(),
        questProgress: { active: [], completed: [45] },
      });
      seedDatabase.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 50,
        sex = 1, job = 1, game_state = ? WHERE user_id = ?`)
        .run('TalentTester', JSON.stringify(gameState), account.userId);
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
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });
    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 31;
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'initial player info');
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 4434),
      child, diagnostics, 'initial advanced-talent info');
    let advancedInfo = gameProto.advancedtalent.AdvancedTalentInfoMsg.decode(
      received.find((packet) => packet.code === 4434).body,
    );
    assert.deepEqual([Number(advancedInfo.talentGrade), Number(advancedInfo.talentPoint),
      advancedInfo.talentSkill], [0, 0, '']);

    const beforeSecondSkillUnlock = received.length;
    send(8479, gameProto.player.PayTypeMsg, { payType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondSkillUnlock)
      .some((packet) => packet.code === 113), child, diagnostics, 'second skill unlock');
    let skillInfo = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondSkillUnlock).find((packet) => packet.code === 113).body,
    );
    assert.equal(skillInfo.isActiveSecond, true);
    assert.equal(Number(skillInfo.skillIndex), 0);
    let saved = readAccount(databasePath, account.userId).gameState;
    assert.deepEqual([saved.doubleSkillUnlocked, saved.skillIndex, saved.boundBalens, saved.balens],
      [true, 0, 0, 700]);

    const beforeSecondSkillSwitch = received.length;
    send(8480, gameProto.army.HeroSkillChangeMsg, { index: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondSkillSwitch)
      .some((packet) => packet.code === 113), child, diagnostics, 'second skill loadout switch');
    skillInfo = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondSkillSwitch).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(skillInfo.skillIndex), 1);
    assert.equal(skillInfo.isActiveSecond, true);
    assert.equal(readAccount(databasePath, account.userId).gameState.skillIndex, 1);

    const beforeSecondSkillSwitchBack = received.length;
    send(8480, gameProto.army.HeroSkillChangeMsg, { index: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondSkillSwitchBack)
      .some((packet) => packet.code === 113), child, diagnostics, 'switch back to first skill loadout');
    skillInfo = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondSkillSwitchBack).find((packet) => packet.code === 113).body,
    );
    assert.equal(Number(skillInfo.skillIndex), 0);

    const beforeRepeatedUnlock = received.length;
    send(8479, gameProto.player.PayTypeMsg, { payType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeRepeatedUnlock)
      .some((packet) => packet.code === 113), child, diagnostics, 'idempotent second skill unlock');
    saved = readAccount(databasePath, account.userId).gameState;
    assert.deepEqual([saved.boundBalens, saved.balens], [0, 700]);

    const beforeGradeUp = received.length;
    send(5187, gameProto.army.TalentUpGradeReq, { upGrade: 2 });
    await waitForPackets(received, (packets) => packets.slice(beforeGradeUp)
      .some((packet) => packet.code === 4430), child, diagnostics, 'talent grade purchase acknowledgement');
    const gradeReplies = received.slice(beforeGradeUp);
    assert.deepEqual(gradeReplies.map((packet) => packet.code).filter((code) => [4430, 4431].includes(code)), [4431, 4430]);
    assert.equal(gameProto.army.TalentUpGradeMsg.decode(
      gradeReplies.find((packet) => packet.code === 4430).body,
    ).upresult, true);
    const gradeInfo = gameProto.army.HeroTalentMsg.decode(gradeReplies.find((packet) => packet.code === 4431).body);
    assert.equal(Number(gradeInfo.talentGrade), 2);
    assert.equal(Number(gradeInfo.talentPoint), 2);
    assert.deepEqual([readAccount(databasePath, account.userId).gameState.gold,
      readAccount(databasePath, account.userId).gameState.gp], [980000, 5000000]);

    const beforeBranch = received.length;
    send(5189, gameProto.army.HeroTalentReq, { seal1: 1002 });
    await waitForPackets(received, (packets) => packets.slice(beforeBranch)
      .some((packet) => packet.code === 4431), child, diagnostics, 'talent branch selection');
    assert.equal(Number(gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeBranch).find((packet) => packet.code === 4431).body,
    ).currentBranch), 1002);

    const beforeTalentRank = received.length;
    send(5185, gameProto.army.HeroAddPointReqMsg, { skillTempId: 920001, type: 0, subType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeTalentRank)
      .some((packet) => packet.code === 4431), child, diagnostics, 'first talent skill rank');
    const rankReplies = received.slice(beforeTalentRank);
    assert.deepEqual(rankReplies.map((packet) => packet.code), [60, 4431, 4434, 113]);
    const rankUpdate = gameProto.army.UpdatedSkillMsg.decode(rankReplies[0].body);
    assert.equal(Number(rankUpdate.templateId), 920001);
    assert.equal(Number(rankUpdate.type), 1);
    const rankedInfo = gameProto.army.HeroTalentMsg.decode(rankReplies[1].body);
    assert.equal(rankedInfo.talentSkill, '920001');
    assert.equal(Number(rankedInfo.talentPoint), 1);
    const rankedAdvancedInfo = gameProto.advancedtalent.AdvancedTalentInfoMsg.decode(rankReplies[2].body);
    assert.equal(Number(rankedAdvancedInfo.talentPoint), 0,
      'the talent refresh keeps the separate Advanced Talent model current too');
    const rankedHero = gameProto.army.SimpleHeroInfoMsg.decode(rankReplies[3].body);
    assert.ok(rankedHero.skillScript.split(',').includes('920001'));

    const beforeSort = received.length;
    send(5188, gameProto.army.HeroTalentReq, { seal1: 1002, seal2: 1001, seal3: 1003 });
    await waitForPackets(received, (packets) => packets.slice(beforeSort)
      .some((packet) => packet.code === 4431), child, diagnostics, 'talent skill ordering');
    assert.deepEqual(gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeSort).find((packet) => packet.code === 4431).body,
    ).sealOrder.map(Number), [1002, 0, 0]);

    const beforeUnlock = received.length;
    send(5190, gameProto.player.PayTypeMsg, { payType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeUnlock)
      .some((packet) => packet.code === 4431), child, diagnostics, 'second talent unlock');
    assert.equal(gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeUnlock).find((packet) => packet.code === 4431).body,
    ).isActiveSecond, true);
    saved = readAccount(databasePath, account.userId).gameState;
    assert.deepEqual([saved.boundBalens, saved.balens], [0, 100]);

    const beforeSwitch = received.length;
    send(5191, gameProto.army.HeroSkillChangeMsg, { index: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeSwitch)
      .some((packet) => packet.code === 4431), child, diagnostics, 'switch to second talent');
    let talentInfo = gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeSwitch).find((packet) => packet.code === 4431).body,
    );
    assert.equal(Number(talentInfo.talentIndex), 1);
    assert.equal(talentInfo.talentSkill, '');
    const secondTreeHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSwitch).find((packet) => packet.code === 113).body,
    );
    assert.ok(!secondTreeHero.skillScript.split(',').includes('920001'));

    const beforeSecondTreeBranch = received.length;
    send(5189, gameProto.army.HeroTalentReq, { seal1: 1002 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondTreeBranch)
      .some((packet) => packet.code === 4431), child, diagnostics, 'second talent branch selection');

    const beforeSecondTreeRank = received.length;
    send(5185, gameProto.army.HeroAddPointReqMsg, { skillTempId: 920001, type: 0, subType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeSecondTreeRank)
      .some((packet) => packet.code === 4431), child, diagnostics, 'talent rank on second tree');
    talentInfo = gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeSecondTreeRank).find((packet) => packet.code === 4431).body,
    );
    assert.equal(talentInfo.talentSkill, '920001');
    const secondRankedHero = gameProto.army.SimpleHeroInfoMsg.decode(
      received.slice(beforeSecondTreeRank).find((packet) => packet.code === 113).body,
    );
    assert.ok(secondRankedHero.skillScript.split(',').includes('920001'));

    const beforeSwitchBack = received.length;
    send(5191, gameProto.army.HeroSkillChangeMsg, { index: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeSwitchBack)
      .some((packet) => packet.code === 4431), child, diagnostics, 'switch back to first talent');
    talentInfo = gameProto.army.HeroTalentMsg.decode(
      received.slice(beforeSwitchBack).find((packet) => packet.code === 4431).body,
    );
    assert.equal(Number(talentInfo.talentIndex), 0);
    assert.equal(talentInfo.talentSkill, '920001');

    saved = readAccount(databasePath, account.userId).gameState;
    assert.equal(Number(saved.talentGrade), 2);
    assert.equal(Number(saved.talentPoint), 0);
    assert.equal(Number(saved.talentIndex), 0);
    assert.equal(saved.talentTrees['0'].talentSkill, '920001');
    assert.equal(saved.talentTrees['1'].talentSkill, '920001');
    assert.equal(saved.isActiveSecond, true);
    assert.deepEqual(packetErrors, []);

    // The release's advanced-talent grade table begins at character level 81
    // and grade 1 costs 8m Gold plus 10m GP. Seed only this isolated account
    // above that gate so the request test can exercise success and accounting.
    const advancedSeedDb = new DatabaseSync(databasePath);
    try {
      const row = advancedSeedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      Object.assign(gameState, {
        gold: 100000000,
        gp: 100000000,
        advancedTalentGrade: 0,
        advancedTalentPoint: 0,
        advancedTalentSkill: '',
      });
      advancedSeedDb.prepare('UPDATE accounts SET grade = 81, game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(gameState), account.userId);
    } finally {
      advancedSeedDb.close();
    }

    const beforeAdvancedGrade = received.length;
    send(5192, gameProto.advancedtalent.AdvancedTalentReqMsg, { op: 0, upGrade: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeAdvancedGrade)
      .some((packet) => packet.code === 4434), child, diagnostics, 'advanced-talent grade purchase');
    await waitForPackets(received, (packets) => packets.slice(beforeAdvancedGrade)
      .some((packet) => packet.code === 113), child, diagnostics, 'advanced-talent grade hero refresh');
    const advancedGradeReplies = received.slice(beforeAdvancedGrade);
    advancedInfo = gameProto.advancedtalent.AdvancedTalentInfoMsg.decode(
      advancedGradeReplies.find((packet) => packet.code === 4434).body,
    );
    assert.deepEqual([Number(advancedInfo.talentGrade), Number(advancedInfo.talentPoint),
      advancedInfo.talentSkill], [1, 1, '']);
    saved = readAccount(databasePath, account.userId).gameState;
    assert.deepEqual([saved.gold, saved.gp], [92000000, 90000000]);
    const advancedGradeHero = gameProto.army.SimpleHeroInfoMsg.decode(
      advancedGradeReplies.find((packet) => packet.code === 113).body,
    );

    const beforeAdvancedSkill = received.length;
    send(5192, gameProto.advancedtalent.AdvancedTalentReqMsg, {
      op: 2,
      skillTempId: 3100101,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeAdvancedSkill)
      .some((packet) => packet.code === 4434)
      && packets.slice(beforeAdvancedSkill).some((packet) => packet.code === 113),
    child, diagnostics, 'advanced passive skill purchase');
    const advancedSkillReplies = received.slice(beforeAdvancedSkill);
    advancedInfo = gameProto.advancedtalent.AdvancedTalentInfoMsg.decode(
      advancedSkillReplies.find((packet) => packet.code === 4434).body,
    );
    assert.deepEqual([Number(advancedInfo.talentGrade), Number(advancedInfo.talentPoint),
      advancedInfo.talentSkill], [1, 0, '3100101']);
    const advancedHero = gameProto.army.SimpleHeroInfoMsg.decode(
      advancedSkillReplies.find((packet) => packet.code === 113).body,
    );
    const savedAdvanced = readAccount(databasePath, account.userId).gameState;
    assert.equal(Number(advancedHero.totalPhyAttack) - Number(advancedGradeHero.totalPhyAttack), 500);
    assert.ok(Number(advancedHero.fightingCapacity) > Number(advancedGradeHero.fightingCapacity));
    assert.equal(savedAdvanced.advancedTalentSkill, '3100101');

    const beforeAdvancedReset = received.length;
    send(5192, gameProto.advancedtalent.AdvancedTalentReqMsg, { op: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeAdvancedReset)
      .some((packet) => packet.code === 4434), child, diagnostics, 'advanced-talent point reset');
    advancedInfo = gameProto.advancedtalent.AdvancedTalentInfoMsg.decode(
      received.slice(beforeAdvancedReset).find((packet) => packet.code === 4434).body,
    );
    assert.deepEqual([Number(advancedInfo.talentGrade), Number(advancedInfo.talentPoint),
      advancedInfo.talentSkill], [1, 1, '']);
    saved = readAccount(databasePath, account.userId).gameState;
    assert.equal(Number(saved.gold), 91995000);
    assert.equal(saved.advancedTalentSkill, '');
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

