'use strict';

const crypto = require('node:crypto');
const { addInventoryTemplateItems } = require('./sylphs');

// Outer City Mystery Shop (Loja Misteriosa).
//
// The shop shows six daily random offers (Type 2 rows, paid in Balens) and an
// exchange list (Type 1 rows, paid with the Secret Stone item 2131057).
// Buying and refreshing were previously rejected outright
// ('purchase-and-refresh-settlement-not-configured'); this module settles them.
//
// Client wire format (C_MAPSHOPINFO, code 9528, MapShopquestMsg):
//   op 1: info. op 2: buy. op 3: refresh.
//   buy: para1 is the row Type (1 exchange, 2 random), para2 is the offer
//   index (random) or the MapShopId (exchange), payType 1 is unbound Balens
//   and payType 2 is bound Balens, count is the exchange quantity.
//   refresh: para1 is the payType.
// The ShopFreshReqMsg shape on the same wire id is the same refresh.

const SECRET_STONE_ITEM_ID = 2131057;
const RANDOM_SHOP_TYPE = 2;
const EXCHANGE_SHOP_TYPE = 1;
const MAX_RANDOM_OFFERS = 6;

// Score points granted per Mystery Shop refresh. The client defaults the
// MapShopPoint config to 10 when it is absent, but the release Score
// exchange offers cost 15-3000 points (median 300), so 10 per refresh
// would take 30 refreshes for one median item. 100 per refresh lets three
// refreshes (225 Balens) afford a median 300-point offer, while the
// 3000-point offers still take 30 refreshes, a real grind. The balance is
// the `score` field of the shop info payload (gameState.outerCityShopScore).
const SHOP_SCORE_PER_REFRESH = 100;

// Official daily paid-refresh limit (t_s_config ShopFresh_DayCount = 10,
// "【神秘商店】每日刷新次数上限"). The client shows (limit - freshCount)
// on the refresh button, so the server must enforce it: without the check
// the count grows past 10 and the button goes negative (Diego's report,
// 2027-01-02: "Atualizar Agora (-4)").
const DEFAULT_MAX_DAILY_REFRESHES = 10;

// How many recent lucky-player entries the realm keeps for the shop's
// "Jogador Sortudo" list (opcode 294, BottlePassMsg).
const MAX_LUCKY_PLAYER_ENTRIES = 20;

// One line of the "Jogador Sortudo" list: who bought which rare item.
// The client renders the string verbatim as a channel-103 chat line.
function luckyPlayerEntryText(nickName, itemName, count) {
  const name = String(nickName || '').trim();
  const item = String(itemName || '').trim();
  const qty = Math.max(1, Math.floor(Number(count) || 1));
  if (!name || !item) return '';
  return `${name} obteve ${item} ×${qty}`;
}

function todayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function weekString(date = new Date()) {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const firstDay = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDay + 3);
  const week = 1 + Math.round((target - firstThursday) / (7 * 24 * 60 * 60 * 1000));
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function normalizeShopState(account, today = todayString()) {
  const gameState = (account && account.gameState) || {};
  const stored = gameState.outerCityShop && typeof gameState.outerCityShop === 'object'
    ? gameState.outerCityShop : {};
  const week = weekString();
  const state = {
    date: typeof stored.date === 'string' && stored.date ? stored.date : today,
    refreshCount: Math.max(0, Math.floor(Number(stored.refreshCount) || 0)),
    bought: stored.bought && typeof stored.bought === 'object' ? { ...stored.bought } : {},
    weekly: stored.weekly && typeof stored.weekly === 'object' ? { ...stored.weekly } : {},
  };
  if (state.date !== today) {
    state.date = today;
    state.refreshCount = 0;
    state.bought = {};
  }
  if (state.weekly.week !== week) {
    state.weekly = { week, bought: {} };
  } else if (!state.weekly.bought || typeof state.weekly.bought !== 'object') {
    state.weekly.bought = {};
  }
  return state;
}

function eligibleRandomRows(rows, grade, job, itemTemplates) {
  return (Array.isArray(rows) ? rows : []).filter((row) => Number(row.Type) === RANDOM_SHOP_TYPE
    && Number(row.MinLevel || 0) <= grade
    && (!Number(row.MaxLevel) || Number(row.MaxLevel) >= grade)
    && (!Number(row.NeedJob) || Number(row.NeedJob) === job)
    && itemTemplates.has(Number(row.ItemId))
    && Number(row.Random) > 0);
}

function seededRandom(seedText) {
  let randomState = crypto.createHash('sha256').update(seedText).digest().readUInt32LE(0) || 1;
  randomState >>>= 0;
  return () => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 0x100000000;
  };
}

