'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyAdminGrant,
  migrateLegacyFirstRechargeClaims,
  firstRechargeStates,
  claimFirstRecharge,
} = require('./admin-economy');

const templates = new Map([
  [101, { TemplateId: 101, MaxCount: 20 }],
  [202, { TemplateId: 202, MaxCount: 1 }],
]);

function account(overrides = {}) {
  return {
    userId: 1,
    job: 1,
    sex: 1,
    gameState: { gold: 10, balens: 5, boundBalens: 2, inventory: [] },
    ...overrides,
  };
}

test('admin grants update selected balances and record Balens as recharge and VIP experience', () => {
  const player = account();
  const result = applyAdminGrant(player, {
    currencies: { gold: 500, balens: 100, boundBalens: 25 },
  }, { itemTemplates: templates, vipGradeThresholds: [
    { Types: 4, Grades: 1, Data: 60 }, { Types: 4, Grades: 2, Data: 120 },
  ], now: 1234 });

  assert.equal(result.ok, true);
  assert.deepEqual(result.balances, { gold: 510, balens: 105, boundBalens: 27 });
  assert.equal(player.gameState.rechargedBalens, 100);
  assert.equal(player.gameState.vipGp, 100);
  assert.equal(player.gameState.vipGrade, 1);
  assert.equal(player.gameState.firstCharge, true);
  assert.equal(player.gameState.firstChargeAt, 1234);
  assert.deepEqual(firstRechargeStates(player, 1234).map(({ state }) => state), [1, 3, 3]);
});

test('admin item grants are delivered to mail without using bag space', () => {
  const player = account({ gameState: {
    inventory: [{ id: 1, templateId: 101, count: 18, pos: 3, bagType: 1, objectId: 0, bind: false }],
  } });
  const granted = applyAdminGrant(player, { item: { templateId: 101, count: 5 } }, {
    itemTemplates: templates, bagCapacity: 4,
  });
  assert.equal(granted.ok, true);
  assert.equal(granted.item.delivery, 'mail');
  assert.equal(player.gameState.inventory[0].count, 18);
  assert.equal(player.gameState.mailbox[0].attachments[0].count, 5);
  assert.match(player.gameState.mailbox[0].contents, /local realm sent you this item/i);

  const full = account({ gameState: { inventory: Array.from({ length: 2 }, (_, pos) => ({
    id: pos + 1, templateId: 202, count: 1, pos, bagType: 1, objectId: 0,
  })) } });
  const rejected = applyAdminGrant(full, {
    currencies: { gold: 99 }, item: { templateId: 202, count: 1 },
  }, { itemTemplates: templates, bagCapacity: 2, now: 1000 });
  assert.equal(rejected.ok, true);
  assert.deepEqual(rejected.item, { itemId: 202, count: 1, isBind: false, delivery: 'mail', mailId: 1 });
  assert.equal(full.gameState.gold, 99);
  assert.equal(full.gameState.inventory.length, 2);
  assert.equal(full.gameState.mailbox.length, 1);
});

test('admin item grants use mail even when the bag has room', () => {
  const player = account();
  const result = applyAdminGrant(player, {
    item: { templateId: 101, count: 100 },
  }, { itemTemplates: templates, bagCapacity: 100, now: 2000 });

  assert.equal(result.ok, true);
  assert.equal(result.item.delivery, 'mail');
  assert.equal(result.item.count, 100);
  assert.equal(player.gameState.inventory.length, 0);
  assert.equal(player.gameState.mailbox.length, 1);
  assert.equal(player.gameState.mailbox[0].attachments[0].count, 100);
});

test('admin grants reject empty, invalid, and overflowing requests without mutation', () => {
  const player = account();
  assert.equal(applyAdminGrant(player, {}, { itemTemplates: templates }).reason, 'nothing-selected');
  assert.equal(applyAdminGrant(player, { currencies: { gold: -1 } }, { itemTemplates: templates }).reason,
    'invalid-currency-quantity');
  assert.equal(applyAdminGrant(player, { item: { templateId: 999, count: 1 } }, { itemTemplates: templates }).reason,
    'unknown-item');
  player.gameState.gold = 0x7fffffff;
  assert.equal(applyAdminGrant(player, { currencies: { gold: 1 } }, { itemTemplates: templates }).reason,
    'currency-limit');
  assert.equal(player.gameState.balens, 5);
});

test('admin coin grants update the separate SQL-backed wallet and reject invalid or overflowing amounts', () => {
  const player = account({ adminCoins: 12 });
  const result = applyAdminGrant(player, { currencies: { adminCoins: 8 } }, { itemTemplates: templates });
  assert.equal(result.ok, true);
  assert.deepEqual(result.balances, { adminCoins: 20 });
  assert.equal(player.adminCoins, 20);
  assert.equal(player.gameState.adminCoins, undefined);
  assert.equal(player.gameState.gold, 10);

  assert.equal(applyAdminGrant(player, { currencies: { adminCoins: 0 } }, { itemTemplates: templates }).reason,
    'invalid-currency-quantity');
  player.adminCoins = 0x7fffffff;
  assert.equal(applyAdminGrant(player, { currencies: { adminCoins: 1 } }, { itemTemplates: templates }).reason,
    'currency-limit');
  assert.equal(player.adminCoins, 0x7fffffff);
});

