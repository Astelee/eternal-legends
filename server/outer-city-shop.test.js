'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  SECRET_STONE_ITEM_ID,
  SHOP_SCORE_PER_REFRESH,
  DEFAULT_MAX_DAILY_REFRESHES,
  MAX_LUCKY_PLAYER_ENTRIES,
  todayString,
  normalizeShopState,
  shopOffers,
  outerCityShopInfoPayload,
  tryBuyOuterCityShopItem,
  tryRefreshOuterCityShop,
  luckyPlayerEntryText,
} = require('./outer-city-shop');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');

function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `bundled ${name} table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const shopRows = loadTable('t_s_outcityshop');
const itemTemplates = new Map(loadTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

function shopAccount(overrides = {}) {
  return {
    userId: 23,
    grade: 160,
    job: 2,
    gameState: {
      balens: 10_000,
      boundBalens: 5_000,
      inventory: [],
      ...(overrides.gameState || {}),
    },
    ...(overrides.account || {}),
  };
}

test('the daily random offers are deterministic and match the historical daily seed', () => {
  const account = shopAccount();
  const state = normalizeShopState(account, '2026-12-28');
  const first = shopOffers(account, shopRows, itemTemplates, state);
  const second = shopOffers(account, shopRows, itemTemplates, state);
  assert.equal(first.length, 6, 'six offers a day');
  assert.deepEqual(first, second, 'same account and day rolls the same offers');
  assert.ok(first.every((offer) => Number(offer.mapshopitemid) > 0));
  assert.ok(first.every((offer) => offer.isbuy === false));
  assert.deepEqual(first.map((offer) => offer.index), [0, 1, 2, 3, 4, 5]);
  // A refresh changes the seed, so the roll changes.
  const refreshed = shopOffers(account, shopRows, itemTemplates, { ...state, refreshCount: 1 });
  assert.notDeepEqual(
    refreshed.map((offer) => offer.mapshopitemid),
    first.map((offer) => offer.mapshopitemid),
    'a refresh re-rolls the offers',
  );
});

test('buying a random offer spends Balens, delivers the item, and blocks a second purchase', () => {
  const account = shopAccount();
  const state = normalizeShopState(account, todayString());
  const offers = shopOffers(account, shopRows, itemTemplates, state);
  const row = shopRows.find((candidate) => Number(candidate.MapShopId) === Number(offers[0].mapshopitemid));
  const cost = Math.floor(Number(row.Point) || 0);
  assert.ok(cost > 0 && cost <= 10_000, 'the first offer is affordable here');
  const result = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: 0, payType: 1, count: 1 }, shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.mapShopId, Number(offers[0].mapshopitemid));
  assert.equal(result.templateId, Number(row.ItemId));
  assert.equal(result.count, Math.max(1, Math.floor(Number(row.Count) || 1)));
  assert.equal(result.balensSpent, cost, 'unbound Balens pay for payType 1');
  assert.equal(account.gameState.balens, 10_000 - cost);
  assert.equal(account.gameState.boundBalens, 5_000);
  const bagged = account.gameState.inventory
    .find((entry) => Number(entry.templateId) === Number(row.ItemId));
  assert.ok(bagged, 'the purchased item lands in the bag');
  assert.equal(bagged.count, result.count);
  // The offer is now marked bought, so a second purchase is rejected.
  const again = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: 0, payType: 1, count: 1 }, shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'outer-city-shop-already-bought');
  assert.equal(account.gameState.balens, 10_000 - cost, 'the rejected repurchase spends nothing');
  const payload = outerCityShopInfoPayload(account, shopRows, itemTemplates, todayString());
  assert.equal(payload.items[0].isbuy, true, 'the bought offer shows as bought in the shop');
  assert.equal(payload.freshCount, 0);
});

test('buying with insufficient Balens is rejected without changing anything', () => {
  const account = shopAccount({ gameState: { balens: 10, boundBalens: 0 } });
  const state = normalizeShopState(account, '2026-12-28');
  const offers = shopOffers(account, shopRows, itemTemplates, state);
  const row = shopRows.find((candidate) => Number(candidate.MapShopId) === Number(offers[0].mapshopitemid));
  assert.ok(Math.floor(Number(row.Point) || 0) > 10, 'the first offer costs more than the balance');
  const result = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: 0, payType: 1, count: 1 }, shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-balens');
  assert.equal(account.gameState.balens, 10);
  assert.deepEqual(account.gameState.inventory, []);
});

test('a bound-Balens purchase spends bound Balens first', () => {
  const account = shopAccount();
  const state = normalizeShopState(account, todayString());
  const offers = shopOffers(account, shopRows, itemTemplates, state);
  const row = shopRows.find((candidate) => Number(candidate.MapShopId) === Number(offers[0].mapshopitemid));
  const cost = Math.floor(Number(row.Point) || 0);
  const result = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: 0, payType: 2, count: 1 }, shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.boundBalensSpent, Math.min(5_000, cost));
  assert.equal(result.balensSpent, Math.max(0, cost - 5_000));
});

test('refreshing spends the refresh cost, re-rolls the offers, and clears bought offers', () => {
  const account = shopAccount();
  const state = normalizeShopState(account, todayString());
  const before = shopOffers(account, shopRows, itemTemplates, state);
  const bought = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: 0, payType: 1, count: 1 }, shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(bought.ok, true);
  const row = shopRows.find((candidate) => Number(candidate.MapShopId) === Number(before[0].mapshopitemid));
  const balensAfterBuy = 10_000 - Math.floor(Number(row.Point) || 0);
  const refreshed = tryRefreshOuterCityShop(account, { payType: 1 }, { refreshCost: 75 });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.refreshCount, 1);
  assert.equal(refreshed.balensSpent, 75);
  assert.equal(account.gameState.balens, balensAfterBuy - 75);
  const after = shopOffers(account, shopRows, itemTemplates,
    normalizeShopState(account, todayString()));
  assert.notDeepEqual(
    after.map((offer) => offer.mapshopitemid),
    before.map((offer) => offer.mapshopitemid),
    'the refreshed shop shows different offers',
  );
  assert.ok(after.every((offer) => offer.isbuy === false), 'a refresh clears the bought marks');
  const payload = outerCityShopInfoPayload(account, shopRows, itemTemplates, todayString());
  assert.equal(payload.freshCount, 1);
});

test('refreshing with insufficient Balens is rejected without re-rolling', () => {
  const account = shopAccount({ gameState: { balens: 10, boundBalens: 0 } });
  const result = tryRefreshOuterCityShop(account, { payType: 1 }, { refreshCost: 75 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-balens');
  assert.equal(account.gameState.balens, 10);
  assert.equal(account.gameState.outerCityShop, undefined, 'no shop state is written on rejection');
});

test('exchange purchases spend Secret Stones and enforce the weekly limit', () => {
  const exchangeRow = shopRows.find((row) => Number(row.Type) === 1
    && Number(row.SecretStone) > 0 && Number(row.WeeklyLimit) === 5
    && itemTemplates.has(Number(row.ItemId)));
  assert.ok(exchangeRow, 'an exchange row with a weekly limit of 5 exists');
  const account = shopAccount({
    gameState: {
      balens: 10_000,
      boundBalens: 5_000,
      inventory: [{ id: 1, templateId: SECRET_STONE_ITEM_ID, count: 100, bagType: 1, pos: 0 }],
    },
  });
  const stoneCost = Math.floor(Number(exchangeRow.SecretStone) || 0);
  const result = tryBuyOuterCityShopItem(account,
    { para1: 1, para2: Number(exchangeRow.MapShopId), payType: 1, count: 3 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.secretStonesSpent, stoneCost * 3);
  assert.equal(result.count, Math.max(1, Math.floor(Number(exchangeRow.Count) || 1)) * 3);
  const stones = account.gameState.inventory
    .find((entry) => Number(entry.templateId) === SECRET_STONE_ITEM_ID);
  assert.equal(stones.count, 100 - stoneCost * 3);
  assert.equal(account.gameState.balens, 10_000, 'an exchange purchase spends no Balens');
  // Buying 3 more would exceed the weekly limit of 5 (3 + 3 > 5).
  const over = tryBuyOuterCityShopItem(account,
    { para1: 1, para2: Number(exchangeRow.MapShopId), payType: 1, count: 3 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'outer-city-shop-weekly-limit');
  const payload = outerCityShopInfoPayload(account, shopRows, itemTemplates, '2026-12-28');
  assert.deepEqual(payload.weeklyLimitItems, [
    { mapshopitemid: Number(exchangeRow.MapShopId), count: 3 },
  ]);
});

test('exchange purchases without Secret Stones are rejected', () => {
  const exchangeRow = shopRows.find((row) => Number(row.Type) === 1
    && Number(row.SecretStone) > 0 && itemTemplates.has(Number(row.ItemId)));
  assert.ok(exchangeRow, 'an exchange row exists');
  const account = shopAccount();
  const result = tryBuyOuterCityShopItem(account,
    { para1: 1, para2: Number(exchangeRow.MapShopId), payType: 1, count: 1 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-secret-stone');
});

test('refreshing grants shop Score points and reports the new balance', () => {
  const account = shopAccount();
  const refreshed = tryRefreshOuterCityShop(account, { payType: 1 }, { refreshCost: 75 });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.scoreGranted, SHOP_SCORE_PER_REFRESH);
  assert.equal(refreshed.score, SHOP_SCORE_PER_REFRESH);
  assert.equal(account.gameState.outerCityShopScore, SHOP_SCORE_PER_REFRESH);
  const payload = outerCityShopInfoPayload(account, shopRows, itemTemplates, '2026-12-28');
  assert.equal(payload.score, SHOP_SCORE_PER_REFRESH);
  // A second refresh stacks the points.
  const again = tryRefreshOuterCityShop(account, { payType: 1 }, { refreshCost: 75 });
  assert.equal(again.ok, true);
  assert.equal(again.score, SHOP_SCORE_PER_REFRESH * 2);
  assert.equal(account.gameState.outerCityShopScore, SHOP_SCORE_PER_REFRESH * 2);
});

test('the daily refresh limit (ShopFresh_DayCount = 10) is enforced and never goes negative', () => {
  assert.equal(DEFAULT_MAX_DAILY_REFRESHES, 10, 'the official daily limit is 10');
  const account = shopAccount();
  const max = DEFAULT_MAX_DAILY_REFRESHES;
  let last = null;
  for (let n = 0; n < max; n += 1) {
    last = tryRefreshOuterCityShop(account, { payType: 1 },
      { refreshCost: 75, maxRefreshCount: max });
    assert.equal(last.ok, true, `refresh ${n + 1} of ${max} is allowed`);
    assert.equal(last.refreshCount, n + 1);
  }
  // The 11th refresh is rejected without spending Balens.
  const balensBefore = account.gameState.balens;
  const denied = tryRefreshOuterCityShop(account, { payType: 1 },
    { refreshCost: 75, maxRefreshCount: max });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'outer-city-shop-refresh-limit');
  assert.equal(denied.required, max);
  assert.equal(account.gameState.balens, balensBefore, 'the rejected refresh spends nothing');
  const payload = outerCityShopInfoPayload(account, shopRows, itemTemplates, todayString());
  assert.equal(payload.freshCount, max, 'the count caps at 10, so the client button shows (0), never (-4)');
  // The limit resets on a new day.
  const nextDay = tryRefreshOuterCityShop(account, { payType: 1 },
    { refreshCost: 75, maxRefreshCount: max });
  assert.equal(nextDay.ok, false, 'same-day state still blocks');
  account.gameState.outerCityShop.date = '2026-12-27';
  const fresh = tryRefreshOuterCityShop(account, { payType: 1 },
    { refreshCost: 75, maxRefreshCount: max });
  assert.equal(fresh.ok, true, 'a new day resets the count');
  assert.equal(fresh.refreshCount, 1);
});

test('buying a rare offer reports isRare and the pt-BR item name for the lucky list', () => {
  // Rare offers are only ~5.7% of the roll weight, so sweep userIds for a
  // first roll that contains one instead of depending on a lucky seed.
  let account = null;
  let rareIndex = -1;
  let rareRow = null;
  for (let userId = 1; userId <= 100 && rareIndex < 0; userId += 1) {
    const candidate = shopAccount({ account: { userId } });
    const offers = shopOffers(candidate, shopRows, itemTemplates,
      normalizeShopState(candidate, todayString()));
    for (let i = 0; i < offers.length; i += 1) {
      const row = shopRows.find((candidateRow) => Number(candidateRow.MapShopId)
        === Number(offers[i].mapshopitemid));
      if (row && Number(row.IsDrop) === 1) {
        account = candidate;
        rareIndex = i;
        rareRow = row;
        break;
      }
    }
  }
  assert.ok(rareRow, 'a rare offer appears in some first roll');
  const result = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: rareIndex, payType: 1, count: 1 }, shopRows, itemTemplates,
    { playerBagCapacity: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.isRare, true);
  const template = itemTemplates.get(Number(rareRow.ItemId));
  assert.equal(result.itemName, String(template.TemplateName_pt || ''));
  assert.ok(result.itemName.length > 0, 'the lucky entry has a pt-BR item name');
  const entry = luckyPlayerEntryText('Dex', result.itemName, result.count);
  assert.ok(entry.startsWith('Dex obteve '), 'the entry names the player and the item');
  assert.ok(entry.includes(result.itemName));
  // A non-rare offer in the same roll is not flagged.
  const offers = shopOffers(account, shopRows, itemTemplates,
    normalizeShopState(account, todayString()));
  const plainIndex = offers.findIndex((offer) => {
    const row = shopRows.find((candidateRow) => Number(candidateRow.MapShopId)
      === Number(offer.mapshopitemid));
    return row && Number(row.IsDrop) !== 1;
  });
  assert.ok(plainIndex >= 0, 'the roll also has a non-rare offer');
  const plain = tryBuyOuterCityShopItem(account,
    { para1: 2, para2: plainIndex, payType: 1, count: 1 }, shopRows, itemTemplates,
    { playerBagCapacity: 500 });
  assert.equal(plain.ok, true);
  assert.equal(plain.isRare, false);
});

test('luckyPlayerEntryText formats the list line and rejects blanks', () => {
  assert.equal(
    luckyPlayerEntryText('Dex', 'Pedra de Refinamento EX', 5),
    'Dex obteve Pedra de Refinamento EX ×5',
  );
  assert.equal(luckyPlayerEntryText('', 'Pedra de Refinamento EX', 5), '');
  assert.equal(luckyPlayerEntryText('Dex', '', 5), '');
  assert.equal(luckyPlayerEntryText('Dex', 'Mahra', 0), 'Dex obteve Mahra ×1');
  assert.equal(MAX_LUCKY_PLAYER_ENTRIES, 20);
});

test('a Score exchange purchase spends points, delivers the item, and enforces the weekly limit', () => {
  const scoreRow = shopRows.find((row) => Number(row.Type) === 1
    && Number(row.Score) > 0 && Number(row.SecretStone) === 0
    && Number(row.WeeklyLimit) === 10 && itemTemplates.has(Number(row.ItemId)));
  assert.ok(scoreRow, 'a Score exchange row with a weekly limit of 10 exists');
  const scoreCost = Math.floor(Number(scoreRow.Score) || 0);
  assert.ok(scoreCost > 0, 'the Score row has a price');
  const account = shopAccount({ gameState: { outerCityShopScore: scoreCost * 2 } });
  const result = tryBuyOuterCityShopItem(account,
    { para1: 1, para2: Number(scoreRow.MapShopId), payType: 1, count: 1 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.scoreSpent, scoreCost);
  assert.equal(result.secretStonesSpent, 0);
  assert.equal(result.balensSpent, 0);
  assert.equal(result.score, scoreCost, 'one item leaves exactly one item worth of points');
  assert.equal(account.gameState.outerCityShopScore, scoreCost);
  const bagged = account.gameState.inventory
    .find((entry) => Number(entry.templateId) === Number(scoreRow.ItemId));
  assert.ok(bagged, 'the exchanged item lands in the bag');
  // Buying past the weekly limit is rejected even with points left.
  const over = tryBuyOuterCityShopItem(account,
    { para1: 1, para2: Number(scoreRow.MapShopId), payType: 1, count: 10 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(over.ok, false);
  assert.equal(over.reason, 'outer-city-shop-weekly-limit');
  assert.equal(account.gameState.outerCityShopScore, scoreCost, 'the rejected buy spends no points');
});

test('a Score exchange without enough points is rejected and a Score row is never free', () => {
  const scoreRow = shopRows.find((row) => Number(row.Type) === 1
    && Number(row.Score) > 0 && Number(row.SecretStone) === 0
    && itemTemplates.has(Number(row.ItemId)));
  assert.ok(scoreRow, 'a Score exchange row exists');
  const scoreCost = Math.floor(Number(scoreRow.Score) || 0);
  // With zero points the row must be rejected, not given away for free.
  const broke = shopAccount({ gameState: { outerCityShopScore: 0 } });
  const free = tryBuyOuterCityShopItem(broke,
    { para1: 1, para2: Number(scoreRow.MapShopId), payType: 1, count: 1 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(free.ok, false);
  assert.equal(free.reason, 'insufficient-shop-score');
  assert.equal(free.required, scoreCost);
  assert.deepEqual(broke.gameState.inventory, []);
  // One point short is still rejected.
  const short = shopAccount({ gameState: { outerCityShopScore: scoreCost - 1 } });
  const denied = tryBuyOuterCityShopItem(short,
    { para1: 1, para2: Number(scoreRow.MapShopId), payType: 1, count: 1 },
    shopRows, itemTemplates, { playerBagCapacity: 500 });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'insufficient-shop-score');
  assert.equal(short.gameState.outerCityShopScore, scoreCost - 1);
});
