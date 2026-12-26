'use strict';

const LINK_GAME_TYPE = 2;
const LINK_GAME_ROWS = 7;
const LINK_GAME_COLUMNS = 10;
const LINK_GAME_CELLS = LINK_GAME_ROWS * LINK_GAME_COLUMNS;
const LINK_GAME_DURATION_SECONDS = 120;
const LINK_GAME_START = 1;
const LINK_GAME_DELETE = 2;
const LINK_GAME_USE_BOMB = 3;
const LINK_GAME_RESET = 4;
const LINK_GAME_CLOSE = 5;
const LINK_GAME_PAIR_SCORE = 10;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function shuffle(values, randomInt = (max) => Math.floor(Math.random() * max)) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function gameTimeLeft(game, now = Date.now()) {
  const startedAt = Math.max(0, int(game && game.startedAt));
  const duration = Math.max(0, int(game && game.durationSeconds));
  return Math.max(0, duration - Math.floor((Math.max(0, int(now)) - startedAt) / 1000));
}

function linkGameResponse(game, opType, fields = {}, now = Date.now()) {
  return {
    opType: int(opType),
    score: Math.max(0, int(game && game.score)),
    time: Math.max(0, int(game && game.durationSeconds)),
    strength: Math.max(0, int(game && game.strength)),
    points: Array.isArray(game && game.board) ? game.board.join(',') : '',
    bombCount: Math.max(0, int(game && game.bombCount)),
    resetCount: Math.max(0, int(game && game.resetCount)),
    tollgate: Math.max(1, int(game && game.tollgate, 1)),
    ...fields,
  };
}

function newLinkGame(now = Date.now(), randomInt) {
  // The shipped UI renders values directly from this 7x10 list and removes
  // identical values. Keep the initial grid balanced as 35 matching pairs.
  const pairs = Array.from({ length: LINK_GAME_CELLS / 2 }, (_, index) => (index % 7) + 1);
  return {
    gameType: LINK_GAME_TYPE,
    startedAt: Math.max(0, int(now)),
    durationSeconds: LINK_GAME_DURATION_SECONDS,
    board: shuffle([...pairs, ...pairs], randomInt),
    score: 0,
    strength: 0,
    bombCount: 3,
    resetCount: 3,
    tollgate: 1,
    rewardClaimed: false,
    finished: false,
  };
}

function startLinkGame(gameState = {}, now = Date.now(), randomInt) {
  const existing = gameState.linkGameSession;
  if (existing && int(existing.gameType) === LINK_GAME_TYPE && !existing.finished
    && gameTimeLeft(existing, now) > 0 && Array.isArray(existing.board)
    && existing.board.length === LINK_GAME_CELLS) {
    return { ok: true, resumed: true, gameState, game: existing,
      response: linkGameResponse(existing, LINK_GAME_START, {}, now) };
  }
  const game = newLinkGame(now, randomInt);
  return { ok: true, resumed: false, game,
    gameState: { ...gameState, linkGameSession: game },
    response: linkGameResponse(game, LINK_GAME_START, {}, now) };
}

function validCoordinate(row, column) {
  return Number.isInteger(row) && Number.isInteger(column)
    && row >= 0 && row < LINK_GAME_ROWS && column >= 0 && column < LINK_GAME_COLUMNS;
}

function canConnect(board, firstRow, firstColumn, secondRow, secondColumn) {
  if (!Array.isArray(board) || board.length !== LINK_GAME_CELLS
    || !validCoordinate(firstRow, firstColumn) || !validCoordinate(secondRow, secondColumn)
    || (firstRow === secondRow && firstColumn === secondColumn)) return false;
  const firstIndex = firstRow * LINK_GAME_COLUMNS + firstColumn;
  const secondIndex = secondRow * LINK_GAME_COLUMNS + secondColumn;
  const value = int(board[firstIndex], 0);
  if (value <= 0 || value !== int(board[secondIndex], 0)) return false;

  const queue = [];
  const visited = new Set();
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    const row = firstRow + dr;
    const column = firstColumn + dc;
    if (!validCoordinate(row, column)) continue;
    const index = row * LINK_GAME_COLUMNS + column;
    if (index !== secondIndex && int(board[index], 0) > 0) continue;
    queue.push({ row, column, dr, dc, turns: 0 });
  }

  while (queue.length) {
    const state = queue.shift();
    const key = `${state.row},${state.column},${state.dr},${state.dc},${state.turns}`;
    if (visited.has(key)) continue;
    visited.add(key);
    if (state.row === secondRow && state.column === secondColumn) return true;
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const turns = state.turns + (dr === state.dr && dc === state.dc ? 0 : 1);
      if (turns > 2) continue;
      const row = state.row + dr;
      const column = state.column + dc;
      if (!validCoordinate(row, column)) continue;
      const index = row * LINK_GAME_COLUMNS + column;
      if (index !== secondIndex && int(board[index], 0) > 0) continue;
      queue.push({ row, column, dr, dc, turns });
    }
  }
  return false;
}

