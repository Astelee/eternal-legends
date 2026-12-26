'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  claimFreePromotionPack,
  localShopProductForRequest,
  promotionPackClaimCounts,
  promotionPeriodKey,
  purchaseLocalShopProduct,
} = require('./local-shop');

const vipGradeThresholds = [{ Types: 4, Grades: 1, Data: 60 }];
const itemTemplates = new Map([[2030102, { TemplateId: 2030102, MaxCount: 99 }]]);

function productRow(productId, productType, moneyNum = '0.99', extra = {}) {
  return {
    ProductId: productId,
    ProductType: productType,
    ProductName: 'Local shop test',
    ProductName_en: 'Local shop test',
    MoneyType: 'USD',
    MoneyNum: moneyNum,
    FreePoint: 0,
    Para2: '100',
    VIPEx: 100,
    ...extra,
  };
}

test('native recharge spends SQL Admin Coins and applies Balens, VIP XP, and first-charge state', () => {
  const account = {
    grade: 1,
    adminCoins: 1,
    gameState: { balens: 0, rechargedBalens: 0, vipGp: 0 },
  };
  const selected = localShopProductForRequest({ productId: 'gem', count: 1 }, account, {
    rechargeRows: [productRow('gem', 1)],
  });
  assert.equal(selected.ok, true);
  const result = purchaseLocalShopProduct(account, selected.product, { vipGradeThresholds, now: 123 });
  assert.equal(result.ok, true);
  assert.equal(account.adminCoins, 0);
  assert.deepEqual(account.gameState, {
    balens: 100,
    rechargedBalens: 100,
    vipGp: 100,
    vipGrade: 1,
    firstCharge: true,
    firstChargeAt: 123,
    firstRechargeClaimedDays: [],
    hotEvents: {
      dailyRecharge: {
        amountByDay: { '1': 99 },
        claimedAwards: {},
        claimedContinuousAwards: {},
        periodKey: '1970-01',
      },
    },
  });
});

