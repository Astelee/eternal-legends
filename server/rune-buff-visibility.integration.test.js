'use strict';

// Reproduction for the Brutality-rune visibility report (Diego, 2026-12-30):
// he casts the Brutality rune (9210, "DMG Dealt +80%, lasts 2 turns") in
// battle and the buff never appears as active anywhere on the character —
// not for him, and (by the same token) not for an online opponent in PvP,
// who needs to see it to know when to dispel.
// Run: node --test server/rune-buff-visibility.integration.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');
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
const HOH_NODE_POS = { 209102: [829, 1570], 209103: [549, 970], 209104: [1090, 570], 209105: [1629, 429] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated server exited before health check');
    try { const response = await fetch(`${baseUrl}/health`); if (response.ok) return; } catch {}
    await sleep(100);
  }
  throw new Error('isolated server did not become healthy');
}

async function startServer(t, label) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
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
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, child };
}

class Client {
  constructor(name, port) {
    this.name = name;
    this.port = port;
    this.received = [];
    this.sock = null;
  }

  async connect(userId) {
    this.userId = userId;
    this.sock = new WebSocket(`ws://127.0.0.1:${this.port}/ws/game`);
    this.sock.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      this.sock.addEventListener('open', resolve, { once: true });
      this.sock.addEventListener('error', reject, { once: true });
    });
    this.rxKey = DEFAULT_KEY.slice();
    this.sock.addEventListener('message', (event) => {
      try {
        const packet = decryptPacket(Buffer.from(event.data), this.rxKey);
        this.received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20), at: Date.now() });
      } catch {}
    });
    this.txKey = DEFAULT_KEY.slice();
    this.clientId = 17;
    this.send(20001, gameProto.player.LoginReqMsg, { playerId: userId, ekeys: DEFAULT_KEY });
    this.txKey = DEFAULT_KEY.slice();
    await this.waitFor('gateway login (3)', (packets) => packets.some((p) => p.code === 3));
  }

  disconnect() {
    try { this.sock.close(); } catch {}
    this.sock = null;
  }

  send(code, proto, payload) {
    this.sock.send(encodeGamePacket(code, this.clientId, Buffer.from(proto.encode(payload).finish()), this.txKey));
  }

  async waitFor(label, predicate, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate(this.received)) return;
      await sleep(50);
    }
    throw new Error(`${this.name}: timeout waiting for ${label}; last codes: ${this.received.slice(-15).map((p) => p.code).join(',')}`);
  }

  findSince(from, code) { return this.received.slice(from).find((p) => p.code === code); }
}

function readEvents(dataDir, name, userId, battleId = null, limit = 200) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(
      'SELECT id, details_json FROM events WHERE name = ? ORDER BY id DESC LIMIT ?',
    ).all(name, limit);
    return rows
      .map((row) => ({ id: row.id, ...JSON.parse(row.details_json || '{}') }))
      .filter((event) => Number(event.userId) === Number(userId)
        && (battleId === null || String(event.battleId) === String(battleId)));
  } finally { db.close(); }
}

