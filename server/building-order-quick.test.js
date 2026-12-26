'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hasVipFreeBuildingQuick,
  orderQuickSnapshot,
  quickBuildingOrders,
} = require('./building-order-quick');

const now = 1000000;

function makeAccount(overrides = {}) {
  return {
    userId: 7,
    gameState: {
      balens: 20,
      boundBalens: 7,
      buildingOrders: [
        { orderId: 7001, orderType: 1, operation: 'upgrade', completeAt: now + 600001 },
        { orderId: 7002, orderType: 1, operation: 'upgrade', completeAt: now + 120000 },
        { orderId: 7003, orderType: 2, operation: 'upgrade', completeAt: now + 60000 },
      ],
      ...overrides,
    },
  };
}

test('building quick charges the configured per-ten-minute price rounded up', () => {
  const account = makeAccount();
  const result = quickBuildingOrders(account, { orderId: 7001, index: 1 }, {
    pricePerTenMinutes: 2,
    nowMs: now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.costUnits, 2, '601 seconds rounds to two ten-minute units');
  assert.equal(result.cost, 4);
  assert.equal(result.gameState.balens, 16);
  assert.equal(result.gameState.boundBalens, 7);
  assert.equal(account.gameState.balens, 20, 'calculation leaves the persisted input untouched');
  assert.equal(result.gameState.buildingOrders[0].completeAt, now);
});

test('bound-first quickening spends bound Balens before regular Balens', () => {
  const result = quickBuildingOrders(makeAccount(), { orderId: 7001, index: 2 }, {
    pricePerTenMinutes: 2,
    nowMs: now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.cost, 4);
  assert.equal(result.gameState.boundBalens, 3);
  assert.equal(result.gameState.balens, 20);
});

test('VIP free quickening requires the configured COLD_QUEUE privilege', () => {
  const rows = [{ type: 9, grade: 3, para1: 1 }];
  assert.equal(hasVipFreeBuildingQuick(2, rows), false);
  assert.equal(hasVipFreeBuildingQuick(3, rows), true);
  const result = quickBuildingOrders(makeAccount(), { orderId: 7001, index: 0 }, {
    pricePerTenMinutes: 2,
    vipGrade: 3,
    vipPrivilegeRows: rows,
    nowMs: now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.cost, 0);
  assert.equal(result.gameState.balens, 20);
  assert.equal(result.gameState.boundBalens, 7);
});

test('a missing VIP privilege or invalid payment cannot alter balances or orders', () => {
  const account = makeAccount();
  const locked = quickBuildingOrders(account, { orderId: 7001, index: 0 }, {
    pricePerTenMinutes: 2,
    vipGrade: 19,
    vipPrivilegeRows: [],
    nowMs: now,
  });
  assert.equal(locked.ok, false);
  assert.equal(locked.reason, 'vip-free-quick-locked');
  assert.equal(locked.orderInfo[0].remainTime, 601);
  const invalid = quickBuildingOrders(account, { orderId: 7001, index: 5 }, { nowMs: now });
  assert.equal(invalid.reason, 'invalid-payment-index');
  assert.equal(account.gameState.balens, 20);
  assert.equal(account.gameState.buildingOrders[0].completeAt, now + 600001);
});

test('bound-first quickening rejects insufficient combined balance atomically', () => {
  const account = makeAccount({ balens: 1, boundBalens: 1 });
  const result = quickBuildingOrders(account, { orderId: 7001, index: 2 }, {
    pricePerTenMinutes: 2,
    nowMs: now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-balens');
  assert.equal(result.cost, 4);
  assert.equal(account.gameState.balens, 1);
  assert.equal(account.gameState.boundBalens, 1);
});

test('quick all speeds construction teams only and leaves the technology order running', () => {
  const result = quickBuildingOrders(makeAccount(), { orderId: 0, index: 1 }, {
    pricePerTenMinutes: 2,
    nowMs: now,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.orderIds, [7001, 7002]);
  assert.equal(result.cost, 6, '601s rounds to two units and 120s to one');
  assert.equal(result.gameState.buildingOrders[0].completeAt, now);
  assert.equal(result.gameState.buildingOrders[1].completeAt, now);
  assert.equal(result.gameState.buildingOrders[2].completeAt, now + 60000);
});

test('order quick snapshots include current remaining seconds for client resync', () => {
  assert.deepEqual(orderQuickSnapshot([
    { orderId: 1, orderType: 1, completeAt: now + 1 },
    { orderId: 2, orderType: 2, completeAt: now - 1 },
  ], now), [
    { orderId: 1, orderType: 1, remainTime: 1 },
    { orderId: 2, orderType: 2, remainTime: 0 },
  ]);
});
