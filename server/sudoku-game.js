'use strict';

const SUDOKU_GAME_TYPE = 3;
const SUDOKU_SIDE = 6;
const SUDOKU_BOX_ROWS = 2;
const SUDOKU_BOX_COLUMNS = 3;
const SUDOKU_DURATION_MS = Math.max(30_000,
  Math.floor(Number(process.env.WARTUNE_SUDOKU_DURATION_MS) || 300_000));
const SUDOKU_PUZZLE_SCORE = 100;
const SUDOKU_OP_START = 1;
const SUDOKU_OP_ANSWER = 2;
const SUDOKU_OP_USE_TOOL = 3;
const SUDOKU_OP_UNDO = 4;
const SUDOKU_OP_CLEAR = 5;
const SUDOKU_OP_CLOSE = 6;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function shuffle(values, randomInt = (max) => Math.floor(Math.random() * max)) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.max(0, Math.min(index, int(randomInt(index + 1))));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function sudokuBlankCount(value = '15,15', randomInt) {
  const [first, last] = String(value).split(',').map((part) => int(part, 15));
  const minimum = Math.max(1, Math.min(SUDOKU_SIDE ** 2 - 1, Math.min(first, last)));
  const maximum = Math.max(minimum, Math.min(SUDOKU_SIDE ** 2 - 1, Math.max(first, last)));
  const span = maximum - minimum + 1;
  return minimum + (randomInt ? Math.max(0, Math.min(span - 1, int(randomInt(span))))
    : Math.floor(Math.random() * span));
}

function generateSudokuPuzzle(blankConfig = '15,15', randomInt) {
  const rowOrder = shuffle([0, 1, 2], randomInt)
    .flatMap((group) => shuffle([0, 1], randomInt).map((offset) => group * SUDOKU_BOX_ROWS + offset));
  const columnOrder = shuffle([0, 1], randomInt)
    .flatMap((group) => shuffle([0, 1, 2], randomInt)
      .map((offset) => group * SUDOKU_BOX_COLUMNS + offset));
  const symbols = shuffle([1, 2, 3, 4, 5, 6], randomInt);
  const solution = [];
  for (const row of rowOrder) {
    for (const column of columnOrder) {
      const base = (row * SUDOKU_BOX_COLUMNS + Math.floor(row / SUDOKU_BOX_ROWS) + column)
        % SUDOKU_SIDE;
      solution.push(symbols[base]);
    }
  }

  const blankIndexes = new Set(shuffle(
    Array.from({ length: SUDOKU_SIDE ** 2 }, (_, index) => index), randomInt,
  ).slice(0, sudokuBlankCount(blankConfig, randomInt)));
  const board = solution.map((value, index) => blankIndexes.has(index) ? 0 : value);
  return { board, solution, originalBoard: [...board] };
}

function valueCounts(board) {
  return Array.from({ length: SUDOKU_SIDE }, (_, index) => ({
    value: index + 1,
    // The client uses this list for the remaining selectable copies of each
    // digit, so report six total minus the values already placed on the board.
    Num: Math.max(0, SUDOKU_SIDE - board.filter((value) => int(value) === index + 1).length),
  }));
}

function sudokuRemainingMs(game, now = Date.now()) {
  if (!game || !game.started) return Math.max(0, int(game && game.durationMs, SUDOKU_DURATION_MS));
  return Math.max(0, int(game.durationMs, SUDOKU_DURATION_MS)
    - Math.max(0, int(now) - int(game.startedAt)));
}

function sudokuResponse(game, opType, fields = {}) {
  const response = {
    opType: int(opType),
    result: false,
    score: Math.max(0, int(game && game.score)),
    totalTime: Math.max(0, int(game && game.durationMs, SUDOKU_DURATION_MS)),
    startTime: Math.max(0, int(game && game.startedAt)),
    addTimeCount: Math.max(0, int(game && game.addTimeCount)),
    board: Array.isArray(game && game.board) ? game.board.map((value, index) => ({
      row: Math.floor(index / SUDOKU_SIDE),
      col: index % SUDOKU_SIDE,
      value: int(value),
    })) : [],
    valueNumList: valueCounts(Array.isArray(game && game.board) ? game.board : []),
  };
  if (game && game.lastAns) response.lastAns = { ...game.lastAns };
  return { ...response, ...fields };
}

