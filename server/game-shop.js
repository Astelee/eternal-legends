'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { parseGameDate } = require('./honor-medal');

const MAX_PURCHASE_COUNT = 9999;
const MAX_CURRENCY = 0x7fffffff;
const MINUTE_MS = 60 * 1000;
const TIMED_INSIGNIA_SON_TYPES = new Set([1301, 1302]);
const MONEY_FIELDS = ['Point', 'GiftToken', 'Gold', 'Honor', 'ConsortiaOffer', 'LordsScore'];
const SCORE_CURRENCIES = new Map([
  // These ShopType values use Score as the price while the client reads the
  // balance from a dedicated PlayerMsg field.
  [17, { field: 'Score', stateKey: 'consortiaCoin' }],
  [18, { field: 'Score', stateKey: 'consortiaJianse' }],
  [20, { field: 'Score', stateKey: 'eternalCrystal' }],
  [1014, { field: 'Score', stateKey: 'consortiaPocket' }],
  [1025, { field: 'Score', stateKey: 'tempGuard' }],
]);
const MAZE_COIN_ITEM_ID = 208009;
const ARENA_INSIGNIA_ITEM_ID = 208001;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function dayKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function weekKey(now) {
  const date = new Date(now);
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const year = utc.getUTCFullYear();
  const firstDay = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((utc - firstDay) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function monthKey(now) {
  return new Date(now).toISOString().slice(0, 7);
}

function purchaseCounts(gameState = {}) {
  const source = gameState.shopPurchaseCounts && typeof gameState.shopPurchaseCounts === 'object'
    ? gameState.shopPurchaseCounts : {};
  return {
    daily: source.daily && typeof source.daily === 'object' ? source.daily : {},
    weekly: source.weekly && typeof source.weekly === 'object' ? source.weekly : {},
    monthly: source.monthly && typeof source.monthly === 'object' ? source.monthly : {},
  };
}

function shopPurchaseHistory(gameState = {}, shopRows = [], userId = 0, now = Date.now()) {
  const counts = purchaseCounts(gameState);
  const day = dayKey(now);
  const week = weekKey(now);
  const month = monthKey(now);
  const hasDataInfo = [];
  const weeklyDataInfo = [];
  const monthDataInfo = [];
  for (const row of shopRows) {
    const goodId = integer(row.Id);
    const vipLimit = integer(row[`Vipp${Math.max(0, Math.min(30, integer(gameState.vipGrade)) )}`], -1);
    const dailyCount = Math.max(0, integer(counts.daily[day] && counts.daily[day][goodId]));
    const weeklyCount = Math.max(0, integer(counts.weekly[week] && counts.weekly[week][goodId]));
    const monthlyCount = Math.max(0, integer(counts.monthly[month] && counts.monthly[month][goodId]));
    if (vipLimit >= 0) hasDataInfo.push({ userId: integer(userId), itemId: goodId, counts: dailyCount, buyDate: day });
    if (integer(row.WeeklyLimit, -1) >= 0) weeklyDataInfo.push({ userId: integer(userId), itemId: goodId, counts: weeklyCount, buyDate: week });
    if (integer(row.MonthLimit, -1) >= 0) monthDataInfo.push({ userId: integer(userId), itemId: goodId, counts: monthlyCount, buyDate: month });
  }
  return { hasDataInfo, weeklyDataInfo, monthDataInfo, refreshDate: new Date(now).toISOString().replace('T', ' ').slice(0, 19) };
}

function currencyFor(row, shopType, payType = 0) {
  const needItem = integer(row.NeedItem);
  const score = integer(row.Score);
  // The shipped exchange panels display NeedItem as the wallet item and Score
  // as its per-unit price. Consume that item stack on a completed purchase.
  if (needItem > 0 && score > 0) return { kind: 'item', itemId: needItem, unitPrice: score };

  // Arena Shop's PAY_BY_HONOR wallet is the Honor insignia item in the bag,
  // not the character's accumulated Honor (`geste`). The release client reads
  // this balance from item 208001 and refreshes it with the bag packet.
  const honor = integer(row.Honor);
  if (honor > 0 && integer(shopType) === 3) {
    return { kind: 'item', itemId: ARENA_INSIGNIA_ITEM_ID, unitPrice: honor, field: 'Honor' };
  }

  // The Crypt/Maze catalogue stores its price in MazeCoin, while the release
  // client keeps that currency as the regular bag item 208009.
  const mazeCoin = integer(row.MazeCoin);
  if (mazeCoin > 0 && integer(shopType) === 4) {
    return { kind: 'item', itemId: MAZE_COIN_ITEM_ID, unitPrice: mazeCoin, field: 'MazeCoin' };
  }

  const mineScore = integer(row.MineScore);
  if (mineScore > 0 && integer(shopType) === 11) {
    return { kind: 'currency', field: 'MineScore', stateKey: 'mineral', unitPrice: mineScore };
  }

  const specialCurrency = SCORE_CURRENCIES.get(integer(shopType));
  if (score > 0 && specialCurrency) {
    return { kind: 'currency', ...specialCurrency, unitPrice: score };
  }

  // The release BuyFrame lets the player toggle between regular Balens and
  // Bound Balens for rows whose displayed/default price is GiftToken-only.
  // Its ShopMsg encodes an unchecked "use bound first" box as payType=1.
  // Keep the catalog's GiftToken price as the unit price, but charge the paid
  // Balens wallet when that explicit selection is sent.
  if (integer(payType) === 1 && integer(row.Point) <= 0 && integer(row.GiftToken) > 0) {
    return { kind: 'currency', field: 'Point', stateKey: 'balens', unitPrice: integer(row.GiftToken) };
  }

  for (const field of MONEY_FIELDS) {
    const price = integer(row[field]);
    if (price > 0) {
      const stateKey = {
        Point: 'balens', GiftToken: 'boundBalens', Gold: 'gold', Honor: 'geste',
        ConsortiaOffer: 'consortiaOffer', LordsScore: 'lordsScore',
      }[field];
      return { kind: 'currency', field, stateKey, unitPrice: price };
    }
  }
  // Standard goods that have no explicit currency use the client's one-Balens
  // default. Keep this fallback limited to ShopType 1's normal catalogue.
  if (integer(shopType) === 1 && score === 0 && needItem === 0 && integer(row.Price) === 0) {
    return { kind: 'currency', field: 'Point', stateKey: 'balens', unitPrice: 1 };
  }
  return null;
}

function timedInsigniaDurationSeconds(template) {
  if (Number(template && template.MasterType) !== 1
    || !TIMED_INSIGNIA_SON_TYPES.has(Number(template && template.SonType))) return 0;
  const duration = integer(template && template.Property1);
  return duration > 0 ? duration : 0;
}

function formatGameDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function shopInsigniaEntry(entry, userId, templateId) {
  if (!entry || Number(entry.templateId) !== templateId) return false;
  return (Number(entry.bagType ?? 1) === 1 && Number(entry.objectId || 0) === 0)
    || (Number(entry.bagType) === 4 && Number(entry.objectId) === Number(userId)
      && Number(entry.pos) === 14);
}

function purchaseTimedInsignia(account, templateId, count, durationSeconds, now, {
  itemTemplates,
  bagCapacity,
  grantItem,
}) {
  const state = account.gameState || {};
  let inventory = Array.isArray(state.inventory) ? state.inventory.map((item) => ({ ...item })) : [];
  let matches = inventory.map((item, index) => ({ item, index }))
    .filter(({ item }) => shopInsigniaEntry(item, account.userId, templateId));
  const currentExpiry = Math.max(now, ...matches.map(({ item }) => {
    const validMinutes = Math.max(0, integer(item.validDate));
    const start = parseGameDate(item.beginDate);
    return validMinutes > 0 && start !== null ? start + validMinutes * MINUTE_MS : 0;
  }).filter((expiry) => expiry > now));
  const expiresAt = currentExpiry + durationSeconds * count * 1000;
  const beginDate = formatGameDate(now);
  const validDate = Math.ceil((expiresAt - now) / MINUTE_MS);

  if (!matches.length) {
    const granted = grantItem(account, { itemId: templateId, count: 1, isBind: false }, itemTemplates, bagCapacity);
    if (!granted.ok) return granted;
    inventory = Array.isArray(account.gameState && account.gameState.inventory)
      ? account.gameState.inventory.map((item) => ({ ...item })) : [];
    matches = inventory.map((item, index) => ({ item, index }))
      .filter(({ item }) => shopInsigniaEntry(item, account.userId, templateId));
  }

  const target = matches.find(({ item }) => Number(item.bagType) === 4)
    || matches.find(({ item }) => Number(item.bagType ?? 1) === 1);
  if (!target) return { ok: false, reason: 'shop-insignia-delivery-missing' };
  inventory[target.index] = { ...inventory[target.index], beginDate, validDate };
  account.gameState = { ...(account.gameState || {}), inventory };
  return {
    ok: true,
    reward: { itemId: templateId, count: 1 },
    insigniaDurationAddedSeconds: durationSeconds * count,
    insigniaValidUntil: formatGameDate(expiresAt),
  };
}

function nativeShopPurchase(account, request, {
  shopRows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  consortiaLevel = 0,
  currencyBalances = {},
  grantItem = grantCampaignDrop,
  createDeliveryMail = null,
} = {}) {
  const buyInfo = request && request.buyInfo || {};
  const goodId = integer(buyInfo.goodId, -1);
  const count = integer(buyInfo.count, -1);
  const receiveId = integer(buyInfo.receiveId, -1);
  const requestedType = integer(buyInfo.type, -1);
  if (!account || !account.userId || goodId <= 0 || count < 1 || count > MAX_PURCHASE_COUNT
    || ![0, 1].includes(integer(request && request.payType, -1)) || Boolean(buyInfo.isDiscount)) {
    return { ok: false, result: 5, reason: 'invalid-purchase-parameters', goodId, count };
  }
  if (receiveId !== integer(account.userId)) {
    return { ok: false, result: 2, reason: 'invalid-shop-recipient', goodId, count };
  }

  // The release client sends its active ShopController type here, and that
  // value is not consistently the row's ShopType (for example, the 1021
  // Twilight catalogue sends a different type). Catalogue Ids are unique, so
  // resolve the authoritative row by Id and price it from the row's type.
  const row = shopRows.find((entry) => integer(entry.Id, -1) === goodId);
  if (!row) return { ok: false, result: 3, reason: 'shop-item-not-found', goodId, count };
  const shopType = integer(row.ShopType, -1);
  const templateId = integer(row.ItemId, -1);
  const template = itemTemplates.get(templateId);
  // -910 is the release's inventory-backed Sylph Soul Crystal item. Its
  // template and bag handling are supported by grantCampaignDrop; other
  // non-positive catalogue rewards remain invalid.
  if ((templateId <= 0 && templateId !== -910) || !template) {
    return { ok: false, result: 8, reason: 'shop-item-template-missing', goodId, count };
  }

  const grade = Math.max(1, integer(account.grade, 1));
  const requiredGrade = Math.max(integer(row.NeedGrades), integer(row.NeedMinGrade));
  if (grade < requiredGrade || (integer(row.NeedMaxGrade) > 0 && grade > integer(row.NeedMaxGrade))) {
    return { ok: false, result: 23, reason: 'player-level-restriction', goodId, count, requiredGrade };
  }
  const state = account.gameState || {};
  if (Math.max(0, integer(state.vipGrade)) < integer(row.NeedMinVip)) {
    return { ok: false, result: 7, reason: 'vip-level-restriction', goodId, count };
  }
  if (integer(row.NeedGeste) > Math.max(0, integer(state.geste ?? state.honor))) {
    return { ok: false, result: 7, reason: 'honor-restriction', goodId, count };
  }
  const requiredConsortiaLevel = integer(row.NeedConsortiaLevels);
  if (requiredConsortiaLevel > Math.max(0, integer(consortiaLevel))) {
    return { ok: false, result: 7, reason: 'consortium-level-restriction', goodId, count };
  }
  // Price=1 is a mode marker on all configured Guard Exchange rows. Their
  // actual cost is NeedItem x Score (as shown by the client).
  const guardExchangePriceMarker = shopType === 39 && integer(row.Price) === 1;
  if (integer(row.ConsortiaPve) > 0 || (integer(row.Price) > 0 && !guardExchangePriceMarker)) {
    return { ok: false, result: 5, reason: 'unsupported-shop-price-component', goodId, count };
  }

  const cost = currencyFor(row, shopType, request.payType);
  if (!cost || !Number.isSafeInteger(cost.unitPrice) || cost.unitPrice <= 0) {
    return { ok: false, result: 5, reason: 'shop-currency-not-supported', goodId, count };
  }
  const totalCost = cost.unitPrice * count;
  if (!Number.isSafeInteger(totalCost) || totalCost > MAX_CURRENCY) {
    return { ok: false, result: 5, reason: 'invalid-shop-price', goodId, count };
  }

  const history = purchaseCounts(state);
  const day = dayKey(now);
  const week = weekKey(now);
  const month = monthKey(now);
  const daily = { ...(history.daily[day] || {}) };
  const weekly = { ...(history.weekly[week] || {}) };
  const monthly = { ...(history.monthly[month] || {}) };
  const priorDaily = Math.max(0, integer(daily[goodId]));
  const priorWeekly = Math.max(0, integer(weekly[goodId]));
  const priorMonthly = Math.max(0, integer(monthly[goodId]));
  const vipGrade = Math.max(0, Math.min(30, integer(state.vipGrade)));
  const dailyLimit = integer(row[`Vipp${vipGrade}`], -1);
  const weeklyLimit = integer(row.WeeklyLimit, -1);
  const monthlyLimit = integer(row.MonthLimit, -1);
  if ((dailyLimit >= 0 && priorDaily + count > dailyLimit)
    || (weeklyLimit >= 0 && priorWeekly + count > weeklyLimit)
    || (monthlyLimit >= 0 && priorMonthly + count > monthlyLimit)) {
    return { ok: false, result: 6, reason: 'shop-purchase-limit', goodId, count };
  }

  let paidWith = cost.kind === 'item' ? 'item' : cost.stateKey;
  const nextState = JSON.parse(JSON.stringify(state));
  if (cost.kind === 'item') {
    const inventory = Array.isArray(nextState.inventory) ? nextState.inventory.map((item) => ({ ...item })) : [];
    let remaining = totalCost;
    for (const item of inventory) {
      if (Number(item.bagType ?? 1) !== 1 || Number(item.objectId) !== 0
        || integer(item.templateId) !== cost.itemId) continue;
      const take = Math.min(remaining, Math.max(0, integer(item.count)));
      item.count = integer(item.count) - take;
      remaining -= take;
      if (remaining <= 0) break;
    }
    if (remaining > 0) return { ok: false, result: 4, reason: 'insufficient-cost-item', goodId, count };
    nextState.inventory = inventory.filter((item) => integer(item.count) > 0);
  } else {
    const legacyStateKey = {
      mineral: 'mineScore',
      consortiaJianse: 'guildMerit',
    }[cost.stateKey];
    const balance = Math.max(0, integer(currencyBalances[cost.stateKey]
      ?? nextState[cost.stateKey]
      ?? (legacyStateKey ? nextState[legacyStateKey] : undefined)
      ?? (cost.stateKey === 'balens' ? nextState.point
        : cost.stateKey === 'boundBalens' ? nextState.giftToken : 0)));
    if (cost.stateKey === 'balens' && integer(request.payType) === 0) {
      const boundKey = nextState.boundBalens == null && nextState.giftToken != null ? 'giftToken' : 'boundBalens';
      const paidKey = nextState.balens == null && nextState.point != null ? 'point' : 'balens';
      const boundBalance = Math.max(0, integer(nextState.boundBalens ?? nextState.giftToken));
      const boundCost = Math.min(boundBalance, totalCost);
      const paidCost = totalCost - boundCost;
      const paidBalance = Math.max(0, integer(nextState.balens ?? nextState.point));
      if (paidBalance < paidCost) return { ok: false, result: 4, reason: 'insufficient-balens', goodId, count };
      nextState[boundKey] = boundBalance - boundCost;
      nextState[paidKey] = paidBalance - paidCost;
      paidWith = boundCost && paidCost ? 'bound-and-paid-balens' : boundCost ? 'bound-balens' : 'balens';
    } else {
      if (balance < totalCost) return { ok: false, result: 4, reason: `insufficient-${cost.stateKey}`, goodId, count };
      const key = cost.stateKey === 'balens' && nextState.balens == null && nextState.point != null ? 'point'
        : cost.stateKey === 'boundBalens' && nextState.boundBalens == null && nextState.giftToken != null ? 'giftToken'
          : cost.stateKey;
      nextState[key] = balance - totalCost;
    }
  }

  const working = { ...account, gameState: nextState };
  const insigniaDurationSeconds = timedInsigniaDurationSeconds(template);
  const granted = insigniaDurationSeconds > 0
    ? purchaseTimedInsignia(working, templateId, count, insigniaDurationSeconds, now, {
      itemTemplates, bagCapacity, grantItem,
    })
    : grantItem(working, { itemId: templateId, count, isBind: false }, itemTemplates, bagCapacity);
  let mail = null;
  let itemDelivery = 'bag';
  let resultCode = 1;
  if (!granted.ok && granted.reason === 'bag-full' && typeof createDeliveryMail === 'function') {
    const mailed = createDeliveryMail(working, {
      itemId: templateId,
      count: insigniaDurationSeconds > 0 ? 1 : count,
      isBind: false,
      ...(insigniaDurationSeconds > 0 ? {
        beginDate: formatGameDate(now),
        validDate: Math.ceil(insigniaDurationSeconds * count * 1000 / MINUTE_MS),
      } : {}),
    }, template, now);
    if (mailed && mailed.ok) {
      mail = mailed.mail;
      itemDelivery = 'mail';
      resultCode = 12;
    } else return { ok: false, result: 5, reason: mailed && mailed.reason || 'shop-mail-delivery-failed', goodId, count };
  } else if (!granted.ok) return { ok: false, result: 5, reason: granted.reason || 'shop-item-delivery-failed', goodId, count };

  const nextHistory = { ...history };
  if (dailyLimit >= 0) daily[goodId] = priorDaily + count;
  if (weeklyLimit >= 0) weekly[goodId] = priorWeekly + count;
  if (monthlyLimit >= 0) monthly[goodId] = priorMonthly + count;
  if (dailyLimit >= 0) nextHistory.daily = { ...history.daily, [day]: daily };
  if (weeklyLimit >= 0) nextHistory.weekly = { ...history.weekly, [week]: weekly };
  if (monthlyLimit >= 0) nextHistory.monthly = { ...history.monthly, [month]: monthly };
  working.gameState.shopPurchaseCounts = nextHistory;

  return {
    ok: true,
    result: resultCode,
    reason: resultCode === 12 ? 'purchased-and-mailed' : 'purchased',
    goodId,
    shopType,
    requestedType,
    itemId: templateId,
    count,
    totalCost,
    paidWith,
    insigniaDurationAddedSeconds: granted.insigniaDurationAddedSeconds || 0,
    insigniaValidUntil: granted.insigniaValidUntil || '',
    itemDelivery,
    mail,
    gameState: working.gameState,
  };
}

module.exports = { nativeShopPurchase, shopPurchaseHistory };
