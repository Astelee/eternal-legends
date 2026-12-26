'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MOLE_GAME_DAILY_FREE_ATTEMPTS,
  buyMoleAttempts,
  claimMoleReward,
  clickMoleGrid,
  moleInfo,
  startMoleGame,
  stopMoleGame,
} = require('./mole-game');

function account(gameState = {}) {
  return {
    grade: 80,
    gameState: {
      gold: 0,
      balens: 0,
      boundBalens: 0,
      inventory: [],
      ...gameState,
    },
  };
}

function addItems(inventory, templateId, count) {
  const next = inventory.map((item) => ({ ...item }));
  const item = next.find((entry) => Number(entry.templateId) === templateId);
  if (item) item.count += count;
  else next.push({ templateId, count });
  return next;
}

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

test('daily Mole Game initializes two attempts and resets score, claims, purchases, and active rounds', () => {
  const dayOne = new Date(2026, 0, 1, 12);
  const dayTwo = new Date(2026, 0, 2, 12);
  const player = account();
  const first = moleInfo(player, { now: dayOne });
  assert.equal(first.laveTimes, MOLE_GAME_DAILY_FREE_ATTEMPTS);
  assert.equal(first.score, 0);
  assert.equal(first.record, '');

  player.gameState.moleGame = {
    score: 210,
    attempts: 4,
    purchaseDate: '2026-01-01',
    purchasesToday: 2,
    claimed: [5, 6],
    active: { score: 12, rounds: [{ round: 1 }] },
  };
  const sameDay = moleInfo(player, { now: dayOne });
  assert.deepEqual([sameDay.score, sameDay.laveTimes, sameDay.record], [210, 4, '5,6']);
  assert.ok(player.gameState.moleGame.active, 'same-day reads preserve the active round');

  const nextDay = moleInfo(player, { now: dayTwo });
  assert.deepEqual([nextDay.score, nextDay.laveTimes, nextDay.record], [0, 2, '']);
  assert.equal(player.gameState.moleGame.purchasesToday, 0);
  assert.equal(player.gameState.moleGame.active, null);
  assert.equal(player.gameState.moleGame.purchaseDate, '2026-01-02');
});

test('Mole Game start consumes one daily attempt and grid hits score each cell once', () => {
  const now = new Date();
  const today = localDay(now);
  const player = account({ moleGame: {
    score: 0,
    attempts: 2,
    purchaseDate: today,
    purchasesToday: 0,
    claimed: [],
    active: null,
  } });
  const options = {
    now,
    openDays: [now.getDay()],
    stageRows: [{ Stage: 1, Interval: 10000, Npc: '2,1' }],
  };
  const started = startMoleGame(player, options);
  assert.equal(started.ok, true);
  assert.equal(started.info.laveTimes, 1);
  assert.equal(started.startInfo.allRound.length, 2, 'the client needs the exclusive end round');
  assert.equal(started.startInfo.allRound[0].grids.length, 9);

  const hit = clickMoleGrid(player, { round: 1, x: 1, y: 1 }, options);
  assert.equal(hit.ok, true);
  assert.equal(hit.message.total, 2);
  const repeated = clickMoleGrid(player, { round: 1, x: 1, y: 1 }, options);
  assert.equal(repeated.reason, 'mole-game-cell-already-used');
  const outOfBounds = clickMoleGrid(player, { round: 1, x: 3, y: 0 }, options);
  assert.equal(outOfBounds.reason, 'mole-game-click-out-of-range');
});

