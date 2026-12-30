'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAndLogin } = require('./test-auth');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { buildWildsGridResponse, WILDS_MAP_ID, worldGridKey } = require('./wilds');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;

const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const CONFIG_DIR = path.resolve(__dirname, '..', 'res', 'release', 'config');

function releaseTable(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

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
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('isolated Wilds server exited before health check');
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('isolated Wilds server did not become healthy');
}

async function waitForPackets(packets, predicate, child, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received codes ${packets.map((p) => p.code).join(',')}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function openTestDatabase(databasePath) {
  const database = new DatabaseSync(databasePath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

function readGameState(database, userId) {
  const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId);
  return JSON.parse(row.game_state || '{}');
}

function countItem(gameState, templateId) {
  return (Array.isArray(gameState.inventory) ? gameState.inventory : [])
    .filter((item) => Number(item.templateId) === templateId)
    .reduce((sum, item) => sum + Math.max(0, Number(item.count) || 0), 0);
}

// Shared harness: spawn an isolated server with deterministic placement
// (Math.random = () => 0), register a fixture hero, seed grade/gear/troops,
// log in over the game socket and enable AFK auto-fight.
async function startFixtureServer(t, label, grade) {
  const tempRoot = createTestWorkspace(t, label);
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const deterministicRandomPath = path.join(tempRoot, 'deterministic-random.cjs');
  fs.writeFileSync(deterministicRandomPath, 'Math.random = () => 0;\n');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const child = spawn(process.execPath, ['--require', deterministicRandomPath, path.join(__dirname, 'index.js')], {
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
      WARTUNE_TUTORIAL_BATTLE_RESULT_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_FIRST_TURN_DELAY_MS: '5',
      WARTUNE_WILDS_BATTLE_TURN_DELAY_MS: '5',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  const stop = async () => {
    if (child.exitCode !== null && child.exitCode !== 0) {
      console.error(`[boss-passives] isolated server exited code=${child.exitCode}:\n${output.slice(-4000)}`);
    }
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try { socket.close(); } catch {}
    }
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([childExited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await childExited;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      console.warn(`Boss passives test temp cleanup failed: ${error.message}`);
    }
  };

  await waitForHealth(baseUrl, child);
  const registration = await registerAndLogin(baseUrl, `${label}-smoke`);
  assert.equal(registration.status, 200);
  const { account } = await registration.json();
  assert.ok(account.userId > 0);

  // Seed the fixture hero: the starter kit only applies to grade <= 10
  // characters, so troops and gear are seeded explicitly — 900 Lancers
  // plus the same strengthened (+80) pieces the live Dex wears. This only
  // makes the fixture fight winnable; the passives under test do not
  // depend on the gear.
  const database = openTestDatabase(path.join(dataDir, 'game.sqlite'));
  const gameState = readGameState(database, account.userId);
  const initialGold = Math.max(0, Number(gameState.gold) || 0);
  gameState.weary = 200;
  gameState.tutorialCompletedAt = Date.now();
  gameState.starterKitGranted = true;
  gameState.armyPawns = [{ site: 0, templateId: 10101, count: 900 }];
  gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
  const equipped = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const nextItemId = equipped.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  for (const [index, templateId] of [2019101, 1180010, 2019106].entries()) {
    equipped.push({
      id: nextItemId + index,
      templateId,
      count: 1,
      bagType: 4,
      objectId: account.userId,
      pos: 100 + index,
      strengthenGrade: 80,
      bind: true,
    });
  }
  gameState.inventory = equipped;
  database.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
    .run(grade, JSON.stringify(gameState), account.userId);
  database.close();

  const mapRows = releaseTable('t_s_map').filter((row) => Number(row.Id) === WILDS_MAP_ID);
  const positionRows = releaseTable('t_s_mapphysicposition');
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const grid = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade,
    mapRows,
    positionRows,
  });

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
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
    } catch (error) {
      packetErrors.push(error);
    }
  });
  let clientTxKey = DEFAULT_KEY.slice();
  const clientId = 37;
  const send = (code, proto, payload) => {
    socket.send(encodeGamePacket(code, clientId, Buffer.from(proto.encode(payload).finish()), clientTxKey));
  };
  send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
  clientTxKey = DEFAULT_KEY.slice();
  await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
    child, 'gateway login');

  // Enable AFK auto-fight (code 8232), the same button the bundled
  // client offers: the hero then acts on its own turns.
  send(8232, gameProto.battle.AttackModeMsg, { mode: 1 });
  await new Promise((resolve) => setTimeout(resolve, 100));

  const attackWilds = async (spawn, label) => {
    const beforeFight = received.length;
    send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: WILDS_MAP_ID,
      posX: Number(spawn.posX),
      posY: Number(spawn.posY),
      nodeId: Number(spawn.id),
      sonNodeId: 0,
      op: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeFight)
      .some((packet) => packet.code === 157), child, `${label} battle load`, 30000);
    const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
    const prepare = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
    send(10007, gameProto.battle.LoadOverMsg, { battleId: prepare.battleId });
    await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
      packet.code === 4103
      && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === prepare.battleId
    )), child, `${label} battle result`, 60000);
    const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
      && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === prepare.battleId);
    return {
      prepare,
      report: gameProto.battle.BattleReportMsg.decode(reportPacket.body),
      packets: received.slice(beforeFight),
    };
  };

  return {
    child, dataDir, account, grid, received, packetErrors, send, stop,
    initialGold, attackWilds,
    waitForPackets: (predicate, label, timeoutMs) => waitForPackets(received, predicate, child, label, timeoutMs),
  };
}

