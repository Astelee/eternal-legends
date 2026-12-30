'use strict';

const fs = require('node:fs');
const path = require('node:path');

const WILDS_MAP_ID = 5;
const WILDS_UNLOCK_GRADE = 15;
const POSITION_TILE_WORLD_SIZE = 20;
const REQUEST_GRID_WORLD_SIZE = 1000;
const MAX_POSITION_SPAWNS = 1000;
const CASTLE_CLEARANCE_TILES = 36;
const PLAYER_CASTLE_CLEARANCE_TILES = 28;
const MINE_CLEARANCE_TILES = 12;
const OBJECT_CLEARANCE_TILES = 7;
const ENEMY_CLEARANCE_TILES = 3;
// The release data already lists 42 gold-mine sites. Expanding each one
// into extra copies quadruples the mines on the map (168) and crowds the
// surroundings around the cities; the original shows the 42 base sites
// only, spaced out with legible labels. Keep the expansion off.
const EXTRA_MINE_SITE_COPIES = 0;
// The release data's RefreshNum is the total population for a monster row,
// but the official map shows only a fraction of it at once: captured Wilds
// grids had about 5-10x fewer entities than spawning the full RefreshNum.
// Divide the simultaneous spawns so the map reads like the original —
// spaced mobs with legible labels instead of a crowded field — keeping at
// least one of every row (bosses have RefreshNum 1 and must still appear).
const WILDS_SPAWN_DENSITY_DIVISOR = 5;
// The bundled client only renders Wilds NPCs within 850 world pixels (about
// 42 tiles) of the army or a castle. Keep a smaller safety buffer so enemies
// can be seen and attacked from the initial Wilds view without spawning on top
// of a player's castle or army.
const PLAYER_ENEMY_CLEARANCE_TILES = 12;
const SPAWN_BORDER_TILES = 8;
const NEARBY_CASTLE_SEARCH_RADIUS_TILES = 128;
// Bot stand-ins for player cities (quest 100 "Pilhar uma Cidade Hostil"
// and 411 "Pilhar cidades próximas duas vezes"): the quests ask the
// player to plunder another player's city, but this single-player realm
// has no other players. The injected static bot cities (105/106) cannot
// fill that role: they are served with occupyPlayerId 0 and the North /
// South City template (SonType 101), so the client treats them as the
// guild "surroundings dispute" (Out City War) cities, with no attack
// button — and they must not be changed. These two bots ARE player
// cities: they are served through the same player-castle record as a
// real player's castle (id 1_000_000_000 + userId, occupyPlayerId set,
// castleName = the bot's name), placed near the Town by the same
// placement real castles use, with the same weak guard formations as
// the static bot cities (heroes 1021/1022 x3). Attacking one is a normal
// Wilds city attack (battleType 4), so winning records quest condition
// type 8. Bot user ids live in the 900001+ range so they can never
// collide with a real account id.
const BOT_PLAYER_CITY_IDS = [900001, 900002];
const BOT_PLAYER_CITIES = new Map([
  [900001, { userId: 900001, nickName: 'Karfa', grade: WILDS_UNLOCK_GRADE, heroes: '1021,3' }],
  [900002, { userId: 900002, nickName: 'Karlan', grade: WILDS_UNLOCK_GRADE, heroes: '1022,3' }],
]);
// Fixed cells for the bot player-cities. Ring placement around the Town
// moves whenever the blocker set changes (a new mine copy, a new account,
// a nudged Town), so the bots' coordinates were never stable enough to
// tell the player where to go — and the player could not find them in a
// crowded map. These cells are south of the Town, clear of every static
// city, mine and landmark, 64-128 tiles from the Town (the "near the Town"
// band), and a short walk from the spawn. Client display coordinates
// ([X,Y] = floor(tile / 2.5)): Karfa (276,168), Karlan (348,176).
const BOT_PLAYER_CITY_POSITIONS = new Map([
  [900001, { posX: 690, posY: 420 }],
  [900002, { posX: 870, posY: 440 }],
]);

function wildsBotPlayerAccounts(accounts = []) {
  const realIds = new Set((Array.isArray(accounts) ? accounts : [])
    .map((entry) => Number(entry && (entry.userId ?? entry.user_id)) || 0));
  return BOT_PLAYER_CITY_IDS
    .filter((userId) => !realIds.has(userId))
    .map((userId) => {
      const bot = BOT_PLAYER_CITIES.get(userId);
      return {
        userId: bot.userId,
        nickName: bot.nickName,
        grade: bot.grade,
        gameState: {},
      };
    });
}

// The combat row a bot player-city resolves to when attacked: a Type 1
// city with the bot's guard formation, so the Wilds attack handler maps
// it to battleType 4 exactly like any other city.
function botPlayerCityRow(bot) {
  return {
    ID: 1_000_000_000 + Number(bot.userId),
    Type: 1,
    SonType: 101,
    Grade: Number(bot.grade) || WILDS_UNLOCK_GRADE,
    Heroes: String(bot.heroes || ''),
    Heros: String(bot.heroes || ''),
    Soldiers: '',
    Name_en: String(bot.nickName || ''),
    Name_pt: String(bot.nickName || ''),
    Name: String(bot.nickName || ''),
  };
}
const castlePositionCache = new WeakMap();
const opaquePositionCache = new WeakMap();
const enemyPositionCache = new WeakMap();

