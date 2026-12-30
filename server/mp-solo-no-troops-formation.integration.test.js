'use strict';

// C1 + C2 + C3 — multiplayer solo bonus, no troops in MP, guard formation
// in MP (Diego, 2026-12-30).
//
// Live-server test in the Infernal Forest (9213, map 2341) — the
// non-Hall multiplayer campaign where troops leaked into the fight
// (print 4657_32_wmyz.jpg, server 22:09: two Demon Knights fighting
// next to Dex). A seeded Archer (grade 160, 1000 Lancers, a deployed
// guard) enters node 234102 alone, then again on node 234103 with a
// second player standing in the same room, and the two BattlePrepare
// (157) payloads are compared:
//   C1 — solo: hero ATK/HP are exactly 1.5x the grouped values, while
//        fightCapacity (visible power) and defence are identical.
//   C2 — no allied troop stack in either fight (hero + pet + guard
//        only), even though the account owns 1000 Lancers.
//   C3 — the guard stands directly beside the hero in both fights
//        (hero 5 -> guard 6).
// The solo bonus is also recorded on the battle-started event.
// Run: node --test server/mp-solo-no-troops-formation.integration.test.js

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
const ADMIN_TOKEN = 'elemental-forest-balance-test-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EQUIPPED_TEMPLATE_IDS = [2019201, 2019203, 2019204, 2019206, 2019217, 2019227, 2019218, 2019228, 1170010, 1180010, 30100001];
const GEM_SOCKETS = { join_1: 2050112, join_2: 2050212, join_3: 2050412, join_4: 2050512 };
const SKILL_TREE_MAX_ARCHER = [21051, 21151, 20951, 20751, 20851];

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

function seedHero(dataDir, userId, job, { withTroops = true } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
  try {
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
    gameState.fashionGrade = 200;
    gameState.inventory = EQUIPPED_TEMPLATE_IDS.map((templateId, index) => ({
      id: index + 1, templateId, count: 1, bagType: 4, objectId: userId, pos: index,
      bind: false, strengthenGrade: 160, ...GEM_SOCKETS,
    }));
    gameState.skillTree = Object.fromEntries(
      SKILL_TREE_MAX_ARCHER.map((templateId, index) => [String(index), templateId]));
    gameState.guardMasteryGuards = [{
      guardId: 4, guardStar: 5, guardStage: 4, talentLv: 30, isFight: true,
      guardName: 'MagaDex', equipInfos: [],
      skills: '10040110,10040210,10040310,10040410,10040510,10040610,10040701,10040801,10040901,10041001,10041101',
    }];
    gameState.combatGuardians = [{ templateId: 4, level: 300, star: 5 }];
    // 1000 Lancers (template 10101, Live 323): the allied troop stack
    // that must NOT appear in a multiplayer fight.
    if (withTroops) gameState.armyPawns = [{ site: 1, templateId: 10101, count: 1000 }];
    db.prepare('UPDATE accounts SET job = ?, sex = 0, grade = 160, has_character = 1, game_state = ? WHERE user_id = ?')
      .run(job, JSON.stringify(gameState), userId);
  } finally { db.close(); }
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

async function enterInfernalForest(client) {
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9213, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9213, paraBool1: true });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
}

async function startNodeFight(client, nodeId, x, y) {
  const before = client.received.length;
  client.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2341, armyId: client.userId, routes: [{ x, y }], gridStr: '' });
  await sleep(5000);
  if (!client.received.slice(before).some((p) => p.code === 157)) {
    client.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
  }
  await client.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
  return gameProto.battle.BattlePrepareMsg.decode(client.findSince(before, 157).body);
}

