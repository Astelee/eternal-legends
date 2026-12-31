'use strict';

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
const NODE_POS = { 209102: [829, 1570], 209103: [549, 970], 209104: [1090, 570], 209105: [1629, 429] };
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

  async fightNode(mapId, nodeId) {
    const [x, y] = NODE_POS[nodeId];
    const before = this.received.length;
    this.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: this.userId, routes: [{ x, y }], gridStr: '' });
    await sleep(5000);
    if (!this.received.slice(before).some((p) => p.code === 157)) {
      this.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
    }
    await this.waitFor(`battle prepare 157 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 157), 20000);
    const prepare = gameProto.battle.BattlePrepareMsg.decode(this.findSince(before, 157).body);
    const hero = prepare.heros && prepare.heros[0];
    const skillIds = (hero && hero.skillId || []).map(Number).filter((id) => id > 0);
    assert.ok(skillIds.length, `${this.name}: hero has no skills in battle payload`);
    this.send(5035, gameProto.player.LoginStateMsg, { state: 5 });
    this.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await this.waitFor(`battle start 156 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 156), 15000);
    const spam = setInterval(() => {
      try { this.send(10008, gameProto.battle.UseSkillMsg, { battleId: prepare.battleId, heroId: 1, skillId: skillIds[0] }); } catch {}
    }, 700);
    try {
      await this.waitFor(`battle finish 154 node ${nodeId}`, (pk) => pk.slice(before).some((p) => p.code === 154), 120000);
    } finally { clearInterval(spam); }
    return { before, battleId: prepare.battleId };
  }

  resumeOnMap(mapId, nodeId) {
    const [x, y] = NODE_POS[nodeId];
    this.send(5124, gameProto.worldmap.PosMoveMsg, { mapId, armyId: this.userId, routes: [{ x, y }], gridStr: '' });
    this.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  }
}

async function seedAccount(baseUrl, dataDir, tag, { fullBag = false } = {}) {
  const username = `hoh-rel-${tag}-${Date.now().toString(36)}`;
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
  const inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 80 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 80 },
  ];
  if (fullBag) {
    gameState.bagCount = 0;
    for (let i = 0; i < 100; i += 1) {
      inventory.push({ id: 10 + i, templateId: 2030706, count: 1, bagType: 1, objectId: 0, pos: i, bind: false });
    }
  }
  gameState.inventory = inventory;
  db.prepare('UPDATE accounts SET job = 1, sex = 1, grade = 30, game_state = ? WHERE user_id = ?')
    .run(JSON.stringify(gameState), userId);
  db.close();
  return userId;
}

function readGameState(dataDir, userId) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  const state = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state);
  db.close();
  return state;
}

function readEvents(dataDir, nameLike, limit = 5) {
  const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
  const rows = db.prepare('SELECT name, details_json FROM events WHERE name LIKE ? ORDER BY id DESC LIMIT ?')
    .all(`%${nameLike}%`, limit);
  db.close();
  return rows;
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
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, child };
}

