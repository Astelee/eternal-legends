'use strict';

// P3 — Diego (2026-12-30 ~12:22 -03): thrown to the multiplayer room-creation
// screen in the middle of a match, with the session and the run intact
// ("continuo exatamente de onde estava" on re-entering the room).
//
// Root cause, traced through the bundled client (js/bundle_release-*.js) and
// the server:
//
//   1. The client reports every scene switch with U_PLAYER_CLIENT_STATE
//      (5035); entering the campaign map scene sends state 4
//      (sendClientCurrentState / the map scene's addEvent).
//   2. After a socket drop the client auto-reconnects (gateway login 20001)
//      and restores its map scene locally — `refreshScene()` re-enters the
//      current scene — which sends 5035 state 4 on the FRESH session.
//   3. The 5035 handler treats state 4 on a session with no server-side
//      campaign flags as an "orphaned scene" and calls
//      recoverOrphanedCampaignScene, which unconditionally sends
//      U_C_CAMPAIGN_FINISH (134).
//   4. The client's CampaignOverTransaction (code 134) sends the player to
//      the multiplayer room panel (PVE_ROOM_SCENE) whenever the campaign
//      still has attempts left — i.e. in the middle of a live run.
//   5. The same orphan path also calls recoverInterruptedCampaignSession
//      WITHOUT the live-room preserve list (the login path does preserve
//      it), so it abandons the active multiplayer run and deletes its
//      saved map positions.
//
// The fix: a state-4 report backed by a live room or an active release
// run is a scene restore, not an orphan — resume the run server-side
// (same resume path as U_C_CAMPAIGN_ENTER 5039) instead of finishing it;
// the orphan path itself must preserve live-room runs and must never
// finish a scene that still has a live run behind it. A second, related
// reconnect hole is also covered: the 120 s disconnect teardown deleted
// the room even when the player was already back on a new session (the
// old socket is reaped after the relog, so the relog could not re-attach).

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

