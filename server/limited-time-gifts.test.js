'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  limitedTimeGiftSnapshot,
  parseLimitedTimeGiftItems,
  purchaseLimitedTimeGift,
} = require('./limited-time-gifts');

function loadRows(name) {
  const directory = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(directory)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'))[name];
}

const rows = loadRows('t_s_limitedtimegift');
const itemTemplates = new Map(loadRows('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const now = Date.UTC(2026, 9, 31, 8, 0, 0);

test('limited-time offers activate at their release level and retain a fixed expiry', () => {
  const below = limitedTimeGiftSnapshot({}, rows, 29, now);
  assert.equal(below.response.gifts.some((gift) => [1, 2].includes(gift.templateId)), false);
  assert.ok(below.response.gifts.some((gift) => gift.templateId === 3));

  const atUnlock = limitedTimeGiftSnapshot({}, rows, 30, now);
  assert.ok(atUnlock.response.gifts.some((gift) => gift.templateId === 1));
  assert.ok(atUnlock.response.gifts.some((gift) => gift.templateId === 2));
  const expiry = atUnlock.gameState.limitedTimeGiftState.entries['1'].expiresAt;

  const later = limitedTimeGiftSnapshot(atUnlock.gameState, rows, 30, now + 60_000);
  assert.equal(later.gameState.limitedTimeGiftState.entries['1'].expiresAt, expiry);
  assert.equal(later.response.gifts.find((gift) => gift.templateId === 1).showSecond, 1740);
});

test('release-backed limited-time gift charges Balens and delivers its configured item', () => {
  const startingState = { balens: 500, inventory: [] };
  const result = purchaseLimitedTimeGift({
    gameState: startingState,
    rows,
    level: 30,
    templateId: 1,
    type: 0,
    nowMs: now,
    itemTemplates,
    bagCapacity: 20,
  });

  assert.equal(result.ok, true);
  assert.equal(result.gameState.balens, 371);
  assert.equal(result.gameState.inventory.filter((item) => Number(item.templateId) === 2030503)
    .reduce((sum, item) => sum + Number(item.count), 0), 2);
  assert.equal(result.gameState.limitedTimeGiftState.entries['1'].totalPurchased, 1);
  assert.equal(startingState.balens, 500, 'failed or successful processing does not mutate the input state');
});

test('daily and lifetime purchase caps are enforced without charging twice', () => {
  const row = { Id: 7, MinLevel: 1, MaxLevel: 80, ItemTime: 3600, DayTimes: 1, MaxTimes: 3,
    Price: 25, Item: '1001,1' };
  const first = purchaseLimitedTimeGift({
    gameState: { balens: 100, inventory: [] }, rows: [row], level: 10, templateId: 7,
    nowMs: now, itemTemplates: new Map([[1001, { MaxCount: 99 }]]), bagCapacity: 10,
  });
  assert.equal(first.ok, true);

  const second = purchaseLimitedTimeGift({
    gameState: first.gameState, rows: [row], level: 10, templateId: 7,
    nowMs: now + 1000, itemTemplates: new Map([[1001, { MaxCount: 99 }]]), bagCapacity: 10,
  });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'daily-purchase-limit');
  assert.equal(first.gameState.balens, 75);
});

test('bag overflow uses the supplied item-mail path and invalid or external offers are rejected', () => {
  const row = { Id: 3, MinLevel: 1, MaxLevel: 80, ItemTime: 3600, DayTimes: 1, MaxTimes: 1,
    Price: 40, Item: '1001,2' };
  let mailed = 0;
  const mailedResult = purchaseLimitedTimeGift({
    account: { userId: 17 },
    gameState: { balens: 100, inventory: [{ id: 1, templateId: 2000, count: 1, bagType: 1, pos: 0 }] },
    rows: [row], level: 10, templateId: 3, nowMs: now,
    itemTemplates: new Map([[1001, { MaxCount: 99 }]]), bagCapacity: 1,
    createDeliveryMail: (account, reward) => {
      assert.equal(account.userId, 17);
      assert.deepEqual(reward, { itemId: 1001, count: 2 });
      mailed += 1;
      account.gameState.mailbox = [{ id: 9 }];
      return { ok: true, mail: { id: 9 } };
    },
  });
  assert.equal(mailedResult.ok, true);
  assert.equal(mailed, 1);
  assert.equal(mailedResult.gameState.balens, 60);

  assert.deepEqual(parseLimitedTimeGiftItems('1001,1|-1000,5'), []);
  const external = purchaseLimitedTimeGift({ rows: [row], level: 10, templateId: 3, type: 1 });
  assert.equal(external.reason, 'external-payment-unavailable');
});