test('Hall of Heroes boss kill survives a relog: room rejoin and run resume', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'hoh-relog-resume');
  const userA = await seedAccount(baseUrl, dataDir, 'owner');
  const userB = await seedAccount(baseUrl, dataDir, 'joiner');
  const A = new Client('A(owner)', port);
  const B = new Client('B(joiner)', port);
  await A.connect(userA);
  await B.connect(userB);

  // A creates the room; B joins before anyone enters (roomState 3 blocks joins).
  let mark = A.received.length;
  A.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await A.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  const roomMsg = gameProto.room.RoomMsg.decode(A.findSince(mark, 12).body);
  const roomId = Number(roomMsg.roomId || 0);
  assert.ok(roomId > 0, 'room id is returned on create');

  mark = B.received.length;
  B.send(5024, gameProto.room.RoomReqMsg, { roomType: 0, roomId, password: '' });
  await B.waitFor('room join (14)', (pk) => pk.slice(mark).some((p) => p.code === 14), 15000);
  assert.equal(Number(gameProto.room.RoomEnterMsg.decode(B.findSince(mark, 14).body).result), 1,
    'joiner enters the room');

  for (const client of [A, B]) {
    mark = client.received.length;
    client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
    await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
    await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
  }

  // Both clear the small mobs; the owner kills the boss and claims the loot.
  for (const nodeId of [209102, 209103]) {
    for (const client of [A, B]) {
      await client.fightNode(2091, nodeId);
      client.resumeOnMap(2091, nodeId);
      await sleep(800);
    }
  }
  const boss = await A.fightNode(2091, 209104);
  await sleep(2000);
  // Match the report by battleId: the previous fight's BattleReportMsg is
  // held back BATTLE_REPORT_DELAY_MS after its PrepareOver, so it can land
  // after boss.before and a bare "first 4103 in the window" would read the
  // stale report (with the small-mob XP-only fix, that stale report is
  // empty — the boss's own report is the one carrying loot).
  const bossReportEntry = A.received.slice(boss.before)
    .filter((p) => p.code === 4103)
    .map((p) => ({ packet: p, decoded: gameProto.battle.BattleReportMsg.decode(p.body) }))
    .find((entry) => String(entry.decoded.battleId || '') === String(boss.battleId));
  assert.ok(bossReportEntry, 'owner receives the BattleReport (4103) for the boss kill');
  const decodedReport = bossReportEntry.decoded;
  assert.equal(Number(decodedReport.battleResult), 1, 'boss battle is a victory');
  // Boss loot goes straight to the bag (Diego, 2026-12-30, commit
  // 178d252): a Hall boss node (209104 is MT 42 with a hero composition,
  // so isHallOfHeroesBossNode) never births a chest — the report carries
  // no baseItem and no signId, and the drops are granted at once. The
  // old chest-claim flow below (5129 + 115) belonged to the pre-178d252
  // behaviour; the loot is verified in the bag instead.
  assert.equal(decodedReport.baseItem.length, 0, 'boss loot is auto-granted, not listed in the report');
  assert.equal(String(decodedReport.signId || ''), '', 'boss kill creates no chest claim');

  const bossGrantEvents = readEvents(dataDir, 'hall-boss-battle-reward-granted', 5);
  assert.ok(bossGrantEvents.length > 0, 'boss loot auto-grant is recorded');
  const bossRewards = JSON.parse(bossGrantEvents[0].details_json).rewards || [];
  assert.ok(bossRewards.length > 0, 'boss loot auto-grant carries rewards');
  const stateAfterBoss = readGameState(dataDir, userA);
  for (const reward of bossRewards) {
    const held = (stateAfterBoss.inventory || [])
      .filter((entry) => Number(entry.templateId) === Number(reward.itemId))
      .reduce((sum, entry) => sum + Number(entry.count), 0);
    assert.ok(held >= Number(reward.count),
      `boss reward ${reward.itemId} x${reward.count} reaches the bag (held ${held})`);
  }

  const stateBeforeRelog = readGameState(dataDir, userA);
  const runBefore = stateBeforeRelog.releaseCampaignRuns
    && stateBeforeRelog.releaseCampaignRuns['9000'] && stateBeforeRelog.releaseCampaignRuns['9000'].activeRun;
  assert.ok(runBefore, 'owner has an active Hall of Heroes run before the relog');
  assert.equal(runBefore.status, 'active');
  assert.ok((runBefore.clearedNodeIds || []).includes(209104), 'boss node is cleared in the run');
  const wearyBefore = Number(stateBeforeRelog.weary);

  // The owner relogs: the old socket drops and a fresh session logs in.
  A.disconnect();
  await sleep(2000);
  await A.connect(userA);
  await sleep(1000);

  // The run must NOT be abandoned by the relog, and the boss kill must stay.
  const stateAfterRelog = readGameState(dataDir, userA);
  const runAfter = stateAfterRelog.releaseCampaignRuns
    && stateAfterRelog.releaseCampaignRuns['9000'] && stateAfterRelog.releaseCampaignRuns['9000'].activeRun;
  assert.ok(runAfter, 'run still exists after the relog');
  assert.equal(runAfter.status, 'active', 'relog does not abandon the multiplayer run');
  assert.deepEqual(runAfter.clearedNodeIds, runBefore.clearedNodeIds, 'cleared nodes survive the relog');
  assert.equal(runAfter.attempt, runBefore.attempt, 'attempt is not incremented by the relog');

  // The owner can rejoin the SAME room even though it is inside (roomState 3).
  mark = A.received.length;
  A.send(5024, gameProto.room.RoomReqMsg, { roomType: 0, roomId, password: '' });
  await A.waitFor('room rejoin (14)', (pk) => pk.slice(mark).some((p) => p.code === 14), 15000);
  assert.equal(Number(gameProto.room.RoomEnterMsg.decode(A.findSince(mark, 14).body).result), 1,
    'owner rejoins the same room after the relog');

  // Re-entering the dungeon resumes the preserved run: same attempt, no
  // stamina charged again, and the boss already shows cleared.
  mark = A.received.length;
  A.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await A.waitFor('resumed map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await A.waitFor('resumed node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
  const resumedNodes = gameProto.campaign.CampaignNodeListMsg.decode(A.findSince(mark, 127).body);
  // Cleared nodes are hidden from the node list (the client learned they are
  // destroyed from the 128 node updates at kill time); the exit portal must
  // be listed and unlocked now that every combat node is cleared.
  const resumedIds = new Set(resumedNodes.node.map((node) => Number(node.nodeId)));
  for (const clearedId of [209102, 209103, 209104]) {
    assert.ok(!resumedIds.has(clearedId), `cleared node ${clearedId} stays out of the resumed node list`);
  }
  const portalNode = resumedNodes.node.find((node) => Number(node.nodeId) === 209105);
  assert.ok(portalNode, 'resumed map lists the exit portal');
  assert.equal(Number(portalNode.state), 1, 'exit portal is unlocked after the boss kill');
  const stateAfterResume = readGameState(dataDir, userA);
  const runAfterResume = stateAfterResume.releaseCampaignRuns['9000'].activeRun;
  assert.equal(runAfterResume.attempt, runBefore.attempt, 'resume does not start a new attempt');
  assert.equal(Number(stateAfterResume.weary), wearyBefore, 'resume does not charge stamina again');
  assert.equal(child.exitCode, null, 'server stays alive through the relog and resume');

  // The resumed run can continue: the exit portal takes the owner to map 2092.
  mark = A.received.length;
  A.send(5124, gameProto.worldmap.PosMoveMsg, { mapId: 2091, armyId: userA, routes: [{ x: NODE_POS[209105][0], y: NODE_POS[209105][1] }], gridStr: '' });
  await sleep(1500);
  A.send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 209105 });
  await A.waitFor('portal scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  const portalScene = gameProto.room.RoomCreatedMsg.decode(A.findSince(mark, 125).body);
  assert.equal(Number(portalScene.room && portalScene.room.campaignId), 2092,
    'exit portal moves the resumed run to map 2092');
});