// Diego's report (30/12, with the original-Wartune print): the Wilds boss
// Súcubo Incandescente Scarlett shows TWO passive icons on her HP bar
// (Fire RES up / Water RES down); the Eternal Chimera shows none. The
// Chimera's passive lives in its hero template's SkillScript
// ([23030631]: Wind RES +100% / Fire RES -100%, buffers 23030631/23030632),
// but the enemy-hero builder never read SkillScript, and even seeded,
// AttackTypes 44-49 were excluded from battlePassiveSkillEffects — so the
// passives were dropped before the BattlePrepareMsg. This test replays a
// Chimera fight against the real server: the boss role in the prepare
// packet must carry both resistance buffers with curTurn 99 (the permanent
// sentinel the client lists on the HP bar), exactly like the original.
test('Wilds boss passives appear on the boss HP bar: the Chimera carries its Wind/Fire resistance auras', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'boss-passives-chimera', 160);
  try {
    const chimeraSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 419);
    assert.ok(chimeraSpawn, 'the Chimera must have a live spawn on the Wilds map');
    assert.equal(Number(chimeraSpawn.level), 160);

    const fight = await fixture.attackWilds(chimeraSpawn, 'chimera fight');
    // The fixture hero is not expected to win against a 72M-HP boss with
    // 1.8M ATK — the assertion is about the prepare packet, which arrives
    // at battle start, before any hit lands.
    const bossRole = (fight.prepare.heros || [])
      .filter((entry) => Number(entry.side) === 2)
      .find((entry) => Number(entry.maxHp) === 72_000_000);
    assert.ok(bossRole, 'the Chimera hero role must be in the BattlePrepareMsg');
    const buffers = (bossRole.buffers || []).map((buffer) => ({
      templateId: Number(buffer.templateId ?? buffer.bufferId),
      curTurn: Number(buffer.curTurn),
    }));
    const byTemplate = new Map(buffers.map((buffer) => [buffer.templateId, buffer]));
    assert.ok(byTemplate.has(23030631),
      `the Chimera must show Wind RES +100% (buffer 23030631); got ${JSON.stringify(buffers)}`);
    assert.ok(byTemplate.has(23030632),
      `the Chimera must show Fire RES -100% (buffer 23030632); got ${JSON.stringify(buffers)}`);
    assert.equal(byTemplate.get(23030631).curTurn, 99,
      'a permanent aura shows curTurn 99, the sentinel the client lists on the HP bar');
    assert.equal(byTemplate.get(23030632).curTurn, 99,
      'a permanent aura shows curTurn 99, the sentinel the client lists on the HP bar');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});

