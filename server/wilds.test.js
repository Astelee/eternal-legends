'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  WILDS_MAP_ID,
  WILDS_UNLOCK_GRADE,
  BOT_PLAYER_CITY_IDS,
  BOT_PLAYER_CITY_POSITIONS,
  WILDS_SPAWN_DENSITY_DIVISOR,
  EXTRA_MINE_SITE_COPIES,
  wildsBotPlayerAccounts,
  buildWildsGridResponse,
  expandWildsMineSites,
  findWildsPosition,
  wildsAllInfoRecords,
  wildsCastlePositions,
  wildsPlayerCastlePositions,
  worldGridKey,
} = require('./wilds');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const armyProto = globalThis.com.road.yishi.proto.army;

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const mapRows = loadTable('t_s_map').filter((row) => Number(row.Id) === WILDS_MAP_ID);
const positionRows = loadTable('t_s_mapphysicposition');

test('Wilds cities stay visible below the level-15 gate, but mines and mobs do not', () => {
  // The level-1 "attack a city" quests (100/411) need a city on the map
  // before the Wilds unlocks at grade 15, so Type 1 cities are served to
  // low-level players; mines, bosses and mobs stay gated until grade 15.
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: '15_8,16_16',
    grade: WILDS_UNLOCK_GRADE - 1,
    mapRows,
    positionRows,
  });
  assert.deepEqual(response.wildLand, []);
  assert.deepEqual(
    response.baseCastle.map((entry) => Number(entry.id)).sort((a, b) => a - b),
    // The bot player-cities are always sent, even below the gate: quest 100
    // is available from level 1, so a low-level player must see them.
    [101, 102, 1_000_900_001, 1_000_900_002],
  );
  assert.equal(response.reqGrid, '15_8,16_16');
});

test('wilds all-info serves only cities below the level-15 gate', () => {
  const records = wildsAllInfoRecords({
    mapId: WILDS_MAP_ID,
    grade: 5,
    mapRows,
    positionRows,
    mapMineRows: [],
    accounts: [],
    account: { userId: 1 },
  });
  assert.deepEqual(
    records.map((entry) => Number(entry.id)).sort((a, b) => a - b),
    [101, 102, 103, 104],
    'below grade 15 the all-info list is the four static cities, nothing else',
  );
  assert.ok(records.every((entry) => Number(entry.type) === 1));
});

test('map-5 grid requests return static entities at their resolved collision-safe cells', () => {
  const castlePosition = wildsCastlePositions({ mapId: WILDS_MAP_ID, mapRows, positionRows }).get(101);
  assert.ok(castlePosition, 'the bundled town has a resolved static position');
  const grid = worldGridKey(castlePosition.posX, castlePosition.posY);
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: grid,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
  });
  // The bot player-cities are always sent (quest 100/411 targets), so the
  // grid response carries them alongside the static city of this grid.
  const staticCastles = response.baseCastle.filter((entry) => Number(entry.id) < 1_000_000_000);
  assert.deepEqual(staticCastles.map(({ id, posX, posY }) => ({ id, posX, posY })), [
    { id: 101, posX: castlePosition.posX, posY: castlePosition.posY },
  ]);
  assert.equal(response.wildLand.some(({ id }) => id === 101), false);
  for (const entity of [...response.wildLand, ...staticCastles]) {
    assert.equal(worldGridKey(entity.posX, entity.posY), grid);
  }
});

test('Wilds viewport includes other local player castles only when their grid is requested', () => {
  const accounts = [
    { userId: 101, nickName: 'First local player', grade: 80, gameState: {} },
    { userId: 202, nickName: 'Second local player', grade: 80, gameState: {} },
  ];
  const positions = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID,
    mapRows,
    positionRows,
    accounts,
  });
  const firstPosition = positions.get(101);
  const secondPosition = positions.get(202);
  assert.ok(firstPosition && secondPosition, 'both eligible same-realm accounts get stable castle positions');
  assert.notDeepEqual(firstPosition, secondPosition,
    'nearby placement separates the two players instead of overlapping their castles');

  const otherPlayerGrid = worldGridKey(secondPosition.posX, secondPosition.posY);
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: otherPlayerGrid,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
    accounts,
    account: accounts[0],
  });
  const playerCastles = response.baseCastle.filter((entry) => Number(entry.id) >= 1_000_000_000);
  assert.ok(playerCastles.some((entry) => Number(entry.occupyPlayerId) === 101),
    'the requester retains its own castle shortcut outside the requested grid');
  assert.ok(playerCastles.some((entry) => Number(entry.occupyPlayerId) === 202
    && worldGridKey(entry.posX, entry.posY) === otherPlayerGrid),
  'another local account castle is returned in its visible grid');

  const firstPlayerGrid = worldGridKey(firstPosition.posX, firstPosition.posY);
  const firstViewport = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: firstPlayerGrid,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
    accounts,
    account: accounts[0],
  });
  assert.equal(firstViewport.baseCastle.some((entry) => Number(entry.occupyPlayerId) === 202), false,
    'a different local castle is not leaked into an unrelated viewport');
});

