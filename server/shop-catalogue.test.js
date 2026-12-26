'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { nativeShopPurchase } = require('./game-shop');
const { farmShopPurchase, FARM_SHOP_AREAS } = require('./farm-shop');

const RELEASE_CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const MAX_CURRENCY = 0x7fffffff;

function loadTable(name) {
  const filename = fs.readdirSync(RELEASE_CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `release configuration table ${name} exists`);
  const data = JSON.parse(fs.readFileSync(path.join(RELEASE_CONFIG_DIR, filename), 'utf8'));
  assert.ok(Array.isArray(data[name]), `release configuration table ${name} has rows`);
  return data[name];
}

const shopRows = loadTable('t_s_shop');
const itemTemplates = new Map(loadTable('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const farmShopRows = shopRows.filter((row) => Number(row.ShopType) === 6
  && FARM_SHOP_AREAS.has(Number(row.Area)));

function purchaseAccount(row) {
  const lowerGrade = Math.max(1, Number(row.NeedGrades) || 0, Number(row.NeedMinGrade) || 0);
  const maxGrade = Number(row.NeedMaxGrade) || 0;
  assert.ok(!maxGrade || lowerGrade <= maxGrade,
    `shop ${row.Id} has satisfiable grade requirements`);
  const grade = maxGrade ? Math.min(lowerGrade, maxGrade) : lowerGrade;
  const costItemIds = new Set([
    Number(row.NeedItem),
    Number(row.MazeCoin) > 0 ? 208009 : 0,
    Number(row.ShopType) === 3 && Number(row.Honor) > 0 ? 208001 : 0,
  ]);
  const inventory = [...costItemIds]
    .filter((templateId) => templateId > 0)
    .map((templateId, pos) => ({
      id: pos + 1, templateId, count: MAX_CURRENCY, bagType: 1, objectId: 0, pos,
    }));

  return {
    userId: 1,
    grade,
    gameState: {
      vipGrade: Math.max(30, Number(row.NeedMinVip) || 0),
      geste: MAX_CURRENCY,
      honor: MAX_CURRENCY,
      balens: MAX_CURRENCY,
      point: MAX_CURRENCY,
      boundBalens: MAX_CURRENCY,
      giftToken: MAX_CURRENCY,
      gold: MAX_CURRENCY,
      consortiaOffer: MAX_CURRENCY,
      lordsScore: MAX_CURRENCY,
      consortiaCoin: MAX_CURRENCY,
      consortiaJianse: MAX_CURRENCY,
      guildMerit: MAX_CURRENCY,
      eternalCrystal: MAX_CURRENCY,
      consortiaPocket: MAX_CURRENCY,
      mineral: MAX_CURRENCY,
      mineScore: MAX_CURRENCY,
      tempGuard: MAX_CURRENCY,
      inventory,
    },
  };
}

test('every release shop offer resolves its template, price, requirements, and delivery route', () => {
  const seenIds = new Set();
  let completed = 0;

  for (const row of shopRows) {
    const goodId = Number(row.Id);
    const templateId = Number(row.ItemId);
    assert.ok(!seenIds.has(goodId), `shop offer ID ${goodId} is globally unique`);
    seenIds.add(goodId);
    assert.ok(itemTemplates.has(templateId), `shop offer ${goodId} has item template ${templateId}`);

    const account = purchaseAccount(row);
    const request = {
      buyInfo: { goodId, count: 1, receiveId: account.userId, type: 0, isDiscount: false },
      payType: 0,
    };
    const isFarmOffer = Number(row.ShopType) === 6 && FARM_SHOP_AREAS.has(Number(row.Area));
    const purchase = isFarmOffer
      ? farmShopPurchase(account, request, { shopRows: farmShopRows, itemTemplates })
      : nativeShopPurchase(account, request, {
        shopRows,
        itemTemplates,
        consortiaLevel: Math.max(100, Number(row.NeedConsortiaLevels) || 0),
        currencyBalances: { consortiaOffer: MAX_CURRENCY },
      });

    assert.equal(purchase.ok, true,
      `shop offer ${goodId} (type ${row.ShopType}) should complete: ${purchase.reason}`);
    completed += 1;
  }

  assert.equal(completed, shopRows.length);
  assert.equal(farmShopRows.length, shopRows.filter((row) => Number(row.ShopType) === 6).length,
    'every configured Farm Shop offer uses the Farm Shop route');
});
