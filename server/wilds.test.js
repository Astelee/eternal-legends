'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  WILDS_MAP_ID,
  WILDS_UNLOCK_GRADE,
  buildWildsGridResponse,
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

test('Wilds stays hidden below its shipped level-15 gate', () => {
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: '16_8,16_16',
    grade: WILDS_UNLOCK_GRADE - 1,
    mapRows,
    positionRows,
  });
  assert.deepEqual(response, { reqGrid: '16_8,16_16', wildLand: [], baseCastle: [] });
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
  assert.deepEqual(response.baseCastle.map(({ id, posX, posY }) => ({ id, posX, posY })), [
    { id: 101, posX: castlePosition.posX, posY: castlePosition.posY },
  ]);
  assert.equal(response.wildLand.some(({ id }) => id === 101), false);
  for (const entity of [...response.wildLand, ...response.baseCastle]) {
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
  assert.equal(first.wildLand.length, 8,
    'each ordinary enemy row uses its single release-configured RefreshNum population');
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

test('bot city is served as an attackable Type 1 wilds city', () => {
  // Mirrors the bot city row injected at server startup (server/index.js):
  // a level-appropriate NPC city so a lone player can complete the
  // "attack a city" quest (condition type 8).
  const botCity = {
    ID: 105,
    Type: 1,
    SonType: 101,
    Grade: 96,
    Heroes: '24999,3',
    Soldiers: '',
    PhysicId: 850600,
    Name_en: 'Bot City',
    Name_pt: 'Cidade Bot',
    Property1: 300000,
    Property2: 1000000,
    RefreshCoordinateRange: '',
    RefreshMinute: 0,
    RefreshNum: 1,
  };
  const rows = [...positionRows, botCity];
  const positions = wildsCastlePositions({ mapId: WILDS_MAP_ID, mapRows, positionRows: rows });
  const position = positions.get(105);
  assert.ok(position && Number.isInteger(position.posX) && Number.isInteger(position.posY),
    'bot city must resolve to a collision-safe wilds cell');
  // The grid key follows from the resolved cell, so the city is served
  // wherever collision resolution placed it.
  const gridKey = `${Math.floor(position.posX * 20 / 1000)}_${Math.floor(position.posY * 20 / 1000)}`;
  const response = buildWildsGridResponse({
    mapId: WILDS_MAP_ID,
    reqGrid: gridKey,
    grade: 96,
    mapRows,
    positionRows: rows,
  });
  const served = response.baseCastle.find((entry) => Number(entry.id) === 105);
  assert.ok(served, 'bot city should be served as a baseCastle');
  assert.equal(served.type, 1);
  assert.equal(served.grade, 96);
  assert.equal(served.castleName, 'Bot City');
  assert.equal(served.posX, position.posX);
  assert.equal(served.posY, position.posY);
  assert.ok(String(botCity.Heroes || '').trim(), 'bot city must have a hero formation to be attackable');
});
