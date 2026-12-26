'use strict';

const OUTER_CITY_MAP_ID = 5;
const OUTER_CITY_POSITION_COST = 100;

function personalCastleSpawn(account, mapRows = []) {
  const saved = account && account.gameState && account.gameState.wildsCastlePosition;
  if (!saved || Number(saved.mapId || OUTER_CITY_MAP_ID) !== OUTER_CITY_MAP_ID
    || !Number.isInteger(Number(saved.posX)) || !Number.isInteger(Number(saved.posY))) return null;
  const map = (Array.isArray(mapRows) ? mapRows : []).find((row) => Number(row.Id) === OUTER_CITY_MAP_ID);
  const maxX = Math.floor(Number(map && map.Width) / 20);
  const maxY = Math.floor(Number(map && map.Height) / 20);
  const hasMapBounds = Number.isFinite(maxX) && maxX > 0
    && Number.isFinite(maxY) && maxY > 0;
  if (Number(saved.posX) < 0 || Number(saved.posY) < 0
    || (hasMapBounds && (Number(saved.posX) >= maxX || Number(saved.posY) >= maxY))) return null;
  return {
    mapId: OUTER_CITY_MAP_ID,
    posX: Number(saved.posX),
    posY: Number(saved.posY),
    leftEnergy: 0,
  };
}

function defaultOuterCityPosition(positionRows = [], mapRows = [], account = null) {
  const castleSpawn = personalCastleSpawn(account, mapRows);
  if (castleSpawn) return castleSpawn;
  const home = (Array.isArray(positionRows) ? positionRows : []).find((row) =>
    Number(row && row.ID) === 101 && Number(row && row.Type) === 1);
  const physicId = Math.floor(Number(home && home.PhysicId));
  if (!Number.isInteger(physicId) || physicId <= 0 || physicId >= 9000000) return null;
  const position = {
    mapId: OUTER_CITY_MAP_ID,
    posX: Math.floor(physicId / 1000),
    posY: physicId % 1000,
    leftEnergy: 0,
  };
  const map = (Array.isArray(mapRows) ? mapRows : []).find((row) => Number(row.Id) === OUTER_CITY_MAP_ID);
  const maxX = Math.floor(Number(map && map.Width) / 20);
  const maxY = Math.floor(Number(map && map.Height) / 20);
  if (maxX > 0 && maxY > 0
    && (position.posX < 0 || position.posY < 0 || position.posX >= maxX || position.posY >= maxY)) return null;
  return position;
}

function currentOuterCityPosition(account, positionRows = [], mapRows = []) {
  const saved = account && account.gameState && account.gameState.outerCityArmyPosition;
  const map = (Array.isArray(mapRows) ? mapRows : []).find((row) => Number(row.Id) === OUTER_CITY_MAP_ID);
  const maxX = Math.floor(Number(map && map.Width) / 20);
  const maxY = Math.floor(Number(map && map.Height) / 20);
  const hasMapBounds = Number.isFinite(maxX) && maxX > 0
    && Number.isFinite(maxY) && maxY > 0;
  if (saved && Number(saved.mapId) === OUTER_CITY_MAP_ID
    && Number.isInteger(Number(saved.posX)) && Number.isInteger(Number(saved.posY))
    && Number(saved.posX) >= 0 && Number(saved.posY) >= 0
    && (!hasMapBounds || Number(saved.posX) < maxX)
    && (!hasMapBounds || Number(saved.posY) < maxY)) {
    const town = defaultOuterCityPosition(positionRows, mapRows);
    const castleSpawn = personalCastleSpawn(account, mapRows);
    // Old accounts persisted the shared Town spawn as their army home. Move
    // only that legacy default to the account's personal castle; preserve any
    // player-selected Wilds army location.
    if (castleSpawn && town && Number(saved.posX) === town.posX && Number(saved.posY) === town.posY) {
      return castleSpawn;
    }
    return {
      mapId: OUTER_CITY_MAP_ID,
      posX: Number(saved.posX),
      posY: Number(saved.posY),
      leftEnergy: Math.max(0, Math.floor(Number(saved.leftEnergy) || 0)),
    };
  }
  return personalCastleSpawn(account, mapRows) || defaultOuterCityPosition(positionRows, mapRows);
}

function relocateOuterCityArmy(account, request, mapRows = [], positionRows = []) {
  const state = account && account.gameState || {};
  const payType = Math.floor(Number(request && request.payType) || 0);
  const mapId = Math.floor(Number(request && request.mapId) || OUTER_CITY_MAP_ID);
  const posX = Math.floor(Number(request && request.posX));
  const posY = Math.floor(Number(request && request.posY));
  const map = (Array.isArray(mapRows) ? mapRows : []).find((row) => Number(row.Id) === mapId);
  const maxX = Math.floor(Number(map && map.Width) / 20);
  const maxY = Math.floor(Number(map && map.Height) / 20);

  if (mapId !== OUTER_CITY_MAP_ID || !Number.isInteger(posX) || !Number.isInteger(posY)
    || maxX <= 0 || maxY <= 0 || posX < 0 || posY < 0 || posX >= maxX || posY >= maxY) {
    return { ok: false, reason: 'invalid-position' };
  }
  if (payType !== 1 && payType !== 2) return { ok: false, reason: 'invalid-pay-type' };

  const balens = Math.max(0, Math.floor(Number(state.balens) || 0));
  const boundBalens = Math.max(0, Math.floor(Number(state.boundBalens) || 0));
  if ((payType === 1 && balens < OUTER_CITY_POSITION_COST)
    || (payType === 2 && balens + boundBalens < OUTER_CITY_POSITION_COST)) {
    return { ok: false, reason: 'insufficient-balens' };
  }

  const boundSpent = payType === 2 ? Math.min(boundBalens, OUTER_CITY_POSITION_COST) : 0;
  const balensSpent = OUTER_CITY_POSITION_COST - boundSpent;
  const previous = currentOuterCityPosition(account, positionRows, mapRows);
  const position = {
    mapId,
    posX,
    posY,
    leftEnergy: Math.max(0, Math.floor(Number(previous && previous.leftEnergy) || 0)),
  };
  return {
    ok: true,
    changed: !previous || previous.mapId !== mapId || previous.posX !== posX || previous.posY !== posY,
    position,
    balensSpent,
    boundSpent,
    gameState: {
      ...state,
      balens: balens - balensSpent,
      boundBalens: boundBalens - boundSpent,
      outerCityArmyPosition: position,
    },
  };
}

module.exports = {
  OUTER_CITY_MAP_ID,
  OUTER_CITY_POSITION_COST,
  currentOuterCityPosition,
  defaultOuterCityPosition,
  relocateOuterCityArmy,
};