function newSudokuGame(blankConfig = '15,15', now = Date.now(), randomInt) {
  return {
    gameType: SUDOKU_GAME_TYPE,
    started: false,
    startedAt: 0,
    durationMs: SUDOKU_DURATION_MS,
    createdAt: Math.max(0, int(now)),
    score: 0,
    puzzleNumber: 1,
    rewardClaimed: false,
    finished: false,
    moves: [],
    lastAns: null,
    addTimeCount: 0,
    ...generateSudokuPuzzle(blankConfig, randomInt),
  };
}

function startSudokuGame(gameState = {}, blankConfig = '15,15', now = Date.now(), randomInt) {
  const existing = gameState.sudokuSession;
  if (existing && int(existing.gameType) === SUDOKU_GAME_TYPE && !existing.finished
    && Array.isArray(existing.board) && existing.board.length === SUDOKU_SIDE ** 2
    && (!existing.started || sudokuRemainingMs(existing, now) > 0)) {
    return { ok: true, resumed: true, game: existing, gameState };
  }
  const game = newSudokuGame(blankConfig, now, randomInt);
  return { ok: true, resumed: false, game,
    gameState: { ...gameState, sudokuSession: game } };
}

function validCell(row, column, value) {
  return Number.isInteger(row) && Number.isInteger(column) && Number.isInteger(value)
    && row >= 0 && row < SUDOKU_SIDE && column >= 0 && column < SUDOKU_SIDE
    && value >= 1 && value <= SUDOKU_SIDE;
}

function isAllowedSudokuValue(board, row, column, value) {
  if (!validCell(row, column, value) || !Array.isArray(board)
    || board.length !== SUDOKU_SIDE ** 2) return false;
  for (let index = 0; index < SUDOKU_SIDE; index += 1) {
    if (index !== column && int(board[row * SUDOKU_SIDE + index]) === value) return false;
    if (index !== row && int(board[index * SUDOKU_SIDE + column]) === value) return false;
  }
  const firstRow = Math.floor(row / SUDOKU_BOX_ROWS) * SUDOKU_BOX_ROWS;
  const firstColumn = Math.floor(column / SUDOKU_BOX_COLUMNS) * SUDOKU_BOX_COLUMNS;
  for (let boxRow = firstRow; boxRow < firstRow + SUDOKU_BOX_ROWS; boxRow += 1) {
    for (let boxColumn = firstColumn; boxColumn < firstColumn + SUDOKU_BOX_COLUMNS; boxColumn += 1) {
      if ((boxRow !== row || boxColumn !== column)
        && int(board[boxRow * SUDOKU_SIDE + boxColumn]) === value) return false;
    }
  }
  return true;
}

