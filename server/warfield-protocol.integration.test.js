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
// and killing the child (via `cleanup`). options.seed, when given, runs
// against the isolated database after registration and before the game
// socket logs in, so the test can raise the grade or seed gameState
// (the gateway login loads the account from the database).
async function startWarfieldSession(t, options = {}) {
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
  if (typeof options.seed === 'function') options.seed(databasePath, account);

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
    adminBase: `http://127.0.0.1:${adminPort}`,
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

// Item-buff audit (Dec 2026): the Double Honor Scroll (2048) was refused
// as "unsupported-battleground-effect" on the claim that no local
// Battleground reward loop exists — but the Warfield settlement pays
// Insignia (208001) on every battle, so the scroll doubles that grant.
test('Double Honor Scroll doubles the Warfield Insignia settlement', {
  timeout: 60000,
}, async (t) => {
  const session = await startWarfieldSession(t, {
    seed: (databasePath, account) => {
      const db = new DatabaseSync(databasePath);
      try {
        const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
        const gameState = JSON.parse(row.game_state || '{}');
        gameState.tutorialCompletedAt = Date.now();
        db.prepare('UPDATE accounts SET grade = 30, has_character = 1, game_state = ? WHERE user_id = ?')
          .run(JSON.stringify(gameState), account.userId);
      } finally { db.close(); }
    },
  });
  try {
    // Grant the scroll, claim it from the mail, and use it from the bag.
    const grant = await fetch(`${session.adminBase}/api/admin/grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: session.account.userId,
        characterId: session.account.userId,
        realmId: 'ragezone',
        item: { templateId: 2014801, count: 1 },
      }),
    });
    assert.equal(grant.status, 200, await grant.text());
    const mail = (session.gameState().mailbox || []).find((entry) => (entry.attachments || [])
      .some((attachment) => Number(attachment.templateId) === 2014801));
    assert.ok(mail, 'the Double Honor Scroll arrives as a mail attachment');
    session.send(5022, gameProto.mail.MailMsg, { reqType: 0, mailsIdArray: [mail.id] });
    await session.waitForPackets((packets) => packets.some((packet) => packet.code === 114),
      'mail claim response', 10000);
    const claimed = session.gameState();
    const scroll = (claimed.inventory || []).find((entry) => Number(entry.templateId) === 2014801);
    assert.ok(scroll, 'claiming the mail places the scroll in the bag');
    session.send(5006, gameProto.item.ItemUseMsg, {
      bagType: Number(scroll.bagType) || 1, pos: Number(scroll.pos), count: 1,
    });
    const deadline = Date.now() + 10000;
    let buffed = null;
    while (Date.now() < deadline) {
      buffed = session.gameState();
      if ((buffed.itemBuffs || []).some((buff) => Number(buff.propertyType) === 2048)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok((buffed.itemBuffs || []).some((buff) => Number(buff.propertyType) === 2048),
      'using the scroll records an active 2048 buff');

    // Enter the Warfield and fast-forward the bot battle.
    const enterClientId = session.send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === enterClientId
      && packet.code === 157), 'Warfield battle preparation', 15000);
    const prepare = gameProto.battle.BattlePrepareMsg.decode(session.received.find((packet) => packet.clientId === enterClientId
      && packet.code === 157).body);
    session.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await session.waitForPackets((packets) => packets.some((packet) => packet.code === 156),
      'Warfield battle start');
    session.send(10508, gameProto.battle.BattleReqMsg, { battleId: prepare.battleId, otherObj: 0 });
    await session.waitForPackets((packets) => packets.some((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)),
    'Warfield battle report', 30000);
    const report = gameProto.battle.BattleReportMsg.decode(session.received.find((packet) => packet.code === 4103
      && String(gameProto.battle.BattleReportMsg.decode(packet.body).battleId) === String(prepare.battleId)).body);
    const finishedEvent = await session.waitForEvent(
      (name, details) => name === 'warfield-finished'
        && Number(details.userId) === session.account.userId,
      'Warfield finished event');
    const victory = Number(report.battleResult) === 1;
    const expectedHonor = victory ? 320 : 120;
    const expectedHonorItem = victory ? 18 : 6;
    assert.equal(Number(session.gameState().warfield.honor), expectedHonor,
      'the Double Honor Scroll doubles the Insignia in the settlement');
    assert.equal(String(finishedEvent.rewards), `208001x${expectedHonor}|2032202x${expectedHonorItem}`,
      'only the Insignia doubles; the other settlement item is untouched');
    assert.deepEqual(session.packetErrors, []);
  } finally {
    await session.cleanup(session.socket);
  }
});

// Item buffs + mighty weapons in the real battle payload (Dec 2026 audit):
// the percent/flat scrolls must reach the hero sheet the fight uses, and
// a mighty weapon equipped on the guard must reach the guard's payload —
// before this fix only the guard's displayed Battle Rating saw the weapon.
function seedPayloadHero(databasePath, account, { weapons, buffs }) {
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.guardMasteryGuards = [{
      guardId: 3, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'Battle Cleric', equipInfos: [],
      skills: '10030110,10030210,10030310,10030410,10030510,10030610,10030701,10030801,10030901,10031001,10031101',
    }];
    if (weapons) gameState.rareWeaponInfo = weapons;
    if (buffs) gameState.itemBuffs = buffs;
    db.prepare('UPDATE accounts SET job = 2, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
  } finally { db.close(); }
}

async function warfieldPrepare(session) {
  const enterClientId = session.send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
  await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === enterClientId
    && packet.code === 157), 'Warfield battle preparation', 15000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(session.received.find((packet) => packet.clientId === enterClientId
    && packet.code === 157).body);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
  assert.ok(hero, 'the prepare carries the player hero');
  assert.ok(guard, 'the prepare carries the fighting guard');
  return {
    hero: {
      phyAttack: Number(hero.phyAttack), magAttack: Number(hero.magAttack),
      maxHp: Number(hero.maxHp), phyDefence: Number(hero.phyDefence),
      magDefence: Number(hero.magDefence),
    },
    guard: {
      phyAttack: Number(guard.phyAttack), magAttack: Number(guard.magAttack),
      maxHp: Number(guard.maxHp), phyDefence: Number(guard.phyDefence),
      magDefence: Number(guard.magDefence),
    },
  };
}

// Item buffs + mighty weapons in the real battle payload (Dec 2026 audit).
//
// Two stat paths feed a fight, and the audit found the buffs in only one
// of them: heroInfoPayload (character sheet, Battle Rating and the damage
// core — battleHeroCombatStats) and the battle payload builder
// (tutorialBattlePayload), which builds the hero's HP pool from its own
// totals. The guard payload (guardBattlePayloadFor) saw a mighty weapon
// only as Battle Rating capacity, never as combat stats. This test
// measures all three over the real protocol:
//   - the SimpleHeroInfoMsg sheet (113) carries the buffed totals,
//   - the BattlePrepare hero HP pool carries the HP scroll,
//   - the BattlePrepare guard payload carries the equipped weapon.
// Three isolated accounts keep every comparison exact: A and B differ
// only in the guard weapon (same hero, so the guard resonance base is
// identical), C adds the buffs on top of B.
function seedPayloadHero(databasePath, account, { weapons, buffs }) {
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.guardMasteryGuards = [{
      guardId: 3, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'Battle Cleric', equipInfos: [],
      skills: '10030110,10030210,10030310,10030410,10030510,10030610,10030701,10030801,10030901,10031001,10031101',
    }];
    if (weapons) gameState.rareWeaponInfo = weapons;
    if (buffs) gameState.itemBuffs = buffs;
    db.prepare('UPDATE accounts SET job = 2, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
  } finally { db.close(); }
}

async function readPayloadSheetAndPrepare(session) {
  session.send(8224, gameProto.player.PlayerDataMsg, { army: true, bag: true });
  await session.waitForPackets((packets) => packets.some((packet) => packet.code === 113),
    'hero info sheet', 15000);
  const sheet = gameProto.army.SimpleHeroInfoMsg.decode(
    session.received.find((packet) => packet.code === 113).body);
  const enterClientId = session.send(8332, gameProto.worldmap.WorldBossMsg, { param1: 4001 });
  await session.waitForPackets((packets) => packets.some((packet) => packet.clientId === enterClientId
    && packet.code === 157), 'Warfield battle preparation', 15000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(session.received.find((packet) => packet.clientId === enterClientId
    && packet.code === 157).body);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const guard = (prepare.guards || []).find((entry) => Number(entry.side) === 1);
  assert.ok(hero, 'the prepare carries the player hero');
  assert.ok(guard, 'the prepare carries the fighting guard');
  return {
    sheet: {
      totalPhyAttack: Number(sheet.totalPhyAttack),
      totalMagicAttack: Number(sheet.totalMagicAttack),
      totalMagicDefence: Number(sheet.totalMagicDefence),
      totalLive: Number(sheet.totalLive),
    },
    hero: { maxHp: Number(hero.maxHp) },
    guard: {
      phyAttack: Number(guard.phyAttack), magAttack: Number(guard.magAttack),
      maxHp: Number(guard.maxHp), phyDefence: Number(guard.phyDefence),
      magDefence: Number(guard.magDefence),
    },
  };
}

test('item buffs and mighty weapons reach the hero sheet, HP pool and guard payload', {
  timeout: 180000,
}, async (t) => {
  const now = Date.now();
  const buffs = [
    { templateId: 2014101, propertyType: 2041, grade: 5, startedAt: now, expiresAt: now + 30 * 60_000 },
    { templateId: 2013806, propertyType: 2138, grade: 200, startedAt: now, expiresAt: now + 60 * 60_000 },
    { templateId: 2014501, propertyType: 2045, grade: 5, startedAt: now, expiresAt: now + 30 * 60_000 },
  ];
  const playerWeapon = { tempId: 505, type: 5, level: 350, index: 0, holePos: -1 };
  const guardWeapon = { tempId: 405, type: 4, level: 350, index: 3, holePos: -1 };
  const guardWeaponOff = { tempId: 405, type: 4, level: 350, index: -1, holePos: -1 };

  // A: player weapon on, guard weapon off, no buffs.
  const sessionA = await startWarfieldSession(t, {
    seed: (databasePath, account) => seedPayloadHero(databasePath, account, {
      weapons: [playerWeapon, guardWeaponOff],
    }),
  });
  let a;
  try { a = await readPayloadSheetAndPrepare(sessionA); } finally { await sessionA.cleanup(sessionA.socket); }

  // B: same hero, guard weapon on, no buffs.
  const sessionB = await startWarfieldSession(t, {
    seed: (databasePath, account) => seedPayloadHero(databasePath, account, {
      weapons: [playerWeapon, guardWeapon],
    }),
  });
  let b;
  try { b = await readPayloadSheetAndPrepare(sessionB); } finally { await sessionB.cleanup(sessionB.socket); }

  // C: same as B, plus the three buffs.
  const sessionC = await startWarfieldSession(t, {
    seed: (databasePath, account) => seedPayloadHero(databasePath, account, {
      weapons: [playerWeapon, guardWeapon],
      buffs,
    }),
  });
  let c;
  try { c = await readPayloadSheetAndPrepare(sessionC); } finally { await sessionC.cleanup(sessionC.socket); }

  // The guard: A and B share the hero, so the resonance base is
  // identical — the whole delta is the equipped weapon's own properties
  // (level 350 + star 5). Before this fix the guard payload never saw
  // them: only the displayed Battle Rating did.
  assert.equal(b.guard.phyAttack, a.guard.phyAttack + 18928,
    'guard weapon Attack reaches the guard payload');
  // P7 + Fase 3: the guard's Cleric Instinct passive (+25% MagicAttack,
  // AT3, skill 10030701) folds into the payload, and so does the
  // Talentskill mastery (audit Fase 3, f02da97): Battle Cleric Mastery
  // Skill 1 (10130100, "Upon entering combat, MATK increase 5%") adds
  // +5% MATK, Skill 5 (10130500, "DEF increase 5%") adds +5% PDEF+MDEF,
  // Skill 3 (10130300, "Max HP increase 5%") adds +5% Max HP — all from
  // the official t_s_guardtalent / t_s_skilltemplate / t_s_skillbuffer
  // rows, verified by guard-passives.test.js ("mastery: Battle Cleric").
  // The percents are ADDITIVE, so the weapon's own +18928 MATK is scaled
  // by 1.30 (18928 * 1.30 = 24606.4; the payload rounds each side's total,
  // so the observed delta is 24607), its +15143 DEF by 1.05 and its
  // +378575 HP by 1.05 (observed 15901 / 15900 / 397504 — the 1-point
  // PDEF/MDEF split is the same per-total rounding). The phyAttack delta
  // stays 18928: this guard has no phyAttack aura in either set.
  assert.equal(b.guard.magAttack, a.guard.magAttack + 24607,
    'guard weapon MagicAttack reaches the guard payload');
  assert.equal(b.guard.phyDefence, a.guard.phyDefence + 15901,
    'guard weapon Defence reaches the guard payload');
  assert.equal(b.guard.magDefence, a.guard.magDefence + 15900,
    'guard weapon MagicDefence reaches the guard payload');
  assert.equal(b.guard.maxHp, a.guard.maxHp + 397504,
    'guard weapon Live reaches the guard payload');
  assert.deepEqual(b.sheet, a.sheet, 'the guard weapon does not touch the hero sheet');

  // The hero sheet (113): PATK scroll +5% scales the sheet attack, the
  // Intellect potion +200 adds +800 MATK / +200 MDEF, the HP scroll +5%
  // scales the sheet HP. The sheet feeds the damage core, so these are
  // the numbers the fight actually uses.
  assert.equal(c.sheet.totalPhyAttack, Math.floor(b.sheet.totalPhyAttack * 1.05),
    'PATK Scroll +5% on the sheet attack');
  assert.equal(c.sheet.totalMagicAttack, b.sheet.totalMagicAttack + 800,
    'Intellect potion +200 is +800 MATK on the sheet');
  assert.equal(c.sheet.totalMagicDefence, b.sheet.totalMagicDefence + 200,
    'Intellect potion +200 is +200 MDEF on the sheet');
  assert.equal(c.sheet.totalLive, Math.floor(b.sheet.totalLive * 1.05),
    'HP Scroll +5% on the sheet HP');

  // The battle HP pool: the HP scroll scales the HP the fight starts
  // with (the payload builder computes it from its own totals).
  assert.equal(c.hero.maxHp, Math.floor(b.hero.maxHp * 1.05),
    'HP Scroll +5% on the battle HP pool');
  assert.deepEqual(c.guard, b.guard, 'the scrolls do not touch the guard payload');
});
