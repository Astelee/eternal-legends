'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  playerBagBonusSlots,
  playerBagCapacity,
  purchasePlayerBagRows,
} = require('./player-bag');

test('player bag capacity adds purchased bonus slots to the configured base', () => {
  assert.equal(playerBagBonusSlots({ gameState: {} }, 370), 0);
  assert.equal(playerBagCapacity({ gameState: {} }, 100, 370), 100);
  assert.equal(playerBagCapacity({ gameState: { bagCount: 35 } }, 100, 370), 135);
  assert.equal(playerBagCapacity({ gameState: { bagCount: 900 } }, 100, 370), 470);
});

test('purchasing inventory rows follows shipped escalating prices and bound-first payment', () => {
  const account = { userId: 1, gameState: { balens: 100, boundBalens: 1000 } };
  const result = purchasePlayerBagRows(account, { payType: 0, property1: 7, type: 0 }, {
    baseSlots: 100,
    maxPurchasedSlots: 370,
    slotsPerRow: 5,
    pricePerRow: 20,
  });

  assert.equal(result.ok, true);
  assert.equal(result.cost, 560, 'the first seven rows cost 20, 40, …, 140 Balens');
  assert.equal(result.boundSpent, 560);
  assert.equal(result.balensSpent, 0);
  assert.equal(result.currentExtra, 35);
  assert.equal(result.bagCapacity, 135);
  assert.equal(account.gameState.boundBalens, 440);
  assert.equal(account.gameState.balens, 100);
});

test('payType 1 spends regular Balens only, while failed purchases leave balances unchanged', () => {
  const account = { userId: 1, gameState: { balens: 100, boundBalens: 500 } };
  const result = purchasePlayerBagRows(account, { payType: 1, property1: 1, type: 0 }, {
    baseSlots: 100, maxPurchasedSlots: 370, slotsPerRow: 5, pricePerRow: 20,
  });
  assert.equal(result.ok, true);
  assert.equal(account.gameState.balens, 80);
  assert.equal(account.gameState.boundBalens, 500);

  const before = structuredClone(account.gameState);
  const tooExpensive = purchasePlayerBagRows(account, { payType: 1, property1: 10, type: 0 }, {
    baseSlots: 100, maxPurchasedSlots: 370, slotsPerRow: 5, pricePerRow: 20,
  });
  assert.equal(tooExpensive.ok, false);
  assert.equal(tooExpensive.reason, 'insufficient-balens');
  assert.deepEqual(account.gameState, before);
});

test('bag purchase rejects malformed, unsupported payment, and over-limit row requests', () => {
  const account = { userId: 1, gameState: { balens: 10000, boundBalens: 10000, bagCount: 370 } };
  const full = purchasePlayerBagRows(account, { payType: 0, property1: 1 }, {
    maxPurchasedSlots: 370, slotsPerRow: 5,
  });
  assert.equal(full.reason, 'bag-limit-reached');
  assert.equal(account.gameState.bagCount, 370);

  const malformed = purchasePlayerBagRows(account, { payType: 0, property1: 0 }, {});
  assert.equal(malformed.reason, 'invalid-row-count');
  const wrongPayment = purchasePlayerBagRows(account, { payType: 2, property1: 1 }, {});
  assert.equal(wrongPayment.reason, 'invalid-pay-type');
});
