'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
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

async function waitFor(predicate, child, label, diagnostics, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function releaseRows(name) {
  const projectRoot = path.resolve(__dirname, '..');
  const version = process.env.CLIENT_PROTOCOL_VERSION === '4.2.0.0' ? '4.2.0.0' : '4.1.12';
  const releaseMap = JSON.parse(fs.readFileSync(
    path.join(projectRoot, 'server', 'data', `release-config-map-${version}.json`), 'utf8'));
  const logicalPath = `res/release/config/${name}.json`;
  const mappedPath = releaseMap[logicalPath];
  assert.ok(mappedPath, `active release maps ${name}`);
  return JSON.parse(fs.readFileSync(path.join(projectRoot, mappedPath), 'utf8'))[name];
}

function arenaWeekKey(timestamp = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
  const day = Date.UTC(Number(parts.year), Number(parts.month) - 1,
    Number(parts.day) - (Number(parts.hour) < 5 ? 1 : 0));
  const week = new Date(day);
  week.setUTCDate(week.getUTCDate() - ((week.getUTCDay() + 6) % 7));
  return week.toISOString().slice(0, 10);
}

test('Sylph Arena battle settlement and weekly rank reward follow server-owned release rules', {
  timeout: 180000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-sylph-arena-weekly-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const base = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TUTORIAL_BATTLE_FIRST_TURN_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '0',
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const packets = [];
  let socket;
  try {
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, 'isolated server health', () => output);
    const login = await registerAndLogin(base, `sylph-weekly-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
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
        packets.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8),
          body: packet.subarray(20) });
      } catch (error) {
        packets.push({ error });
      }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, messageType, payload, clientId) => {
      const body = messageType ? Buffer.from(messageType.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const waitPacket = async (clientId, code, label) => {
      await waitFor(() => packets.some((packet) => packet.clientId === clientId && packet.code === code),
        child, label, () => `${output}\npackets: ${packets.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`);
      return packets.find((packet) => packet.clientId === clientId && packet.code === code);
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitPacket(1, 3, 'game login');
    await new Promise((resolve) => setTimeout(resolve, 600));

    const dbPath = path.join(dataDir, 'game.sqlite');
    const beforeDailyDb = new DatabaseSync(dbPath, { readOnly: true });
    const beforeDailyState = JSON.parse(beforeDailyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    beforeDailyDb.close();
    send(8728, gameProto.pet.RankRewardMsg, { type: 1, opType: 1 }, 27);
    const dailyStatus = gameProto.pet.RankRewardMsg.decode((await waitPacket(27, 4613,
      'daily rank reward status')).body);
    assert.equal(Number(dailyStatus.type), 1);
    assert.equal(Number(dailyStatus.status), 2,
      'the local release has no daily score-band reward and does not fabricate one');
    const afterDailyDb = new DatabaseSync(dbPath, { readOnly: true });
    const afterDailyState = JSON.parse(afterDailyDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    afterDailyDb.close();
    assert.deepEqual(afterDailyState, beforeDailyState,
      'daily rank status does not mutate account state without release reward data');

    const weekKey = arenaWeekKey();
    const previousWeek = new Date(`${weekKey}T00:00:00.000Z`);
    previousWeek.setUTCDate(previousWeek.getUTCDate() - 7);
    const previousWeekKey = previousWeek.toISOString().slice(0, 10);
    const scoreBand = releaseRows('t_s_dropcondition').filter((row) =>
      Number(row.CondictionType) === 38 && Array.isArray(row.Para1)
      && Number(row.Para1[0]) === 2 && Array.isArray(row.Para2))
      .sort((a, b) => Number(a.Para2[0]) - Number(b.Para2[0]))[0];
    assert.ok(scoreBand, 'active release has a Sylph Arena weekly score band');
    const closingScore = Number(scoreBand.Para2[0]);
    const seedDb = new DatabaseSync(dbPath);
    const seedState = JSON.parse(seedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    seedState.petChallenge = {
      ...(seedState.petChallenge || {}),
      score: closingScore,
      weeklyPeriodKey: previousWeekKey,
      weeklyPendingRewards: [],
      weeklyClaimedWeek: '',
    };
    seedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(seedState), Number(account.userId));
    seedDb.close();

    send(8728, gameProto.pet.RankRewardMsg, { type: 2, opType: 1 }, 28);
    const status = gameProto.pet.RankRewardMsg.decode((await waitPacket(28, 4613,
      'weekly rank reward status')).body);
    assert.equal(Number(status.type), 2);
    const statusDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const statusState = JSON.parse(statusDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const statusEvents = statusDb.prepare(
      "SELECT name, details_json FROM events WHERE name LIKE 'sylph-arena-weekly-%' OR name = 'sylph-arena-rank-reward-response' ORDER BY id",
    ).all();
    statusDb.close();
    assert.equal(Number(status.status), 1, `eligible weekly reward is reported as mailed; state=${JSON.stringify(statusState.petChallenge)}, events=${JSON.stringify(statusEvents)}`);

    const config = releaseRows('t_s_config').find((row) => row.ConfigName === 'Pet_resetting_ratio');
    const decayPercent = Number(config && config.ConfigValue) || 20;
    const settledDb = new DatabaseSync(dbPath, { readOnly: true });
    const settledState = JSON.parse(settledDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const settlementEvents = settledDb.prepare(
      "SELECT details_json FROM events WHERE name = 'sylph-arena-weekly-settlement'",
    ).all().map((row) => JSON.parse(row.details_json));
    settledDb.close();
    assert.equal(settlementEvents.length, 1);
    assert.equal(settledState.petChallenge.weeklyLastSettledWeek, previousWeekKey);
    assert.equal(settledState.petChallenge.weeklyClaimedWeek, previousWeekKey);
    assert.deepEqual(settledState.petChallenge.weeklyPendingRewards, []);
    assert.equal(Number(settledState.petChallenge.score),
      Math.floor(closingScore * (100 - decayPercent) / 100));
    const weeklyMails = (settledState.mailbox || []).filter((mail) =>
      String(mail.title || '') === 'Sylph Arena Weekly Rewards');
    assert.equal(weeklyMails.length, 1);
    assert.ok(weeklyMails[0].attachments.length > 0);

    send(8728, gameProto.pet.RankRewardMsg, { type: 2, opType: 1 }, 29);
    const duplicateStatus = gameProto.pet.RankRewardMsg.decode((await waitPacket(29, 4613,
      'duplicate weekly rank reward status')).body);
    assert.equal(Number(duplicateStatus.status), 1);
    const duplicateDb = new DatabaseSync(dbPath, { readOnly: true });
    const duplicateState = JSON.parse(duplicateDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    assert.equal(duplicateState.mailbox.filter((mail) =>
      String(mail.title || '') === 'Sylph Arena Weekly Rewards').length, 1);
    assert.equal(Number(duplicateDb.prepare(
      "SELECT COUNT(*) AS count FROM events WHERE name = 'sylph-arena-weekly-settlement'",
    ).get().count), 1);
    duplicateDb.close();

    const arenaDb = new DatabaseSync(dbPath);
    const battleSeedState = JSON.parse(arenaDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    const scoreBeforeBattle = Number(battleSeedState.petChallenge.score) || 0;
    battleSeedState.sylphs = [77, 78, 79].map((petId, index) => ({
      petId,
      templateId: [101101, 102101, 103101][index],
      curGrade: 10,
      curGp: 100,
      power: 30_000_000_000,
      intel: 30_000_000_000,
      maxHp: 10_000_000_000,
      isFight: true,
    }));
    battleSeedState.petChallengeFormation = '77,78,79,0,0,0';
    battleSeedState.petChallengeFightIndex = '77,78,79';
    arenaDb.prepare('UPDATE accounts SET grade = 80, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(battleSeedState), Number(account.userId));
    arenaDb.close();
    const practiceOpponentId = 1_900_000_000 + (Number(account.userId) % 40_000) * 4;
    send(8724, gameProto.player.ChallengeMsg, { tarUserId: practiceOpponentId }, 30);
    const preparation = gameProto.battle.BattlePrepareMsg.decode((await waitPacket(30, 157,
      'Sylph Arena practice battle preparation')).body);
    assert.equal(Number(preparation.battleType), 35);
    assert.equal(preparation.pets.filter((pet) => Number(pet.side) === 1).length, 3);
    assert.equal(preparation.pets.filter((pet) => Number(pet.side) === 2).length, 3);
    send(10007, gameProto.battle.LoadOverMsg, { battleId: String(preparation.battleId) }, 31);
    const battleReady = gameProto.battle.BattleStartMsg.decode((await waitPacket(31, 156,
      'Sylph Arena battle ready')).body);
    assert.equal(Number(battleReady.mainType), 35);
    const firstAttack = gameProto.battle.AttackOrderMsg.decode((await waitPacket(31, 153,
      'first server-simulated Sylph attack')).body);
    assert.ok(Number(firstAttack.orderId) > 0);
    await waitFor(() => {
      const eventDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return Boolean(eventDb.prepare(
          "SELECT 1 FROM events WHERE name = 'sylph-arena-battle-settled'",
        ).get());
      } finally { eventDb.close(); }
    }, child, 'server-owned Sylph Arena battle settlement',
    () => `${output}\npackets: ${packets.map((packet) => `${packet.clientId}:${packet.code}`).join(',')}`,
    150000);
    const battleReport = gameProto.battle.BattleReportMsg.decode((await waitPacket(31, 4103,
      'native Sylph Arena battle report')).body);
    assert.equal(String(battleReport.battleId), String(preparation.battleId));
    assert.equal(Number(battleReport.battleScene), 35);
    assert.ok([1, 2].includes(Number(battleReport.battleResult)));
    const settledBattleDb = new DatabaseSync(dbPath, { readOnly: true });
    const settledBattleState = JSON.parse(settledBattleDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(Number(account.userId)).game_state);
    const battleEvent = JSON.parse(settledBattleDb.prepare(
      "SELECT details_json FROM events WHERE name = 'sylph-arena-battle-settled' ORDER BY id DESC LIMIT 1",
    ).get().details_json);
    settledBattleDb.close();
    assert.equal(Number(settledBattleState.petChallenge.attemptsUsed), 1,
      'one successful native preparation consumes one attempt');
    assert.equal(Number(settledBattleState.petChallenge.score), scoreBeforeBattle + battleEvent.scoreDelta,
      'score changes only by the server-settled win or loss delta');
    assert.equal(Number(battleEvent.result), Number(battleReport.battleResult));
    assert.equal(String(battleEvent.battleId), String(preparation.battleId));
    assert.equal(settledBattleState.petChallenge.challengeLog.length, 1);
    assert.equal(Number(settledBattleState.petChallenge.challengeLog[0].result), Number(battleReport.battleResult));
    assert.equal(Number(settledBattleState.petChallenge.challengeLog[0].score), Number(battleEvent.scoreDelta));
    assert.ok(packets.filter((packet) => packet.code === 153).length > 1,
      'all server-controlled Sylph turns advance beyond the first action');
    assert.deepEqual(packets.filter((packet) => packet.error).map((packet) => packet.error.message), []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedDataDir = path.resolve(dataDir);
    if (resolvedDataDir.startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(resolvedDataDir, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
    }
  }
});
