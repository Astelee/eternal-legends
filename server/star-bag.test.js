'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  purchaseStarBagExpansion,
  starBagBonusSlots,
} = require('./star-bag');

function account(state = {}) {
  return { gameState: { balens: 0, boundBalens: 0, starCount: 0, ...state } };
}

test('star bag capacity starts at eight and expands in four-slot priced steps', () => {
  const player = account({ balens: 1000, boundBalens: 200 });
  assert.equal(starBagBonusSlots(player), 0);

  const first = purchaseStarBagExpansion(player, { payType: 0 }, 200);
  assert.deepEqual({ ok: first.ok, cost: first.cost, capacity: first.capacity,
    boundSpent: first.boundSpent, balensSpent: first.balensSpent },
  { ok: true, cost: 200, capacity: 12, boundSpent: 200, balensSpent: 0 });
  assert.equal(player.gameState.starCount, 4);
  assert.equal(player.gameState.boundBalens, 0);
  assert.equal(player.gameState.balens, 1000);

  const second = purchaseStarBagExpansion(player, { payType: 1 }, 200);
  assert.deepEqual({ ok: second.ok, cost: second.cost, capacity: second.capacity,
    boundSpent: second.boundSpent, balensSpent: second.balensSpent },
  { ok: true, cost: 400, capacity: 16, boundSpent: 0, balensSpent: 400 });
  assert.equal(player.gameState.starCount, 8);
  assert.equal(player.gameState.balens, 600);
});

test('star bag purchase rejects invalid payment, insufficient funds, and capacity overflow without mutation', () => {
  const player = account({ balens: 100, boundBalens: 50 });
  const original = structuredClone(player.gameState);
  assert.equal(purchaseStarBagExpansion(player, { payType: 2 }, 200).reason, 'invalid-pay-type');
  assert.equal(purchaseStarBagExpansion(player, { payType: 0 }, 200).reason, 'insufficient-balens');
  assert.deepEqual(player.gameState, original);

  player.gameState.starCount = 8;
  const full = structuredClone(player.gameState);
  assert.equal(purchaseStarBagExpansion(player, { payType: 0 }, 200).reason, 'bag-limit-reached');
  assert.deepEqual(player.gameState, full);
});