test('full bag: Hall of Heroes battle loot claim falls back to mail instead of stranding the Victory panel', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'hoh-fullbag-mail');
  const userId = await seedAccount(baseUrl, dataDir, 'fullbag', { fullBag: true });
  const client = new Client('fullbag', port);
  await client.connect(userId);

  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  for (const nodeId of [209102, 209103]) {
    await client.fightNode(2091, nodeId);
    client.resumeOnMap(2091, nodeId);
    await sleep(800);
  }
  const boss = await client.fightNode(2091, 209104);
  await sleep(2000);
  // Match the report by battleId: the previous fight's BattleReportMsg is
  // held back BATTLE_REPORT_DELAY_MS after its PrepareOver, so it can land
  // after boss.before and a bare "first 4103 in the window" would read the
  // stale report (with the small-mob XP-only fix, that stale report is
  // empty — the boss's own report is the one carrying loot).
  const bossReportEntry = client.received.slice(boss.before)
    .filter((p) => p.code === 4103)
    .map((p) => ({ packet: p, decoded: gameProto.battle.BattleReportMsg.decode(p.body) }))
    .find((entry) => String(entry.decoded.battleId || '') === String(boss.battleId));
  assert.ok(bossReportEntry, 'boss BattleReport (4103) arrives with a full bag');
  const bossReport = bossReportEntry.packet;
  const decodedReport = bossReportEntry.decoded;
  assert.ok(decodedReport.baseItem.length > 0, 'boss battle rolls loot');
  const droppedIds = decodedReport.baseItem.map((item) => Number(item.templateId));

  // The claim must resolve instead of re-opening the Victory panel (4268):
  // the loot goes to the mailbox and the player can move on.
  mark = client.received.length;
  client.send(5129, gameProto.campaign.CampaignReqMsg, { paraString1: String(decodedReport.signId), paraInt1: 0 });
  await sleep(3000);
  const claimCodes = client.received.slice(mark).map((p) => p.code);
  assert.ok(!claimCodes.includes(4268), `claim with a full bag must not be rejected (got ${claimCodes.join(',')})`);
  assert.ok(claimCodes.includes(126), 'player is told the loot went to the mailbox (126 toast)');

  const state = readGameState(dataDir, userId);
  const bagItems = (state.inventory || []).filter((item) => Number(item.bagType) === 1);
  assert.equal(bagItems.length, 100, 'bag stays full (nothing forced in)');
  const mailbox = Array.isArray(state.mailbox) ? state.mailbox : [];
  const mailedAttachments = mailbox.flatMap((mail) => mail.attachments || []);
  for (const templateId of droppedIds) {
    assert.ok(mailedAttachments.some((attachment) => Number(attachment.templateId) === templateId),
      `dropped item ${templateId} is delivered to the mailbox`);
  }
  const mailedEvents = readEvents(dataDir, 'campaign-battle-drop-claim-mailed');
  assert.ok(mailedEvents.length > 0, 'mail fallback is recorded');
  const rejectedEvents = readEvents(dataDir, 'campaign-battle-drop-claim-rejected');
  assert.equal(rejectedEvents.length, 0, 'no claim rejection is recorded');
  assert.equal(child.exitCode, null, 'server stays alive');
});
