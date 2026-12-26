'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { localRechargeProducts, purchaseLocalRecharge, usdPriceCents } = require('./recharge-system');

const rows = [
  {
    ProductId: 'wartuneh5.gem.pay0.99', ProductName_en: '100 Balens', ProductDesc: 'Get 100 Balens',
    ProductType: 1, MoneyType: 'USD', MoneyNum: '0.99', FreePoint: 0, Para2: '100', VIPEx: 100,
  },
  {
    ProductId: 'wartuneh5.gem.pay4.99', ProductName_en: '500 Balens', ProductDesc: 'Get 500 Balens',
    ProductType: 1, MoneyType: 'USD', MoneyNum: '4.99', FreePoint: 0, Para2: '500', VIPEx: 500,
  },
  {
    ProductId: 'monthly', ProductType: 2, MoneyType: 'USD', MoneyNum: '4.99', FreePoint: 0,
    Para2: '500', VIPEx: 500,
  },
  {
    ProductId: 'bonus', ProductType: 1, MoneyType: 'USD', MoneyNum: '0.99', FreePoint: 7,
    Para2: '100', VIPEx: 100,
  },
];

test('local recharge exposes USD Balens products with release FreePoint tags and rounds wallet costs up', () => {
  assert.equal(usdPriceCents('19.99'), 1999);
  assert.equal(usdPriceCents('0.9'), 90);
  assert.equal(usdPriceCents('USD 4.99'), 0);
  const products = localRechargeProducts(rows);
  assert.deepEqual(products.map(({ productId, adminCoinsCost }) => ({ productId, adminCoinsCost })), [
    { productId: 'bonus', adminCoinsCost: 1 },
    { productId: 'wartuneh5.gem.pay0.99', adminCoinsCost: 1 },
    { productId: 'wartuneh5.gem.pay4.99', adminCoinsCost: 5 },
  ]);
  assert.equal(products.find((product) => product.productId === 'bonus').unsettledFreePoint, 7);
});

test('local recharge purchase deducts Admin Coins and credits shipped Balens, VIP experience, and first-charge state', () => {
  const account = {
    adminCoins: 5,
    gameState: { balens: 10, rechargedBalens: 10, vipGp: 0, gold: 123 },
  };
  const product = localRechargeProducts(rows)
    .find((entry) => entry.productId === 'wartuneh5.gem.pay4.99');
  assert.ok(product);
  const result = purchaseLocalRecharge(account, product, {
    vipGradeThresholds: [{ Types: 4, Grades: 1, Data: 500 }],
    now: 123456,
  });

  assert.equal(result.ok, true);
  assert.equal(account.adminCoins, 0);
  assert.equal(account.gameState.balens, 510);
  assert.equal(account.gameState.rechargedBalens, 510);
  assert.equal(account.gameState.vipGp, 500);
  assert.equal(account.gameState.vipGrade, 1);
  assert.equal(account.gameState.firstCharge, true);
  assert.equal(account.gameState.firstChargeAt, 123456);
  assert.equal(account.gameState.gold, 123);
});

test('insufficient wallet and currency overflow leave the account unchanged', () => {
  const product = localRechargeProducts(rows)[0];
  const poor = { adminCoins: 0, gameState: { balens: 1 } };
  assert.equal(purchaseLocalRecharge(poor, product).reason, 'insufficient-admin-coins');
  assert.deepEqual(poor, { adminCoins: 0, gameState: { balens: 1 } });

  const full = { adminCoins: 1, gameState: { balens: 0x7fffffff } };
  assert.equal(purchaseLocalRecharge(full, product).reason, 'currency-limit');
  assert.deepEqual(full, { adminCoins: 1, gameState: { balens: 0x7fffffff } });
});