// The daily roll. The seed for refreshCount 0 is the historical daily seed,
// so a player who never refreshed keeps the same offers as before.
function shopOffers(account, rows, itemTemplates, state) {
  const grade = Math.max(1, Math.floor(Number(account && account.grade) || 1));
  const job = Math.max(0, Math.floor(Number(account && account.job) || 0));
  const eligible = eligibleRandomRows(rows, grade, job, itemTemplates);
  const random = seededRandom(
    `outer-city-shop:${Number(account && account.userId) || 0}:${state.date}:${state.refreshCount}`,
  );
  const remaining = [...eligible];
  const offers = [];
  while (remaining.length && offers.length < MAX_RANDOM_OFFERS) {
    const totalWeight = remaining.reduce((total, row) => total + Math.max(1, Number(row.Random) || 1), 0);
    let roll = random() * totalWeight;
    let selectedIndex = remaining.length - 1;
    for (let index = 0; index < remaining.length; index += 1) {
      roll -= Math.max(1, Number(remaining[index].Random) || 1);
      if (roll < 0) {
        selectedIndex = index;
        break;
      }
    }
    const [row] = remaining.splice(selectedIndex, 1);
    const mapShopId = Number(row.MapShopId) || 0;
    offers.push({
      mapshopitemid: mapShopId,
      mapshopcostid: 0,
      isbuy: Boolean(state.bought && state.bought[mapShopId]),
      index: offers.length,
      count: Math.max(1, Math.floor(Number(row.Count) || 1)),
    });
  }
  return offers;
}

function outerCityShopInfoPayload(account, rows, itemTemplates, today = todayString()) {
  const gameState = (account && account.gameState) || {};
  const state = normalizeShopState(account, today);
  const offers = shopOffers(account, rows, itemTemplates, state);
  const weeklyBought = state.weekly.bought || {};
  return {
    userId: Number(account && account.userId) || 0,
    freshTime: `${state.date} 00:00:00`,
    bless: 0,
    freshCount: state.refreshCount,
    items: offers,
    weeklyLimitItems: Object.entries(weeklyBought)
      .filter(([, count]) => Number(count) > 0)
      .map(([mapShopId, count]) => ({
        mapshopitemid: Number(mapShopId) || 0,
        count: Math.floor(Number(count) || 0),
      }))
      .sort((left, right) => left.mapshopitemid - right.mapshopitemid),
    score: Math.max(0, Math.floor(Number(gameState.outerCityShopScore) || 0)),
  };
}

function deductShopBalens(gameState, cost, payType) {
  const amount = Math.max(0, Math.floor(Number(cost) || 0));
  if (!amount) return { ok: true, balensSpent: 0, boundBalensSpent: 0 };
  const bound = Math.max(0, Math.floor(Number(gameState.boundBalens ?? gameState.giftToken) || 0));
  const regular = Math.max(0, Math.floor(Number(gameState.balens ?? gameState.point) || 0));
  if (bound + regular < amount) return { ok: false, reason: 'insufficient-balens' };
  // payType 2 (use bound) spends bound first; otherwise unbound first.
  const preferBound = Number(payType) === 2;
  const first = preferBound ? bound : regular;
  const firstSpent = Math.min(first, amount);
  const secondSpent = amount - firstSpent;
  const next = { ...gameState };
  if (preferBound) {
    next.boundBalens = bound - firstSpent;
    if (next.giftToken !== undefined) next.giftToken = bound - firstSpent;
    next.balens = regular - secondSpent;
    if (next.point !== undefined) next.point = regular - secondSpent;
  } else {
    next.balens = regular - firstSpent;
    if (next.point !== undefined) next.point = regular - firstSpent;
    next.boundBalens = bound - secondSpent;
    if (next.giftToken !== undefined) next.giftToken = bound - secondSpent;
  }
  return {
    ok: true,
    gameState: next,
    balensSpent: preferBound ? secondSpent : firstSpent,
    boundBalensSpent: preferBound ? firstSpent : secondSpent,
  };
}

