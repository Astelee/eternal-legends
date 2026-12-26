'use strict';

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

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((packet) => packet.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitForEvent(databasePath, child, getOutput, predicate, label) {
  const deadline = Date.now() + 8000;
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

test('a newly created second character can attack with the bundled battle hero ID', {
  timeout: 30000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'tutorial-battle-order');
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
  let socket;
  let account;

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    for (const username of ['battle-order-seed', 'battle-order-kerrigan']) {
      const response = await registerAndLogin(baseUrl, username);
      assert.equal(response.status, 200);
      if (username.endsWith('kerrigan')) {
        account = (await response.json()).account;
      }
    }
    assert.ok(account);
    assert.equal(account.userId, 2, 'Kerrigan uses an account ID above the hard-coded battle hero ID');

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
        assert.ok(packet.length >= 20);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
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
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3), child, diagnostics, 'second character login');

    send(5127, gameProto.campaign.CampaignReqMsg, {});
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 125
      && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10001),
    child, diagnostics, 'new-character tutorial map');
    await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-started' && Number(details.userId) === account.userId,
      'new-character tutorial setup');

    // Exercise SQL-backed equipped gear on the initialized character, then
    // verify that profile load, battle stats, and local damage use it.
    const setupDb = new DatabaseSync(databasePath);
    try {
      const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      // Seed release-defined passive skills in this isolated account so the
      // native battle payload, displayed stats, and server attack calculation
      // prove the passive effects are carried into combat.
      gameState.skillTree = { 2: 10111, 19: 10411 };
      gameState.inventory = [
        { id: 9001, templateId: 1011001, count: 1, bagType: 4, objectId: account.userId, pos: 0 },
        { id: 9002, templateId: 1030002, count: 1, bagType: 4, objectId: account.userId, pos: 1 },
        { id: 9003, templateId: 1041002, count: 1, bagType: 4, objectId: account.userId, pos: 2 },
        { id: 9004, templateId: 1060002, count: 1, bagType: 4, objectId: account.userId, pos: 3 },
      ];
      setupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(gameState), account.userId);
    } finally {
      setupDb.close();
    }

    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000103 });
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 157),
      child, diagnostics, 'first Huntera battle setup');
    const preparePacket = received.find((packet) => packet.code === 157);
    const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);
    const battleHero = battle.heros[0];
    assert.equal(Number(battle.heros[0].heroId), 1,
      'the battle payload uses the client’s local hero ID');
    assert.equal(Number(battle.heros[0].userId), account.userId,
      'the account identity remains the second character’s SQL ID');
    const battleSkillIds = (battle.heros[0].skillId || []).map(Number);
    assert.ok([10711, 10111, 10411].every((skillId) => battleSkillIds.includes(skillId)),
      'the new Knight receives its opening skill and keeps learned passives in the battle payload');
    assert.equal(Number(battleHero.phyAttack), 18,
      'battle attack includes equipped weapon stats and the release-configured +6% passive');
    assert.equal(Number(battleHero.phyDefence), 44,
      'battle defense includes equipped armor stats and the release-configured +6% passive');
    assert.equal(Number(battleHero.magDefence), 26, 'battle magic defense includes equipped armor stats');
    assert.equal(Number(battleHero.maxHp), 349,
      'battle maximum HP includes equipped Live and the release-configured +6% passive');
    assert.equal(battleHero.slotAvata, '/warrior_arms001', 'battle appearance uses the equipped weapon');
    assert.equal(battleHero.clothAvate, '/warrior_body023', 'battle appearance uses equipped body armor');

    send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 156),
      child, diagnostics, 'battle start');

    // The bundled client pauses and resumes a live battle with these two
    // BattleReqMsg packets. Verify that the server suspends and restores its
    // scheduled turn instead of abandoning the battle or advancing it while
    // the client is paused.
    send(10010, gameProto.battle.BattleReqMsg, { battleId: battle.battleId });
    const paused = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'battle-paused'
        && Number(details.userId) === account.userId
        && details.battleId === battle.battleId,
      'client pause request for the active battle');
    assert.equal(paused.campaignType, 'tutorial');
    assert.ok(Number(paused.remainingDelayMs) >= 0);

    send(10022, gameProto.battle.BattleReqMsg, { battleId: battle.battleId });
    const resumed = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'battle-resumed'
        && Number(details.userId) === account.userId
        && details.battleId === battle.battleId,
      'client resume request for the paused battle');
    assert.equal(resumed.campaignType, 'tutorial');
    assert.equal(resumed.timerRestored, true,
      'resuming restores the previously scheduled battle action');

    // A new character continues with the class's bundled normal attack if
    // the player leaves a turn idle. The idle timer then yields normally to a
    // manually selected class skill on the following turn.
    const idleAction = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-battle-idle-auto-action'
        && Number(details.userId) === account.userId
        && details.battleId === battle.battleId,
      'automatic normal attack for an idle new-character turn');
    assert.equal(Number(idleAction.skillId), 10000,
      'Kerrigan uses the bundled Warrior normal attack when no skill is selected');
    await waitForPackets(received, (packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 10000;
    }), child, diagnostics, 'normal attack packet from idle turn');
    const normalAttack = gameProto.battle.AttackOrderMsg.decode(received.find((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 10000;
    }).body);
    assert.equal(Number(normalAttack.damages[0].damageValue), 18,
      'equipped weapon and passive attack stats raise server-resolved normal damage');
    await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-battle-awaiting-player-action'
        && Number(details.userId) === account.userId
        && details.battleId === battle.battleId
        && Number(details.round) >= 1,
      'next player turn after idle normal attack');
    const enemyLivingIds = new Set([
      ...battle.soldiers.filter((actor) => Number(actor.side) === 2),
      ...battle.heros.filter((actor) => Number(actor.side) === 2),
    ].map((actor) => Number(actor.livingId)));
    const enemyOrder = received.filter((packet) => packet.code === 153)
      .map((packet) => gameProto.battle.AttackOrderMsg.decode(packet.body))
      .find((order) => order.battleId === battle.battleId
        && enemyLivingIds.has(Number(order.livingId)));
    assert.ok(enemyOrder, 'an enemy attack packet names the enemy actor, not the character');
    assert.ok(enemyOrder.damages.some((damage) => Number(damage.livingId) === 1
      || battle.soldiers.some((actor) => Number(actor.side) === 1
        && Number(actor.livingId) === Number(damage.livingId))),
    'enemy damage names a living friendly target');

    send(10008, gameProto.battle.UseSkillMsg, {
      battleId: battle.battleId,
      heroId: 1,
      skillId: 10711,
    });
    await waitForPackets(received, (packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === battle.battleId && Number(attack.orderId) === 10711;
    }), child, diagnostics, 'manual class skill from the second character');

    const attack = gameProto.battle.AttackOrderMsg.decode(
      received.find((packet) => packet.code === 153
        && Number(gameProto.battle.AttackOrderMsg.decode(packet.body).orderId) === 10711).body,
    );
    assert.equal(Number(attack.orderId), 10711);
    assert.ok(Number(attack.damages[0].damageValue) > 0);
    assert.deepEqual(packetErrors, []);
    const action = await waitForEvent(databasePath, child, diagnostics,
      (name, details) => name === 'tutorial-battle-action'
        && Number(details.userId) === account.userId
        && details.attacker === 'hero'
        && Number(details.skillId) === 10711,
      'server accepted Kerrigan’s manual class skill');
    assert.equal(Number(action.skillId), 10711);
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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
