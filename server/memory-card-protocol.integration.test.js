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
const MEMORY_CARD_KEY_ITEM_ID = 2131060;
const GAME_BOX_REWARD_ITEM_ID = 2275150;
const { isoWeekIsOdd, localDayKey } = require('./game-box');
const { startSudokuGame } = require('./sudoku-game');
const GAME_BOX_TEST_WEEKDAY = Number(process.env.WARTUNE_TEST_LOCAL_WEEKDAY || 4);

function gameBoxOpenForTestDay(row, weekday, now = Date.now()) {
  if (!row) return false;
  const type = Number(row.Type);
  const weekOpen = type === 1 || (type === 2 && isoWeekIsOdd(now))
    || (type === 3 && !isoWeekIsOdd(now));
  const openDays = String(row.OpenTime || '').split(',').map(Number);
  return Number(row.GameCount) > 0 && weekOpen && openDays.includes(weekday);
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

test('memory-card event opens, awards matching pairs, consumes key or Balens, and refreshes safely', {
  timeout: 30000,
}, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wartune-memory-card-'));
  const [gamePort, adminPort] = await Promise.all([freePort(), freePort()]);
  const base = `http://127.0.0.1:${gamePort}`;
  const child = spawn(process.execPath, [
    '--require', path.join(__dirname, 'test-force-weekday.js'), path.join(__dirname, 'index.js'),
  ], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      WARTUNE_DATA_DIR: dataDir,
      WARTUNE_LOG_DIR: path.join(dataDir, 'logs'),
      WARTUNE_HOST: '127.0.0.1',
      WARTUNE_PORT: String(gamePort),
      WARTUNE_ADMIN_PORT: String(adminPort),
      WARTUNE_TEST_LOCAL_WEEKDAY: String(GAME_BOX_TEST_WEEKDAY),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const packets = [];
  const packetErrors = [];
  const diagnostics = () => `${output}\npacket errors: ${packetErrors.map((error) => error.message).join('; ')}`;
  let socket;

  try {
    await waitFor(async () => {
      try { return (await fetch(`${base}/health`)).ok; } catch { return false; }
    }, child, diagnostics, 'game health endpoint');
    const login = await registerAndLogin(base, `memorycard-${Date.now()}`);
    assert.equal(login.status, 200);
    const { account } = await login.json();
    const db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    db.prepare(`UPDATE accounts SET has_character = 1, nick_name = ?, grade = 30, job = 1, sex = 1,
      game_state = ? WHERE user_id = ?`).run('MemoryCardProbe', JSON.stringify({
      tutorialCompletedAt: Date.now(),
      balens: 1000,
      inventory: [{ id: 1, templateId: MEMORY_CARD_KEY_ITEM_ID, count: 1,
        bagType: 1, objectId: 0, pos: 0, bind: true }],
    }), Number(account.userId));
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
        packets.push({ code: packet.readUInt16BE(6), clientId: packet.readInt32BE(8), body: packet.subarray(20) });
      } catch (error) { packetErrors.push(error); }
    });
    let txKey = DEFAULT_KEY.slice();
    const send = (code, type, payload, clientId) => {
      const body = type ? Buffer.from(type.encode(payload).finish()) : Buffer.alloc(0);
      socket.send(encodePacket(code, clientId, body, txKey));
    };
    const stateFromDb = () => {
      const database = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
      const row = database.prepare('SELECT game_state FROM accounts WHERE user_id = ?')
        .get(Number(account.userId));
      database.close();
      return JSON.parse(row.game_state);
    };
    const response = (fromIndex, code = 4301) => {
      const packet = packets.slice(fromIndex).find((entry) => entry.code === code);
      assert.ok(packet, `missing response code ${code}; ${diagnostics()}`);
      return packet;
    };

    send(20001, gameProto.player.LoginReqMsg, { playerId: account.userId, ekeys: DEFAULT_KEY }, 71);
    txKey = DEFAULT_KEY.slice();
    await waitFor(() => packets.some((packet) => packet.code === 3)
      && packets.some((packet) => packet.code === 4300)
      && packets.some((packet) => packet.code === 814), child, diagnostics, 'gateway login and game-box/event state');
    const boxState = gameProto.gamebox.GameBoxInfoRes.decode(response(0, 814).body);
    assert.equal(boxState.gameInfo[1], 0);
    assert.equal(boxState.gameInfo[2], 0);
    const announced = gameProto.NewMemoryCardState.decode(response(0, 4300).body);
    assert.equal(announced.isOpen, true);

    const configVersion = process.env.CLIENT_PROTOCOL_VERSION === '4.2.0.0' ? '4.2.0.0' : '4.1.12';
    const configMap = JSON.parse(fs.readFileSync(
      path.join(__dirname, 'data', `release-config-map-${configVersion}.json`), 'utf8',
    ));
    const gameBoxFile = path.resolve(__dirname, '..', configMap['res/release/config/t_s_gamebox.json']);
    const gameBoxRows = JSON.parse(fs.readFileSync(gameBoxFile, 'utf8')).t_s_gamebox;
    const cardFlipRow = gameBoxRows.find((row) => Number(row.TemplateID) === 1);
    const expectedGameBoxOpen = gameBoxOpenForTestDay(cardFlipRow, GAME_BOX_TEST_WEEKDAY);
    let start = packets.length;
    send(9075, gameProto.gamebox.GameBoxStartReq, { gameType: 1 }, 79);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 814)
      && (packets.slice(start).some((packet) => packet.code === 381)
        || packets.slice(start).some((packet) => packet.code === 111)), child, diagnostics,
    'game-box schedule response');
    const updatedBoxInfo = gameProto.gamebox.GameBoxInfoRes.decode(response(start, 814).body);
    if (expectedGameBoxOpen) {
      assert.equal(gameProto.player.CommonMsg.decode(response(start, 381).body).param1, 1);
      assert.equal(updatedBoxInfo.gameInfo[1], 1);
      start = packets.length;
      send(5444, gameProto.carnival.MemoryCardMsg, { op: 1 }, 80);
      await waitFor(() => packets.slice(start).some((packet) => packet.code === 194), child, diagnostics,
        'Card Flip board initialization');
      assert.equal(gameProto.carnival.MemoryCardMsg.decode(response(start, 194).body).cards.length, 24);
    } else {
      assert.equal(updatedBoxInfo.gameInfo[1], 0);
      assert.match(gameProto.chat.ChatChannelMsg.decode(response(start, 111).body).encodeMsg, /closed today/i);
    }

    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 1 }, 72);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4300)
      && packets.slice(start).some((packet) => packet.code === 4301), child, diagnostics, 'event open');
    assert.equal(gameProto.NewMemoryCardState.decode(response(start, 4300).body).isOpen, true);
    let data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.freeStep, 15);
    assert.equal(data.buyStep, 0);

    let persisted = stateFromDb();
    const normalPair = persisted.memoryCard.board.find((card) => card.pairId !== 'special').pairId;
    let positions = persisted.memoryCard.board.map((card, index) => ({ card, index }))
      .filter(({ card }) => card.pairId === normalPair).map(({ index }) => index);
    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 2, value1: positions[0], value2: positions[1] }, 73);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4301)
      && packets.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'matched reward and live bag update');
    data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.isMatch, true);
    assert.equal(data.freeStep, 14, 'one pair selection costs one step');
    assert.equal(data.posInfo.split(',').length, 2);
    assert.notEqual(data.dropInfo, '');
    persisted = stateFromDb();
    const matchedItemId = persisted.memoryCard.board[positions[0]].itemId;
    assert.ok(persisted.inventory.some((item) => Number(item.templateId) === matchedItemId));

    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 3 }, 74);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4301)
      && packets.slice(start).some((packet) => packet.code === 115), child, diagnostics, 'memory-card key purchase');
    data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.buyStep, 10);
    assert.equal(data.buyCount, 1);
    persisted = stateFromDb();
    assert.equal(persisted.inventory.some((item) => Number(item.templateId) === MEMORY_CARD_KEY_ITEM_ID), false);

    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 3 }, 75);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4301)
      && packets.slice(start).some((packet) => packet.code === 3), child, diagnostics, 'Balens purchase and live player update');
    data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.buyStep, 20);
    assert.equal(data.buyCount, 2);
    assert.equal(gameProto.player.PlayerMsg.decode(response(start, 3).body).point, 900);

    persisted = stateFromDb();
    positions = persisted.memoryCard.board.map((card, index) => ({ card, index }))
      .filter(({ card }) => card.pairId === 'special').map(({ index }) => index);
    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 2, value1: positions[0], value2: positions[1] }, 76);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4301), child, diagnostics, 'special pair');
    data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.canRefresh, true);

    const memoryConfigFile = fs.readdirSync(path.resolve(__dirname, '../res/release/config'))
      .find((name) => name.startsWith('t_s_memorycard-'));
    const releaseMemoryRows = JSON.parse(fs.readFileSync(
      path.resolve(__dirname, '../res/release/config', memoryConfigFile), 'utf8',
    )).t_s_memorycard;
    const specialReleaseRow = releaseMemoryRows.find((row) => Number(row.Type) === 2);
    const customNormalRows = releaseMemoryRows.filter((row) => Number(row.Type) === 1
      && !(Number(row.ItemId) === Number(specialReleaseRow.ItemId)
        && Number(row.ItemNum) === Number(specialReleaseRow.ItemNum))).slice(0, 9);
    assert.equal(customNormalRows.length, 9);
    const customRewardPool = [...customNormalRows, specialReleaseRow].map((row) => ({
      type: 'item', templateId: Number(row.ItemId), count: Number(row.ItemNum),
    }));
    const scheduleStart = Date.now() - 5_000;
    const scheduleEnd = Date.now() + 120_000;
    const adminBase = `http://127.0.0.1:${adminPort}`;
    start = packets.length;
    const calendarSave = await fetch(`${adminBase}/api/admin/event-calendar/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Memory Flips integration schedule',
        description: 'Native event schedule integration check.',
        sourceActiveId: 'local-memory-card-v1',
        startsAt: new Date(scheduleStart).toISOString(),
        endsAt: new Date(scheduleEnd).toISOString(),
        rewards: customRewardPool,
      }),
    });
    const calendarSaved = await calendarSave.json();
    assert.equal(calendarSave.status, 200, JSON.stringify(calendarSaved));
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4300), child, diagnostics,
      'push Admin Memory Flips schedule to connected game client');
    const pushedWindow = gameProto.NewMemoryCardState.decode(response(start, 4300).body);
    assert.equal(pushedWindow.isOpen, true);
    assert.ok(pushedWindow.beginDate);
    assert.ok(pushedWindow.endDate);
    const calendarListing = await (await fetch(`${adminBase}/api/admin/event-calendar`)).json();
    const savedMemoryFlips = calendarListing.events.find((entry) => entry.sourceActiveId === 'local-memory-card-v1');
    assert.equal(savedMemoryFlips.startsAt, scheduleStart);
    assert.equal(savedMemoryFlips.endsAt, scheduleEnd);
    const listedMemoryFlips = calendarListing.releaseEvents.find((entry) => entry.sourceActiveId === 'local-memory-card-v1');
    assert.equal(listedMemoryFlips.editable, true);
    assert.equal(listedMemoryFlips.status, 'active');
    assert.match(listedMemoryFlips.rewardSummary, /9 normal options \+ 1 special reward/);
    const expectedSeasonWindows = process.env.CLIENT_PROTOCOL_VERSION === '4.2.0.0' ? 42 : 26;
    assert.equal(calendarListing.releaseEvents.filter((entry) => String(entry.id).startsWith('season:')).length,
      expectedSeasonWindows,
      'full release calendar must include every season window, not only the selected season');
    assert.equal(calendarListing.releaseEvents.filter((entry) => String(entry.id).startsWith('recurring:')).length, 10,
      'full release calendar must include all recurring activity timetables');
    assert.ok(calendarListing.releaseEvents.some((entry) => entry.id === 'annual-special:1'
      && entry.schedule === 'Every month · day 1–14'), 'monthly recharge schedule must be represented year round');
    assert.ok(calendarListing.releaseEvents.some((entry) => String(entry.id).startsWith('season:') && entry.source.includes('Season 1')),
      'a season pass from an earlier season must remain visible in the roster');
    const eventCatalogResponse = await fetch(`${adminBase}/api/admin/catalog?section=events`);
    assert.equal(eventCatalogResponse.status, 200);
    const eventCatalog = await eventCatalogResponse.json();
    assert.equal(eventCatalog.roster.length, 22, 'Admin event catalog includes all current local event systems');
    assert.equal(eventCatalog.clientEventInventory.totals.clientOperationRoutes, 45,
      'the event inventory includes the current 4.2 operation routes');
    assert.equal(eventCatalog.clientEventInventory.operations.find((entry) => entry.routeId === 141).status, 'partial');

    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 4 }, 77);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4301), child, diagnostics, 'board refresh');
    data = gameProto.NewMemoryCardMsg.decode(response(start).body);
    assert.equal(data.opType, 4);
    assert.equal(data.posInfo, '');
    assert.equal(data.canRefresh, false);
    let managedBoardState = stateFromDb();
    assert.equal(managedBoardState.memoryCard.round, 2);
    const customRewardIds = new Set(customRewardPool.map((reward) => reward.templateId));
    assert.ok(managedBoardState.memoryCard.board.every((card) => customRewardIds.has(Number(card.itemId))));
    assert.equal(managedBoardState.memoryCard.board.filter((card) => card.pairId === 'special')
      .every((card) => Number(card.itemId) === Number(specialReleaseRow.ItemId)), true);

    start = packets.length;
    const cancelResult = await fetch(`${adminBase}/api/admin/event-calendar/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: calendarSaved.event.id }),
    });
    assert.equal(cancelResult.status, 200);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4300), child, diagnostics,
      'push cancelled Memory Flips window to connected client');
    assert.equal(gameProto.NewMemoryCardState.decode(response(start, 4300).body).isOpen, false);
    const stateBeforeClosedAction = stateFromDb();
    start = packets.length;
    send(8682, gameProto.NewMemoryCardMsgReq, { opType: 3 }, 78);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 4300)
      && packets.slice(start).some((packet) => packet.code === 4301), child, diagnostics,
    'reject Memory Flips operation outside its Admin schedule');
    assert.equal(gameProto.NewMemoryCardState.decode(response(start, 4300).body).isOpen, false);
    assert.deepEqual(stateFromDb(), stateBeforeClosedAction, 'closed event requests must not mutate player state');

    // Exercise the older AirGarden Card Flip packet family independently of
    // the newer 8682 memory-card activity above.
    persisted = stateFromDb();
    persisted.gameBoxDaily = { dayKey: localDayKey(), uses: { 1: 1 } };
    persisted.gameBoxSession = {
      gameType: 1,
      startedAt: Date.now(),
      durationSeconds: 120,
      cards: Array.from({ length: 24 }, (_, index) => ({
        index: index + 1,
        type: index % 12 + 1,
      })),
      matched: [],
      score: 135,
      curTurn: 0,
      leftAutoChance: 3,
      leftCheckChance: 3,
      rewardClaimed: false,
    };
    const persistDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    persistDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(persisted), Number(account.userId));
    persistDb.close();
    start = packets.length;
    send(5444, gameProto.carnival.MemoryCardMsg, { op: 2, cIndex1: 1, cIndex2: 13 }, 78);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 194)
      && packets.slice(start).some((packet) => packet.code === 195)
      && packets.slice(start).some((packet) => packet.code === 115), child, diagnostics,
    'classic Card Flip match, threshold reward, and live bag update');
    const classicResult = gameProto.carnival.MemoryCardMsg.decode(response(start, 194).body);
    assert.equal(classicResult.result, true);
    assert.equal(classicResult.score, 150);
    const classicReward = gameProto.carnival.MemoryCardRewardMsg.decode(response(start, 195).body);
    assert.equal(classicReward.templateId, GAME_BOX_REWARD_ITEM_ID);
    assert.equal(classicReward.count, 1);
    assert.equal(classicReward.score, 150);
    assert.ok(stateFromDb().inventory.some((item) => Number(item.templateId) === GAME_BOX_REWARD_ITEM_ID));

    // The Link Game packet cannot create a free attempt by itself; it must be
    // launched from the scheduled Game Box activity first.
    start = packets.length;
    send(5442, gameProto.carnival.LinkGameMsg, { opType: 1 }, 81);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 196)
      && packets.slice(start).some((packet) => packet.code === 111), child, diagnostics,
    'reject an unlaunched Tile Matching game');
    assert.equal(gameProto.carnival.LinkGameMsg.decode(response(start, 196).body).points, '');
    assert.equal(stateFromDb().linkGameSession, undefined);
    assert.equal(stateFromDb().gameBoxDaily.uses[2], undefined);

    const linkGameRow = gameBoxRows.find((row) => Number(row.TemplateID) === 2);
    const expectedLinkGameOpen = gameBoxOpenForTestDay(linkGameRow, GAME_BOX_TEST_WEEKDAY);
    start = packets.length;
    send(9075, gameProto.gamebox.GameBoxStartReq, { gameType: 2 }, 82);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 814)
      && (packets.slice(start).some((packet) => packet.code === 381)
        || packets.slice(start).some((packet) => packet.code === 111)), child, diagnostics,
    'Tile Matching Game Box schedule response');
    const linkBoxInfo = gameProto.gamebox.GameBoxInfoRes.decode(response(start, 814).body);
    if (expectedLinkGameOpen) {
      assert.equal(gameProto.player.CommonMsg.decode(response(start, 381).body).param1, 2);
      assert.equal(linkBoxInfo.gameInfo[2], 1);
      assert.equal(stateFromDb().linkGameSession.board.length, 70);
    } else {
      assert.equal(linkBoxInfo.gameInfo[2], 0);
      assert.match(gameProto.chat.ChatChannelMsg.decode(response(start, 111).body).encodeMsg,
        /closed today/i);
    }

    persisted = stateFromDb();
    const linkBoard = Array.from({ length: 35 }, (_, pair) => (pair % 7) + 1)
      .flatMap((value) => [value, value]);
    persisted.linkGameSession = {
      gameType: 2,
      startedAt: Date.now(),
      durationSeconds: 120,
      board: linkBoard,
      score: 190,
      strength: 0,
      bombCount: 3,
      resetCount: 3,
      tollgate: 1,
      rewardClaimed: false,
      finished: false,
    };
    const linkPersistDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    linkPersistDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
      .run(JSON.stringify(persisted), Number(account.userId));
    linkPersistDb.close();

    start = packets.length;
    send(5442, gameProto.carnival.LinkGameMsg,
      { opType: 2, aX: 0, aY: 0, bX: 0, bY: 1 }, 83);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 196)
      && packets.slice(start).some((packet) => packet.code === 115), child, diagnostics,
    'Tile Matching pair, score reward, and live bag update');
    const linkResult = gameProto.carnival.LinkGameMsg.decode(response(start, 196).body);
    assert.equal(linkResult.score, 200);
    assert.equal(linkResult.addScore, 10);
    assert.equal(linkResult.points.split(',').length, 70);
    assert.equal(linkResult.reward, `${GAME_BOX_REWARD_ITEM_ID},1`);
    assert.equal(stateFromDb().linkGameSession.rewardClaimed, true);
    assert.equal(stateFromDb().inventory.find((item) => Number(item.templateId)
      === GAME_BOX_REWARD_ITEM_ID).count, 2);

    const sudokuRow = gameBoxRows.find((row) => Number(row.TemplateID) === 3);
    const expectedSudokuOpen = gameBoxOpenForTestDay(sudokuRow, GAME_BOX_TEST_WEEKDAY);
    start = packets.length;
    send(9075, gameProto.gamebox.GameBoxStartReq, { gameType: 3 }, 84);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 814)
      && (packets.slice(start).some((packet) => packet.code === 381)
        || packets.slice(start).some((packet) => packet.code === 111)), child, diagnostics,
    'Sudoku Game Box schedule response');
    const sudokuBoxInfo = gameProto.gamebox.GameBoxInfoRes.decode(response(start, 814).body);
    if (expectedSudokuOpen) {
      assert.equal(gameProto.player.CommonMsg.decode(response(start, 381).body).param1, 3);
      assert.equal(sudokuBoxInfo.gameInfo[3], 1);
      assert.equal(stateFromDb().sudokuSession.board.length, 36);
    } else {
      assert.equal(sudokuBoxInfo.gameInfo[3], 0);
      assert.match(gameProto.chat.ChatChannelMsg.decode(response(start, 111).body).encodeMsg,
        /closed today/i);
      start = packets.length;
      send(5445, globalThis.com.road.yishi.pb.minigame.SudokuGameReqMsg, { opType: 1 }, 85);
      await waitFor(() => packets.slice(start).some((packet) => packet.code === 200)
        && packets.slice(start).some((packet) => packet.code === 111), child, diagnostics,
      'reject Sudoku operation without an active scheduled session');
      assert.equal(globalThis.com.road.yishi.pb.minigame.SudokuGameMsg
        .decode(response(start, 200).body).result, false);
    }

    persisted = stateFromDb();
    if (!persisted.sudokuSession || persisted.sudokuSession.finished) {
      persisted = startSudokuGame(persisted, '15,15', Date.now()).gameState;
      const sudokuSeedDb = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
      sudokuSeedDb.prepare('UPDATE accounts SET game_state = ? WHERE user_id = ?')
        .run(JSON.stringify(persisted), Number(account.userId));
      sudokuSeedDb.close();
    }
    start = packets.length;
    send(5445, globalThis.com.road.yishi.pb.minigame.SudokuGameReqMsg, { opType: 1 }, 86);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 200), child, diagnostics,
      'start Sudoku board');
    let sudokuResponse = globalThis.com.road.yishi.pb.minigame.SudokuGameMsg
      .decode(response(start, 200).body);
    assert.equal(sudokuResponse.result, true);
    assert.equal(sudokuResponse.board.length, 36);
    assert.equal(sudokuResponse.board.filter((cell) => cell.value === 0).length, 15);

    const sudokuAnswerState = stateFromDb().sudokuSession;
    const emptyCells = sudokuAnswerState.originalBoard.map((value, index) => value === 0 ? index : -1)
      .filter((index) => index >= 0);
    for (const [answerIndex, index] of emptyCells.entries()) {
      start = packets.length;
      send(5445, globalThis.com.road.yishi.pb.minigame.SudokuGameReqMsg, {
        opType: 2,
        cell: {
          row: Math.floor(index / 6),
          col: index % 6,
          value: sudokuAnswerState.solution[index],
        },
      }, 87 + answerIndex);
      await waitFor(() => packets.slice(start).some((packet) => packet.code === 200), child, diagnostics,
        `Sudoku cell answer ${answerIndex + 1}`);
    }
    await waitFor(() => packets.some((packet) => packet.code === 115), child, diagnostics,
      'Sudoku reward bag update');
    sudokuResponse = globalThis.com.road.yishi.pb.minigame.SudokuGameMsg
      .decode(response(start, 200).body);
    assert.equal(sudokuResponse.result, true);
    assert.equal(sudokuResponse.score, 100);
    assert.equal(sudokuResponse.board.filter((cell) => cell.value === 0).length, 15,
      'a completed puzzle advances to a fresh 15-blank board');
    assert.equal(stateFromDb().sudokuSession.rewardClaimed, true);
    assert.equal(stateFromDb().inventory.find((item) => Number(item.templateId)
      === GAME_BOX_REWARD_ITEM_ID).count, 3);

    start = packets.length;
    send(5445, globalThis.com.road.yishi.pb.minigame.SudokuGameReqMsg, { opType: 3 }, 120);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 200)
      && packets.slice(start).some((packet) => packet.code === 111), child, diagnostics,
    'reject Sudoku tool without configured cost');
    assert.equal(globalThis.com.road.yishi.pb.minigame.SudokuGameMsg
      .decode(response(start, 200).body).result, false);

    start = packets.length;
    send(5445, globalThis.com.road.yishi.pb.minigame.SudokuGameReqMsg, { opType: 6 }, 121);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 200), child, diagnostics,
      'close Sudoku game');
    assert.equal(stateFromDb().sudokuSession.finished, true);

    const stateBeforePoker = stateFromDb();
    start = packets.length;
    send(5443, gameProto.carnival.FiveCardPokerMsg, { op: 1 }, 122);
    await waitFor(() => packets.slice(start).some((packet) => packet.code === 192)
      && packets.slice(start).some((packet) => packet.code === 111), child, diagnostics,
    'consume legacy Five Card Poker request without changing player state');
    const pokerInfo = gameProto.carnival.FiveCardPokerMsg.decode(response(start, 192).body);
    assert.equal(pokerInfo.op, 1);
    assert.deepEqual(pokerInfo.pokers, []);
    assert.equal(packets.slice(start).some((packet) => packet.code === 193), false);
    assert.deepEqual(stateFromDb(), stateBeforePoker);
    assert.equal(packetErrors.length, 0, diagnostics());
  } finally {
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timeout = setTimeout(resolve, 2000);
      child.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
