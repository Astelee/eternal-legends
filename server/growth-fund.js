'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { createItemDeliveryMail } = require('./local-mail');
const { vipGradeForExperience } = require('./online-rewards');
const { parsePackItems } = require('./vip-system');
const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_CURRENCY = 0x7fffffff;
const GOLD_ITEM_ID = -100;
const BOUND_BALENS_ITEM_ID = -500;
const LORDS_SCORE_ITEM_ID = -910;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function nonNegative(value) {
  return Math.max(0, Math.min(MAX_CURRENCY, integer(value)));
}

function normalizeGrowthFundClaims(value = {}) {
  const normalizeIds = (ids) => [...new Set((Array.isArray(ids) ? ids : [])
    .map((id) => integer(id, 0))
    .filter((id) => id > 0))].sort((a, b) => a - b);
  return {
    buyIds: normalizeIds(value && value.buyIds),
    receiveIds: normalizeIds(value && value.receiveIds),
  };
}

function growthFundState(account) {
  return normalizeGrowthFundClaims(account && account.gameState && account.gameState.growthFundClaims);
}

function vipGrade(gameState = {}, vipGradeThresholds = []) {
  const experience = nonNegative(gameState.vipGp ?? gameState.vipExp);
  return vipGradeForExperience(experience, vipGradeThresholds);
}

function grantFundRewards(account, row, {
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
} = {}) {
  const rewards = parsePackItems(row && row.Reward);
  if (!rewards) return { ok: false, reason: 'invalid-reward-data' };
  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((item) => ({ ...item })) : [],
      mailbox: Array.isArray(account.gameState && account.gameState.mailbox)
        ? account.gameState.mailbox.map((mail) => ({
          ...mail,
          attachments: Array.isArray(mail.attachments)
            ? mail.attachments.map((attachment) => ({ ...attachment })) : [],
        })) : [],
    },
  };
  const deliveries = [];

  for (const reward of rewards) {
    const { itemId, count, isBind } = reward;
    let field = '';
    if (itemId === GOLD_ITEM_ID) field = 'gold';
    else if (itemId === BOUND_BALENS_ITEM_ID) field = 'boundBalens';
    else if (itemId === LORDS_SCORE_ITEM_ID) field = 'lordsScore';

    if (field) {
      const current = nonNegative(working.gameState[field]);
      // Reject a currency reward that would push the wallet over the safe
      // cap (never over INT32_MAX — the client black-screens at the max).
      if (current + count > SAFE_CURRENCY_CAP) return { ok: false, reason: 'currency-limit', field };
      working.gameState[field] = current + count;
      deliveries.push({ itemId, count, delivery: 'balance' });
      continue;
    }

    const result = grantCampaignDrop(working, { itemId, count, isBind }, itemTemplates, bagCapacity);
    if (result.ok) {
      deliveries.push({ itemId, count, delivery: 'bag' });
      continue;
    }
    if (result.reason !== 'bag-full') return result;
    const mailed = createItemDeliveryMail(working, { itemId, count, isBind },
      itemTemplates.get(itemId), now, {
        title: 'Growth fund reward',
        contents: 'Your growth fund reward is attached. Make room in your bag and collect it.',
      });
    if (!mailed.ok) return mailed;
    deliveries.push({ itemId, count, delivery: 'mail', mailId: mailed.mail.id });
  }

  account.gameState = working.gameState;
  return { ok: true, deliveries };
}

function applyGrowthFundRequest(account, request, {
  rows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || !request || typeof request !== 'object') {
    return { ok: false, reason: 'invalid-request', changed: false, ...growthFundState(account) };
  }
  const op = integer(request.op, -1);
  const giftId = integer(request.giftId, 0);
  const claims = growthFundState(account);
  if (op === 0) return { ok: true, reason: 'info', changed: false, ...claims };
  if (![1, 2].includes(op) || giftId <= 0) {
    return { ok: false, reason: 'invalid-operation', changed: false, ...claims };
  }

  const row = (Array.isArray(rows) ? rows : []).find((entry) => integer(entry && entry.Id) === giftId);
  if (!row) return { ok: false, reason: 'unknown-gift', changed: false, ...claims };
  const type = integer(row.Type, 0);
  const level = nonNegative(account.grade);
  if (level < integer(row.Para1, 0)) {
    return { ok: false, reason: 'level-locked', changed: false, ...claims };
  }

  const state = { ...(account.gameState || {}) };
  const currentVipGrade = vipGrade(state, vipGradeThresholds);
  if (op === 1) {
    if (type !== 2) return { ok: false, reason: 'gift-not-purchasable', changed: false, ...claims };
    if (claims.buyIds.includes(giftId)) {
      return { ok: false, reason: 'already-purchased', changed: false, ...claims };
    }
    const cost = integer(row.Discount, 0);
    if (cost <= 0) return { ok: false, reason: 'invalid-purchase-price', changed: false, ...claims };
    const balens = nonNegative(state.balens ?? state.point);
    if (balens < cost) {
      return { ok: false, reason: 'insufficient-balens', changed: false, required: cost, balance: balens, ...claims };
    }
    const priorState = account.gameState;
    account.gameState = { ...state, balens: balens - cost };
    const grant = grantFundRewards(account, row, { itemTemplates, bagCapacity, now });
    if (!grant.ok) {
      account.gameState = priorState;
      return { ok: false, ...grant, changed: false, ...claims };
    }
    const nextClaims = { ...claims, buyIds: [...claims.buyIds, giftId].sort((a, b) => a - b) };
    account.gameState = { ...account.gameState, growthFundClaims: nextClaims };
    return { ok: true, reason: 'purchased', changed: true, deliveries: grant.deliveries, ...nextClaims };
  }

  if (![1, 3].includes(type)) return { ok: false, reason: 'gift-not-claimable', changed: false, ...claims };
  if (type === 3 && currentVipGrade < integer(row.Para2, 0)) {
    return { ok: false, reason: 'vip-locked', changed: false, ...claims };
  }
  if (claims.receiveIds.includes(giftId)) {
    return { ok: false, reason: 'already-claimed', changed: false, ...claims };
  }

  const grant = grantFundRewards(account, row, { itemTemplates, bagCapacity, now });
  if (!grant.ok) return { ok: false, ...grant, changed: false, ...claims };
  const nextClaims = { ...claims, receiveIds: [...claims.receiveIds, giftId].sort((a, b) => a - b) };
  account.gameState = { ...account.gameState, growthFundClaims: nextClaims };
  return { ok: true, reason: 'claimed', changed: true, deliveries: grant.deliveries, ...nextClaims };
}

module.exports = {
  normalizeGrowthFundClaims,
  growthFundState,
  grantFundRewards,
  applyGrowthFundRequest,
};