// The other three Wilds bosses carry the same kind of resistance aura as
// the Chimera, from their own SkillScript skills — and their descriptions
// were rotated one boss forward in the release data (see
// server/boss-passives-data.test.js: the buffers are right, the
// descriptions were wrong). Each fight below proves the boss role in the
// BattlePrepareMsg carries ITS OWN two buffers with curTurn 99, i.e. the
// aura the client lists on the HP bar and the fight folds into the
// boss's resistances is the buffer one, not the (old, wrong) description:
//   Borboleta 416 (grade 120, 48M HP): 23030601 Water +100% / 23030602 Electro -100%
//   Toby     417 (grade 120, 48M HP): 23030611 Electro +100% / 23030612 Wind -100%
//   Scarlett 418 (grade 160, 72M HP): 23030621 Fire +100% / 23030622 Water -100%
async function assertBossPassiveBuffers(t, label, spawnTemplateId, bossMaxHp, expectedBufferIds) {
  const fixture = await startFixtureServer(t, label, 160);
  try {
    const spawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === spawnTemplateId);
    assert.ok(spawn, `the ${label} boss must have a live spawn on the Wilds map`);
    const fight = await fixture.attackWilds(spawn, `${label} fight`);
    // The fixture hero is not expected to win against a 48M/72M-HP boss —
    // the assertion is about the prepare packet, which arrives at battle
    // start, before any hit lands.
    const bossRole = (fight.prepare.heros || [])
      .filter((entry) => Number(entry.side) === 2)
      .find((entry) => Number(entry.maxHp) === bossMaxHp);
    assert.ok(bossRole, `the ${label} hero role must be in the BattlePrepareMsg`);
    const buffers = (bossRole.buffers || []).map((buffer) => ({
      templateId: Number(buffer.templateId ?? buffer.bufferId),
      curTurn: Number(buffer.curTurn),
    }));
    const byTemplate = new Map(buffers.map((buffer) => [buffer.templateId, buffer]));
    for (const templateId of expectedBufferIds) {
      assert.ok(byTemplate.has(templateId),
        `the ${label} boss must show buffer ${templateId}; got ${JSON.stringify(buffers)}`);
      assert.equal(byTemplate.get(templateId).curTurn, 99,
        'a permanent aura shows curTurn 99, the sentinel the client lists on the HP bar');
    }
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
}

test('Wilds boss passives appear on the boss HP bar: Borboleta carries its Water/Electro resistance auras', {
  timeout: 120000,
}, async (t) => {
  await assertBossPassiveBuffers(t, 'boss-passives-borboleta', 416, 48_000_000, [23030601, 23030602]);
});

test('Wilds boss passives appear on the boss HP bar: Toby carries its Electro/Wind resistance auras', {
  timeout: 120000,
}, async (t) => {
  await assertBossPassiveBuffers(t, 'boss-passives-toby', 417, 48_000_000, [23030611, 23030612]);
});

test('Wilds boss passives appear on the boss HP bar: Scarlett carries its Fire/Water resistance auras', {
  timeout: 120000,
}, async (t) => {
  await assertBossPassiveBuffers(t, 'boss-passives-scarlett', 418, 72_000_000, [23030621, 23030622]);
});