function hash32(value) {
  let hash = Number(value) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

function requestedGridSet(value) {
  const result = new Set();
  for (const entry of String(value || '').split(',')) {
    // The client requests screen chunks outside the map bounds too (for
    // example, `2_-1` at the north edge). Keep signed chunk coordinates so
    // the viewport list remains intact instead of silently dropping entries.
    const match = entry.trim().match(/^(-?\d+)_(-?\d+)$/);
    if (!match) continue;
    const x = Number(match[1]);
    const y = Number(match[2]);
    if (Number.isSafeInteger(x) && Number.isSafeInteger(y)) result.add(`${x}_${y}`);
  }
  return result;
}

function worldGridKey(posX, posY) {
  const worldX = Number(posX) * POSITION_TILE_WORLD_SIZE;
  const worldY = Number(posY) * POSITION_TILE_WORLD_SIZE;
  if (!Number.isFinite(worldX) || !Number.isFinite(worldY) || worldX < 0 || worldY < 0) return '';
  return `${Math.floor(worldX / REQUEST_GRID_WORLD_SIZE)}_${Math.floor(worldY / REQUEST_GRID_WORLD_SIZE)}`;
}

function staticPosition(row, maxTileX, maxTileY) {
  const physicId = Math.floor(Number(row && row.PhysicId));
  if (!Number.isInteger(physicId) || physicId <= 0 || physicId >= 9000000) return null;
  const posX = Math.floor(physicId / 1000);
  const posY = physicId % 1000;
  if (posX >= maxTileX || posY >= maxTileY) return null;
  return { posX, posY };
}

function distanceSquared(left, right) {
  const dx = Number(left.posX) - Number(right.posX);
  const dy = Number(left.posY) - Number(right.posY);
  return dx * dx + dy * dy;
}

function pointHasClearance(point, blockers, distanceForBlocker) {
  return (blockers || []).every((blocker) => {
    const distance = Math.max(0, Number(distanceForBlocker(blocker)) || 0);
    return distanceSquared(point, blocker) >= distance * distance;
  });
}

function hashedPoint(seedValue, attempt, maxTileX, maxTileY) {
  const usableX = Math.max(1, maxTileX - SPAWN_BORDER_TILES * 2);
  const usableY = Math.max(1, maxTileY - SPAWN_BORDER_TILES * 2);
  const seed = hash32(Number(seedValue) * 131 + Number(attempt) * 7919);
  return {
    posX: SPAWN_BORDER_TILES + (hash32(seed + 1) % usableX),
    posY: SPAWN_BORDER_TILES + (hash32(seed + 2) % usableY),
  };
}

function generatedCoordinateRanges(row, maxTileX, maxTileY) {
  const maxX = Math.max(SPAWN_BORDER_TILES, maxTileX - SPAWN_BORDER_TILES - 1);
  const maxY = Math.max(SPAWN_BORDER_TILES, maxTileY - SPAWN_BORDER_TILES - 1);
  // Wilds enemy templates used narrow legacy regions, which left most of the
  // map empty. Keep every configured enemy kind distributed across the whole
  // playable map; the deterministic seed keeps positions stable between
  // viewport and battle requests.
  return [{
    minX: SPAWN_BORDER_TILES,
    maxX,
    minY: SPAWN_BORDER_TILES,
    maxY,
  }];
}

function hashedRangePoint(seedValue, attempt, range) {
  const width = Math.max(1, range.maxX - range.minX + 1);
  const height = Math.max(1, range.maxY - range.minY + 1);
  const seed = hash32(Number(seedValue) * 131 + Number(attempt) * 7919);
  return {
    posX: range.minX + (hash32(seed + 1) % width),
    posY: range.minY + (hash32(seed + 2) % height),
  };
}

function squareRingPoint(anchor, radius, index) {
  if (radius <= 0) return { posX: Number(anchor.posX), posY: Number(anchor.posY) };
  const side = radius * 2;
  let cursor = Math.floor(Number(index) || 0) % (radius * 8);
  if (cursor < side + 1) return { posX: anchor.posX - radius + cursor, posY: anchor.posY - radius };
  cursor -= side + 1;
  if (cursor < side) return { posX: anchor.posX + radius, posY: anchor.posY - radius + 1 + cursor };
  cursor -= side;
  if (cursor < side) return { posX: anchor.posX + radius - 1 - cursor, posY: anchor.posY + radius };
  cursor -= side;
  return { posX: anchor.posX - radius, posY: anchor.posY + radius - 1 - cursor };
}

function wildsOpaqueStaticPositions({ mapId, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID || !Array.isArray(positionRows)) return new Map();
  const cached = opaquePositionCache.get(positionRows);
  if (cached && cached.mapRows === mapRows && cached.mapId === numericMapId) return cached.positions;

  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return new Map();
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  if (maxTileX <= 0 || maxTileY <= 0) return new Map();

  const staticRows = positionRows.filter((row) => [1, 2, 3, 7, 8].includes(Number(row.Type)));
  const blockers = staticRows.filter((row) => Number(row.Type) !== 3).flatMap((row) => {
    const position = staticPosition(row, maxTileX, maxTileY);
    if (!position) return [];
    const type = Number(row.Type);
    return [{ ...position, type, clearance: type === 1 ? CASTLE_CLEARANCE_TILES
      : type === 3 || type === 8 ? MINE_CLEARANCE_TILES : OBJECT_CLEARANCE_TILES }];
  });
  // Mine positions in the release config are packed into one narrow x-column
  // (and a second group uses out-of-map sentinel coordinates). Treat every
  // mine as relocatable so their existing configured identities and tiers are
  // spread deterministically throughout the playable map.
  const opaqueRows = staticRows.filter((row) => Number(row.Type) === 3
    || !staticPosition(row, maxTileX, maxTileY))
    .slice().sort((left, right) => Number(left.ID) - Number(right.ID));
  const positions = new Map();
  const placed = [];
  for (const row of opaqueRows) {
    const clearance = Number(row.Type) === 3 || Number(row.Type) === 8
      ? MINE_CLEARANCE_TILES : OBJECT_CLEARANCE_TILES;
    let point = null;
    for (let attempt = 0; attempt < 4096; attempt += 1) {
      const candidate = hashedPoint(Number(row.ID) * 17 + Number(row.Type), attempt, maxTileX, maxTileY);
      const clearOfStatic = pointHasClearance(candidate, blockers, (blocker) => Math.max(
        clearance,
        blocker.type === 1 ? CASTLE_CLEARANCE_TILES : blocker.clearance,
      ));
      if (!clearOfStatic || !pointHasClearance(candidate, placed, () => MINE_CLEARANCE_TILES)) continue;
      point = candidate;
      break;
    }
    if (!point) continue;
    positions.set(Number(row.ID), point);
    placed.push({ ...point, id: Number(row.ID), clearance });
  }

  opaquePositionCache.set(positionRows, { mapRows, mapId: numericMapId, positions });
  return positions;
}

function wildsStaticEntries({ mapId, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return [];
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  const opaque = wildsOpaqueStaticPositions({ mapId: numericMapId, mapRows, positionRows });
  return (positionRows || []).filter((row) => [1, 2, 3, 7, 8].includes(Number(row.Type)))
    .flatMap((row) => {
      const position = Number(row.Type) === 3
        ? opaque.get(Number(row.ID))
        : staticPosition(row, maxTileX, maxTileY) || opaque.get(Number(row.ID));
      if (!position) return [];
      const type = Number(row.Type);
      return [{ row, type, ...position, clearance: type === 1 ? CASTLE_CLEARANCE_TILES
        : type === 3 || type === 8 ? MINE_CLEARANCE_TILES : OBJECT_CLEARANCE_TILES }];
    });
}

function generatedPositions(row, maxTileX, maxTileY, blockers = [], occupied = []) {
  // RefreshNum is the release-configured population for this map row.
  // Spawning the full RefreshNum at once creates a much denser world than
  // the official map (captured Wilds grids showed about 5-10x fewer
  // entities), so spawn a fraction of it — at least one per row, so the
  // single-spawn bosses still appear.
  const refreshNum = Math.floor(Number(row && row.RefreshNum) || 0);
  const count = refreshNum <= 0 ? 0 : Math.max(1, Math.min(MAX_POSITION_SPAWNS,
    Math.floor(refreshNum / WILDS_SPAWN_DENSITY_DIVISOR)));
  if (maxTileX <= SPAWN_BORDER_TILES * 2 || maxTileY <= SPAWN_BORDER_TILES * 2 || !count) return [];

  const positions = [];
  const rowId = Number(row.ID) || 0;
  const ranges = generatedCoordinateRanges(row, maxTileX, maxTileY);
  for (let ordinal = 0; ordinal < count; ordinal += 1) {
    let point = null;
    // All enemy kinds use the full map range above.
    const range = ranges[ordinal % ranges.length];
    for (let attempt = 0; attempt < 256; attempt += 1) {
      const candidate = hashedRangePoint(rowId * 977 + ordinal * 131, attempt, range);
      if (!pointHasClearance(candidate, blockers, (blocker) => Math.max(
        ENEMY_CLEARANCE_TILES,
        Number(blocker.clearance) || 0,
      ))) continue;
      if (!pointHasClearance(candidate, [...occupied, ...positions], () => ENEMY_CLEARANCE_TILES)) continue;
      point = candidate;
      break;
    }
    if (point) positions.push({ id: rowId * 1000 + ordinal + 1, ...point });
  }
  return positions;
}

// ── Wilds boss lifecycle (Diego's report, 2026-12-30) ──────────────────
// A Wilds boss (Type 4 row, RefreshNum 1) disappears when killed and only
// reappears when its respawn timer (the row's RefreshMinute) zeroes, at a
// NEW random position inside the row's configured RefreshCoordinateRange.
// The randomness mechanic HALF-existed: every row carries
// RefreshCoordinateRange / RefreshMinute / RefreshNum in the release data,
// but generatedCoordinateRanges ignored the row's range (whole map) and
// hashedRangePoint is a deterministic hash, so a boss was ALWAYS at the
// same spot and never left the map — there was no kill tracking at all.
// The configured ranges are now honoured at respawn, and the pick is
// random (Math.random, the same source the drop roller uses).
//
// State lives in memory and in a JSON file in the server data dir (so a
// deploy/restart does not resurrect a boss mid-timer). It is keyed by
// position-row id; only Type 4 rows are tracked — elites/commons have
// many spawns per row and keep theirs.
const WILDS_BOSS_TYPE = 4;
const WILDS_BOSS_STATE_VERSION = 1;
const wildsBossLifecycle = new Map();
let wildsBossStateFile = null;
let wildsBossStateLoaded = false;

function wildsBossRespawnMinutes(row) {
  return Math.max(1, Math.floor(Number(row && row.RefreshMinute) || 60));
}

// The row's configured respawn ranges ("x1,x2,y1,y2|x1,x2,y1,y2"),
// clamped to the playable map. Falls back to the whole map when the row
// carries no usable range.
function wildsBossRespawnRanges(row, maxTileX, maxTileY) {
  const maxX = Math.max(SPAWN_BORDER_TILES, maxTileX - SPAWN_BORDER_TILES - 1);
  const maxY = Math.max(SPAWN_BORDER_TILES, maxTileY - SPAWN_BORDER_TILES - 1);
  const ranges = [];
  for (const part of String(row && row.RefreshCoordinateRange || '').split('|')) {
    const fields = part.split(',').map((entry) => Math.floor(Number(entry.trim())));
    if (fields.length !== 4 || fields.some((field) => !Number.isFinite(field))) continue;
    const [x1, x2, y1, y2] = fields;
    const minX = Math.max(SPAWN_BORDER_TILES, Math.min(x1, x2));
    const rangeMaxX = Math.min(maxX, Math.max(x1, x2));
    const minY = Math.max(SPAWN_BORDER_TILES, Math.min(y1, y2));
    const rangeMaxY = Math.min(maxY, Math.max(y1, y2));
    if (rangeMaxX < minX || rangeMaxY < minY) continue;
    ranges.push({ minX, maxX: rangeMaxX, minY, maxY: rangeMaxY });
  }
  if (ranges.length) return ranges;
  return [{ minX: SPAWN_BORDER_TILES, maxX, minY: SPAWN_BORDER_TILES, maxY }];
}

function loadWildsBossLifecycle() {
  if (wildsBossStateLoaded) return;
  wildsBossStateLoaded = true;
  if (!wildsBossStateFile) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(wildsBossStateFile, 'utf8'));
    if (parsed && parsed.version === WILDS_BOSS_STATE_VERSION
      && parsed.bosses && typeof parsed.bosses === 'object') {
      for (const [key, entry] of Object.entries(parsed.bosses)) {
        const rowId = Math.floor(Number(key)) || 0;
        if (!rowId || !entry || typeof entry !== 'object') continue;
        wildsBossLifecycle.set(rowId, {
          defeatedAtMs: Math.max(0, Math.floor(Number(entry.defeatedAtMs) || 0)),
          respawnAtMs: Math.max(0, Math.floor(Number(entry.respawnAtMs) || 0)),
          position: entry.position && Number.isInteger(entry.position.posX)
            && Number.isInteger(entry.position.posY)
            ? { posX: entry.position.posX, posY: entry.position.posY } : null,
        });
      }
    }
  } catch {
    // Missing or corrupt state starts empty; the boss simply stays up.
  }
}

