'use strict';

const test = require('node:test');
const { registerAndLogin } = require('./test-auth');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const gameProto = globalThis.com.road.yishi.proto;
const DEFAULT_KEY = [174, 191, 86, 120, 171, 205, 239, 241];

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
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(predicate, child, diagnostics, label) {
  const deadline = Date.now() + 12000;
  while (!(await predicate())) {
    if (child.exitCode !== null) throw new Error(`server exited during ${label}: ${diagnostics()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${diagnostics()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('profile, Fashion Book, level gift, and Troops panels use bundled client packet flows', {
  timeout: 25000,
}, async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-troops-protocol-'));
  const dataDir = path.join(tempRoot, 'data');
  const logDir = path.join(tempRoot, 'logs');
  const databasePath = path.join(dataDir, 'game.sqlite');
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${baseUrl}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'health endpoint');
    const response = await registerAndLogin(baseUrl, 'troops-protocol-smoke');
    assert.equal(response.status, 200);
    const { account } = await response.json();

    const database = new DatabaseSync(databasePath);
    database.prepare('UPDATE accounts SET grade = 6, game_state = ? WHERE user_id = ?').run(
      JSON.stringify({
        tutorialCompletedAt: Date.now(),
        buildings: [
          { buildingId: 1, templateId: 90106, level: 6 },
          { buildingId: 4, templateId: 40203, level: 3 },
          { buildingId: 6, templateId: 120106, level: 6 },
        ],
        troopStock: [{ templateId: 10101, count: 400 }],
        curPopulation: 400,
        gold: 1000000,
        balens: 100,
        boundBalens: 1000,
      }),
      account.userId,
    );
    database.close();

    socket = new WebSocket(`ws://127.0.0.1:${port}/ws/game`);
    socket.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const rxKey = DEFAULT_KEY.slice();
    socket.addEventListener('message', (event) => {
      try {
        const packet = transformPacket(Buffer.from(event.data), rxKey, false);
        assert.equal(packet.readUInt16BE(0), 29099);
        assert.equal(packet.readUInt16BE(2), packet.length);
        assert.equal(packet.readUInt16BE(4), checksum(packet));
        received.push({ code: packet.readUInt16BE(6), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });

    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, 51, body, txKey));
    };
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY });
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');
    const initialPlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(initialPlayer.fightingCapacity), 362,
      'an empty formation keeps the hero and active Guard baseline without adding troop stock');
    assert.equal(Number(initialPlayer.bagCount), 0,
      'PlayerMsg.bagCount starts at zero purchased slots; the client adds the configured base capacity');
    assert.equal(Boolean(initialPlayer.autoRecruit), false,
      'new characters start with automatic recruitment disabled');

    const beforeAutoRecruit = received.length;
    send(9586, gameProto.army.AutoRecruitMsg, { autoRecruit: true });
    await waitFor(() => received.slice(beforeAutoRecruit).some((packet) => packet.code === 3),
      child, diagnostics, 'Barracks automatic recruitment setting');
    const autoRecruitPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(beforeAutoRecruit).find((packet) => packet.code === 3).body,
    );
    assert.equal(Boolean(autoRecruitPlayer.autoRecruit), true,
      'the server acknowledges the setting through the native PlayerMsg field');
    const autoRecruitDb = new DatabaseSync(databasePath, { readOnly: true });
    const autoRecruitState = JSON.parse(autoRecruitDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    autoRecruitDb.close();
    assert.equal(autoRecruitState.autoRecruit, true,
      'automatic recruitment persists in the isolated SQL character profile');

    const beforeDisableAutoRecruit = received.length;
    send(9586, gameProto.army.AutoRecruitMsg, { autoRecruit: false });
    await waitFor(() => received.slice(beforeDisableAutoRecruit).some((packet) => packet.code === 3),
      child, diagnostics, 'Barracks automatic recruitment disable');
    const disabledAutoRecruitPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(beforeDisableAutoRecruit).find((packet) => packet.code === 3).body,
    );
    assert.equal(Boolean(disabledAutoRecruitPlayer.autoRecruit), false,
      'the setting can be switched back off');

    const beforeBagPurchase = received.length;
    send(5010, gameProto.player.PayTypeMsg, { payType: 0, property1: 7, type: 0 });
    await waitFor(() => received.slice(beforeBagPurchase).some((packet) => packet.code === 3),
      child, diagnostics, 'native player inventory expansion');
    const purchasedBagPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(beforeBagPurchase).find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(purchasedBagPlayer.bagCount), 35,
      'seven purchased rows unlock 35 native player inventory slots');
    assert.equal(Number(purchasedBagPlayer.point), 100,
      'bound-first payment preserves regular Balens when bound Balens cover the price');
    assert.equal(Number(purchasedBagPlayer.giftToken), 440,
      'the client receives the reduced bound-Balens balance live');
    const bagDb = new DatabaseSync(databasePath, { readOnly: true });
    const purchasedBagState = JSON.parse(bagDb.prepare(
      'SELECT game_state FROM accounts WHERE user_id = ?',
    ).get(account.userId).game_state);
    bagDb.close();
    assert.equal(Number(purchasedBagState.bagCount), 35,
      'the expanded capacity persists on the character profile');
    assert.equal(Number(purchasedBagState.boundBalens), 440);

    const beforeOverLimitBagPurchase = received.length;
    send(5010, gameProto.player.PayTypeMsg, { payType: 0, property1: 68, type: 0 });
    await waitFor(() => received.slice(beforeOverLimitBagPurchase).some((packet) => packet.code === 3),
      child, diagnostics, 'bag expansion limit rejection');
    const rejectedBagPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(beforeOverLimitBagPurchase).find((packet) => packet.code === 3).body,
    );
    assert.equal(Number(rejectedBagPlayer.bagCount), 35,
      'a request exceeding the configured 370 purchased-slot limit changes nothing');

    const beforeCosmetics = received.length;
    send(9092, gameProto.avatar.AvatarInfoReq, {});
    send(8810, null, null);
    await waitFor(() => received.slice(beforeCosmetics).some((packet) => packet.code === 863)
      && received.slice(beforeCosmetics).some((packet) => packet.code === 4729),
    child, diagnostics, 'native avatar and frame-list baselines');
    const avatarBaseline = gameProto.avatar.AvatarInfoRes.decode(
      received.slice(beforeCosmetics).find((packet) => packet.code === 863).body,
    );
    const frameBaseline = gameProto.frame.FrameInfoMsgList.decode(
      received.slice(beforeCosmetics).find((packet) => packet.code === 4729).body,
    );
    assert.deepEqual(avatarBaseline.unlockAvatar, []);
    assert.equal(Number(avatarBaseline.usingAvatar), 0);
    assert.equal(Number(frameBaseline.op), 0);
    assert.deepEqual(frameBaseline.frames, []);

    const beforeFashionBook = received.length;
    send(8625, null, null);
    await waitFor(() => received.slice(beforeFashionBook).some((packet) => packet.code === 4542),
      child, diagnostics, 'Fashion Book info request');
    const fashionBook = gameProto.fashion.FashionMsg.decode(
      received.slice(beforeFashionBook).find((packet) => packet.code === 4542).body,
    );
    assert.deepEqual(fashionBook.info, []);
    assert.deepEqual(fashionBook.fashionIds, []);

    const beforeLevelGift = received.length;
    send(8784, gameProto.active.GradePacketReq, { op: 1, grade: 0 });
    await waitFor(() => received.slice(beforeLevelGift).some((packet) => packet.code === 4699),
      child, diagnostics, 'local Welfare level-gift initialization');
    const gradePacket = gameProto.active.GradePacketRsp.decode(
      received.slice(beforeLevelGift).find((packet) => packet.code === 4699).body,
    );
    assert.deepEqual(gradePacket.allPacket, [],
      'missing server-generated offer rows are represented as an empty native list');
    assert.equal(Number(gradePacket.receiveSite), 0);
    assert.equal(Number(gradePacket.buySite), 0);

    const beforeUnavailablePurchase = received.length;
    send(8784, gameProto.active.GradePacketReq, { op: 3, grade: 1 });
    await waitFor(() => received.slice(beforeUnavailablePurchase).some((packet) => packet.code === 4700),
      child, diagnostics, 'non-mutating response to an unavailable level-gift purchase');
    const unavailablePurchaseReplies = received.slice(beforeUnavailablePurchase);
    assert.deepEqual(unavailablePurchaseReplies.map((packet) => packet.code), [4700],
      'an unavailable offer receives only the native unchanged-state acknowledgement');
    const gradeReceipt = gameProto.active.GradeReceiveRsp.decode(unavailablePurchaseReplies[0].body);
    assert.equal(Number(gradeReceipt.receiveSite), 0);
    assert.equal(Number(gradeReceipt.buySite), 0);

    const beforeLoad = received.length;
    send(8224, gameProto.player.PlayerDataMsg, { castle: true, army: true });
    await waitFor(() => received.slice(beforeLoad).some((packet) => packet.code === 150)
      && received.slice(beforeLoad).some((packet) => packet.code === 100),
    child, diagnostics, 'native army and reserve troop payloads');
    const heroRecord = gameProto.army.ArmyMsg.decode(
      received.slice(beforeLoad).find((packet) => packet.code === 150).body,
    );
    assert.equal(Number(heroRecord.simpleHeroInfo.totalConatArmy), 100,
      'level-1 template Charisma initializes the Troop Count capacity');
    const stockRecord = gameProto.army.ArmyPawnUpdatedMsg.decode(
      received.slice(beforeLoad).find((packet) => packet.code === 100).body,
    );
    assert.deepEqual(stockRecord.armyPawn.map(({ tempateId, ownPawns }) => [
      Number(tempateId), Number(ownPawns),
    ]), [[10101, 400]], 'a grade-3 Barracks only exposes the Lancer row');

    const beforeBarracksUpgrade = received.length;
    send(8203, gameProto.building.BuildingOptionReqMsg, { buildingId: 4 });
    await waitFor(() => received.slice(beforeBarracksUpgrade).some((packet) => packet.code === 4130)
      && received.slice(beforeBarracksUpgrade).some((packet) => packet.code === 100),
    child, diagnostics, 'Barracks upgrade and newly unlocked troop rows');
    const barracksUpgradePackets = received.slice(beforeBarracksUpgrade);
    const unlockedStock = gameProto.army.ArmyPawnUpdatedMsg.decode(
      barracksUpgradePackets.find((packet) => packet.code === 100).body,
    );
    assert.deepEqual(unlockedStock.armyPawn.map(({ tempateId, ownPawns }) => [
      Number(tempateId), Number(ownPawns),
    ]), [[10201, 0], [10101, 400]],
    'Barracks level 4 unlocks Hunter immediately using the native empty-stock row');

    const beforeHunterRecruit = received.length;
    send(5155, gameProto.army.ArmyPawnInfoMsg, { tempateId: 10201, ownPawns: 5 });
    await waitFor(() => received.slice(beforeHunterRecruit).some((packet) => packet.code === 100),
      child, diagnostics, 'recruiting the newly unlocked Hunter');
    const recruitedStock = gameProto.army.ArmyPawnUpdatedMsg.decode(
      received.slice(beforeHunterRecruit).find((packet) => packet.code === 100).body,
    );
    assert.equal(Number(recruitedStock.armyPawn.find(({ tempateId }) => (
      Number(tempateId) === 10201
    )).ownPawns), 5);

    const beforeAssignment = received.length;
    const battleRatingBeforeAssignment = Number(gameProto.player.PlayerMsg.decode(
      received.slice().reverse().find((packet) => packet.code === 3).body,
    ).fightingCapacity);
    send(5156, gameProto.army.ArmyPawnInfoMsg, { sites: 0, tempateId: 10101, ownPawns: 100 });
    await waitFor(() => received.slice(beforeAssignment).some((packet) => packet.code === 93)
      && received.slice(beforeAssignment).some((packet) => packet.code === 100)
      && received.slice(beforeAssignment).some((packet) => packet.code === 3)
      && received.slice(beforeAssignment).some((packet) => packet.code === 113),
    child, diagnostics, 'native formation acknowledgement and reserve refresh');
    const replies = received.slice(beforeAssignment);
    const requiredReplies = [93, 100, 3, 4471, 113];
    let lastRequiredReply = -1;
    for (const code of requiredReplies) {
      const index = replies.findIndex((packet, packetIndex) => packetIndex > lastRequiredReply
        && packet.code === code);
      assert.notEqual(index, -1, `native troop update includes response ${code} in order`);
      lastRequiredReply = index;
    }
    const refreshedPlayer = gameProto.player.PlayerMsg.decode(replies.find((packet) => packet.code === 3).body);
    const refreshedHero = gameProto.army.SimpleHeroInfoMsg.decode(replies.find((packet) => packet.code === 113).body);
    assert.equal(Number(refreshedPlayer.fightingCapacity) - battleRatingBeforeAssignment, 108,
      'the live Battle Rating adds the 100 deployed troops and this Lancer formation’s eight-point stat contribution');
    assert.equal(Number(refreshedHero.fightingCapacity), Number(refreshedPlayer.fightingCapacity));
    const formation = gameProto.army.ArmyEditRspMsg.decode(
      replies.find((packet) => packet.code === 93).body,
    );
    assert.equal(Number(formation.armyPawn[0].ownPawns), 100);
    const remaining = gameProto.army.ArmyPawnUpdatedMsg.decode(
      replies.find((packet) => packet.code === 100).body,
    );
    assert.equal(Number(remaining.armyPawn[0].ownPawns), 300);

    const beforeRemoval = received.length;
    const battleRatingBeforeRemoval = Number(gameProto.player.PlayerMsg.decode(
      received.slice().reverse().find((packet) => packet.code === 3).body,
    ).fightingCapacity);
    send(5156, gameProto.army.ArmyPawnInfoMsg, { sites: 0, tempateId: 10101, ownPawns: 0 });
    await waitFor(() => received.slice(beforeRemoval).some((packet) => packet.code === 93)
      && received.slice(beforeRemoval).some((packet) => packet.code === 100)
      && received.slice(beforeRemoval).some((packet) => packet.code === 3)
      && received.slice(beforeRemoval).some((packet) => packet.code === 113),
    child, diagnostics, 'live formation removal and Battle Rating refresh');
    const removalReplies = received.slice(beforeRemoval);
    lastRequiredReply = -1;
    for (const code of requiredReplies) {
      const index = removalReplies.findIndex((packet, packetIndex) => packetIndex > lastRequiredReply
        && packet.code === code);
      assert.notEqual(index, -1, `native troop removal includes response ${code} in order`);
      lastRequiredReply = index;
    }
    const removalPlayer = gameProto.player.PlayerMsg.decode(removalReplies.find((packet) => packet.code === 3).body);
    const removalHero = gameProto.army.SimpleHeroInfoMsg.decode(removalReplies.find((packet) => packet.code === 113).body);
    assert.equal(Number(removalPlayer.fightingCapacity), Number(initialPlayer.fightingCapacity));
    assert.equal(Number(removalHero.fightingCapacity), Number(initialPlayer.fightingCapacity));

    const verify = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const saved = JSON.parse(verify.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId).game_state);
      assert.deepEqual(saved.armyPawns, []);
      assert.deepEqual(saved.troopStock, [
        { templateId: 10101, count: 400 },
        { templateId: 10201, count: 5 },
      ]);
    } finally { verify.close(); }

    const beforeTroopUpgrade = received.length;
    send(5158, gameProto.army.ArmyPawnInfoMsg, { tempateId: 10101 });
    await waitFor(() => received.slice(beforeTroopUpgrade).some((packet) => packet.code === 116)
      && received.slice(beforeTroopUpgrade).some((packet) => packet.code === 100)
      && received.slice(beforeTroopUpgrade).some((packet) => packet.code === 3)
      && received.slice(beforeTroopUpgrade).some((packet) => packet.code === 109),
    child, diagnostics, 'Lancer troop-level upgrade');
    const upgradeReplies = received.slice(beforeTroopUpgrade);
    const upgradedPawn = gameProto.army.ArmyPawnInfoMsg.decode(
      upgradeReplies.find((packet) => packet.code === 116).body,
    );
    assert.equal(Number(upgradedPawn.tempateId), 10102,
      'the native acknowledgement switches the Lancer model to its next shipped template');
    assert.equal(Number(upgradedPawn.ownPawns), 400,
      'all reserve Lancers retain their count after upgrading');
    const upgradedStock = gameProto.army.ArmyPawnUpdatedMsg.decode(
      upgradeReplies.find((packet) => packet.code === 100).body,
    );
    assert.ok(upgradedStock.armyPawn.some((pawn) => Number(pawn.tempateId) === 10102
      && Number(pawn.ownPawns) === 400));
    const upgradedGold = gameProto.castle.CastleYieldMsg.decode(
      upgradeReplies.find((packet) => packet.code === 109).body,
    );
    assert.ok(Number(upgradedGold.goldTotalCount) < 1000000,
      'the configured Gold cost is reflected in the live city-resource state');
    const upgradeDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const savedUpgrade = JSON.parse(upgradeDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId).game_state);
      assert.equal(savedUpgrade.troopLevels['101'], 10102);
      assert.ok(savedUpgrade.troopStock.some((entry) => entry.templateId === 10102 && entry.count === 400));
      assert.ok(savedUpgrade.gold < 1000000);
    } finally { upgradeDb.close(); }

    const beforeTroopDismissal = received.length;
    send(5157, gameProto.army.ArmyPawnInfoMsg, { tempateId: 10102, ownPawns: 50 });
    await waitFor(() => received.slice(beforeTroopDismissal).some((packet) => packet.code === 100)
      && received.slice(beforeTroopDismissal).some((packet) => packet.code === 3),
    child, diagnostics, 'dismissing upgraded reserve Lancers');
    const dismissedStock = gameProto.army.ArmyPawnUpdatedMsg.decode(
      received.slice(beforeTroopDismissal).find((packet) => packet.code === 100).body,
    );
    assert.ok(dismissedStock.armyPawn.some((pawn) => Number(pawn.tempateId) === 10102
      && Number(pawn.ownPawns) === 350));
    const dismissalDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const savedDismissal = JSON.parse(dismissalDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(account.userId).game_state);
      assert.ok(savedDismissal.troopStock.some((entry) => entry.templateId === 10102 && entry.count === 350));
      assert.ok(savedDismissal.troopStock.some((entry) => entry.templateId === 10201 && entry.count === 5));
    } finally { dismissalDb.close(); }

    assert.deepEqual(packetErrors, []);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2500))]);
    }
    if (child.exitCode === null) child.kill('SIGKILL');
    await exited;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