test('generated Wilds entities are deterministic, map-bound, and grid-filtered', () => {
  const fixtureMap = [{ Id: WILDS_MAP_ID, Width: 30000, Height: 30000 }];
  const fixtureRows = [{
    ID: 401,
    Type: 4,
    Grade: 40,
    RefreshCoordinateRange: '30,80,70,120',
    RefreshNum: 8,
  }];
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const first = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade: WILDS_UNLOCK_GRADE,
    mapRows: fixtureMap,
    positionRows: fixtureRows,
  });
  const second = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade: WILDS_UNLOCK_GRADE,
    mapRows: fixtureMap,
    positionRows: fixtureRows,
  });
  assert.deepEqual(first, second);
  assert.equal(first.wildLand.length, 1,
    'each ordinary enemy row spawns a fraction of its release-configured RefreshNum population (divisor 5: 8 -> 1), keeping at least one per row');
  assert.ok(first.wildLand.every((entity) => entity.posX >= 8 && entity.posX < 1492
    && entity.posY >= 8 && entity.posY < 1492 && entity.level === 40));

  const subset = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: worldGridKey(first.wildLand[0].posX, first.wildLand[0].posY),
    grade: WILDS_UNLOCK_GRADE,
    mapRows: fixtureMap,
    positionRows: fixtureRows,
  });
  assert.ok(subset.wildLand.length > 0);
  assert.ok(subset.wildLand.every((entity) => (
    worldGridKey(entity.posX, entity.posY) === subset.reqGrid
  )));
});

test('wilds response payload matches bundled PhysicListUpdateMsg', () => {
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: '16_8',
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
  });
  const decoded = armyProto.PhysicListUpdateMsg.decode(
    armyProto.PhysicListUpdateMsg.encode(response).finish(),
  );
  assert.equal(decoded.reqGrid, '16_8');
  const fields = ({ id, mapId, posX, posY, templateId, type, state, level }) => ({
    id, mapId, posX, posY, templateId, type, state, level,
  });
  assert.deepEqual(decoded.baseCastle.map(fields), response.baseCastle.map(fields));
  assert.deepEqual(decoded.wildLand.map(fields), response.wildLand.map(fields));
  assert.ok(decoded.wildLand.length > 0);
});

test('bot cities are served as attackable Type 1 wilds cities below the level-15 gate', () => {
  // Mirrors the bot city rows injected at server startup (server/index.js):
  // two low-grade NPC cities near the spawn so a lone player can complete
  // the "attack a city" quests (condition type 8: quest 100 once, quest 411
  // twice). Grade 10 stays well below the Wilds map's MaxLevel 80 (the old
  // Grade-96 bot city is the leading suspect for the Dec 27 globe freeze),
  // and the guards are weak enough for a level-5 player to beat.
  const botCities = [
    {
      ID: 105,
      Type: 1,
      SonType: 101,
      Grade: 10,
      Heroes: '1021,3',
      Soldiers: '',
      PhysicId: 850370,
      Name_en: 'Bot City',
      Name_pt: 'Cidade Bot',
      Property1: 300000,
      Property2: 1000000,
      RefreshCoordinateRange: '',
      RefreshMinute: 0,
      RefreshNum: 1,
    },
    {
      ID: 106,
      Type: 1,
      SonType: 101,
      Grade: 10,
      Heroes: '1022,3',
      Soldiers: '',
      PhysicId: 750470,
      Name_en: 'Bot City 2',
      Name_pt: 'Cidade Bot 2',
      Property1: 300000,
      Property2: 1000000,
      RefreshCoordinateRange: '',
      RefreshMinute: 0,
      RefreshNum: 1,
    },
  ];
  const rows = [...positionRows, ...botCities];
  const positions = wildsCastlePositions({ mapId: WILDS_MAP_ID, mapRows, positionRows: rows });
  // The grid key follows from the resolved cell, so the cities are served
  // wherever collision resolution placed them.
  const gridKeys = botCities.map((city) => {
    const position = positions.get(Number(city.ID));
    assert.ok(position && Number.isInteger(position.posX) && Number.isInteger(position.posY),
      `bot city ${city.ID} must resolve to a collision-safe wilds cell`);
    return `${Math.floor(position.posX * 20 / 1000)}_${Math.floor(position.posY * 20 / 1000)}`;
  }).join(',');
  // A level-5 player (below the Wilds unlock grade 15) must see both cities:
  // quest 100 is available from level 1.
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: gridKeys,
    grade: 5,
    mapRows,
    positionRows: rows,
  });
  assert.deepEqual(response.wildLand, [],
    'mines, bosses and mobs stay hidden below the level-15 gate');
  for (const city of botCities) {
    const position = positions.get(Number(city.ID));
    const served = response.baseCastle.find((entry) => Number(entry.id) === Number(city.ID));
    assert.ok(served, `bot city ${city.ID} should be served as a baseCastle`);
    assert.equal(served.type, 1);
    assert.equal(served.grade, 10);
    assert.equal(served.castleName, city.Name_en);
    assert.equal(served.posX, position.posX);
    assert.equal(served.posY, position.posY);
    // The bot ids (105/106) have no row in t_s_mapphysicposition: sending
    // them as templateId makes the client dereference a missing SonType and
    // freeze the outer-city globe. The template must be one the client has
    // (the row's SonType, 101) while the id stays unique for battle/quests.
    assert.equal(served.templateId, 101, `bot city ${city.ID} must use a known template, never its own id`);
    assert.notEqual(served.templateId, city.ID);
    assert.ok(String(city.Heroes || '').trim(), 'bot city must have a hero formation to be attackable');
  }
});

