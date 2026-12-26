'use strict';

const DAY_MS = 86_400_000;
const MAX_CURRENCY = 0x7fffffff;
const { parsePackItems, grantVipPackItem } = require('./vip-system');
const { vipGradeForExperience } = require('./online-rewards');

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function monthlyPassProduct(rechargeRows = [], cardType) {
  return (Array.isArray(rechargeRows) ? rechargeRows : []).find((row) => (
    Number(row && row.ProductType) === 2
    && Number(row.Para1) === Number(cardType)
    && String(row.ProductId || '').startsWith('wartuneh5.monthlypass.')
  )) || null;
}

function rareWeaponMonthlyPassProduct(rechargeRows = []) {
  return (Array.isArray(rechargeRows) ? rechargeRows : []).find((row) => (
    Number(row && row.ProductType) === 2
    && Number(row.Para1) === 10
    && String(row.ProductId || '').startsWith('wartuneh5.legendmonthpass.')
  )) || null;
}

function monthlyPassInfo(account, rechargeRows = [], now = Date.now()) {
  const passes = account && account.gameState && account.gameState.monthlyPasses || {};
  const today = dayKey(now);
  const info = [];
  for (const cardType of [1, 2]) {
    const product = monthlyPassProduct(rechargeRows, cardType);
    const saved = passes[String(cardType)] && typeof passes[String(cardType)] === 'object'
      ? passes[String(cardType)] : {};
    const expiresAt = Math.max(0, int(saved.expiresAt, 0));
    const isPay = expiresAt > now;
    info.push({
      cardType,
      isPay,
      isReceive: isPay && String(saved.lastClaimDate || '') === today,
      leftDays: isPay ? Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)) : 30,
    });
  }
  return {
    mainType: 1,
    info,
  };
}

function rareWeaponMonthlyPassInfo(account, rechargeRows = [], now = Date.now()) {
  const product = rareWeaponMonthlyPassProduct(rechargeRows);
  if (!product) return { mainType: 2, info: [] };
  const saved = account && account.gameState && account.gameState.monthlyPasses
    && account.gameState.monthlyPasses['10'] || {};
  const expiresAt = Math.max(0, int(saved.expiresAt, 0));
  const isPay = expiresAt > now;
  return {
    mainType: 2,
    info: [{
      cardType: 10,
      isPay,
      isReceive: isPay && String(saved.lastClaimDate || '') === dayKey(now),
      leftDays: isPay ? Math.max(0, Math.ceil((expiresAt - now) / DAY_MS)) : 30,
    }],
  };
}

function claimMonthlyPassDailyReward(account, operation, rechargeRows = [], now = Date.now()) {
  const op = int(operation, 0);
  const cardType = op - 1;
  if (!account || (op !== 2 && op !== 3)) {
    return { ok: false, reason: 'invalid-monthly-pass-claim' };
  }
  const product = monthlyPassProduct(rechargeRows, cardType);
  if (!product) return { ok: false, reason: 'monthly-pass-not-configured' };
  const sourceState = account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const saved = sourceState.monthlyPasses && sourceState.monthlyPasses[String(cardType)];
  if (!saved || int(saved.expiresAt, 0) <= now) {
    return { ok: false, reason: 'monthly-pass-not-active' };
  }
  const today = dayKey(now);
  if (String(saved.lastClaimDate || '') === today) {
    return { ok: false, reason: 'monthly-pass-daily-reward-already-claimed' };
  }
  const amount = Math.max(0, int(product.Para3, 0));
  if (amount <= 0) return { ok: false, reason: 'monthly-pass-reward-not-configured' };
  const state = JSON.parse(JSON.stringify(sourceState));
  const current = Math.max(0, int(state.boundBalens ?? state.giftToken, 0));
  if (current + amount > MAX_CURRENCY) return { ok: false, reason: 'currency-limit' };
  state.boundBalens = current + amount;
  if (state.giftToken !== undefined) state.giftToken = current + amount;
  state.monthlyPasses = { ...(state.monthlyPasses || {}) };
  state.monthlyPasses[String(cardType)] = { ...saved, lastClaimDate: today };
  account.gameState = state;
  return {
    ok: true,
    cardType,
    amount,
    info: monthlyPassInfo(account, rechargeRows, now),
  };
}

function claimRareWeaponMonthlyPassDailyReward(account, operation, cardType, rechargeRows = [], {
  itemTemplates = new Map(),
  bagCapacity = 100,
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || int(operation) !== 5 || int(cardType) !== 10) {
    return { ok: false, reason: 'invalid-rare-weapon-monthly-pass-claim' };
  }
  const product = rareWeaponMonthlyPassProduct(rechargeRows);
  if (!product) return { ok: false, reason: 'rare-weapon-monthly-pass-not-configured' };
  const sourceState = account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const saved = sourceState.monthlyPasses && sourceState.monthlyPasses['10'];
  if (!saved || int(saved.expiresAt) <= now) {
    return { ok: false, reason: 'rare-weapon-monthly-pass-not-active' };
  }
  const today = dayKey(now);
  if (String(saved.lastClaimDate || '') === today) {
    return { ok: false, reason: 'rare-weapon-monthly-pass-reward-already-claimed' };
  }
  const rewards = parsePackItems(product.Para3);
  if (!rewards || !rewards.length) return { ok: false, reason: 'rare-weapon-monthly-pass-reward-invalid' };
  const state = JSON.parse(JSON.stringify(sourceState));
  const working = { ...account, gameState: state };
  const deliveries = [];
  for (const reward of rewards) {
    const result = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
    if (!result.ok) return result;
    deliveries.push(result);
  }
  const passes = { ...(working.gameState.monthlyPasses || {}) };
  passes['10'] = { ...saved, cardType: 10, lastClaimDate: today };
  const nextVipExperience = Math.max(0,
    int(working.gameState.vipGp ?? working.gameState.vipExp));
  working.gameState = {
    ...working.gameState,
    monthlyPasses: passes,
    vipGrade: vipGradeForExperience(nextVipExperience, vipGradeThresholds),
  };
  account.gameState = working.gameState;
  return {
    ok: true,
    cardType: 10,
    deliveries,
    info: rareWeaponMonthlyPassInfo(account, rechargeRows, now),
  };
}

module.exports = {
  monthlyPassProduct,
  monthlyPassInfo,
  claimMonthlyPassDailyReward,
  rareWeaponMonthlyPassProduct,
  rareWeaponMonthlyPassInfo,
  claimRareWeaponMonthlyPassDailyReward,
};
