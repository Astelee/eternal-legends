'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const RELEASE_CONFIG_MAP = require('./data/release-config-map-4.2.0.2.json');

function releaseRows(name) {
  const mappedPath = RELEASE_CONFIG_MAP[`res/release/config/${name}.json`];
  assert.ok(mappedPath, `release map contains ${name}`);
  const filename = path.resolve(__dirname, '..', mappedPath);
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  return Array.isArray(parsed[name]) ? parsed[name] : parsed;
}

function checksum(packet) {
  let sum = 119;
  for (let index = 6; index < packet.length; index += 1) sum += packet[index];
  return sum & 0x7f7f;
}

function transformPacket(input, key, encrypt) {
  const output = Buffer.alloc(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (index === 0) output[index] = input[index] ^ key[0];
    else {
      const previous = encrypt ? output[index - 1] : input[index - 1];
      key[index % 8] = (key[index % 8] + previous ^ index) & 0xff;
      output[index] = encrypt
        ? ((input[index] ^ key[index % 8]) + previous) & 0xff
        : (input[index] - previous ^ key[index % 8]) & 0xff;
    }
  }
  return output;
}

function encodePacket(code, clientId, body, key) {
  const packet = Buffer.alloc(20 + body.length);
  packet.writeUInt16BE(29099, 0);
  packet.writeUInt16BE(packet.length, 2);
  packet.writeUInt16BE(code, 6);
  packet.writeInt32BE(clientId, 8);
  body.copy(packet, 20);
  packet.writeUInt16BE(checksum(packet), 4);
  return transformPacket(packet, key, true);
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

test('Guild creation charges configured Gold and persists the creator as leader/member', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-guild-create-'));
  const databasePath = path.join(dataDir, 'game.sqlite');
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const gameBase = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_REALM_MODE: '',
      WARTUNE_COORDINATOR_URL: '',
      WARTUNE_INTERREALM_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
  let socket;
  const received = [];
  const diagnostics = () => `${output}\nreceived: ${received.map(packet => `${packet.code}:${packet.clientId}`).join(',')}`;
  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 10000;
    while (!(await predicate())) {
      if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };

  try {
    await waitFor(async () => { try { return (await fetch(`${gameBase}/health`)).ok; } catch { return false; } }, 'server health');
    const login = await registerAndLogin(gameBase, `guildcreate${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const userId = Number(account.userId);
    const startGold = 2_000_000;
    const seedDb = new DatabaseSync(databasePath);
    seedDb.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 81,
      job = 1, sex = 1, game_state = ? WHERE user_id = ?`).run(
      'GuildCreatorProbe', JSON.stringify({ tutorialCompletedAt: Date.now(), gold: startGold, balens: 50 }), userId,
    );
    seedDb.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', event => {
      const packet = transformPacket(Buffer.from(event.data), rxKey, false);
      assert.equal(packet.readUInt16BE(0), 29099);
      assert.equal(packet.readUInt16BE(2), packet.length);
      assert.equal(packet.readUInt16BE(4), checksum(packet));
      received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
    });

    let txKey = DEFAULT_KEY.slice();
    const loginBody = Buffer.from(gameProto.player.LoginReqMsg.encode({ playerId: userId, ekeys: DEFAULT_KEY }).finish());
    socket.send(encodePacket(20001, 51, loginBody, txKey));
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some(packet => packet.code === 553), 'authenticated character session');

    const createBody = Buffer.from(gameProto.consortia.ConsortiaMsg.encode({ consortiaName: 'GuildMade' }).finish());
    socket.send(encodePacket(5130, 52, createBody, txKey));
    await waitFor(() => received.some(packet => packet.code === 34 && packet.clientId === 52), 'Guild creation result');
    const result = gameProto.consortia.ConsortiaMsg.decode(
      received.find(packet => packet.code === 34 && packet.clientId === 52).body,
    );
    assert.equal(result.result, true);
    await waitFor(() => received.some(packet => packet.code === 4138 && packet.clientId === 52), 'Guild state refresh');

    const createdInfoPacket = received.find(packet => packet.code === 4138 && packet.clientId === 52);
    const createdInfo = gameProto.consortia.ConsortiaInfoMsg.decode(createdInfoPacket.body);
    const infoStart = received.length;
    const infoRequest = Buffer.from(gameProto.consortia.ConsortiaInfoMsg.encode({
      consortiaId: createdInfo.consortiaId,
    }).finish());
    socket.send(encodePacket(8212, 53, infoRequest, txKey));
    await waitFor(() => received.slice(infoStart).some(packet => packet.code === 4138
      && packet.clientId === 53), 'on-demand Guild info response');
    const infoResponse = gameProto.consortia.ConsortiaInfoMsg.decode(
      received.find((packet, index) => index >= infoStart && packet.code === 4138
        && packet.clientId === 53).body,
    );
    assert.equal(infoResponse.isExist, true);
    assert.equal(Number(infoResponse.consortiaId), Number(createdInfo.consortiaId));
    assert.equal(infoResponse.consortiaName, 'GuildMade');
    assert.equal(infoResponse.creatorName, 'GuildCreatorProbe');
    assert.equal(infoResponse.chairmanName, 'GuildCreatorProbe');
    assert.equal(infoResponse.currentCount, 1);
    assert.equal(infoResponse.offer, 0);
    assert.equal(infoResponse.totalOffer, 0);
    assert.equal(infoResponse.materials, 0);
    // These are intentionally empty until the shared Guild war services exist.
    assert.equal(infoResponse.ownWildlands, 0);
    assert.equal(infoResponse.honor, 0);

    const verifyDb = new DatabaseSync(databasePath, { readOnly: true });
    const infoTrace = verifyDb.prepare(`SELECT details_json FROM events
      WHERE name = 'protocol-outbound' AND json_extract(details_json, '$.code') = 4138
        AND json_extract(details_json, '$.clientId') = 53 ORDER BY id DESC LIMIT 1`).get();
    const dutyTrace = verifyDb.prepare(`SELECT details_json FROM events
      WHERE name = 'protocol-outbound' AND json_extract(details_json, '$.code') = 4137
        AND json_extract(details_json, '$.clientId') = 53 ORDER BY id DESC LIMIT 1`).get();
    assert.equal(JSON.parse(infoTrace.details_json).name, 'U_C_CONSORTIA_INFO');
    assert.equal(JSON.parse(dutyTrace.details_json).name, 'U_C_DUTY_LIST');
    const savedState = JSON.parse(verifyDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?').get(userId).game_state);
    const guild = verifyDb.prepare('SELECT guild_id, creator_id, leader_id, name FROM local_guilds WHERE name = ?').get('GuildMade');
    assert.ok(guild);
    assert.equal(Number(savedState.gold), startGold - 700_000);
    assert.equal(Number(guild.creator_id), userId);
    assert.equal(Number(guild.leader_id), userId);
    assert.ok(verifyDb.prepare('SELECT 1 FROM local_guild_members WHERE guild_id = ? AND user_id = ?')
      .get(guild.guild_id, userId));
    verifyDb.close();

    const stackHeadEntryStart = received.length;
    socket.send(encodePacket(9599, 57,
      Buffer.from(gameProto.stackhead.StackHeadRequestMsg.encode({ op: 1 }).finish()), txKey));
    await waitFor(() => [306, 307, 311].every(code => received.slice(stackHeadEntryStart)
      .some(packet => packet.clientId === 57 && packet.code === code)), 'Guild Battle panel bootstrap');
    const stackHeadEntry = gameProto.stackhead.StackHeadStateMsg.decode(
      received.find((packet, index) => index >= stackHeadEntryStart && packet.clientId === 57
        && packet.code === 306).body,
    );
    assert.ok(Number(stackHeadEntry.timestamp) > 0);

    const stackHeadHeartbeatStart = received.length;
    socket.send(encodePacket(9599, 58,
      Buffer.from(gameProto.stackhead.StackHeadRequestMsg.encode({ op: 2 }).finish()), txKey));
    await waitFor(() => received.slice(stackHeadHeartbeatStart)
      .some(packet => packet.clientId === 58 && packet.code === 306), 'Guild Battle heartbeat status');
    assert.ok(Number(gameProto.stackhead.StackHeadStateMsg.decode(
      received.find((packet, index) => index >= stackHeadHeartbeatStart && packet.clientId === 58
        && packet.code === 306).body,
    ).timestamp) > 0);

    const stackHeadCloseStart = received.length;
    socket.send(encodePacket(9599, 59,
      Buffer.from(gameProto.stackhead.StackHeadRequestMsg.encode({ op: 3 }).finish()), txKey));
    await waitFor(() => received.slice(stackHeadCloseStart)
      .some(packet => packet.clientId === 59 && packet.code === 313), 'Guild Battle panel close result');
    const stackHeadClose = gameProto.stackhead.StackHeadRespMsg.decode(
      received.find((packet, index) => index >= stackHeadCloseStart && packet.clientId === 59
        && packet.code === 313).body,
    );
    assert.equal(stackHeadClose.op, 3);
    assert.equal(stackHeadClose.result, true);

    const chamberStart = received.length;
    const chamberBody = Buffer.alloc(0);
    socket.send(encodePacket(8537, 54, chamberBody, txKey));
    await waitFor(() => received.slice(chamberStart).some(packet => packet.clientId === 54 && packet.code === 125)
      && received.slice(chamberStart).some(packet => packet.clientId === 54 && packet.code === 21)
      && received.slice(chamberStart).some(packet => packet.clientId === 54 && packet.code === 127),
    'Guild Chamber local map entry');
    const chamberCreated = gameProto.room.RoomCreatedMsg.decode(
      received.find((packet, index) => index >= chamberStart && packet.clientId === 54 && packet.code === 125).body,
    );
    assert.equal(Number(chamberCreated.campignId), 7501);
    assert.equal(Number(chamberCreated.room.campaignId), 7501);
    assert.equal(Number(chamberCreated.createdType), 3,
      'Guild Chamber uses the native TRANS map-entry handoff');
    assert.ok(Number(chamberCreated.room.capacity) >= 50);
    const chamberMembers = gameProto.room.RoomEnterMsg.decode(
      received.find((packet, index) => index >= chamberStart && packet.clientId === 54 && packet.code === 21).body,
    );
    assert.equal(Number(chamberMembers.result), 1);
    assert.deepEqual(chamberMembers.player.map(player => Number(player.playerId)), [userId]);
    const chamberNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      received.find((packet, index) => index >= chamberStart && packet.clientId === 54 && packet.code === 127).body,
    );
    assert.ok(chamberNodes.node.length > 0, 'the Chamber entry includes release-backed map nodes');

    const chamberFundDb = new DatabaseSync(databasePath);
    chamberFundDb.prepare(`UPDATE local_guild_members SET offer=400
      WHERE guild_id=? AND user_id=?`).run(Number(createdInfo.consortiaId), userId);
    chamberFundDb.close();
    const treeSummonStart = received.length;
    socket.send(encodePacket(8565, 60, Buffer.alloc(0), txKey));
    await waitFor(() => received.slice(treeSummonStart).some(packet => packet.code === 111
      && /Guild Tree has been summoned/.test(
        gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg,
      )),
      'Guild Tree summon result');
    const treeSummonNotice = gameProto.chat.ChatChannelMsg.decode(received.slice(treeSummonStart)
      .find(packet => packet.code === 111
        && /Guild Tree has been summoned/.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg)).body);
    assert.match(treeSummonNotice.encodeMsg, /summoned.*15 minutes/i);
    const treeStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const treeStateRow = treeStateDb.prepare(`SELECT state_json FROM local_guild_gameplay_state
      WHERE guild_id=?`).get(Number(createdInfo.consortiaId));
    const treeState = JSON.parse(treeStateRow.state_json || '{}').chamber;
    const treeSummonEvent = treeStateDb.prepare(`SELECT details_json FROM events
      WHERE name='guild-chamber-tree-summoned' ORDER BY rowid DESC LIMIT 1`).get();
    treeStateDb.close();
    assert.ok(Number(treeState.treeExpiresAt) > Date.now());
    assert.ok(treeSummonEvent, 'the summon is persisted and recorded once');

    const treeBuffStart = received.length;
    socket.send(encodePacket(8566, 61, Buffer.alloc(0), txKey));
    await waitFor(() => received.slice(treeBuffStart).some(packet => packet.clientId === 61
      && packet.code === 3), 'Guild Tree EXP boost player refresh');
    const treeBuffDb = new DatabaseSync(databasePath, { readOnly: true });
    const treeBuffAccount = JSON.parse(treeBuffDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id=?',
    ).get(userId).game_state || '{}');
    const treeBuffOffer = Number(treeBuffDb.prepare(`SELECT offer FROM local_guild_members
      WHERE guild_id=? AND user_id=?`).get(Number(createdInfo.consortiaId), userId).offer);
    const treeBuffEvent = treeBuffDb.prepare(`SELECT details_json FROM events
      WHERE name='guild-chamber-exp-boost-purchased' ORDER BY rowid DESC LIMIT 1`).get();
    treeBuffDb.close();
    assert.equal(treeBuffOffer, 200);
    assert.equal(Number(treeBuffAccount.consortiaOffer), 200);
    assert.equal(Number(treeBuffAccount.guildTreeExpBuff?.purchases), 1);
    assert.equal(Number(treeBuffAccount.guildTreeExpBuff?.bonusPercent), 20);
    assert.ok(treeBuffEvent, 'the purchased boost is recorded after the configured contribution charge');

    const dungeonUnlockDb = new DatabaseSync(databasePath);
    dungeonUnlockDb.prepare('UPDATE local_guilds SET level=2 WHERE guild_id=?').run(Number(guild.guild_id));
    dungeonUnlockDb.close();
    const dungeonStart = received.length;
    const dungeonRequest = Buffer.from(gameProto.player.PlayerOpMsg.encode({ op: 0 }).finish());
    socket.send(encodePacket(8554, 55, dungeonRequest, txKey));
    await waitFor(() => [4884, 4887, 4890, 4886].every(code => received.slice(dungeonStart)
      .some(packet => packet.clientId === 55 && packet.code === code)), 'Guild Dungeon native state snapshot');
    const dungeonData = gameProto.consortiapve.ConsortiaPveDataMsg.decode(
      received.find((packet, index) => index >= dungeonStart && packet.clientId === 55 && packet.code === 4884).body,
    );
    assert.ok(Number(dungeonData.curNodeId) > 0);
    assert.ok(dungeonData.nodes.length > 0, 'Guild Dungeon state includes configured node progress');
    const dungeonSeason = gameProto.consortiapve.ConsortiaPveSeasonMsg.decode(
      received.find((packet, index) => index >= dungeonStart && packet.clientId === 55 && packet.code === 4887).body,
    );
    assert.ok(Number(dungeonSeason.seasonId) > 0);
    const dungeonPlayer = gameProto.consortiapve.ConsortiaPlayerDataMsg.decode(
      received.find((packet, index) => index >= dungeonStart && packet.clientId === 55 && packet.code === 4890).body,
    );
    assert.equal(Number(dungeonPlayer.dayTimes), 0);
    const dungeonNode = gameProto.consortiapve.ConsortiaPveCurNodeMsg.decode(
      received.find((packet, index) => index >= dungeonStart && packet.clientId === 55 && packet.code === 4886).body,
    );
    assert.ok(Number(dungeonNode.bossMaxHp) > 0);

    const nodeRefreshStart = received.length;
    socket.send(encodePacket(8554, 551, Buffer.from(gameProto.player.PlayerOpMsg.encode({
      op: 1, nodeId: Number(dungeonNode.curNodeId),
    }).finish()), txKey));
    await waitFor(() => received.slice(nodeRefreshStart).some(packet => packet.clientId === 551
      && packet.code === 4886), 'Guild Dungeon current-node refresh');
    const refreshedDungeonNode = gameProto.consortiapve.ConsortiaPveCurNodeMsg.decode(
      received.find((packet, index) => index >= nodeRefreshStart && packet.clientId === 551
        && packet.code === 4886).body,
    );
    assert.equal(Number(refreshedDungeonNode.curNodeId), Number(dungeonNode.curNodeId));
    assert.equal(Number(refreshedDungeonNode.bossHp), Number(dungeonNode.bossHp));

    const rankStart = received.length;
    socket.send(encodePacket(8554, 552, Buffer.from(gameProto.player.PlayerOpMsg.encode({ op: 8 }).finish()), txKey));
    await waitFor(() => received.slice(rankStart).some(packet => packet.clientId === 552
      && packet.code === 4891), 'Guild Dungeon damage rank');
    const dungeonRank = gameProto.consortiapve.ConsortiaPveDmgRankInfos.decode(
      received.find((packet, index) => index >= rankStart && packet.clientId === 552
        && packet.code === 4891).body,
    );
    assert.deepEqual(dungeonRank.info, []);
    assert.equal(Number(dungeonRank.order), 0);

    const wealthBeforePurchase = 2_000_000;
    const purchaseSeed = new DatabaseSync(databasePath);
    purchaseSeed.prepare('UPDATE local_guilds SET wealth=? WHERE guild_id=?')
      .run(wealthBeforePurchase, Number(createdInfo.consortiaId));
    purchaseSeed.close();
    const purchaseStart = received.length;
    socket.send(encodePacket(8554, 553, Buffer.from(gameProto.player.PlayerOpMsg.encode({ op: 6 }).finish()), txKey));
    await waitFor(() => received.slice(purchaseStart).some(packet => packet.clientId === 553
      && packet.code === 4885)
      && received.slice(purchaseStart).some(packet => packet.clientId === 553 && packet.code === 4138),
    'Guild Dungeon extra-attempt purchase refresh');
    const purchaseData = gameProto.consortiapve.ConsortiaPveDataMsg.decode(
      received.find((packet, index) => index >= purchaseStart && packet.clientId === 553
        && packet.code === 4885).body,
    );
    assert.equal(Number(purchaseData.extraTimes), Number(dungeonData.extraTimes) + 1);
    const purchaseCheck = new DatabaseSync(databasePath, { readOnly: true });
    const purchasedGuild = purchaseCheck.prepare('SELECT wealth FROM local_guilds WHERE guild_id=?')
      .get(Number(createdInfo.consortiaId));
    const purchasedState = purchaseCheck.prepare('SELECT extra_times FROM local_guild_dungeon_state WHERE guild_id=?')
      .get(Number(createdInfo.consortiaId));
    purchaseCheck.close();
    assert.equal(Number(purchasedGuild.wealth), wealthBeforePurchase - 500_000);
    assert.equal(Number(purchasedState.extra_times), Number(dungeonData.extraTimes) + 1);

    const challengeSeed = new DatabaseSync(databasePath);
    challengeSeed.prepare(`UPDATE local_guild_dungeon_nodes SET boss_hp=1,boss_max_hp=1
      WHERE guild_id=? AND node_id=?`).run(Number(createdInfo.consortiaId), Number(dungeonNode.curNodeId));
    challengeSeed.close();
    const challengeStart = received.length;
    socket.send(encodePacket(8554, 549, Buffer.from(gameProto.player.PlayerOpMsg.encode({
      op: 2, nodeId: Number(dungeonNode.curNodeId),
    }).finish()), txKey));
    await waitFor(() => received.slice(challengeStart).some(packet => packet.clientId === 549
      && packet.code === 157)
      && received.slice(challengeStart).some(packet => packet.clientId === 549
        && packet.code === 4890), 'Guild Dungeon boss challenge preparation');
    const dungeonBattle = gameProto.battle.BattlePrepareMsg.decode(
      received.find((packet, index) => index >= challengeStart && packet.clientId === 549
        && packet.code === 157).body,
    );
    assert.equal(Number(dungeonBattle.battleType), 16);
    const releaseCurrentBoss = releaseRows('t_s_consortiapve')
      .find(node => Number(node.NodeId) === Number(dungeonNode.curNodeId));
    assert.ok(dungeonBattle.heros.some(hero => Number(hero.side) === 2
      && Number(hero.heroId) === Number(String(releaseCurrentBoss.Boss).split(',')[0])),
    'the challenge uses the release boss template');
    const challengePlayer = gameProto.consortiapve.ConsortiaPlayerDataMsg.decode(
      received.find((packet, index) => index >= challengeStart && packet.clientId === 549
        && packet.code === 4890).body,
    );
    assert.equal(Number(challengePlayer.dayTimes), 1);
    const loadOverStart = received.length;
    socket.send(encodePacket(10007, 550, Buffer.from(gameProto.battle.LoadOverMsg.encode({
      battleId: dungeonBattle.battleId,
    }).finish()), txKey));
    await waitFor(() => received.slice(loadOverStart).some(packet => packet.clientId === 550
      && packet.code === 156), 'Guild Dungeon battle start');
    await new Promise(resolve => setTimeout(resolve, 1500));
    socket.send(encodePacket(10008, 551, Buffer.from(gameProto.battle.UseSkillMsg.encode({
      battleId: dungeonBattle.battleId,
      heroId: Number(dungeonBattle.heros.find(hero => Number(hero.side) === 1)?.heroId) || 1,
      skillId: 0,
    }).finish()), txKey));
    await waitFor(() => received.slice(loadOverStart).some(packet => packet.clientId === 551
      && packet.code === 4103), 'Guild Dungeon battle settlement');
    const dungeonReport = gameProto.battle.BattleReportMsg.decode(
      received.find((packet, index) => index >= loadOverStart && packet.clientId === 551
        && packet.code === 4103).body,
    );
    assert.equal(Number(dungeonReport.battleResult), 1);
    assert.equal(Number(dungeonReport.param2), 0);
    const challengeStateDb = new DatabaseSync(databasePath, { readOnly: true });
    const challengeState = challengeStateDb.prepare(`SELECT day_times FROM local_guild_dungeon_players
      WHERE guild_id=? AND user_id=?`).get(Number(createdInfo.consortiaId), userId);
    const clearedBoss = challengeStateDb.prepare(`SELECT boss_hp,attack_count,award_state
      FROM local_guild_dungeon_nodes WHERE guild_id=? AND node_id=?`)
      .get(Number(createdInfo.consortiaId), Number(dungeonNode.curNodeId));
    challengeStateDb.close();
    assert.equal(Number(challengeState.day_times), 1);
    assert.equal(Number(clearedBoss.boss_hp), 0);
    assert.equal(Number(clearedBoss.attack_count), 1);
    assert.equal(Number(clearedBoss.award_state), 1);

    const releaseDungeonNodes = releaseRows('t_s_consortiapve');
    const claimAreaNodes = releaseDungeonNodes.filter(row => Number(row.AreaId) === 1);
    assert.ok(claimAreaNodes.length >= 2, 'release area 1 has multiple Guild Dungeon nodes');
    const claimSeed = new DatabaseSync(databasePath);
    const seedClaimNode = claimSeed.prepare(`INSERT INTO local_guild_dungeon_nodes
      (guild_id,node_id,boss_hp,boss_max_hp,attack_count,award_state,cleared_at)
      VALUES (?,?,0,1,1,?,?) ON CONFLICT(guild_id,node_id) DO UPDATE SET
      boss_hp=0,boss_max_hp=MAX(local_guild_dungeon_nodes.boss_max_hp,1),attack_count=1,
      award_state=excluded.award_state,cleared_at=excluded.cleared_at`);
    for (const [index, node] of claimAreaNodes.entries()) {
      const state = index < 2 ? 1 : 2;
      seedClaimNode.run(Number(createdInfo.consortiaId), Number(node.NodeId), state,
        state === 2 ? Date.now() : 0);
    }
    claimSeed.close();

    const claimNodeStart = received.length;
    socket.send(encodePacket(8554, 554, Buffer.from(gameProto.player.PlayerOpMsg.encode({
      op: 3, chapterId: Number(claimAreaNodes[0].AreaId), value1: Number(claimAreaNodes[0].NodeId),
    }).finish()), txKey));
    await waitFor(() => received.slice(claimNodeStart).some(packet => packet.clientId === 554
      && packet.code === 4885), 'Guild Dungeon node reward claim');
    const nodeClaimData = gameProto.consortiapve.ConsortiaPveDataMsg.decode(
      received.find((packet, index) => index >= claimNodeStart && packet.clientId === 554
        && packet.code === 4885).body,
    );
    assert.equal(Number(nodeClaimData.nodes.find(node => Number(node.nodeId)
      === Number(claimAreaNodes[0].NodeId)).awardState), 2);

    const claimAllStart = received.length;
    socket.send(encodePacket(8554, 555, Buffer.from(gameProto.player.PlayerOpMsg.encode({ op: 4 }).finish()), txKey));
    await waitFor(() => received.slice(claimAllStart).some(packet => packet.clientId === 555
      && packet.code === 4885), 'Guild Dungeon claim-all node rewards');
    const claimAllData = gameProto.consortiapve.ConsortiaPveDataMsg.decode(
      received.find((packet, index) => index >= claimAllStart && packet.clientId === 555
        && packet.code === 4885).body,
    );
    assert.equal(Number(claimAllData.nodes.find(node => Number(node.nodeId)
      === Number(claimAreaNodes[1].NodeId)).awardState), 2);

    const claimAreaStart = received.length;
    socket.send(encodePacket(8554, 556, Buffer.from(gameProto.player.PlayerOpMsg.encode({
      op: 5, value1: Number(claimAreaNodes[0].AreaId), value2: Number(claimAreaNodes[0].Difficulty),
    }).finish()), txKey));
    await waitFor(() => received.slice(claimAreaStart).some(packet => packet.clientId === 556
      && packet.code === 4885), 'Guild Dungeon area reward claim');
    const claimedAccountDb = new DatabaseSync(databasePath, { readOnly: true });
    const claimedAccount = JSON.parse(claimedAccountDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id=?',
    ).get(userId).game_state || '{}');
    const claimedArea = claimedAccountDb.prepare(`SELECT award_state FROM local_guild_dungeon_boxes
      WHERE guild_id=? AND area_id=?`).get(Number(createdInfo.consortiaId), 1);
    claimedAccountDb.close();
    assert.equal(Number(claimedArea.award_state), 2);
    assert.equal(Number(claimedAccount.boundBalens ?? claimedAccount.giftToken), 30);
    const inventoryCount = (templateId) => (claimedAccount.inventory || [])
      .filter(item => Number(item.templateId) === templateId)
      .reduce((sum, item) => sum + Number(item.count || 0), 0);
    assert.equal(inventoryCount(-4700), 240);
    assert.equal(inventoryCount(2125150), 50);
    assert.equal(inventoryCount(2030102), 4);

    const duplicateAreaStart = received.length;
    socket.send(encodePacket(8554, 557, Buffer.from(gameProto.player.PlayerOpMsg.encode({
      op: 5, value1: Number(claimAreaNodes[0].AreaId), value2: Number(claimAreaNodes[0].Difficulty),
    }).finish()), txKey));
    const isDuplicateAreaNotice = (packet) => packet.code === 111
      && /reward is not ready/i.test(gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg);
    await waitFor(() => received.slice(duplicateAreaStart).some(isDuplicateAreaNotice),
      'duplicate Guild Dungeon area claim rejection');
    const duplicateCheckDb = new DatabaseSync(databasePath, { readOnly: true });
    const duplicateCheckAccount = JSON.parse(duplicateCheckDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id=?',
    ).get(userId).game_state || '{}');
    const duplicateCheckBox = duplicateCheckDb.prepare(`SELECT award_state FROM local_guild_dungeon_boxes
      WHERE guild_id=? AND area_id=?`).get(Number(createdInfo.consortiaId), 1);
    duplicateCheckDb.close();
    assert.equal(Number(duplicateCheckBox.award_state), 2);
    assert.equal(Number(duplicateCheckAccount.boundBalens ?? duplicateCheckAccount.giftToken), 30);
    assert.equal(duplicateCheckAccount.inventory.find(item => Number(item.templateId) === 2125150).count, 50);

    const mazeFloor = releaseRows('t_s_guildmaze').find(row => Number(row.TemplateId) === 101);
    const mazeEvents = new Map(releaseRows('t_s_guildmazeevent')
      .map(row => [Number(row.EventId), row]));
    const mineableIds = new Set(String(mazeFloor.EventGroup2).split('|')
      .map(part => Number(part.split(',')[0]))
      .filter(eventId => [5, 6].includes(Number(mazeEvents.get(eventId)?.Type))));
    assert.ok(mineableIds.size > 0, 'floor 101 has release-defined mineable brick events');
    const sendMaze = (clientId, payload) => {
      const body = Buffer.from(gameProto.guildmaze.GuildMazeClientOpMsg.encode(payload).finish());
      socket.send(encodePacket(9098, clientId, body, txKey));
    };

    const mazeStart = received.length;
    sendMaze(56, { opType: 1, levelId: Number(mazeFloor.TemplateId) });
    await waitFor(() => [880, 869, 872, 874, 875, 879].every(code => received.slice(mazeStart)
      .some(packet => packet.clientId === 56 && packet.code === code)), 'Guild Maze release-backed floor entry');
    const mazeState = gameProto.guildmaze.GuildMazeMsg.decode(
      received.find((packet, index) => index >= mazeStart && packet.clientId === 56 && packet.code === 869).body,
    );
    assert.equal(Number(mazeState.levelId), Number(mazeFloor.TemplateId));
    assert.equal(mazeState.grid.length, 300);
    assert.ok(mazeState.grid.every(tile => mineableIds.has(Number(tile.eventId))
      || Number(tile.eventId) === 0 || !mazeEvents.has(Number(tile.eventId))));
    let currentGrid = mazeState.grid.map(tile => ({ ...tile }));

    for (let pick = 0; pick < 10; pick += 1) {
      const tile = currentGrid.find(entry => Number(entry.ownerUserId) === 0
        && mineableIds.has(Number(entry.eventId)));
      assert.ok(tile, `release floor has an undiscovered mineable tile for pick ${pick + 1}`);
      const clientId = 57 + pick;
      const responseStart = received.length;
      sendMaze(clientId, { opType: 3, levelId: Number(mazeFloor.TemplateId), pos: Number(tile.pos) });
      await waitFor(() => [870, 873, 874].every(code => received.slice(responseStart)
        .some(packet => packet.clientId === clientId && packet.code === code)), `Guild Maze mining pick ${pick + 1}`);
      const gridUpdate = gameProto.guildmaze.GuildMazeGridUpdateMsg.decode(
        received.find((packet, index) => index >= responseStart && packet.clientId === clientId
          && packet.code === 870).body,
      );
      const updatedTile = gridUpdate.grid;
      assert.equal(Number(updatedTile.pos), Number(tile.pos));
      assert.equal(Number(updatedTile.ownerUserId), userId);
      currentGrid = currentGrid.map(entry => Number(entry.pos) === Number(tile.pos) ? updatedTile : entry);
    }

    let mazeAccountDb = new DatabaseSync(databasePath, { readOnly: true });
    let mazeAccount = JSON.parse(mazeAccountDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    let guildMazeState = JSON.parse(mazeAccountDb.prepare(
      'SELECT state_json FROM local_guild_gameplay_state WHERE guild_id = ?',
    ).get(Number(guild.guild_id)).state_json);
    mazeAccountDb.close();
    assert.equal(Number(mazeAccount.guildMaze.activeFloorId), Number(mazeFloor.TemplateId));
    assert.equal(Number(mazeAccount.guildMaze.pickCount), 10);
    assert.equal(Number(mazeAccount.guildMaze.taskCounts['1']), 10);
    assert.equal(guildMazeState.guildMaze.floors[String(mazeFloor.TemplateId)].grid
      .filter(tile => Number(tile.ownerUserId) === userId).length, 10,
    'tile ownership persists in guild-scoped Maze state');
    const pickTask = releaseRows('t_s_guildmazetask').find(row => Number(row.TemplateId) === 1);
    assert.equal(Number(pickTask.PassCount), 10);
    const readyTasks = gameProto.guildmaze.GuildMazeTaskUpdateMsg.decode(
      received.filter(packet => packet.code === 873).at(-1).body,
    );
    assert.equal(Number(readyTasks.task.find(task => Number(task.templateId) === 1).state), 1);

    const claimStart = received.length;
    sendMaze(68, { opType: 6, pos: Number(pickTask.TemplateId) });
    await waitFor(() => received.slice(claimStart).some(packet => packet.clientId === 68 && packet.code === 873)
      && received.slice(claimStart).some(packet => packet.clientId === 68 && packet.code === 115),
    'Guild Maze personal task reward');
    const claimedTasks = gameProto.guildmaze.GuildMazeTaskUpdateMsg.decode(
      received.find((packet, index) => index >= claimStart && packet.clientId === 68 && packet.code === 873).body,
    );
    assert.equal(Number(claimedTasks.task.find(task => Number(task.templateId) === Number(pickTask.TemplateId)).state), 2);
    mazeAccountDb = new DatabaseSync(databasePath, { readOnly: true });
    mazeAccount = JSON.parse(mazeAccountDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    mazeAccountDb.close();
    const mazePickaxe = mazeAccount.inventory.find(item => Number(item.templateId) === -6500);
    assert.equal(Number(mazePickaxe?.count), 2, 'the release task grants its configured Guild Maze pickaxes');
    assert.equal(Number(mazeAccount.guildMaze.taskClaims[String(pickTask.TemplateId)]), 1);

    const duplicateClaimStart = received.length;
    sendMaze(69, { opType: 6, pos: Number(pickTask.TemplateId) });
    await waitFor(() => received.slice(duplicateClaimStart).some(packet => packet.clientId === 0 && packet.code === 111),
      'duplicate Guild Maze task claim rejection');
    mazeAccountDb = new DatabaseSync(databasePath, { readOnly: true });
    const afterDuplicate = JSON.parse(mazeAccountDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(userId).game_state);
    mazeAccountDb.close();
    assert.equal(Number(afterDuplicate.inventory.find(item => Number(item.templateId) === -6500).count), 2);
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally {
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    child.kill('SIGTERM');
    await new Promise(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(resolve, 2000).unref();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