function saveWildsBossLifecycle() {
  if (!wildsBossStateFile) return;
  try {
    const bosses = {};
    for (const [rowId, entry] of wildsBossLifecycle) {
      bosses[rowId] = {
        defeatedAtMs: entry.defeatedAtMs,
        respawnAtMs: entry.respawnAtMs,
        position: entry.position
          ? { posX: entry.position.posX, posY: entry.position.posY } : null,
      };
    }
    fs.mkdirSync(path.dirname(wildsBossStateFile), { recursive: true });
    fs.writeFileSync(wildsBossStateFile,
      JSON.stringify({ version: WILDS_BOSS_STATE_VERSION, bosses }, null, 2));
  } catch {
    // State is best-effort; a failed write never blocks the game.
  }
}

function setWildsBossStateFile(filePath) {
  wildsBossStateFile = filePath ? String(filePath) : null;
  wildsBossStateLoaded = false;
  wildsBossLifecycle.clear();
}

function resetWildsBossLifecycle() {
  wildsBossLifecycle.clear();
  wildsBossStateLoaded = false;
}

// Record that the boss of one Type 4 row was killed. Returns the entry
// ({ defeatedAtMs, respawnAtMs, position }) or null for non-boss rows.
function recordWildsBossDefeat(row, nowMs = Date.now()) {
  const rowId = Math.floor(Number(row && row.ID) || 0);
  if (!rowId || Number(row && row.Type) !== WILDS_BOSS_TYPE) return null;
  loadWildsBossLifecycle();
  const now = Math.max(0, Math.floor(Number(nowMs) || 0));
  const previous = wildsBossLifecycle.get(rowId);
  const entry = {
    defeatedAtMs: now,
    respawnAtMs: now + wildsBossRespawnMinutes(row) * 60000,
    // Keep the last known position: a boss killed at its respawn spot
    // can still be recognised by coordinates until it respawns again.
    position: previous && previous.position ? { ...previous.position } : null,
  };
  wildsBossLifecycle.set(rowId, entry);
  saveWildsBossLifecycle();
  return { ...entry };
}

function wildsBossDefeatInfo(rowId, nowMs = Date.now()) {
  loadWildsBossLifecycle();
  const entry = wildsBossLifecycle.get(Math.floor(Number(rowId) || 0));
  if (!entry) return null;
  const now = Math.max(0, Math.floor(Number(nowMs) || 0));
  return {
    defeatedAtMs: entry.defeatedAtMs,
    respawnAtMs: entry.respawnAtMs,
    remainingMs: Math.max(0, entry.respawnAtMs - now),
    respawned: now >= entry.respawnAtMs,
    position: entry.position ? { ...entry.position } : null,
  };
}

// Pick a random respawn point inside the row's configured ranges, clear
// of statics, castles and other spawns. `random` is injectable for tests.
function pickWildsBossRespawnPosition(row, maxTileX, maxTileY, blockers, occupied,
  random = Math.random) {
  const ranges = wildsBossRespawnRanges(row, maxTileX, maxTileY);
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const range = ranges[Math.floor(random() * ranges.length)] || ranges[0];
    const point = {
      posX: range.minX + Math.floor(random() * (range.maxX - range.minX + 1)),
      posY: range.minY + Math.floor(random() * (range.maxY - range.minY + 1)),
    };
    if (!pointHasClearance(point, blockers, (blocker) => Math.max(
      ENEMY_CLEARANCE_TILES, Number(blocker.clearance) || 0))) continue;
    if (!pointHasClearance(point, [...(occupied || []),], () => ENEMY_CLEARANCE_TILES)) continue;
    return point;
  }
  return null;
}

