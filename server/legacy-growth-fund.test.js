'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  growthFundSchedule,
  legacyGrowthFundSnapshot,
  claimLegacyGrowthFundReward,
} = require('./legacy-growth-fund');
const { localShopProductForRequest, purchaseLocalShopProduct } = require('./local-shop');

const recharge = {
  ProductType: 3,
  ProductId: 'wartuneh5.growthfund.pay14.99',
  ProductName: 'Growth Fund',
  ProductName_en: 'Growth Fund',
  MoneyType: 'USD',
  MoneyNum: '14.99',
  FreePoint: 0,
  Para1: '1500',
  Para2: '15|20|25',
  Para3: '750|750|750',
};

test('legacy Growth Fund purchase and per-level reward claims use local configuration safely', () => {
  const schedule = growthFundSchedule(recharge);
  const account = {
    grade: 15,
    adminCoins: 15,
    gameState: { balens: 0, boundBalens: 25 },
  };
  const product = localShopProductForRequest({ productId: recharge.ProductId, count: 1 }, account, {
    rechargeRows: [recharge],
  });
  assert.equal(product.ok, true);
  assert.equal(product.product.adminCoinsCost, 15);
  assert.equal(purchaseLocalShopProduct(account, product.product, { now: 123 }).ok, true);
  assert.equal(account.adminCoins, 0);
  assert.equal(legacyGrowthFundSnapshot(account, schedule).isPay, 2);
  assert.deepEqual(legacyGrowthFundSnapshot(account, schedule).fundMsg.map((row) => [row.grade, row.status]), [
    [15, 2], [20, 1], [25, 1],
  ]);

  assert.equal(claimLegacyGrowthFundReward(account, 20, schedule).reason, 'level-locked');
  assert.equal(account.gameState.boundBalens, 25, 'a locked reward does not change currency');
  const levelReward = claimLegacyGrowthFundReward(account, 15, schedule);
  assert.equal(levelReward.ok, true);
  assert.equal(levelReward.amount, 750);
  assert.equal(account.gameState.boundBalens, 775);
  assert.equal(claimLegacyGrowthFundReward(account, 15, schedule).reason, 'already-claimed');

  const initialReward = claimLegacyGrowthFundReward(account, 0, schedule);
  assert.equal(initialReward.ok, true);
  assert.equal(initialReward.amount, 1500);
  assert.equal(account.gameState.boundBalens, 2275);
  assert.equal(initialReward.isPay, 4, 'the initial fund tile becomes completed after claim');
  assert.equal(initialReward.recNum, 2250);
});

test('legacy Growth Fund claim rejects unpaid and malformed schedules without granting currency', () => {
  const account = { grade: 80, gameState: { boundBalens: 10 } };
  const schedule = growthFundSchedule(recharge);
  assert.equal(claimLegacyGrowthFundReward(account, 0, schedule).reason, 'fund-not-purchased');
  assert.equal(account.gameState.boundBalens, 10);
  assert.equal(growthFundSchedule({ ...recharge, Para3: '750|oops|750' }), null);
  assert.equal(growthFundSchedule({ ...recharge, Para2: '15|15|25' }), null);
});
