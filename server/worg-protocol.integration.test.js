'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createTestWorkspace } = require('./test-support/test-workspace');
const { campaignEntryPosition } = require('./campaign-spawn');
const {
  WORG_CAMPAIGN_ID,
  WORG_MAP_ID,
  WORG_ENTRY_NODE_ID,
  WORG_MOB_NODE_IDS,
  WORG_CHEST_NODE_IDS,
  WORG_BOSS_NODE_ID,
  WORG_ENTRY_STAMINA_COST,
} = require('./worg-campaign');
const {
  BAYLON_CAMPAIGN_ID,
  BAYLON_FIRST_MAP_ID,
  BAYLON_SECOND_MAP_ID,
  BAYLON_ENTRY_STAMINA_COST,
} = require('./baylon-campaign');
const {
  TEMPLE_CAMPAIGN_ID,
  TEMPLE_FIRST_MAP_ID,
  TEMPLE_SECOND_MAP_ID,
  TEMPLE_ENTRY_STAMINA_COST,
} = require('./temple-campaign');
const {
  INNER_TEMPLE_CAMPAIGN_ID,
  INNER_TEMPLE_MAP_ID,
  INNER_TEMPLE_ENTRY_STAMINA_COST,
  INNER_TEMPLE_SILVER_CHEST_NODE_ID,
  INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
} = require('./inner-temple-campaign');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;

function loadReleaseTable(name) {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} release table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const PAWN_TEMPLATE_IDS = new Set(
  loadReleaseTable('t_s_pawntemplate').map((row) => Number(row.TemplateId)),
);
const RELEASE_MAPS = loadReleaseTable('t_s_map');
const RELEASE_CAMPAIGN_NODES = loadReleaseTable('t_s_campaigndata');

function expectedCampaignSpawn(mapId) {
  const map = RELEASE_MAPS.find((row) => Number(row.Id) === Number(mapId));
  assert.ok(map, `map ${mapId} is defined in the bundled map table`);
  const position = campaignEntryPosition(mapId, RELEASE_MAPS, RELEASE_CAMPAIGN_NODES);
  const x = Math.floor(Number(position.x) / 20);
  const y = Math.floor(Number(position.y) / 20);
  assert.ok(x >= 0 && x < Number(map.Width) / 20, `map ${mapId} spawn X is within map bounds`);
  assert.ok(y >= 0 && y < Number(map.Height) / 20, `map ${mapId} spawn Y is within map bounds`);
  return { x, y };
}

test('all bundled campaign map entry positions resolve in bounds', () => {
  const campaignMapIds = [...new Set(RELEASE_CAMPAIGN_NODES
    .map((row) => Number(row.CampaignId))
    .filter((mapId) => Number.isInteger(mapId)
      && RELEASE_MAPS.some((map) => Number(map.Id) === mapId)))];
  assert.ok(campaignMapIds.length >= 400, 'release data includes the complete campaign map set');
  assert.ok(campaignMapIds.includes(1401), 'Immortal Ruins is included in the spawn audit');
  assert.ok(campaignMapIds.includes(2071), 'The Void is included in the spawn audit');
  for (const mapId of campaignMapIds) expectedCampaignSpawn(mapId);
  for (const mapId of [8401, 8402]) {
    assert.deepEqual(campaignEntryPosition(mapId, RELEASE_MAPS, RELEASE_CAMPAIGN_NODES), {
      mapId,
      x: 205,
      y: 1401,
    }, `map ${mapId} invalid MasterType 40 coordinates fall back to a valid release node`);
  }
});

function assertCampaignSpawn(packets, mapId) {
  const roomPacket = packets.find((packet) => packet.code === 125
    && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === Number(mapId));
  const enterPacket = packets.find((packet) => packet.code === 21);
  assert.ok(roomPacket, `map ${mapId} room creation packet is present`);
  assert.ok(enterPacket, `map ${mapId} room entry packet is present`);
  const expected = expectedCampaignSpawn(mapId);
  const room = gameProto.room.RoomCreatedMsg.decode(roomPacket.body);
  const enter = gameProto.room.RoomEnterMsg.decode(enterPacket.body);
  for (const [player, source] of [
    [room.room.roomPlayer[0], 'RoomCreatedMsg'],
    [enter.player[0], 'RoomEnterMsg'],
  ]) {
    assert.equal(Number(player.curPosX), expected.x,
      `${source} map ${mapId} spawn X comes from its release entry node`);
    assert.equal(Number(player.curPosY), expected.y,
      `${source} map ${mapId} spawn Y comes from its release entry node`);
  }
}