function remainingPair(board) {
  const firstByValue = new Map();
  for (let index = 0; index < board.length; index += 1) {
    const value = int(board[index]);
    if (value <= 0) continue;
    if (!firstByValue.has(value)) firstByValue.set(value, index);
    else return [firstByValue.get(value), index];
  }
  return null;
}

function performLinkGameOperation(gameState = {}, request = {}, now = Date.now(), randomInt) {
  const game = gameState.linkGameSession;
  const opType = int(request.opType, 0);
  const validGame = game && int(game.gameType) === LINK_GAME_TYPE
    && Array.isArray(game.board) && game.board.length === LINK_GAME_CELLS;
  if (!validGame) {
    return { ok: false, reason: 'game-not-active', gameState,
      response: linkGameResponse(game, opType, {}, now) };
  }
  // The client can send close after its local timer expires and may repeat the
  // close packet. Treat that lifecycle operation as idempotent; all gameplay
  // operations still require a live, unexpired session.
  if (opType === LINK_GAME_CLOSE && game.finished) {
    return { ok: true, reason: '', gameState,
      response: linkGameResponse(game, opType, {}, now) };
  }
  if (game.finished) {
    return { ok: false, reason: 'game-not-active', gameState,
      response: linkGameResponse(game, opType, {}, now) };
  }
  if (gameTimeLeft(game, now) <= 0) {
    const finished = { ...game, finished: true };
    if (opType === LINK_GAME_CLOSE) {
      const expiredGameState = { ...gameState, linkGameSession: finished };
      return { ok: true, reason: '', gameState: expiredGameState, game: finished,
        response: linkGameResponse(finished, opType, {}, now) };
    }
    return { ok: false, reason: 'game-time-expired', gameState: { ...gameState, linkGameSession: finished },
      response: linkGameResponse(finished, opType, {}, now) };
  }

  let next = { ...game, board: [...game.board] };
  let fields = {};
  let ok = true;
  if (opType === LINK_GAME_DELETE) {
    const aX = int(request.aX, -1);
    const aY = int(request.aY, -1);
    const bX = int(request.bX, -1);
    const bY = int(request.bY, -1);
    if (!canConnect(next.board, aX, aY, bX, bY)) ok = false;
    else {
      const firstIndex = aX * LINK_GAME_COLUMNS + aY;
      const secondIndex = bX * LINK_GAME_COLUMNS + bY;
      const pointValue = int(next.board[firstIndex]);
      next.board[firstIndex] = 0;
      next.board[secondIndex] = 0;
      const addScore = LINK_GAME_PAIR_SCORE;
      next.score += addScore;
      if (next.board.every((value) => int(value) === 0)) next.finished = true;
      fields = { aX, aY, bX, bY, pointValue, addScore, combCount: 0 };
    }
  } else if (opType === LINK_GAME_USE_BOMB) {
    const pair = next.bombCount > 0 ? remainingPair(next.board) : null;
    if (!pair) ok = false;
    else {
      const aX = Math.floor(pair[0] / LINK_GAME_COLUMNS);
      const aY = pair[0] % LINK_GAME_COLUMNS;
      const bX = Math.floor(pair[1] / LINK_GAME_COLUMNS);
      const bY = pair[1] % LINK_GAME_COLUMNS;
      const pointValue = int(next.board[pair[0]]);
      next.board[pair[0]] = 0;
      next.board[pair[1]] = 0;
      next.bombCount -= 1;
      next.score += LINK_GAME_PAIR_SCORE;
      if (next.board.every((value) => int(value) === 0)) next.finished = true;
      fields = { aX, aY, bX, bY, pointValue, addScore: LINK_GAME_PAIR_SCORE, combCount: 0 };
    }
  } else if (opType === LINK_GAME_RESET) {
    if (next.resetCount <= 0) ok = false;
    else {
      const remaining = next.board.filter((value) => int(value) > 0);
      next.board = shuffle(remaining, randomInt).concat(Array(LINK_GAME_CELLS - remaining.length).fill(0));
      next.resetCount -= 1;
    }
  } else if (opType === LINK_GAME_CLOSE) {
    next.finished = true;
  } else if (opType !== LINK_GAME_START) {
    ok = false;
  }

  const nextGameState = { ...gameState, linkGameSession: next };
  return { ok, reason: ok ? '' : 'invalid-game-operation', gameState: nextGameState, game: next,
    response: linkGameResponse(next, opType, fields, now) };
}

module.exports = {
  LINK_GAME_CELLS,
  LINK_GAME_COLUMNS,
  LINK_GAME_DURATION_SECONDS,
  LINK_GAME_PAIR_SCORE,
  LINK_GAME_ROWS,
  LINK_GAME_TYPE,
  LINK_GAME_USE_BOMB,
  LINK_GAME_RESET,
  canConnect,
  newLinkGame,
  performLinkGameOperation,
  startLinkGame,
};