function consumeInventoryItem(inventory, templateId, count) {
  const amount = Math.max(0, Math.floor(Number(count) || 0));
  if (!amount) return (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  let remaining = amount;
  for (const entry of next) {
    if (remaining <= 0) break;
    if (Number(entry.templateId) !== Number(templateId)
      || Number(entry.bagType ?? 1) !== 1 || Number(entry.objectId ?? 0) !== 0) continue;
    const take = Math.min(remaining, Math.max(0, Math.floor(Number(entry.count) || 0)));
    entry.count = Math.max(0, Math.floor(Number(entry.count) || 0)) - take;
    remaining -= take;
  }
  if (remaining > 0) return null;
  return next.filter((entry) => Math.floor(Number(entry.count) || 0) > 0);
}

function tryBuyOuterCityShopItem(account, request, rows, itemTemplates, options = {}) {
  const gameState = (account && account.gameState) || {};
  const today = todayString();
  const state = normalizeShopState(account, today);
  const type = Math.floor(Number(request && request.para1) || 0);
  const payType = Math.floor(Number(request && request.payType) || 1);
  const grade = Math.max(1, Math.floor(Number(account && account.grade) || 1));
  const job = Math.max(0, Math.floor(Number(account && account.job) || 0));

  let row = null;
  let quantity = 1;
  if (type === RANDOM_SHOP_TYPE) {
    const offers = shopOffers(account, rows, itemTemplates, state);
    const index = Math.floor(Number(request && request.para2));
    const offer = offers[index];
    if (!offer) return { ok: false, reason: 'outer-city-shop-offer-not-found' };
    if (offer.isbuy) return { ok: false, reason: 'outer-city-shop-already-bought' };
    row = (Array.isArray(rows) ? rows : [])
      .find((candidate) => Number(candidate.MapShopId) === Number(offer.mapshopitemid));
    quantity = 1;
  } else if (type === EXCHANGE_SHOP_TYPE) {
    const mapShopId = Math.floor(Number(request && request.para2) || 0);
    row = (Array.isArray(rows) ? rows : [])
      .find((candidate) => Number(candidate.MapShopId) === mapShopId
        && Number(candidate.Type) === EXCHANGE_SHOP_TYPE);
    if (!row) return { ok: false, reason: 'outer-city-shop-offer-not-found' };
    quantity = Math.max(1, Math.floor(Number(request && request.count) || 1));
  } else {
    return { ok: false, reason: 'outer-city-shop-unknown-type' };
  }
  if (!row || !itemTemplates.has(Number(row.ItemId))) {
    return { ok: false, reason: 'outer-city-shop-offer-not-found' };
  }
  if (Number(row.MinLevel || 0) > grade
    || (Number(row.MaxLevel) && Number(row.MaxLevel) < grade)
    || (Number(row.NeedJob) && Number(row.NeedJob) !== job)) {
    return { ok: false, reason: 'outer-city-shop-not-eligible' };
  }

  const itemCount = Math.max(1, Math.floor(Number(row.Count) || 1)) * quantity;
  let nextGameState = { ...gameState };
  let balensSpent = 0;
  let boundBalensSpent = 0;
  let secretStonesSpent = 0;
  let scoreSpent = 0;
  if (type === RANDOM_SHOP_TYPE) {
    const cost = Math.max(0, Math.floor(Number(row.Point) || 0));
    const payment = deductShopBalens(nextGameState, cost, payType);
    if (!payment.ok) return { ok: false, reason: 'insufficient-balens', required: cost };
    nextGameState = payment.gameState;
    balensSpent = payment.balensSpent;
    boundBalensSpent = payment.boundBalensSpent;
  } else {
    const stoneCost = Math.max(0, Math.floor(Number(row.SecretStone) || 0)) * quantity;
    const scoreCost = Math.max(0, Math.floor(Number(row.Score) || 0)) * quantity;
    // An exchange offer costs Secret Stones OR Score points, never both
    // and never neither. A row with no price at all is rejected, never free:
    // the 50 Score rows used to fall through with a zero stone cost.
    if (stoneCost <= 0 && scoreCost <= 0) {
      return { ok: false, reason: 'outer-city-shop-offer-not-found' };
    }
    const weeklyLimit = Number(row.WeeklyLimit);
    const boughtThisWeek = Math.max(0, Math.floor(
      Number((state.weekly.bought || {})[Number(row.MapShopId)]) || 0));
    if (Number.isFinite(weeklyLimit) && weeklyLimit >= 0 && boughtThisWeek + quantity > weeklyLimit) {
      return { ok: false, reason: 'outer-city-shop-weekly-limit', required: weeklyLimit - boughtThisWeek };
    }
    if (stoneCost > 0) {
      const inventory = Array.isArray(nextGameState.inventory) ? nextGameState.inventory : [];
      const afterStones = consumeInventoryItem(inventory, SECRET_STONE_ITEM_ID, stoneCost);
      if (!afterStones) {
        return { ok: false, reason: 'insufficient-secret-stone', required: stoneCost };
      }
      nextGameState = { ...nextGameState, inventory: afterStones };
      secretStonesSpent = stoneCost;
    } else {
      const score = Math.max(0, Math.floor(Number(nextGameState.outerCityShopScore) || 0));
      if (score < scoreCost) {
        return { ok: false, reason: 'insufficient-shop-score', required: scoreCost };
      }
      nextGameState = { ...nextGameState, outerCityShopScore: score - scoreCost };
      scoreSpent = scoreCost;
    }
  }

  const inventory = Array.isArray(nextGameState.inventory) ? nextGameState.inventory : [];
  const granted = addInventoryTemplateItems(inventory, Number(row.ItemId), itemCount, {
    itemTemplates,
    playerBagCapacity: options.playerBagCapacity,
  });
  if (!granted) return { ok: false, reason: 'bag-full' };

  const template = itemTemplates.get(Number(row.ItemId)) || {};
  const nextState = {
    ...state,
    bought: { ...state.bought },
    weekly: { ...state.weekly, bought: { ...(state.weekly.bought || {}) } },
  };
  if (type === RANDOM_SHOP_TYPE) {
    nextState.bought[Number(row.MapShopId)] = 1;
  } else {
    nextState.weekly.bought[Number(row.MapShopId)] = Math.max(0, Math.floor(
      Number(nextState.weekly.bought[Number(row.MapShopId)]) || 0)) + quantity;
  }
  account.gameState = {
    ...nextGameState,
    inventory: granted,
    outerCityShop: nextState,
  };
  return {
    ok: true,
    mapShopId: Number(row.MapShopId) || 0,
    templateId: Number(row.ItemId) || 0,
    count: itemCount,
    balensSpent,
    boundBalensSpent,
    secretStonesSpent,
    scoreSpent,
    score: Math.max(0, Math.floor(Number(account.gameState.outerCityShopScore) || 0)),
    shopState: nextState,
    // Rare offers (IsDrop = 1, the client's "Raro" tag) feed the shop's
    // "Jogador Sortudo" list (opcode 294, BottlePassMsg). The list is
    // empty without it: the server never sent that packet before.
    isRare: Number(row.IsDrop) === 1,
    itemName: String(template.TemplateName_pt || template.TemplateName_en || ''),
  };
}

function tryRefreshOuterCityShop(account, request, options = {}) {
  const gameState = (account && account.gameState) || {};
  const today = todayString();
  const state = normalizeShopState(account, today);
  // Daily paid-refresh limit (t_s_config ShopFresh_DayCount, 10). Without
  // it the count grows forever and the client button goes negative
  // ("Atualizar Agora (-4)" after 14 refreshes). The check runs before
  // any Balens are deducted, so a rejected refresh costs nothing.
  const maxRefreshCount = Math.max(0, Math.floor(Number(
    options.maxRefreshCount ?? DEFAULT_MAX_DAILY_REFRESHES)));
  if (state.refreshCount >= maxRefreshCount) {
    return { ok: false, reason: 'outer-city-shop-refresh-limit', required: maxRefreshCount };
  }
  const cost = Math.max(0, Math.floor(Number(options.refreshCost) || 0));
  const payType = Math.floor(Number(request && request.payType) || 1);
  const payment = deductShopBalens(gameState, cost, payType);
  if (!payment.ok) return { ok: false, reason: 'insufficient-balens', required: cost };
  const nextState = {
    ...state,
    refreshCount: state.refreshCount + 1,
    bought: {},
  };
  // A refresh also grants Score points, the currency of the Score
  // exchange offers. Without this the score balance could never grow
  // and those offers were unusable.
  const nextScore = Math.max(0, Math.floor(Number(gameState.outerCityShopScore) || 0))
    + SHOP_SCORE_PER_REFRESH;
  account.gameState = {
    ...payment.gameState,
    outerCityShop: nextState,
    outerCityShopScore: nextScore,
  };
  return {
    ok: true,
    refreshCount: nextState.refreshCount,
    balensSpent: payment.balensSpent,
    boundBalensSpent: payment.boundBalensSpent,
    scoreGranted: SHOP_SCORE_PER_REFRESH,
    score: nextScore,
    shopState: nextState,
  };
}

module.exports = {
  SECRET_STONE_ITEM_ID,
  SHOP_SCORE_PER_REFRESH,
  DEFAULT_MAX_DAILY_REFRESHES,
  MAX_LUCKY_PLAYER_ENTRIES,
  RANDOM_SHOP_TYPE,
  EXCHANGE_SHOP_TYPE,
  todayString,
  weekString,
  normalizeShopState,
  shopOffers,
  outerCityShopInfoPayload,
  deductShopBalens,
  consumeInventoryItem,
  luckyPlayerEntryText,
  tryBuyOuterCityShopItem,
  tryRefreshOuterCityShop,
};