test('castle templateIds are always rows the client has: official cities keep their id, bot cities use SonType', () => {
  // Same injected rows as the bot-city test above.
  const botCities = [
    { ID: 105, Type: 1, SonType: 101, Grade: 10, Heroes: '1021,3', PhysicId: 850370, Name_en: 'Bot City', Name_pt: 'Cidade Bot' },
    { ID: 106, Type: 1, SonType: 101, Grade: 10, Heroes: '1022,3', PhysicId: 750470, Name_en: 'Bot City 2', Name_pt: 'Cidade Bot 2' },
  ];
  const rows = [...positionRows, ...botCities];
  // Both serving paths go through castleRecord: the all-info list and the
  // grid response.
  const records = wildsAllInfoRecords({
    mapId: WILDS_MAP_ID,
    grade: 5,
    mapRows,
    positionRows: rows,
    mapMineRows: [],
    accounts: [],
    account: { userId: 1 },
  });
  const byId = new Map(records.map((entry) => [Number(entry.id), entry]));
  for (const officialId of [101, 102, 103, 104]) {
    assert.equal(byId.get(officialId).templateId, officialId,
      `official city ${officialId} must keep its own id as templateId`);
  }
  for (const bot of botCities) {
    const served = byId.get(bot.ID);
    assert.ok(served, `bot city ${bot.ID} should be in the all-info list`);
    assert.equal(served.templateId, 101,
      `bot city ${bot.ID} must use its SonType as template, never its own id`);
  }
});