async function seedRuneAccount(baseUrl, dataDir, tag) {
  const username = `rune-vis-${tag}-${Date.now().toString(36)}`;
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const { account } = await login.json();
  const userId = account.userId;
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  const gameState = JSON.parse(row.game_state || '{}');
  gameState.tutorialCompletedAt = Date.now();
  gameState.tutorialBlessingGranted = true;
  gameState.completedCampaignNodes = [1000101, 1000102, 1000103, 1000104, 1000105, 1000106, 1000107, 1000108,
    1000201, 1000202, 1000203, 1000204, 1000205];
  gameState.weary = 200;
  gameState.multiplayerCampaignAttempts = {
    dayKey: campaignAttemptDayKey(), campaignCount: 5, campaignMaxcount: 5, counterVersion: 2,
  };
  // Strengthen-0 artifacts: enough HP/defence to survive, low enough damage
  // that the boss fight lasts a dozen hero attacks.
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  // Grade-10 Cosmos stars (same as the Foco test): Vantagem (ForceHit) and
  // Crueldade (+20% Crit Rate passive) — without them the strengthen-0
  // hero dies on node 209103 before the boss opens.
  gameState.starItems = [
    { id: 1, templateId: 606, userId, objectId: 0, pos: 0, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
    { id: 2, templateId: 1016, userId, objectId: 0, pos: 1, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
  ];
  // Grade-10 runes, learned and equipped (Archer job 2 can use all three):
  // Brutality 210 (skill 9210, DMG +80% 2 turns), Guardian 310 (9310, DMG
  // Taken -50% 2 turns), Cleanse 510 (9510, heal 5% + dispel 3 debuffs).
  gameState.heroRunes = [
    { runeId: 210, runeGp: 900000, swallowCount: 18000, runeHole: '', tempHole: '', newSkillTempId: 0, baseProperties: {} },
    { runeId: 310, runeGp: 900000, swallowCount: 18000, runeHole: '', tempHole: '', newSkillTempId: 0, baseProperties: {} },
    { runeId: 510, runeGp: 900000, swallowCount: 18000, runeHole: '', tempHole: '', newSkillTempId: 0, baseProperties: {} },
  ];
  gameState.heroRuneKey = '210,310,510';
  db.prepare('UPDATE accounts SET job = 2, sex = 1, grade = 45, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

test('Brutality rune cast shows the buff on the hero and boosts damage', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'rune-buff-visibility');
  const userId = await seedRuneAccount(baseUrl, dataDir, 'brutality');
  const client = new Client('rune-owner', port);
  await client.connect(userId);

  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  // Clear the first mob node (209102) like the Foco test does — the boss
  // node 209104 gates on the earlier nodes being cleared.
  const fightNode = async (mapId, nodeId, { castRune = 0 } = {}) => {
    const [nx, ny] = HOH_NODE_POS[nodeId];
    const nodeBefore = client.received.length;
    client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: userId, routes: [{ x: nx, y: ny }], gridStr: '' });
    await sleep(5000);
    if (!client.received.slice(nodeBefore).some((p) => p.code === 157)) {
      client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
    }
    await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(nodeBefore).some((p) => p.code === 157), 20000);
    const nodePrepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(nodeBefore, 157).body);
    const nodeHero = (nodePrepare.heros || []).find((entry) => Number(entry.side) === 1);
    const nodeSkillIds = ((nodeHero && nodeHero.skillId) || []).map(Number).filter((id) => id > 0);
    client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId: nodePrepare.battleId });
    await client.waitFor(`battle start 156 node ${nodeId}`, (pk) => pk.slice(nodeBefore).some((p) => p.code === 156), 15000);
    let castAt = 0;
    if (castRune) {
      const castDeadline = Date.now() + 30000;
      while (Date.now() < castDeadline && !castAt) {
        const waiting = readEvents(dataDir, 'tutorial-battle-awaiting-player-action', userId, nodePrepare.battleId, 5);
        if (waiting.length) {
          client.send(10008, gameProto.battle.UseSkillMsg, { battleId: nodePrepare.battleId, heroId: 1, skillId: castRune });
          castAt = Date.now();
          break;
        }
        await sleep(200);
      }
      assert.ok(castAt > 0, `rune ${castRune} was cast on the hero first turn`);
    }
    const nodeBasicSkillId = nodeSkillIds.find((id) => id !== 9210 && id !== 9310 && id !== 9510) || nodeSkillIds[0];
    const nodeSpam = setInterval(() => {
      try { client.send(10008, gameProto.battle.UseSkillMsg, { battleId: nodePrepare.battleId, heroId: 1, skillId: nodeBasicSkillId }); } catch {}
    }, 700);
    try {
      await client.waitFor(`battle finish 154 node ${nodeId}`, (pk) => pk.slice(nodeBefore).some((p) => p.code === 154), 120000);
    } finally {
      clearInterval(nodeSpam);
    }
    const resultPacket = client.received.slice(nodeBefore).find((p) => p.code === 154);
    if (resultPacket) {
      try {
        const result = gameProto.battle.PrepareOverMsg.decode(resultPacket.body);
        const calcTypes = [...new Set((result.prepareOverLivings || []).map((e) => Number(e.calcType)))];
        t.diagnostic(`node ${nodeId} end calcTypes: [${calcTypes.join(',')}] (3=victory, 4=failed)`);
      } catch (error) {
        t.diagnostic(`node ${nodeId} result undecodable: ${error.message}`);
      }
    }
    return { before: nodeBefore, battleId: nodePrepare.battleId, prepare: nodePrepare, hero: nodeHero, skillIds: nodeSkillIds, castAt };
  };

  const resumeOnMap = (mapId, nodeId) => {
    const [nx, ny] = HOH_NODE_POS[nodeId];
    client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: userId, routes: [{ x: nx, y: ny }], gridStr: '' });
    client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  };

  await fightNode(2091, 209102);
  resumeOnMap(2091, 209102);
  await sleep(800);
  await fightNode(2091, 209103);
  resumeOnMap(2091, 209103);
  await sleep(800);

  // Boss node 209104: a long fight, enough hero turns to cast the rune and
  // watch the buff apply and expire.
  const { before, battleId, prepare, hero, skillIds } = await fightNode(2091, 209104, { castRune: 9210 });
  const skillIdsList = skillIds;
  assert.ok(skillIdsList.includes(9210), 'Brutality rune skill 9210 is in the hero skill list');
  assert.ok(skillIdsList.includes(9310), 'Guardian rune skill 9310 is in the hero skill list');
  assert.ok(skillIdsList.includes(9510), 'Cleanse rune skill 9510 is in the hero skill list');
  const runeItems = (hero.item || []).map((entry) => Number(entry.tempId ?? entry.skillTempId) || 0);
  assert.ok(runeItems.includes(9210), `rune hotkeys include 9210 (got [${runeItems.join(',')}])`);

  const castOrders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
    .filter((order) => Number(order.orderId) === 9210);
  assert.ok(castOrders.length > 0, 'the server sent an AttackOrderMsg for the Brutality cast');
  const castOrder = castOrders[0];
  const heroLivingId = Number(hero.livingId) || 1;
  const castBuffers = (castOrder.buffers || []).map((buffer) => ({
    bufferId: Number(buffer.bufferId),
    templateId: Number(buffer.templateId),
    targetId: Number(buffer.targetId),
    maxTurn: Number(buffer.maxTurn),
    isPermanent: Boolean(buffer.isPermanent),
    seeType: Number(buffer.seeType),
    exeWay: Number(buffer.exeWay),
    curTurn: Number(buffer.curTurn),
    curRound: Number(buffer.curRound),
  }));
  t.diagnostic(`Brutality cast order buffers: ${JSON.stringify(castBuffers)}`);
  const brutalityBuffer = castBuffers.find((buffer) => buffer.templateId === 9210);
  assert.ok(brutalityBuffer, `the Brutality cast order must carry buffer 9210 on the hero (got ${JSON.stringify(castBuffers)})`);
  assert.equal(brutalityBuffer.targetId, heroLivingId, 'the Brutality buffer targets the hero');
  assert.ok(brutalityBuffer.maxTurn >= 2, `the Brutality buffer must last 2 turns (maxTurn ${brutalityBuffer.maxTurn})`);
  // Client visibility (see battle-buff-visibility.js): the buff bar only
  // lists buffers with curTurn > 0, and cleanOutTurnBuffer deletes any
  // buffer with curRound == 0 at the next turn refresh. The old cast
  // sent curTurn = round + 1 (= 1, the round index, not the remaining
  // turns) and curRound 0 — the buffer was added and deleted in the same
  // action, so it never rendered. It must now carry the remaining turns
  // (ValidCount 2) and a non-zero curRound (the template CountWay, -1).
  assert.equal(brutalityBuffer.curTurn, 2,
    `the Brutality buffer must show 2 remaining turns at cast (got curTurn ${brutalityBuffer.curTurn})`);
  assert.notEqual(brutalityBuffer.curRound, 0,
    `the Brutality buffer must not carry curRound 0 (got ${JSON.stringify(brutalityBuffer)})`);
  t.diagnostic(`Brutality cast order full buffer: ${JSON.stringify(castBuffers[0])}`);

  // The BattlePrepareMsg auras must be displayable too: the old
  // curTurn: -1 hid every passive (Cosmos DefaultSkills) from the buff
  // bar even though the packet carried them.
  const prepareBuffers = (prepare.heros || [])
    .flatMap((entry) => entry.buffers || []);
  const cosmosBuffer = prepareBuffers.find((buffer) => Number(buffer.templateId) === 80702);
  assert.ok(cosmosBuffer, 'the Cosmos Crueldade passive (80702) must be in the BattlePrepare buffers');
  assert.ok(Number(cosmosBuffer.curTurn) > 0,
    `the Cosmos buffer must carry a positive curTurn to render (got ${JSON.stringify(cosmosBuffer)})`);
  assert.notEqual(Number(cosmosBuffer.curRound), 0,
    `the Cosmos buffer must not carry curRound 0 (got ${JSON.stringify(cosmosBuffer)})`);

  // Remaining-turn refresh and expiry removal: later orders must carry
  // the same Brutality buffer (same bufferId) with curTurn 1 once a round
  // has passed, and curTurn 0 once the 2-turn buff expires — the client
  // deletes the icon on currentTurn == 0. Without these, the icon would
  // sit at "Turnos: 2" forever (or never appear at all).
  const laterBrutalityBuffers = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
    .flatMap((order) => (order.buffers || []).map((buffer) => ({
      templateId: Number(buffer.templateId),
      bufferId: Number(buffer.bufferId),
      curTurn: Number(buffer.curTurn),
      curRound: Number(buffer.curRound),
      orderId: Number(order.orderId),
    })))
    .filter((buffer) => buffer.templateId === 9210 && buffer.orderId !== 9210);
  const refresh = laterBrutalityBuffers.find((buffer) => buffer.curTurn === 1);
  assert.ok(refresh, `a later order must refresh the Brutality buffer to 1 remaining turn (got ${JSON.stringify(laterBrutalityBuffers)})`);
  assert.equal(refresh.bufferId, brutalityBuffer.bufferId,
    'the refresh must reuse the cast buffer id so the client updates the same icon');
  const removal = laterBrutalityBuffers.find((buffer) => buffer.curTurn === 0);
  assert.ok(removal, `an order after expiry must remove the Brutality buffer with curTurn 0 (got ${JSON.stringify(laterBrutalityBuffers)})`);
  assert.equal(removal.bufferId, brutalityBuffer.bufferId,
    'the removal must target the cast buffer id');
  assert.ok(laterBrutalityBuffers.every((buffer) => buffer.curRound !== 0),
    'no Brutality buffer on any order may carry curRound 0');
  t.diagnostic(`Brutality refresh orderId: ${refresh.orderId}, removal orderId: ${removal.orderId}; all later 9210 buffers: ${JSON.stringify(laterBrutalityBuffers)}`);

  // HeroOrderMsg acceptance for the cast.
  const heroOrders = client.received.slice(before).filter((p) => p.code === 75)
    .map((p) => gameProto.battle.HeroOrderMsg.decode(p.body))
    .filter((order) => Number(order.skillId) === 9210);
  assert.ok(heroOrders.some((order) => Number(order.result) === 0), 'the Brutality cast was accepted (HeroOrderMsg result 0)');

  // Damage: the hero attacks right after the cast (buffed, +80%) and later
  // attacks after the 2-turn buff expires (unbuffed). (fightNode already
  // waited for the battle to finish, so all orders are in client.received.)
  // The buffed attack is anchored on the order carrying the curTurn-1
  // refresh — not on the first non-crit attack: the round-1 attack
  // sometimes crits, and crits are excluded by the extraData filter
  // below, which would make the first listed attack the (unbuffed)
  // round-2 attack and fail the test on a coin flip. A crit on the
  // buffed attack is normalized by the 1.5x crit multiplier.
  const heroAttacks = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
    .filter((order) => Number(order.livingId) === heroLivingId && Number(order.orderId) !== 9210)
    .map((order) => ({
      orderId: Number(order.orderId),
      damages: (order.damages || [])
        .filter((d) => Number(d.livingId) !== heroLivingId && Number(d.isHarmful) && Number(d.extraData) === 0 && !d.parry)
        .map((d) => Number(d.damageValue)),
      critDamages: (order.damages || [])
        .filter((d) => Number(d.livingId) !== heroLivingId && Number(d.isHarmful) && Number(d.extraData) !== 0 && !d.parry)
        .map((d) => Number(d.damageValue)),
      brutality: (order.buffers || []).filter((b) => Number(b.templateId) === 9210)
        .map((b) => Number(b.curTurn)),
    }))
    .filter((entry) => entry.damages.length > 0 || entry.critDamages.length > 0);
  const buffedOrder = heroAttacks.find((entry) => entry.brutality.includes(1));
  assert.ok(buffedOrder, 'a hero attack order must carry the Brutality refresh (curTurn 1)');
  const buffedDamage = buffedOrder.damages.length
    ? Math.max(...buffedOrder.damages)
    : Math.max(...buffedOrder.critDamages) / 1.5;
  const laterDamages = heroAttacks
    .filter((entry) => entry !== buffedOrder && !entry.brutality.includes(0))
    .map((entry) => (entry.damages.length ? Math.max(...entry.damages)
      : Math.max(...entry.critDamages) / 1.5));
  assert.ok(laterDamages.length >= 2, `expected at least 2 later hero attacks (got ${laterDamages.length})`);
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const later = median(laterDamages);
  assert.ok(buffedDamage > 1.4 * later,
    `the refresh-carrying attack after the Brutality cast (${buffedDamage}) must be ~1.8x the post-expiry median (${later})`);
  assert.equal(child.exitCode, null, 'server stays alive');
});
