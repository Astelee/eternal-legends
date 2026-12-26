'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  performWishPool,
  wishPoolSnapshot,
} = require('./wish-pool');

const pools = [{
  Id: 9,
  CostItemId: 1001,
  CostItemNum: 2,
  UnitPrice: 60,
  WeeklyLimit: 2,
  MaxLuckValue: 2,
  PoolRandom: '1,100',
  LuckPoolRandom: '2,100',
}];
const wishSetRows = [
  { PoolId: 1, ItemId: 2001, Data: 1, Random: 100 },
  { PoolId: 2, ItemId: 2002, Data: 1, Random: 100 },
];
const itemTemplates = new Map([1001, 2001, 2002].map((TemplateId) => [TemplateId, {
  TemplateId,
  MaxCount: TemplateId === 1001 ? 9999 : 1,
}]));

function makeAccount(inventory = [], gameState = {}) {
  return {
    userId: 5,
    nickName: 'WishTester',
    gameState: { inventory, balens: 0, ...gameState },
  };
}

test('Wish Pool draw spends player-bag tickets, awards the configured item, and updates counters', () => {
  const account = makeAccount([
    { id: 1, templateId: 1001, count: 3, bagType: 1, objectId: 0, pos: 2 },
  ]);
  const result = performWishPool(account, { poolId: 9, optype: 1 }, {
    pools, wishSetRows, itemTemplates, bagCapacity: 10, now: Date.UTC(2026, 9, 28), random: () => 0,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.reward, { itemId: 2001, count: 1, weight: 100 });
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 1001).count, 1);
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 2001).count, 1);
  assert.deepEqual(result.nextInfo, { Id: 9, buyCount: 1, WeekBuyCount: 1 });
});

test('Wish Pool ignores staging materials and rejects unaffordable draws without changing state', () => {
  const account = makeAccount([
    { id: 1, templateId: 1001, count: 2, bagType: 0, objectId: 0, pos: 2 },
  ]);
  const before = structuredClone(account.gameState);
  const result = performWishPool(account, { poolId: 9, optype: 1 }, {
    pools, wishSetRows, itemTemplates, now: Date.UTC(2026, 9, 28), random: () => 0,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-balens');
  assert.deepEqual(account.gameState, before);
});

test('Wish Pool can top up the ticket cost with Balens and reports the amount spent', () => {
  const account = makeAccount([
    { id: 1, templateId: 1001, count: 1, bagType: 1, objectId: 0, pos: 2 },
  ], { balens: 60 });
  const result = performWishPool(account, { poolId: 9, optype: 1 }, {
    pools, wishSetRows, itemTemplates, now: Date.UTC(2026, 9, 28), random: () => 0,
  });

  assert.equal(result.ok, true);
  assert.equal(result.consumedItems, 1);
  assert.equal(result.balensSpent, 60);
  assert.equal(account.gameState.balens, 0);
});

test('guaranteed Wish Pool draw uses the lucky pool and can exceed its normal weekly limit once', () => {
  const account = makeAccount([
    { id: 1, templateId: 1001, count: 10, bagType: 1, objectId: 0, pos: 2 },
  ], { wishPoolProgress: { 9: { buyCount: 2, weekBuyCount: 2, weekKey: '2026-W44' } } });
  const result = performWishPool(account, { poolId: 9, optype: 1 }, {
    pools, wishSetRows, itemTemplates, now: Date.UTC(2026, 9, 28), random: () => 0,
  });

  assert.equal(result.ok, true);
  assert.equal(result.lucky, true);
  assert.equal(result.reward.itemId, 2002);
  assert.deepEqual(result.nextInfo, { Id: 9, buyCount: 0, WeekBuyCount: 3 });
  assert.equal(wishPoolSnapshot(account.gameState, pools, Date.UTC(2026, 9, 28))[0].WeekBuyCount, 3);
  assert.equal(wishPoolSnapshot(account.gameState, pools, Date.UTC(2026, 10, 4))[0].WeekBuyCount, 0);
});

test('a Wish Pool reward is mailed if the player bag has no free slot', () => {
  const account = makeAccount([
    { id: 1, templateId: 1001, count: 3, bagType: 1, objectId: 0, pos: 0 },
  ]);
  let mailed = null;
  const result = performWishPool(account, { poolId: 9, optype: 1 }, {
    pools, wishSetRows, itemTemplates, bagCapacity: 1, now: Date.UTC(2026, 9, 28), random: () => 0,
    createDeliveryMail: (target, item, template) => {
      mailed = { item, templateId: template.TemplateId };
      target.gameState.mailbox = [{ id: 1, attachments: [{ templateId: item.itemId, count: item.count }] }];
      return { ok: true, mail: target.gameState.mailbox[0] };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.delivery, 'mail');
  assert.deepEqual(mailed, { item: { itemId: 2001, count: 1, isBind: false }, templateId: 2001 });
  assert.equal(account.gameState.inventory.find((item) => item.templateId === 1001).count, 1);
  assert.equal(account.gameState.mailbox[0].attachments[0].templateId, 2001);
});