async function withdrawFromBattle(client, prepare) {
  const before = client.received.length;
  client.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
  client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
  await client.waitFor('battle start 156', (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
  client.send(10518, gameProto.battle.BattleReqMsg, { battleId: prepare.battleId });
  await client.waitFor('battle report 4103', (pk) => pk.slice(before).some((p) => p.code === 4103), 15000);
}

test('Infernal Forest MP: solo +50% ATK/HP, no troops, guard beside hero (Archer)', { timeout: 180_000 }, async (t) => {
  const { baseUrl, port, dataDir } = await startServer(t, 'mp-solo-no-troops-formation');
  const loginA = await registerAndLogin(baseUrl, `mp-solo-a-${Date.now().toString(36)}`);
  assert.equal(loginA.status, 200);
  const { account: accountA } = await loginA.json();
  const userIdA = accountA.userId;
  seedHero(dataDir, userIdA, 2);

  const clientA = new Client('mp-solo-a', port);
  await clientA.connect(userIdA);
  try {
    await enterInfernalForest(clientA);

    // Fight 1 — ALONE in the room: node 234102 (Water Elemental Dacia).
    const soloPrepare = await startNodeFight(clientA, 234102, 1210, 4130);
    const soloHero = (soloPrepare.heros || []).find((entry) => Number(entry.side) === 1);
    const soloGuards = (soloPrepare.guards || []).filter((entry) => Number(entry.side) === 1);
    const soloTroops = (soloPrepare.soldiers || []).filter((entry) => Number(entry.side) === 1);
    assert.ok(soloHero, 'solo prepare must carry the player hero');
    // C2: no allied troops even though the account owns 1000 Lancers.
    assert.deepEqual(soloTroops, [], 'solo MP fight must field no allied troops');
    // C3: the guard stands directly beside the hero (hero 5 -> guard 6).
    assert.equal(soloGuards.length, 1, 'solo MP fight must field the deployed guard');
    assert.equal(Number(soloHero.pos), 5, `hero must stand at 5 (got ${soloHero.pos})`);
    assert.equal(Number(soloGuards[0].pos), 6, `guard must stand behind the hero at 6 (got ${soloGuards[0].pos})`);
    console.error(`[mp-solo] SOLO hero phy=${soloHero.phyAttack} mag=${soloHero.magAttack} hp=${soloHero.maxHp} cap=${soloHero.fightCapacity} def=${soloHero.phyDefence}`);
    await withdrawFromBattle(clientA, soloPrepare);

    // A second player enters the SAME room (same campaign + map) and
    // stands in the scene without fighting: A is no longer alone.
    const loginB = await registerAndLogin(baseUrl, `mp-solo-b-${Date.now().toString(36)}`);
    assert.equal(loginB.status, 200);
    const { account: accountB } = await loginB.json();
    seedHero(dataDir, accountB.userId, 2, { withTroops: false });
    const clientB = new Client('mp-solo-b', port);
    await clientB.connect(accountB.userId);
    try {
      await enterInfernalForest(clientB);

      // Fight 2 — GROUPED: node 234103 (Water Elemental Dacia).
      const groupPrepare = await startNodeFight(clientA, 234103, 889, 3550);
      const groupHero = (groupPrepare.heros || []).find((entry) => Number(entry.side) === 1);
      const groupGuards = (groupPrepare.guards || []).filter((entry) => Number(entry.side) === 1);
      const groupTroops = (groupPrepare.soldiers || []).filter((entry) => Number(entry.side) === 1);
      assert.ok(groupHero, 'grouped prepare must carry the player hero');
      assert.deepEqual(groupTroops, [], 'grouped MP fight must field no allied troops');
      assert.equal(groupGuards.length, 1, 'grouped MP fight must field the deployed guard');
      assert.equal(Number(groupHero.pos), 5, `hero must stand at 5 (got ${groupHero.pos})`);
      assert.equal(Number(groupGuards[0].pos), 6, `guard must stand behind the hero at 6 (got ${groupGuards[0].pos})`);
      console.error(`[mp-solo] GROUP hero phy=${groupHero.phyAttack} mag=${groupHero.magAttack} hp=${groupHero.maxHp} cap=${groupHero.fightCapacity} def=${groupHero.phyDefence}`);

      // C1: solo ATK/HP are exactly 1.5x the grouped values (floored),
      // while the visible power and the defence are identical — the
      // account gains no visible power from the bonus.
      assert.equal(Number(soloHero.phyAttack), Math.floor(Number(groupHero.phyAttack) * 1.5),
        `solo phyAttack must be 1.5x grouped (solo ${soloHero.phyAttack} vs grouped ${groupHero.phyAttack})`);
      assert.equal(Number(soloHero.magAttack), Math.floor(Number(groupHero.magAttack) * 1.5),
        `solo magAttack must be 1.5x grouped (solo ${soloHero.magAttack} vs grouped ${groupHero.magAttack})`);
      assert.equal(Number(soloHero.maxHp), Math.floor(Number(groupHero.maxHp) * 1.5),
        `solo maxHp must be 1.5x grouped (solo ${soloHero.maxHp} vs grouped ${groupHero.maxHp})`);
      assert.equal(Number(soloHero.hp), Math.floor(Number(groupHero.hp) * 1.5),
        'solo hp must be 1.5x grouped');
      assert.equal(Number(soloHero.fightCapacity), Number(groupHero.fightCapacity),
        'fightCapacity (visible power) must be identical solo and grouped');
      assert.equal(Number(soloHero.phyDefence), Number(groupHero.phyDefence),
        'defence must be identical solo and grouped (bonus is ATK+HP only)');
      assert.equal(Number(soloHero.magDefence), Number(groupHero.magDefence),
        'magic defence must be identical solo and grouped');

      // The bonus is recorded on the battle-started event for fight 1
      // only.
      const startedEvents = readEvents(dataDir, 'release-campaign-battle-started', userIdA);
      const soloEvent = startedEvents.find((e) => String(e.battleId) === String(soloPrepare.battleId));
      const groupEvent = startedEvents.find((e) => String(e.battleId) === String(groupPrepare.battleId));
      assert.ok(soloEvent, 'solo fight must emit release-campaign-battle-started');
      assert.equal(soloEvent.soloMultiplayerBonus, true, 'solo fight event must flag the bonus');
      assert.equal(soloEvent.roomPlayerCount, 1, 'solo fight event must record 1 room player');
      assert.ok(groupEvent, 'grouped fight must emit release-campaign-battle-started');
      assert.equal(groupEvent.soloMultiplayerBonus, undefined, 'grouped fight must not flag the bonus');
    } finally {
      clientB.disconnect();
    }
  } finally {
    clientA.disconnect();
  }
});
