'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dailyRechargePeriod, dailyRechargeState, recordDailyRechargeAmount } = require('./hot-events');

test('server-day recharge progress rolls by the realm 30-day month, not wall-clock month', () => {
  const now = Date.UTC(2026, 10, 23, 9);
  assert.deepEqual(dailyRechargePeriod(now, { serverDay: 1 }), {
    day: 1,
    periodKey: 'realm-month-1',
  });
  assert.deepEqual(dailyRechargePeriod(now + 30 * 86400000, { serverDay: 31 }), {
    day: 1,
    periodKey: 'realm-month-2',
  });

  const account = { gameState: { hotEvents: { dailyRecharge: {
    periodKey: 'realm-month-1', amountByDay: { 1: 500 },
  } } } };
  assert.equal(dailyRechargeState(account, [], [], now + 30 * 86400000,
    { serverDay: 31 }).chargeMoney, 0);
  assert.equal(recordDailyRechargeAmount(account, 275, now + 30 * 86400000,
    { serverDay: 31 }), true);
  assert.equal(dailyRechargeState(account, [], [], now + 30 * 86400000,
    { serverDay: 31 }).chargeMoney, 275);
});