test('Mole Game stop grants only the highest reached single-round tier and preserves progress on bag failure', () => {
  const now = new Date(2026, 0, 1, 12);
  const player = account({ moleGame: {
    score: 150,
    attempts: 1,
    purchaseDate: '2026-01-01',
    purchasesToday: 0,
    claimed: [],
    lastRecord: [1, 2],
    active: { score: 8, rounds: [] },
  } });
  const options = {
    now,
    pointRows: [
      { Id: 1, Type: 1, Goal: 3, Item: '1001,2|1002,1' },
      { Id: 2, Type: 1, Goal: 6, Item: '1001,5' },
      { Id: 3, Type: 2, Goal: 150, Item: '2001,1' },
    ],
    addItems,
  };
  const stopped = stopMoleGame(player, options);
  assert.equal(stopped.ok, true);
  assert.deepEqual(stopped.items, [{ templateId: 1001, count: 5 }]);
  assert.equal(stopped.inventoryChanged, true);
  assert.equal(stopped.info.score, 158);
  assert.equal(player.gameState.moleGame.active, null);
  assert.deepEqual(player.gameState.inventory, [{ templateId: 1001, count: 5 }]);

  const bagFull = account({ moleGame: {
    score: 0,
    attempts: 1,
    purchaseDate: '2026-01-01',
    purchasesToday: 0,
    claimed: [],
    lastRecord: [],
    active: { score: 6, rounds: [] },
  } });
  const before = structuredClone(bagFull.gameState);
  const rejected = stopMoleGame(bagFull, {
    ...options,
    addItems: () => null,
  });
  assert.equal(rejected.reason, 'mole-game-bag-full');
  assert.deepEqual(bagFull.gameState, before);

  const penalty = account({ moleGame: {
    score: 1,
    attempts: 1,
    purchaseDate: '2026-01-01',
    purchasesToday: 0,
    claimed: [],
    lastRecord: [],
    active: { score: -2, rounds: [] },
  } });
  const penalized = stopMoleGame(penalty, options);
  assert.equal(penalized.roundScore, -2);
  assert.equal(penalized.info.score, 0, 'a companion hit reduces the cumulative score');
  assert.deepEqual(penalized.items, []);
});

test('Mole Game purchases use configured currency precedence and enforce daily caps', () => {
  const now = new Date(2026, 0, 1, 12);
  const player = account({
    boundBalens: 100,
    balens: 1000,
    moleGame: {
      score: 0,
      attempts: 2,
      purchaseDate: '2026-01-01',
      purchasesToday: 0,
      claimed: [],
      active: null,
    },
  });
  const options = {
    now,
    openDays: [now.getDay()],
    maxAttempts: 4,
    dailyPurchaseCap: 2,
    price: 300,
  };
  const first = buyMoleAttempts(player, { flag: 0 }, options);
  assert.equal(first.ok, true);
  assert.deepEqual([player.gameState.boundBalens, player.gameState.balens], [0, 800]);
  const second = buyMoleAttempts(player, { flag: 1 }, options);
  assert.equal(second.ok, true);
  assert.equal(player.gameState.balens, 500);
  assert.deepEqual([player.gameState.moleGame.attempts, player.gameState.moleGame.purchasesToday], [4, 2]);
  const capped = buyMoleAttempts(player, { flag: 0 }, options);
  assert.equal(capped.reason, 'mole-game-purchase-limit');
  assert.equal(player.gameState.balens, 500);
});

test('Mole Game treasure reward claim is score-gated, idempotent, and item-backed', () => {
  const now = new Date(2026, 0, 1, 12);
  const player = account({ moleGame: {
    score: 150,
    attempts: 1,
    purchaseDate: '2026-01-01',
    purchasesToday: 0,
    claimed: [],
    active: null,
  } });
  const options = {
    now,
    pointRows: [{ Id: 5, Type: 2, Goal: 150, Item: '2001,1' }],
    addItems,
  };
  const claimed = claimMoleReward(player, { awardId: 5 }, options);
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.rewardItems, [[2001, 1]]);
  assert.deepEqual(player.gameState.inventory, [{ templateId: 2001, count: 1 }]);
  assert.deepEqual(player.gameState.moleGame.claimed, [5]);
  const duplicate = claimMoleReward(player, { awardId: 5 }, options);
  assert.equal(duplicate.reason, 'mole-game-reward-unavailable');
  assert.deepEqual(player.gameState.inventory, [{ templateId: 2001, count: 1 }]);
});
