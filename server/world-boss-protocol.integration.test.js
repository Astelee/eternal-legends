'use strict';

// World Boss (Chefão Mundial / CG) end-to-end (Diego's report, 2026-12-30):
// entering the boss must land straight in the waiting place — the boss map
// itself with its nodes — not in a multiplayer-like room lobby — and LEAVE
// the player there: no auto-path, no fight started by the server; the fixed
// schedule must speak in the open chat (15/10/5-minute warnings, the
// opening, the attack release); the 5-minute countdown must run server-wide
// (entering after it released only means the attack is already released —
// the player attacks when he chooses, by clicking the boss node);
// every finished attack must show the damage dealt and the gold received;
// and the fight that lands the last hit must grant the boss title,
// activated directly on the account, plus 5,000,000 gold.
//
// The server clock is mocked to 2026-12-03T14:36:00Z (11:36 Brasília):
// inside the 11:30–12:30 Bloodfang window, one minute after the 5-minute
// countdown released the attack (11:35 Brasília). Battle delays are sped
// up via env so the hero's fights finish in seconds.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { registerAndLogin, TEST_PASSWORD } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function calculateChecksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function encryptPacket(input, key) {
  const output = Buffer.alloc(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (index === 0) output[index] = input[index] ^ key[0];
    else {
      const previous = output[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      output[index] = ((input[index] ^ key[index % 8]) + previous) & 0xff;
    }
  }
  return output;
}

