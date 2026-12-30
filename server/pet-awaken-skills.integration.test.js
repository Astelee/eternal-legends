'use strict';

// Wire-level audit for Diego's pet-awakening report (2026-12-30):
// "Dentro das habilidades do despertar do pet, existem descrições
// explicando os efeitos adicionais de cada habilidade... Fiz um teste com
// uma habilidade que promete recuperar 30% da vida, mas, ao utilizá-la,
// minha vida não aumentou. Também não apareceu nenhum número indicando a
// cura realizada."
//
// The awakening skills are the 36 god skills (TemplateId 7010000-7070000:
// fire 701, water 702, thunder 703, wind 704, dark 705, light 706) a pet
// learns as change-skills; while the hero is morphed (Sylph Awakening,
// skill 700001) they are the hero's castable bar (battle.sylphSkillIds).
//
// Each test seeds a grade-30 hero with one family's god pet (curGrade 30
// so the boss fight lasts), enters HoH 9000, clears the two mob nodes with
// basic attacks, then drives the boss node 209104 manually: fill the
// awakening meter (3 hero turns), morph, and cast the family's god skills
// one by one, asserting on the wire (AttackOrderMsg 153 damages + buffers,
// AwakeMsg 4600) that each described effect really happens.
//
// Run: node --test server/pet-awaken-skills.integration.test.js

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
const ADMIN_TOKEN = 'pet-awaken-test-admin-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MORPH_SKILL_ID = 700001;
const HERO_ID = 1;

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
  for (let index = 0; index < plain.length; index += 1) {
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
      WARTUNE_ADMIN_TOKEN: ADMIN_TOKEN,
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

// One god pet per element family: the 5 active god skills as learned
// change-skills (fastKey = their SonTypes) and the passive god skill as a
// follow skill. curGrade 30 keeps the awakened hero's damage low so the
// boss fight lasts long enough to cast every skill.
const GOD_PETS = {
  thunder: {
    petId: 1, templateId: 103407, petName: 'Thor', isFight: true, curGrade: 30, quality: 36,
    // Full Thor set: innate followSkills (Rugido, Choque, Cadeia,
    // Salpico) + god actives + learned passives (Tensão, Campo,
    // Maestria, Eletronavalha) so the wire test exercises fixes H/K/L/M.
    followSkills: '719101,720101,721101,7036001',
    changeSkills: '7031001,7032001,7033001,7034001,7035001,722201,723201,724201,724301',
    fastKey: '70310,70320,70330,70340,70350,-1,',
  },
  water: {
    petId: 1, templateId: 102407, petName: 'Frigg', isFight: true, curGrade: 30, quality: 36,
    followSkills: '710101,711101,712101,7026001',
    changeSkills: '7021001,7022001,7023001,7024001,7025001,713201,714201,715201,715301',
    fastKey: '70210,70220,70230,70240,70250,-1,',
  },
  fire: {
    petId: 1, templateId: 101407, petName: 'Tyr', isFight: true, curGrade: 30, quality: 36,
    followSkills: '701101,702101,703101,7016001',
    changeSkills: '7011001,7012001,7013001,7014001,7015001,704201,705201,706201,706301',
    fastKey: '70110,70120,70130,70140,70150,-1,',
  },
  wind: {
    petId: 1, templateId: 104407, petName: 'Freya', isFight: true, curGrade: 30, quality: 36,
    followSkills: '728101,729101,730101,7046001',
    changeSkills: '7041001,7042001,7043001,7044001,7045001,731201,732201,733201,733301',
    fastKey: '70410,70420,70430,70440,70450,-1,',
  },
  dark: {
    petId: 1, templateId: 105407, petName: 'Loki', isFight: true, curGrade: 30, quality: 36,
    followSkills: '737101,738101,739101,7056001',
    changeSkills: '7051001,7052001,7053001,7054001,7055001,740201,741201,742201,745501',
    fastKey: '70510,70520,70530,70540,70550,-1,',
  },
  light: {
    petId: 1, templateId: 106407, petName: 'Odin', isFight: true, curGrade: 30, quality: 36,
    followSkills: '746101,747101,748101,7066001',
    changeSkills: '7061001,7062001,7063001,7064001,7065001,749201,750201,751201,754501',
    fastKey: '70610,70620,70630,70640,70650,-1,',
  },
};

async function seedAwakenAccount(baseUrl, dataDir, tag, family) {
  const username = `awaken-${tag}-${Date.now().toString(36)}`;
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
  // Manual control (no auto-fight, no auto-morph): the driver below sends
  // every skill explicitly. Weak gear so the boss fight lasts.
  gameState.autoFightMode = 0;
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 0 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 0 },
  ];
  // Grade-10 Vantagem (ForceHit 3240): hero crit base is 5 + 3250/150
  // = 26.67%. Deliberately WITHOUT the Crueldade star (+20% crit):
  // with it the base would be 46.67%, and Tensão (+15% at 3 stacks) +
  // Thor (+30%) would push the chance to 91.67% — over the 75% crit
  // ceiling — so the +30% could never be observed as +30 in the crit
  // roll. At 26.67% the post-Thor chance is 71.67%, under the cap.
  gameState.starItems = [
    { id: 1, templateId: 606, userId, objectId: 0, pos: 0, exist: true, bagType: 2, grade: 10, gp: 0, isLock: false },
  ];
  gameState.sylphs = [{ ...GOD_PETS[family] }];
  db.prepare('UPDATE accounts SET job = 1, sex = 1, grade = 30, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

function readEvents(dataDir, name, userId, battleId = null, limit = 500) {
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

async function enterHoh(client) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
}

// Enter one HoH node and return the decoded BattlePrepareMsg. Does NOT wait
// for the fight to finish — the caller drives it with `drive()`.
async function startNodeFight(client, mapId, nodeId) {
  const [x, y] = HOH_NODE_POS[nodeId];
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  const prepare = gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor(`battle start 156 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
  return { before, battleId: prepare.battleId, prepare };
}

function decodeOrders(client, from) {
  return client.received.slice(from).filter((p) => p.code === 153)
    .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
}

function heroOrders(orders) {
  return orders.filter((order) => Number(order.livingId) === HERO_ID);
}

// Spam one skill id until an AttackOrderMsg with that orderId appears (or
// the fight ends). Returns the matching order. The server only accepts the
// skill on the hero's turn; the spam is the same pattern the other
// battle tests use.
async function castSkill(client, battleId, skillId, from, { timeoutMs = 60000 } = {}) {
  // Watermark at call time: an order from an earlier cast of the same
  // skill must not satisfy this call (the hero's basic is cast three
  // times in a row to fill the awakening meter).
  const start = client.received.length;
  const spam = setInterval(() => {
    try { client.send(10008, gameProto.battle.UseSkillMsg, { battleId, heroId: HERO_ID, skillId }); } catch {}
  }, 250);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const orders = decodeOrders(client, start);
      const hit = orders.find((order) => Number(order.orderId) === Number(skillId)
        && Number(order.livingId) === HERO_ID);
      if (hit) return hit;
      if (client.received.slice(from).some((p) => p.code === 154)) {
        throw new Error(`fight ended before skill ${skillId} fired`);
      }
      await sleep(100);
    }
    throw new Error(`timeout waiting for skill ${skillId} to fire`);
  } finally { clearInterval(spam); }
}

// Wait until the hero has taken damage (an order damage with livingId 1 and
// damageValue > 0) — the hero must be hurt before a heal can be observed.
async function waitForHeroHurt(client, from, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const orders = decodeOrders(client, from);
    for (const order of orders) {
      for (const damage of order.damages || []) {
        if (Number(damage.livingId) === HERO_ID && Number(damage.damageValue) > 0) return;
      }
    }
    if (client.received.slice(from).some((p) => p.code === 154)) {
      throw new Error('fight ended before the hero was hurt');
    }
    await sleep(100);
  }
  throw new Error('timeout waiting for the hero to be hurt');
}

// Latest known hero HP from the orders seen so far (leftValue of the most
// recent damage entry on livingId 1), or null when nothing was observed.
function latestHeroHp(client, from) {
  const orders = decodeOrders(client, from);
  for (let i = orders.length - 1; i >= 0; i -= 1) {
    const damages = [...(orders[i].damages || [])].reverse();
    for (const damage of damages) {
      if (Number(damage.livingId) === HERO_ID && Number(damage.leftValue) > 0) {
        return Number(damage.leftValue);
      }
    }
  }
  return null;
}

// Latest awakening meter from the AwakeMsg (4600) packets seen so far.
function latestAwaken(client, from) {
  let value = null;
  for (const packet of client.received.slice(from)) {
    if (packet.code !== 4600) continue;
    try {
      const msg = gameProto.battle.AwakeMsg.decode(packet.body);
      for (const entry of msg.awake || []) {
        if (Number(entry.livingId) === HERO_ID) value = Number(entry.awake);
      }
    } catch {}
  }
  return value;
}

function buffersFor(order, templateId, targetId = null) {
  return (order.buffers || []).filter((buffer) => Number(buffer.templateId) === Number(templateId)
    && (targetId === null || Number(buffer.targetId) === Number(targetId)));
}

// Clear a mob node with basic attacks (the boss node unlocks after them).
async function clearMobNode(client, mapId, nodeId) {
  const { before, battleId, prepare } = await startNodeFight(client, mapId, nodeId);
  const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
  const skillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
  const basic = skillIds[0] || 0;
  assert.ok(basic > 0, `mob node ${nodeId} must offer a basic skill`);
  const spam = setInterval(() => {
    try { client.send(10008, gameProto.battle.UseSkillMsg, { battleId, heroId: HERO_ID, skillId: basic }); } catch {}
  }, 300);
  try {
    await client.waitFor(`battle finish 154 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 154), 120000);
  } finally { clearInterval(spam); }
  return { before, battleId, prepare };
}