test('FreePoint-tagged in-game top-ups charge Admin Coins and grant only release-defined Balens and VIP XP', () => {
  const account = { grade: 1, adminCoins: 1, gameState: { balens: 0, rechargedBalens: 0, vipGp: 0 } };
  const productId = 'wartuneh5.gem.pay0.99plus';
  const selected = localShopProductForRequest({ productId, count: 1 }, account, {
    rechargeRows: [productRow(productId, 1, '0.99', { FreePoint: 7, Para2: '100', VIPEx: 100 })],
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.product.adminCoinsCost, 1);
  assert.equal(selected.product.unsettledFreePoint, 7);
  const purchase = purchaseLocalShopProduct(account, selected.product, {
    vipGradeThresholds, now: 123,
  });
  assert.equal(purchase.ok, true);
  assert.equal(account.adminCoins, 0);
  assert.equal(account.gameState.balens, 100);
  assert.equal(account.gameState.rechargedBalens, 100);
  assert.equal(account.gameState.vipGp, 100);
  assert.equal(account.gameState.freePoint, undefined,
    'the opaque FreePoint field is not turned into an invented game currency');
});

test('FreePoint-tagged Star Coin offers charge Admin Coins and credit their configured Star Points', () => {
  const account = { grade: 1, adminCoins: 1, gameState: { starpoint: 0 } };
  const productId = 'wartuneh5.starcoins.pay0.99';
  const selected = localShopProductForRequest({ productId, count: 1 }, account, {
    rechargeRows: [productRow(productId, 100, '0.99', {
      FreePoint: 7, Para1: '1', Para2: '10', VIPEx: 0,
    })],
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.product.starPoints, 10);
  assert.equal(selected.product.unsettledFreePoint, 7);
  const purchase = purchaseLocalShopProduct(account, selected.product, { now: 123 });
  assert.equal(purchase.ok, true);
  assert.equal(account.adminCoins, 0);
  assert.equal(account.gameState.starpoint, 10);
  assert.equal(account.gameState.freePoint, undefined);
});

test('configured gift packs spend Admin Coins and grant bundled currencies and items', () => {
  const account = { grade: 17, adminCoins: 2, gameState: { gold: 10, boundBalens: 0, inventory: [] } };
  const productId = 'gift-0.99';
  const now = Date.parse('2026-10-26T10:00:00+02:00');
  const selected = localShopProductForRequest({ productId, count: 1, templateId: 5 }, account, {
    now,
    rechargeRows: [productRow(productId, 4)],
    giftPackages: [{
      Id: 5, ProductId: productId, NeedGrades: 17, PurchaseLimit: 1, Type: 1,
      Item: '-100,25|-500,10|2030102,2|-5500,60',
    }],
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.product.adminCoinsCost, 1);
  const result = purchaseLocalShopProduct(account, selected.product, {
    vipGradeThresholds, itemTemplates, bagCapacity: 1, now,
  });
  assert.equal(result.ok, true);
  assert.equal(account.adminCoins, 1);
  assert.equal(account.gameState.gold, 35);
  assert.equal(account.gameState.boundBalens, 10);
  assert.equal(account.gameState.vipGp, 60);
  assert.equal(account.gameState.vipGrade, 1);
  assert.equal(account.gameState.inventory[0].templateId, 2030102);
  assert.equal(account.gameState.localShopPurchases.lifetime['4:5:period:daily:2026-10-26'], 1);

  const duplicate = localShopProductForRequest({ productId, count: 1, templateId: 5 }, account, {
    now,
    rechargeRows: [productRow(productId, 4)],
    giftPackages: [{
      Id: 5, ProductId: productId, NeedGrades: 17, PurchaseLimit: 1, Type: 1,
      Item: '-100,25|-500,10|2030102,2|-5500,60',
    }],
  });
  assert.equal(duplicate.reason, 'pack-unavailable');
});

test('daily packs have once-per-pack daily limits; failed purchases do not debit the wallet', () => {
  const account = { grade: 1, adminCoins: 0, gameState: { inventory: [] } };
  const productId = 'daily-0.99';
  const tables = {
    rechargeRows: [productRow(productId, 7)],
    dailyGiftPackages: [{ Id: 3, ProductId: productId, Level: 1, Item: '-100,5' }],
  };
  const selected = localShopProductForRequest({ productId, count: 1, templateId: 3 }, account, tables);
  assert.equal(selected.ok, true);
  const now = Date.parse('2026-10-26T10:00:00+02:00');
  const poor = purchaseLocalShopProduct(account, selected.product, { now });
  assert.equal(poor.reason, 'insufficient-admin-coins');
  assert.equal(account.adminCoins, 0);
  assert.equal(account.gameState.gold, undefined);

  account.adminCoins = 1;
  const result = purchaseLocalShopProduct(account, selected.product, { now });
  assert.equal(result.ok, true);
  assert.equal(account.gameState.gold, 5);
  assert.equal(account.gameState.localShopPurchases.daily['2026-10-26']['7:3'], 1);
  assert.equal(purchaseLocalShopProduct(account, selected.product, { now }).reason,
    'pack-purchase-limit');

  account.adminCoins = 1;
  const nextDay = purchaseLocalShopProduct(account, selected.product, {
    now: Date.parse('2026-10-27T10:00:00+02:00'),
  });
  assert.equal(nextDay.ok, true);
  assert.equal(account.adminCoins, 0);
  assert.equal(account.gameState.gold, 10);
});

test('activity packs require the matching activity and unsupported pass products are not charged', () => {
  const account = { grade: 10, adminCoins: 10, gameState: { gold: 0 } };
  const productId = 'activity-0.49';
  const tables = {
    rechargeRows: [productRow(productId, 8, '0.49')],
    activityGiftPackages: [
      { Id: 1, ProductId: productId, ActiveType: 10, Issue: 1, PurchaseLimit: 1, Item: '-100,1' },
      { Id: 2, ProductId: productId, ActiveType: 20, Issue: 1, PurchaseLimit: 1, Item: '-100,2' },
    ],
  };
  assert.equal(localShopProductForRequest({ productId, count: 1 }, account, tables).reason, 'pack-unavailable');
  const selected = localShopProductForRequest({ productId, count: 1, activeType: 20, templateId: 2 }, account, tables);
  assert.equal(selected.ok, true);
  assert.equal(selected.product.adminCoinsCost, 1);
  const result = purchaseLocalShopProduct(account, selected.product, { now: 123 });
  assert.equal(result.ok, true);
  assert.equal(account.gameState.gold, 2);
  assert.equal(account.gameState.localShopPurchases.lifetime['8:20:1:2'], 1);

  const unsupported = localShopProductForRequest({ productId: 'monthly', count: 1 }, account, {
    rechargeRows: [productRow('monthly', 2)],
  });
  assert.equal(unsupported.reason, 'invalid-monthly-pass-product');
  assert.equal(account.adminCoins, 9);
});

test('paid Hot Events packages enforce the release GiftLevel before a purchase is selected', () => {
  const productId = 'level-gated-event-0.99';
  const tables = {
    rechargeRows: [productRow(productId, 8, '0.99')],
    activityGiftPackages: [
      { Id: 1, ProductId: productId, ActiveType: 131, Issue: 1, GiftLevel: 8, PurchaseLimit: 1, Item: '100,1' },
    ],
  };
  const belowLevel = localShopProductForRequest({ productId, count: 1, activeType: 131, templateId: 1 },
    { grade: 7, gameState: {} }, tables);
  assert.equal(belowLevel.reason, 'pack-unavailable');
  const eligible = localShopProductForRequest({ productId, count: 1, activeType: 131, templateId: 1 },
    { grade: 8, gameState: {} }, tables);
  assert.equal(eligible.ok, true);
  assert.equal(eligible.product.requiredGrade, 8);
});

test('paid Hot Events package limits reset for each managed calendar occurrence', () => {
  const account = { grade: 10, adminCoins: 3, gameState: { gold: 0 } };
  const productId = 'repeat-event-0.99';
  const tables = {
    rechargeRows: [productRow(productId, 8, '0.99')],
    activityGiftPackages: [
      { Id: 2, ProductId: productId, ActiveType: 141, Issue: 1, GiftLevel: 1, PurchaseLimit: 1, Item: '-100,10' },
    ],
  };
  const selected = localShopProductForRequest({ productId, count: 1, activeType: 141, templateId: 2 }, account, tables);
  assert.equal(selected.ok, true);
  const firstOccurrence = { ...selected.product, calendarCycleKey: '81:1' };
  assert.equal(purchaseLocalShopProduct(account, firstOccurrence, { now: 1000 }).ok, true);
  assert.equal(account.gameState.localShopPurchases.lifetime['8:141:1:2:calendar:81:1'], 1);
  assert.equal(purchaseLocalShopProduct(account, firstOccurrence, { now: 1001 }).reason, 'pack-purchase-limit');
  assert.equal(account.adminCoins, 2, 'a duplicate purchase in the same event occurrence is rejected without a second debit');

  const nextOccurrence = { ...selected.product, calendarCycleKey: '81:2' };
  assert.equal(purchaseLocalShopProduct(account, nextOccurrence, { now: 2000 }).ok, true);
  assert.equal(account.gameState.localShopPurchases.lifetime['8:141:1:2:calendar:81:2'], 1);
  assert.equal(account.gameState.gold, 20);
  assert.equal(account.adminCoins, 1);
});

test('free Promotion packs grant their configured reward once per daily, weekly, or monthly period', () => {
  const account = { grade: 1, gameState: { boundBalens: 0 } };
  const daily = { Id: 1, Type: 1, ProductId: '', NeedGrades: 0, PurchaseLimit: 1, Item: '-500,10' };
  const first = claimFreePromotionPack(account, daily, { now: Date.parse('2026-10-26T10:00:00+02:00') });
  assert.equal(first.ok, true);
  assert.equal(first.period, 'daily:2026-10-26');
  assert.equal(account.gameState.boundBalens, 10);
  assert.equal(promotionPackClaimCounts(account.gameState, [daily], Date.parse('2026-10-26T10:00:00+02:00')).get(1), 1);

  const duplicate = claimFreePromotionPack(account, daily, { now: Date.parse('2026-10-26T12:00:00+02:00') });
  assert.equal(duplicate.reason, 'promotion-pack-already-claimed');
  assert.equal(account.gameState.boundBalens, 10, 'a repeated packet cannot grant the reward twice');

  const nextDay = Date.parse('2026-10-27T10:00:00+02:00');
  assert.equal(promotionPackClaimCounts(account.gameState, [daily], nextDay).get(1), 0);
  assert.equal(claimFreePromotionPack(account, daily, { now: nextDay }).ok, true);
  assert.equal(account.gameState.boundBalens, 20);

  const weekly = { Id: 10, Type: 2, ProductId: '', NeedGrades: 0, PurchaseLimit: 1, Item: '-500,20' };
  assert.equal(claimFreePromotionPack(account, weekly, { now: Date.parse('2026-10-26T10:00:00+02:00') }).ok, true);
  assert.equal(claimFreePromotionPack(account, weekly, { now: Date.parse('2026-11-01T10:00:00+02:00') }).reason,
    'promotion-pack-already-claimed');
  assert.equal(claimFreePromotionPack(account, weekly, { now: Date.parse('2026-11-02T10:00:00+02:00') }).ok, true);

  const monthly = { Id: 21, Type: 3, ProductId: '', NeedGrades: 0, PurchaseLimit: 1, Item: '-500,50' };
  assert.equal(claimFreePromotionPack(account, monthly, { now: Date.parse('2026-10-26T10:00:00+02:00') }).ok, true);
  assert.equal(claimFreePromotionPack(account, monthly, { now: Date.parse('2026-10-31T10:00:00+02:00') }).reason,
    'promotion-pack-already-claimed');
  assert.equal(claimFreePromotionPack(account, monthly, { now: Date.parse('2026-11-01T10:00:00+02:00') }).ok, true);
});

test('pack counters roll at 05:00 Europe/Bucharest, including Monday and month boundaries', () => {
  assert.equal(promotionPeriodKey(1, Date.parse('2026-11-02T02:59:59Z')), 'daily:2026-11-01');
  assert.equal(promotionPeriodKey(1, Date.parse('2026-11-02T03:00:00Z')), 'daily:2026-11-02');
  assert.equal(promotionPeriodKey(2, Date.parse('2026-11-02T02:59:59Z')), 'weekly:2026-W44');
  assert.equal(promotionPeriodKey(2, Date.parse('2026-11-02T03:00:00Z')), 'weekly:2026-W45');
  assert.equal(promotionPeriodKey(3, Date.parse('2026-11-01T02:59:59Z')), 'monthly:2026-10');
  assert.equal(promotionPeriodKey(3, Date.parse('2026-11-01T03:00:00Z')), 'monthly:2026-11');
});

test('weekly paid gift packs reset their purchased count with their release period', () => {
  const account = { grade: 80, adminCoins: 10, gameState: { gold: 0 } };
  const productId = 'weekly-pack';
  const pack = { Id: 11, Type: 2, ProductId: productId, NeedGrades: 80, PurchaseLimit: 2, Item: '-100,10' };
  const tables = { rechargeRows: [productRow(productId, 4)], giftPackages: [pack] };
  const monday = Date.parse('2026-11-02T03:00:00Z');
  const selected = localShopProductForRequest({ productId, count: 1, templateId: 11 }, account, { ...tables, now: monday });
  assert.equal(selected.ok, true);
  assert.equal(purchaseLocalShopProduct(account, selected.product, { now: monday }).ok, true);
  assert.equal(purchaseLocalShopProduct(account, selected.product, { now: monday + 1 }).ok, true);
  assert.equal(localShopProductForRequest({ productId, count: 1, templateId: 11 }, account,
    { ...tables, now: monday + 2 }).reason, 'pack-unavailable');
  const nextMonday = Date.parse('2026-11-09T03:00:00Z');
  assert.equal(promotionPackClaimCounts(account.gameState, [pack], nextMonday).get(11), 0);
  assert.equal(localShopProductForRequest({ productId, count: 1, templateId: 11 }, account,
    { ...tables, now: nextMonday }).ok, true);
});

test('daily gift packs with a shared product id keep separate per-pack purchase limits', () => {
  const account = { grade: 1, adminCoins: 10, gameState: { gold: 0 } };
  const productId = 'daily-shared';
  const packs = [
    { Id: 1, ProductId: productId, Level: 1, Item: '-100,1' },
    { Id: 2, ProductId: productId, Level: 1, Item: '-100,2' },
  ];
  const tables = { rechargeRows: [productRow(productId, 7)], dailyGiftPackages: packs };
  const first = localShopProductForRequest({ productId, count: 1, templateId: 1 }, account, tables);
  const second = localShopProductForRequest({ productId, count: 1, templateId: 2 }, account, tables);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(purchaseLocalShopProduct(account, first.product, { now: Date.parse('2026-11-23T10:00:00Z') }).ok, true);
  assert.equal(purchaseLocalShopProduct(account, second.product, { now: Date.parse('2026-11-23T10:00:00Z') }).ok, true);
  assert.equal(account.gameState.gold, 3);
});

test('free Promotion pack contents fall back to mail when the bag is full', () => {
  const account = { grade: 1, gameState: { inventory: [
    { id: 1, templateId: 999, count: 1, bagType: 1, objectId: 0, pos: 0 },
  ] } };
  const pack = { Id: 31, Type: 1, ProductId: '', NeedGrades: 0, PurchaseLimit: 1, Item: '2030102,2' };
  const result = claimFreePromotionPack(account, pack, {
    itemTemplates,
    bagCapacity: 1,
    now: Date.UTC(2026, 9, 26),
  });
  assert.equal(result.ok, true);
  assert.equal(result.deliveries[0].delivery, 'mail');
  assert.equal(account.gameState.mailbox.length, 1);
  assert.equal(account.gameState.mailbox[0].attachments[0].count, 2);
});
