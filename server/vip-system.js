'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { createItemDeliveryMail } = require('./local-mail');
const { vipGradeForExperience } = require('./online-rewards');
const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_CURRENCY = 0x7fffffff;
const VIP_DAILY_GIFT = -1;
const VIP_WELFARE_GIFT = 0;
const VIP_PAID_GIFT = 1;
const VIP_GOLD_ITEM_ID = -100;
const VIP_BOUND_BALENS_ITEM_ID = -500;
const VIP_EXP_ITEM_ID = -5500;
const VIP_RUNE_GEM_SHARD_ITEM_ID = -1000;
const VIP_SYLPH_SOUL_CRYSTAL_ITEM_ID = -910;
const VIP_DUNGEON_EXP_PRIVILEGE_TYPE = 4;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function nonNegativeInt(value) {
  return Math.max(0, Math.min(MAX_CURRENCY, int(value)));
}

function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function normalizedClaimState(gameState = {}) {
  const source = gameState.vipGiftClaims && typeof gameState.vipGiftClaims === 'object'
    ? gameState.vipGiftClaims : {};
  const daily = source.daily && typeof source.daily === 'object' && !Array.isArray(source.daily)
    ? { ...source.daily } : {};
  const grades = (value) => [...new Set((Array.isArray(value) ? value : [])
    .map((grade) => int(grade, -1))
    .filter((grade) => grade >= 1 && grade <= 100))];
  return {
    daily,
    welfare: grades(source.welfare),
    paid: grades(source.paid),
  };
}

function vipLevel(gameState = {}, vipGradeThresholds = []) {
  const thresholds = Array.isArray(vipGradeThresholds) ? vipGradeThresholds : [];
  const hasExperience = gameState.vipGp !== undefined || gameState.vipExp !== undefined;
  return thresholds.length && hasExperience
    ? vipGradeForExperience(gameState.vipGp ?? gameState.vipExp, thresholds)
    : nonNegativeInt(gameState.vipGrade);
}

function vipGiftStates(gameState = {}, packageRows = [], vipGradeThresholds = [], now = Date.now()) {
  const claims = normalizedClaimState(gameState);
  const grade = vipLevel(gameState, vipGradeThresholds);
  const today = dayKey(now);
  const packageGrades = [...new Set((Array.isArray(packageRows) ? packageRows : [])
    .map((row) => int(row && row.Grade, -1))
    .filter((value) => value > 0))].sort((a, b) => a - b);
  return packageGrades.map((vipGrade) => {
    const hasDaily = (Array.isArray(packageRows) ? packageRows : []).some((row) => (
      int(row && row.Grade) === vipGrade && int(row && row.PayQuality, -2) === VIP_DAILY_GIFT
    ));
    const hasWelfare = (Array.isArray(packageRows) ? packageRows : []).some((row) => (
      int(row && row.Grade) === vipGrade && int(row && row.PayQuality, -2) === VIP_WELFARE_GIFT
    ));
    const hasPaid = (Array.isArray(packageRows) ? packageRows : []).some((row) => (
      int(row && row.Grade) === vipGrade && int(row && row.PayQuality, -2) === VIP_PAID_GIFT
    ));
    const unlocked = vipGrade <= grade;
    const dailyClaim = claims.daily[vipGrade];
    const claimedToday = (typeof dailyClaim === 'string' ? dailyClaim : dailyClaim && dailyClaim.dayKey) === today;
    const currentGradeDaily = hasDaily && vipGrade === grade;
    return {
      vipGrade,
      dayGiftState: hasDaily && claimedToday ? 2 : currentGradeDaily ? 1 : 0,
      dayGiftTime: claimedToday && dailyClaim && typeof dailyClaim === 'object'
        ? nonNegativeInt(dailyClaim.claimedAt) : 0,
      isFreeGift: Boolean(hasWelfare && unlocked && !claims.welfare.includes(vipGrade)),
      isPayGift: Boolean(hasPaid && unlocked && !claims.paid.includes(vipGrade)),
    };
  });
}