async function seedAccount(baseUrl, dataDir, tag) {
  const username = `p3-room-${tag}-${Date.now().toString(36)}`;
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
  gameState.inventory = [
    { id: 1, templateId: 2019101, count: 1, bagType: 4, objectId: userId, pos: 0, bind: false, strengthenGrade: 80 },
    { id: 2, templateId: 1180010, count: 1, bagType: 4, objectId: userId, pos: 1, bind: false, strengthenGrade: 80 },
  ];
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

async function startServer(t, label, extraEnv = {}) {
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
      ...extraEnv,
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  t.after(() => { try { child.kill('SIGTERM'); } catch {} });
  await waitForHealth(baseUrl, child);
  return { baseUrl, port, dataDir, child };
}

function activeRunOf(state, campaignId) {
  return state.releaseCampaignRuns
    && state.releaseCampaignRuns[String(campaignId)]
    && state.releaseCampaignRuns[String(campaignId)].activeRun;
}

test('mid-run reconnect + scene restore (5035 state 4) must not finish the campaign or abandon the run', {
  timeout: 240000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'p3-room-restore');
  const userId = await seedAccount(baseUrl, dataDir, 'owner');
  const client = new Client('owner', port);
  await client.connect(userId);

  // Create the multiplayer room and enter the dungeon.
  let mark = client.received.length;
  client.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await client.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  const roomId = Number(gameProto.room.RoomMsg.decode(client.findSince(mark, 12).body).roomId || 0);
  assert.ok(roomId > 0, 'room id is returned on create');

  mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);

  // Clear one mob so the run has progress worth preserving.
  await client.fightNode(2091, 209102);
  client.resumeOnMap(2091, 209102);
  await sleep(800);
  // The same state-4 report on the session that started the campaign must
  // be a no-op (control: the scene is live, not orphaned).
  assert.ok(!client.received.some((p) => p.code === 134),
    'no CampaignFinish (134) while playing on the original session');

  const runBefore = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.ok(runBefore, 'owner has an active run before the relog');
  assert.equal(runBefore.status, 'active');
  assert.ok((runBefore.clearedNodeIds || []).includes(209102), 'mob node is cleared in the run');
  const wearyBefore = Number(readGameState(dataDir, userId).weary);

  // The socket drops mid-run; the client auto-reconnects and restores its
  // map scene locally, which reports state 4 on the fresh session.
  client.disconnect();
  await sleep(2000);
  const reconnected = new Client('owner-reconnected', port);
  await reconnected.connect(userId);
  await sleep(1000);
  mark = reconnected.received.length;
  reconnected.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await sleep(2500);

  assert.ok(!reconnected.received.slice(mark).some((p) => p.code === 134),
    'scene restore after a reconnect must NOT send CampaignFinish (134) — that is what throws the player to the room screen');
  const runAfter = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.ok(runAfter, 'run still exists after the reconnect + scene restore');
  assert.equal(runAfter.status, 'active', 'scene restore does not abandon the multiplayer run');
  assert.deepEqual(runAfter.clearedNodeIds, runBefore.clearedNodeIds, 'cleared nodes survive the scene restore');
  assert.equal(runAfter.attempt, runBefore.attempt, 'scene restore does not start a new attempt');
  assert.equal(readEvents(dataDir, 'orphaned-campaign-scene-recovered').length, 0,
    'a live run is not an orphaned scene');

  // Re-entering the room resumes exactly where the player was.
  mark = reconnected.received.length;
  reconnected.send(5024, gameProto.room.RoomReqMsg, { roomType: 0, roomId, password: '' });
  await reconnected.waitFor('room rejoin (14)', (pk) => pk.slice(mark).some((p) => p.code === 14), 15000);
  mark = reconnected.received.length;
  reconnected.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await reconnected.waitFor('resumed map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await reconnected.waitFor('resumed node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
  const resumedNodes = gameProto.campaign.CampaignNodeListMsg.decode(reconnected.findSince(mark, 127).body);
  const resumedIds = new Set(resumedNodes.node.map((node) => Number(node.nodeId)));
  assert.ok(!resumedIds.has(209102), 'cleared mob stays out of the resumed node list');
  const runAfterResume = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.equal(runAfterResume.attempt, runBefore.attempt, 'resume does not start a new attempt');
  assert.equal(Number(readGameState(dataDir, userId).weary), wearyBefore, 'resume does not charge stamina again');
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('solo run: scene restore (5035 state 4) must not finish a live solo run', {
  timeout: 120000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'p3-room-restore-solo');
  const userId = await seedAccount(baseUrl, dataDir, 'solo');
  const client = new Client('solo', port);
  await client.connect(userId);

  // Solo entry, no room: 5039 straight into the dungeon; clear one mob.
  let mark = client.received.length;
  client.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await client.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await client.waitFor('node list 127', (pk) => pk.slice(mark).some((p) => p.code === 127), 20000);
  await client.fightNode(2091, 209102);
  client.resumeOnMap(2091, 209102);
  await sleep(800);

  const runBefore = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.ok(runBefore, 'solo player has an active run before the relog');
  assert.equal(runBefore.status, 'active');
  assert.ok((runBefore.clearedNodeIds || []).includes(209102), 'mob node is cleared in the run');

  // The gateway login abandons solo runs by design (attempts are not
  // resumable checkpoints outside a live room), so a plain relog cannot
  // carry a live solo run to the scene restore. Seed the live run back
  // into the DB after the relog instead: this is the state the resume
  // path must handle for a solo session (e.g. maze runs, which the login
  // recovery preserves by design) — a live run plus a state-4 report must
  // resume the scene, never finish it with 134.
  client.disconnect();
  await sleep(2000);
  const reconnected = new Client('solo-reconnected', port);
  await reconnected.connect(userId);
  await sleep(1000);
  {
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const state = JSON.parse(db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state);
    state.releaseCampaignRuns = state.releaseCampaignRuns || {};
    state.releaseCampaignRuns['9000'] = {
      ...(state.releaseCampaignRuns['9000'] || {}),
      activeRun: { ...runBefore, status: 'active' },
    };
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?').run(JSON.stringify(state), userId);
    db.close();
  }
  mark = reconnected.received.length;
  reconnected.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await reconnected.waitFor('resumed map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);
  await sleep(1500);

  assert.ok(!reconnected.received.slice(mark).some((p) => p.code === 134),
    'scene restore must NOT send CampaignFinish (134) for a live solo run either');
  const runAfter = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.ok(runAfter, 'solo run still exists after the scene restore');
  assert.equal(runAfter.status, 'active', 'scene restore does not abandon the solo run');
  assert.deepEqual(runAfter.clearedNodeIds, runBefore.clearedNodeIds, 'cleared nodes survive the scene restore');
  assert.equal(runAfter.attempt, runBefore.attempt, 'scene restore does not start a new attempt');
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('genuinely orphaned scene still finishes: state 4 with no live run sends 134', {
  timeout: 120000,
}, async (t) => {
  const { baseUrl, port, dataDir, child } = await startServer(t, 'p3-room-orphan');
  const userId = await seedAccount(baseUrl, dataDir, 'orphan');
  const client = new Client('orphan', port);
  await client.connect(userId);

  // No campaign entered at all: the client is showing a stale map scene
  // (e.g. restored from cache after a restart wiped the run). The server
  // must still finish it so the client can leave the dead scene.
  const mark = client.received.length;
  client.send(5035, gameProto.player.LoginStateMsg, { state: 4 });
  await sleep(1500);
  assert.ok(client.received.slice(mark).some((p) => p.code === 134),
    'a scene with no live run behind it is still finished with 134');
  assert.ok(readEvents(dataDir, 'orphaned-campaign-scene-recovered').length > 0,
    'genuine orphan recovery is recorded');
  assert.equal(child.exitCode, null, 'server stays alive');
});

test('disconnect teardown must not delete the room while the player is back on a new session', {
  timeout: 120000,
}, async (t) => {
  // Short grace so the test does not wait 120 s.
  const { baseUrl, port, dataDir, child } = await startServer(t, 'p3-room-teardown', {
    WARTUNE_ROOM_RECONNECT_GRACE_MS: '1500',
  });
  const userId = await seedAccount(baseUrl, dataDir, 'teardown');
  const first = new Client('first', port);
  await first.connect(userId);

  let mark = first.received.length;
  first.send(5023, gameProto.room.RoomReqMsg, { roomType: 0, campaignId: 9000, password: '' });
  await first.waitFor('room created (12)', (pk) => pk.slice(mark).some((p) => p.code === 12));
  const roomId = Number(gameProto.room.RoomMsg.decode(first.findSince(mark, 12).body).roomId || 0);
  assert.ok(roomId > 0, 'room id is returned on create');
  mark = first.received.length;
  first.send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: 9000 });
  await first.waitFor('map scene 125', (pk) => pk.slice(mark).some((p) => p.code === 125), 20000);

  // The client reconnects while the old socket is still alive server-side
  // (half-open TCP): the relog cannot steal the live session reference.
  const second = new Client('second', port);
  await second.connect(userId);
  await sleep(500);
  // The old socket is reaped only now; its disconnect schedules the teardown.
  first.disconnect();
  // Past the grace period, the room must still exist: the player is live
  // on the new session, and the teardown must re-attach instead of deleting.
  await sleep(3000);
  mark = second.received.length;
  second.send(5024, gameProto.room.RoomReqMsg, { roomType: 0, roomId, password: '' });
  await second.waitFor('room rejoin (14)', (pk) => pk.slice(mark).some((p) => p.code === 14), 15000);
  assert.equal(Number(gameProto.room.RoomEnterMsg.decode(second.findSince(mark, 14).body).result), 1,
    'owner rejoins the same room after the stale-socket relog and the grace period');
  const runAfter = activeRunOf(readGameState(dataDir, userId), 9000);
  assert.ok(runAfter, 'run still exists after the stale-socket relog');
  assert.equal(runAfter.status, 'active', 'teardown does not abandon the run');
  assert.equal(child.exitCode, null, 'server stays alive');
});