// Apply the boss lifecycle to a generated-position map (the cached map is
// never mutated: boss rows get fresh arrays). Defeated-and-waiting bosses
// vanish; respawned bosses appear at their stored random position (picked
// on first sight after the timer zeroes, then stable until the next kill).
// Returns the input map unchanged when no boss is tracked.
function applyWildsBossLifecycle(generated, { mapId, mapRows, positionRows, nowMs = Date.now() }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID || !Array.isArray(positionRows)
    || !(generated instanceof Map)) return generated;
  loadWildsBossLifecycle();
  if (!wildsBossLifecycle.size) return generated;
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return generated;
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  if (maxTileX <= 0 || maxTileY <= 0) return generated;
  const bossRows = positionRows.filter((row) => Number(row.Type) === WILDS_BOSS_TYPE);
  if (!bossRows.length) return generated;
  const now = Math.max(0, Math.floor(Number(nowMs) || 0));
  const result = new Map(generated);
  const blockers = wildsStaticEntries({ mapId: numericMapId, mapRows, positionRows })
    .filter((entry) => entry.type !== 1)
    .concat([...wildsCastlePositions({ mapId: numericMapId, mapRows, positionRows }).values()]
      .map((point) => ({ ...point, type: 1, clearance: CASTLE_CLEARANCE_TILES })));
  const occupied = [];
  for (const positions of result.values()) occupied.push(...positions);
  let changed = false;
  for (const row of bossRows) {
    const rowId = Number(row.ID) || 0;
    const entry = wildsBossLifecycle.get(rowId);
    if (!entry) continue;
    if (now < entry.respawnAtMs) {
      if ((result.get(rowId) || []).length) {
        result.set(rowId, []);
        changed = true;
      }
      continue;
    }
    if (!entry.position) {
      entry.position = pickWildsBossRespawnPosition(row, maxTileX, maxTileY, blockers, occupied);
      saveWildsBossLifecycle();
    }
    if (entry.position) {
      const position = { id: rowId * 1000 + 1, ...entry.position };
      result.set(rowId, [position]);
      occupied.push(position);
      changed = true;
    }
    // No clear point could be picked: the boss stays hidden and the next
    // grid request retries the pick.
  }
  return changed ? result : generated;
}

// Does an attack request (position id, row id, or last known coordinates)
// name a boss that is currently defeated and waiting to respawn? Used by
// the attack handler so the player hears "already defeated, back in X
// minutes" instead of the generic "no attackable enemy here".
function wildsDefeatedBossForTarget({ targetId, posX, posY, mapRows, positionRows, nowMs = Date.now() }) {
  loadWildsBossLifecycle();
  if (!wildsBossLifecycle.size) return null;
  const map = (mapRows || []).find((row) => Number(row.Id) === WILDS_MAP_ID);
  const maxTileX = map ? Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE) : 0;
  const maxTileY = map ? Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE) : 0;
  const rawX = Math.floor(Number(posX));
  const rawY = Math.floor(Number(posY));
  const tileX = maxTileX > 0 && rawX >= maxTileX && rawX < Number(map.Width)
    ? Math.floor(rawX / POSITION_TILE_WORLD_SIZE) : rawX;
  const tileY = maxTileY > 0 && rawY >= maxTileY && rawY < Number(map.Height)
    ? Math.floor(rawY / POSITION_TILE_WORLD_SIZE) : rawY;
  const requestedTargetId = Math.floor(Number(targetId) || 0);
  for (const row of positionRows || []) {
    if (Number(row.Type) !== WILDS_BOSS_TYPE) continue;
    const rowId = Number(row.ID) || 0;
    const info = wildsBossDefeatInfo(rowId, nowMs);
    if (!info || info.respawned) continue;
    if (requestedTargetId > 0
      && (requestedTargetId === rowId || requestedTargetId === rowId * 1000 + 1)) {
      return { row, ...info };
    }
    if (info.position && Number.isInteger(tileX) && Number.isInteger(tileY)
      && Number(info.position.posX) === tileX && Number(info.position.posY) === tileY) {
      return { row, ...info };
    }
  }
  return null;
}

function wildsCastlePositions({ mapId, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID || !Array.isArray(positionRows)) return new Map();
  const cached = castlePositionCache.get(positionRows);
  if (cached && cached.mapRows === mapRows && cached.mapId === numericMapId) return cached.positions;

  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return new Map();
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  if (maxTileX <= 0 || maxTileY <= 0) return new Map();

  // Keep static cities clear of mine, treasure, and landmark sprites. Enemies
  // are placed after this stable map is built and use these adjusted sites as
  // blockers, so town and high-level spawns never crowd the default entrance.
  const blockers = wildsStaticEntries({ mapId: numericMapId, mapRows, positionRows })
    .filter((entry) => entry.type !== 1);

  const castleRows = positionRows.filter((row) => Number(row.Type) === 1)
    .slice().sort((left, right) => Number(left.ID) - Number(right.ID));
  const positions = new Map();
  const placed = [];
  for (const row of castleRows) {
    const original = staticPosition(row, maxTileX, maxTileY);
    if (!original) continue;
    const otherCastles = castleRows.filter((other) => Number(other.ID) !== Number(row.ID))
      .map((other) => staticPosition(other, maxTileX, maxTileY))
      .filter(Boolean).map((point) => ({ ...point, clearance: CASTLE_CLEARANCE_TILES }));
    const obstacles = [...blockers, ...placed, ...otherCastles];
    const isClear = (candidate) => pointHasClearance(candidate, obstacles, (point) => point.type === 1
      ? CASTLE_CLEARANCE_TILES * 2
      : CASTLE_CLEARANCE_TILES + Math.max(point.clearance || 0, 10));

    let position = original;
    if (!isClear(original)) {
      for (let radius = 1; radius <= 64; radius += 1) {
        let best = null;
        let bestDistanceSquared = Infinity;
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
            const candidate = { posX: original.posX + dx, posY: original.posY + dy };
            if (candidate.posX < 0 || candidate.posY < 0
              || candidate.posX >= maxTileX || candidate.posY >= maxTileY
              || !isClear(candidate)) continue;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared < bestDistanceSquared) {
              best = candidate;
              bestDistanceSquared = distanceSquared;
            }
          }
        }
        if (best) {
          position = best;
          break;
        }
      }
    }
    positions.set(Number(row.ID), position);
    placed.push({ ...position, clearance: CASTLE_CLEARANCE_TILES, type: 1 });
  }

  castlePositionCache.set(positionRows, { mapRows, mapId: numericMapId, positions });
  return positions;
}

