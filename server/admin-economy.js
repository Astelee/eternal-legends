'use strict';

const { CAMPAIGN_GOLD_ITEM_ID, grantCampaignDrops, grantCampaignDrop } = require('./campaign-drops');
const { createItemDeliveryMail } = require('./local-mail');
const { vipGradeForExperience } = require('./online-rewards');
const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_CURRENCY = 0x7fffffff;
const FIRST_RECHARGE_DAYS = [1, 2, 3];
const DAY_MS = 24 * 60 * 60 * 1000;
const CURRENCIES = new Map([
  ['gold', 'gold'],
  ['balens', 'balens'],
  ['boundBalens', 'boundBalens'],
]);

function positiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function applyAdminGrant(account, request, {
  itemTemplates,
  bagCapacity = 100,
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || !request || typeof request !== 'object' || Array.isArray(request)) {
    return { ok: false, reason: 'invalid-request' };
  }

  const requestedCurrencies = request.currencies && typeof request.currencies === 'object'
    && !Array.isArray(request.currencies) ? request.currencies : {};
  const currencies = {};
  for (const [key, field] of CURRENCIES) {
    if (requestedCurrencies[key] === undefined || requestedCurrencies[key] === null) continue;
    const amount = positiveInteger(requestedCurrencies[key]);
    if (!amount || amount > MAX_CURRENCY) return { ok: false, reason: 'invalid-currency-quantity', currency: key };
    currencies[field] = amount;
  }
  let adminCoins = 0;
  if (requestedCurrencies.adminCoins !== undefined && requestedCurrencies.adminCoins !== null) {
    adminCoins = positiveInteger(requestedCurrencies.adminCoins);
    if (!adminCoins || adminCoins > MAX_CURRENCY) {
      return { ok: false, reason: 'invalid-currency-quantity', currency: 'adminCoins' };
    }
  }

  let item = null;
  if (request.item !== undefined && request.item !== null) {
    const templateId = positiveInteger(request.item.templateId);
    const count = positiveInteger(request.item.count);
    if (!templateId || !count || count > MAX_CURRENCY) return { ok: false, reason: 'invalid-item-quantity' };
    if (!itemTemplates || !itemTemplates.has(templateId)) return { ok: false, reason: 'unknown-item', templateId };
    const template = itemTemplates.get(templateId);
    item = { itemId: templateId, count, isBind: false };
    // Medals are timed items: the template Property1 is the validity in
    // seconds. Give a granted medal a validity starting now (validDate is
    // in minutes), so it is not born expired and can be extended.
    if (Number(template.MasterType) === 1 && [1301, 1302].includes(Number(template.SonType))) {
      const durationSeconds = Math.max(0, Math.floor(Number(template.Property1) || 0));
      if (durationSeconds > 0) {
        item.validDate = Math.ceil(durationSeconds / 60);
        item.beginDate = new Date(now).toISOString().slice(0, 19).replace('T', ' ');
      }
    }
  }
  if (!Object.keys(currencies).length && !item && !adminCoins) return { ok: false, reason: 'nothing-selected' };

  const currentAdminCoins = Math.max(0, Math.floor(Number(account.adminCoins) || 0));
  if (currentAdminCoins + adminCoins > MAX_CURRENCY) {
    return { ok: false, reason: 'currency-limit', currency: 'adminCoins' };
  }

  const working = {
    ...account,
    adminCoins: currentAdminCoins + adminCoins,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((entry) => ({ ...entry })) : [],
    },
  };
  const state = working.gameState;
  const balances = {};
  if (adminCoins) balances.adminCoins = working.adminCoins;
  for (const [field, amount] of Object.entries(currencies)) {
    const current = Math.max(0, Math.floor(Number(state[field]) || 0));
    // Cap the resulting wallet balance at the safe cap (never the absolute
    // INT32_MAX — the client black-screens when a currency sits at the max).
    if (current + amount > SAFE_CURRENCY_CAP) return { ok: false, reason: 'currency-limit', currency: field };
    state[field] = current + amount;
    balances[field] = state[field];
  }

  if (currencies.balens) {
    const recharged = Math.max(0, Math.floor(Number(state.rechargedBalens) || 0));
    const vipGp = Math.max(0, Math.floor(Number(state.vipGp ?? state.vipExp) || 0));
    if (recharged + currencies.balens > SAFE_CURRENCY_CAP || vipGp + currencies.balens > SAFE_CURRENCY_CAP) {
      return { ok: false, reason: 'recharge-limit' };
    }
    state.rechargedBalens = recharged + currencies.balens;
    state.vipGp = vipGp + currencies.balens;
    state.vipGrade = vipGradeForExperience(state.vipGp, vipGradeThresholds);
    state.firstCharge = true;
    if (!Number.isFinite(Number(state.firstChargeAt)) || Number(state.firstChargeAt) <= 0) {
      state.firstChargeAt = now;
    }
    if (!Array.isArray(state.firstRechargeClaimedDays)) state.firstRechargeClaimedDays = [];
  }

  if (item) {
    const mail = createItemDeliveryMail(working, item, itemTemplates.get(item.itemId), now, {
      title: 'Realm delivery',
      contents: 'The local realm sent you this item. Collect the attachment from this mail.',
    });
    if (!mail.ok) return mail;
    item = { ...item, delivery: 'mail', mailId: mail.mail.id };
  }

  account.gameState = working.gameState;
  account.adminCoins = working.adminCoins;
  return { ok: true, balances, item };
}

function rechargeClaimedDaysKey(type) {
  return Number(type) === 2 ? 'secondRechargeClaimedDays' : 'firstRechargeClaimedDays';
}

