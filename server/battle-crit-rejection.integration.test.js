'use strict';

// Wire-level tests for the battle fixes:
//  - Fix 1 (crit): with WARTUNE_BATTLE_CRIT_CHANCE=1 the idle normal attack
//    carries extraData=1 on its damage (the client's crit/"havoc" flag) and
//    logs a tutorial-battle-critical-hit event; with chance=0 it carries 0.
//  - Fix 1b (block): with WARTUNE_BATTLE_BLOCK_CHANCE=1 the idle normal
//    attack carries parry=true on its damage (the client's block flag),
//    deals half damage, and logs a tutorial-battle-block event; with
//    chance=0 it carries parry=false. The old crit pity timer is gone:
//    no seeded drought can force a crit anymore.
//  - Fix 2 (wrong skill): tapping a rage skill the hero cannot afford
//    (10811 costs 10 rage, hero starts at 0) now gets a HeroOrderMsg (75)
//    with result=1 and a tutorial-battle-action-rejected event naming the
//    reason, instead of silence followed by a basic attack 5 s later.
//
// Each test spawns its own isolated local server (same harness as
// tutorial-battle-order.integration.test.js) and plays the opening
// tutorial battle (campaign 1000103) over the real encrypted protocol.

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

// Start an isolated server and drive a fresh character into the opening
// tutorial battle, returning the live battle and the packet helpers.
// The caller owns closing the socket and killing the child (via `cleanup`).
// extraEnv may carry `seedTutorialBlessing: true` (not a server env var):
// it sets gameState.tutorialBlessingGranted on the test account so the
// hero also knows the follow-up skill 10811.
async function startTutorialBattle(t, extraEnv) {
  const { seedTutorialBlessing, ...serverEnv } = extraEnv || {};
  const tempRoot = createTestWorkspace(t, 'battle-crit-rejection');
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
      ...serverEnv,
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
  // Register a seed account first (it initializes the realm state), then
  // the test account — the second character (userId 2) is the one that
  // receives the new-character tutorial map, mirroring
  // tutorial-battle-order.integration.test.js.
  let account;
  for (const username of ['battle-crit-seed', 'battle-crit-rejection']) {
    const response = await registerAndLogin(baseUrl, username);
    assert.equal(response.status, 200);
    if (username.endsWith('battle-crit-rejection')) {
      account = (await response.json()).account;
    }
  }
  assert.ok(account);
  assert.equal(account.userId, 2, 'the test character uses the second account ID');

  if (seedTutorialBlessing) {
    // Unlock the Dinah follow-up skill (10811) on the test account so the
    // hero knows a rage-costing skill. The battle setup re-reads the
    // gameState, mirroring the gear/skill seeding in
    // tutorial-battle-order.integration.test.js.
    const setupDb = new DatabaseSync(databasePath);
    try {
      const row = setupDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId);
      const gameState = JSON.parse(row.game_state || '{}');
      if (seedTutorialBlessing) gameState.tutorialBlessingGranted = true;
      setupDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(gameState), account.userId);
    } finally {
      setupDb.close();
    }
  }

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
  // The login handshake resets the rolling packet key; the next packet
  // must be encrypted from the default key again.
  clientTxKey = DEFAULT_KEY.slice();
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
    child, diagnostics, 'character login');

  send(5127, gameProto.campaign.CampaignReqMsg, {});
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 125
    && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 10001),
  child, diagnostics, 'new-character tutorial map');
  await waitForEvent(databasePath, child, diagnostics,
    (name, details) => name === 'tutorial-started' && Number(details.userId) === account.userId,
    'new-character tutorial setup');

  send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 1000103 });
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 157),
    child, diagnostics, 'first Huntera battle setup');
  const preparePacket = received.find((packet) => packet.code === 157);
  const battle = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);

  send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 156),
    child, diagnostics, 'battle start');

  return {
    account, battle, received, packetErrors, child, diagnostics, databasePath, send, cleanup, socket,
    waitForPackets: (predicate, label) => waitForPackets(received, predicate, child, diagnostics, label),
    waitForEvent: (predicate, label) => waitForEvent(databasePath, child, diagnostics, predicate, label),
  };
}

function findAttackOrder(received, battleId, orderId) {
  const packet = received.find((entry) => {
    if (entry.code !== 153) return false;
    const attack = gameProto.battle.AttackOrderMsg.decode(entry.body);
    return attack.battleId === battleId && Number(attack.orderId) === orderId;
  });
  return packet ? gameProto.battle.AttackOrderMsg.decode(packet.body) : null;
}