function performSudokuOperation(gameState = {}, request = {}, blankConfig = '15,15', now = Date.now(), randomInt) {
  const opType = int(request.opType);
  const game = gameState.sudokuSession;
  if (!game || int(game.gameType) !== SUDOKU_GAME_TYPE || game.finished
    || !Array.isArray(game.board) || game.board.length !== SUDOKU_SIDE ** 2
    || !Array.isArray(game.solution) || game.solution.length !== SUDOKU_SIDE ** 2) {
    return { ok: false, reason: 'game-not-active', gameState,
      response: sudokuResponse(game, opType) };
  }
  if (opType === SUDOKU_OP_CLOSE) {
    const next = { ...game, finished: true };
    return { ok: true, reason: '', game: next,
      gameState: { ...gameState, sudokuSession: next },
      response: sudokuResponse(next, opType, { result: true }) };
  }
  if (opType === SUDOKU_OP_START) {
    const next = game.started ? game : { ...game, started: true, startedAt: Math.max(0, int(now)) };
    return { ok: true, reason: '', game: next,
      gameState: { ...gameState, sudokuSession: next },
      response: sudokuResponse(next, opType, { result: true }) };
  }
  if (!game.started) return { ok: false, reason: 'game-not-started', gameState,
    response: sudokuResponse(game, opType) };
  if (sudokuRemainingMs(game, now) <= 0) {
    const finished = { ...game, finished: true };
    return { ok: false, reason: 'game-time-expired', game,
      gameState: { ...gameState, sudokuSession: finished },
      response: sudokuResponse(finished, opType) };
  }

  if (opType === SUDOKU_OP_ANSWER) {
    const cell = request.cell || {};
    const row = int(cell.row, -1);
    const column = int(cell.col, -1);
    const value = int(cell.value, -1);
    const index = row * SUDOKU_SIDE + column;
    if (!validCell(row, column, value) || int(game.originalBoard[index]) !== 0
      || int(game.board[index]) !== 0 || !isAllowedSudokuValue(game.board, row, column, value)) {
      return { ok: false, reason: 'invalid-sudoku-answer', gameState,
        response: sudokuResponse(game, opType) };
    }
    let next = { ...game, board: [...game.board], moves: [...game.moves], lastAns: { row, col: column, value } };
    next.board[index] = value;
    next.moves.push({ index, value });
    if (next.board.every((entry) => int(entry) > 0)) {
      next = { ...next, ...generateSudokuPuzzle(blankConfig, randomInt),
        score: Math.max(0, int(next.score)) + SUDOKU_PUZZLE_SCORE,
        puzzleNumber: Math.max(1, int(next.puzzleNumber, 1)) + 1,
        moves: [], lastAns: null };
      return { ok: true, reason: 'puzzle-completed', game: next,
        gameState: { ...gameState, sudokuSession: next },
        response: sudokuResponse(next, SUDOKU_OP_START, { result: true }) };
    }
    return { ok: true, reason: '', game: next,
      gameState: { ...gameState, sudokuSession: next },
      response: sudokuResponse(next, opType, { result: true,
        actCell: { row, col: column, value } }) };
  }

  if (opType === SUDOKU_OP_UNDO) {
    const move = Array.isArray(game.moves) ? game.moves.at(-1) : null;
    if (!move) return { ok: false, reason: 'no-sudoku-move-to-undo', gameState,
      response: sudokuResponse(game, opType) };
    const next = { ...game, board: [...game.board], moves: game.moves.slice(0, -1) };
    next.board[int(move.index)] = 0;
    const row = Math.floor(int(move.index) / SUDOKU_SIDE);
    const col = int(move.index) % SUDOKU_SIDE;
    next.lastAns = next.moves.length ? (() => {
      const previous = next.moves.at(-1);
      return { row: Math.floor(previous.index / SUDOKU_SIDE),
        col: previous.index % SUDOKU_SIDE, value: previous.value };
    })() : null;
    return { ok: true, reason: '', game: next,
      gameState: { ...gameState, sudokuSession: next },
      response: sudokuResponse(next, opType, { result: true, actCell: { row, col, value: 0 } }) };
  }

  if (opType === SUDOKU_OP_CLEAR) {
    const next = { ...game, board: [...game.originalBoard], moves: [], lastAns: null };
    return { ok: true, reason: '', game: next,
      gameState: { ...gameState, sudokuSession: next },
      response: sudokuResponse(next, opType, { result: true }) };
  }

  return { ok: false, reason: opType === SUDOKU_OP_USE_TOOL
    ? 'sudoku-tool-cost-unavailable' : 'invalid-sudoku-operation', gameState,
  response: sudokuResponse(game, opType) };
}

module.exports = {
  SUDOKU_DURATION_MS,
  SUDOKU_GAME_TYPE,
  SUDOKU_PUZZLE_SCORE,
  SUDOKU_SIDE,
  generateSudokuPuzzle,
  isAllowedSudokuValue,
  newSudokuGame,
  performSudokuOperation,
  startSudokuGame,
  sudokuBlankCount,
  sudokuRemainingMs,
};
