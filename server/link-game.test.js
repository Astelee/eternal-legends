'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LINK_GAME_CELLS,
  LINK_GAME_COLUMNS,
  LINK_GAME_TYPE,
  canConnect,
  newLinkGame,
  performLinkGameOperation,
  startLinkGame,
} = require('./link-game');

function index(row, column) {
  return row * LINK_GAME_COLUMNS + column;
}

function clearBoard() {
  return Array(LINK_GAME_CELLS).fill(0);
}

function pairedBoard() {
  return Array.from({ length: LINK_GAME_CELLS / 2 }, (_, pair) => (pair % 7) + 1)
    .flatMap((value) => [value, value]);
}

test('Tile Matching board contains 35 pairs and its native response fields', () => {
  const game = newLinkGame(1_000, (max) => max - 1);
  assert.equal(game.gameType, LINK_GAME_TYPE);
  assert.equal(game.board.length, 70);
  assert.deepEqual([...new Set(game.board)].sort(), [1, 2, 3, 4, 5, 6, 7]);
  for (const value of [1, 2, 3, 4, 5, 6, 7]) {
    assert.equal(game.board.filter((tile) => tile === value).length, 10);
  }
  const started = startLinkGame({}, 1_000, (max) => max - 1);
  assert.equal(started.ok, true);
  assert.equal(started.response.time, 120);
  assert.equal(started.response.points.split(',').length, 70);
  assert.equal(Object.hasOwn(started.response, 'timeLeft'), false);
});

test('connection validation accepts straight, one-corner, and two-corner paths only', () => {
  const straight = Array(LINK_GAME_CELLS).fill(1);
  straight[index(2, 1)] = 4;
  straight[index(2, 5)] = 4;
  assert.equal(canConnect(straight, 2, 1, 2, 5), false);
  for (let column = 2; column < 5; column += 1) straight[index(2, column)] = 0;
  assert.equal(canConnect(straight, 2, 1, 2, 5), true);

  const oneCorner = clearBoard();
  oneCorner[index(0, 0)] = 3;
  oneCorner[index(1, 1)] = 3;
  assert.equal(canConnect(oneCorner, 0, 0, 1, 1), true);

  const twoCorners = clearBoard();
  twoCorners[index(0, 0)] = 5;
  twoCorners[index(2, 2)] = 5;
  twoCorners[index(0, 1)] = 1;
  twoCorners[index(2, 1)] = 2;
  assert.equal(canConnect(twoCorners, 0, 0, 2, 2), true);
  assert.equal(canConnect(twoCorners, 0, 0, 2, 3), false);
  assert.equal(canConnect(twoCorners, -1, 0, 2, 2), false);
});

test('match, bomb, reset, close, and timeout operations update persisted state', () => {
  const initial = startLinkGame({}, 10_000, (max) => max - 1);
  const gameState = {
    ...initial.gameState,
    linkGameSession: { ...initial.gameState.linkGameSession, board: pairedBoard() },
  };
  const matched = performLinkGameOperation(gameState,
    { opType: 2, aX: 0, aY: 0, bX: 0, bY: 1 }, 10_001, (max) => max - 1);
  assert.equal(matched.ok, true);
  assert.equal(matched.gameState.linkGameSession.score, 10);
  assert.equal(matched.gameState.linkGameSession.board[0], 0);
  assert.equal(matched.gameState.linkGameSession.board[1], 0);
  assert.equal(matched.response.addScore, 10);

  const bombed = performLinkGameOperation(matched.gameState, { opType: 3 }, 10_002,
    (max) => max - 1);
  assert.equal(bombed.ok, true);
  assert.equal(bombed.gameState.linkGameSession.bombCount, 2);
  assert.equal(bombed.gameState.linkGameSession.score, 20);

  const remainingBefore = bombed.gameState.linkGameSession.board.filter(Boolean).length;
  const reset = performLinkGameOperation(bombed.gameState, { opType: 4 }, 10_003,
    (max) => max - 1);
  assert.equal(reset.ok, true);
  assert.equal(reset.gameState.linkGameSession.resetCount, 2);
  assert.equal(reset.gameState.linkGameSession.board.filter(Boolean).length, remainingBefore);

  const closed = performLinkGameOperation(reset.gameState, { opType: 5 }, 10_004);
  assert.equal(closed.ok, true);
  assert.equal(closed.gameState.linkGameSession.finished, true);
  assert.equal(performLinkGameOperation(closed.gameState, { opType: 1 }, 10_005).ok, false);
  const timedOut = performLinkGameOperation(initial.gameState, { opType: 1 }, 130_000);
  assert.equal(timedOut.reason, 'game-time-expired');
  assert.equal(timedOut.gameState.linkGameSession.finished, true);
});

test('Tile Matching close is successful after timeout and on duplicate close packets', () => {
  const started = startLinkGame({}, 10_000, (max) => max - 1);
  const lateClose = performLinkGameOperation(started.gameState, { opType: 5 }, 130_000);
  assert.equal(lateClose.ok, true);
  assert.equal(lateClose.gameState.linkGameSession.finished, true);

  const duplicateClose = performLinkGameOperation(lateClose.gameState, { opType: 5 }, 130_001);
  assert.equal(duplicateClose.ok, true);
  assert.deepEqual(duplicateClose.gameState, lateClose.gameState);

  const lateMove = performLinkGameOperation(duplicateClose.gameState,
    { opType: 2, aX: 0, aY: 0, bX: 0, bY: 1 }, 130_002);
  assert.equal(lateMove.ok, false);
  assert.equal(lateMove.reason, 'game-not-active');
});

test('an unexpired Link Game resumes, while expired sessions get a fresh board', () => {
  const first = startLinkGame({}, 50_000, (max) => max - 1);
  const resumed = startLinkGame(first.gameState, 60_000, (max) => max - 1);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.gameState.linkGameSession.startedAt, 50_000);
  const renewed = startLinkGame(first.gameState, 171_000, (max) => max - 1);
  assert.equal(renewed.resumed, false);
  assert.equal(renewed.gameState.linkGameSession.startedAt, 171_000);
});