function wildsGeneratedPositionMap({ mapId, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID || !Array.isArray(positionRows)) return new Map();
  const cached = enemyPositionCache.get(positionRows);
  if (cached && cached.mapRows === mapRows && cached.mapId === numericMapId) return cached.positions;
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return new Map();
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  const castlePositions = wildsCastlePositions({ mapId: numericMapId, mapRows, positionRows });
  const blockers = wildsStaticEntries({ mapId: numericMapId, mapRows, positionRows })
    .filter((entry) => entry.type !== 1)
    .concat([...castlePositions.values()].map((point) => ({
      ...point, type: 1, clearance: CASTLE_CLEARANCE_TILES,
    })));
  const positions = new Map();
  const occupied = [];
  for (const row of positionRows.filter((entry) => Number(entry.Type) >= 4 && Number(entry.Type) <= 6)
    .slice().sort((left, right) => Number(left.ID) - Number(right.ID))) {
    const generated = generatedPositions(row, maxTileX, maxTileY, blockers, occupied);
    positions.set(Number(row.ID), generated);
    occupied.push(...generated);
  }
  enemyPositionCache.set(positionRows, { mapRows, mapId: numericMapId, positions });
  return positions;
}

function wildsPlayableGeneratedPositionMap({ mapId, mapRows, positionRows, accounts = [], nowMs = Date.now() }) {
  const generated = wildsGeneratedPositionMap({ mapId, mapRows, positionRows });
  const safeSpawns = [];
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (Number(account && account.grade) < WILDS_UNLOCK_GRADE) continue;
    const state = account && account.gameState || {};
    // Keep the sanctuary around the player's personal castle fixed. Filtering
    // around the moving army makes an enemy disappear from the server's target
    // list as soon as the army approaches it, so the client can still show the
    // mob but every attack is rejected as target-not-found.
    for (const value of [state.wildsCastlePosition]) {
      if (!value || Number(value.mapId || WILDS_MAP_ID) !== Number(mapId)) continue;
      const posX = Math.floor(Number(value.posX));
      const posY = Math.floor(Number(value.posY));
      if (Number.isInteger(posX) && Number.isInteger(posY)) safeSpawns.push({ posX, posY });
    }
  }
  if (!safeSpawns.length) {
    return applyWildsBossLifecycle(generated, { mapId, mapRows, positionRows, nowMs });
  }
  const filtered = new Map();
  for (const [rowId, positions] of generated) {
    filtered.set(rowId, positions.filter((point) => pointHasClearance(
      point, safeSpawns, () => PLAYER_ENEMY_CLEARANCE_TILES,
    )));
  }
  return applyWildsBossLifecycle(filtered, { mapId, mapRows, positionRows, nowMs });
}

function wildsPlayerCastlePositions({ mapId, mapRows, positionRows, accounts = [] }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID) return new Map();
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return new Map();
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  const castlePositions = wildsCastlePositions({ mapId: numericMapId, mapRows, positionRows });
  const staticBlockers = wildsStaticEntries({ mapId: numericMapId, mapRows, positionRows })
    .filter((entry) => entry.type !== 1)
    .concat([...castlePositions.values()].map((point) => ({
      ...point, type: 1, clearance: CASTLE_CLEARANCE_TILES,
    })));
  const armyBlockers = (Array.isArray(accounts) ? accounts : []).flatMap((account) => {
    const position = account && account.gameState && account.gameState.outerCityArmyPosition;
    if (!position || Number(position.mapId || numericMapId) !== numericMapId) return [];
    const posX = Math.floor(Number(position.posX));
    const posY = Math.floor(Number(position.posY));
    if (!Number.isInteger(posX) || !Number.isInteger(posY)
      || posX < SPAWN_BORDER_TILES || posY < SPAWN_BORDER_TILES
      || posX >= maxTileX - SPAWN_BORDER_TILES || posY >= maxTileY - SPAWN_BORDER_TILES) return [];
    return [{
      posX,
      posY,
      userArmy: true,
      userId: Math.floor(Number(account.userId ?? account.user_id) || 0),
    }];
  });
  // Enemy spawns are filtered around these saved castle points at response
  // time. Treating every generated enemy as a permanent castle blocker made
  // valid saved castles drift across the map whenever spawn density changed.
  const globalBlockers = [...staticBlockers, ...armyBlockers];
  const placed = [];
  const positions = new Map();
  const orderedAccounts = (Array.isArray(accounts) ? accounts : []).filter((account) =>
    Number(account && (account.userId ?? account.user_id)) > 0
      && Number(account.grade) >= WILDS_UNLOCK_GRADE)
    .slice().sort((left, right) => Number(left.userId ?? left.user_id) - Number(right.userId ?? right.user_id));
  const validPosition = (value) => value && Number(value.mapId || numericMapId) === numericMapId
    && Number.isInteger(Number(value.posX)) && Number.isInteger(Number(value.posY))
    && Number(value.posX) >= SPAWN_BORDER_TILES && Number(value.posY) >= SPAWN_BORDER_TILES
    && Number(value.posX) < maxTileX - SPAWN_BORDER_TILES
    && Number(value.posY) < maxTileY - SPAWN_BORDER_TILES;
  const clear = (point, playerBlockers, blockers = globalBlockers, ownerId = 0) => pointHasClearance(point,
    [...blockers, ...playerBlockers].filter((blocker) =>
      !(blocker.userArmy && Number(blocker.userId) === Number(ownerId))), (blocker) => {
      if (blocker.userCastle) return PLAYER_CASTLE_CLEARANCE_TILES * 2;
      if (blocker.userArmy) return 8;
      if (blocker.type === 1) return PLAYER_CASTLE_CLEARANCE_TILES + CASTLE_CLEARANCE_TILES;
      return PLAYER_CASTLE_CLEARANCE_TILES + Math.max(blocker.clearance || 0, ENEMY_CLEARANCE_TILES);
    });

  for (const account of orderedAccounts) {
    const userId = Math.floor(Number(account.userId ?? account.user_id));
    // Bot player-cities sit on fixed cells (see BOT_PLAYER_CITY_POSITIONS):
    // ring placement drifts whenever the blocker set changes, so a fixed
    // cell is the only way the player can be told where to go and find
    // them there. If the fixed cell is ever blocked (a real castle moved
    // onto it), fall through to the normal ring search so the bot still
    // gets a cell instead of disappearing.
    const botFixed = BOT_PLAYER_CITY_POSITIONS.get(userId);
    if (botFixed) {
      const fixed = { posX: botFixed.posX, posY: botFixed.posY };
      if (validPosition({ mapId: numericMapId, ...fixed })
        && clear(fixed, placed, globalBlockers, userId)) {
        positions.set(userId, fixed);
        placed.push({ ...fixed, userCastle: true });
        continue;
      }
    }
    const saved = account.gameState && account.gameState.wildsCastlePosition;
    let position = validPosition(saved) ? { posX: Number(saved.posX), posY: Number(saved.posY) } : null;
    if (!position || !clear(position, placed, globalBlockers, userId)) {
      position = null;
      const savedArmyPosition = account.gameState && account.gameState.outerCityArmyPosition;
      const preferredAnchor = validPosition(savedArmyPosition) ? savedArmyPosition
        : castlePositions.get(101) || [...castlePositions.values()][0]
          || { posX: Math.floor(maxTileX / 2), posY: Math.floor(maxTileY / 2) };
      const anchor = {
        posX: Number(preferredAnchor.posX),
        posY: Number(preferredAnchor.posY),
      };
      const nearbyReach = Math.ceil(NEARBY_CASTLE_SEARCH_RADIUS_TILES * Math.SQRT2
        + PLAYER_CASTLE_CLEARANCE_TILES * 2);
      const nearbyBlockers = globalBlockers.filter((blocker) =>
        distanceSquared(anchor, blocker) <= nearbyReach * nearbyReach);
      for (let radius = 0; radius <= NEARBY_CASTLE_SEARCH_RADIUS_TILES && !position; radius += 4) {
        const ringSize = radius === 0 ? 1 : radius * 8;
        const first = radius === 0 ? 0 : hash32(userId * 1_000_003 + radius * 7919) % ringSize;
        const sampleStep = radius === 0 ? 1 : Math.max(1, Math.floor(ringSize / 96));
        for (let offset = 0; offset < ringSize; offset += sampleStep) {
          const candidate = squareRingPoint(anchor, radius, first + offset);
          if (!validPosition(candidate) || !clear(candidate, placed, nearbyBlockers, userId)) continue;
          position = candidate;
          break;
        }
      }
      for (let attempt = 0; attempt < 8192 && !position; attempt += 1) {
        const candidate = hashedPoint(userId * 1_000_003 + 71, attempt, maxTileX, maxTileY);
        if (clear(candidate, placed, globalBlockers, userId)) position = candidate;
      }
    }
    if (!position) continue;
    positions.set(userId, position);
    placed.push({ ...position, userCastle: true });
  }
  return positions;
}

