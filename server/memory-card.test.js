'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const memoryCard = require('./memory-card');

const itemTemplates = new Map(Array.from({ length: 40 }, (_, index) => [index + 1, {}]));
const rows = [
  ...Array.from({ length: 30 }, (_, index) => ({
    Id: index + 1, ItemId: index + 1, ItemNum: index + 1, Type: 1,
  })),
  ...Array.from({ length: 10 }, (_, index) => ({
    Id: index + 101, ItemId: index + 31, ItemNum: 1, Type: 2,
  })),
];

function stateWithBoard(random = () => 0.37) {
  const ensured = memoryCard.ensureState({}, { rows, itemTemplates, random, now: Date.UTC(2026, 9, 30, 9) });
  assert.equal(ensured.ok, true);
  return ensured.gameState;
}

test('memory-card board has ten unique pairs and uses known release item templates', () => {
  const board = memoryCard.createBoard(rows, itemTemplates, () => 0.41);
  assert.equal(board.board.length, 20);
  assert.equal(new Set(board.board.map((card) => card.pairId)).size, 10);
  for (const pairId of new Set(board.board.map((card) => card.pairId))) {
    assert.equal(board.board.filter((card) => card.pairId === pairId).length, 2);
  }
  assert.match(board.specialInfo, /^\d+,\d+$/);
});

test('one pair selection consumes one step, reveals two cards, and grants only on a match', () => {
  const initial = stateWithBoard();
  const firstPair = initial.memoryCard.board.find((card) => card.pairId !== 'special').pairId;
  const matching = initial.memoryCard.board
    .map((card, index) => ({ card, index }))
    .filter(({ card }) => card.pairId === firstPair)
    .map(({ index }) => index);
  const result = memoryCard.chooseCards(initial, ...matching);
  assert.equal(result.ok, true);
  assert.equal(result.isMatch, true);
  assert.equal(result.gameState.memoryCard.freeStep, 14);
  assert.equal(result.gameState.memoryCard.matchedPositions.length, 2);
  assert.equal(result.response.result.split('|').length, 2);
  assert.equal(result.reward.itemId, initial.memoryCard.board[matching[0]].itemId);
});

test('mismatch consumes one step, invalid selections do not mutate state, and special match enables refresh', () => {
  const initial = stateWithBoard();
  const normalPairs = new Map();
  initial.memoryCard.board.forEach((card, index) => {
    if (card.pairId === 'special') return;
    if (!normalPairs.has(card.pairId)) normalPairs.set(card.pairId, []);
    normalPairs.get(card.pairId).push(index);
  });
  const pairIds = [...normalPairs.keys()];
  const mismatch = memoryCard.chooseCards(initial, normalPairs.get(pairIds[0])[0], normalPairs.get(pairIds[1])[0]);
  assert.equal(mismatch.ok, true);
  assert.equal(mismatch.isMatch, false);
  assert.equal(mismatch.gameState.memoryCard.freeStep, 14);
  assert.deepEqual(mismatch.gameState.memoryCard.matchedPositions, []);

  const invalid = memoryCard.chooseCards(initial, 0, 0);
  assert.equal(invalid.ok, false);
  assert.deepEqual(invalid.gameState, initial);

  const specialPositions = initial.memoryCard.board
    .map((card, index) => ({ card, index }))
    .filter(({ card }) => card.pairId === 'special')
    .map(({ index }) => index);
  const special = memoryCard.chooseCards(initial, ...specialPositions);
  assert.equal(special.specialPairMatched, true);
  assert.equal(special.gameState.memoryCard.canRefresh, true);
  assert.equal(memoryCard.refreshBoard(special.gameState, { rows, itemTemplates }).ok, true);
});

test('daily reset replenishes free steps and buy quota while keeping purchased steps', () => {
  const initial = stateWithBoard();
  initial.memoryCard.freeStep = 0;
  initial.memoryCard.buyStep = 6;
  initial.memoryCard.buyCount = 4;
  const refreshed = memoryCard.ensureState(initial, {
    rows,
    itemTemplates,
    defaults: { freeSteps: 15 },
    now: Date.UTC(2026, 9, 31, 9),
  });
  assert.equal(refreshed.state.freeStep, 15);
  assert.equal(refreshed.state.buyStep, 6);
  assert.equal(refreshed.state.buyCount, 0);
});

