'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateSudokuPuzzle,
  isAllowedSudokuValue,
  performSudokuOperation,
  startSudokuGame,
} = require('./sudoku-game');

function assertValidBoard(board) {
  for (let row = 0; row < 6; row += 1) {
    assert.deepEqual(new Set(board.slice(row * 6, row * 6 + 6)).size, 6);
  }
  for (let column = 0; column < 6; column += 1) {
    assert.equal(new Set(Array.from({ length: 6 }, (_, row) => board[row * 6 + column])).size, 6);
  }
  for (let boxRow = 0; boxRow < 6; boxRow += 2) {
    for (let boxColumn = 0; boxColumn < 6; boxColumn += 3) {
      const values = [];
      for (let row = boxRow; row < boxRow + 2; row += 1) {
        for (let column = boxColumn; column < boxColumn + 3; column += 1) {
          values.push(board[row * 6 + column]);
        }
      }
      assert.equal(new Set(values).size, 6);
    }
  }
}

test('Sudoku puzzle has a valid 6x6 solution and release-configured blank count', () => {
  const puzzle = generateSudokuPuzzle('15,15');
  assert.equal(puzzle.board.length, 36);
  assert.equal(puzzle.solution.length, 36);
  assert.equal(puzzle.board.filter((value) => value === 0).length, 15);
  assertValidBoard(puzzle.solution);
  for (let index = 0; index < 36; index += 1) {
    assert.equal(puzzle.board[index] === 0 || puzzle.board[index] === puzzle.solution[index], true);
  }
});

test('Sudoku supports start, answer, undo, clear, completion and next puzzle', () => {
  const initialized = startSudokuGame({}, '15,15', 1_000);
  let state = initialized.gameState;
  assert.equal(initialized.game.started, false);
  let result = performSudokuOperation(state, { opType: 1 }, '15,15', 2_000);
  assert.equal(result.ok, true);
  assert.equal(result.response.board.length, 36);
  assert.equal(result.response.board.filter((cell) => cell.value === 0).length, 15);
  assert.equal(result.response.totalTime > 0, true);
  state = result.gameState;

  const blank = state.sudokuSession.originalBoard.findIndex((value) => value === 0);
  const row = Math.floor(blank / 6);
  const col = blank % 6;
  result = performSudokuOperation(state, {
    opType: 2,
    cell: { row, col, value: state.sudokuSession.solution[blank] },
  }, '15,15', 3_000);
  assert.equal(result.ok, true);
  assert.equal(result.response.actCell.value, state.sudokuSession.solution[blank]);
  assert.equal(result.response.valueNumList.reduce((sum, item) => sum + item.Num, 0), 14);
  state = result.gameState;

  result = performSudokuOperation(state, { opType: 4 }, '15,15', 4_000);
  assert.equal(result.ok, true);
  assert.equal(result.response.actCell.value, 0);
  assert.equal(result.game.board[blank], 0);
  state = result.gameState;

  result = performSudokuOperation(state, {
    opType: 2,
    cell: { row, col, value: state.sudokuSession.solution[blank] },
  }, '15,15', 5_000);
  state = result.gameState;
  result = performSudokuOperation(state, { opType: 5 }, '15,15', 6_000);
  assert.equal(result.ok, true);
  assert.deepEqual(result.game.board, result.game.originalBoard);
  state = result.gameState;

  const answers = state.sudokuSession.originalBoard
    .map((value, index) => value === 0 ? index : -1).filter((index) => index >= 0);
  for (const index of answers) {
    result = performSudokuOperation(state, {
      opType: 2,
      cell: {
        row: Math.floor(index / 6),
        col: index % 6,
        value: state.sudokuSession.solution[index],
      },
    }, '15,15', 7_000 + index);
    assert.equal(result.ok, true);
    state = result.gameState;
  }
  assert.equal(result.reason, 'puzzle-completed');
  assert.equal(result.response.opType, 1);
  assert.equal(result.response.score, 100);
  assert.equal(result.response.board.filter((cell) => cell.value === 0).length, 15);
  assert.equal(state.sudokuSession.puzzleNumber, 2);
});

test('Sudoku rejects illegal, duplicate, pre-start and unsupported paid-tool actions', () => {
  let state = startSudokuGame({}, '15,15', 1_000).gameState;
  let result = performSudokuOperation(state, { opType: 2, cell: { row: 0, col: 0, value: 1 } }, '15,15', 2_000);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'game-not-started');
  result = performSudokuOperation(state, { opType: 1 }, '15,15', 2_000);
  state = result.gameState;
  const blank = state.sudokuSession.originalBoard.findIndex((value) => value === 0);
  const row = Math.floor(blank / 6);
  const col = blank % 6;
  const conflicting = state.sudokuSession.board[row * 6 + ((col + 1) % 6)];
  assert.equal(isAllowedSudokuValue(state.sudokuSession.board, row, col, conflicting), false);
  result = performSudokuOperation(state, {
    opType: 2, cell: { row, col, value: conflicting },
  }, '15,15', 3_000);
  assert.equal(result.ok, false);
  result = performSudokuOperation(state, { opType: 3 }, '15,15', 3_000);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'sudoku-tool-cost-unavailable');
});

test('Sudoku closes and expires at its server-side duration', () => {
  let state = startSudokuGame({}, '15,15', 1_000).gameState;
  let result = performSudokuOperation(state, { opType: 1 }, '15,15', 2_000);
  state = result.gameState;
  result = performSudokuOperation(state, { opType: 6 }, '15,15', 3_000);
  assert.equal(result.ok, true);
  assert.equal(result.game.finished, true);

  state = startSudokuGame({}, '15,15', 1_000).gameState;
  result = performSudokuOperation(state, { opType: 1 }, '15,15', 2_000);
  state = result.gameState;
  result = performSudokuOperation(state, { opType: 4 }, '15,15', 400_000);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'game-time-expired');
  assert.equal(result.gameState.sudokuSession.finished, true);
});