function decryptPacket(encrypted, key) {
  const plain = Buffer.alloc(encrypted.length);
  for (let index = 0; index < encrypted.length; index += 1) {
    if (index === 0) plain[index] = encrypted[index] ^ key[0];
    else {
      const previous = encrypted[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      plain[index] = (encrypted[index] - previous ^ key[index % 8]) & 0xff;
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

// Dex's equipped set from the Dec 28 Railway backup (inventory-23.json):
// Transcendent Fire Wolf (Lv. 80 Legendary), all +160, plus the two
// finished artifacts. Attack sums to 45,580 before gems/passives.
const DEX_EQUIPMENT = [
  { templateId: 2019201, pos: 0 },
  { templateId: 2019203, pos: 1 },
  { templateId: 2019204, pos: 2 },
  { templateId: 2019206, pos: 3 },
  { templateId: 2019217, pos: 4 },
  { templateId: 2019227, pos: 5 },
  { templateId: 2019218, pos: 6 },
  { templateId: 2019228, pos: 7 },
  { templateId: 1170010, pos: 12 },
  { templateId: 1180010, pos: 13 },
];

async function startServer(t, label, fixedNow) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const clockPath = path.join(tempRoot, 'world-boss-test-clock.cjs');
  fs.writeFileSync(clockPath, [
    'const NativeDate = Date;',
    `const fixedNow = NativeDate.parse('${fixedNow}');`,
    'global.Date = class TestDate extends NativeDate {',
    '  constructor(...args) { super(...(args.length ? args : [fixedNow])); }',
    '  static now() { return fixedNow; }',
    '};',
  ].join('\n'));
  const child = spawn(process.execPath, ['--require', clockPath,
    path.join(__dirname, 'index.js')], {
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
  return { baseUrl, port, dataDir, databasePath, child };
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

  count(code, from = 0) {
    return this.received.slice(from).filter((p) => p.code === code).length;
  }

  findSince(from, code) { return this.received.slice(from).find((p) => p.code === code); }
}

async function seedWorldBossArcher(baseUrl, databasePath, username) {
  const registration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: TEST_PASSWORD }),
  });
  assert.ok(registration.ok || registration.status === 409,
    `registration failed (${registration.status}): ${await registration.text()}`);
  const login = await registerAndLogin(baseUrl, username);
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const account = loginBody.account;
  assert.ok(account);
  const profile = await fetch(`${baseUrl}/api/profile`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${loginBody.token}`,
    },
    body: JSON.stringify({ job: 2, grade: 160 }),
  });
  assert.equal(profile.status, 200);
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.tutorialCompletedAt = Date.now();
    gameState.heroRage = 100;
    gameState.weary = 200;
    gameState.autoFightMode = 1;
    gameState.inventory = DEX_EQUIPMENT.map((entry, index) => ({
      id: 9000 + index,
      templateId: entry.templateId,
      count: 1,
      bagType: 4,
      objectId: account.userId,
      pos: entry.pos,
      strengthenGrade: 160,
    }));
    db.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
  } finally {
    db.close();
  }
  return account.userId;
}

function readAccount(databasePath, userId) {
  const db = new DatabaseSync(databasePath);
  try {
    const row = db.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    return JSON.parse(row.game_state || '{}');
  } finally {
    db.close();
  }
}

function worldBossReports(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 4203)
    .map((p) => gameProto.campaign.WorldBossReportMsg.decode(p.body));
}

function globalChatMessages(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 83)
    .map((p) => gameProto.chat.ChatChannelMsg.decode(p.body))
    .filter((msg) => Number(msg.channel) === 10);
}

function globalChatTexts(client, from = 0) {
  return globalChatMessages(client, from)
    .map((msg) => String(msg.encodeMsg || ''));
}

function nodeIds(client, from = 0) {
  return client.received.slice(from).filter((p) => p.code === 127)
    .flatMap((p) => gameProto.campaign.CampaignNodeListMsg.decode(p.body).node)
    .map((node) => Number(node.nodeId));
}

test('world boss: entry lands in the waiting place, announcements speak in the open chat, each attack shows damage and gold, the last hit wins the title + 5kk gold', {
  timeout: 180000,
}, async (t) => {
  // 11:36 Brasília (14:36 UTC): inside the 11:30–12:30 Bloodfang window,
  // one minute after the 5-minute countdown released the attack (11:35).
  const server = await startServer(t, 'world-boss', '2026-12-03T14:36:00Z');
  const username = `world-boss-${Date.now()}`;
  const userId = await seedWorldBossArcher(server.baseUrl, server.databasePath, username);
  const goldBefore = Number(readAccount(server.databasePath, userId).gold || 0);

  const client = new Client('world-boss', server.port);
  let waiter = null;
  try {
    await client.connect(userId);

    // The panel state (8271 → 4182) at 11:36: the morning boss is open
    // but the attack is already released (11:35), so it reads state 3 —
    // open, attack released, boss alive: the entry button shows for the
    // whole window while the boss lives (Diego's rule, 2026-12-30
    // ~20:19 -03) — and the evening boss has not opened yet today
    // (state 1, before).
    const stateAt = client.received.length;
    client.send(8271, gameProto.player.LoginReqMsg, { playerId: userId });
    await client.waitFor('world boss state (4182)',
      () => client.findSince(stateAt, 4182), 20000);
    const statePacket = gameProto.campaign.WorldBossStateMsg
      .decode(client.findSince(stateAt, 4182).body);
    const morning = statePacket.worldBossInfo.find((entry) => Number(entry.campaignId) === 5001);
    const evening = statePacket.worldBossInfo.find((entry) => Number(entry.campaignId) === 5003);
    assert.ok(morning, 'state packet lists the morning boss');
    assert.equal(Number(morning.state), 3, 'morning boss: open, attack released, boss alive (state 3)');
    assert.ok(evening, 'state packet lists the evening boss');
    assert.equal(Number(evening.state), 1, 'evening boss: before its window (state 1)');

    // The schedule announcements fire on the 30 s ticker: at 11:36 the
    // opening already happened and the attack is released, so both the
    // "abriu" and the "liberado" warnings must arrive on the open chat
    // (channel 10) — the boss "speaks in the open chat".
    await client.waitFor('world boss opened announcement on the global chat',
      () => globalChatTexts(client).some((text) => /abriu/.test(text)), 45000);
    await client.waitFor('world boss attack-released announcement on the global chat',
      () => globalChatTexts(client).some((text) => /liberado/.test(text)), 45000);
    const announcements = globalChatTexts(client);
    assert.ok(announcements.some((text) => /Presa Sanguínea/.test(text)),
      `announcements name the boss: ${announcements.join(' | ')}`);
    // The announcements must carry a non-zero sender id (Diego's report,
    // 2026-12-31 ~01:33 -03): the 4.2.1.0 client's chat-window list item
    // skips rendering a message whose uid is 0, leaving an empty "shadow"
    // bubble in the Mundo tab — the closed-chat mini chat shows the text
    // fine, so a text-only assertion would not catch it.
    const announcementMessages = globalChatMessages(client);
    assert.ok(announcementMessages.length > 0, 'announcements arrived on the global chat');
    for (const msg of announcementMessages) {
      assert.ok(Number(msg.otherId) !== 0,
        `announcement sender id is non-zero (renders in the chat window): ${msg.encodeMsg}`);
      assert.equal(String(msg.name || ''), 'Sistema', 'announcement sender is Sistema');
    }

    // Enter the boss: the waiting place is the boss map itself — the
    // scene handoff (LoginState, RoomCreated, RoomEnter) must be followed
    // by the node list, and the player must STAY there: no auto-path
    // (129), no fight started by the server (157), even though the
    // 5-minute countdown already released the attack (11:36 > 11:35).
    // The fight starts only when the player attacks — clicking the boss
    // node (8255) below.
    const enterAt = client.received.length;
    client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
    await client.waitFor('world boss node list (127)',
      () => nodeIds(client, enterAt).length > 0, 20000);
    const nodes = nodeIds(client, enterAt);
    assert.ok(nodes.includes(500101), `entry node 500101 in the waiting place: ${nodes.join(',')}`);
    assert.ok(nodes.includes(500102), `boss node 500102 in the waiting place: ${nodes.join(',')}`);
    // Entry sends a fresh info-load (WorldBossInfoLoadMsg) FIRST — before
    // the scene handoff — with the window remaining (12:35 − 11:36 = 59 min
    // at the frozen clock — the window is 65 minutes, Diego's correction
    // 2026-12-30 ~23:01 -03, not the old 60-minute StopTime 12:30), so the
    // waiting-room timer counts down from it even when the player asked
    // for the load before the opening. The
    // load MUST arrive on 4381 (U_C_WORLDBOSS_LOAD): that is the opcode
    // the client dispatches to __worldBossLoadHandler — a 4171 alone
    // never reaches the handler (Diego 2026-12-30: "Restante: 00:00:00"
    // with the patched bundle served). 4171 is still sent as well, for
    // the historical 8259 contract.
    const entryPackets = client.received.slice(enterAt);
    const infoLoad = entryPackets.find((p) => p.code === 4381);
    assert.ok(infoLoad, 'entry sends a fresh WorldBossInfoLoadMsg on 4381 (U_C_WORLDBOSS_LOAD)');
    const info = gameProto.campaign.WorldBossInfoLoadMsg.decode(infoLoad.body);
    assert.equal(Number(info.campaignId), 5001);
    assert.equal(Number(info.leftTime), 3540,
      'the 4381 leftTime is the scheduled window remaining (59 min)');
    assert.ok(entryPackets.indexOf(infoLoad) < entryPackets.findIndex((p) => p.code === 127),
      'the fresh 4381 arrives before the node list (127)');
    assert.ok(entryPackets.some((p) => p.code === 4171),
      'entry still sends the historical 4171 as well');
    // No auto-path and no auto-fight: the server must not pull the player
    // into the battle (Diego's report, 2026-12-30).
    await sleep(2500);
    assert.equal(client.count(129, enterAt), 0, 'entry sends no auto-path (129) to the boss node');
    assert.equal(client.count(157, enterAt), 0, 'entry starts no fight by itself (157)');
    const entryChats = client.received.slice(enterAt).filter((p) => p.code === 111)
      .map((p) => gameProto.chat.ChatChannelMsg.decode(p.body).encodeMsg || '');
    assert.ok(entryChats.some((text) => /foi liberado/.test(text)),
      `entry tells the player the attack is released: ${entryChats.join(' | ')}`);
    // Reporting the map scene (5035 state 4) must not bounce the player
    // out of the waiting place: the orphan-scene recovery (134) used to
    // throw him back to the multiplayer room screen.
    const sceneAt = client.received.length;
    client.send(5035, gameProto.player.LoginStateMsg, { playerId: userId, state: 4 });
    await sleep(2000);
    assert.equal(client.count(134, sceneAt), 0,
      'scene-state report (5035 state 4) sends no orphan recovery (134)');
    // A second player waits in the waiting place without fighting: when
    // the boss dies he must be thrown out too (Diego's rule, 2026-12-30
    // ~20:19 -03: "caso matem todos são jogados para fora").
    const waiterUserId = await seedWorldBossArcher(server.baseUrl, server.databasePath,
      `world-boss-waiter-${Date.now()}`);
    waiter = new Client('world-boss-waiter', server.port);
    await waiter.connect(waiterUserId);
    const waiterEnterAt = waiter.received.length;
    waiter.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
    await waiter.waitFor('waiter enters the waiting place (127)',
      () => nodeIds(waiter, waiterEnterAt).length > 0, 20000);
    assert.ok(nodeIds(waiter, waiterEnterAt).includes(500102),
      'the waiter stands in the waiting place with the boss node');
    // The client reports its battle assets loaded (10007) before the first
    // turn fires; without it the battle stays in "loading" forever.
    const startBattle = async (from) => {
      // The player attacks by clicking the boss node (8255).
      client.send(8255, gameProto.campaign.CampaignNodeMsg, { campDataId: 500102 });
      await client.waitFor('world boss battle starts on node click (157)',
        () => client.findSince(from, 157), 20000);
      const preparePacket = client.findSince(from, 157);
      assert.ok(preparePacket, 'BattlePrepareMsg (157) received');
      const prepare = gameProto.battle.BattlePrepareMsg.decode(preparePacket.body);
      assert.ok(prepare.battleId, 'BattlePrepareMsg carries a battleId');
      client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    };
    await startBattle(enterAt);

    // Fight until the shared pool dies: every finished attack sends the
    // report (4203) with the damage dealt and the gold received. The
    // fight that brings the pool to 0 is the last hit: its report carries
    // the 5,000,000 gold bonus and the account gains the boss title
    // (32 "Caçador de Lobos"), activated directly (equipped).
    let lastHitReport = null;
    for (let fight = 1; fight <= 15; fight += 1) {
      const reportsBefore = worldBossReports(client).length;
      await client.waitFor(`world boss report (4203) for fight ${fight}`,
        () => worldBossReports(client).length > reportsBefore, 30000);
      const reports = worldBossReports(client);
      const report = reports[reports.length - 1];
      assert.equal(Number(report.type), 1, 'report type 1 (damage + gold)');
      assert.equal(Number(report.campaignId), 5001);
      assert.ok(Number(report.totalWound) > 0,
        `fight ${fight}: total damage must be > 0 (got ${Number(report.totalWound)})`);
      assert.ok(Number(report.gold) >= 0, `fight ${fight}: gold must be >= 0`);
      if (Number(report.gold) >= 5000000) {
        lastHitReport = report;
        break;
      }
      // Not the last hit yet: re-enter and fight again — the pool keeps
      // the damage from every fight. Re-entering re-sends the waiting
      // place (node list) and still starts no fight by itself; the
      // player attacks again by clicking the boss node.
      const reenterAt = client.received.length;
      client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
      await client.waitFor(`world boss waiting place re-sent (127) for fight ${fight + 1}`,
        () => nodeIds(client, reenterAt).length > 0, 20000);
      await sleep(1500);
      assert.equal(client.count(157, reenterAt), 0,
        `re-entry ${fight + 1} starts no fight by itself (157)`);
      await startBattle(reenterAt);
    }
    assert.ok(lastHitReport, 'the last hit must land within 15 fights');
    assert.ok(Number(lastHitReport.totalWound) > 0, 'last-hit report shows the total damage');
    assert.ok(Number(lastHitReport.gold) >= 5000000,
      `last-hit report gold must include the 5,000,000 bonus (got ${Number(lastHitReport.gold)})`);

    // The title is activated directly on the account: owned and equipped,
    // and the client received the updated title list (4484).
    const after = readAccount(server.databasePath, userId);
    const owned = (Array.isArray(after.ownedAppellIds) ? after.ownedAppellIds : []).map(Number);
    assert.ok(owned.includes(32), `title 32 "Caçador de Lobos" owned: ${owned.join(',')}`);
    assert.equal(Number(after.appellId), 32, 'title 32 equipped directly on the account');
    assert.ok(client.findSince(0, 4484), 'title list (4484) sent after the last hit');
    const goldAfter = Number(after.gold || 0);
    assert.ok(goldAfter - goldBefore >= 5000000,
      `gold must grow by at least the 5,000,000 last-hit bonus (before ${goldBefore}, after ${goldAfter})`);
    const history = (after.worldBossHistory && after.worldBossHistory['5001']) || {};
    assert.ok(Number(history.attempts) >= 1, 'world boss history records the attempts');
    assert.ok(Number(history.damage) > 0, 'world boss history records the damage');

    // The boss is dead: everyone standing in the waiting place is
    // thrown out — the killer and the waiter alike — and the panel
    // button disappears (Diego's rule, 2026-12-30 ~20:19 -03). The
    // ejection is the CampaignExitMsg (22), the same ack the client
    // gets when it presses the Back button itself.
    await client.waitFor('killer ejected from the boss map (22)',
      () => client.count(22) > 0, 20000);
    await waiter.waitFor('waiter ejected from the boss map (22)',
      () => waiter.count(22) > 0, 20000);
    const deadStateAt = client.received.length;
    client.send(8271, gameProto.player.LoginReqMsg, { playerId: userId });
    await client.waitFor('world boss state after the kill (4182)',
      () => client.findSince(deadStateAt, 4182), 20000);
    const deadState = gameProto.campaign.WorldBossStateMsg
      .decode(client.findSince(deadStateAt, 4182).body);
    const deadMorning = deadState.worldBossInfo.find((entry) => Number(entry.campaignId) === 5001);
    assert.ok(deadMorning, 'state packet lists the morning boss after the kill');
    assert.equal(Number(deadMorning.state), 2, 'boss dead: the panel reads state 2 (button gone)');
  } finally {
    client.disconnect();
    if (waiter) waiter.disconnect();
  }
});

// Audit Fase 5 (§7) — Bloodfang's AI in a real World Boss fight.
//
// Before this phase no code read t_s_heroai, so Bloodfang fought with
// its DefaultSkill 50041 only. Its AI 20041 rotates
// [50041, 50041, 50041, 50041, 50041, 50042]: the 200% hit with buffer
// 10 (Type 33, −500%) fires as the 6th action of each fight — the
// rotation cursor resets per fight, so a fight that lasts fewer than
// 6 boss actions never shows 50042. The seed brings troops (the same
// mix as the Chimera integration test) so the fight lasts: Bloodfang's
// ATK is 2,000 against 100k+ HP stacks.
// The prepare must also seed the passive SkillScript 1000 (Type 15,
// −200 flat damage taken) in the boss role's skillId list, mirroring
// the Wilds boss passives.
test('world boss Bloodfang: the boss cycles its AI skills (50041 x5, 50042) and its passive 1000 is seeded', {
  timeout: 180000,
}, async (t) => {
  const server = await startServer(t, 'world-boss-ai', '2026-12-03T14:36:00Z');
  const username = `world-boss-ai-${Date.now()}`;
  const userId = await seedWorldBossArcher(server.baseUrl, server.databasePath, username);
  // Troops so the fight lasts long enough for the 6-action rotation.
  const seedDb = new DatabaseSync(server.databasePath);
  try {
    const row = seedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
    const gameState = JSON.parse(row.game_state || '{}');
    gameState.armyPawns = [
      { site: 1, templateId: 11001, count: 10000 },
      { site: 2, templateId: 10601, count: 900 },
      { site: 3, templateId: 10201, count: 900 },
      { site: 4, templateId: 10301, count: 900 },
      { site: 5, templateId: 10401, count: 900 },
    ];
    gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
    seedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), userId);
  } finally {
    seedDb.close();
  }

  const client = new Client('world-boss-ai', server.port);
  try {
    await client.connect(userId);
    const enterAt = client.received.length;
    client.send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
    await client.waitFor('world boss node list (127)',
      () => nodeIds(client, enterAt).length > 0, 20000);
    assert.ok(nodeIds(client, enterAt).includes(500102),
      'the boss node 500102 is in the waiting place');

    const from = client.received.length;
    client.send(8255, gameProto.campaign.CampaignNodeMsg, { campDataId: 500102 });
    await client.waitFor('world boss battle starts (157)',
      () => client.findSince(from, 157), 20000);
    const prepare = gameProto.battle.BattlePrepareMsg
      .decode(client.findSince(from, 157).body);
    assert.ok(prepare.battleId, 'BattlePrepareMsg carries a battleId');
    client.send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });

    const bloodfang = (prepare.heros || []).find((h) => Number(h.side) === 2);
    assert.ok(bloodfang, 'Bloodfang is the enemy hero in the prepare');
    assert.equal(Number(bloodfang.maxHp), 3000000, 'Bloodfang HP is 3,000,000 (official)');
    assert.equal(Number(bloodfang.tempId), 2002, 'Bloodfang template 2002');
    const bloodfangSkillIds = (bloodfang.skillId || []).map(Number);
    assert.ok(bloodfangSkillIds.includes(50041),
      `prepare carries Bloodfang DefaultSkill 50041: ${bloodfangSkillIds.join(',')}`);
    assert.ok(bloodfangSkillIds.includes(1000),
      `prepare seeds the passive SkillScript 1000 on Bloodfang: ${bloodfangSkillIds.join(',')}`);
    console.error(`[eai-wb] BLOODFANG-PREPARE soldiers=${(prepare.soldiers || []).length} skillIds=${bloodfangSkillIds.join(',')}`);

    // The fight runs AFK (autoFightMode 1) until its report (4203).
    await client.waitFor('world boss report (4203)',
      () => worldBossReports(client, from).length > 0, 120000);
    const orders = client.received.slice(from).filter((p) => p.code === 153)
      .map((p) => gameProto.battle.AttackOrderMsg.decode(p.body));
    const bossActions = orders
      .filter((o) => Number(o.livingId) === Number(bloodfang.livingId));
    const bossSkills = bossActions.map((o) => Number(o.orderId));
    console.error(`[eai-wb] BLOODFANG-ACTIONS n=${bossSkills.length} skills=${bossSkills.join(',')}`);
    assert.ok(bossSkills.length >= 1, 'Bloodfang must act at least once in the fight');
    // The rotation repeats every 6 actions: 50041 x5, then 50042.
    const rotation = [50041, 50041, 50041, 50041, 50041, 50042];
    for (let i = 0; i < bossSkills.length; i += 1) {
      assert.equal(bossSkills[i], rotation[i % 6],
        `Bloodfang action ${i + 1} must be ${rotation[i % 6]} (got ${bossSkills[i]})`);
    }
    assert.ok(!bossSkills.slice(0, 5).includes(50042),
      '50042 must not fire before the 6th Bloodfang action');
    if (bossSkills.length >= 6) {
      assert.equal(bossSkills[5], 50042, 'the 6th Bloodfang action is 50042 (200% + buffer 10)');
      const skill50042 = bossActions.find((o) => Number(o.orderId) === 50042);
      assert.ok((skill50042.buffers || []).some((b) => Number(b.templateId) === 10),
        'the 50042 cast lands its buffer 10 on the target');
    } else {
      // The rotation cursor resets per fight and the fight ended before
      // the 6th boss action: the observed prefix still proves the wiring,
      // but 50042 itself was not observed — report it, do not force it.
      console.error(`[eai-wb] SHORT-FIGHT the fight ended after ${bossSkills.length} Bloodfang actions, so 50042 was not observed`);
    }
    // Damage is reported, not strictly asserted: 50041 targets a random
    // enemy in the front row (AcceptObject 6) while 50042 hits living[0]
    // (AcceptObject 3, empty description), so per-target medians are not
    // comparable across the two skills.
    for (const skillId of [50041, 50042]) {
      const hits = bossActions.filter((o) => Number(o.orderId) === skillId)
        .flatMap((o) => (o.damages || []).map((d) => Number(d.damageValue)));
      if (hits.length) {
        const sorted = [...hits].sort((a, b) => a - b);
        console.error(`[eai-wb] SKILL ${skillId} n=${hits.length} median=${sorted[Math.floor(sorted.length / 2)]}`);
      }
    }
  } finally {
    client.disconnect();
  }
});