function parsePackItems(value) {
  const entries = String(value || '').split('|').filter(Boolean).map((entry) => {
    const [rawItemId, rawCount, rawBind] = entry.split(',');
    return {
      itemId: int(rawItemId, 0),
      count: int(rawCount, 0),
      isBind: rawBind === undefined ? false : int(rawBind, -1) === 1,
      invalidBind: rawBind !== undefined && ![0, 1].includes(int(rawBind, -1)),
    };
  });
  return entries.length && entries.every(({ itemId, count, invalidBind }) => !invalidBind
    && itemId !== 0 && count > 0
    && count <= MAX_CURRENCY) ? entries : null;
}

function addCurrency(gameState, field, count) {
  const next = nonNegativeInt(gameState[field]) + count;
  if (next > MAX_CURRENCY) return false;
  gameState[field] = next;
  return true;
}

function grantVipPackItem(account, item, itemTemplates, bagCapacity, now) {
  if (item.itemId === VIP_GOLD_ITEM_ID) {
    return addCurrency(account.gameState, 'gold', item.count)
      ? { ok: true, delivery: 'balance', reward: item } : { ok: false, reason: 'currency-limit' };
  }
  if (item.itemId === VIP_BOUND_BALENS_ITEM_ID) {
    return addCurrency(account.gameState, 'boundBalens', item.count)
      ? { ok: true, delivery: 'balance', reward: item } : { ok: false, reason: 'currency-limit' };
  }
  if (item.itemId === VIP_EXP_ITEM_ID) {
    const current = nonNegativeInt(account.gameState.vipGp ?? account.gameState.vipExp);
    // VIP XP must never block a package purchase. At max VIP the XP is
    // meaningless, but the package's other items still have to deliver, so
    // clamp to the safe currency cap instead of failing with 'vip-exp-limit'.
    account.gameState.vipGp = Math.min(SAFE_CURRENCY_CAP, current + item.count);
    return { ok: true, delivery: 'vip-exp', reward: item };
  }
  if ([VIP_RUNE_GEM_SHARD_ITEM_ID, VIP_SYLPH_SOUL_CRYSTAL_ITEM_ID].includes(item.itemId)) {
    const granted = grantCampaignDrop(account, {
      itemId: item.itemId,
      count: item.count,
      isBind: item.isBind,
    }, itemTemplates, bagCapacity);
    if (!granted.ok) {
      if (item.itemId !== VIP_SYLPH_SOUL_CRYSTAL_ITEM_ID || granted.reason !== 'bag-full') {
        return granted;
      }
      const mail = createItemDeliveryMail(account, {
        itemId: item.itemId,
        count: item.count,
        isBind: item.isBind,
      }, itemTemplates && itemTemplates.get(item.itemId), now);
      return mail.ok
        ? { ok: true, delivery: 'mail', reward: item, mailId: mail.mail.id }
        : mail;
    }
    return {
      ok: true,
      delivery: item.itemId === VIP_RUNE_GEM_SHARD_ITEM_ID ? 'currency' : 'bag',
      reward: item,
    };
  }
  if (item.itemId < 0) return { ok: false, reason: 'unsupported-currency-item', itemId: item.itemId };

  const granted = grantCampaignDrop(account, {
    itemId: item.itemId,
    count: item.count,
    isBind: item.isBind,
  }, itemTemplates, bagCapacity);
  if (granted.ok) return { ok: true, delivery: 'bag', reward: item };
  if (granted.reason !== 'bag-full') return granted;

  const mail = createItemDeliveryMail(account, {
    itemId: item.itemId,
    count: item.count,
    isBind: item.isBind,
  }, itemTemplates && itemTemplates.get(item.itemId), now);
  return mail.ok
    ? { ok: true, delivery: 'mail', reward: item, mailId: mail.mail.id }
    : mail;
}