// Diego's report (30/12): the Wilds boss must disappear when killed, only
// reappear when its respawn timer zeroes, and respawn at a random place —
// and the loot won must be visible, or the player cannot know what he got.
// Row 401 (Grade 40 boss, DropId 107340: 8x Pedra Misteriosa + 80.000
// gold + 4x Cristal Sombrio, guaranteed) is killable by a grade-40
// fixture hero, so the whole lifecycle is provable in one fight: the
// System chat gains a loot line, the boss vanishes from the map and the
// boss panel, and a second attack is rejected with the "already defeated,
// back in X minutes" message instead of the generic "no enemy here".
test('Wilds boss kill despawns the boss, lists the loot in System chat, and blocks re-attack until respawn', {
  timeout: 120000,
}, async (t) => {
  const fixture = await startFixtureServer(t, 'boss-lifecycle-kill', 40);
  try {
    const bossSpawn = fixture.grid.wildLand.find((entry) => Number(entry.templateId) === 401);
    assert.ok(bossSpawn, 'the row-401 boss must have a live spawn on the Wilds map');
    assert.equal(Number(bossSpawn.level), 40);

    const kill = await fixture.attackWilds(bossSpawn, 'row-401 boss kill');
    assert.equal(Number(kill.report.battleResult), 1, 'the fixture hero must win the row-401 boss fight');
    const killItems = new Map((kill.report.baseItem || [])
      .map((item) => [Number(item.templateId), Number(item.count)]));
    assert.equal(killItems.get(2131057), 8,
      'BattleReport must list the 8x Pedra Misteriosa from DropId 107340');
    assert.equal(Number(kill.report.goldBonus), 80000,
      'BattleReport must list the 80.000 gold from DropId 107340');

    // The loot must also appear in the System chat (channel 2), or the
    // player has no way to know what he received after the kill.
    const gainLine = kill.packets
      .filter((packet) => packet.code === 83)
      .map((packet) => gameProto.chat.ChatChannelMsg.decode(packet.body))
      .find((message) => Number(message.channel) === 2
        && String(message.encodeMsg || '').includes('Você derrotou'));
    assert.ok(gainLine,
      'a System chat line must announce the boss kill and its loot after the fight');
    assert.match(String(gainLine.encodeMsg), /Pedra Misteriosa/,
      'the System line lists the loot won (Pedra Misteriosa)');
    assert.match(String(gainLine.encodeMsg), /Ouro/,
      'the System line lists the gold won');

    const checkDb = openTestDatabase(path.join(fixture.dataDir, 'game.sqlite'));
    const afterKill = readGameState(checkDb, fixture.account.userId);
    assert.ok(countItem(afterKill, 2131057) >= 8,
      'the 8x Pedra Misteriosa must be in the bag after the kill');
    assert.ok(Math.max(0, Number(afterKill.gold) || 0) >= fixture.initialGold + 80000,
      'the 80.000 gold must be credited after the kill');
    assert.equal(Number(afterKill.wildsBossRewardAttempts?.boss) || 0, 1,
      'one daily boss reward attempt is spent');
    checkDb.close();

    // The boss must be gone from the map: a fresh grid request for its
    // cell must not list it anymore.
    const bossGrid = worldGridKey(Number(bossSpawn.posX), Number(bossSpawn.posY));
    const beforeGrid = fixture.received.length;
    fixture.send(8201, gameProto.army.PhysicUpdateReqMsg, {
      mapId: WILDS_MAP_ID,
      reqGrid: bossGrid,
    });
    await fixture.waitForPackets((packets) => packets.slice(beforeGrid)
      .some((packet) => packet.code === 4129), 'grid after the kill');
    const gridPacket = fixture.received.slice(beforeGrid).find((packet) => packet.code === 4129);
    const gridAfterKill = gameProto.army.PhysicListUpdateMsg.decode(gridPacket.body);
    assert.equal((gridAfterKill.wildLand || []).some((entry) => Number(entry.templateId) === 401), false,
      'the killed boss is gone from the map until its respawn timer zeroes');

    // The MapBoss panel must show the spent boss attempt (count1 = 1).
    const beforeBossInfo = fixture.received.length;
    fixture.send(9525, gameProto.army.MapBossQuestMsg, { mapId: WILDS_MAP_ID });
    await fixture.waitForPackets((packets) => packets.slice(beforeBossInfo)
      .some((packet) => packet.code === 4938), 'MapBoss info after the kill');
    const bossInfo = gameProto.army.MapBossMsg.decode(
      fixture.received.slice(beforeBossInfo).find((packet) => packet.code === 4938).body,
    );
    assert.equal(Number(bossInfo.count1), 1, 'panel shows 1 boss reward used');

    // A second attack on the same spot must be rejected with the
    // defeated-boss message (back in 30 minutes), not the generic
    // "no attackable enemy here".
    const beforeRetry = fixture.received.length;
    fixture.send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
      mapId: WILDS_MAP_ID,
      posX: Number(bossSpawn.posX),
      posY: Number(bossSpawn.posY),
      nodeId: Number(bossSpawn.id),
      sonNodeId: 0,
      op: 0,
    });
    await fixture.waitForPackets((packets) => packets.slice(beforeRetry)
      .some((packet) => packet.code === 111
        && String(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg || '')
          .includes('já foi derrotado')), 'defeated-boss rejection', 15000);
    const rejection = fixture.received.slice(beforeRetry)
      .filter((packet) => packet.code === 111)
      .map((packet) => gameProto.chat.ChatChannelMsg.decode(packet.body))
      .find((message) => String(message.encodeMsg || '').includes('já foi derrotado'));
    assert.ok(rejection, 're-attacking a dead boss must say it was already defeated');
    assert.match(String(rejection.encodeMsg), /30 minuto/,
      'the rejection says when the boss is back (30 minutes for row 401)');
    assert.equal(fixture.received.slice(beforeRetry).some((packet) => packet.code === 157), false,
      'no new battle starts for a defeated boss');
    assert.deepEqual(fixture.packetErrors, [], 'protocol packets decode cleanly');
  } finally {
    await fixture.stop();
  }
});
