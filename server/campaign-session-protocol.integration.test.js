'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { registerAndLogin } = require('./test-auth');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];
const WORG_MAP_ID = 1021;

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

async function waitForHealth(baseUrl, child, diagnostics) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`isolated server exited: ${diagnostics()}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated server did not become healthy: ${diagnostics()}`);
}

async function waitForPackets(packets, predicate, child, diagnostics, label) {
  const deadline = Date.now() + 8000;
  while (!predicate(packets)) {
    if (child.exitCode !== null) throw new Error(`isolated server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}; received ${packets.map((p) => p.code).join(',')}; ${diagnostics()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('gateway recovery and Sylph Atoll entry use their native campaign packets', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-campaign-session-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
  const port = await freePort();
  const adminPort = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const received = [];
  const packetErrors = [];
  const worldBossClockPath = path.join(tempRoot, 'world-boss-test-clock.cjs');
  fs.writeFileSync(worldBossClockPath, [
    "const NativeDate = Date;",
    "const fixedNow = NativeDate.parse('2026-12-03T10:00:00Z');",
    'global.Date = class TestDate extends NativeDate {',
    '  constructor(...args) { super(...(args.length ? args : [fixedNow])); }',
    '  static now() { return fixedNow; }',
    '};',
  ].join('\n'));
  const child = spawn(process.execPath, ['--require', worldBossClockPath,
    path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: logDir,
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(port),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const diagnostics = () => output;
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  let socket;

  try {
    await waitForHealth(baseUrl, child, diagnostics);
    const username = `campaign-recovery-${Date.now()}`;
    const loginResponse = await registerAndLogin(baseUrl, username);
    assert.equal(loginResponse.status, 200);
    const { account } = await loginResponse.json();

    const database = new DatabaseSync(databasePath);
    const seededState = {
      tutorialCompletedAt: Date.now(),
      weary: 140,
      gp: 0,
      inventory: [],
      questProgress: { active: [], completed: [10, 20, 30, 40, 45, 50] },
      worgLair: {
        attempts: 1,
        firstClear: true,
        bossDefeated: false,
        activeRun: {
          runId: 'interrupted-worg-run',
          attempt: 1,
          status: 'active',
          clearedNodeIds: [102102, 102103],
          enteredAt: Date.now() - 1000,
        },
      },
      campaignPositions: {
        [WORG_MAP_ID]: { x: 840, y: 640 },
        10002: { x: 640, y: 300 },
      },
    };
    database.prepare(`UPDATE accounts SET nick_name = ?, grade = 80, sex = 1, job = 1,
      head_id = 1, camp = 1, has_character = 1, game_state = ? WHERE user_id = ?`)
      .run('CampaignRecoveryHero', JSON.stringify(seededState), account.userId);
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
        assert.equal(packet.readUInt16BE(4), calculateChecksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) {
        packetErrors.push(error);
      }
    });

    let clientTxKey = DEFAULT_KEY.slice();
    const clientId = 17;
    const send = (code, proto, payload) => {
      const body = proto ? Buffer.from(proto.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodeGamePacket(code, clientId, body, clientTxKey));
    };
    send(20001, gameProto.player.LoginReqMsg, {
      playerId: account.userId,
      ekeys: DEFAULT_KEY,
    });
    clientTxKey = DEFAULT_KEY.slice();
    await waitForPackets(received, (packets) => packets.some((packet) => packet.code === 3),
      child, diagnostics, 'gateway player record');

    const afterGateway = new DatabaseSync(databasePath, { readOnly: true });
    const recoveredState = JSON.parse(afterGateway.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    assert.equal(recoveredState.worgLair.activeRun.status, 'abandoned');
    assert.equal(recoveredState.worgLair.firstClear, true, 'permanent clear history is preserved');
    assert.equal(recoveredState.campaignPositions[WORG_MAP_ID], undefined);
    assert.deepEqual(recoveredState.campaignPositions[10002], { x: 640, y: 300 });
    afterGateway.close();

    const beforeOrphanScene = received.length;
    send(5035, gameProto.player.LoginStateMsg, {
      playerId: account.userId,
      state: 4,
    });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeOrphanScene);
      return replies.some((packet) => packet.code === 134)
        && replies.some((packet) => packet.code === 6
          && Number(gameProto.player.LoginStateMsg.decode(packet.body).state) === 2);
    }, child, diagnostics, 'native campaign finish and city state');

    const afterSceneRecovery = new DatabaseSync(databasePath, { readOnly: true });
    const events = afterSceneRecovery.prepare('SELECT name, details_json FROM events').all()
      .map((row) => ({ name: row.name, details: JSON.parse(row.details_json || '{}') }));
    assert.ok(events.some((event) => event.name === 'orphaned-campaign-scene-recovered'
      && Number(event.details.userId) === Number(account.userId)));
    afterSceneRecovery.close();

    const beforeAtollEntry = received.length;
    send(8694, gameProto.campaign.CampaignReqMsg, { paraInt1: 20000 });
    await waitForPackets(received, (packets) => {
      const replies = packets.slice(beforeAtollEntry);
      return replies.some((packet) => packet.code === 126)
        || (replies.some((packet) => packet.code === 125)
        && replies.some((packet) => packet.code === 21)
        && replies.some((packet) => packet.code === 127));
    }, child, diagnostics, 'Sylph Atoll campaign entry scene');
    const atollReplies = received.slice(beforeAtollEntry);
    const atollRejection = atollReplies.find((packet) => packet.code === 126);
    assert.equal(atollRejection, undefined,
      atollRejection && gameProto.campaign.CampaignNotifyMsg.decode(atollRejection.body).body);
    const atollRoom = gameProto.room.RoomCreatedMsg.decode(
      atollReplies.find((packet) => packet.code === 125).body,
    );
    assert.equal(Number(atollRoom.campignId), 20000);
    const atollEnter = gameProto.room.RoomEnterMsg.decode(
      atollReplies.find((packet) => packet.code === 21).body,
    );
    assert.equal(Number(atollEnter.result), 1);
    const atollNodes = gameProto.campaign.CampaignNodeListMsg.decode(
      atollReplies.find((packet) => packet.code === 127).body,
    );
    assert.ok(atollNodes.node.length > 0, 'Atoll entry returns the release-backed campaign nodes');
    const afterAtollEntry = new DatabaseSync(databasePath, { readOnly: true });
    const atollState = JSON.parse(afterAtollEntry.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    afterAtollEntry.close();
    const atollRun = atollState.releaseCampaignRuns['20000'];
    assert.equal(atollRun.activeRun.status, 'active');
    assert.equal(Number(atollRun.attempts), 1);
    assert.equal(Number(atollState.weary), 120, 'Atoll entry charges the configured 20 stamina');

    const beforeWorldBossInfo = received.length;
    send(8259, gameProto.worldmap.WorldBossMsg, { mapId: 5001 });
    // The 8259 answer must arrive on 4381 (U_C_WORLDBOSS_LOAD): that is
    // the opcode the client dispatches to __worldBossLoadHandler — a 4171
    // alone never reaches the handler (Diego 2026-12-30: the timer stayed
    // 00:00:00 with the patched bundle served). 4171 is still sent too.
    await waitForPackets(received, (packets) => packets.slice(beforeWorldBossInfo)
      .some((packet) => packet.code === 4381), child, diagnostics, 'scheduled World Boss details');
    const worldBossInfo = gameProto.campaign.WorldBossInfoLoadMsg.decode(
      received.slice(beforeWorldBossInfo).find((packet) => packet.code === 4381).body,
    );
    assert.equal(Number(worldBossInfo.campaignId), 5001);
    assert.ok(Number(worldBossInfo.leftTime) >= 0,
      'the local schedule snapshot includes a nonnegative time to the next transition');
    assert.ok(received.slice(beforeWorldBossInfo).some((packet) => packet.code === 4171),
      'the 8259 answer still sends the historical 4171 as well');

    const worldBossStateStart = received.length;
    send(8271, null, {});
    await waitForPackets(received, (packets) => packets.slice(worldBossStateStart)
      .some((packet) => packet.code === 4182), child, diagnostics, 'World Boss entry schedule');
    const worldBossState = gameProto.campaign.WorldBossStateMsg.decode(received.slice(worldBossStateStart)
      .find((packet) => packet.code === 4182).body);
    const bloodfangState = worldBossState.worldBossInfo.find((entry) => Number(entry.campaignId) === 5001);
    assert.ok(bloodfangState, 'the local schedule includes Bloodfang');
    assert.equal(Number(bloodfangState.state), 0,
      'the deterministic test clock falls inside the configured Bloodfang schedule');
    const worldBossGradeDb = new DatabaseSync(databasePath);
    worldBossGradeDb.prepare('UPDATE accounts SET grade = 80 WHERE user_id = ?').run(account.userId);
    worldBossGradeDb.close();
    const worldBossEntryStart = received.length;
    send(8258, gameProto.worldmap.WorldBossMsg, { param1: 5001 });
    await waitForPackets(received, (packets) => packets.slice(worldBossEntryStart)
      .some((packet) => packet.code === 127 || packet.code === 111),
    child, diagnostics, 'World Boss entry request');
    const worldBossEntryPackets = received.slice(worldBossEntryStart);
    const worldBossPrepare = worldBossEntryPackets.find((packet) => packet.code === 157);
    // Entering lands the player in the waiting place and leaves him
    // there: the server starts no fight by itself (Diego, 2026-12-30).
    assert.equal(worldBossPrepare, undefined,
      'World Boss entry starts no fight by itself (157)');
    if (Number(bloodfangState.state) === 0) {
      // Open window: the waiting place (node list) arrived; the player
      // attacks by clicking the boss node (8255), then the battle
      // preparation (157) follows and starts after the client reports
      // its assets loaded (10007).
      const worldBossNodes = worldBossEntryPackets.find((packet) => packet.code === 127);
      assert.ok(worldBossNodes, 'an open scheduled World Boss returns the waiting-place node list');
      const nodeList = gameProto.campaign.CampaignNodeListMsg.decode(worldBossNodes.body);
      assert.ok(nodeList.node.some((node) => Number(node.nodeId) === 500102),
        'the waiting place includes the boss node 500102');
      const worldBossAttackStart = received.length;
      send(8255, gameProto.campaign.CampaignNodeMsg, { campDataId: 500102 });
      await waitForPackets(received, (packets) => packets.slice(worldBossAttackStart)
        .some((packet) => packet.code === 157 || packet.code === 111),
      child, diagnostics, 'World Boss boss-node click');
      const worldBossAttackPackets = received.slice(worldBossAttackStart);
      const worldBossBattlePrepare = worldBossAttackPackets.find((packet) => packet.code === 157);
      if (worldBossBattlePrepare) {
        const worldBossBattle = gameProto.battle.BattlePrepareMsg.decode(worldBossBattlePrepare.body);
        assert.ok(worldBossBattle.heros.length > 0,
          'an open scheduled World Boss returns a native battle preparation with its hero');
        const worldBossLoadStart = received.length;
        send(10007, gameProto.battle.LoadOverMsg, { battleId: worldBossBattle.battleId });
        await waitForPackets(received, (packets) => packets.slice(worldBossLoadStart)
          .some((packet) => packet.code === 156), child, diagnostics,
        'World Boss battle starts after client assets load');
        const worldBossStart = gameProto.battle.BattleStartMsg.decode(received.slice(worldBossLoadStart)
          .find((packet) => packet.code === 156).body);
        assert.equal(Number(worldBossStart.frame), 0,
          'the native battle-start packet initializes the World Boss battle frame');
      } else {
        // Inside the window but the attack is not released yet (the
        // 5-minute countdown): the click is answered with the wait time.
        const attackNotice = worldBossAttackPackets.find((packet) => packet.code === 111);
        assert.ok(attackNotice, 'a not-yet-released World Boss answers the attack with a wait notice');
        assert.match(gameProto.chat.ChatChannelMsg.decode(attackNotice.body).encodeMsg,
          /liberado em/i);
      }
    } else {
      const entryNotice = worldBossEntryPackets.find((packet) => packet.code === 111);
      assert.ok(entryNotice, 'a closed or unbuildable World Boss returns a visible rejection');
      assert.match(gameProto.chat.ChatChannelMsg.decode(entryNotice.body).encodeMsg,
        /opens at|ended|could not be started/i);
    }
    assert.deepEqual(packetErrors, [], 'all encrypted recovery packets decode cleanly');
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', resolve);
      });
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
