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
const {
  ORC_PLAINS_CAMPAIGN_ID,
  ORC_PLAINS_MAP_IDS,
  ORC_PLAINS_ENTRY_STAMINA_COST,
} = require('./orc-plains-campaign');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

function expectedCampaignSpawn(mapId) {
  const tablePath = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(tablePath)
    .find((entry) => entry.startsWith('t_s_campaigndata-') && entry.endsWith('.json'));
  assert.ok(filename, 'bundled campaign node table exists');
  const rows = JSON.parse(fs.readFileSync(path.join(tablePath, filename), 'utf8')).t_s_campaigndata
    .filter((row) => Number(row.CampaignId) === Number(mapId));
  const start = rows.find((row) => Number(row.MasterType) === 40) || rows[0];
  assert.ok(start, `map ${mapId} has a bundled campaign entry node`);
  return { x: Math.floor(Number(start.FixX) / 20), y: Math.floor(Number(start.FixY) / 20) };
}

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
    assert.equal(Number(player.curPosX), expected.x, `${source} map ${mapId} spawn X comes from its entry node`);
    assert.equal(Number(player.curPosY), expected.y, `${source} map ${mapId} spawn Y comes from its entry node`);
  }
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
    } catch (error) { lastError = error.message; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${lastError}: ${getOutput()}`);
}

async function waitForPackets(packets, predicate, child, getOutput, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${getOutput()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${getOutput()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('Orc Plains campaign packets drive the shipped route, portal gates, hidden cache encounters, and finish', {
  timeout: 90000,
}, async (t) => {
  const tempRoot = createTestWorkspace(t, 'orc-plains-protocol');
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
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
      return `${output}\nrecent events: ${JSON.stringify(events)}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
    } catch (error) { return `${output}\nrecent events unavailable: ${error.message}`; }
    finally { database?.close(); }
  };
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const childExited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;
  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const registration = await registerAndLogin(baseUrl, 'orc-plains-smoke');
    assert.equal(registration.status, 200);
    const { account } = await registration.json();
    const database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const accountRow = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId);
    const gameState = JSON.parse(accountRow.game_state || '{}');
    gameState.weary = 200;
    gameState.tutorialCompletedAt = Date.now();
    gameState.completedCampaignIds = [1004];
    gameState.templeIbalizeInner = { attempts: 1, completed: true, activeRun: null };
    const fashionIds = [1098057, 1108057, 1118057, 1128057];
    gameState.fashionAppearance = {
      wingAvata: fashionIds[0],
      hatAvata: fashionIds[1],
      armAvata: fashionIds[2],
      clothAvata: fashionIds[3],
    };
    gameState.hideFashion = false;
    gameState.inventory = [
      { id: 1, templateId: 208005, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true },
      ...fashionIds.map((templateId, index) => ({
        id: index + 2,
        templateId,
        count: 1,
        bagType: 4,
        objectId: account.userId,
        pos: index,
        bind: true,
      })),
      // Release-backed gear keeps this route-focused fixture from failing on
      // starter combat stats. It is scoped to the disposable account only.
      ...[2019101, 2019106, 1180010].map((templateId, index) => ({
        id: index + 10,
        templateId,
        count: 1,
        bagType: 4,
        objectId: account.userId,
        pos: index + 10,
        strengthenGrade: 100,
        bind: true,
      })),
    ];
    // This route test focuses on campaign portals, drops, and quest progress.
    // Keep the disposable account's front troop stack alive through its test
    // battles so the result does not depend on starter-level combat balance.
    gameState.armyPawns = [{ site: 0, templateId: 10101, count: 1000000 }];
    gameState.questProgress = {
      active: [{ templateId: 270, conditions: [0, 0, 0, 0] }],
      completed: [281],
    };
    gameState.campaignPositions = {
      ...(gameState.campaignPositions || {}),
      '1081': { x: 9999, y: 8888 },
      '1082': { x: 9999, y: 8888 },
      '1083': { x: 9999, y: 8888 },
    };
    // A disposable overlevelled test character keeps the multi-wave route
    // integration fast without changing campaign balance in the live realm.
    database.prepare('UPDATE accounts SET grade = 100, game_state = ? WHERE user_id = ?')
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
        const packet = decryptPacket(Buffer.from(event.data), serverRxKey);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 19;
    const send = (code, proto, payload) => {
      socket.send(encodeGamePacket(code, clientId,
        Buffer.from(proto.encode(payload).finish()), clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    for (const mapId of ORC_PLAINS_MAP_IDS) {
      const beforePreload = received.length;
      send(5038, gameProto.campaign.CampaignReqMsg, { paraInt1: mapId });
      await waitForPackets(received, (packets) => packets.slice(beforePreload)
        .some((packet) => packet.code === 5038), child, diagnostics, `map ${mapId} asset preload`);
      const preload = gameProto.campaign.SystemArmyMsg.decode(
        received.slice(beforePreload).find((packet) => packet.code === 5038).body,
      );
      assert.ok((preload.soldierTemplated || []).length > 0,
        `map ${mapId} preload includes shipped battle assets`);
    }

    const beforeEntry = received.length;
    send(5039, gameProto.campaign.CampaignReqMsg, { paraInt2: ORC_PLAINS_CAMPAIGN_ID });
    await waitForPackets(received, (packets) => packets.slice(beforeEntry).some((packet) => packet.code === 127)
      && packets.slice(beforeEntry).some((packet) => packet.code === 21)
      && packets.slice(beforeEntry).some((packet) => packet.code === 129)
      && packets.slice(beforeEntry).some((packet) => packet.code === 109),
    child, diagnostics, 'Orc Plains entry');
    const entryPackets = received.slice(beforeEntry);
    assert.equal(gameProto.room.RoomCreatedMsg.decode(
      entryPackets.find((packet) => packet.code === 125).body,
    ).room.campaignId, 1081);
    assertCampaignSpawn(entryPackets, ORC_PLAINS_MAP_IDS[0]);
    assert.equal(gameProto.player.PlayerMsg.decode(
      entryPackets.find((packet) => packet.code === 3).body,
    ).weary, 200 - ORC_PLAINS_ENTRY_STAMINA_COST);
    assert.deepEqual(gameProto.campaign.CampaignNodeListMsg.decode(
      entryPackets.find((packet) => packet.code === 127).body,
    ).node.map((node) => Number(node.nodeId)).sort((a, b) => a - b),
    [108101, 108102, 108103, 108106, 108107]);

    const targetPacket = entryPackets.find((packet) => packet.code === 129);
    assert.ok(targetPacket, 'campaign entry selects the next auto-path target');
    const targetNodeId = Number(gameProto.campaign.CampaignNodeSuccMsg.decode(targetPacket.body).nodeId);
    assert.ok([108102, 108103, 108107].includes(targetNodeId),
      'auto-path target is an available Orc Plains combat node');
    const lockPackets = received.length;
    const nodeLockRequest = {
      nodeId: targetNodeId,
      lock: true,
      serverName: 'Local Realm',
      userIds: [account.userId],
    };
    send(8196, gameProto.campaign.NodeLockReqMsg, nodeLockRequest);
    await waitForPackets(received, (packets) => packets.slice(lockPackets)
      .some((packet) => packet.code === 4105), child, diagnostics, 'campaign mob aggro');
    const chase = gameProto.campaign.NPCChaseMsg.decode(received.slice(lockPackets)
      .find((packet) => packet.code === 4105).body);
    assert.equal(Number(chase.nodeId), targetNodeId);
    assert.equal(Number(chase.armyId), Number(account.userId));
    assert.ok(Number.isFinite(Number(chase.curPosX)) && Number.isFinite(Number(chase.curPosY)),
      'chase packet contains the player position');

    send(8196, gameProto.campaign.NodeLockReqMsg, { ...nodeLockRequest, lock: false });
    const relockPackets = received.length;
    send(8196, gameProto.campaign.NodeLockReqMsg, nodeLockRequest);
    await waitForPackets(received, (packets) => packets.slice(relockPackets)
      .some((packet) => packet.code === 4105), child, diagnostics, 'campaign mob reacquire after unlock');
    assert.equal(received.slice(relockPackets).filter((packet) => packet.code === 4105).length, 1,
      'unlock clears the chase state so a later lock can reacquire the mob');

    const winNode = async (nodeId, expectedNextId, mapId) => {
      const before = received.length;
      send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: nodeId });
      await waitForPackets(received, (packets) => packets.slice(before).some((packet) => packet.code === 157),
        child, diagnostics, `node ${nodeId} battle start`);
      const battle = gameProto.battle.BattlePrepareMsg.decode(
        received.slice(before).find((packet) => packet.code === 157).body,
      );
      assert.equal(Number(battle.mapTempId), mapId);
      if (Number(nodeId) === 108103) {
        const playerHero = (battle.heros || []).find((hero) => (
          Number(hero.side) === 1 && Number(hero.userId) === Number(account.userId)
        ));
        assert.ok(playerHero, 'campaign battle payload includes the player hero');
        assert.equal(playerHero.wingAvata, '/wing_elf_song',
          'the selected fashion wing is sent to battle');
        assert.equal(playerHero.hatAvata, '/fashion_hat_elf_song',
          'the selected fashion hat is sent to battle');
        assert.equal(playerHero.fashionArmAvata, '/fashion_weapon_elf_song',
          'the selected fashion weapon is sent to the battle renderer');
        assert.equal(playerHero.fashionClothAvata, '/fashion_cloth_elf_song',
          'the selected fashion clothing is sent to the battle renderer');
        assert.equal(Boolean(playerHero.hide), false,
          "the player's fashion visibility setting is honored in battle");
      }
      if (Number(nodeId) === 108304) {
        const battleHeroIds = (battle.heros || []).map((hero) => Number(hero.heroId));
        assert.equal(new Set(battleHeroIds).size, battleHeroIds.length,
          'the multi-boss Toros encounter assigns a unique battle ID to each hero');
        for (const [templateId, resource] of [[1052, 'monster009B'], [1054, 'monster009A']]) {
          const bosses = (battle.heros || []).filter((hero) => (
            Number(hero.side) === 2 && Number(hero.tempId) === templateId
          ));
          assert.ok(bosses.length > 0, `Toros template ${templateId} is in the battle hero list`);
          for (const boss of bosses) {
            assert.equal(Number(boss.type), 3, `Toros template ${templateId} uses the NPC renderer`);
            assert.equal(boss.res, resource, `Toros template ${templateId} uses its configured resource`);
            assert.equal(Boolean(boss.isShow), false,
              `Toros template ${templateId} remains rendered by the bundled client`);
          }
        }
      }
      send(10020, gameProto.battle.AttackModeMsg, {
        battleId: battle.battleId,
        armyId: account.userId,
        serverName: 'Local Realm',
        mode: 1,
      });
      send(10007, gameProto.battle.LoadOverMsg, { battleId: battle.battleId });
      await waitForPackets(received, (packets) => packets.slice(before).some((packet) => packet.code === 4103
        && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === battle.battleId)
        && (expectedNextId === null || packets.slice(before).some((packet) => packet.code === 129
          && Number(gameProto.campaign.CampaignNodeSuccMsg.decode(packet.body).nodeId) === expectedNextId)),
      child, diagnostics, `node ${nodeId} victory and next path`);
      const report = gameProto.battle.BattleReportMsg.decode(received.slice(before)
        .find((packet) => packet.code === 4103
          && gameProto.battle.BattleReportMsg.decode(packet.body).battleId === battle.battleId).body);
      assert.equal(Number(report.battleResult), 1, `node ${nodeId} is locally winnable`);
      return received.slice(before);
    };

    const cachePackets = await winNode(108103, 108102, 1081);
    assert.ok(cachePackets.some((packet) => packet.code === 126),
      'the shipped cache reward creates a native centered reward notification');
    const afterCacheNodes = cachePackets.filter((packet) => packet.code === 127)
      .flatMap((packet) => gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node);
    assert.ok(afterCacheNodes.some((node) => Number(node.nodeId) === 108104 && Number(node.state) === 1));
    assert.ok(afterCacheNodes.some((node) => Number(node.nodeId) === 108105 && Number(node.state) === 1));
    const firstTaurenStart = received.length;
    await winNode(108102, 108107, 1081);
    await waitForPackets(received, (packets) => packets.slice(firstTaurenStart)
      .filter((packet) => packet.code === 112)
      .flatMap((packet) => gameProto.quest.QuestUpdatedRspMsg.decode(packet.body).quest || [])
      .some((entry) => Number(entry.templateId) === 270 && Number(entry.condition_1) === 5),
    child, diagnostics, 'first Orc Bones quest progress update');
    const firstTaurenFight = received.slice(firstTaurenStart);
    const firstQuestUpdates = firstTaurenFight.filter((packet) => packet.code === 112)
      .map((packet) => gameProto.quest.QuestUpdatedRspMsg.decode(packet.body))
      .flatMap((message) => message.quest || [])
      .filter((entry) => Number(entry.templateId) === 270);
    const firstQuestUpdate = firstQuestUpdates.at(-1);
    const firstProgressDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const firstProgressState = JSON.parse(firstProgressDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    firstProgressDb.close();
    assert.ok(firstQuestUpdate, 'Orc Plains battle pushes the live quest panel update');
    assert.equal(Number(firstQuestUpdate.condition_1), 5,
      'the first Tauren Gladiator stack contributes five Orc Bones');
    assert.equal(Number(firstProgressState.questCounters && firstProgressState.questCounters['270:1']), 5,
      'the first Tauren count is saved to SQL-backed character state');
    assert.equal(Boolean(firstQuestUpdate.isComplete), false);

    const secondTaurenStart = received.length;
    await winNode(108107, 108106, 1081);
    await waitForPackets(received, (packets) => packets.slice(secondTaurenStart)
      .filter((packet) => packet.code === 112)
      .flatMap((packet) => gameProto.quest.QuestUpdatedRspMsg.decode(packet.body).quest || [])
      .some((entry) => Number(entry.templateId) === 270 && Number(entry.condition_1) === 10
        && Boolean(entry.isComplete)),
    child, diagnostics, 'completed Orc Bones quest progress update');
    const secondTaurenFight = received.slice(secondTaurenStart);
    const secondQuestUpdate = secondTaurenFight.filter((packet) => packet.code === 112)
      .map((packet) => gameProto.quest.QuestUpdatedRspMsg.decode(packet.body))
      .flatMap((message) => message.quest || [])
      .filter((entry) => Number(entry.templateId) === 270)
      .at(-1);
    assert.ok(secondQuestUpdate, 'second qualifying battle pushes the live quest panel update');
    assert.equal(Number(secondQuestUpdate.condition_1), 10);
    assert.equal(Boolean(secondQuestUpdate.isComplete), true,
      'the shipped 10-kill objective becomes claimable without a refresh');
    const beforePortalOne = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 108106 });
    await waitForPackets(received, (packets) => packets.slice(beforePortalOne)
      .some((packet) => packet.code === 125 && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 1082)
      && packets.slice(beforePortalOne).some((packet) => packet.code === 21)
      && packets.slice(beforePortalOne).some((packet) => packet.code === 129),
    child, diagnostics, 'portal to map 1082');
    assertCampaignSpawn(received.slice(beforePortalOne), ORC_PLAINS_MAP_IDS[1]);
    assert.ok(received.slice(beforePortalOne).some((packet) => packet.code === 127
      && gameProto.campaign.CampaignNodeListMsg.decode(packet.body).node.some((node) => Number(node.nodeId) === 108202)),
    'map two exposes the keyed Mystery Box');

    const beforeBox = received.length;
    send(5124, gameProto.worldmap.PosMoveMsg, {
      mapId: 1082,
      armyId: account.userId,
      routes: [{ x: 1529, y: 1109 }],
      userId: [account.userId],
      serverName: 'Local Realm',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    send(8692, gameProto.simple.PropertyMsg, { param1: 108202 });
    await waitForPackets(received, (packets) => packets.slice(beforeBox).some((packet) => packet.code === 5033),
      child, diagnostics, 'Mystery Box key confirmation');
    const prompt = gameProto.campaign.CampaignConfirmMsg.decode(
      received.slice(beforeBox).find((packet) => packet.code === 5033).body,
    );
    assert.equal(Number(prompt.mapId), 1082);
    assert.equal(Number(prompt.nodeId), 108202);
    assert.equal(Number(prompt.itemTempId), 208005);
    send(5033, gameProto.campaign.CampaignReqMsg, {
      paraInt1: 1082,
      paraInt2: 108202,
      paraBool1: true,
    });
    await waitForPackets(received, (packets) => packets.slice(beforeBox).some((packet) => packet.code === 126)
      && packets.slice(beforeBox).some((packet) => packet.code === 115)
      && packets.slice(beforeBox).some((packet) => packet.code === 128
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeId) === 108202
        && Number(gameProto.campaign.CampaignNodeUpdateMsg.decode(packet.body).nodeState) === 8),
    child, diagnostics, 'Mystery Box item reward, key use, and node removal');

    await winNode(108203, 108207, 1082);
    const beforePortalTwo = received.length;
    send(5125, gameProto.campaign.CampaignReqMsg, { paraInt1: 108207 });
    await waitForPackets(received, (packets) => packets.slice(beforePortalTwo)
      .some((packet) => packet.code === 125 && Number(gameProto.room.RoomCreatedMsg.decode(packet.body).room.campaignId) === 1083)
      && packets.slice(beforePortalTwo).some((packet) => packet.code === 21)
      && packets.slice(beforePortalTwo).some((packet) => packet.code === 129),
    child, diagnostics, 'portal to map 1083');
    assertCampaignSpawn(received.slice(beforePortalTwo), ORC_PLAINS_MAP_IDS[2]);
    await winNode(108303, 108304, 1083);
    await winNode(108304, null, 1083);
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 137),
      child, diagnostics, 'campaign completion report');
    const beforeFinish = received.length;
    send(5180, gameProto.campaign.CampaignReqMsg, { paraInt1: 1 });
    await waitForPackets(received, (packets) => packets.slice(beforeFinish).some((packet) => packet.code === 134)
      && packets.slice(beforeFinish).some((packet) => packet.code === 6
        && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2),
    child, diagnostics, 'native finish-to-city flow');

    const afterBossDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const persisted = JSON.parse(afterBossDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(account.userId).game_state || '{}');
    afterBossDb.close();
    assert.equal(persisted.orcPlains.completed, true);
    assert.equal(persisted.orcPlains.activeRun.status, 'completed');
    assert.equal(Number(persisted.questCounters && persisted.questCounters['270:1']), 10,
      'Tauren kill progress remains linked to the character SQL save');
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
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      console.warn(`Orc Plains test temp cleanup failed: ${error.message}`);
    }
  }
});