test('buying steps obeys daily and total caps and reward history aggregates repeated drops', () => {
  const initial = stateWithBoard();
  initial.memoryCard.freeStep = 94;
  const capped = memoryCard.buySteps(initial, { steps: 10, stepLimit: 99, maxBuys: 10 });
  assert.equal(capped.ok, true);
  assert.equal(capped.addedSteps, 5);
  assert.equal(capped.gameState.memoryCard.buyStep, 5);
  const atLimit = memoryCard.buySteps(capped.gameState, { steps: 10, stepLimit: 99, maxBuys: 10 });
  assert.equal(atLimit.ok, false);
  assert.equal(atLimit.reason, 'step-limit');
  const once = memoryCard.recordReward(initial, { itemId: 4, count: 3 });
  const twice = memoryCard.recordReward(once, { itemId: 4, count: 2 });
  assert.equal(memoryCard.memoryCardSnapshot(twice).dropInfo, '4,5');
});

test('daily reset key follows Bucharest 05:00 server reset', () => {
  assert.equal(memoryCard.dailyResetKey(Date.UTC(2026, 9, 30, 1)), '2026-10-29');
  assert.equal(memoryCard.dailyResetKey(Date.UTC(2026, 9, 30, 3)), '2026-10-30');
});

test('Admin Memory Flips schedule gates the native event window and cancellation closes it', () => {
  const now = Date.UTC(2026, 10, 22, 10, 30);
  const defaultWindow = memoryCard.memoryCardEventWindow(now);
  assert.equal(defaultWindow.isOpen, true);
  assert.equal(defaultWindow.startsAt, Date.UTC(2026, 10, 22, 10));
  assert.equal(defaultWindow.endsAt, Date.UTC(2026, 10, 22, 11));

  const active = memoryCard.memoryCardEventWindow(now, {
    starts_at: now - 1000,
    ends_at: now + 1000,
    status: 'scheduled',
  });
  assert.equal(active.isOpen, true);
  assert.equal(active.managed, true);
  assert.equal(memoryCard.memoryCardEventWindow(now, {
    starts_at: now + 1000,
    ends_at: now + 2000,
    status: 'scheduled',
  }).isOpen, false);
  assert.equal(memoryCard.memoryCardEventWindow(now, {
    starts_at: now - 2000,
    ends_at: now - 1000,
    status: 'scheduled',
  }).isOpen, false);
  assert.equal(memoryCard.memoryCardEventWindow(now, {
    starts_at: now - 1000,
    ends_at: now + 1000,
    status: 'cancelled',
  }).isOpen, false);
});

test('Memory Flips repeats on the managed server-day roster and closes between occurrences', () => {
  const start = Date.UTC(2026, 10, 23, 9);
  const schedule = {
    starts_at: start,
    ends_at: start + 7 * 86400000 - 1,
    repeat_every_days: 84,
    repeat_count: 4,
    status: 'scheduled',
  };
  assert.equal(memoryCard.memoryCardEventWindow(start, schedule).isOpen, true);
  assert.equal(memoryCard.memoryCardEventWindow(start + 8 * 86400000, schedule).isOpen, false);
  const nextOccurrence = memoryCard.memoryCardEventWindow(start + 84 * 86400000, schedule);
  assert.equal(nextOccurrence.isOpen, true);
  assert.equal(nextOccurrence.startsAt, start + 84 * 86400000);
  assert.equal(memoryCard.memoryCardEventWindow(start + 336 * 86400000, schedule).isOpen, false);
});

test('Admin Memory Flips reward pool uses all but the last item as normal options', () => {
  const override = Array.from({ length: 10 }, (_, index) => ({
    type: 'item', templateId: 5000 + index, count: index + 1,
  }));
  const rows = memoryCard.memoryCardRewardRowsForCalendar(rowsForRelease(), {
    status: 'scheduled', rewards_json: JSON.stringify(override),
  });
  assert.equal(rows.length, 10);
  assert.equal(rows.filter((row) => row.Type === 1).length, 9);
  assert.equal(rows.at(-1).Type, 2);
  assert.equal(rows.at(-1).ItemId, 5009);
  assert.equal(rows.at(-1).ItemNum, 10);
  assert.equal(memoryCard.memoryCardRewardRowsForCalendar(rowsForRelease(), {
    status: 'scheduled', rewards_json: '[]',
  }).length, rowsForRelease().length);
});

function rowsForRelease() {
  return [
    ...Array.from({ length: 9 }, (_, index) => ({ Id: index + 1, ItemId: index + 1, ItemNum: 1, Type: 1 })),
    { Id: 10, ItemId: 10, ItemNum: 1, Type: 2 },
  ];
}