test('first recharge claims use the bundled class/gender reward rows once per unlocked day', () => {
  const now = 1_800_000_000_000;
  const player = account({ gameState: {
    firstCharge: true, rechargedBalens: 100, firstChargeAt: now,
    inventory: [], gold: 5,
  } });
  const rows = [
    { Time: 1, Jobs: 1, Gender: 1, Avatartype: 1, Item: '101,2,1|-100,50,0' },
    { Time: 1, Jobs: 2, Gender: 1, Avatartype: 1, Item: '202,1,0' },
    { Time: 2, Jobs: 1, Gender: 1, Avatartype: 1, Item: '101,1,0' },
    { Time: 1, Jobs: 1, Gender: 1, Avatartype: 2, Item: '202,1,0' },
  ];
  const claim = claimFirstRecharge(player, {
    firstRechargeRows: rows, itemTemplates: templates, bagCapacity: 4, now,
  });
  assert.equal(claim.ok, true);
  assert.deepEqual(claim.daysClaimed, [1]);
  assert.equal(player.gameState.gold, 55);
  assert.deepEqual(player.gameState.inventory.map(({ templateId, count, bind }) => ({ templateId, count, bind })), [
    { templateId: 101, count: 2, bind: true },
  ]);
  assert.deepEqual(firstRechargeStates(player, now).map(({ state }) => state), [2, 3, 3]);
  assert.deepEqual(firstRechargeStates(player, now, 2).map(({ state }) => state), [1, 3, 3]);
  assert.equal(claimFirstRecharge(player, {
    firstRechargeRows: rows, itemTemplates: templates, bagCapacity: 4, now,
  }).reason, 'no-first-recharge-reward-available');

  const secondPay = claimFirstRecharge(player, {
    type: 2, firstRechargeRows: rows, itemTemplates: templates, bagCapacity: 4, now,
  });
  assert.equal(secondPay.ok, true);
  assert.deepEqual(secondPay.daysClaimed, [1]);
  assert.deepEqual(player.gameState.inventory.map(({ templateId, count, bind }) => ({ templateId, count, bind })), [
    { templateId: 101, count: 2, bind: true },
    { templateId: 202, count: 1, bind: false },
  ]);
  assert.deepEqual(firstRechargeStates(player, now, 2).map(({ state }) => state), [2, 3, 3]);
  assert.equal(claimFirstRecharge(player, {
    type: 2, firstRechargeRows: rows, itemTemplates: templates, bagCapacity: 4, now,
  }).reason, 'no-first-recharge-reward-available');

  assert.deepEqual(firstRechargeStates(player, now + 24 * 60 * 60 * 1000).map(({ state }) => state), [2, 1, 3]);
});

test('first-recharge item rewards go to system mail when the bag is full', () => {
  const now = 1_800_000_000_000;
  const player = account({ gameState: {
    firstCharge: true, rechargedBalens: 100, firstChargeAt: now,
    inventory: [{ id: 1, templateId: 202, count: 1, bagType: 1, objectId: 0, pos: 0 }],
    gold: 5,
  } });
  const claim = claimFirstRecharge(player, {
    firstRechargeRows: [{
      Time: 1, Jobs: 1, Gender: 1, Avatartype: 1, Item: '101,2,1|-100,50,0',
    }],
    itemTemplates: templates,
    bagCapacity: 1,
    now,
  });

  assert.equal(claim.ok, true);
  assert.equal(claim.delivery, 'mail');
  assert.equal(player.gameState.gold, 55);
  assert.equal(player.gameState.inventory.length, 1);
  assert.equal(player.gameState.mailbox.length, 1);
  assert.deepEqual(player.gameState.mailbox[0].attachments.map(({ templateId, count, bind }) => ({
    templateId, count, bind,
  })), [{ templateId: 101, count: 2, bind: true }]);
  assert.deepEqual(firstRechargeStates(player, now).map(({ state }) => state), [2, 3, 3]);
});

test('legacy combined first-charge claims migrate as already-collected type-2 days', () => {
  const now = 1_800_000_000_000;
  const player = account({ gameState: {
    firstCharge: true,
    rechargedBalens: 100,
    firstChargeAt: now,
    firstRechargeClaimedDays: [1, 2],
    inventory: [],
  } });

  assert.equal(migrateLegacyFirstRechargeClaims(player), true);
  assert.deepEqual(player.gameState.secondRechargeClaimedDays, [1, 2]);
  assert.equal(player.gameState.firstRechargeTracksVersion, 1);
  assert.deepEqual(firstRechargeStates(player, now, 2).map(({ state }) => state), [2, 2, 3]);
  assert.equal(migrateLegacyFirstRechargeClaims(player), false);
});