test('bot player-cities are served as attackable player castles near the Town', () => {
  // Quest 100/411 need a PLAYER city to plunder, and this realm has no
  // other players. The two bot player-cities fill that role: they are
  // served through the same player-castle record as a real player's
  // castle (id 1_000_000_000 + userId, occupyPlayerId set, castleName =
  // the bot's name), so the client shows the player-city panel with its
  // attack button instead of the Out City War dispute panel the static
  // bot cities (105/106, occupyPlayerId 0) get. They sit near the Town,
  // clear of every static city, with the same weak guard formations as
  // the static bot cities.
  const staticBotCities = [
    { ID: 105, Type: 1, SonType: 101, Grade: 10, Heroes: '1021,3', PhysicId: 850370, Name_en: 'Bot City', Name_pt: 'Cidade Bot' },
    { ID: 106, Type: 1, SonType: 101, Grade: 10, Heroes: '1022,3', PhysicId: 750470, Name_en: 'Bot City 2', Name_pt: 'Cidade Bot 2' },
  ];
  const rows = [...positionRows, ...staticBotCities];
  const bots = wildsBotPlayerAccounts([]);
  assert.deepEqual(bots.map((bot) => bot.userId), BOT_PLAYER_CITY_IDS);
  const positions = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows: rows, accounts: bots,
  });
  const town = wildsCastlePositions({ mapId: WILDS_MAP_ID, mapRows, positionRows: rows }).get(101);
  assert.ok(town, 'the Town must resolve to place the bot cities against it');
  const grids = bots.map((bot) => {
    const position = positions.get(bot.userId);
    assert.ok(position && Number.isInteger(position.posX) && Number.isInteger(position.posY),
      `bot player-city ${bot.userId} must resolve to a placed castle cell`);
    return worldGridKey(position.posX, position.posY);
  }).join(',');
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: grids,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows: rows,
    accounts: [],
    account: { userId: 23 },
  });
  for (const bot of bots) {
    const position = positions.get(bot.userId);
    const served = response.baseCastle
      .find((entry) => Number(entry.id) === 1_000_000_000 + bot.userId);
    assert.ok(served, `bot player-city ${bot.userId} should be served as a baseCastle`);
    assert.equal(served.type, 1);
    assert.equal(served.templateId, 101, 'a player castle uses the Town template the client has');
    assert.equal(served.occupyPlayerId, bot.userId,
      'a player city must have an owner, or the client shows the dispute panel');
    assert.equal(served.occupyPlayerName, bot.nickName);
    assert.equal(served.castleName, bot.nickName);
    assert.equal(served.posX, position.posX);
    assert.equal(served.posY, position.posY);
    const distanceToTown = Math.hypot(position.posX - town.posX, position.posY - town.posY);
    assert.ok(distanceToTown >= 64 && distanceToTown <= 128,
      `bot player-city ${bot.userId} must sit near the Town (${distanceToTown.toFixed(1)} tiles)`);
  }
  assert.notDeepEqual(positions.get(bots[0].userId), positions.get(bots[1].userId),
    'the two bot player-cities must not share a cell');
});

test('bot player-cities are always in the grid response, even outside the requested viewport', () => {
  // Dec 29: Diego opened the Wilds map and Karfa was not there. The client
  // only requests the grids of the current viewport, and the bots were
  // viewport-filtered like any other player castle — so a bot outside the
  // viewport never reached the map and quest 100 could never be started.
  // The bots are now always sent (like the requester's own castle); a real
  // player castle outside the viewport still stays out.
  const accounts = [
    { userId: 23, nickName: 'Dex', grade: 160, gameState: {} },
    { userId: 202, nickName: 'Other player', grade: 80, gameState: {} },
  ];
  const castleAccounts = [...accounts, ...wildsBotPlayerAccounts(accounts)];
  const positions = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows, accounts: castleAccounts,
  });
  const town = wildsCastlePositions({ mapId: WILDS_MAP_ID, mapRows, positionRows }).get(101);
  assert.ok(town, 'the Town must resolve to pick a viewport grid');
  const townGrid = worldGridKey(town.posX, town.posY);
  for (const userId of [900001, 900002, 202]) {
    const position = positions.get(userId);
    assert.ok(position, `user ${userId} must have a placed castle cell`);
    assert.notEqual(worldGridKey(position.posX, position.posY), townGrid,
      `user ${userId} must sit outside the requested Town grid for this test`);
  }
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: townGrid,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
    accounts,
    account: accounts[0],
  });
  const byOwner = new Map(response.baseCastle.map((entry) => [Number(entry.occupyPlayerId), entry]));
  for (const botId of BOT_PLAYER_CITY_IDS) {
    assert.ok(byOwner.has(botId), `bot player-city ${botId} must be served even outside the viewport`);
  }
  assert.ok(byOwner.has(23), 'the requester keeps its own castle shortcut');
  assert.equal(byOwner.has(202), false,
    'a real player castle outside the viewport still stays out');
});

test('static bot cities 105/106 stay dispute cities: occupyPlayerId 0, untouched', () => {
  // Guard for the Dec 29 order: the 105/106 cities are not to be messed
  // with. The player-city fix adds NEW bot cities; these two keep exactly
  // the record they had (unowned NPC city, SonType template).
  const staticBotCities = [
    { ID: 105, Type: 1, SonType: 101, Grade: 10, Heroes: '1021,3', PhysicId: 850370, Name_en: 'Bot City', Name_pt: 'Cidade Bot' },
    { ID: 106, Type: 1, SonType: 101, Grade: 10, Heroes: '1022,3', PhysicId: 750470, Name_en: 'Bot City 2', Name_pt: 'Cidade Bot 2' },
  ];
  const rows = [...positionRows, ...staticBotCities];
  const records = wildsAllInfoRecords({
    mapId: WILDS_MAP_ID,
    grade: 5,
    mapRows,
    positionRows: rows,
    mapMineRows: [],
    accounts: [],
    account: { userId: 1 },
  });
  for (const bot of staticBotCities) {
    const served = records.find((entry) => Number(entry.id) === bot.ID);
    assert.ok(served, `static bot city ${bot.ID} must still be served`);
    assert.equal(served.occupyPlayerId, 0);
    assert.equal(served.templateId, 101);
    assert.equal(served.grade, 10);
    assert.equal(served.castleName, bot.Name_en);
  }
});