async function resumeOnMap(client, mapId, nodeId) {
  const [x, y] = HOH_NODE_POS[nodeId];
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await sleep(800);
}

test('thunder: Thor heal 30% really heals, crit +30% lands on the hero, Corrente fires on crit', {
  timeout: 600000,
}, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'awaken-thunder');
  const userId = await seedAwakenAccount(baseUrl, dataDir, 'thunder', 'thunder');
  const client = new Client('thunder', port);
  await client.connect(userId);
  try {
    await enterHoh(client);
    await clearMobNode(client, 2091, 209102);
    await resumeOnMap(client, 2091, 209102);
    await clearMobNode(client, 2091, 209103);
    await resumeOnMap(client, 2091, 209103);

    const { before, battleId, prepare } = await startNodeFight(client, 2091, 209104);
    const hero = (prepare.heros || []).find((entry) => Number(entry.side) === 1);
    const heroMaxHp = Number(hero.maxHp);
    assert.ok(heroMaxHp > 0, 'prepare must carry the hero max HP');
    const heroSkillIds = ((hero && hero.skillId) || []).map(Number).filter((id) => id > 0);
    const basic = heroSkillIds[0];
    assert.ok(basic > 0, 'hero needs a basic attack to fill the awakening meter');
    // The awakened bar must offer Thor's god skills (changeSkillId).
    const awakenedIds = ((hero && hero.changeSkillId) || []).map(Number).filter((id) => id > 0);
    for (const godSkill of [7031001, 7032001, 7033001, 7034001, 7035001]) {
      assert.ok(awakenedIds.includes(godSkill),
        `awakened bar must offer god skill ${godSkill} (got [${awakenedIds.join(',')}])`);
    }
    // Maestria do Trovão (724201, +15% crit, permanent) must be in the
    // hero's BattlePrepare buffers from turn 0 — the permanent passive
    // really seeds, visibly.
    const prepareBufferTemplates = ((hero && hero.buffers) || []).map((b) => Number(b.templateId));
    assert.ok(prepareBufferTemplates.includes(724201),
      `Maestria do Trovão (724201) must be in the hero's prepare buffers (got [${prepareBufferTemplates.join(',')}])`);

    // Crit-rate comparison: the server logs every crit roll with its
    // chance, forceHit and the defender's criticalResistance, so the
    // buff contribution is defender-independent:
    //   mods = chance - 5 - (forceHit - criticalResistance) / 150.
    // The crit event logs the skill id, so filter by it — the boss's own
    // crits must not be mistaken for the hero's.
    const critEventsAll = () => readEvents(dataDir, 'tutorial-battle-critical-hit', userId, null);
    const critMods = (event) => Number(event.chance) - 5
      - ((Number(event.forceHit) || 0) - (Number(event.criticalResistance) || 0)) / 150;
    const critEventsFor = (skillId) => critEventsAll()
      .filter((event) => Number(event.skillId) === Number(skillId));
    // Fill the awakening meter: +1000 per hero turn, 3000 to morph.
    await castSkill(client, battleId, basic, before);
    await castSkill(client, battleId, basic, before);
    await castSkill(client, battleId, basic, before);
    assert.equal(latestAwaken(client, before), 3000,
      `awakening meter must be full after 3 hero turns (got ${latestAwaken(client, before)})`);
    await castSkill(client, battleId, MORPH_SKILL_ID, before);

    // The hero must be hurt, or a heal is invisible (full HP absorbs
    // it). This runs FIRST, before the crit warm-up: waiting here lets
    // the Tensão stacks (3-round duration) lapse, and the warm-up below
    // rebuilds them to the cap before any crit is measured. No long
    // hurt-wait: the heal assertion uses min(30% of max HP, HP actually
    // missing), and every extra turn risks the fight ending.
    await waitForHeroHurt(client, before);

    // Warm-up: three Julgamentos build the Tensão Instável stacks to
    // the cap (and the boss hits back, deepening the hurt Thor will
    // heal). Julgamento (7033001, 5s cooldown) is used, NOT Beijo
    // (7031001): Beijo's 30s cooldown would make the post-Thor casts
    // wait out the cooldown while the boss keeps acting — the Thor buff
    // (3 turns) and the Tensão stacks expire during the wait.
    let warmupOrder = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      warmupOrder = await castSkill(client, battleId, 7033001, before);
    }
    assert.ok((warmupOrder.damages || []).some((d) => Number(d.damageValue) > 0),
      'Julgamento do Deus do Trovão must deal damage');
    // Tensão Instável stacks ride the hero's attack orders (buffer
    // 722201, pressedNum = stack count): the passive really stacks on
    // the hero's actions.
    const tensao = buffersFor(warmupOrder, 722201, HERO_ID);
    assert.ok(tensao.length >= 1, 'Tensão Instável must stack on the hero (buffer 722201)');
    assert.ok(Number(tensao[0].pressedNum) >= 1,
      `Tensão must have at least 1 stack after 3 actions (got ${tensao[0].pressedNum})`);

    const hpBefore = latestHeroHp(client, before);
    assert.ok(hpBefore !== null && hpBefore < heroMaxHp,
      `hero must be hurt before the Thor heal (hp ${hpBefore} / max ${heroMaxHp})`);

    // 7032001 Proteção do Deus do Trovão: "Restore 30% of own Max HP,
    // increase Crit Rate by 30%, and gain [Lightning Bolt] for 3 turns."
    const thorOrder = await castSkill(client, battleId, 7032001, before);
    const heal = (thorOrder.damages || []).find((d) => Number(d.livingId) === HERO_ID
      && Number(d.damageValue) < 0);
    assert.ok(heal, `Thor must heal the hero (order damages: ${JSON.stringify(thorOrder.damages)})`);
    const healed = -Number(heal.damageValue);
    // A heal never overheals: the observable amount is the smaller of
    // 30% of max HP and the HP actually missing.
    const expected = Math.min(Math.floor(heroMaxHp * 0.30), heroMaxHp - hpBefore);
    assert.ok(Math.abs(healed - expected) <= Math.max(2, expected * 0.02),
      `Thor must heal ~30% of max HP (${expected}), got ${healed}`);
    assert.ok(Number(heal.leftValue) > hpBefore, 'hero HP must rise after the Thor heal');
    // No damage to any enemy: this is a self-buff, not an attack.
    const enemyHits = (thorOrder.damages || []).filter((d) => Number(d.damageValue) > 0);
    assert.equal(enemyHits.length, 0,
      `Thor must not hit any enemy (got ${JSON.stringify(enemyHits)})`);
    // Crit +30% lands on the HERO (7032002), not on an enemy.
    assert.ok(buffersFor(thorOrder, 7032002, HERO_ID).length >= 1,
      `Thor must grant the +30% crit buffer to the hero (buffers: ${JSON.stringify(thorOrder.buffers)})`);
    const enemyCritBuffs = (thorOrder.buffers || []).filter((b) => Number(b.templateId) === 7032002
      && Number(b.targetId) !== HERO_ID);
    assert.equal(enemyCritBuffs.length, 0, 'Thor must not buff any enemy crit rate');
    // Corrente (7032004) is granted for 3 turns.
    const corrente = buffersFor(thorOrder, 7032004, HERO_ID);
    assert.ok(corrente.length >= 1, 'Thor must grant the Corrente buffer to the hero');
    assert.ok(Number(corrente[0].curTurn) >= 3, `Corrente must last 3 turns (got ${corrente[0].curTurn})`);

    // Crit rate really rises by 30: the server logs every crit roll with
    // its chance, forceHit and the defender's criticalResistance, so the
    // buff contribution is defender-independent:
    //   mods = chance - 5 - (forceHit - criticalResistance) / 150
    //        = the critRateMod the roll actually read.
    // No pre-Thor baseline is needed (and a baseline is flaky: a crit
    // must land by chance): the expected mods are computed from the
    // crit order itself. The roll reads Maestria do Trovão (+15,
    // permanent, buffer 724201 — asserted in the prepare above) +
    // Tensão Instável (+5% per stack, read off the same order's 722201
    // pressedNum) + Thor (+30). The order's buffers show the stacks
    // AFTER the action, so the roll saw one fewer — except at the cap
    // (3), where the oldest stack's expiry is refreshed instead:
    // stacksAtRoll is pressedNum - 1, or 2–3 when pressedNum is 3.
    // The logged chance is capped at 75%, so the logged mods are
    // capped at 70 - (forceHit - criticalResistance) / 150, computed
    // from the event itself.
    const julgCritsBeforeThor = critEventsFor(7033001).length;
    let julgOrder = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      julgOrder = await castSkill(client, battleId, 7033001, before);
      if (critEventsFor(7033001).length > julgCritsBeforeThor) break;
    }
    assert.ok((julgOrder.damages || []).some((d) => Number(d.damageValue) > 0),
      'Julgamento do Deus do Trovão must deal damage');
    // readEvents returns newest-first, so [0] is the latest crit.
    const critEvent = critEventsFor(7033001)[0];
    assert.ok(critEvent, 'a Julgamento crit must be logged after Thor');
    const afterMods = critMods(critEvent);
    const capMods = 70 - ((Number(critEvent.forceHit) || 0)
      - (Number(critEvent.criticalResistance) || 0)) / 150;
    const tensaoShown = buffersFor(julgOrder, 722201, HERO_ID)[0];
    const stacksShown = tensaoShown ? Number(tensaoShown.pressedNum) || 0 : 0;
    const stacksLow = stacksShown >= 3 ? 2 : Math.max(0, stacksShown - 1);
    const stacksHigh = stacksShown >= 3 ? 3 : Math.max(0, stacksShown - 1);
    const expectedLow = Math.min(capMods, 15 + 5 * stacksLow + 30);
    const expectedHigh = Math.min(capMods, 15 + 5 * stacksHigh + 30);
    assert.ok(afterMods >= expectedLow - 1.5 && afterMods <= expectedHigh + 1.5,
      `crit mods after Thor must be Maestria 15 + Tensão 5x${stacksLow}-${stacksHigh} + Thor 30 `
      + `(expected ${expectedLow.toFixed(2)}-${expectedHigh.toFixed(2)}, got ${afterMods}, `
      + `Tensão pressedNum ${stacksShown})`);
    // Eletronavalha: the same crit must fire the +50 awakening trigger
    // (the meter is full at 3000, so the points clamp — the trigger
    // event is the proof the proc ran).
    const razorTriggers = readEvents(dataDir, 'tutorial-battle-sylph-awaken-trigger', userId, battleId)
      .filter((e) => Number(e.triggerTemplateId) === 724301);
    assert.ok(razorTriggers.length > 0,
      'a crit after Thor must fire Eletronavalha (+50 awakening, trigger 724301)');

    // Corrente: when an attack crits while it lasts, the hero gains
    // +30% damage for 2 turns (buffer 7032003). The post-Thor Beijo crit
    // above already happened while Corrente lasts, so the trigger event
    // usually exists already; cast at most a few more times (Corrente
    // lasts 3 turns) if it does not.
    let correnteFired = readEvents(dataDir, 'tutorial-battle-sylph-awaken-trigger', userId, battleId)
      .some((e) => Number(e.triggerTemplateId) === 7032004);
    for (let attempt = 0; attempt < 4 && !correnteFired; attempt += 1) {
      const order = await castSkill(client, battleId, 7031001, before);
      const crit = (order.damages || []).some((d) => Number(d.isCrit || d.crit) === 1
        || Number(d.extraData) === 1);
      const linked = buffersFor(order, 7032003, HERO_ID);
      if (crit && linked.length >= 1) correnteFired = true;
      // The trigger event is the deterministic proof even if the wire
      // crit flag is missed.
      const triggers = readEvents(dataDir, 'tutorial-battle-sylph-awaken-trigger', userId, battleId)
        .filter((e) => Number(e.triggerTemplateId) === 7032004);
      if (triggers.length > 0) correnteFired = true;
    }
    assert.ok(correnteFired,
      'a crit while Corrente lasts must grant the +30% damage buffer (7032003) or log the trigger event');
  } finally {
    client.disconnect();
  }
});