function wildsPositionForRow(row, mapId, mapRows, positionRows, castlePositions) {
  if (Number(row && row.Type) === 1) {
    return castlePositions.get(Number(row.ID)) || null;
  }
  if (Number(row && row.Type) === 3) {
    return wildsOpaqueStaticPositions({ mapId, mapRows, positionRows }).get(Number(row.ID)) || null;
  }
  const map = (mapRows || []).find((entry) => Number(entry.Id) === Number(mapId));
  if (!map) return null;
  return staticPosition(row, Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE),
    Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE))
    || wildsOpaqueStaticPositions({ mapId, mapRows, positionRows }).get(Number(row.ID)) || null;
}

function wildsPlayerCastleRecord(account, position, mapId) {
  const userId = Math.floor(Number(account && (account.userId ?? account.user_id)) || 0);
  if (userId <= 0 || !position) return null;
  const grade = Math.max(1, Math.floor(Number(account.grade) || 1));
  const nickname = String(account.nickName ?? account.nick_name ?? '').slice(0, 48);
  return {
    id: 1_000_000_000 + userId,
    mapId: Number(mapId),
    posX: Number(position.posX),
    posY: Number(position.posY),
    // Player castles use the Town entry from t_s_mapphysicposition. The old
    // city-building template id was not a Wilds position template and made
    // the client castle renderer dereference a missing SonType.
    templateId: 101,
    type: 1,
    occupyPlayerId: userId,
    occupyPlayerName: nickname,
    occupyLeagueName: '',
    state: 1,
    defenceLefttime: 0,
    castleName: nickname || 'Player Castle',
    leftEnergy: 0,
    grade,
    isDefenceBuffer: false,
    vipCastleView: 1,
    vipType: 0,
    vipGrade: 0,
  };
}