test('findWildsPosition resolves bot player-cities by id and by coordinates', () => {
  // The Wilds attack handler (5160) resolves its target through here, so
  // a bot player-city must resolve exactly like a static city: a Type 1
  // row with a guard formation, which the handler maps to battleType 4 —
  // and a battleType-4 win records quest condition type 8 (quests 100/411).
  const staticBotCities = [
    { ID: 105, Type: 1, SonType: 101, Grade: 10, Heroes: '1021,3', PhysicId: 850370, Name_en: 'Bot City', Name_pt: 'Cidade Bot' },
    { ID: 106, Type: 1, SonType: 101, Grade: 10, Heroes: '1022,3', PhysicId: 750470, Name_en: 'Bot City 2', Name_pt: 'Cidade Bot 2' },
  ];
  const rows = [...positionRows, ...staticBotCities];
  const byId = findWildsPosition({
    mapId: WILDS_MAP_ID, posX: 0, posY: 0, targetId: 1_000_900_001,
    mapRows, positionRows: rows, accounts: [],
  });
  assert.ok(byId, 'a bot player-city must resolve by its player-castle id');
  assert.equal(byId.row.Type, 1);
  assert.equal(byId.row.Heroes, '1021,3');
  assert.equal(byId.position.id, 1_000_900_001);

  const positions = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows: rows,
    accounts: wildsBotPlayerAccounts([]),
  });
  const karlan = positions.get(900002);
  assert.ok(karlan, 'the second bot player-city must have a placed cell');
  const byCoords = findWildsPosition({
    mapId: WILDS_MAP_ID, posX: karlan.posX, posY: karlan.posY, targetId: 0,
    mapRows, positionRows: rows, accounts: [],
  });
  assert.ok(byCoords, 'a bot player-city must resolve by its coordinates');
  assert.equal(byCoords.position.id, 1_000_900_002);
  assert.equal(byCoords.row.Heroes, '1022,3');

  const town = findWildsPosition({
    mapId: WILDS_MAP_ID, posX: 0, posY: 0, targetId: 101,
    mapRows, positionRows: rows, accounts: [],
  });
  assert.equal(Number(town && town.row && town.row.ID), 101,
    'static cities still resolve by id');
  assert.equal(findWildsPosition({
    mapId: WILDS_MAP_ID, posX: 0, posY: 0, targetId: 999999,
    mapRows, positionRows: rows, accounts: [],
  }), null, 'an unknown target still resolves to nothing');
});

test('bot player-cities do not move real player castles', () => {
  const accounts = [{ userId: 23, nickName: 'Dex', grade: 160, gameState: {} }];
  const withoutBots = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows, accounts,
  });
  const withBots = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows,
    accounts: [...accounts, ...wildsBotPlayerAccounts(accounts)],
  });
  assert.deepEqual(withBots.get(23), withoutBots.get(23),
    'bots sort after real accounts, so a real castle keeps its cell');
  assert.ok(withBots.get(900001) && withBots.get(900002),
    'both bot player-cities are placed alongside the real castle');
});