function migrateLegacyFirstRechargeClaims(account) {
  if (!account || !account.gameState || account.gameState.firstRechargeTracksVersion >= 1) return false;
  const state = account.gameState;
  const priorType1 = Array.isArray(state.firstRechargeClaimedDays)
    ? state.firstRechargeClaimedDays.map(Number) : [];
  const priorType2 = Array.isArray(state.secondRechargeClaimedDays)
    ? state.secondRechargeClaimedDays.map(Number) : [];
  state.secondRechargeClaimedDays = [...new Set([...priorType2, ...priorType1])]
    .filter((day) => FIRST_RECHARGE_DAYS.includes(day))
    .sort((a, b) => a - b);
  state.firstRechargeTracksVersion = 1;
  return true;
}

function firstRechargeStates(account, now = Date.now(), type = 1) {
  const state = account && account.gameState || {};
  const charged = Boolean(state.firstCharge) || Number(state.rechargedBalens) > 0;
  const chargedAt = Number(state.firstChargeAt);
  const elapsedDays = charged
    ? Math.max(1, Math.floor(Math.max(0, now - (Number.isFinite(chargedAt) && chargedAt > 0 ? chargedAt : now)) / DAY_MS) + 1)
    : 0;
  const claimedDays = state[rechargeClaimedDaysKey(type)];
  const claimed = new Set((Array.isArray(claimedDays) ? claimedDays : []).map(Number));
  return FIRST_RECHARGE_DAYS.map((days) => ({
    days,
    state: claimed.has(days) ? 2 : charged && days <= elapsedDays ? 1 : 3,
    type: Number(type) === 2 ? 2 : 1,
  }));
}

function claimFirstRecharge(account, {
  type = 1,
  firstRechargeRows = [],
  itemTemplates,
  bagCapacity = 100,
  now = Date.now(),
} = {}) {
  const rewardType = Number(type);
  if (![1, 2].includes(rewardType)) return { ok: false, reason: 'unsupported-recharge-reward-type' };
  const claimedDaysKey = rechargeClaimedDaysKey(rewardType);
  const availableDays = firstRechargeStates(account, now, rewardType)
    .filter((entry) => entry.state === 1).map((entry) => entry.days);
  if (!availableDays.length) return { ok: false, reason: 'no-first-recharge-reward-available' };

  const previousClaims = account.gameState && account.gameState[claimedDaysKey];
  const claimed = new Set((Array.isArray(previousClaims) ? previousClaims : []).map(Number));
  const rows = (Array.isArray(firstRechargeRows) ? firstRechargeRows : [])
    .filter((row) => availableDays.includes(Number(row.Time))
      && Number(row.Jobs) === Number(account.job)
      && Number(row.Gender) === Number(account.sex)
      && Number(row.Avatartype ?? 1) === rewardType);
  const rewards = [];
  for (const row of rows) {
    for (const entry of String(row.Item || '').split('|').filter(Boolean)) {
      const [rawId, rawCount, rawBind] = entry.split(',');
      const itemId = Math.floor(Number(rawId));
      const count = positiveInteger(rawCount);
      if (!Number.isInteger(itemId) || itemId === 0 || !count || count > MAX_CURRENCY) {
        return { ok: false, reason: 'invalid-first-recharge-reward-data' };
      }
      rewards.push({ itemId, count, isBind: Boolean(Number(rawBind)) });
    }
  }
  if (!rewards.length) return { ok: false, reason: 'first-recharge-reward-data-missing' };

  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((entry) => ({ ...entry })) : [],
    },
  };
  let result = grantCampaignDrops(working, rewards, itemTemplates, bagCapacity);
  if (!result.ok && result.reason === 'bag-full') {
    // First-charge packs are a single claim transaction. Keep their non-item
    // rewards and route every item to mail when the bag cannot fit the pack.
    const { createItemDeliveryMail } = require('./local-mail');
    const mailWorking = {
      ...account,
      gameState: {
        ...(account.gameState || {}),
        inventory: Array.isArray(account.gameState && account.gameState.inventory)
          ? account.gameState.inventory.map((entry) => ({ ...entry })) : [],
      },
    };
    const delivered = [];
    for (const reward of rewards) {
      if (Number(reward.itemId) === CAMPAIGN_GOLD_ITEM_ID) {
        const goldResult = grantCampaignDrop(mailWorking, reward, itemTemplates, bagCapacity);
        if (!goldResult.ok) return goldResult;
        delivered.push(goldResult.reward);
        continue;
      }
      const mail = createItemDeliveryMail(mailWorking, {
        itemId: reward.itemId,
        count: reward.count,
        isBind: reward.isBind,
      }, itemTemplates && itemTemplates.get(Number(reward.itemId)), now);
      if (!mail.ok) return mail;
      delivered.push({
        itemId: reward.itemId,
        count: reward.count,
        delivery: 'mail',
        mailId: mail.mail.id,
      });
    }
    working.gameState = mailWorking.gameState;
    result = { ok: true, rewards: delivered, delivery: 'mail' };
  }
  if (!result.ok) return result;
  for (const day of availableDays) claimed.add(day);
  working.gameState[claimedDaysKey] = [...claimed].sort((a, b) => a - b);
  working.gameState.firstRechargeTracksVersion = 1;
  account.gameState = working.gameState;
  return { ok: true, daysClaimed: availableDays, rewards: result.rewards, delivery: result.delivery || 'bag' };
}

module.exports = {
  MAX_CURRENCY,
  applyAdminGrant,
  migrateLegacyFirstRechargeClaims,
  firstRechargeStates,
  claimFirstRecharge,
};