function findWildsStaticPosition({ mapId, type, posX, posY, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  const numericType = Math.floor(Number(type) || 0);
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (numericMapId !== WILDS_MAP_ID || !map) return null;
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  let tileX = Math.floor(Number(posX));
  let tileY = Math.floor(Number(posY));
  if (tileX >= maxTileX && tileX < Number(map.Width)) tileX = Math.floor(tileX / POSITION_TILE_WORLD_SIZE);
  if (tileY >= maxTileY && tileY < Number(map.Height)) tileY = Math.floor(tileY / POSITION_TILE_WORLD_SIZE);
  if (!Number.isInteger(tileX) || !Number.isInteger(tileY)
    || tileX < 0 || tileY < 0 || tileX >= maxTileX || tileY >= maxTileY) return null;
  const castlePositions = wildsCastlePositions({ mapId: numericMapId, mapRows, positionRows });
  for (const row of positionRows || []) {
    if (Number(row.Type) !== numericType) continue;
    const position = wildsPositionForRow(row, numericMapId, mapRows, positionRows, castlePositions);
    if (position && Number(position.posX) === tileX && Number(position.posY) === tileY) {
      return { row, position: { id: Number(row.ID), ...position } };
    }
  }
  return null;
}

function wildsStaticPositionById({ mapId, type, id, mapRows, positionRows }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  const row = (positionRows || []).find((entry) => Number(entry.Type) === Number(type)
    && Number(entry.ID) === Number(id));
  if (numericMapId !== WILDS_MAP_ID || !row) return null;
  const castlePositions = wildsCastlePositions({ mapId: numericMapId, mapRows, positionRows });
  const position = wildsPositionForRow(row, numericMapId, mapRows, positionRows, castlePositions);
  return position ? { row, position: { id: Number(row.ID), ...position } } : null;
}

function wildsMineOccupations(accounts = []) {
  const occupations = [];
  for (const account of Array.isArray(accounts) ? accounts : []) {
    const gameState = account && account.gameState && typeof account.gameState === 'object'
      ? account.gameState : {};
    const userId = Math.floor(Number(account && (account.userId ?? account.user_id)) || 0);
    const playerName = String(account && (account.nickName ?? account.nick_name) || '');
    for (const entry of Array.isArray(gameState.wildsMineOccupations)
      ? gameState.wildsMineOccupations : []) {
      const positionId = Math.floor(Number(entry && entry.positionId) || 0);
      const nodeId = Math.floor(Number(entry && entry.nodeId) || 0);
      const sonNodeId = Math.floor(Number(entry && entry.sonNodeId) || 0);
      if (userId <= 0 || positionId <= 0 || nodeId <= 0 || sonNodeId <= 0) continue;
      occupations.push({
        mapId: Math.floor(Number(entry.mapId) || WILDS_MAP_ID),
        positionId,
        nodeId,
        sonNodeId,
        userId,
        playerName,
        guildId: Math.floor(Number(entry.guildId) || 0),
        startedAt: Math.max(0, Math.floor(Number(entry.startedAt) || 0)),
      });
    }
  }
  return occupations;
}

function expandWildsMineSites(positionRows, mapMineRows, copies = EXTRA_MINE_SITE_COPIES) {
  const expandedPositions = Array.isArray(positionRows) ? [...positionRows] : [];
  const expandedMineRows = Array.isArray(mapMineRows) ? [...mapMineRows] : [];
  const sourceMineSites = expandedPositions.filter((row) => Number(row.Type) === 3)
    .slice().sort((left, right) => Number(left.ID) - Number(right.ID));
  const extraCopies = Math.max(0, Math.min(8, Math.floor(Number(copies) || 0)));
  for (let copy = 1; copy <= extraCopies; copy += 1) {
    for (const source of sourceMineSites) {
      const sourceId = Math.floor(Number(source.ID) || 0);
      const virtualId = 100000 + copy * 1000 + sourceId;
      expandedPositions.push({
        ...source,
        ID: virtualId,
        TemplateId: Math.floor(Number(source.TemplateId) || sourceId),
        // Sentinel coordinates deliberately route these copies through the
        // stable whole-map placement path instead of the clustered release X.
        PhysicId: 0,
      });
      for (const mine of mapMineRows || []) {
        if (Number(mine.Positionid) !== sourceId) continue;
        expandedMineRows.push({ ...mine, Positionid: virtualId });
      }
    }
  }
  return { positionRows: expandedPositions, mapMineRows: expandedMineRows };
}

function wildLandRecord(row, position, mapId, {
  mapMineRows = [], occupations = [], accountId = 0,
} = {}) {
  const type = Number(row.Type);
  const siteOccupations = type === 3
    ? occupations.filter((entry) => entry.mapId === Number(mapId)
      && entry.positionId === Number(row.ID)) : [];
  const ownSiteOccupations = siteOccupations.filter((entry) => entry.userId === Number(accountId));
  const allNodeInfo = type === 3
    ? mapMineRows.filter((mine) => Number(mine.Positionid) === Number(row.ID))
      .sort((left, right) => Number(left.Grade) - Number(right.Grade))
      .map((mine) => {
        const nodeOccupations = siteOccupations.filter((entry) => entry.nodeId === Number(mine.ID));
        const ownNodeOccupations = nodeOccupations.filter((entry) => entry.userId === Number(accountId));
        return {
          posId: Number(row.ID),
          nodeId: Number(mine.ID),
          occupyNum: ownNodeOccupations.length,
          allOccupyNum: nodeOccupations.length,
          posX: Number(position.posX),
          posY: Number(position.posY),
        };
      }) : [];
  return {
    id: Number(position.id),
    mapId,
    posX: Number(position.posX),
    posY: Number(position.posY),
    templateId: Math.floor(Number(row.TemplateId) || Number(row.ID)),
    type,
    occupyPlayerId: 0,
    occupyPlayerName: '',
    occupyLeagueName: '',
    state: 1,
    refreshTime: 0,
    armyPawn: [],
    curArmyId: [],
    allNodeInfo,
    level: Number(row.Grade) || 0,
    occupyNodeInfo: siteOccupations.map((entry) => ({
      posId: entry.positionId,
      nodeId: entry.nodeId,
      sonNodeId: entry.sonNodeId,
      occupyPlayerId: entry.userId,
      playerName: entry.playerName,
      guildId: entry.guildId,
      isOccupy: true,
    })),
    occupyGuildId: 0,
    startFightTime: '',
  };
}

// Injected bot cities (BOT_CITY_ROWS in server/index.js) have no row in
// t_s_mapphysicposition, so their id cannot be the template: the client
// looks the template up in that table and dereferences a missing SonType,
// freezing the outer-city globe — the same failure the player castle already
// guards against with a hardcoded templateId 101. Their SonType (101, the
// North City row) is a template the client already has.
const INJECTED_BOT_CITY_IDS = new Set([105, 106]);

function castleRecord(row, position, mapId) {
  const rowId = Number(row.ID);
  return {
    id: rowId,
    mapId,
    posX: Number(position.posX),
    posY: Number(position.posY),
    templateId: INJECTED_BOT_CITY_IDS.has(rowId)
      ? (Number(row.SonType) || 101)
      : rowId,
    type: 1,
    occupyPlayerId: 0,
    occupyPlayerName: '',
    occupyLeagueName: '',
    state: 1,
    defenceLefttime: 0,
    castleName: String(row.Name_en || ''),
    leftEnergy: 0,
    grade: Number(row.Grade) || 0,
    isDefenceBuffer: false,
    vipCastleView: 1,
    vipType: 0,
    vipGrade: 0,
  };
}

function buildWildsMineDetail({ positionRow, position, mineRow, occupations = [] }) {
  const total = Math.max(0, Math.floor(Number(mineRow && mineRow.TotalNum) || 0));
  const positionId = Math.floor(Number(positionRow && positionRow.ID) || 0);
  const nodeId = Math.floor(Number(mineRow && mineRow.ID) || 0);
  const occupiedBySlot = new Map((Array.isArray(occupations) ? occupations : [])
    .filter((entry) => Number(entry.positionId) === positionId && Number(entry.nodeId) === nodeId)
    .map((entry) => [Number(entry.sonNodeId), entry]));
  const nodeMineInfo = [];
  for (let sonNodeId = 1; sonNodeId <= total; sonNodeId += 1) {
    const owner = occupiedBySlot.get(sonNodeId);
    nodeMineInfo.push({
      posId: positionId,
      nodeId,
      sonNodeId,
      occupyPlayerId: Number(owner && owner.userId) || 0,
      playerName: String(owner && owner.playerName || ''),
      guildId: Number(owner && owner.guildId) || 0,
      isOccupy: Boolean(owner),
    });
  }
  return {
    posId: positionId,
    nodeId,
    posX: Number(position && position.posX) || 0,
    posY: Number(position && position.posY) || 0,
    nodeMineInfo,
    count: total,
  };
}

function wildsAllInfoRecords({ mapId, grade, mapRows, positionRows, mapMineRows, accounts, account }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID) return [];
  // Below the Wilds unlock grade (15) only cities (Type 1) are sent: the
  // level-1 "attack a city" quests (100/411) need an attackable city, while
  // mines, bosses and mobs stay gated until grade 15.
  const belowWildsUnlock = Number(grade) < WILDS_UNLOCK_GRADE;
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return [];
  const occupations = wildsMineOccupations(accounts);
  const accountId = Number(account && account.userId) || 0;
  const castlePositions = wildsCastlePositions({
    mapId: numericMapId, mapRows, positionRows,
  });
  const records = [];
  for (const row of positionRows || []) {
    if (![1, 2, 3, 7, 8].includes(Number(row.Type))) continue;
    if (belowWildsUnlock && Number(row.Type) !== 1) continue;
    const position = wildsPositionForRow(row, numericMapId, mapRows, positionRows, castlePositions);
    if (!position) continue;
    const record = wildLandRecord(row, { id: Number(row.ID), ...position }, numericMapId, {
      mapMineRows,
      occupations,
      accountId,
    });
    if (Number(row.Type) === 1) records.push(castleRecord(row, position, numericMapId));
    else records.push(record);
  }
  return records;
}

function wildsBossPositions({ mapId, mapRows, positionRows, accounts = [], nowMs = Date.now() }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID) return [];
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return [];
  // Type 4 rows are Wilds bosses (one spawn per configured position).
  // Type 5/6 are regular and elite mobs; including them here floods the
  // boss panel with hundreds of unrelated encounters.
  const generated = wildsPlayableGeneratedPositionMap({ mapId: numericMapId, mapRows, positionRows, accounts, nowMs });
  return (positionRows || []).filter((row) => Number(row.Type) === 4)
    .flatMap((row) => (generated.get(Number(row.ID)) || [])
      .map((position) => ({ row, position })));
}