test('bot player-cities sit on fixed cells with proven display coordinates', () => {
  // Dec 30: ring placement moved the bots whenever the blocker set changed
  // (a mine copy, a nudged Town), so the coordinates given to the player
  // were wrong twice and he could not find Karfa/Karlan in a crowded map.
  // The bots now sit on fixed cells south of the Town, and the display
  // coordinates below are the ones the client shows ([X,Y] = floor(tile /
  // 2.5), calibrated against the player's own [304,162] / [296,213] prints).
  assert.equal(WILDS_SPAWN_DENSITY_DIVISOR, 5);
  assert.equal(EXTRA_MINE_SITE_COPIES, 0);
  const positions = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows, positionRows,
    accounts: wildsBotPlayerAccounts([]),
  });
  assert.deepEqual(positions.get(900001), BOT_PLAYER_CITY_POSITIONS.get(900001));
  assert.deepEqual(positions.get(900002), BOT_PLAYER_CITY_POSITIONS.get(900002));
  assert.deepEqual(
    { tile: [690, 420], display: [Math.floor(690 / 2.5), Math.floor(420 / 2.5)] },
    { tile: [690, 420], display: [276, 168] },
    'Karfa must be at tile (690,420), display (276,168)');
  assert.deepEqual(
    { tile: [870, 440], display: [Math.floor(870 / 2.5), Math.floor(440 / 2.5)] },
    { tile: [870, 440], display: [348, 176] },
    'Karlan must be at tile (870,440), display (348,176)');
  // The fixed cells survive a real player castle and the static bot cities.
  const withDex = wildsPlayerCastlePositions({
    mapId: WILDS_MAP_ID, mapRows,
    positionRows: [...positionRows,
      { ID: 105, Type: 1, SonType: 101, Grade: 10, Heroes: '1021,3', PhysicId: 850370, Name_en: 'Bot City', Name_pt: 'Cidade Bot' },
      { ID: 106, Type: 1, SonType: 101, Grade: 10, Heroes: '1022,3', PhysicId: 750470, Name_en: 'Bot City 2', Name_pt: 'Cidade Bot 2' }],
    accounts: [
      { userId: 23, nickName: 'Dex', grade: 160, gameState: {} },
      ...wildsBotPlayerAccounts([]),
    ],
  });
  assert.deepEqual(withDex.get(900001), { posX: 690, posY: 420 });
  assert.deepEqual(withDex.get(900002), { posX: 870, posY: 440 });
  // And the attack handler still resolves them at the fixed cells.
  const byCoords = findWildsPosition({
    mapId: WILDS_MAP_ID, posX: 690, posY: 420, targetId: 0,
    mapRows, positionRows, accounts: [],
  });
  assert.ok(byCoords, 'Karfa must resolve by its fixed coordinates');
  assert.equal(byCoords.position.id, 1_000_900_001);
  assert.equal(byCoords.row.Type, 1);
});

test('Wilds density matches the original: 42 mines, a fraction of the mobs', () => {
  // Dec 30: Diego compared the Eternal map with the original Wartune and
  // the surroundings were "muito poluido" — 168 mine sites (42 base x 4
  // copies) and 1,315 mobs (full RefreshNum), labels overlapping. The
  // original shows the 42 base mines and about 5-10x fewer mobs.
  const mineRows = loadTable('t_s_mapmine');
  const catalog = expandWildsMineSites(positionRows, mineRows);
  const baseMines = positionRows.filter((row) => Number(row.Type) === 3).length;
  assert.equal(baseMines, 42, 'the release data lists 42 gold-mine sites');
  assert.equal(catalog.positionRows.filter((row) => Number(row.Type) === 3).length, 42,
    'mine expansion must not add copies: 42 sites on the map, like the original');
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows: catalog.positionRows,
    mapMineRows: catalog.mapMineRows,
    accounts: [],
    account: { userId: 23 },
  });
  const byType = {};
  for (const entity of response.wildLand) byType[entity.type] = (byType[entity.type] || 0) + 1;
  assert.equal(byType[3], 42, '42 mines on the full map');
  assert.equal(byType[4], 15, 'all 15 bosses still spawn (RefreshNum 1 each)');
  assert.ok(byType[5] <= 100 && byType[5] >= 40,
    `elites must be a fraction of the 400 full-RefreshNum spawns, got ${byType[5]}`);
  assert.ok(byType[6] <= 220 && byType[6] >= 90,
    `commons must be a fraction of the 900 full-RefreshNum spawns, got ${byType[6]}`);
  assert.ok(response.wildLand.length < 600,
    `full map must stay well under the old ~1,500 entities, got ${response.wildLand.length}`);
});

// ── Wilds boss lifecycle (Diego's report, 2026-12-30) ──────────────────
// A Wilds boss must disappear when killed, only reappear when its respawn
// timer (RefreshMinute) zeroes, and respawn at a NEW random place inside
// its configured RefreshCoordinateRange.
const {
  wildsBossPositions,
  recordWildsBossDefeat,
  wildsBossDefeatInfo,
  wildsDefeatedBossForTarget,
  wildsBossRespawnRanges,
  pickWildsBossRespawnPosition,
  setWildsBossStateFile,
  resetWildsBossLifecycle,
} = require('./wilds');

const BOSS_ROW_401 = positionRows.find((row) => Number(row.ID) === 401);
const CHIMERA_ROW_419 = positionRows.find((row) => Number(row.ID) === 419);

function resetBossState() {
  resetWildsBossLifecycle();
  setWildsBossStateFile(null);
}

function fullGridResponse(nowMs) {
  const requestedGrids = Array.from({ length: 30 }, (_, x) =>
    Array.from({ length: 30 }, (_, y) => `${x}_${y}`)).flat().join(',');
  return buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: requestedGrids,
    grade: WILDS_UNLOCK_GRADE,
    mapRows,
    positionRows,
    nowMs,
  });
}

