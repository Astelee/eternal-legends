'use strict';

// Reproduction for Diego's Cosmos report (2026-12-30, after the 9633077
// rune/passive visibility fix): the rune buff appeared, but the fix also
// pulled the Cosmos (Astral) passives into the battle buff bar as active
// buffs — with wrong values ("15% de chance de restaurar 3% de PV ao
// bloquear" instead of 30%, "Taxa de Crítico +2%" instead of +20%,
// "Dano Sofrido -3%" instead of -30%) — and a red "DANO -30%" icon that
// turned out to be the Perspicácia talent proc (20251) applied as a
// permanent -30% damage status on the hero himself.
//
// The Cosmos passives are passive ATTRIBUTES, not active buffs: they must
// stay hidden during battle (no icon) while still applying their values,
// the proc must only exist for 3 turns on the enemy after a 10% roll,
// and the rune must keep showing (9633077 regression guard).
// Run: node --test server/cosmos-battle-values.integration.test.js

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

async function seedCosmosAccount(baseUrl, dataDir, tag) {
  const username = `cosmos-val-${tag}-${Date.now().toString(36)}`;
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
  // that the fights last a dozen hero attacks each (more rolls for the 10%
  // procs and more chances for the hero to be damaged so the heals fire).
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  // Dex's 8 Cosmos (Astral) stars, all grade 20 (max), each with its
  // DefaultSkill: 806 Ruthlessness (80202 DANO +30%), 1306 Goddess
  // Blessing (81102 Dano Sofrido -30%), 1006 Blessed Health (80603 heal
  // on attack 30%), 606 Sniper's Edge (no DefaultSkill, ForceHit),
  // 1016 Cruelty (80702 crit +20%), 1316 Pristine Goddess Blessing
  // (81203 heal on block 30%), 1506 Enshieldment (no DefaultSkill,
  // Parry), 206 Brutality (no DefaultSkill, Attack).
  const cosmosTemplateIds = [806, 1306, 1006, 606, 1016, 1316, 1506, 206];
  gameState.starItems = cosmosTemplateIds.map((templateId, index) => ({
    id: index + 1, templateId, userId, objectId: 0, pos: index, exist: true,
    bagType: 2, grade: 20, gp: 0, isLock: false,
  }));
  // Talent procs, one per class chain (the server does not validate the
  // class of a stored talent, so the Archer hero carries all three and
  // the fight rolls each of them): Perspicácia 20251 (Archer, on attack),
  // Coração Raivoso 10251 (Warrior, when attacked), Coração Elemental
  // 30251 (Mage, on attack).
  gameState.talentSkill = '20251,10251,30251';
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

test('Cosmos passives stay hidden in battle but apply, procs land on the enemy, runes still show', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'cosmos-battle-values');
  const userId = await seedCosmosAccount(baseUrl, dataDir, 'hidden');
  const client = new Client('cosmos-owner', port);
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
    return { before: nodeBefore, battleId: nodePrepare.battleId, prepare: nodePrepare, hero: nodeHero, skillIds: nodeSkillIds, castAt };
  };

  const resumeOnMap = (mapId, nodeId) => {
    const [nx, ny] = HOH_NODE_POS[nodeId];
    client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: userId, routes: [{ x: nx, y: ny }], gridStr: '' });
    client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  };

  const first = await fightNode(2091, 209102);
  resumeOnMap(2091, 209102);
  await sleep(800);
  const second = await fightNode(2091, 209103);
  resumeOnMap(2091, 209103);
  await sleep(800);

  // Boss node 209104: a long fight, enough hero turns to cast the rune,
  // roll the 10% procs and take damage so the Cosmos heals can fire.
  const { before, battleId, prepare, hero, skillIds } = await fightNode(2091, 209104, { castRune: 9210 });
  const heroLivingId = Number(hero.livingId) || 1;

  // The talent procs are learned: they must be in the hero skill list
  // (otherwise the rest of the test proves nothing).
  for (const procSkillId of [20251, 10251, 30251]) {
    assert.ok(skillIds.includes(procSkillId), `talent proc ${procSkillId} is in the hero skill list`);
  }
  assert.ok(skillIds.includes(9210), 'Brutality rune skill 9210 is in the hero skill list');

  // 1. Cosmos DefaultSkills are HIDDEN: no Cosmos buffer on the hero in
  // any BattlePrepareMsg (mob nodes or boss). The 9633077 fix made them
  // visible with curTurn 99; Diego's report says they must stay hidden —
  // they are passive attributes, not active buffs.
  const COSMOS_BUFFER_IDS = [80202, 81102, 80603, 80702, 81203];
  const allPrepares = [first.prepare, second.prepare, prepare];
  for (const nodePrepare of allPrepares) {
    const heroBuffers = (nodePrepare.heros || [])
      .filter((entry) => Number(entry.side) === 1)
      .flatMap((entry) => entry.buffers || [])
      .map((buffer) => Number(buffer.templateId));
    for (const cosmosId of COSMOS_BUFFER_IDS) {
      assert.ok(!heroBuffers.includes(cosmosId),
        `Cosmos buffer ${cosmosId} must NOT appear on the hero in BattlePrepare (got [${heroBuffers.join(',')}])`);
    }
    // 2. No proc buffer on the hero in BattlePrepare either: procs only
    // exist for ValidCount turns after the roll hits, never as a
    // permanent self-aura. (Perspicácia 20251 sat on the hero as a
    // permanent -30% damage status with a red "DANO -30%" icon.)
    for (const procSkillId of [20251, 10251, 30251]) {
      assert.ok(!heroBuffers.includes(procSkillId),
        `proc ${procSkillId} must NOT appear on the hero in BattlePrepare (got [${heroBuffers.join(',')}])`);
    }
  }

  // 3. The rune still shows (9633077 regression guard): the Brutality
  // cast order carries buffer 9210 on the hero with 2 remaining turns.
  const castOrders = client.received.slice(before).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body))
    .filter((order) => Number(order.orderId) === 9210);
  assert.ok(castOrders.length > 0, 'the server sent an AttackOrderMsg for the Brutality cast');
  const castBuffers = (castOrders[0].buffers || []).map((buffer) => ({
    templateId: Number(buffer.templateId),
    targetId: Number(buffer.targetId),
    curTurn: Number(buffer.curTurn),
  }));
  const brutalityBuffer = castBuffers.find((buffer) => buffer.templateId === 9210);
  assert.ok(brutalityBuffer, `the Brutality cast order must carry buffer 9210 on the hero (got ${JSON.stringify(castBuffers)})`);
  assert.equal(brutalityBuffer.targetId, heroLivingId, 'the Brutality buffer targets the hero');
  assert.equal(brutalityBuffer.curTurn, 2, 'the Brutality buffer must show 2 remaining turns at cast');

  // 4. The procs fire on the RIGHT target during the fights: Perspicácia
  // (20251) and Coração Elemental (30251) debuff the ENEMY (never the
  // hero), Coração Raivoso (10251) buffs the hero when attacked. Three
  // fights x a dozen hero attacks x 10% per proc make at least one firing
  // near-certain; the per-target assertions below are the point, not the
  // exact count.
  const allOrders = client.received.filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
  const procBuffers = allOrders
    .flatMap((order) => (order.buffers || []).map((buffer) => ({
      templateId: Number(buffer.templateId),
      targetId: Number(buffer.targetId),
      curTurn: Number(buffer.curTurn),
      orderId: Number(order.orderId),
    })))
    .filter((buffer) => [20251, 10251, 30251].includes(buffer.templateId));
  t.diagnostic(`proc buffers seen: ${JSON.stringify(procBuffers)}`);
  assert.ok(procBuffers.length > 0,
    `at least one talent proc must fire during the three fights (got ${JSON.stringify(procBuffers)})`);
  assert.ok(!procBuffers.some((buffer) => buffer.templateId === 20251 && buffer.targetId === heroLivingId),
    'Perspicácia 20251 must never target the hero himself');
  assert.ok(!procBuffers.some((buffer) => buffer.templateId === 30251 && buffer.targetId === heroLivingId),
    'Coração Elemental 30251 must never target the hero himself');
  assert.ok(procBuffers.some((buffer) => buffer.templateId === 20251 && buffer.targetId !== heroLivingId),
    'Perspicácia 20251 must land on an enemy at least once');
  assert.ok(procBuffers.every((buffer) => buffer.curTurn >= 0 && buffer.curTurn <= 3),
    'proc buffers must carry a finite remaining-turn count (ValidCount, 0 = removal), never 99');
  // A proc debuff on the enemy is a live status: a later order must
  // refresh it (countdown) or remove it (curTurn 0) via the sync — it
  // must not sit at the same curTurn forever.
  const perspicacia = procBuffers.filter((buffer) => buffer.templateId === 20251);
  if (perspicacia.length > 1) {
    assert.ok(new Set(perspicacia.map((buffer) => buffer.curTurn)).size > 1
      || perspicacia.some((buffer) => buffer.curTurn === 0),
    `the Perspicácia debuff must count down or expire across orders (got ${JSON.stringify(perspicacia)})`);
  }

  // 5. The Cosmos heals apply at the RIGHT value: each heal in the live
  // order stream is min(missing HP, 30% of max HP). The hero barely takes
  // damage in these fights (the -30% damage-taken Cosmos + blocks), so a
  // heal usually fires while he is missing far less than 30% — the event
  // alone cannot prove the 30% rule. Reconstruct the missing HP at fire
  // time from the order stream: the hero's HP just before the heal is
  // the leftValue of the previous damage entry that targeted him.
  const heroMaxHp = Math.max(...allOrders
    .flatMap((order) => order.damages || [])
    .filter((d) => Number(d.livingId) === heroLivingId)
    .map((d) => Number(d.hpLimit) || 0), 0);
  assert.ok(heroMaxHp > 0, 'a damage result targeting the hero must carry his max HP');
  const expectedHeal = Math.floor((heroMaxHp * 30) / 100);
  const starHeals = readEvents(dataDir, 'tutorial-battle-star-trigger', userId, null, 500)
    .filter((event) => event.type === 'star-heal');
  t.diagnostic(`hero max HP ${heroMaxHp}, expected Cosmos heal (30%) ${expectedHeal}, star-heal events: ${JSON.stringify(starHeals.map((e) => ({ skillId: e.skillId, heal: e.heal })))}`);
  assert.ok(starHeals.length > 0,
    'at least one Cosmos heal must fire during the three fights (the hero takes damage, so the 10%/15% rolls get their chances)');
  assert.ok(starHeals.every((event) => Number(event.heal) <= expectedHeal),
    'no Cosmos heal may exceed 30% of max HP');
  const heroDamageStream = allOrders
    .flatMap((order) => order.damages || [])
    .filter((d) => Number(d.livingId) === heroLivingId);
  const healEntries = [];
  heroDamageStream.forEach((entry, index) => {
    if (Number(entry.damageValue) >= 0) return;
    const hpBefore = index > 0
      ? Number(heroDamageStream[index - 1].leftValue) : heroMaxHp;
    healEntries.push({
      heal: -Number(entry.damageValue),
      hpBefore,
      missingBefore: heroMaxHp - hpBefore,
    });
  });
  t.diagnostic(`heal entries in the order stream: ${JSON.stringify(healEntries)}`);
  assert.ok(healEntries.length > 0,
    'the order stream must carry at least one Cosmos heal result on the hero');
  for (const entry of healEntries) {
    assert.equal(entry.heal, Math.min(entry.missingBefore, expectedHeal),
      `a Cosmos heal must be min(missing HP ${entry.missingBefore}, 30% of max HP ${expectedHeal}) — got ${entry.heal}`);
  }

  assert.equal(child.exitCode, null, 'server stays alive');
});