function buildWildsGridResponse({ mapId, reqGrid, grade, mapRows, positionRows,
  mapMineRows = [], accounts = [], account = null, nowMs = Date.now() }) {
  const response = { reqGrid: String(reqGrid || ''), wildLand: [], baseCastle: [] };
  const numericMapId = Math.floor(Number(mapId) || 0);
  if (numericMapId !== WILDS_MAP_ID) return response;
  // Below the Wilds unlock grade (15) only cities (Type 1) are sent: the
  // level-1 "attack a city" quests (100/411) need an attackable city, while
  // mines, bosses and mobs stay gated until grade 15.
  const belowWildsUnlock = Number(grade) < WILDS_UNLOCK_GRADE;
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return response;

  const wantedGrids = requestedGridSet(reqGrid);
  if (!wantedGrids.size) return response;
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  if (maxTileX <= 0 || maxTileY <= 0) return response;

  const occupations = wildsMineOccupations(accounts);
  const accountId = Number(account && account.userId) || 0;
  const castlePositions = wildsCastlePositions({
    mapId: numericMapId, mapRows, positionRows,
  });
  const generated = wildsPlayableGeneratedPositionMap({ mapId: numericMapId, mapRows, positionRows, accounts, nowMs });
  // Bot player-cities (quest 100/411 targets) join the castle list after
  // the real accounts: they sort last by user id, so real castles keep
  // exactly the positions they had without the bots, and the bots are
  // placed clear of every real castle and static city.
  const castleAccounts = [...(accounts || []), ...wildsBotPlayerAccounts(accounts)];
  const playerCastles = wildsPlayerCastlePositions({
    mapId: numericMapId, mapRows, positionRows, accounts: castleAccounts,
  });
  for (const row of positionRows || []) {
    const type = Number(row.Type);
    if (belowWildsUnlock && type !== 1) continue;
    let positions = [];
    if (type >= 4 && type <= 6) {
      positions = generated.get(Number(row.ID)) || [];
    } else if ([1, 2, 3, 7, 8].includes(type)) {
      const position = wildsPositionForRow(row, numericMapId, mapRows, positionRows, castlePositions);
      if (position) positions = [{ id: Number(row.ID), ...position }];
    } else if (type !== 1) {
      continue;
    }

    for (const position of positions) {
      if (!wantedGrids.has(worldGridKey(position.posX, position.posY))) continue;
      if (type === 1) response.baseCastle.push(castleRecord(row, position, numericMapId));
      else response.wildLand.push(wildLandRecord(row, position, numericMapId, {
        mapMineRows,
        occupations,
        accountId,
      }));
    }
  }
  for (const player of castleAccounts) {
    const userId = Number(player && (player.userId ?? player.user_id)) || 0;
    const position = playerCastles.get(userId);
    // Keep the requesting player's own castle available to the HUD's Castle
    // shortcut even when the current viewport is elsewhere. The bot
    // player-cities (quest 100/411 targets) are always sent too: the client
    // only requests the grids of the current viewport, so a bot outside it
    // never reaches the map and the quest can never be started (reported
    // Dec 29: Karfa did not appear on the map). Other real player castles
    // remain viewport-filtered.
    const alwaysInclude = userId === accountId || BOT_PLAYER_CITY_IDS.includes(userId);
    if (!position || (!alwaysInclude
      && !wantedGrids.has(worldGridKey(position.posX, position.posY)))) continue;
    const record = wildsPlayerCastleRecord(player, position, numericMapId);
    if (record) response.baseCastle.push(record);
  }
  return response;
}

function findWildsPosition({ mapId, posX, posY, targetId, mapRows, positionRows, accounts = [], nowMs = Date.now() }) {
  const numericMapId = Math.floor(Number(mapId) || 0);
  const rawX = Math.floor(Number(posX));
  const rawY = Math.floor(Number(posY));
  if (numericMapId !== WILDS_MAP_ID) return null;
  const map = (mapRows || []).find((row) => Number(row.Id) === numericMapId);
  if (!map) return null;
  const maxTileX = Math.floor(Number(map.Width) / POSITION_TILE_WORLD_SIZE);
  const maxTileY = Math.floor(Number(map.Height) / POSITION_TILE_WORLD_SIZE);
  const tileX = rawX >= maxTileX && rawX < Number(map.Width)
    ? Math.floor(rawX / POSITION_TILE_WORLD_SIZE) : rawX;
  const tileY = rawY >= maxTileY && rawY < Number(map.Height)
    ? Math.floor(rawY / POSITION_TILE_WORLD_SIZE) : rawY;
  const requestedTargetId = Math.floor(Number(targetId) || 0);
  const hasPosition = Number.isInteger(tileX) && Number.isInteger(tileY)
    && tileX >= 0 && tileY >= 0 && tileX < maxTileX && tileY < maxTileY;
  let coordinateMatch = null;
  let templateMatch = null;
  let templateMatchCount = 0;
  const castlePositions = wildsCastlePositions({
    mapId: numericMapId, mapRows, positionRows,
  });
  const generated = wildsPlayableGeneratedPositionMap({ mapId: numericMapId, mapRows, positionRows, accounts, nowMs });
  for (const row of positionRows || []) {
    const type = Number(row.Type);
    let positions = [];
    if (type >= 4 && type <= 6) {
      positions = generated.get(Number(row.ID)) || [];
    } else if ([1, 2, 3, 7, 8].includes(type)) {
      const position = wildsPositionForRow(row, numericMapId, mapRows, positionRows, castlePositions);
      if (position) positions = [{ id: Number(row.ID), ...position }];
    }
    for (const position of positions) {
      const candidate = { row, position, mapId: numericMapId };
      if (requestedTargetId > 0 && Number(position.id) === requestedTargetId) return candidate;
      if (requestedTargetId > 0 && Number(row.ID) === requestedTargetId) {
        templateMatch = candidate;
        templateMatchCount += 1;
      }
      if (hasPosition && !coordinateMatch
        && Number(position.posX) === tileX && Number(position.posY) === tileY) {
        coordinateMatch = candidate;
      }
    }
  }
  // Bot player-cities (quest 100/411 targets) are not static rows: resolve
  // them by their player-castle id (1_000_000_000 + bot userId) or by their
  // placed coordinates, using the same placement as the grid response so
  // both paths agree on the cell. Their coordinates never coincide with a
  // static entity (placement clears every static city), so this cannot
  // shadow a real target.
  const botAccounts = wildsBotPlayerAccounts(accounts);
  if (botAccounts.length) {
    const botCastles = wildsPlayerCastlePositions({
      mapId: numericMapId, mapRows, positionRows,
      accounts: [...(accounts || []), ...botAccounts],
    });
    for (const bot of botAccounts) {
      const botPosition = botCastles.get(Number(bot.userId));
      if (!botPosition) continue;
      const botId = 1_000_000_000 + Number(bot.userId);
      if ((requestedTargetId > 0 && requestedTargetId === botId)
        || (hasPosition && Number(botPosition.posX) === tileX
          && Number(botPosition.posY) === tileY)) {
        return {
          row: botPlayerCityRow(BOT_PLAYER_CITIES.get(Number(bot.userId))),
          position: { id: botId, ...botPosition },
          mapId: numericMapId,
        };
      }
    }
  }
  if (templateMatchCount === 1) return templateMatch;
  return coordinateMatch;
}

module.exports = {
  WILDS_MAP_ID,
  WILDS_UNLOCK_GRADE,
  BOT_PLAYER_CITY_IDS,
  BOT_PLAYER_CITY_POSITIONS,
  WILDS_SPAWN_DENSITY_DIVISOR,
  EXTRA_MINE_SITE_COPIES,
  wildsBotPlayerAccounts,
  botPlayerCityRow,
  expandWildsMineSites,
  buildWildsMineDetail,
  wildsAllInfoRecords,
  wildsBossPositions,
  wildsCastlePositions,
  wildsPlayerCastlePositions,
  findWildsStaticPosition,
  wildsStaticPositionById,
  wildsMineOccupations,
  buildWildsGridResponse,
  findWildsPosition,
  requestedGridSet,
  worldGridKey,
  recordWildsBossDefeat,
  wildsBossDefeatInfo,
  wildsDefeatedBossForTarget,
  wildsBossRespawnRanges,
  pickWildsBossRespawnPosition,
  setWildsBossStateFile,
  resetWildsBossLifecycle,
};