test('boss lifecycle: recordWildsBossDefeat arms the respawn timer from RefreshMinute', () => {
  resetBossState();
  assert.equal(Number(BOSS_ROW_401.Type), 4);
  assert.equal(Number(BOSS_ROW_401.RefreshMinute), 30);
  const killedAt = 1_000_000_000_000;
  const entry = recordWildsBossDefeat(BOSS_ROW_401, killedAt);
  assert.ok(entry, 'a boss row records a defeat');
  assert.equal(entry.defeatedAtMs, killedAt);
  assert.equal(entry.respawnAtMs, killedAt + 30 * 60000,
    'respawn is kill + 30 minutes for row 401');
  const info = wildsBossDefeatInfo(401, killedAt + 60_000);
  assert.equal(info.remainingMs, 29 * 60000);
  assert.equal(info.respawned, false);
  assert.deepEqual(wildsBossDefeatInfo(401, killedAt + 30 * 60000).respawned, true);
  // Non-boss rows never despawn: elites/commons have many spawns per row.
  const eliteRow = positionRows.find((row) => Number(row.Type) === 5);
  assert.equal(recordWildsBossDefeat(eliteRow, killedAt), null);
  assert.equal(wildsBossDefeatInfo(Number(eliteRow.ID), killedAt), null);
});

test('boss lifecycle: a defeated boss vanishes from the grid, the boss panel and target lookup until it respawns', () => {
  resetBossState();
  const before = fullGridResponse(Date.now());
  const spawn = before.wildLand.find((entry) => Number(entry.templateId) === 401);
  assert.ok(spawn, 'row 401 boss must spawn before the kill');
  assert.equal(wildsBossPositions({ mapId: WILDS_MAP_ID, mapRows, positionRows })
    .filter((entry) => Number(entry.row.ID) === 401).length, 1,
    'the boss panel lists the boss before the kill');

  const killedAt = Date.now();
  recordWildsBossDefeat(BOSS_ROW_401, killedAt);
  const during = fullGridResponse(killedAt + 60_000);
  assert.equal(during.wildLand.some((entry) => Number(entry.templateId) === 401), false,
    'the killed boss is gone from the map while its timer runs');
  assert.equal(wildsBossPositions({ mapId: WILDS_MAP_ID, mapRows, positionRows, nowMs: killedAt + 60_000 })
    .filter((entry) => Number(entry.row.ID) === 401).length, 0,
    'the boss panel hides the boss while its timer runs');
  assert.equal(findWildsPosition({
    mapId: WILDS_MAP_ID, posX: Number(spawn.posX), posY: Number(spawn.posY),
    targetId: Number(spawn.id), mapRows, positionRows, nowMs: killedAt + 60_000,
  }), null, 'the killed boss cannot be attacked while its timer runs');
  assert.equal(findWildsPosition({
    mapId: WILDS_MAP_ID, posX: 0, posY: 0,
    targetId: 401, mapRows, positionRows, nowMs: killedAt + 60_000,
  }), null, 'the killed boss cannot be found by row id either');

  // The attack handler can still name it: "already defeated, back in X".
  const defeated = wildsDefeatedBossForTarget({
    targetId: Number(spawn.id), posX: Number(spawn.posX), posY: Number(spawn.posY),
    mapRows, positionRows, nowMs: killedAt + 60_000,
  });
  assert.ok(defeated, 'a defeated boss is recognised by its position id');
  assert.equal(Number(defeated.row.ID), 401);
  assert.ok(defeated.remainingMs > 28 * 60000 && defeated.remainingMs <= 30 * 60000,
    `about 29 minutes remain, got ${defeated.remainingMs}`);
  assert.equal(wildsDefeatedBossForTarget({
    targetId: Number(spawn.id), posX: 0, posY: 0,
    mapRows, positionRows, nowMs: killedAt + 31 * 60000,
  }), null, 'after the timer zeroes the boss is no longer "defeated"');

  // Elites on the same map are untouched by a boss defeat.
  assert.ok(during.wildLand.some((entry) => Number(entry.type) === 5),
    'elites keep spawning while a boss is dead');
});