test('a forced critical hit carries extraData=1 on the wire', {
  timeout: 30000,
}, async (t) => {
  const session = await startTutorialBattle(t, { WARTUNE_BATTLE_CRIT_CHANCE: '1' });
  try {
    // The idle timer fires the bundled normal attack (10000) on the first
    // hero turn; with the crit chance forced to 1 it must crit.
    await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-idle-auto-action'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId,
      'automatic normal attack for an idle turn');
    await session.waitForPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === session.battle.battleId && Number(attack.orderId) === 10000;
    }), 'normal attack packet from idle turn');
    const attack = findAttackOrder(session.received, session.battle.battleId, 10000);
    assert.ok(attack, 'the idle normal attack reached the client');
    assert.ok(attack.damages.length > 0, 'the attack damaged a target');
    assert.equal(Number(attack.damages[0].extraData), 1,
      'a critical hit sets the client crit flag (extraData bit 0) on its damage');
    assert.ok(Number(attack.damages[0].damageValue) > 0);
    const critEvent = await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-critical-hit'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId
        && Number(details.skillId) === 10000,
      'server critical-hit event for the hero normal attack');
    assert.equal(Number(critEvent.skillId), 10000);
    assert.equal(Number(critEvent.chance), 100, 'forced crit chance is 100%');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});

test('a forced non-critical hit carries extraData=0 on the wire', {
  timeout: 30000,
}, async (t) => {
  const session = await startTutorialBattle(t, { WARTUNE_BATTLE_CRIT_CHANCE: '0' });
  try {
    await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-idle-auto-action'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId,
      'automatic normal attack for an idle turn');
    await session.waitForPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === session.battle.battleId && Number(attack.orderId) === 10000;
    }), 'normal attack packet from idle turn');
    const attack = findAttackOrder(session.received, session.battle.battleId, 10000);
    assert.ok(attack, 'the idle normal attack reached the client');
    assert.ok(attack.damages.length > 0, 'the attack damaged a target');
    assert.equal(Number(attack.damages[0].extraData), 0,
      'a non-critical hit leaves the client crit flag clear');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});

test('a forced block carries parry=true and halves the damage on the wire', {
  timeout: 60000,
}, async (t) => {
  // Crit is forced off in both sessions so the comparison is deterministic:
  // base damage is the same fresh-hero normal attack, and only the block
  // differs. The blocked session must deal exactly floor(unblocked / 2).
  const blocked = await startTutorialBattle(t, {
    WARTUNE_BATTLE_CRIT_CHANCE: '0', WARTUNE_BATTLE_BLOCK_CHANCE: '1',
  });
  const unblocked = await startTutorialBattle(t, {
    WARTUNE_BATTLE_CRIT_CHANCE: '0', WARTUNE_BATTLE_BLOCK_CHANCE: '0',
  });
  try {
    const idleAttack = async (session) => {
      await session.waitForEvent(
        (name, details) => name === 'tutorial-battle-idle-auto-action'
          && Number(details.userId) === session.account.userId
          && details.battleId === session.battle.battleId,
        'automatic normal attack for an idle turn');
      await session.waitForPackets((packets) => packets.some((packet) => {
        if (packet.code !== 153) return false;
        const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
        return attack.battleId === session.battle.battleId && Number(attack.orderId) === 10000;
      }), 'normal attack packet from idle turn');
      return findAttackOrder(session.received, session.battle.battleId, 10000);
    };
    const blockedAttack = await idleAttack(blocked);
    assert.ok(blockedAttack, 'the blocked idle normal attack reached the client');
    assert.ok(blockedAttack.damages.length > 0, 'the attack damaged a target');
    assert.equal(blockedAttack.damages[0].parry, true,
      'a blocked hit sets the client parry flag on its damage');
    assert.equal(Number(blockedAttack.damages[0].extraData), 0,
      'a blocked non-crit leaves the crit flag clear');
    const blockEvent = await blocked.waitForEvent(
      (name, details) => name === 'tutorial-battle-block'
        && Number(details.userId) === blocked.account.userId
        && details.battleId === blocked.battle.battleId
        && Number(details.skillId) === 10000,
      'server block event for the hero normal attack');
    assert.equal(Number(blockEvent.chance), 100, 'forced block chance is 100%');
    const plainAttack = await idleAttack(unblocked);
    assert.ok(plainAttack, 'the unblocked idle normal attack reached the client');
    assert.ok(plainAttack.damages.length > 0, 'the attack damaged a target');
    assert.equal(plainAttack.damages[0].parry, false,
      'an unblocked hit leaves the client parry flag clear');
    assert.ok(Number(plainAttack.damages[0].damageValue) > 0);
    assert.equal(
      Number(blockedAttack.damages[0].damageValue),
      Math.floor(Number(plainAttack.damages[0].damageValue) / 2),
      'a blocked hit deals exactly half the unblocked damage');
    assert.deepEqual(blocked.packetErrors, []);
    assert.deepEqual(unblocked.packetErrors, []);
  } finally {
    await blocked.cleanup(blocked.socket);
    await unblocked.cleanup(unblocked.socket);
  }
});

