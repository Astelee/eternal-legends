'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { farmShopPurchase } = require('./farm-shop');

const shopRows = [
  {
    Id: 60062, ItemId: 2130204, ShopType: 6, Area: 64,
    Gold: 500000, Point: 0, GiftToken: 0, Honor: 0,
    NeedGrades: 10, NeedMinGrade: 0, NeedMaxGrade: 0, NeedMinVip: 0,
    NeedItem: 0, WeeklyLimit: -1, MonthLimit: -1,
  },
  {
    Id: 60061, ItemId: 2130203, ShopType: 6, Area: 64,
    Gold: 500000, Point: 0, GiftToken: 0, Honor: 0,
    NeedGrades: 21, NeedMinGrade: 0, NeedMaxGrade: 0, NeedMinVip: 0,
    NeedItem: 0, WeeklyLimit: -1, MonthLimit: -1,
  },
];
const itemTemplates = new Map([
  [2130204, { TemplateId: 2130204, MaxCount: 99 }],
  [2130203, { TemplateId: 2130203, MaxCount: 99 }],
]);

function account(grade = 24, gold = 1000000, inventory = []) {
  return {
    userId: 1,
    grade,
    gameState: { gold, inventory },
  };
}

function request(goodId = 60062, count = 1, receiveId = 1) {
  return {
    buyInfo: { goodId, count, receiveId, isDiscount: false, type: 1 },
    payType: 1,
    discountTempId: 0,
  };
}

test('Farm Shop purchases use release price and add the item to the player bag', () => {
  const player = account();
  const result = farmShopPurchase(player, request(), { shopRows, itemTemplates });

  assert.equal(result.ok, true);
  assert.equal(result.result, 1);
  assert.equal(result.totalGold, 500000);
  assert.equal(result.itemDelivery, 'bag');
  assert.equal(result.itemId, 2130204);
  assert.equal(result.count, 1);
  assert.equal(player.gameState.gold, 1000000, 'purchase validation does not mutate the input account');
  assert.deepEqual(result.gameState.inventory, [{
    id: 1, templateId: 2130204, count: 1, bagType: 1, objectId: 0, pos: 0, bind: false,
  }]);
  assert.equal(result.gameState.gold, 500000);
});

test('Farm Shop rejects insufficient gold and level-locked goods without changing state', () => {
  const poor = account(24, 499999);
  const poorBefore = JSON.stringify(poor.gameState);
  assert.deepEqual(farmShopPurchase(poor, request(), { shopRows, itemTemplates }), {
    ok: false, result: 4, reason: 'insufficient-gold', goodId: 60062, count: 1, requiredGold: 500000,
  });
  assert.equal(JSON.stringify(poor.gameState), poorBefore);

  const lowLevel = account(20);
  const lowBefore = JSON.stringify(lowLevel.gameState);
  const locked = farmShopPurchase(lowLevel, request(60061), { shopRows, itemTemplates });
  assert.equal(locked.ok, false);
  assert.equal(locked.result, 23);
  assert.equal(locked.requiredGrade, 21);
  assert.equal(JSON.stringify(lowLevel.gameState), lowBefore);
});

test('Farm Shop delivers an item through mail when the inventory is full', () => {
  const inventory = [{ templateId: 100, count: 1, bagType: 1, objectId: 0, pos: 0 }];
  const player = account(24, 1000000, inventory);
  const mailDelivery = (draft, item, template, now) => {
    draft.gameState.mailbox = [{ id: 9, attachments: [{ templateId: item.itemId, count: item.count }] }];
    return { ok: true, mail: draft.gameState.mailbox[0], template, now };
  };
  const result = farmShopPurchase(player, request(), {
    shopRows, itemTemplates, bagCapacity: 1, createDeliveryMail: mailDelivery,
  });

  assert.equal(result.ok, true);
  assert.equal(result.result, 12);
  assert.equal(result.itemDelivery, 'mail');
  assert.equal(result.mail.id, 9);
  assert.equal(result.gameState.gold, 500000);
  assert.deepEqual(result.gameState.inventory, inventory);
});

test('Farm Shop rejects invalid recipients, non-Farm offers, and malformed counts', () => {
  const player = account();
  assert.equal(farmShopPurchase(player, request(60062, 1, 99), { shopRows, itemTemplates }).result, 2);
  assert.equal(farmShopPurchase(player, request(1), { shopRows, itemTemplates }).result, 3);
  assert.equal(farmShopPurchase(player, request(60062, 0), { shopRows, itemTemplates }).result, 5);
  assert.equal(player.gameState.gold, 1000000);
});
