'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nativeShopPurchase, shopPurchaseHistory } = require('./game-shop');

const itemTemplates = new Map([
  [2001, { TemplateId: 2001, MaxCount: 99 }],
  [208034, { TemplateId: 208034, MaxCount: 9999 }],
  [2125048, { TemplateId: 2125048, MaxCount: 99 }],
  [208001, { TemplateId: 208001, MaxCount: 9999 }],
  [-910, { TemplateId: -910, MaxCount: 10000000 }],
]);

function request(goodId, type, count = 1, payType = 0) {
  return { buyInfo: { goodId, count, receiveId: 7, type, isDiscount: false }, payType };
}

test('native shop consumes bound Balens first and grants the configured item', () => {
  const row = { Id: 10001, ShopType: 1, ItemId: 2001, Point: 30, NeedGrades: 1, Vipp0: 2 };
  const account = { userId: 7, grade: 1, gameState: { balens: 100, boundBalens: 20, inventory: [] } };
  const result = nativeShopPurchase(account, request(10001, 1), { shopRows: [row], itemTemplates, now: Date.UTC(2026, 9, 28) });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.boundBalens, 0);
  assert.equal(result.gameState.balens, 90);
  assert.equal(result.gameState.inventory[0].templateId, 2001);
  assert.equal(result.gameState.shopPurchaseCounts.daily['2026-10-28'][10001], 1);
  assert.equal(account.gameState.boundBalens, 20, 'the helper returns an atomic draft for the caller to commit');
});

test('native shop payType 1 spends paid Balens only', () => {
  const row = { Id: 10002, ShopType: 1, ItemId: 2001, Point: 50, NeedGrades: 1, Vipp0: -1 };
  const account = { userId: 7, grade: 1, gameState: { balens: 100, boundBalens: 80, inventory: [] } };
  const result = nativeShopPurchase(account, request(10002, 1, 1, 1), { shopRows: [row], itemTemplates });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.balens, 50);
  assert.equal(result.gameState.boundBalens, 80);
});

test('unchecked Bound Balens option lets a GiftToken-priced shop offer charge paid Balens', () => {
  const row = { Id: 10041, ShopType: 1, ItemId: 208034, GiftToken: 2, NeedGrades: 1, Vipp0: -1 };
  const account = { userId: 7, grade: 1, gameState: { balens: 3114222, boundBalens: 1054, inventory: [] } };
  const result = nativeShopPurchase(account, request(10041, 1, 999, 1), {
    shopRows: [row], itemTemplates,
  });

  assert.equal(result.ok, true);
  assert.equal(result.totalCost, 1998);
  assert.equal(result.paidWith, 'balens');
  assert.equal(result.gameState.balens, 3112224);
  assert.equal(result.gameState.boundBalens, 1054);
  assert.equal(result.gameState.inventory[0].count, 999);
});

test('checked Bound Balens option still requires the configured bound wallet', () => {
  const row = { Id: 10041, ShopType: 1, ItemId: 208034, GiftToken: 2, NeedGrades: 1, Vipp0: -1 };
  const account = { userId: 7, grade: 1, gameState: { balens: 3114222, boundBalens: 1054, inventory: [] } };
  const result = nativeShopPurchase(account, request(10041, 1, 999, 0), {
    shopRows: [row], itemTemplates,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-boundBalens');
  assert.equal(account.gameState.balens, 3114222);
  assert.equal(account.gameState.boundBalens, 1054);
});

test('item exchange consumes its NeedItem currency and rejects over-limit or under-level purchases', () => {
  const row = {
    Id: 80001, ShopType: 8, ItemId: 2001, NeedItem: 2125048, Score: 3,
    NeedGrades: 10, Vipp0: -1, WeeklyLimit: 2,
  };
  const account = { userId: 7, grade: 10, gameState: { inventory: [
    { id: 1, templateId: 2125048, count: 5, bagType: 1, objectId: 0, pos: 0 },
  ] } };
  const result = nativeShopPurchase(account, request(80001, 8), { shopRows: [row], itemTemplates });
  assert.equal(result.ok, true);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2125048).count, 2);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2001).count, 1);

  const overLimit = {
    ...account,
    gameState: { ...account.gameState, shopPurchaseCounts: { weekly: { '2026-W44': { 80001: 2 } } } },
  };
  assert.equal(nativeShopPurchase(overLimit, request(80001, 8), {
    shopRows: [row], itemTemplates, now: Date.UTC(2026, 9, 28),
  }).reason, 'shop-purchase-limit');
  assert.equal(nativeShopPurchase({ ...account, grade: 9 }, request(80001, 8), {
    shopRows: [row], itemTemplates,
  }).reason, 'player-level-restriction');
});

test('shop resolves a unique offer by ID when the client shop type differs from the catalogue', () => {
  const row = { Id: 1021019, ShopType: 1021, ItemId: 2001, NeedItem: 2125048, Score: 7, NeedGrades: 1 };
  const account = { userId: 7, grade: 1, gameState: { inventory: [
    { id: 1, templateId: 2125048, count: 20, bagType: 1, objectId: 0, pos: 0 },
  ] } };
  const result = nativeShopPurchase(account, request(1021019, 1), {
    shopRows: [row], itemTemplates,
  });

  assert.equal(result.ok, true);
  assert.equal(result.shopType, 1021);
  assert.equal(result.requestedType, 1);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2125048).count, 13);
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2001).count, 1);
});

test('release Sylph Soul Crystal shop rewards grant the supported -910 bag item', () => {
  const row = { Id: 100015, ShopType: 10, ItemId: -910, LordsScore: 5, NeedGrades: 1 };
  const account = { userId: 7, grade: 1, gameState: { lordsScore: 10, inventory: [] } };
  const result = nativeShopPurchase(account, request(100015, 10), {
    shopRows: [row], itemTemplates,
  });

  assert.equal(result.ok, true);
  assert.equal(result.gameState.lordsScore, 5);
  assert.deepEqual(result.gameState.inventory.map((item) => ({
    templateId: item.templateId, count: item.count,
  })), [{ templateId: -910, count: 1 }]);
});

test('Arena Shop spends bag Insignia item 208001 instead of Honor points', () => {
  const row = { Id: 300101, ShopType: 3, ItemId: 2001, Honor: 10, NeedGrades: 1 };
  const account = { userId: 7, grade: 1, gameState: { geste: 5000, inventory: [
    { id: 1, templateId: 208001, count: 40, bagType: 1, objectId: 0, pos: 0 },
  ] } };
  const result = nativeShopPurchase(account, request(300101, 1), {
    shopRows: [row], itemTemplates,
  });

  assert.equal(result.ok, true);
  assert.equal(result.paidWith, 'item');
  assert.equal(result.gameState.geste, 5000, 'Arena purchase leaves Honor points unchanged');
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 208001).count, 30,
    'Arena purchase removes the configured Insignia amount');
  assert.equal(result.gameState.inventory.find((item) => item.templateId === 2001).count, 1);
});

test('shop purchase history reports persisted daily and weekly purchase counts', () => {
  const result = shopPurchaseHistory({
    vipGrade: 0,
    shopPurchaseCounts: {
      daily: { '2026-10-28': { 10001: 2 } },
      weekly: { '2026-W44': { 80001: 1 } },
    },
  }, [
    { Id: 10001, Vipp0: 5 },
    { Id: 80001, WeeklyLimit: 2 },
  ], 7, Date.UTC(2026, 9, 28));
  assert.equal(result.hasDataInfo[0].counts, 2);
  assert.equal(result.weeklyDataInfo[0].counts, 1);
});
