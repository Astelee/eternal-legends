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
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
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

test('rune gem socket and remove requests update bag and Rune Hole state live', {
  timeout: 25000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-rune-gems-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const received = [];
  const packetErrors = [];
  const diagnostics = () => `${output}\nreceived codes: ${received.map((packet) => packet.code).join(',')}\nchat: ${received.filter((packet) => packet.code === 111).map((packet) => gameProto.chat.ChatChannelMsg.decode(packet.body).encodeMsg).join(' | ')}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;
  try {
    const base = `http://127.0.0.1:${gamePort}`;
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `runegems-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    const state = {
      ...(account.gameState || {}),
      tutorialCompletedAt: Date.now(),
      runeNum: 490,
      runePowerPoint: 20,
      runePowerPointAt: Date.now(),
      runePointNum: 980,
      runeGemBagCount: 0,
      runeHoles: [{ id: 1, holeId: 1, exp: 0, grade: 0, skill: 0,
        pos: [0, 0, 0, 0, 0], tempSkillId: 0 }],
      inventory: [
        { id: 7001, templateId: 4111006, count: 1, bagType: 25, objectId: 0, pos: 0 },
        { id: 7002, templateId: 4020003, count: 1, bagType: 1, objectId: 0, pos: 0 },
        { id: 7003, templateId: 4155007, count: 1, bagType: 1, objectId: 0, pos: 1 },
        { id: 7004, templateId: 4010001, count: 100, bagType: 1, objectId: 0, pos: 2 },
        { id: 7005, templateId: 2126219, count: 1, bagType: 1, objectId: 0, pos: 3 },
        { id: 7006, templateId: -1000, count: 2115300, bagType: 1, objectId: 0, pos: 4 },
      ],
    };
    db.prepare('UPDATE accounts SET grade = ?, game_state = ? WHERE user_id = ?')
      .run(35, JSON.stringify(state), Number(account.userId));
    db.close();

    socket = new WebSocket(`ws://127.0.0.1:${gamePort}/ws/game`);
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
        received.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload, clientId) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const hasPacket = (from, code, clientId) => received.slice(from)
      .some((packet) => packet.code === code && packet.clientId === clientId);
    const getPacket = (from, code, clientId) => received.slice(from)
      .find((packet) => packet.code === code && packet.clientId === clientId);
    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 1);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => received.some((packet) => packet.code === 3), child, diagnostics, 'player login');

    const initialPlayer = gameProto.player.PlayerMsg.decode(
      received.find((packet) => packet.code === 3).body,
    );
    let expectedRuneShardBalance = 490;
    let start = received.length;
    send(9584, null, {}, 2);
    await waitFor(() => hasPacket(start, 115, 2)
      && hasPacket(start, 4980, 2) && hasPacket(start, 4742, 2),
    child, diagnostics, 'Realm refresh and legacy jewel migration');
    const realmBagPacket = gameProto.item.ItemMovedListMsg.decode(
      getPacket(start, 115, 2).body,
    );
    assert.ok(realmBagPacket.moved.some((entry) => entry.changeType === 25
      && entry.item && entry.item.id === 7003 && entry.item.pos === 1),
    'a valid Realm jewel in the regular bag is moved into the dedicated Rune Gem bag');
    const realmSnapshot = gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 2).body,
    );
    assert.equal(realmSnapshot.info.length, 1, 'a level-35 player receives the first unlocked Realm');
    assert.equal(realmSnapshot.info[0].pos, '0,0,0,0,0');
    const recoveredShardStatus = gameProto.army.LotteryRuneRspMsg.decode(
      getPacket(start, 4742, 2).body,
    );
    assert.equal(recoveredShardStatus.runeChipNum, 2115790,
      'opening Realms recovers the stranded legacy shard stack and refreshes the panel');
    expectedRuneShardBalance = recoveredShardStatus.runeChipNum;

    start = received.length;
    send(5006, gameProto.item.ItemUseMsg, { bagType: 1, pos: 3, count: 1 }, 9);
    await waitFor(() => received.slice(start).some((packet) => packet.code === 115)
      && received.slice(start).some((packet) => packet.code === 3 && packet.clientId === 9)
      && received.slice(start).some((packet) => packet.code === 4742 && packet.clientId === 9),
    child, diagnostics, 'open Jewel Shard Lucky Bag and refresh Realm shard balance');
    const pouchStatus = gameProto.army.LotteryRuneRspMsg.decode(
      received.slice(start).find((packet) => packet.code === 4742 && packet.clientId === 9).body,
    );
    assert.ok(pouchStatus.runeChipNum >= expectedRuneShardBalance + 100
      && pouchStatus.runeChipNum <= expectedRuneShardBalance + 500,
      'the pouch grants the shipped weighted 100–500 Jewel Shard reward');
    expectedRuneShardBalance = pouchStatus.runeChipNum;
    const pouchPlayer = gameProto.player.PlayerMsg.decode(
      received.slice(start).find((packet) => packet.code === 3 && packet.clientId === 9).body,
    );
    assert.equal(pouchPlayer.runeNum, expectedRuneShardBalance,
      'the general player state and Realm panel status carry the same shard total');
    const pouchDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const pouchState = JSON.parse(pouchDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    pouchDb.close();
    assert.equal(pouchState.runeNum, expectedRuneShardBalance);
    assert.equal(pouchState.inventory.some((entry) => entry.id === 7005), false,
      'the used pouch is consumed');
    assert.equal(pouchState.inventory.some((entry) => entry.templateId === -1000), false,
      'the shard reward is not stored as a phantom bag item');

    for (let opPos = 1; opPos <= 5; opPos += 1) {
      start = received.length;
      const clientId = 10 + opPos;
      send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 3, opPos }, clientId);
      await waitFor(() => hasPacket(start, 4980, clientId),
        child, diagnostics, `open Realm socket ${opPos}`);
      const opened = gameProto.army.RuneHoleAllInfoMsg.decode(
        getPacket(start, 4980, clientId).body,
      );
      assert.deepEqual(opened.info[0].pos.split(',').map(Number).slice(0, opPos),
        Array(opPos).fill(-1), `socket ${opPos} is opened in order`);
    }

    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 2 }, 20);
    await waitFor(() => hasPacket(start, 4980, 20) && hasPacket(start, 5150, 20),
    child, diagnostics, 'upgrade Realm level');
    assert.equal(gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 20).body,
    ).info[0].grade, 1);

    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 1 }, 21);
    await waitFor(() => hasPacket(start, 4980, 21),
      child, diagnostics, 'engrave Realm effect');
    const pendingSkill = gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 21).body,
    ).info[0].tempSkillId;
    assert.ok(pendingSkill > 0, 'engraving returns a valid pending effect');

    start = received.length;
    send(9585, gameProto.army.RuneHoleOpMsg, { holeId: 1, op: 4 }, 22);
    await waitFor(() => hasPacket(start, 4980, 22),
      child, diagnostics, 'save Realm effect');
    const savedSkillState = gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 22).body,
    ).info[0];
    assert.equal(savedSkillState.skill, pendingSkill);
    assert.equal(savedSkillState.tempSkillId, 0);

    start = received.length;
    send(8853, gameProto.army.RuneMosReqMsg, {
      runeId: 1, runeIndex: 2, runeStoneId: 4155007, beginPos: 1,
    }, 3);
    await waitFor(() => hasPacket(start, 115, 3)
      && hasPacket(start, 4980, 3) && hasPacket(start, 3, 3),
    child, diagnostics, 'equip migrated Realm jewel and refresh Battle Rating');
    const migratedJewelPlayer = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 3).body,
    );
    assert.equal(migratedJewelPlayer.fightingCapacity - initialPlayer.fightingCapacity, 31,
      'a +30 MATK Realm jewel adds its 1.05 weighted stat value to Battle Rating');
    const migratedJewelHole = gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 3).body,
    );
    assert.equal(migratedJewelHole.info[0].pos, '-1,7003,-1,-1,-1');

    start = received.length;
    send(8856, gameProto.army.RuneUnloadReqMsg, { runeId: 1, index: 2 }, 4);
    await waitFor(() => hasPacket(start, 115, 4)
      && hasPacket(start, 4980, 4) && hasPacket(start, 3, 4),
    child, diagnostics, 'remove migrated Realm jewel and refresh Battle Rating');
    const unloadedJewelPlayer = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 4).body,
    );
    assert.equal(unloadedJewelPlayer.fightingCapacity, initialPlayer.fightingCapacity,
      'removing a Realm jewel removes its contribution from Battle Rating');

    start = received.length;
    send(8853, gameProto.army.RuneMosReqMsg, {
      runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
    }, 2);
    await waitFor(() => hasPacket(start, 115, 2)
      && hasPacket(start, 4980, 2) && hasPacket(start, 113, 2),
    child, diagnostics, 'equip rune gem');
    const equipBagPacket = getPacket(start, 115, 2);
    assert.ok(gameProto.item.ItemMovedListMsg.decode(equipBagPacket.body).moved
      .some((entry) => entry.changeType === 26), 'equipped Rune Gems are sent to the client bag model');
    const equippedPacket = getPacket(start, 4980, 2);
    const equipped = gameProto.army.RuneHoleAllInfoMsg.decode(equippedPacket.body);
    assert.equal(equipped.info[0].pos, '7001,-1,-1,-1,-1');

    const afterEquipDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const afterEquip = JSON.parse(afterEquipDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    afterEquipDb.close();
    assert.equal(afterEquip.inventory[0].bagType, 26);
    assert.equal(afterEquip.inventory[0].pos, 0);

    start = received.length;
    send(8856, gameProto.army.RuneUnloadReqMsg, { runeId: 1, index: 1 }, 3);
    await waitFor(() => hasPacket(start, 115, 3) && hasPacket(start, 4980, 3),
    child, diagnostics, 'remove rune gem');
    const removedPacket = getPacket(start, 4980, 3);
    const removed = gameProto.army.RuneHoleAllInfoMsg.decode(removedPacket.body);
    assert.equal(removed.info[0].pos, '-1,-1,-1,-1,-1');

    const persistedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const persisted = JSON.parse(persistedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    persistedDb.close();
    const restoredOriginalGem = persisted.inventory.find((entry) => entry.id === 7001);
    assert.equal(restoredOriginalGem.bagType, 25);
    assert.equal(restoredOriginalGem.pos, 0);

    start = received.length;
    send(8853, gameProto.army.RuneMosReqMsg, {
      runeId: 1, runeIndex: 1, runeStoneId: 4155007, beginPos: 1,
    }, 5);
    await waitFor(() => hasPacket(start, 115, 5)
      && hasPacket(start, 4980, 5) && hasPacket(start, 3, 5),
    child, diagnostics, 'replace an equipped Realm jewel');
    const replacedHole = gameProto.army.RuneHoleAllInfoMsg.decode(
      getPacket(start, 4980, 5).body,
    );
    assert.equal(replacedHole.info[0].pos, '7003,-1,-1,-1,-1');
    const replacedPlayer = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 5).body,
    );
    assert.equal(replacedPlayer.fightingCapacity - initialPlayer.fightingCapacity, 31);
    const replacementBag = gameProto.item.ItemMovedListMsg.decode(
      getPacket(start, 115, 5).body,
    );
    assert.ok(replacementBag.moved.some((entry) => entry.changeType === 25
      && entry.item && entry.item.id === 7001 && entry.item.pos === 0),
    'replacement returns the old jewel to the lowest available Rune Gem bag slot');

    start = received.length;
    send(8856, gameProto.army.RuneUnloadReqMsg, { runeId: 1, index: 1 }, 6);
    await waitFor(() => hasPacket(start, 115, 6)
      && hasPacket(start, 4980, 6) && hasPacket(start, 3, 6),
    child, diagnostics, 'remove replacement jewel');
    const afterReplacementUnload = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 6).body,
    );
    assert.equal(afterReplacementUnload.fightingCapacity, initialPlayer.fightingCapacity);

    start = received.length;
    send(8857, gameProto.army.LotteryRuneReqMsg, { op: 1 }, 4);
    await waitFor(() => hasPacket(start, 4742, 4),
      child, diagnostics, 'Rune Gem energy and pity status');
    const status = gameProto.army.LotteryRuneRspMsg.decode(
      getPacket(start, 4742, 4).body,
    );
    assert.equal(status.powerPointNum, 70,
      'Rune energy combines the 20 stored points with 50 energy recovered from the legacy item');
    assert.equal(status.runeChipNum, expectedRuneShardBalance);
    assert.equal(status.runePointNum, 980);

    start = received.length;
    send(8857, gameProto.army.LotteryRuneReqMsg, { op: 2 }, 5);
    await waitFor(() => hasPacket(start, 115, 5) && hasPacket(start, 4742, 5),
    child, diagnostics, 'single Rune Gem draw');
    const drawResponse = gameProto.army.LotteryRuneRspMsg.decode(
      getPacket(start, 4742, 5).body,
    );
    assert.equal(drawResponse.powerPointNum, 60);
    assert.equal(drawResponse.runePointNum, 0, 'the 1,000-point milestone resets pity progress');
    const drawBag = gameProto.item.ItemMovedListMsg.decode(
      getPacket(start, 115, 5).body,
    );
    assert.ok(drawBag.moved.some((entry) => entry.changeType === 25 && entry.item && entry.item.pos === 2),
      'drawn Rune Gems are included in the Rune bag delta');
    const drawTemplateId = drawBag.moved.find((entry) => entry.changeType === 25
      && entry.item && entry.item.pos === 2).item.templateId;
    const itemRowsPath = path.join(path.resolve(__dirname, '..'), 'res', 'release', 'config');
    const itemRowsFile = fs.readdirSync(itemRowsPath)
      .find((entry) => entry.startsWith('t_s_itemtemplate-') && entry.endsWith('.json'));
    const itemRows = JSON.parse(fs.readFileSync(path.join(itemRowsPath, itemRowsFile), 'utf8')).t_s_itemtemplate;
    const drawnTemplate = itemRows.find((entry) => Number(entry.TemplateId) === drawTemplateId);
    assert.ok(Number(drawnTemplate && drawnTemplate.Profile) >= 4,
      'reaching the pity threshold grants a high-profile Rune Gem');

    start = received.length;
    send(5006, gameProto.item.ItemUseMsg, { bagType: 1, pos: 0, count: 1 }, 6);
    await waitFor(() => hasPacket(start, 115, 6) && hasPacket(start, 4742, 6),
    child, diagnostics, 'Rune Gem energy item use');
    const energyResponse = gameProto.army.LotteryRuneRspMsg.decode(
      getPacket(start, 4742, 6).body,
    );
    assert.equal(energyResponse.powerPointNum, 60,
      'using the potion transfers its 50 reserved points into stored energy without double-counting');
    const energyBag = gameProto.item.ItemMovedListMsg.decode(
      getPacket(start, 115, 6).body,
    );
    assert.ok(energyBag.moved.some((entry) => entry.changeType === 1 && entry.changePos === 0),
      'consuming energy sends the potion slot update');

    start = received.length;
    send(8855, gameProto.army.RuneStoneUpReqMsg, {
      pos: 0, id: 7001, runeNum: 75, bagType: 25, runeId: 1,
    }, 7);
    await waitFor(() => hasPacket(start, 115, 7) && hasPacket(start, 3, 7),
    child, diagnostics, 'Rune Gem strengthen');
    const strengthenBag = gameProto.item.ItemMovedListMsg.decode(
      getPacket(start, 115, 7).body,
    );
    assert.equal(strengthenBag.moved.find((entry) => entry.changeType === 25
      && entry.item && entry.item.id === 7001).item.strengthenGrade, 1);
    const strengthenPlayer = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 7).body,
    );
    assert.equal(strengthenPlayer.runeNum, expectedRuneShardBalance - 75);

    start = received.length;
    send(8854, gameProto.army.RuneResolveReqMsg, { pos: '0' }, 8);
    await waitFor(() => hasPacket(start, 4260, 8)
      && hasPacket(start, 115, 8) && hasPacket(start, 3, 8),
    child, diagnostics, 'Rune Gem resolve');
    assert.equal(gameProto.store.SmithResolveRspMsg.decode(
      getPacket(start, 4260, 8).body,
    ).result, true);
    const resolvedPlayer = gameProto.player.PlayerMsg.decode(
      getPacket(start, 3, 8).body,
    );
    assert.equal(resolvedPlayer.runeNum, expectedRuneShardBalance + 15,
      'decomposition returns 90 Rune Shards from this release gem’s base stat and strengthen cost');
    const resolvedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'), { readOnly: true });
    const resolvedState = JSON.parse(resolvedDb.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
      .get(Number(account.userId)).game_state);
    resolvedDb.close();
    assert.equal(resolvedState.inventory.some((entry) => entry.id === 7001), false);
    assert.equal(resolvedState.inventory.some((entry) => entry.templateId === 4020003), false);
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    if (child.exitCode === null) {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill();
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
