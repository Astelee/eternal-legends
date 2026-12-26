'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nativeShopPurchase } = require('./game-shop');
const {
  fashionShopRows,
  fashionShopPurchase,
  fashionShopPurchaseResponse,
} = require('./fashion-shop');

const itemTemplates = new Map([
  [1098057, { TemplateId: 1098057, MasterType: 1, SonType: 109, MaxCount: 1 }],
  [2001, { TemplateId: 2001, MasterType: 1, SonType: 101, MaxCount: 99 }],
]);

test('fashion shop only exposes release rows that grant fashion items', () => {
  const rows = [
    { Id: 1, ShopType: 109, ItemId: 1098057 },
    { Id: 2, ShopType: 1, ItemId: 2001 },
    { Id: 3, ShopType: 109, ItemId: 999999 },
  ];
  assert.deepEqual(fashionShopRows(rows, itemTemplates), [rows[0]]);
});

test('fashion shop purchase delegates to the native validated purchase and builds the native response', () => {
  const account = { userId: 7, grade: 20, gameState: { gold: 100, inventory: [] } };
  const request = {
    buyInfos: [{ goodId: 42, count: 1, receiveId: 7, type: 109, isDiscount: false }],
    payType: 0,
  };
  const purchase = fashionShopPurchase(account, request, {
    shopRows: [{ Id: 42, ShopType: 109, ItemId: 1098057, Gold: 20, NeedGrades: 1 }],
    itemTemplates,
    nativeShopPurchase,
  });
  assert.equal(purchase.ok, true);
  assert.equal(purchase.gameState.gold, 80);
  assert.deepEqual(purchase.gameState.inventory.map((item) => item.templateId), [1098057]);
  assert.equal(account.gameState.gold, 100, 'the purchase helper returns an uncommitted draft');
  assert.deepEqual(fashionShopPurchaseResponse(request, purchase), {
    buyInfos: [{ ...request.buyInfos[0], result: 1 }],
    result: true,
    payType: 0,
  });
});

test('fashion shop rejects non-fashion and unknown offers without changing the account', () => {
  const account = { userId: 7, grade: 20, gameState: { gold: 100, inventory: [] } };
  const request = {
    buyInfos: [{ goodId: 43, count: 1, receiveId: 7, type: 1, isDiscount: false }],
    payType: 0,
  };
  const purchase = fashionShopPurchase(account, request, {
    shopRows: [{ Id: 43, ShopType: 1, ItemId: 2001, Gold: 20, NeedGrades: 1 }],
    itemTemplates,
    nativeShopPurchase,
  });
  assert.equal(purchase.ok, false);
  assert.equal(purchase.reason, 'shop-item-not-found');
  assert.equal(account.gameState.gold, 100);
  assert.deepEqual(account.gameState.inventory, []);
});
