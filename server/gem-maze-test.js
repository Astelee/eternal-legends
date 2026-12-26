'use strict';

const BOARD_SIZE = 5;
const BOARD_CELLS = BOARD_SIZE * BOARD_SIZE;
const GEM_TYPE_COUNT = 5;
const DEFAULT_MOVES = 10;
const TEST_MODE_ENABLED = process.env.LOCAL_GEM_MAZE_TEST_MODE === '1';

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function nextRandom(state) {
  state.value = (Math.imul(state.value, 1664525) + 1013904223) >>> 0;
  return state.value / 0x100000000;
}

function findMatches(cells) {
  const matches = new Set();
  for (let row = 0; row < BOARD_SIZE; row += 1) {
    let start = 0;
    while (start < BOARD_SIZE) {
      const color = cells[row * BOARD_SIZE + start];
      let end = start + 1;
      while (color && end < BOARD_SIZE && cells[row * BOARD_SIZE + end] === color) end += 1;
      if (color && end - start >= 3) {
        for (let col = start; col < end; col += 1) matches.add(row * BOARD_SIZE + col);
      }
      start = end;
    }
  }
  for (let col = 0; col < BOARD_SIZE; col += 1) {
    let start = 0;
    while (start < BOARD_SIZE) {
      const color = cells[start * BOARD_SIZE + col];
      let end = start + 1;
      while (color && end < BOARD_SIZE && cells[end * BOARD_SIZE + col] === color) end += 1;
      if (color && end - start >= 3) {
        for (let row = start; row < end; row += 1) matches.add(row * BOARD_SIZE + col);
      }
      start = end;
    }
  }
  return matches;
}

function createBoard(userId, now = Date.now()) {
  const seed = { value: (Math.imul(int(userId), 2654435761) ^ int(now) ^ 0x51ed270b) >>> 0 };
  const cells = Array(BOARD_CELLS).fill(0);
  for (let index = 0; index < BOARD_CELLS; index += 1) {
    let color;
    do {
      color = 1 + Math.floor(nextRandom(seed) * GEM_TYPE_COUNT);
      cells[index] = color;
    } while (findMatches(cells).has(index));
  }
  return cells;
}

function normalizeState(gameState = {}, userId, now = Date.now()) {
  const old = gameState.gemMazeLocalTest;
  const colors = Array.isArray(old && old.colors) && old.colors.length === BOARD_CELLS
    ? old.colors.map((value) => Math.max(0, Math.min(GEM_TYPE_COUNT, int(value))))
    : createBoard(userId, now);
  return {
    colors,
    score: Math.max(0, int(old && old.score)),
    movesLeft: Math.max(0, int(old && old.movesLeft, DEFAULT_MOVES)),
    startedAt: Math.max(0, int(old && old.startedAt, now)),
  };
}

function gemInfo(colors) {
  return colors.map((color, mark) => ({ mark, color }));
}

function infoResponse(state) {
  const level = Math.floor(state.score / 100) + 1;
  return {
    allGems: gemInfo(state.colors),
    score: state.score,
    weekScore: state.score,
    timesLeft: state.movesLeft,
    buyTimesLeft: 0,
    helpTimesLeft: 0,
    gemLevel: level,
    curExp: state.score % 100,
    maxExp: 100,
    boxMark: 0,
    scoreOrder: 0,
    boxesId: [],
  };
}

function updateResponse(state, gemDel = [], gemAdd = [], scoreAdd = 0) {
  const level = Math.floor(state.score / 100) + 1;
  return {
    gemDel,
    gemAdd,
    score: scoreAdd > 0 ? [scoreAdd] : [],
    curExp: state.score % 100,
    maxExp: 100,
    gemLevel: level,
    scoreOrder: 0,
    rewardInfo: [],
  };
}

function settleMove(gameState = {}, userId, request = {}, now = Date.now()) {
  const state = normalizeState(gameState, userId, now);
  if (state.movesLeft <= 0) return { ok: false, reason: 'no-moves', state, gameState };
  const begin = int(request.beginMark, -1);
  const end = int(request.endMark, -1);
  const adjacent = begin >= 0 && end >= 0 && begin < BOARD_CELLS && end < BOARD_CELLS
    && (Math.abs(begin - end) === 1 && Math.floor(begin / BOARD_SIZE) === Math.floor(end / BOARD_SIZE)
      || Math.abs(begin - end) === BOARD_SIZE);
  if (!adjacent || begin === end) return { ok: false, reason: 'invalid-move', state, gameState };

  const previous = [...state.colors];
  [state.colors[begin], state.colors[end]] = [state.colors[end], state.colors[begin]];
  let matches = findMatches(state.colors);
  state.movesLeft -= 1;
  if (matches.size === 0) {
    state.colors = previous;
    const nextGameState = { ...gameState, gemMazeLocalTest: state };
    return { ok: true, reason: 'no-match', state, gameState: nextGameState,
      update: updateResponse(state) };
  }

  const gemDel = [...matches].sort((a, b) => a - b)
    .map((index) => ({ mark: index, color: previous[index] }));
  const gemAdd = [];
  const fillIndexes = [];
  const removedByColumn = new Array(BOARD_SIZE).fill(0);
  for (const index of matches) {
    state.colors[index] = 0;
    removedByColumn[index % BOARD_SIZE] += 1;
  }
  for (let col = 0; col < BOARD_SIZE; col += 1) {
    const survivors = [];
    for (let row = BOARD_SIZE - 1; row >= 0; row -= 1) {
      const color = state.colors[row * BOARD_SIZE + col];
      if (color) survivors.push(color);
    }
    for (let row = BOARD_SIZE - 1; row >= 0; row -= 1) {
      state.colors[row * BOARD_SIZE + col] = survivors[BOARD_SIZE - 1 - row] || 0;
    }
    for (let row = 0; row < removedByColumn[col]; row += 1) {
      const index = row * BOARD_SIZE + col;
      let color = 1 + Math.floor(Math.random() * GEM_TYPE_COUNT);
      for (let attempt = 0; attempt < GEM_TYPE_COUNT; attempt += 1) {
        color = ((color + attempt - 1) % GEM_TYPE_COUNT) + 1;
        state.colors[index] = color;
        if (!findMatches(state.colors).has(index)) break;
      }
      fillIndexes.push(index);
    }
  }
  fillIndexes.sort((a, b) => a - b);
  for (const mark of fillIndexes) gemAdd.push({ mark, color: state.colors[mark] });
  const earned = matches.size * 10;
  state.score += earned;
  const nextGameState = { ...gameState, gemMazeLocalTest: state };
  return { ok: true, reason: 'matched', state, gameState: nextGameState,
    update: updateResponse(state, gemDel, gemAdd, earned) };
}

module.exports = { TEST_MODE_ENABLED, infoResponse, normalizeState, settleMove };