test('no seeded drought can force a crit anymore: the pity timer is gone', {
  timeout: 30000,
}, async (t) => {
  // The old pity timer guaranteed a crit after 4 straight non-crit hero
  // attacks. It was artificial and is removed: with crit forced off, the
  // idle normal attack must not crit even if the account carries a stale
  // heroCritDrought value in its gameState.
  const session = await startTutorialBattle(t, { WARTUNE_BATTLE_CRIT_CHANCE: '0' });
  try {
    await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-idle-auto-action'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId,
      'automatic normal attack for an idle turn');
    await session.waitForPackets((packets) => packets.some((packet) => {
      if (packet.code !== 153) return false;
      const attack = gameProto.battle.AttackOrderMsg.decode(packet.body);
      return attack.battleId === session.battle.battleId && Number(attack.orderId) === 10000;
    }), 'normal attack packet from idle turn');
    const attack = findAttackOrder(session.received, session.battle.battleId, 10000);
    assert.ok(attack, 'the idle normal attack reached the client');
    assert.ok(attack.damages.length > 0, 'the attack damaged a target');
    assert.equal(Number(attack.damages[0].extraData), 0,
      'a forced-off crit stays off with no pity timer to rescue it');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});

test('a rage skill the hero cannot afford is rejected with result=1 and a reason', {
  timeout: 30000,
}, async (t) => {
  // A long idle window (10 s) and slow turns (2 s) keep the first hero
  // turn open while the test taps the skill; with the default fast delays
  // the troops kill the single tutorial enemy before the rejection
  // response arrives.
  // The fresh hero only knows 10711 (gains rage) and the free 2100/2000,
  // so no learned skill costs rage. Seed the tutorial blessing (the Dinah
  // unlock) so the hero also knows 10811 (Ultimate Slasher, costs 10
  // rage) — at round 0 the hero has 0 rage, so tapping it must be
  // rejected. The server substitutes UNLEARNED skills with the first
  // available one, so the skill must be learned for the rejection to
  // trigger instead of a silent swap to 10711.
  const session = await startTutorialBattle(t, {
    WARTUNE_TUTORIAL_BATTLE_TURN_DELAY_MS: '2000',
    WARTUNE_TUTORIAL_BATTLE_IDLE_ACTION_DELAY_MS: '10000',
    seedTutorialBlessing: true,
  });
  try {
    // Wait for the first hero turn (rage is still 0 — no attack has fired),
    // then tap the Knight rage skill 10811 (Ultimate Slasher, costs 10 rage).
    await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-awaiting-player-action'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId,
      'first player turn');
    session.send(10008, gameProto.battle.UseSkillMsg, {
      battleId: session.battle.battleId,
      heroId: 1,
      skillId: 10811,
    });
    await session.waitForPackets((packets) => packets.some((packet) => {
      if (packet.code !== 75) return false;
      const order = gameProto.battle.HeroOrderMsg.decode(packet.body);
      return Number(order.skillId) === 10811 && Number(order.result) === 1;
    }), 'rejection response for the unaffordable rage skill');
    const rejection = gameProto.battle.HeroOrderMsg.decode(session.received.find((packet) => {
      if (packet.code !== 75) return false;
      const order = gameProto.battle.HeroOrderMsg.decode(packet.body);
      return Number(order.skillId) === 10811 && Number(order.result) === 1;
    }).body);
    assert.equal(Number(rejection.skillId), 10811);
    assert.equal(Number(rejection.result), 1, 'the client is told the skill failed');
    const rejectedEvent = await session.waitForEvent(
      (name, details) => name === 'tutorial-battle-action-rejected'
        && Number(details.userId) === session.account.userId
        && details.battleId === session.battle.battleId
        && Number(details.skillId) === 10811,
      'server rejection event for the rage skill');
    assert.equal(rejectedEvent.reason, 'rage',
      'the rejection names the reason (not enough rage) instead of staying silent');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});