test('boss lifecycle: after the timer zeroes the boss respawns at a NEW random place inside its configured ranges', () => {
  resetBossState();
  const before = fullGridResponse(Date.now());
  const spawn = before.wildLand.find((entry) => Number(entry.templateId) === 401);
  assert.ok(spawn, 'row 401 boss must spawn before the kill');
  const killedAt = Date.now();
  recordWildsBossDefeat(BOSS_ROW_401, killedAt);

  const after = fullGridResponse(killedAt + 31 * 60000);
  const respawned = after.wildLand.find((entry) => Number(entry.templateId) === 401);
  assert.ok(respawned, 'the boss is back on the map after its timer zeroes');
  assert.ok(Number(respawned.posX) !== Number(spawn.posX)
    || Number(respawned.posY) !== Number(spawn.posY),
    `respawn must move the boss (was ${spawn.posX},${spawn.posY}, now ${respawned.posX},${respawned.posY})`);
  const ranges = wildsBossRespawnRanges(BOSS_ROW_401, 1500, 1500);
  assert.ok(ranges.some((range) => Number(respawned.posX) >= range.minX
    && Number(respawned.posX) <= range.maxX && Number(respawned.posY) >= range.minY
    && Number(respawned.posY) <= range.maxY),
    `respawn ${respawned.posX},${respawned.posY} must sit inside the row's RefreshCoordinateRange ${JSON.stringify(ranges)}`);

  // The respawn spot is stable between grid requests until the next kill.
  const again = fullGridResponse(killedAt + 32 * 60000);
  const stable = again.wildLand.find((entry) => Number(entry.templateId) === 401);
  assert.deepEqual(
    { posX: Number(stable.posX), posY: Number(stable.posY) },
    { posX: Number(respawned.posX), posY: Number(respawned.posY) },
    'the respawned boss stays put between grid requests');
});

test('boss lifecycle: RefreshCoordinateRange parses to the configured ranges; garbage falls back to the whole map', () => {
  const ranges = wildsBossRespawnRanges(BOSS_ROW_401, 1500, 1500);
  assert.deepEqual(ranges, [
    { minX: 30, maxX: 870, minY: 670, maxY: 990 },
    { minX: 570, maxX: 930, minY: 990, maxY: 1470 },
  ], 'row 401 configures two ranges, "30,870,670,990|570,930,990,1470"');
  const chimera = wildsBossRespawnRanges(CHIMERA_ROW_419, 1500, 1500);
  assert.deepEqual(chimera, [{ minX: 630, maxX: 930, minY: 270, maxY: 670 }],
    'the Chimera configures one range, "630,930,270,670"');
  assert.deepEqual(
    wildsBossRespawnRanges({ RefreshCoordinateRange: 'nonsense' }, 1500, 1500),
    [{ minX: 8, maxX: 1491, minY: 8, maxY: 1491 }],
    'an unusable range falls back to the whole playable map');
});

test('boss lifecycle: the random respawn pick stays inside the ranges and clear of other spawns', () => {
  resetBossState();
  const picked = pickWildsBossRespawnPosition(BOSS_ROW_401, 1500, 1500, [], [],
    () => 0);
  assert.deepEqual(picked, { posX: 30, posY: 670 },
    'with a zero random the pick is the first range minimum (deterministic)');
  const pickedHigh = pickWildsBossRespawnPosition(BOSS_ROW_401, 1500, 1500, [], [],
    () => 0.999999);
  assert.ok(pickedHigh.posX >= 570 && pickedHigh.posX <= 930
    && pickedHigh.posY >= 990 && pickedHigh.posY <= 1470,
    `a high random lands in the second range, got ${JSON.stringify(pickedHigh)}`);
  // A blocked first choice is skipped, not returned.
  const blocked = pickWildsBossRespawnPosition(BOSS_ROW_401, 1500, 1500,
    [{ posX: 30, posY: 670, clearance: 36 }], [], () => 0);
  assert.ok(!blocked || (blocked.posX !== 30 || blocked.posY !== 670),
    'a pick on top of a blocker must not be returned');
});

test('boss lifecycle: defeat state survives a reload from the state file', () => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, '..', 'wilds-boss-state-'));
  try {
    resetBossState();
    setWildsBossStateFile(path.join(tempDir, 'wilds-boss-state.json'));
    const killedAt = 1_000_000_000_000;
    recordWildsBossDefeat(BOSS_ROW_401, killedAt);
    assert.ok(fs.existsSync(path.join(tempDir, 'wilds-boss-state.json')),
      'the defeat is written to the state file');
    // Simulate a restart: drop the memory, keep the file.
    resetWildsBossLifecycle();
    const info = wildsBossDefeatInfo(401, killedAt + 60_000);
    assert.ok(info, 'the defeat reloads from the file after a restart');
    assert.equal(info.respawnAtMs, killedAt + 30 * 60000);
    assert.equal(info.remainingMs, 29 * 60000);
  } finally {
    resetBossState();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