function assertCampaignBossHeroes(battle, templateIds, label) {
  const heroIds = (battle.heros || []).map((hero) => Number(hero.heroId));
  assert.equal(new Set(heroIds).size, heroIds.length,
    `${label} encounter assigns a distinct battle ID to every hero`);
  for (const templateId of templateIds) {
    const boss = (battle.heros || []).find((hero) => (
      Number(hero.side) === 2 && Number(hero.tempId) === templateId
    ));
    assert.ok(boss, `${label} is present in the battle hero list`);
    assert.equal(Number(boss.type), 3, `${label} uses the bundled NPC boss renderer type`);
    assert.ok(String(boss.res || '').length > 0, `${label} supplies its configured animation resource`);
    assert.equal(Boolean(boss.isShow), false,
      `${label} remains rendered (the bundled client hides roles when isShow is true)`);
  }
}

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
  let lastError = 'server did not become healthy';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited early: ${getOutput()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
      lastError = `health endpoint returned ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${getOutput()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function openTestDatabase(databasePath) {
  const database = new DatabaseSync(databasePath);
  // The isolated server's online-reward checkpoint can briefly write while
  // this integration test seeds the next campaign band. Wait for that local
  // transaction instead of failing a valid protocol run on SQLITE_BUSY.
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

test('native mount initialization and Worg Lair packets use valid local protocol flows', {
  timeout: 90000,
}, async (t) => {
  // Keep the disposable test database in the workspace so restricted Windows
  // runners can remove it after the child server exits.
  const tempRoot = createTestWorkspace(t, 'worg-protocol');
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
      return `${output}\nrecent events: ${JSON.stringify(events)}\npacket errors: ${(packetErrors || []).map((error) => error.message).join('; ')}`;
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
  let initialGold = 0;

  try {
    const health = await waitForHealth(baseUrl, child, diagnostics);
    assert.deepEqual(health.runtime.tutorialBattleDelayMs, {
      firstTurn: 5,
      turn: 5,
      result: 5,
    });
    const guestResponse = await registerAndLogin(baseUrl, 'worg-smoke');
    assert.equal(guestResponse.status, 200);
    const { account } = await guestResponse.json();
    assert.ok(account.userId > 0);

    const database = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const accountRow = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const gameState = JSON.parse(accountRow.game_state || '{}');
    initialGold = Math.max(0, Number(gameState.gold) || 0);
    gameState.weary = 200;
    gameState.tutorialCompletedAt = Date.now();
    const starterInventory = Array.isArray(gameState.inventory)
      ? gameState.inventory.map((item) => ({ ...item })) : [];
    const occupiedBagSlots = new Set(starterInventory
      .filter((item) => (Number(item.bagType) || 1) === 1 && (Number(item.objectId) || 0) === 0)
      .map((item) => Number(item.pos)));
    const starterKeyPosition = Array.from({ length: 100 }, (_, index) => index)
      .find((position) => !occupiedBagSlots.has(position));
    assert.notEqual(starterKeyPosition, undefined, 'the disposable account has a free key slot');
    starterInventory.push({
      id: starterInventory.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1,
      templateId: 208005,
      count: 1,
      bagType: 1,
      objectId: 0,
      pos: starterKeyPosition,
      bind: true,
    });
    gameState.inventory = starterInventory;
    gameState.campaignPositions = {
      '1021': { x: 9999, y: 8888 },
      '1031': { x: 9999, y: 8888 },
      '1032': { x: 9999, y: 8888 },
      '1061': { x: 9999, y: 8888 },
      '1141': { x: 9999, y: 8888 },
      '1142': { x: 9999, y: 8888 },
      '10001': { x: 120, y: 140 },
    };
    gameState.campaignFogByMap = {
      '1021': { '8': 4 },
      [String(BAYLON_FIRST_MAP_ID)]: { '0': 6 },
      [String(BAYLON_SECOND_MAP_ID)]: { '0': 7 },
    };
    // The Worg campaign is a formation battle. Keep this recruited Lancer
    // group inside the isolated test fixture so the live account is untouched.
    gameState.armyPawns = [{ site: 0, templateId: 10101, count: 10 }];
    gameState.armyFightPositions = { heroPos: 3, pawnPos: 2 };
    gameState.inventory.push(...[2019101, 2019106].map((templateId, index) => ({
      id: 100 + index,
      templateId,
      count: 1,
      bagType: 4,
      objectId: account.userId,
      pos: 100 + index,
      strengthenGrade: 0,
      bind: true,
    })));
    database.prepare('UPDATE accounts SET grade = 5, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(gameState), account.userId);
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    const serverRxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const encrypted = Buffer.from(event.data);
        const packet = decryptPacket(encrypted, serverRxKey);
        assert.ok(packet.length >= 20, `short protocol packet (${packet.length} bytes)`);
        assert.equal(packet.readUInt16BE(0), 29099, 'protocol packet has the expected magic');
        assert.equal(packet.readUInt16BE(2), packet.length, 'protocol packet length matches');
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet), 'protocol checksum matches');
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
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = Buffer.from(proto.encode(payload).finish());
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };
    const winWorgNode = async (nodeId, label) => {
      const beforeFight = received.length;
      send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 157
      )) && packets.slice(beforeFight).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === nodeId
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 4),
      child, diagnostics, `${label} battle load`);
      const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
      const activeBattle = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
      if (Number(nodeId) === WORG_BOSS_NODE_ID) {
        const wulfgar = (activeBattle.heros || []).find((hero) => (
          Number(hero.side) === 2 && Number(hero.tempId) === 1011
        ));
        assert.ok(wulfgar, 'Wulfgar is represented in the hero list');
        assert.equal(Number(wulfgar.type), 3, 'Wulfgar uses the client NPC boss renderer');
        assert.equal(wulfgar.res, 'boss010B',
          'Wulfgar hero record includes the shipped animation resource path');
        assert.equal(Boolean(wulfgar.isShow), false,
          'Wulfgar remains rendered by the bundled client');
        assert.ok((activeBattle.soldierTemplated || []).every((templateId) => (
          PAWN_TEMPLATE_IDS.has(Number(templateId))
        )), 'the pawn preload list contains only shipped pawn templates');
        assert.equal((activeBattle.soldierTemplated || []).map(Number).includes(1011), false,
          'Wulfgar hero template is not misreported as a pawn template');
      }
      send(10007, gameProto.battle.LoadOverMsg, { battleId: activeBattle.battleId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId
      )), child, diagnostics, `${label} battle result`);
      const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId);
      const report = gameProto.battle.BattleReportMsg.decode(reportPacket.body);
      assert.equal(Number(report.battleResult), 1, `${label} is winnable by the local AFK battle loop`);
      assert.deepEqual(packetErrors, [], `${label} packets decode cleanly`);
      return received.slice(beforeFight);
    };
    const winBaylonNode = async (nodeId, label, expectedNextNodeId) => {
      const beforeFight = received.length;
      send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 157
      )) && packets.slice(beforeFight).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === nodeId
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 4),
      child, diagnostics, `${label} battle load`);
      const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
      const activeBattle = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
      assert.equal(Number(activeBattle.mapTempId), Number(
        nodeId < 114200 ? BAYLON_FIRST_MAP_ID : BAYLON_SECOND_MAP_ID,
      ));
      if (Number(nodeId) === 114206) {
        assertCampaignBossHeroes(activeBattle, [1023, 1022, 1021], 'Karda');
      }
      send(10007, gameProto.battle.LoadOverMsg, { battleId: activeBattle.battleId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId
      )) && (!expectedNextNodeId || packets.slice(beforeFight).some((packet) => packet.code === 129
        && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId)
          === expectedNextNodeId)), child, diagnostics, `${label} battle result and next path`);
      const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId);
      const report = gameProto.battle.BattleReportMsg.decode(reportPacket.body);
      assert.equal(Number(report.battleResult), 1, `${label} ends in victory`);
      assert.deepEqual(packetErrors, [], `${label} protocol packets decode cleanly`);
      return received.slice(beforeFight);
    };
    const winTempleNode = async (nodeId, label, expectedNextNodeId) => {
      const beforeFight = received.length;
      send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 157
      )) && packets.slice(beforeFight).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === nodeId
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 4),
      child, diagnostics, `${label} battle load`);
      const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
      const activeBattle = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
      assert.equal(Number(activeBattle.mapTempId), Number(
        nodeId < 103200 ? TEMPLE_FIRST_MAP_ID : TEMPLE_SECOND_MAP_ID,
      ));
      if (Number(nodeId) === 103205) assertCampaignBossHeroes(activeBattle, [1031], 'Pheora');
      send(10007, gameProto.battle.LoadOverMsg, { battleId: activeBattle.battleId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId
      )) && (!expectedNextNodeId || packets.slice(beforeFight).some((packet) => packet.code === 129
        && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId)
          === expectedNextNodeId)), child, diagnostics, `${label} battle result and next path`);
      const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId);
      const report = gameProto.battle.BattleReportMsg.decode(reportPacket.body);
      assert.equal(Number(report.battleResult), 1, `${label} ends in victory`);
      assert.deepEqual(packetErrors, [], `${label} protocol packets decode cleanly`);
      return received.slice(beforeFight);
    };
    const winInnerTempleNode = async (nodeId, label, expectedNextNodeId) => {
      const beforeFight = received.length;
      send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 157
      )) && packets.slice(beforeFight).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === nodeId
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 4),
      child, diagnostics, `${label} battle load`);
      const battlePacket = received.slice(beforeFight).find((packet) => packet.code === 157);
      const activeBattle = gameProto.battle.BattlePrepareMsg.decode(battlePacket.body);
      assert.equal(Number(activeBattle.mapTempId), INNER_TEMPLE_MAP_ID);
      if (Number(nodeId) === 106109) {
        assertCampaignBossHeroes(activeBattle, [1041], 'Divine Statue');
      }
      send(10007, gameProto.battle.LoadOverMsg, { battleId: activeBattle.battleId });
      await waitForPackets(received, (packets) => packets.slice(beforeFight).some((packet) => (
        packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId
      )) && (!expectedNextNodeId || packets.slice(beforeFight).some((packet) => packet.code === 129
        && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId)
          === expectedNextNodeId)), child, diagnostics, `${label} battle result and next path`);
      const reportPacket = received.slice(beforeFight).find((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === activeBattle.battleId);
      const report = gameProto.battle.BattleReportMsg.decode(reportPacket.body);
      assert.equal(Number(report.battleResult), 1, `${label} ends in victory`);
      assert.deepEqual(packetErrors, [], `${label} protocol packets decode cleanly`);
      return received.slice(beforeFight);
    };

    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    // The gateway request carries the next packet-key seed and resets the
    // client encoder to it after the login gateway response.
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((p) => p.code === 3), child, diagnostics, 'gateway player record');
    await waitForPackets(received, (packets) => packets.some((p) => p.code === 4151), child, diagnostics,
      'native campaign rank list');
    const initialCampaignRanks = gameProto.campaign.RankListRspMsg.decode(
      received.find((packet) => packet.code === 4151).body,
    );
    assert.deepEqual(initialCampaignRanks.rankInfo, [], 'new characters start with no cleared dungeons');

    const beforePostLoadRanks = received.length;
    send(8204, gameProto.mail.MailListReqMsg, { reqType: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforePostLoadRanks)
      .some((packet) => packet.code === 4131)
      && packets.slice(beforePostLoadRanks).some((packet) => packet.code === 4151),
    child, diagnostics, 'campaign ranks resent after client load initialization');
    const postLoadRanks = gameProto.campaign.RankListRspMsg.decode(
      received.slice(beforePostLoadRanks).find((packet) => packet.code === 4151).body,
    );
    assert.deepEqual(postLoadRanks.rankInfo, [], 'post-load sync keeps new characters uncleared');

    const beforeMountList = received.length;
    send(8530, gameProto.campaign.MountAvatarMsg, {});
    await waitForPackets(received, (packets) => packets.slice(beforeMountList)
      .some((packet) => packet.code === 4427), child, diagnostics, 'native mount list initialization');
    const mountList = gameProto.campaign.MountAvatarMsg.decode(
      received.slice(beforeMountList).find((packet) => packet.code === 4427).body,
    );
    assert.deepEqual(mountList.avatarInfo, [], 'no mount is fabricated for an account without mount state');
    assert.equal(Number(mountList.soulScore), 0);
    const mountStatsPacket = received.slice(beforeMountList).find((packet) => packet.code === 4426);
    assert.ok(mountStatsPacket, 'mount list initialization also supplies mount training stats');
    assert.equal(Number(gameProto.campaign.MountInfoMsg.decode(mountStatsPacket.body).mountTempId), 0);

    const beforeMountInfo = received.length;
    send(8567, gameProto.campaign.MountEditMsg, { param1: account.userId });
    await waitForPackets(received, (packets) => packets.slice(beforeMountInfo)
      .some((packet) => packet.code === 4459), child, diagnostics, 'mount-info inspection response');
    assert.equal(Number(gameProto.campaign.MountInfoMsg.decode(
      received.slice(beforeMountInfo).find((packet) => packet.code === 4459).body,
    ).mountTempId), 0);

    const beforeLockedTraining = received.length;
    send(8529, gameProto.campaign.MountEditMsg, { propertyType: 0, payType: 1, param1: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeLockedTraining).some((packet) => (
      packet.code === 111
      && gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg.includes('level 16')
    )), child, diagnostics, 'low-level mount training rejection');

    const beforeUnownedRefining = received.length;
    send(8802, gameProto.campaign.MountEditMsg, { param1: 1002, param2: 0 });
    await waitForPackets(received, (packets) => packets.slice(beforeUnownedRefining).some((packet) => (
      packet.code === 111
      && gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg.includes('Unlock this mount')
    )), child, diagnostics, 'unowned mount refinement rejection');

    for (const [mapId, expectedHeroes, expectedSoldiers] of [
      [1141, [], [2022]],
      [1142, [1021, 1022, 1023], [2021, 2022]],
    ]) {
      const beforeBaylonPreload = received.length;
      send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: mapId });
      await waitForPackets(received, (packets) => packets.slice(beforeBaylonPreload)
        .some((packet) => packet.code === 5038), child, diagnostics,
      `Baylon map ${mapId} battle asset preload`);
      const preload = gameProto.campaign.SystemArmyMsg.decode(
        received.slice(beforeBaylonPreload).find((packet) => packet.code === 5038).body,
      );
      assert.deepEqual(preload.heroTemplated.map(Number), expectedHeroes);
      assert.deepEqual(preload.soldierTemplated.map(Number), expectedSoldiers);
    }

    const beforeWorgEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => [6, 21, 112, 125, 127, 129].every((code) => (
      packets.slice(beforeWorgEntry).some((packet) => packet.code === code)
    )), child, diagnostics, 'Worg entry packet set');
    const worgEntryPackets = received.slice(beforeWorgEntry);
    assertCampaignSpawn(worgEntryPackets, WORG_MAP_ID);
    assert.deepEqual(packetErrors, []);

    const fogSnapshotPacket = worgEntryPackets.find((packet) => packet.code === 130);
    assert.ok(fogSnapshotPacket, 'Worg entry restores the persisted campaign fog matrix');
    const fogSnapshot = gameProto.campaign.CampaignFogMsg.decode(fogSnapshotPacket.body);
    assert.equal(Number(fogSnapshot.mapTempId), WORG_MAP_ID);
    assert.equal(Number(fogSnapshot.row), 24);
    assert.equal(Number(fogSnapshot.col), 19);
    assert.equal(fogSnapshot.forArray.length, 24);
    assert.equal(fogSnapshot.forArray[0][8], 4,
      'saved fog index 8 is restored to row 0, column 8');

    const statePacket = worgEntryPackets.find((packet) => packet.code === 6);
    assert.equal(gameProto.player.LoginStateMsg.decode(statePacket.body).state, 4);

    const roomPacket = worgEntryPackets.find((packet) => packet.code === 125);
    const room = gameProto.room.RoomCreatedMsg.decode(roomPacket.body);
    assert.equal(Number(room.room.campaignId), 1021);

    const enterPacket = worgEntryPackets.find((packet) => packet.code === 21);
    assert.equal(gameProto.room.RoomEnterMsg.decode(enterPacket.body).result, 1);

    const beforeFogUpdate = received.length;
    send(5126, gameProto.campaign.CampaignFogDataListReqMsg, {
      dataList: [
        { index: 2, fogByte: 1 },
        { index: 2, fogByte: 3 },
        { index: 455, fogByte: 5 },
        { index: 456, fogByte: 255 },
        { index: -1, fogByte: 255 },
        { index: 4, fogByte: 256 },
      ],
    });
    await waitForPackets(received, (packets) => packets.slice(beforeFogUpdate)
      .some((packet) => packet.code === 19), child, diagnostics, 'campaign fog update response');
    const firstFogUpdate = gameProto.campaign.CampaignFogUpdateMsg.decode(
      received.slice(beforeFogUpdate).find((packet) => packet.code === 19).body,
    );
    assert.deepEqual(firstFogUpdate.fogUpdate.map((entry) => ({
      index: Number(entry.index), fogByte: Number(entry.fogByte),
    })), [
      { index: 2, fogByte: 3 },
      { index: 455, fogByte: 5 },
    ], 'fog updates deduplicate cells, keep the greatest reveal level, and reject out-of-map bytes');

    const beforeFogMerge = received.length;
    send(5126, gameProto.campaign.CampaignFogDataListReqMsg, {
      dataList: [{ index: 2, fogByte: 1 }, { index: 4, fogByte: 2 }],
    });
    await waitForPackets(received, (packets) => packets.slice(beforeFogMerge)
      .some((packet) => packet.code === 19), child, diagnostics, 'campaign fog merge response');
    const mergedFogUpdate = gameProto.campaign.CampaignFogUpdateMsg.decode(
      received.slice(beforeFogMerge).find((packet) => packet.code === 19).body,
    );
    assert.deepEqual(mergedFogUpdate.fogUpdate.map((entry) => ({
      index: Number(entry.index), fogByte: Number(entry.fogByte),
    })), [
      { index: 2, fogByte: 3 },
      { index: 4, fogByte: 2 },
    ], 'a later lower reveal value does not hide previously explored fog');

    const fogStateDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const fogState = JSON.parse(fogStateDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    const fogEvents = fogStateDatabase.prepare(`SELECT name, details_json FROM events
      WHERE name = 'campaign-fog-updated' ORDER BY id`).all();
    fogStateDatabase.close();
    assert.deepEqual(fogState.campaignFogByMap[String(WORG_MAP_ID)], {
      2: 3, 4: 2, 8: 4, 455: 5,
    });
    assert.equal(fogEvents.length, 2);
    assert.ok(fogEvents.every((event) => Number(JSON.parse(event.details_json).mapId) === WORG_MAP_ID));

    const nodePacket = received.find((packet) => packet.code === 127);
    const nodes = gameProto.campaign.CampaignNodeListMsg.decode(nodePacket.body).node;
    const nodeIds = nodes.map((node) => Number(node.nodeId)).sort((a, b) => a - b);
    const expectedNodeIds = [WORG_ENTRY_NODE_ID, ...WORG_MOB_NODE_IDS, ...WORG_CHEST_NODE_IDS]
      .sort((a, b) => a - b);
    assert.deepEqual(nodeIds, expectedNodeIds, 'first attempt exposes its four mobs and chest, not the locked boss');

    const beforeAssetPreload = received.length;
    send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: 1021 });
    await waitForPackets(received, (packets) => packets.slice(beforeAssetPreload)
      .some((packet) => packet.code === 5038), child, diagnostics,
    'Worg battle asset template preload');
    const assetPreload = gameProto.campaign.SystemArmyMsg.decode(
      received.slice(beforeAssetPreload).find((packet) => packet.code === 5038).body,
    );
    assert.deepEqual(assetPreload.heroTemplated.map(Number), [1011]);
    assert.deepEqual(assetPreload.soldierTemplated.map(Number), [2011]);

    const chestNodeId = WORG_CHEST_NODE_IDS[0];
    const beforeChestOpen = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: chestNodeId });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeChestOpen);
      return replies.some((packet) => packet.code === 5033)
        && replies.some((packet) => packet.code === 126)
        && replies.some((packet) => packet.code === 83)
        && replies.some((packet) => packet.code === 109)
        && replies.some((packet) => packet.code === 128
          && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === chestNodeId)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'Worg chest open, reward, and removal updates');
    const chestPackets = received.slice(beforeChestOpen);
    const firstPrompt = gameProto.campaign.CampaignConfirmMsg.decode(
      chestPackets.find((packet) => packet.code === 5033).body,
    );
    assert.equal(Number(firstPrompt.mapId), 1021);
    assert.equal(Number(firstPrompt.nodeId), chestNodeId);
    assert.equal(Number(firstPrompt.itemTempId), -100, 'the prompt uses the client Gold currency item');
    assert.ok([10000, 20000, 30000, 40000, 50000].includes(Number(firstPrompt.itemCount)),
      'the reward amount comes from the shipped Bronze Chest drop rows');
    assert.equal(Number(firstPrompt.type), 16,
      'the bundled client auto-confirms type 16 without opening a popup');

    const rewardToast = gameProto.campaign.CampaignNotifyMsg.decode(
      chestPackets.find((packet) => packet.code === 126).body,
    );
    assert.equal(Number(rewardToast.id), 2, 'id 2 opens the bundled centered system tip');
    assert.equal(rewardToast.scene, '', 'the toast is accepted in the current campaign scene');
    assert.equal(Number(rewardToast.mapId), 1021);
    assert.equal(rewardToast.body,
      `Baú de Tesouro de Bronze: +${Number(firstPrompt.itemCount).toLocaleString('pt-BR')} Ouro`);

    // The same gain is also logged in the System chat tab (code 83,
    // channel 2) so it stays visible after the 1-second toast fades.
    const gainChat = gameProto.chat.ChatChannelMsg.decode(
      chestPackets.find((packet) => packet.code === 83).body,
    );
    assert.equal(Number(gainChat.channel), 2, 'the gain line goes to the System chat channel');
    assert.equal(gainChat.name, 'System');
    assert.equal(gainChat.encodeMsg, rewardToast.body);

    const chestClaimPackets = chestPackets;
    const chestNodeUpdate = gameProto.campaign.CampaignNodeUpdateMsg.decode(
      chestClaimPackets.find((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === chestNodeId).body,
    );
    assert.equal(Number(chestNodeUpdate.nodeState), 8, 'the claimed chest disappears from the map');
    const postClaimNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      chestClaimPackets.find((packet) => packet.code === 127).body,
    ).node;
    assert.equal(postClaimNodes.some((node) => Number(node.nodeId) === chestNodeId), false,
      'the chest is omitted from the refreshed node list');
    const yieldedGold = gameProto.castle.CastleYieldMsg.decode(
      chestClaimPackets.find((packet) => packet.code === 109).body,
    );
    assert.equal(Number(yieldedGold.goldTotalCount), initialGold + Number(firstPrompt.itemCount));
    const chestNextTarget = gameProto.campaign.CampaignNodeSuccMsg.decode(
      chestClaimPackets.find((packet) => packet.code === 129).body,
    );
    assert.equal(Number(chestNextTarget.nodeId), WORG_MOB_NODE_IDS[0],
      'claiming the optional chest returns Auto-Path to the first uncleared Worg');

    const chestClaimDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const chestClaimState = JSON.parse(chestClaimDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(Number(chestClaimState.gold), initialGold + Number(firstPrompt.itemCount));
    assert.equal(chestClaimState.worgLair.activeRun.chestClaimed, true);
    assert.equal(Number(chestClaimState.worgLair.activeRun.pendingChestGold), 0);
    chestClaimDatabase.close();

    const beforeDuplicateChestClaim = received.length;
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 1021,
      paraInt2: chestNodeId,
      paraBool1: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const duplicateChestPackets = received.slice(beforeDuplicateChestClaim);
    assert.equal(duplicateChestPackets.some((packet) => packet.code === 109), false,
      'duplicate confirm packets cannot pay the chest twice');
    assert.equal(duplicateChestPackets.some((packet) => packet.code === 126), false,
      'duplicate confirm packets cannot show a second reward toast');

    const beforeDuplicateChestArrival = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: chestNodeId });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(received.slice(beforeDuplicateChestArrival).some((packet) => packet.code === 109), false,
      'arriving at a claimed chest cannot pay it twice');
    assert.equal(received.slice(beforeDuplicateChestArrival).some((packet) => packet.code === 126), false,
      'arriving at a claimed chest cannot show a second reward toast');

    const targetPacket = received.find((packet) => packet.code === 129);
    assert.equal(gameProto.campaign.CampaignNodeSuccMsg.decode(targetPacket.body).nodeId,
      WORG_MOB_NODE_IDS[0]);

    const beforeBattle = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: WORG_MOB_NODE_IDS[0] });
    await waitForPackets(received, (packets) => packets.slice(beforeBattle).some((p) => p.code === 128)
      && packets.slice(beforeBattle).some((p) => p.code === 157),
    child, diagnostics, 'first Worg battle');
    const fightingNode = gameProto.campaign.CampaignNodeUpdateMsg.decode(
      received.slice(beforeBattle).find((packet) => packet.code === 128).body,
    );
    assert.equal(fightingNode.nodeId, WORG_MOB_NODE_IDS[0]);
    assert.equal(fightingNode.nodeState, 4, 'the first mob receives the native fighting marker');
    const battle = gameProto.battle.BattlePrepareMsg.decode(
      received.slice(beforeBattle).find((packet) => packet.code === 157).body,
    );
    assert.equal(battle.mapTempId, 1021);
    assert.ok((battle.soldiers || []).some((soldier) => Number(soldier.side) === 2),
      'the first Worg encounter includes an enemy soldier');
    const lancers = (battle.soldiers || []).filter((soldier) => Number(soldier.side) === 1
      && Number(soldier.tempId) === 10101);
    assert.equal(lancers.length, 2, 'the 10 assigned Lancers mirror into two squads');
    // The 10 Lancers mirror into two squads of 5, so each one applies the
    // released conversion with its own count (323 × 5 ÷ 200 = 8).
    assert.ok(lancers.every((lancer) => Number(lancer.maxHp) === 8),
      'each Lancer squad HP applies the released conversion (323 × 5 ÷ 200)');
    // Frontal formation (heroPos 3, pawnPos 2): the troops take the front
    // column's outer slots (top 2, bottom 8) and the hero takes the back
    // column middle (6) — the panel's Frontal layout, not the old top/bottom
    // edge. No troop stands on the hero's side.
    assert.deepEqual(lancers.map((lancer) => Number(lancer.pos)).sort((a, b) => a - b),
      [2, 8], 'the Frontal troops stand in the front column, top and bottom');
    const battleHero = (battle.heros || []).find((hero) => Number(hero.side) === 1
      && Number(hero.userId) === Number(account.userId));
    assert.ok(battleHero, 'the player hero stays in the battle payload');
    assert.equal(Number(battleHero.pos), 6, 'the hero stands in the back column middle behind the front troops');

    const beforeBattleResult = received.length;
    // With AFK off, the server must wait at the hero turn for a manual skill
    // order instead of auto-attacking while the UI merely shows a toggle.
    send(10020, gameProto.battle.AttackModeMsg, {
      battleId: battle.battleId,
      armyId: account.userId,
      serverName: 'Local Realm',
      mode: 0,
    });
    send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
    await waitForPackets(received, (packets) => packets.slice(beforeBattleResult).some((packet) => (
      packet.code === 156
    )), child, diagnostics, 'Worg battle start before the first hero action');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const waitingDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const waitingEvents = waitingDatabase.prepare(
      "SELECT name, details_json FROM events WHERE name IN ('tutorial-battle-awaiting-player-action', 'tutorial-battle-action')",
    ).all().map((event) => ({ name: event.name, ...JSON.parse(event.details_json) }))
      .filter((event) => event.battleId === battle.battleId);
    assert.equal(waitingEvents.some((event) => event.name === 'tutorial-battle-awaiting-player-action'), true,
      'AFK off waits for the player at the hero turn');
    assert.equal(waitingEvents.some((event) => event.name === 'tutorial-battle-action'
      && event.attacker === 'hero'), false,
    'AFK off does not produce a server auto skill cast');
    waitingDatabase.close();

    // Turning the native button on sends B_SET_ATUO_ATTACK (10020). It should
    // resume automatically from the waiting hero turn.
    send(10020, gameProto.battle.AttackModeMsg, {
      battleId: battle.battleId,
      armyId: account.userId,
      serverName: 'Local Realm',
      mode: 1,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeBattleResult).some((packet) => (
      packet.code === 4103
      && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === battle.battleId
    )) && packets.slice(beforeBattleResult).some((packet) => packet.code === 129
      && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId)
        === WORG_MOB_NODE_IDS[1]),
    child, diagnostics, 'first Worg victory and next Auto-Path target');
    assert.deepEqual(packetErrors, []);

    const resultPackets = received.slice(beforeBattleResult);
    const resultIndex = resultPackets.findIndex((packet) => packet.code === 4103);
    const report = gameProto.battle.BattleReportMsg.decode(resultPackets[resultIndex].body);
    assert.equal(Number(report.battleResult), 1, 'the local Worg battle ends in victory');
    assert.equal(Number(report.gpBonus), 35, 'the result uses the shipped Worg HeroGP reward');
    assert.deepEqual((report.baseItem || []).map((drop) => [Number(drop.templateId), Number(drop.count)]), [
      [2040101, 1], [2040102, 1], [2170001, 1], [2127001, 1],
    ], 'BattleReportMsg carries the successful drops rolled from this Worg node’s release table');
    assert.ok(report.signId, 'the drop chest is tied to a server-issued claim id');

    const beforeInvalidLootClaim = received.length;
    send(5129, gameProto.campaign.CampaignReqMsg, {
      paraString1: report.signId,
      paraInt1: 999999999,
      paraInt2: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeInvalidLootClaim)
      .some((packet) => packet.code === 4268), child, diagnostics, 'invalid battle-loot selection reset');
    const invalidLootReset = gameProto.battle.BattleReportMsg.decode(
      received.slice(beforeInvalidLootClaim).find((packet) => packet.code === 4268).body,
    );
    assert.deepEqual((invalidLootReset.baseItem || []).map((drop) => Number(drop.templateId)),
      [2040101, 2040102, 2170001, 2127001],
    'an invalid template cannot claim loot and the native reset restores the chest contents');

    const beforePartialLootClaim = received.length;
    send(5129, gameProto.campaign.CampaignReqMsg, {
      paraString1: report.signId,
      paraInt1: 2040101,
      paraInt2: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforePartialLootClaim)
      .some((packet) => packet.code === 115), child, diagnostics, 'partial battle-loot claim');
    const partialLootStateDb = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const partialLootState = JSON.parse(partialLootStateDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(partialLootState.inventory.filter((item) => Number(item.templateId) === 2040101)
      .reduce((sum, item) => sum + Number(item.count), 0), 1,
    'the selected release item is granted to the live player bag');
    partialLootStateDb.close();

    const beforeRemainingLootClaim = received.length;
    send(5129, gameProto.campaign.CampaignReqMsg, {
      paraString1: report.signId,
      paraInt1: 0,
      paraInt2: 0,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeRemainingLootClaim)
      .some((packet) => packet.code === 115), child, diagnostics, 'claim remaining battle loot');
    const remainingLootStateDb = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const remainingLootState = JSON.parse(remainingLootStateDb
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    for (const templateId of [2040101, 2040102, 2170001, 2127001]) {
      assert.equal(remainingLootState.inventory
        .filter((item) => Number(item.templateId) === templateId)
        .reduce((sum, item) => sum + Number(item.count), 0), 1,
      `battle drop ${templateId} is granted once`);
    }
    remainingLootStateDb.close();
    const beforeDuplicateLootClaim = received.length;
    send(5129, gameProto.campaign.CampaignReqMsg, {
      paraString1: report.signId,
      paraInt1: 0,
      paraInt2: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(received.slice(beforeDuplicateLootClaim).some((packet) => packet.code === 115), false,
      'a replayed chest claim cannot duplicate campaign loot');
    const clearedNode = resultPackets.find((packet) => packet.code === 128
      && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId)
        === WORG_MOB_NODE_IDS[0]);
    assert.ok(clearedNode);
    assert.equal(gameProto.campaign.CampaignNodeUpdateMsg.decode(clearedNode.body).nodeState, 8,
      'the defeated Worg is removed from the map');
    const nextTarget = resultPackets.find((packet) => packet.code === 129);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(nextTarget.body).nodeId),
      WORG_MOB_NODE_IDS[1]);

    const updatedDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const updatedRow = updatedDatabase.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const saved = JSON.parse(updatedRow.game_state);
    assert.equal(saved.weary, 200 - WORG_ENTRY_STAMINA_COST);
    assert.equal(saved.worgLair.attempts, 1);
    assert.equal(saved.worgLair.activeRun.status, 'active');
    assert.deepEqual(saved.worgLair.activeRun.clearedNodeIds, [WORG_MOB_NODE_IDS[0]]);
    assert.equal(Number(saved.gp), 35, 'the battle XP is persisted with the account');
    assert.equal(saved.autoFightMode, 1, 'the AFK button enables auto skill casting for the account');
    const battleEvents = updatedDatabase.prepare(
      "SELECT name, details_json FROM events WHERE name IN ('battle-auto-mode-changed', 'tutorial-battle-action') ORDER BY id",
    ).all().map((event) => ({ name: event.name, ...JSON.parse(event.details_json) }));
    assert.ok(battleEvents.some((event) => event.name === 'battle-auto-mode-changed'
      && event.battleId === battle.battleId && event.enabled === true),
    'the battle service accepts the client AFK activation packet');
    assert.ok(battleEvents.some((event) => event.name === 'tutorial-battle-action'
      && event.battleId === battle.battleId && event.attacker === 'hero' && event.autoFight === true),
    'the enabled AFK mode drives a hero skill action in combat');
    updatedDatabase.close();

    // After a battle the bundled client persists its preference on code 8232.
    send(8232, gameProto.battle.AttackModeMsg, { mode: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const autoModeDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const autoModeState = JSON.parse(autoModeDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(autoModeState.autoFightMode, 0, 'the post-battle AFK preference can be disabled');
    autoModeDatabase.close();

    // Re-entering after a browser refresh is a fresh campaign attempt even if
    // the previous WebSocket was not able to send an explicit room-exit packet.
    const beforeRefreshEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeRefreshEntry);
      return replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'fresh Worg run after refresh');
    const refreshPackets = received.slice(beforeRefreshEntry);
    const refreshedNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      refreshPackets.find((packet) => packet.code === 127).body,
    ).node;
    assert.deepEqual(refreshedNodes.map((node) => Number(node.nodeId)).sort((a, b) => a - b),
      expectedNodeIds, 'refresh restores defeated mobs and the already-claimed chest');
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      refreshPackets.find((packet) => packet.code === 129).body,
    ).nodeId), WORG_MOB_NODE_IDS[0], 'refresh auto-paths to the first enemy again');
    const refreshDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const refreshedState = JSON.parse(refreshDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(refreshedState.worgLair.attempts, 2);
    assert.equal(refreshedState.worgLair.activeRun.status, 'active');
    assert.deepEqual(refreshedState.worgLair.activeRun.clearedNodeIds, []);
    assert.equal(refreshedState.worgLair.activeRun.chestClaimed, false);
    assert.equal(refreshedState.weary, 200 - (2 * WORG_ENTRY_STAMINA_COST));
    assert.notDeepEqual(refreshedState.campaignPositions['1021'], { x: 9999, y: 8888 },
      'a fresh attempt discards the old Worg map position');
    refreshDatabase.close();

    const beforeExit = received.length;
    send(5025, gameProto.room.RoomExitMsg, { msg: '' });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeExit);
      return replies.some((packet) => packet.code === 15);
    }, child, diagnostics, 'native campaign Back acknowledgement');
    const exitReplies = received.slice(beforeExit);
    const exitReply = gameProto.room.RoomExitRspMsg.decode(
      exitReplies.find((packet) => packet.code === 15).body,
    );
    assert.equal(Number(exitReply.playerId), Number(account.userId));
    assert.equal(exitReplies.some((packet) => packet.code === 5025), false,
      'the client listens on legacy response code 15, not its request code 5025');
    assert.equal(exitReplies.some((packet) => packet.code === 5120), false,
      'do not echo the request code or send a second scene-exit packet');
    assert.equal(exitReplies.some((packet) => packet.code === 6), false,
      'do not force an in-room login-state transition after the native room exit');

    const afterExitDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const exitedState = JSON.parse(afterExitDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(exitedState.worgLair.activeRun.status, 'abandoned');
    assert.deepEqual(exitedState.worgLair.activeRun.clearedNodeIds, []);
    assert.equal(exitedState.campaignPositions['1021'], undefined,
      'campaign exit clears the saved Worg position so the next entry starts at the entrance');
    assert.deepEqual(exitedState.campaignPositions['10001'], { x: 120, y: 140 },
      'exiting Worg Lair leaves positions for other maps alone');
    afterExitDatabase.close();

    const beforeReentry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeReentry);
      return replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'fresh Worg campaign re-entry');
    const reentryPackets = received.slice(beforeReentry);
    assertCampaignSpawn(reentryPackets, WORG_MAP_ID);
    const reentryNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      reentryPackets.find((packet) => packet.code === 127).body,
    ).node;
    assert.deepEqual(reentryNodes.map((node) => Number(node.nodeId)).sort((a, b) => a - b),
      expectedNodeIds, 'the next entry shows the first-run nodes again');
    const reentryRoom = gameProto.room.RoomCreatedMsg.decode(
      reentryPackets.find((packet) => packet.code === 125).body,
    ).room;
    const reentryPlayer = reentryRoom.roomPlayer[0];
    const entrance = reentryNodes.find((node) => Number(node.nodeId) === WORG_ENTRY_NODE_ID);
    assert.equal(Number(reentryPlayer.curPosX), Math.floor(Number(entrance.fixX) / 20));
    assert.equal(Number(reentryPlayer.curPosY), Math.floor(Number(entrance.fixY) / 20));
    const reentryDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const restartedState = JSON.parse(reentryDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(restartedState.worgLair.attempts, 3);
    assert.equal(restartedState.worgLair.activeRun.status, 'active');
    assert.deepEqual(restartedState.worgLair.activeRun.clearedNodeIds, []);
    assert.equal(restartedState.weary, 200 - (3 * WORG_ENTRY_STAMINA_COST));
    reentryDatabase.close();

    const beforeCampaignExit = received.length;
    send(5120, gameProto.room.RoomExitMsg, { msg: '' });
    await waitForPackets(received, (packets) => packets.slice(beforeCampaignExit)
      .some((packet) => packet.code === 22), child, diagnostics,
    'native campaign scene-exit acknowledgement');
    const campaignExitReplies = received.slice(beforeCampaignExit);
    const campaignExit = gameProto.campaign.CampaignExitMsg.decode(
      campaignExitReplies.find((packet) => packet.code === 22).body,
    );
    assert.equal(Number(campaignExit.result), 1);
    assert.equal(Number(campaignExit.playerId), Number(account.userId));
    assert.equal(campaignExitReplies.some((packet) => packet.code === 5120), false,
      'campaign scene exit also responds on the paired legacy code 22');

    // Exercise the whole local Worg sequence on the disposable account: the
    // first run clears four mobs, and a later run unlocks Wulfgar after those
    // same four mobs are defeated again.
    send(8232, gameProto.battle.AttackModeMsg, { mode: 1 });
    const enterFirstClearRun = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => packets.slice(enterFirstClearRun).some((packet) => (
      packet.code === 125
    )) && packets.slice(enterFirstClearRun).some((packet) => packet.code === 127),
    child, diagnostics, 'Worg first-clear run entry');
    const firstClearEntryNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      received.slice(enterFirstClearRun).find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.equal(firstClearEntryNodes.includes(WORG_BOSS_NODE_ID), false);
    let firstClearPackets = [];
    for (const [index, nodeId] of WORG_MOB_NODE_IDS.entries()) {
      const fightPackets = await winWorgNode(nodeId, `first-clear Worg ${index + 1}`);
      if (index === WORG_MOB_NODE_IDS.length - 1) firstClearPackets = fightPackets;
    }
    const firstClearRankPacket = firstClearPackets.find((packet) => packet.code === 4151);
    assert.ok(firstClearRankPacket, 'Worg completion sends the updated campaign rank list');
    assert.ok(gameProto.campaign.RankListRspMsg.decode(firstClearRankPacket.body).rankInfo.some(
      (entry) => Number(entry.campaignId) === WORG_CAMPAIGN_ID,
    ), 'the native rank list marks Worg Lair as cleared');
    const firstClearDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const firstClearState = JSON.parse(firstClearDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(firstClearState.worgLair.firstClear, true);
    assert.equal(firstClearState.worgLair.activeRun.status, 'first-clear');
    assert.deepEqual(firstClearState.worgLair.activeRun.clearedNodeIds, WORG_MOB_NODE_IDS);
    assert.ok(firstClearState.completedCampaignIds.includes(WORG_CAMPAIGN_ID));
    firstClearDatabase.close();

    const leaveFirstClearRun = received.length;
    send(5025, gameProto.room.RoomExitMsg, { msg: '' });
    await waitForPackets(received, (packets) => packets.slice(leaveFirstClearRun)
      .some((packet) => packet.code === 15), child, diagnostics, 'exit after first Worg clear');
    const enterBossRun = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => packets.slice(enterBossRun).some((packet) => (
      packet.code === 125
    )) && packets.slice(enterBossRun).some((packet) => packet.code === 127),
    child, diagnostics, 'Worg boss run entry');
    const bossRunEntryNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      received.slice(enterBossRun).find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.equal(bossRunEntryNodes.includes(WORG_BOSS_NODE_ID), false,
      'Wulfgar stays locked until the second run clears all four Worg groups');
    for (const [index, nodeId] of WORG_MOB_NODE_IDS.entries()) {
      const fightPackets = await winWorgNode(nodeId, `boss-run Worg ${index + 1}`);
      if (index === WORG_MOB_NODE_IDS.length - 1) {
        const unlockedNodes = fightPackets.filter((packet) => packet.code === 127)
          .flatMap((packet) => gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node)
          .map((node) => Number(node.nodeId));
        assert.equal(unlockedNodes.includes(WORG_BOSS_NODE_ID), true,
          'the client receives the newly unlocked Wulfgar node');
        const bossTarget = fightPackets.filter((packet) => packet.code === 129)
          .map((packet) => Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId))
          .at(-1);
        assert.equal(bossTarget, WORG_BOSS_NODE_ID,
          'Auto-Path selects Wulfgar after the fourth Worg victory');
      }
    }
    const firstBossFight = received.length;
    await winWorgNode(WORG_BOSS_NODE_ID, 'Wulfgar boss');
    await waitForPackets(received, (packets) => packets.slice(firstBossFight)
      .some((packet) => packet.code === 137), child, diagnostics,
    'Wulfgar reward report');
    assert.ok(received.slice(firstBossFight).some((packet) => packet.code === 137),
      'Wulfgar victory opens the native campaign reward report');
    const beforeRewardRestore = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { user: true });
    await waitForPackets(received, (packets) => packets.slice(beforeRewardRestore).some((packet) => (
      packet.code === 6
      && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2
    )), child, diagnostics, 'initial login state before pending reward restore');
    assert.equal(received.slice(beforeRewardRestore).some((packet) => packet.code === 137), false,
      'pending reward is deferred until the client finishes its first loading stage');
    const beforeFinalLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { quest: true });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeFinalLoad);
      return replies.some((packet) => packet.code === 6
        && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 4)
        && replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 21)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 137);
    }, child, diagnostics, 'restore pending Worg reward after client reload');
    assert.deepEqual(packetErrors, [], 'reloaded Worg reward scene packets decode cleanly');
    const preClaimDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const preClaimState = JSON.parse(preClaimDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    const preClaimItemCounts = new Map((preClaimState.inventory || []).map((item) => [
      Number(item.templateId),
      (preClaimState.inventory || [])
        .filter((candidate) => Number(candidate.templateId) === Number(item.templateId))
        .reduce((total, candidate) => total + Number(candidate.count), 0),
    ]));
    preClaimDatabase.close();
    const beforeCardPick = received.length;
    send(5122, gameProto.campaign.CampaignReqMsg, {
      paraInt1: account.userId,
      paraBool1: true,
      paraInt2: 2,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeCardPick).some((packet) => (
      packet.code === 26
      && Number(gameProto.campaign.CampaignTakeCardsMsg.decode(packet.body).index) === 2
    )), child, diagnostics, 'Worg reward card reveal');
    const firstCardReply = gameProto.campaign.CampaignTakeCardsMsg.decode(
      received.slice(beforeCardPick).find((packet) => packet.code === 26).body,
    );
    assert.equal(Number(firstCardReply.playerId), Number(account.userId));
    assert.equal(Number(firstCardReply.index), 2);
    assert.ok([208005, 2040105].includes(Number(firstCardReply.templateId)),
      'Worg card rewards come from the shipped campaign item pool');
    assert.equal(Number(firstCardReply.count), 1);
    assert.equal(Boolean(firstCardReply.bind), true);
    const cardClaimDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const cardClaimState = JSON.parse(cardClaimDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.deepEqual(cardClaimState.worgCampaignCardClaim, {
      attempt: cardClaimState.worgLair.activeRun.attempt,
      index: 2,
      itemId: Number(firstCardReply.templateId),
      count: 1,
      isBind: true,
      claimedAt: cardClaimState.worgCampaignCardClaim.claimedAt,
    });
    const rewardItemCount = cardClaimState.inventory
      .filter((item) => Number(item.templateId) === Number(firstCardReply.templateId))
      .reduce((total, item) => total + Number(item.count), 0);
    assert.equal(rewardItemCount,
      (preClaimItemCounts.get(Number(firstCardReply.templateId)) || 0) + 1,
      'the selected campaign item is granted once to the bag');
    cardClaimDatabase.close();

    const beforeDuplicateCardPick = received.length;
    send(5122, gameProto.campaign.CampaignReqMsg, {
      paraInt1: account.userId,
      paraBool1: true,
      paraInt2: 2,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeDuplicateCardPick)
      .some((packet) => packet.code === 26), child, diagnostics,
    'idempotent duplicate Worg card reveal');
    const duplicateCardDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const duplicateCardState = JSON.parse(duplicateCardDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(duplicateCardState.inventory
      .filter((item) => Number(item.templateId) === Number(firstCardReply.templateId))
      .reduce((total, item) => total + Number(item.count), 0),
    (preClaimItemCounts.get(Number(firstCardReply.templateId)) || 0) + 1,
    'retrying the same card returns the reveal without duplicating its reward');
    duplicateCardDatabase.close();
    const beforeClaimedRewardRestore = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { user: true });
    await waitForPackets(received, (packets) => packets.slice(beforeClaimedRewardRestore).some((packet) => (
      packet.code === 6
      && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2
    )), child, diagnostics, 'initial login state before restoring a claimed reward');
    const beforeClaimedFinalLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { quest: true });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeClaimedFinalLoad);
      return replies.some((packet) => packet.code === 137);
    }, child, diagnostics, 'restore the Worg reward report after a client reload');
    assert.equal(received.slice(beforeClaimedFinalLoad).some((packet) => packet.code === 26), false,
      'restoring a claimed report does not auto-select or close the client reward screen');
    const beforeRestoredCardPick = received.length;
    send(5122, gameProto.campaign.CampaignReqMsg, {
      paraInt1: account.userId,
      paraBool1: false,
      paraInt2: 2,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeRestoredCardPick).some((packet) => (
      packet.code === 26
      && Number(gameProto.campaign.CampaignTakeCardsMsg.decode(packet.body).index) === 2
    )), child, diagnostics, 'reveal the previously selected Worg card after a client reload');
    const bossDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const bossState = JSON.parse(bossDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.equal(bossState.worgLair.bossDefeated, true);
    assert.equal(bossState.worgLair.activeRun.status, 'boss-defeated');
    assert.ok(Number(bossState.gp) > Number(saved.gp), 'Worg victories persist EXP to SQLite');
    bossDatabase.close();

    const firstFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(firstFinish)
      .some((packet) => packet.code === 134), child, diagnostics,
    'return to the city after the first Wulfgar victory');

    const enterWorgReplay = received.length;
    const beforeReplayDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const beforeReplayState = JSON.parse(beforeReplayDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    const beforeReplayGp = Number(beforeReplayState.gp) || 0;
    beforeReplayDatabase.close();
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: WORG_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => packets.slice(enterWorgReplay)
      .some((packet) => packet.code === 125)
      && packets.slice(enterWorgReplay).some((packet) => packet.code === 127),
    child, diagnostics, 're-enter Worg after clearing Wulfgar');
    const replayEntryNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      received.slice(enterWorgReplay).find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.equal(replayEntryNodes.includes(WORG_BOSS_NODE_ID), false,
      'Wulfgar waits until this replay clears its four groups');
    for (const [index, nodeId] of WORG_MOB_NODE_IDS.entries()) {
      const fightPackets = await winWorgNode(nodeId, `Worg replay ${index + 1}`);
      if (index === WORG_MOB_NODE_IDS.length - 1) {
        const replayNodes = fightPackets.filter((packet) => packet.code === 127)
          .flatMap((packet) => gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node)
          .map((node) => Number(node.nodeId));
        assert.equal(replayNodes.includes(WORG_BOSS_NODE_ID), true,
          'Wulfgar respawns after the four groups on every cleared-dungeon replay');
        const replayTarget = fightPackets.filter((packet) => packet.code === 129)
          .map((packet) => Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId))
          .at(-1);
        assert.equal(replayTarget, WORG_BOSS_NODE_ID,
          'replay Auto-Path selects Wulfgar despite the account-level first defeat');
      }
    }
    const replayBossFight = received.length;
    await winWorgNode(WORG_BOSS_NODE_ID, 'Wulfgar replay');
    await waitForPackets(received, (packets) => packets.slice(replayBossFight)
      .some((packet) => packet.code === 137), child, diagnostics,
    'Wulfgar replay reward report');
    assert.ok(received.slice(replayBossFight).some((packet) => packet.code === 137),
      'the replay boss victory opens a fresh reward report');
    const replayFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(replayFinish)
      .some((packet) => packet.code === 134), child, diagnostics,
    'return to the city after replaying Wulfgar');
    const replayRewardDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const replayRewardState = JSON.parse(replayRewardDatabase
      .prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(account.userId).game_state);
    assert.ok(Number(replayRewardState.gp) > beforeReplayGp,
      'repeating the dungeon grants the run’s battle EXP again');
    replayRewardDatabase.close();

    // Continue on the same isolated account through Baylon Plains to verify
    // that the campaign hand-off uses the native map, battle, portal and finish
    // packets rather than only passing the pure state-machine tests.
    const baylonSetupDatabase = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const baylonSetupRow = baylonSetupDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId);
    const baylonSetupState = JSON.parse(baylonSetupRow.game_state || '{}');
    baylonSetupState.weary = 200;
    baylonSetupState.tutorialCompletedAt = Date.now();
    baylonSetupDatabase.prepare('UPDATE accounts SET grade = 9, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(baylonSetupState), account.userId);
    baylonSetupDatabase.close();

    const beforeBaylonEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: BAYLON_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeBaylonEntry);
      return replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 21)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'Baylon first-map entry');
    const baylonEntryPackets = received.slice(beforeBaylonEntry);
    assertCampaignSpawn(baylonEntryPackets, BAYLON_FIRST_MAP_ID);
    const baylonEntryRoom = gameProto.room.RoomCreatedMsg.decode(
      baylonEntryPackets.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(baylonEntryRoom.room.campaignId), BAYLON_FIRST_MAP_ID);
    const baylonFirstFog = gameProto.campaign.CampaignFogMsg.decode(
      baylonEntryPackets.find((packet) => packet.code === 130).body,
    );
    assert.equal(Number(baylonFirstFog.mapTempId), BAYLON_FIRST_MAP_ID);
    assert.equal(Number(baylonFirstFog.forArray[0][0]), 6,
      'the specialized Baylon entry restores the fog stored for its map');
    assert.equal(Number(baylonEntryRoom.campignId), BAYLON_CAMPAIGN_ID);
    const baylonFirstMapNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      baylonEntryPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.deepEqual(baylonFirstMapNodes.sort((a, b) => a - b),
      [114101, 114102, 114104, 114105, 114106]);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      baylonEntryPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 114102);
    const baylonEntryDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const baylonEntryState = JSON.parse(baylonEntryDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(baylonEntryState.weary, 200 - BAYLON_ENTRY_STAMINA_COST);
    assert.equal(baylonEntryState.baylonPlains.activeRun.mapId, BAYLON_FIRST_MAP_ID);
    baylonEntryDatabase.close();

    const beforeBaylonFog = received.length;
    send(5126, gameProto.campaign.CampaignFogDataListReqMsg, {
      dataList: [{ index: 0, fogByte: 1 }, { index: 1, fogByte: 3 }],
    });
    await waitForPackets(received, (packets) => packets.slice(beforeBaylonFog)
      .some((packet) => packet.code === 19), child, diagnostics, 'Baylon map fog update');
    const baylonFogUpdate = gameProto.campaign.CampaignFogUpdateMsg.decode(
      received.slice(beforeBaylonFog).find((packet) => packet.code === 19).body,
    );
    assert.deepEqual(baylonFogUpdate.fogUpdate.map((entry) => ({
      index: Number(entry.index), fogByte: Number(entry.fogByte),
    })), [{ index: 0, fogByte: 6 }, { index: 1, fogByte: 3 }],
    'Baylon reveals merge monotonically with their own map snapshot');
    const baylonFogDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const baylonFogState = JSON.parse(baylonFogDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    baylonFogDb.close();
    assert.deepEqual(baylonFogState.campaignFogByMap[String(BAYLON_FIRST_MAP_ID)], {
      0: 6, 1: 3,
    });
    assert.deepEqual(baylonFogState.campaignFogByMap[String(WORG_MAP_ID)], {
      2: 3, 4: 2, 8: 4, 455: 5,
    }, 'updating Baylon does not change Worg fog');

    await winBaylonNode(114102, 'Baylon first Tauren group', 114104);
    const beforeSecondTauren = received.length;
    await winBaylonNode(114104, 'Baylon second Tauren group', 114106);
    const taurensStateDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const taurensState = JSON.parse(taurensStateDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.deepEqual(taurensState.baylonPlains.activeRun.clearedNodeIds, [114102, 114104]);
    taurensStateDatabase.close();
    assert.ok(received.slice(beforeSecondTauren).some((packet) => packet.code === 129
      && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId) === 114106),
    'clearing the route Taurens auto-paths to the unlocked portal');

    const beforeBaylonPortal = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 114106 });
    await waitForPackets(received, (packets) => packets.slice(beforeBaylonPortal)
      .some((packet) => packet.code === 125)
      && packets.slice(beforeBaylonPortal).some((packet) => packet.code === 21)
      && packets.slice(beforeBaylonPortal).some((packet) => packet.code === 127)
      && packets.slice(beforeBaylonPortal).some((packet) => packet.code === 129),
    child, diagnostics, 'Baylon portal transition to the second map');
    const baylonSecondMapPackets = received.slice(beforeBaylonPortal);
    assertCampaignSpawn(baylonSecondMapPackets, BAYLON_SECOND_MAP_ID);
    const baylonSecondFog = gameProto.campaign.CampaignFogMsg.decode(
      baylonSecondMapPackets.find((packet) => packet.code === 130).body,
    );
    assert.equal(Number(baylonSecondFog.mapTempId), BAYLON_SECOND_MAP_ID);
    assert.equal(Number(baylonSecondFog.forArray[0][0]), 7,
      'the portal transition loads the second map’s independent fog state');
    const baylonSecondRoom = gameProto.room.RoomCreatedMsg.decode(
      baylonSecondMapPackets.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(baylonSecondRoom.room.campaignId), BAYLON_SECOND_MAP_ID);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      baylonSecondMapPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 114202);
    const baylonSecondNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      baylonSecondMapPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.deepEqual(baylonSecondNodes.sort((a, b) => a - b), [114201, 114202, 114203, 114206]);

    await winBaylonNode(114202, 'Baylon second-map Tauren group', 114206);
    const beforeKarda = received.length;
    await winBaylonNode(114206, 'Baylon Karda boss', null);
    // A completed campaign emits its native report and waits for the client
    // finish request before returning to the city.
    await waitForPackets(received, (packets) => packets.slice(beforeKarda)
      .some((packet) => packet.code === 137), child, diagnostics, 'Baylon campaign report');
    const baylonReport = gameProto.campaign.CampaignReportMsg.decode(
      received.slice(beforeKarda).find((packet) => packet.code === 137).body,
    );
    assert.equal(Number(baylonReport.failedCount), 0);
    const completedDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const completedState = JSON.parse(completedDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(completedState.baylonPlains.completed, true);
    assert.ok(completedState.completedCampaignIds.includes(BAYLON_CAMPAIGN_ID));
    assert.equal(completedState.baylonPlains.activeRun.status, 'completed');
    completedDatabase.close();

    const beforeBaylonFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeBaylonFinish)
      .some((packet) => packet.code === 134)
      && packets.slice(beforeBaylonFinish).some((packet) => packet.code === 6
        && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2),
    child, diagnostics, 'native Baylon finish and city return');
    const finishPacket = gameProto.campaign.CampaignFinishReqMsg.decode(
      received.slice(beforeBaylonFinish).find((packet) => packet.code === 134).body,
    );
    assert.deepEqual(finishPacket.userId.map(Number), [Number(account.userId)]);

    for (const [mapId, expectedHeroes, expectedSoldiers] of [
      [TEMPLE_FIRST_MAP_ID, [], [2031, 2032, 2033]],
      [TEMPLE_SECOND_MAP_ID, [1031], [2031, 2032, 2033]],
    ]) {
      const beforeTemplePreload = received.length;
      send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: mapId });
      await waitForPackets(received, (packets) => packets.slice(beforeTemplePreload)
        .some((packet) => packet.code === 5038), child, diagnostics,
      `Temple map ${mapId} battle asset preload`);
      const preload = gameProto.campaign.SystemArmyMsg.decode(
        received.slice(beforeTemplePreload).find((packet) => packet.code === 5038).body,
      );
      assert.deepEqual(preload.heroTemplated.map(Number), expectedHeroes);
      assert.deepEqual(preload.soldierTemplated.map(Number), expectedSoldiers);
    }

    const templeSetupDatabase = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const templeSetupRow = templeSetupDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId);
    const templeSetupState = JSON.parse(templeSetupRow.game_state || '{}');
    templeSetupState.weary = 200;
    templeSetupDatabase.prepare('UPDATE accounts SET grade = 11, game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(templeSetupState), account.userId);
    templeSetupDatabase.close();

    const beforeTempleEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: TEMPLE_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeTempleEntry);
      return replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 21)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'Temple first-map entry');
    const templeFirstPackets = received.slice(beforeTempleEntry);
    assertCampaignSpawn(templeFirstPackets, TEMPLE_FIRST_MAP_ID);
    const templeFirstRoom = gameProto.room.RoomCreatedMsg.decode(
      templeFirstPackets.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(templeFirstRoom.room.campaignId), TEMPLE_FIRST_MAP_ID);
    assert.equal(Number(templeFirstRoom.campignId), TEMPLE_CAMPAIGN_ID);
    const templeFirstNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      templeFirstPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.deepEqual(templeFirstNodes.sort((a, b) => a - b),
      [103101, 103102, 103105, 103106, 103107, 103108]);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      templeFirstPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 103102);
    const templeEntryDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const templeEntryState = JSON.parse(templeEntryDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(templeEntryState.weary, 200 - TEMPLE_ENTRY_STAMINA_COST);
    assert.equal(templeEntryState.templeIbalizeOuter.activeRun.mapId, TEMPLE_FIRST_MAP_ID);
    templeEntryDatabase.close();

    await winTempleNode(103102, 'Temple first undead group', 103106);
    const beforeTemplePortalPath = received.length;
    await winTempleNode(103106, 'Temple second undead group', 103107);
    assert.ok(received.slice(beforeTemplePortalPath).some((packet) => packet.code === 129
      && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId) === 103107),
    'clearing the Outer Temple route targets its portal');

    const beforeTemplePortal = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 103107 });
    await waitForPackets(received, (packets) => packets.slice(beforeTemplePortal)
      .some((packet) => packet.code === 125)
      && packets.slice(beforeTemplePortal).some((packet) => packet.code === 21)
      && packets.slice(beforeTemplePortal).some((packet) => packet.code === 127)
      && packets.slice(beforeTemplePortal).some((packet) => packet.code === 129),
    child, diagnostics, 'Temple portal transition to the second map');
    const templeSecondPackets = received.slice(beforeTemplePortal);
    assertCampaignSpawn(templeSecondPackets, TEMPLE_SECOND_MAP_ID);
    const templeSecondRoom = gameProto.room.RoomCreatedMsg.decode(
      templeSecondPackets.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(templeSecondRoom.room.campaignId), TEMPLE_SECOND_MAP_ID);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      templeSecondPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 103202);
    const templeSecondNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      templeSecondPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.deepEqual(templeSecondNodes.sort((a, b) => a - b), [103201, 103202, 103205, 103206]);

    await winTempleNode(103202, 'Temple inner undead group one', 103206);
    await winTempleNode(103206, 'Temple inner undead group two', 103205);
    const beforePheora = received.length;
    await winTempleNode(103205, 'Pheora boss', null);
    await waitForPackets(received, (packets) => packets.slice(beforePheora)
      .some((packet) => packet.code === 137), child, diagnostics, 'Temple campaign report');
    const templeCompletedDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const templeCompletedState = JSON.parse(templeCompletedDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(templeCompletedState.templeIbalizeOuter.completed, true);
    assert.equal(templeCompletedState.templeIbalizeOuter.activeRun.status, 'completed');
    assert.ok(templeCompletedState.completedCampaignIds.includes(TEMPLE_CAMPAIGN_ID));
    templeCompletedDatabase.close();

    // The first card slot is a Skeleton Key in the shipped pool. A fresh
    // selection of another slot must work as the first pick and return the
    // alternate shipped Luck Stone reward.
    const beforeTempleAlternateCard = received.length;
    send(5122, gameProto.campaign.CampaignReqMsg, {
      paraInt1: account.userId,
      paraBool1: false,
      paraInt2: 1,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeTempleAlternateCard).some((packet) => (
      packet.code === 26
      && Number(gameProto.campaign.CampaignTakeCardsMsg.decode(packet.body).index) === 1
    )) && packets.slice(beforeTempleAlternateCard).some((packet) => packet.code === 115),
    child, diagnostics, 'Temple alternate reward card reveal and bag refresh');
    const templeAlternateCard = gameProto.campaign.CampaignTakeCardsMsg.decode(
      received.slice(beforeTempleAlternateCard).find((packet) => packet.code === 26).body,
    );
    assert.equal(Number(templeAlternateCard.templateId), 2040105,
      'a non-key card slot grants the alternate shipped campaign reward');
    const beforeSecondTempleCard = received.length;
    send(5122, gameProto.campaign.CampaignReqMsg, {
      paraInt1: account.userId,
      paraBool1: false,
      paraInt2: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(received.slice(beforeSecondTempleCard).some((packet) => packet.code === 26), false,
      'the native reward screen allows one card selection per completed run');
    const templeCardDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const templeCardState = JSON.parse(templeCardDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    const templeCardClaimKey = `${TEMPLE_CAMPAIGN_ID}:${templeCardState.templeIbalizeOuter.activeRun.attempt}`;
    assert.equal(Number(templeCardState.campaignCardClaims[templeCardClaimKey].index), 1);
    assert.equal(Number(templeCardState.campaignCardClaims[templeCardClaimKey].itemId), 2040105);
    templeCardDatabase.close();

    const beforeTempleFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeTempleFinish)
      .some((packet) => packet.code === 134)
      && packets.slice(beforeTempleFinish).some((packet) => packet.code === 6
        && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2),
    child, diagnostics, 'native Temple finish and city return');
    const templeFinish = gameProto.campaign.CampaignFinishReqMsg.decode(
      received.slice(beforeTempleFinish).find((packet) => packet.code === 134).body,
    );
    assert.deepEqual(templeFinish.userId.map(Number), [Number(account.userId)]);

    // Inner Temple enemies exceed the opening test formation. Strengthen only
    // this disposable account before starting the next level band.
    const innerTempleSetupDatabase = openTestDatabase(path.join(dataDir, 'game.sqlite'));
    const innerTempleSetupRow = innerTempleSetupDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId);
    const innerTempleSetupState = JSON.parse(innerTempleSetupRow.game_state || '{}');
    innerTempleSetupState.armyPawns = [{ site: 0, templateId: 10101, count: 400 }];
    innerTempleSetupDatabase.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(innerTempleSetupState), account.userId);
    innerTempleSetupDatabase.close();

    const beforeInnerTemplePreload = received.length;
    send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: INNER_TEMPLE_MAP_ID });
    await waitForPackets(received, (packets) => packets.slice(beforeInnerTemplePreload)
      .some((packet) => packet.code === 5038), child, diagnostics,
    'Inner Temple battle asset preload');
    const innerTemplePreload = gameProto.campaign.SystemArmyMsg.decode(
      received.slice(beforeInnerTemplePreload).find((packet) => packet.code === 5038).body,
    );
    assert.deepEqual(innerTemplePreload.heroTemplated.map(Number), [1041]);
    assert.deepEqual(innerTemplePreload.soldierTemplated.map(Number), [2041, 2042, 2043]);

    const beforeInnerTempleEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: INNER_TEMPLE_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeInnerTempleEntry);
      return replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 21)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'Inner Temple entry');
    const innerTempleEntryPackets = received.slice(beforeInnerTempleEntry);
    assertCampaignSpawn(innerTempleEntryPackets, INNER_TEMPLE_MAP_ID);
    const innerTempleRoom = gameProto.room.RoomCreatedMsg.decode(
      innerTempleEntryPackets.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(innerTempleRoom.room.campaignId), INNER_TEMPLE_MAP_ID);
    assert.equal(Number(innerTempleRoom.campignId), INNER_TEMPLE_CAMPAIGN_ID);
    assert.equal(Number(innerTempleRoom.room.roomPlayer[0].curPosX), 20,
      'Inner Temple spawns the player at the first node instead of map coordinate zero');
    assert.equal(Number(innerTempleRoom.room.roomPlayer[0].curPosY), 17,
      'Inner Temple spawn uses the first node’s playable Y coordinate');
    const innerTempleNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      innerTempleEntryPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId));
    assert.deepEqual(innerTempleNodes.sort((a, b) => a - b),
      [106101, 106103, 106104, 106107, 106109, 106110, 106112]);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      innerTempleEntryPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 106103);
    const innerTempleEntryDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const innerTempleEntryState = JSON.parse(innerTempleEntryDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(innerTempleEntryState.weary,
      200 - TEMPLE_ENTRY_STAMINA_COST - INNER_TEMPLE_ENTRY_STAMINA_COST);
    assert.equal(innerTempleEntryState.templeIbalizeInner.activeRun.mapId, INNER_TEMPLE_MAP_ID);
    innerTempleEntryDatabase.close();

    const beforeSilverChest = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, {
      paraInt1: INNER_TEMPLE_SILVER_CHEST_NODE_ID,
    });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeSilverChest);
      return replies.some((packet) => packet.code === 5033)
        && replies.some((packet) => packet.code === 126)
        && replies.some((packet) => packet.code === 83)
        && replies.some((packet) => packet.code === 128
          && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId)
            === INNER_TEMPLE_SILVER_CHEST_NODE_ID)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129)
        && replies.some((packet) => packet.code === 109 || packet.code === 115);
    }, child, diagnostics, 'Inner Temple Silver Treasure Chest reward flow');
    const silverChestPackets = received.slice(beforeSilverChest);
    const silverPrompt = gameProto.campaign.CampaignConfirmMsg.decode(
      silverChestPackets.find((packet) => packet.code === 5033).body,
    );
    const silverDropRows = loadReleaseTable('t_s_dropitem')
      .filter((row) => Number(row.DropId) === 22101);
    const silverDrop = silverDropRows.find((row) => Number(row.ItemId) === Number(silverPrompt.itemTempId)
      && Number(row.Data) === Number(silverPrompt.itemCount));
    assert.ok(silverDrop, 'the prompt reward matches an exact shipped Silver Chest drop row');
    assert.equal(Number(silverPrompt.mapId), INNER_TEMPLE_MAP_ID);
    assert.equal(Number(silverPrompt.nodeId), INNER_TEMPLE_SILVER_CHEST_NODE_ID);
    assert.equal(Number(silverPrompt.type), 16);
    const silverReward = Number(silverPrompt.itemTempId) === -100
      ? 'Ouro'
      : loadReleaseTable('t_s_itemtemplate').find((row) => Number(row.TemplateId)
        === Number(silverPrompt.itemTempId)).TemplateName_pt;
    const silverToast = gameProto.campaign.CampaignNotifyMsg.decode(
      silverChestPackets.find((packet) => packet.code === 126).body,
    );
    assert.equal(Number(silverToast.id), 2);
    assert.equal(Number(silverToast.mapId), INNER_TEMPLE_MAP_ID);
    assert.equal(silverToast.body,
      `Baú de Tesouro de Prata: +${Number(silverPrompt.itemCount).toLocaleString('pt-BR')} ${silverReward}`);
    const silverGainChat = gameProto.chat.ChatChannelMsg.decode(
      silverChestPackets.find((packet) => packet.code === 83).body,
    );
    assert.equal(Number(silverGainChat.channel), 2, 'the silver chest gain goes to the System chat channel');
    assert.equal(silverGainChat.name, 'System');
    assert.equal(silverGainChat.encodeMsg, silverToast.body);
    const silverNodeUpdate = gameProto.campaign.CampaignNodeUpdateMsg.decode(
      silverChestPackets.find((packet) => packet.code === 128).body,
    );
    assert.equal(Number(silverNodeUpdate.nodeState), 8, 'the claimed chest is removed');
    const silverNodeList = gameProto.campaign.CampaignNodeListMsg.decode(
      silverChestPackets.find((packet) => packet.code === 127).body,
    ).node;
    assert.equal(silverNodeList.some((node) => Number(node.nodeId)
      === INNER_TEMPLE_SILVER_CHEST_NODE_ID), false);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      silverChestPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 106103, 'claiming the side chest returns Auto-Path to the main route');
    const afterSilverChestDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), {
      readOnly: true,
    });
    const afterSilverChestState = JSON.parse(afterSilverChestDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    afterSilverChestDatabase.close();
    assert.ok(afterSilverChestState.templeIbalizeInner.activeRun.claimedDropNodeIds
      .includes(INNER_TEMPLE_SILVER_CHEST_NODE_ID));
    if (Number(silverPrompt.itemTempId) === -100) {
      assert.equal(Number(afterSilverChestState.gold),
        Number(innerTempleEntryState.gold) + Number(silverPrompt.itemCount));
      assert.ok(silverChestPackets.some((packet) => packet.code === 109),
        'Gold drops update the native castle resource panel');
    } else {
      assert.ok(silverChestPackets.some((packet) => packet.code === 115),
        'item drops update the native bag panel');
      assert.ok(afterSilverChestState.inventory.some((item) => (
        Number(item.templateId) === Number(silverPrompt.itemTempId)
        && Number(item.count) >= Number(silverPrompt.itemCount)
      )), 'the exact release item is persisted in the bag');
    }

    const beforeDuplicateSilverClaim = received.length;
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: INNER_TEMPLE_MAP_ID,
      paraInt2: INNER_TEMPLE_SILVER_CHEST_NODE_ID,
      paraBool1: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.length, beforeDuplicateSilverClaim,
      'a delayed type-16 callback cannot grant or toast the reward twice');

    const bagCount = (state, templateId) => (Array.isArray(state.inventory) ? state.inventory : [])
      .filter((item) => Number(item.templateId) === Number(templateId)
        && (Number(item.bagType) || 1) === 1 && (Number(item.objectId) || 0) === 0)
      .reduce((sum, item) => sum + Math.max(0, Number(item.count) || 0), 0);
    const beforeMysteryKeyCount = bagCount(afterSilverChestState, 208005);
    const beforeMysteryOpen = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, {
      paraInt1: INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeMysteryOpen)
      .some((packet) => packet.code === 5033), child, diagnostics,
    'Inner Temple Mystery Box native key confirmation');
    const mysteryPrompt = gameProto.campaign.CampaignConfirmMsg.decode(
      received.slice(beforeMysteryOpen).find((packet) => packet.code === 5033).body,
    );
    assert.equal(Number(mysteryPrompt.mapId), INNER_TEMPLE_MAP_ID);
    assert.equal(Number(mysteryPrompt.nodeId), INNER_TEMPLE_MYSTERY_BOX_NODE_ID);
    assert.equal(Number(mysteryPrompt.itemTempId), 208005);
    assert.equal(Number(mysteryPrompt.itemCount), 1);
    assert.equal(Number(mysteryPrompt.type), 0,
      'the client opens its native confirmation dialog instead of auto-spending a key');
    assert.match(mysteryPrompt.body, /1 Skeleton Key/);
    assert.equal(received.slice(beforeMysteryOpen).some((packet) => packet.code === 126), false,
      'the item reward notification waits for explicit confirmation');

    const beforeMysteryClaim = received.length;
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: INNER_TEMPLE_MAP_ID,
      paraInt2: INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
      paraBool1: true,
    });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeMysteryClaim);
      return replies.some((packet) => packet.code === 115)
        && replies.some((packet) => packet.code === 126)
        && replies.some((packet) => packet.code === 83)
        && replies.some((packet) => packet.code === 128
          && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId)
            === INNER_TEMPLE_MYSTERY_BOX_NODE_ID)
        && replies.some((packet) => packet.code === 127)
        && replies.some((packet) => packet.code === 129);
    }, child, diagnostics, 'Mystery Box key consumption and item reward');
    const mysteryClaimPackets = received.slice(beforeMysteryClaim);
    const afterMysteryDatabase = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const afterMysteryState = JSON.parse(afterMysteryDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    afterMysteryDatabase.close();
    assert.equal(bagCount(afterMysteryState, 208005), beforeMysteryKeyCount - 1,
      'the confirmed opening consumes exactly one Skeleton Key');
    assert.equal(bagCount(afterMysteryState, 2129001), bagCount(afterSilverChestState, 2129001) + 1,
      'the fixed Crystaloid reward is granted from AppearType 1');
    const selectedLuckStone = [2040106, 2040107].find((templateId) => (
      bagCount(afterMysteryState, templateId) === bagCount(afterSilverChestState, templateId) + 1
    ));
    assert.ok(selectedLuckStone, 'one level 6 or 7 Luck Stone is granted from the weighted rows');
    const itemNames = new Map(loadReleaseTable('t_s_itemtemplate')
      .filter((row) => [2129001, selectedLuckStone].includes(Number(row.TemplateId)))
      .map((row) => [Number(row.TemplateId), row.TemplateName_pt || row.TemplateName_en]));
    const mysteryToast = gameProto.campaign.CampaignNotifyMsg.decode(
      mysteryClaimPackets.find((packet) => packet.code === 126).body,
    );
    assert.equal(Number(mysteryToast.id), 2);
    assert.equal(Number(mysteryToast.mapId), INNER_TEMPLE_MAP_ID);
    assert.equal(mysteryToast.body,
      `Caixa Misteriosa: +1 ${itemNames.get(2129001)}, +1 ${itemNames.get(selectedLuckStone)}`);
    const mysteryGainChat = gameProto.chat.ChatChannelMsg.decode(
      mysteryClaimPackets.find((packet) => packet.code === 83).body,
    );
    assert.equal(Number(mysteryGainChat.channel), 2, 'the mystery box gain goes to the System chat channel');
    assert.equal(mysteryGainChat.name, 'System');
    assert.equal(mysteryGainChat.encodeMsg, mysteryToast.body);
    const mysteryNodeUpdate = gameProto.campaign.CampaignNodeUpdateMsg.decode(
      mysteryClaimPackets.find((packet) => packet.code === 128).body,
    );
    assert.equal(Number(mysteryNodeUpdate.nodeState), 8);
    const mysteryNodeList = gameProto.campaign.CampaignNodeListMsg.decode(
      mysteryClaimPackets.find((packet) => packet.code === 127).body,
    ).node;
    assert.equal(mysteryNodeList.some((node) => Number(node.nodeId)
      === INNER_TEMPLE_MYSTERY_BOX_NODE_ID), false);
    assert.equal(Number(gameProto.campaign.CampaignNodeSuccMsg.decode(
      mysteryClaimPackets.find((packet) => packet.code === 129).body,
    ).nodeId), 106103, 'claiming the optional box resumes the main route');
    assert.ok(afterMysteryState.templeIbalizeInner.activeRun.claimedDropNodeIds
      .includes(INNER_TEMPLE_MYSTERY_BOX_NODE_ID));
    assert.equal(afterMysteryState.templeIbalizeInner.activeRun.pendingMysteryBoxDrops, null);

    const beforeDuplicateMysteryClaim = received.length;
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: INNER_TEMPLE_MAP_ID,
      paraInt2: INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
      paraBool1: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.length, beforeDuplicateMysteryClaim,
      'a duplicate confirmation cannot spend another key or grant another reward');

    await winInnerTempleNode(106103, 'Inner Temple first Divine Statue', 106104);
    await winInnerTempleNode(106104, 'Inner Temple Undead Warrior', 106107);
    await winInnerTempleNode(106107, 'Inner Temple second Divine Statue', 106109);
    const beforeInnerTempleBoss = received.length;
    await winInnerTempleNode(106109, 'Inner Temple Divine Statue boss', null);
    await waitForPackets(received, (packets) => packets.slice(beforeInnerTempleBoss)
      .some((packet) => packet.code === 137), child, diagnostics, 'Inner Temple campaign report');
    const innerTempleCompletedDatabase = new DatabaseSync(
      path.join(dataDir, 'game.sqlite'), { readOnly: true },
    );
    const innerTempleCompletedState = JSON.parse(innerTempleCompletedDatabase.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(innerTempleCompletedState.templeIbalizeInner.completed, true);
    assert.equal(innerTempleCompletedState.templeIbalizeInner.activeRun.status, 'completed');
    assert.ok(innerTempleCompletedState.completedCampaignIds.includes(INNER_TEMPLE_CAMPAIGN_ID));
    innerTempleCompletedDatabase.close();

    const beforeInnerTempleFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeInnerTempleFinish)
      .some((packet) => packet.code === 134)
      && packets.slice(beforeInnerTempleFinish).some((packet) => packet.code === 6
        && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2),
    child, diagnostics, 'native Inner Temple finish and city return');
    const innerTempleFinish = gameProto.campaign.CampaignFinishReqMsg.decode(
      received.slice(beforeInnerTempleFinish).find((packet) => packet.code === 134).body,
    );
    assert.deepEqual(innerTempleFinish.userId.map(Number), [Number(account.userId)]);
    assert.deepEqual(packetErrors, []);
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
      fs.rmSync(tempRoot, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch (error) {
      // A failed assertion can leave a diagnostic SQLite handle open; do not
      // mask that original assertion with a Windows cleanup error.
      console.warn(`Worg test temp cleanup failed: ${error.message}`);
    }
  }
});