function claimVipGift(account, request, {
  packageRows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || !request || typeof request !== 'object') return { ok: false, reason: 'invalid-request' };
  const type = int(request.type, 99);
  const grade = int(request.grade, 0);
  if (![VIP_DAILY_GIFT, VIP_WELFARE_GIFT, VIP_PAID_GIFT].includes(type) || grade <= 0) {
    return { ok: false, reason: 'invalid-gift-type-or-grade' };
  }

  const currentGrade = vipLevel(account.gameState || {}, vipGradeThresholds);
  if (grade > currentGrade) return { ok: false, reason: 'vip-grade-locked', currentGrade };
  const pack = (Array.isArray(packageRows) ? packageRows : []).find((row) => (
    int(row && row.Grade) === grade && int(row && row.PayQuality, -2) === type
  ));
  if (!pack) return { ok: false, reason: 'vip-pack-not-configured' };
  const items = parsePackItems(pack.Item);
  if (!items) return { ok: false, reason: 'invalid-vip-pack-data' };

  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((item) => ({ ...item })) : [],
    },
  };
  const claims = normalizedClaimState(working.gameState);
  const today = dayKey(now);
  if (type === VIP_DAILY_GIFT) {
    if (grade !== currentGrade) {
      return {
        ok: false,
        reason: grade > currentGrade ? 'vip-grade-locked' : 'vip-daily-pack-not-current-grade',
        currentGrade,
      };
    }
    const prior = claims.daily[grade];
    const priorDay = typeof prior === 'string' ? prior : prior && prior.dayKey;
    if (priorDay === today) return { ok: false, reason: 'vip-daily-pack-already-claimed' };
  } else if (type === VIP_WELFARE_GIFT && claims.welfare.includes(grade)) {
    return { ok: false, reason: 'vip-welfare-pack-already-claimed' };
  } else if (type === VIP_PAID_GIFT && claims.paid.includes(grade)) {
    return { ok: false, reason: 'vip-paid-pack-already-claimed' };
  }

  let state = working.gameState;
  const price = type === VIP_PAID_GIFT ? nonNegativeInt(pack.Price) : 0;
  const balens = nonNegativeInt(state.balens ?? state.point);
  if (balens < price) return { ok: false, reason: 'insufficient-balens', required: price, balance: balens };
  if (price) state.balens = balens - price;

  const deliveries = [];
  for (const item of items) {
    const result = grantVipPackItem(working, item, itemTemplates, bagCapacity, now);
    if (!result.ok) return result;
    deliveries.push(result);
  }

  // grantCampaignDrop may replace working.gameState while inserting an item.
  // Re-read the committed working copy so earlier currency/XP grants are not
  // lost when a later item delivery swaps the state object.
  state = working.gameState;

  if (type === VIP_DAILY_GIFT) {
    claims.daily[grade] = { dayKey: today, claimedAt: now };
  } else if (type === VIP_WELFARE_GIFT) {
    claims.welfare.push(grade);
  } else {
    claims.paid.push(grade);
  }
  state.vipGiftClaims = claims;
  if (state.vipGp !== undefined || state.vipExp !== undefined) {
    state.vipGrade = vipLevel(state, vipGradeThresholds);
  }
  account.gameState = state;
  return {
    ok: true,
    type,
    grade,
    price,
    deliveries,
    vipGrade: vipLevel(state, vipGradeThresholds),
    balances: {
      gold: nonNegativeInt(state.gold),
      balens: nonNegativeInt(state.balens ?? state.point),
      boundBalens: nonNegativeInt(state.boundBalens ?? state.giftToken),
    },
  };
}

function vipDungeonExperienceBonusPercent(gameState = {}, vipGradeThresholds = [], privilegeRows = []) {
  const grade = vipLevel(gameState, vipGradeThresholds);
  const row = (Array.isArray(privilegeRows) ? privilegeRows : [])
    .filter((entry) => int(entry && entry.type) === VIP_DUNGEON_EXP_PRIVILEGE_TYPE
      && int(entry && entry.grade) <= grade)
    .sort((a, b) => int(b && b.grade) - int(a && a.grade))[0];
  return row ? nonNegativeInt(row.para1) : 0;
}

function applyVipDungeonExperienceBonus(baseExperience, gameState = {}, vipGradeThresholds = [], privilegeRows = []) {
  const base = nonNegativeInt(baseExperience);
  const percent = vipDungeonExperienceBonusPercent(gameState, vipGradeThresholds, privilegeRows);
  return {
    base,
    bonusPercent: percent,
    bonus: Math.floor(base * percent / 100),
    total: Math.min(MAX_CURRENCY, base + Math.floor(base * percent / 100)),
  };
}

module.exports = {
  VIP_DAILY_GIFT,
  VIP_PAID_GIFT,
  VIP_WELFARE_GIFT,
  applyVipDungeonExperienceBonus,
  claimVipGift,
  grantVipPackItem,
  parsePackItems,
  vipDungeonExperienceBonusPercent,
  vipGiftStates,
};
