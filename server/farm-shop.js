'use strict';

const { grantCampaignDrop } = require('./campaign-drops');

const FARM_SHOP_AREAS = new Set([61, 62, 63, 64]);
const MAX_PURCHASE_COUNT = 9999;
const MAX_CURRENCY = 0x7fffffff;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function isoWeekKey(now) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const year = utc.getUTCFullYear();
  const first = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((utc - first) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function clonedState(account) {
  try {
    return JSON.parse(JSON.stringify(account && account.gameState || {}));
  } catch {
    return null;
  }
}

function farmShopPurchase(account, request, {
  shopRows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  grantItem = grantCampaignDrop,
  createDeliveryMail = null,
} = {}) {
  const buyInfo = request && request.buyInfo || {};
  const goodId = integer(buyInfo.goodId, -1);
  const count = integer(buyInfo.count, -1);
  const receiveId = integer(buyInfo.receiveId, -1);
  if (!account || !account.userId || goodId <= 0 || count < 1 || count > MAX_PURCHASE_COUNT
    || ![0, 1].includes(integer(request && request.payType, -1))
    || Boolean(buyInfo.isDiscount)) {
    return { ok: false, result: 5, reason: 'invalid-purchase-parameters', goodId, count };
  }
  if (receiveId !== integer(account.userId)) {
    return { ok: false, result: 2, reason: 'invalid-farm-shop-recipient', goodId, count };
  }

  const row = shopRows.find((entry) => integer(entry.Id, -1) === goodId
    && integer(entry.ShopType) === 6 && FARM_SHOP_AREAS.has(integer(entry.Area)));
  if (!row) return { ok: false, result: 3, reason: 'farm-shop-item-not-found', goodId, count };
  const templateId = integer(row.ItemId, -1);
  const template = itemTemplates.get(templateId);
  if (templateId <= 0 || !template) {
    return { ok: false, result: 8, reason: 'farm-shop-item-template-missing', goodId, count };
  }

  const grade = Math.max(1, integer(account.grade, 1));
  const requiredGrade = Math.max(integer(row.NeedGrades), integer(row.NeedMinGrade));
  if (grade < requiredGrade || (integer(row.NeedMaxGrade) > 0 && grade > integer(row.NeedMaxGrade))) {
    return { ok: false, result: 23, reason: 'player-level-restriction', goodId, count, requiredGrade };
  }
  const vipGrade = Math.max(0, integer(account.gameState && account.gameState.vipGrade));
  if (vipGrade < integer(row.NeedMinVip)) {
    return { ok: false, result: 7, reason: 'vip-level-restriction', goodId, count };
  }
  if (integer(row.NeedItem) > 0) {
    return { ok: false, result: 5, reason: 'unsupported-farm-shop-item-requirement', goodId, count };
  }

  // All release-defined Farm Shop offers (Areas 61-64) use Gold. Reject any
  // future row that adds a different currency until its wallet is implemented.
  const hasUnsupportedCost = ['Point', 'GiftToken', 'Honor', 'ConsortiaOffer', 'ConsortiaPve',
    'LordsScore', 'MazeCoin', 'MineScore', 'Score', 'Price']
    .some((field) => integer(row[field]) > 0);
  if (hasUnsupportedCost) {
    return { ok: false, result: 5, reason: 'unsupported-farm-shop-currency', goodId, count };
  }
  const unitGold = integer(row.Gold, -1);
  const totalGold = unitGold * count;
  if (unitGold < 0 || !Number.isSafeInteger(totalGold) || totalGold > MAX_CURRENCY) {
    return { ok: false, result: 5, reason: 'invalid-farm-shop-price', goodId, count };
  }

  const sourceState = account.gameState || {};
  const priorPurchases = sourceState.farmShopPurchases && typeof sourceState.farmShopPurchases === 'object'
    ? sourceState.farmShopPurchases : {};
  const weekKey = isoWeekKey(now);
  const monthKey = new Date(now).toISOString().slice(0, 7);
  const weekly = priorPurchases.weekly && priorPurchases.weekly[weekKey]
    ? priorPurchases.weekly[weekKey] : {};
  const monthly = priorPurchases.monthly && priorPurchases.monthly[monthKey]
    ? priorPurchases.monthly[monthKey] : {};
  const weeklyLimit = integer(row.WeeklyLimit, -1);
  const monthlyLimit = integer(row.MonthLimit, -1);
  if ((weeklyLimit >= 0 && integer(weekly[goodId]) + count > weeklyLimit)
    || (monthlyLimit >= 0 && integer(monthly[goodId]) + count > monthlyLimit)) {
    return { ok: false, result: 6, reason: 'farm-shop-purchase-limit', goodId, count };
  }

  const gold = Math.max(0, integer(sourceState.gold));
  if (gold < totalGold) {
    return { ok: false, result: 4, reason: 'insufficient-gold', goodId, count, requiredGold: totalGold };
  }

  const nextState = clonedState(account);
  if (!nextState) return { ok: false, result: 5, reason: 'invalid-character-state', goodId, count };
  const workingAccount = { ...account, gameState: nextState };
  workingAccount.gameState.gold = gold - totalGold;
  const itemCount = integer(template.MaxCount, 99);
  if (itemCount <= 0) return { ok: false, result: 8, reason: 'invalid-item-stack-config', goodId, count };
  const granted = grantItem(workingAccount, {
    itemId: templateId,
    count,
    isBind: false,
  }, itemTemplates, bagCapacity);
  let resultCode = 1;
  let mail = null;
  if (!granted.ok && granted.reason === 'bag-full' && typeof createDeliveryMail === 'function') {
    const mailed = createDeliveryMail(workingAccount, { itemId: templateId, count, isBind: false }, template, now);
    if (mailed && mailed.ok) {
      mail = mailed.mail;
      resultCode = 12;
    } else {
      return { ok: false, result: 5, reason: mailed && mailed.reason || 'farm-shop-mail-delivery-failed', goodId, count };
    }
  } else if (!granted.ok) {
    return { ok: false, result: 5, reason: granted.reason || 'farm-shop-delivery-failed', goodId, count };
  }

  if (weeklyLimit >= 0 || monthlyLimit >= 0) {
    const nextPrior = {
      weekly: { ...(priorPurchases.weekly || {}) },
      monthly: { ...(priorPurchases.monthly || {}) },
    };
    if (weeklyLimit >= 0) {
      nextPrior.weekly[weekKey] = { ...(weekly || {}), [goodId]: integer(weekly[goodId]) + count };
    }
    if (monthlyLimit >= 0) {
      nextPrior.monthly[monthKey] = { ...(monthly || {}), [goodId]: integer(monthly[goodId]) + count };
    }
    workingAccount.gameState.farmShopPurchases = nextPrior;
  }

  return {
    ok: true,
    result: resultCode,
    reason: resultCode === 12 ? 'purchased-and-mailed' : 'purchased',
    goodId,
    itemId: templateId,
    count,
    totalGold,
    itemDelivery: mail ? 'mail' : 'bag',
    mail,
    gameState: workingAccount.gameState,
  };
}

module.exports = { FARM_SHOP_AREAS, farmShopPurchase };
