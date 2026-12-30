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
const { buildWildsGridResponse, WILDS_MAP_ID } = require('./wilds');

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

// Diego's report (29/12): he killed the [Monstro de Elite]Rei Lagarto
// Sangrento Nv. 30 (and the Nv. 160 Chimera boss) in the Wilds / Treasure
// Mine and received no item at all, and no world message announced the
// kill. This test replays that kill against the real server: the elite's
// release loot table (DropId 107230) must land in the bag, the gold must be
// credited, the world chat must announce the kill, the MapBoss panel must
// show the spent elite attempt, and the 4th kill of the day must pay
// nothing because the daily elite limit (3) is spent.
test('Wilds elite kill pays its release loot, announces the kill globally, and records the reward attempt', {
  timeout: 120000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'wilds-boss-rewards');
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
  const diagnostics = () => {
    if (!fs.existsSync(path.join(dataDir, 'game.sqlite'))) return output;
    let database;
    try {
      database = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
      const events = database.prepare('SELECT name, details_json FROM events ORDER BY id DESC LIMIT 8').all();
      return `${output}\nrecent events: ${JSON.stringify(events)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) {
      return `${output}\nrecent events unavailable: ${error.message}`;
    } finally {
      database?.close();
    }
  };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitForHealth(baseUrl, child);
    const registration = await registerAndLogin(baseUrl, 'wilds-boss-smoke');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();
    assert.ok(account.userId > 0);

    // The starter kit only applies to grade <= 10 characters, so seed the
    // troops explicitly: 900 Lancers, the same army a new character is
    // born with. Grade 30 matches the elite being hunted. The hero also
    // needs real gear to survive the elite: equip the same strengthened
    // (+80) pieces the live Dex wears — the strongest weapon and HP
    // artifact — seeded directly like the Worg test equips its fixture
    // gear. This only makes the fixture fight winnable; the reward wiring
    // under test does not depend on the gear.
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
    database.prepare('UPDATE accounts SET grade = 30, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();

    // Resolve a live spawn of the elite (row 501, Rei Lagarto Sangrento)
    // from the same deterministic placement the server uses.
    const mapRows = releaseTable('t_s_map').filter((row) => Number(row.Id) === WILDS_MAP_ID);
    const positionRows = releaseTable('t_s_mapphysicposition');
    const requestedGrids = Array.from({ length: 30 }, (_, x) =>
      Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
    const grid = buildWildsGridResponse({
      mapId: WILDS_MAP_ID,
      reqGrid: requestedGrids,
      grade: 30,
      mapRows,
      positionRows,
    });
    const eliteSpawn = grid.wildLand.find((entry) => Number(entry.templateId) === 501);
    assert.ok(eliteSpawn, 'the elite must have a live spawn on the Wilds map');
    assert.equal(Number(eliteSpawn.level), 30);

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

    const killElite = async (label) => {
      const beforeFight = received.length;
      send(5160, gameProto.worldmap.MapPhysicAttackMsg, {
        mapId: WILDS_MAP_ID,
        posX: Number(eliteSpawn.posX),
        posY: Number(eliteSpawn.posY),
        nodeId: Number(eliteSpawn.id),
        sonNodeId: 0,
        op: 0,
      });
      await waitForPackets(received, (packets) => packets.slice(beforeFight)
        .some((packet) => packet.code === 157), child, `${label} battle load`, 30000);
      const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
      const activeBattle = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
      send(10007, gameProto.battle.LoadOverMsg, { battleId: activeBattle.battleId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId
      )), child, `${label} battle result`, 60000);
      const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId);
      return {
        report: gameProto.battle.BattleReportMsg.decode(reportPacket.body),
        packets: received.slice(beforeFight),
      };
    };

    // First kill: the elite's release loot must arrive.
    const firstKill = await killElite('first elite kill');
    assert.equal(Number(firstKill.report.battleResult), 1, 'the AFK hero must win the elite fight');
    const firstItems = new Map((firstKill.report.baseItem || [])
      .map((item) => [Number(item.templateId), Number(item.count)]));
    assert.equal(firstItems.get(2131057), 3,
      'BattleReport must list the 3x Pedra Misteriosa from DropId 107230');
    assert.equal(Number(firstKill.report.goldBonus), 40000,
      'BattleReport must list the 40.000 gold from DropId 107230');
    assert.deepEqual(packetErrors, [], 'protocol packets decode cleanly');

    const announcement = firstKill.packets
      .filter((packet) => packet.code === 83)
      .map((packet) => gameProto.chat.ChatChannelMsg.decode(packet.body))
      .find((message) => Number(message.channel) === 10
        && String(message.encodeMsg || '').includes('Rei Lagarto Sangrento'));
    assert.ok(announcement,
      'the elite kill must be announced on the world channel (10) to every connected player');
    assert.match(String(announcement.encodeMsg), /wilds-boss-smoke/,
      'the announcement names the player who landed the kill');
    assert.match(String(announcement.encodeMsg), /\[Monstro de Elite\] Rei Lagarto Sangrento Nv\. 30/,
      'the announcement names the elite with its client nameplate');

    let checkDb = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    let afterFirst = readGameState(checkDb, account.userId);
    assert.ok(countItem(afterFirst, 2131057) >= 3,
      'the 3x Pedra Misteriosa must be in the bag after the kill');
    assert.ok(Math.max(0, Number(afterFirst.gold) || 0) >= initialGold + 40000,
      'the 40.000 gold must be credited after the kill');
    assert.equal(Number(afterFirst.wildsBossRewardAttempts?.elite) || 0, 1,
      'one daily elite reward attempt is spent');
    checkDb.close();

    // The MapBoss panel ("Mina de Tesouro") must now show the spent elite
    // attempt: count2 = 1 (elite), count1/count3 still 0.
    const beforeBossInfo = received.length;
    send(9525, gameProto.army.MapBossQuestMsg, { mapId: WILDS_MAP_ID });
    await waitForPackets(received, (packets) => packets.slice(beforeBossInfo)
      .some((packet) => packet.code === 4938), child, 'MapBoss info after the kill');
    const bossInfo = gameProto.army.MapBossMsg.decode(
      received.slice(beforeBossInfo).find((packet) => packet.code === 4938).body,
    );
    assert.equal(Number(bossInfo.count2), 1, 'panel shows 1 elite reward used');
    assert.equal(Number(bossInfo.count1), 0, 'panel shows 0 boss rewards used');
    assert.equal(Number(bossInfo.count3), 0, 'panel shows 0 common rewards used');

    // Second and third kills the same day still pay (elite limit is 3);
    // the fourth must pay nothing.
    for (let kill = 2; kill <= 3; kill += 1) {
      const again = await killElite(`elite kill ${kill}`);
      assert.equal(Number(again.report.battleResult), 1, `elite kill ${kill} must also be won`);
      assert.ok(Number(again.report.goldBonus) > 0, `elite kill ${kill} still pays within the daily limit`);
    }
    const fourthKill = await killElite('fourth elite kill');
    assert.equal(Number(fourthKill.report.battleResult), 1, 'the fourth elite kill must also be won');
    assert.deepEqual((fourthKill.report.baseItem || []).map((item) => Number(item.templateId)), [],
      'the 4th elite kill of the day pays no items: the daily elite limit (3) is spent');
    assert.equal(Number(fourthKill.report.goldBonus), 0,
      'the 4th elite kill of the day pays no gold');
    const fourthAnnouncement = fourthKill.packets
      .filter((packet) => packet.code === 83)
      .map((packet) => gameProto.chat.ChatChannelMsg.decode(packet.body))
      .find((message) => Number(message.channel) === 10
        && String(message.encodeMsg || '').includes('Rei Lagarto Sangrento'));
    assert.equal(fourthAnnouncement, undefined,
      'an unrewarded kill is not announced on the world channel');

    checkDb = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const afterFourth = readGameState(checkDb, account.userId);
    assert.equal(Number(afterFourth.wildsBossRewardAttempts?.elite) || 0, 3,
      'the elite attempts stop at the daily limit of 3');
    assert.equal(countItem(afterFourth, 2131057), countItem(afterFirst, 2131057) + 6,
      'only the three rewarded kills added Pedra Misteriosa (3 each)');
    checkDb.close();
    assert.deepEqual(packetErrors, [], 'protocol packets decode cleanly');
  } finally {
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
      console.warn(`Wilds boss test temp cleanup failed: ${error.message}`);
    }
  }
});
