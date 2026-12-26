'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MEMORY_CARD_COUNT,
  MEMORY_CARD_OP,
  checkGameBoxOpen,
  gameBoxInfo,
  newMemoryCardGame,
  performMemoryCardOperation,
  startGameBox,
  startMemoryCardGame,
} = require('./game-box');

test('game-box schedule and daily attempt accounting follow release rows', () => {
  const sunday = new Date(2026, 9, 25, 12).getTime();
  const monday = new Date(2026, 9, 26, 12).getTime();
  const row = { TemplateID: 1, Type: 1, OpenTime: '0,1', GameCount: 1 };
  assert.equal(checkGameBoxOpen(row, sunday).ok, true);
  assert.equal(checkGameBoxOpen(row, monday).ok, true);
  assert.equal(checkGameBoxOpen({ ...row, OpenTime: '2' }, sunday).reason, 'game-day-closed');

  const first = startGameBox({}, 1, [row], sunday);
  assert.equal(first.ok, true);
  assert.equal(first.used, 1);
  assert.equal(gameBoxInfo(first.gameState, [row], sunday)[1], 1);
  assert.equal(startGameBox(first.gameState, 1, [row], sunday).reason, 'daily-game-limit');
  assert.equal(startGameBox({}, 1, [{ ...row, GameCount: 0 }], sunday).reason, 'daily-game-limit');
  assert.equal(gameBoxInfo(first.gameState, [row], monday)[1], 0, 'a new local day starts with zero attempts');
});

test('classic Card Flip starts a 24-card pair board and enforces match, hint, and timeout rules', () => {
  const now = 1_800_000_000_000;
  const game = newMemoryCardGame(now, (max) => max - 1);
  assert.equal(game.cards.length, MEMORY_CARD_COUNT);
  assert.equal(new Set(game.cards.map((card) => card.index)).size, MEMORY_CARD_COUNT);
  for (let type = 1; type <= MEMORY_CARD_COUNT / 2; type += 1) {
    assert.equal(game.cards.filter((card) => card.type === type).length, 2);
  }

  const started = startMemoryCardGame({}, now, (max) => max - 1);
  const pairType = started.game.cards[0].type;
  const pair = started.game.cards.filter((card) => card.type === pairType);
  const matched = performMemoryCardOperation(started.gameState, {
    op: MEMORY_CARD_OP.FLIP, cIndex1: pair[0].index, cIndex2: pair[1].index,
  }, now + 1000);
  assert.equal(matched.ok, true);
  assert.equal(matched.response.result, true);
  assert.equal(matched.response.addScore, 15);
  assert.equal(matched.response.score, 15);
  assert.equal(matched.gameState.gameBoxSession.matched.length, 2);

  const auto = performMemoryCardOperation(matched.gameState, { op: MEMORY_CARD_OP.AUTO }, now + 2000);
  assert.equal(auto.ok, true);
  assert.equal(auto.response.result, true);
  assert.equal(auto.response.leftAutoChance, 2);

  const show = performMemoryCardOperation(auto.gameState, { op: MEMORY_CARD_OP.SHOW }, now + 3000,
    (max) => max - 1);
  assert.equal(show.ok, true);
  assert.equal(show.response.cards.length, 4);
  assert.equal(show.response.leftCheckChance, 2);

  const expired = performMemoryCardOperation(started.gameState, { op: MEMORY_CARD_OP.FLIP,
    cIndex1: 1, cIndex2: 2 }, now + 121_000);
  assert.equal(expired.reason, 'game-time-expired');
  assert.equal(expired.gameState.gameBoxSession.finished, true);
});
