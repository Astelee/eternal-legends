'use strict';

const { grantVipPackItem, parsePackItems } = require('./vip-system');

const DAILY_RECHARGE_ACTIVE_ID = 1;
const LORD_PRIVILEGE_ACTIVE_ID = 10001;
const DAILY_RECHARGE_PLAN = 1;
const LORD_PRIVILEGE_PLAN = 2;
const DAILY_RECHARGE_EVENT_DAYS = 14;
const MAX_CURRENCY = 0x7fffffff;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function localMonthKey(timestamp = Date.now()) {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function currentDayOfMonth(timestamp = Date.now()) {
  return new Date(timestamp).getDate();
}

function dailyRechargePeriod(now = Date.now(), realmClock = null) {
  const serverDay = Math.max(0, int(realmClock && realmClock.serverDay));
  if (serverDay > 0) {
    const elapsed = serverDay - 1;
    return { day: (elapsed % 30) + 1, periodKey: `realm-month-${Math.floor(elapsed / 30) + 1}` };
  }
  return { day: currentDayOfMonth(now), periodKey: localMonthKey(now) };
}

function hotEventsState(gameState = {}, now = Date.now(), realmClock = null) {
  const root = gameState.hotEvents && typeof gameState.hotEvents === 'object'
    ? gameState.hotEvents : {};
  const period = dailyRechargePeriod(now, realmClock);
  const stored = root.dailyRecharge && root.dailyRecharge.periodKey === period.periodKey
    ? root.dailyRecharge : {};
  const amountByDay = stored.amountByDay && typeof stored.amountByDay === 'object'
    ? stored.amountByDay : {};
  const claimedAwards = stored.claimedAwards && typeof stored.claimedAwards === 'object'
    ? stored.claimedAwards : {};
  const claimedContinuousAwards = stored.claimedContinuousAwards
    && typeof stored.claimedContinuousAwards === 'object' ? stored.claimedContinuousAwards : {};
  return { root, stored, amountByDay, claimedAwards, claimedContinuousAwards };
}

function recordDailyRechargeAmount(account, priceCents, now = Date.now(), realmClock = null) {
  const cents = Math.max(0, int(priceCents));
  if (!account || !account.gameState || cents <= 0) return false;
  const gameState = { ...account.gameState };
  const existing = gameState.hotEvents && typeof gameState.hotEvents === 'object'
    ? gameState.hotEvents : {};
  const period = dailyRechargePeriod(now, realmClock);
  const oldTrack = existing.dailyRecharge && existing.dailyRecharge.periodKey === period.periodKey
    ? existing.dailyRecharge : {};
  const amountByDay = { ...(oldTrack.amountByDay || {}) };
  const day = String(period.day);
  amountByDay[day] = Math.min(MAX_CURRENCY, Math.max(0, int(amountByDay[day])) + cents);
  gameState.hotEvents = {
    ...existing,
    dailyRecharge: {
      ...oldTrack,
      periodKey: period.periodKey,
      amountByDay,
      claimedAwards: { ...(oldTrack.claimedAwards || {}) },
      claimedContinuousAwards: { ...(oldTrack.claimedContinuousAwards || {}) },
    },
  };
  account.gameState = gameState;
  return true;
}

function dailyRechargeThresholds(dayChargeRows = []) {
  return new Map((Array.isArray(dayChargeRows) ? dayChargeRows : [])
    .filter((row) => int(row.Plan) === DAILY_RECHARGE_PLAN && int(row.ActivityType) === DAILY_RECHARGE_ACTIVE_ID)
    .map((row) => [int(row.Type), Math.max(0, int(row.Money))])
    .filter(([type, amount]) => type > 0 && amount > 0));
}

function claimedDaySet(source, type) {
  const days = source && source[String(type)];
  return new Set((Array.isArray(days) ? days : []).map((day) => int(day)).filter((day) => day > 0));
}

function dailyRechargeState(account, dayChargeRows = [], awardRows = [], now = Date.now(), realmClock = null) {
  const period = dailyRechargePeriod(now, realmClock);
  const { amountByDay, claimedAwards, claimedContinuousAwards } = hotEventsState(
    account && account.gameState || {}, now, realmClock,
  );
  const today = period.day;
  const currentCharge = today <= DAILY_RECHARGE_EVENT_DAYS
    ? Math.max(0, int(amountByDay[String(today)])) : 0;
  const thresholds = dailyRechargeThresholds(dayChargeRows);
  const types = [...thresholds.keys()].sort((a, b) => a - b);
  return {
    plan: DAILY_RECHARGE_PLAN,
    chargeMoney: currentCharge,
    chargeTypeInfo: types.map((type) => {
      const threshold = thresholds.get(type);
      const normalClaims = claimedDaySet(claimedAwards, type);
      const continuousClaims = claimedDaySet(claimedContinuousAwards, type);
      let chargeDayNum = 0;
      for (let day = 1; day <= Math.min(today, DAILY_RECHARGE_EVENT_DAYS); day += 1) {
        if (Math.max(0, int(amountByDay[String(day)])) >= threshold) chargeDayNum += 1;
        else chargeDayNum = 0;
      }
      const rewards = (Array.isArray(awardRows) ? awardRows : [])
        .filter((row) => int(row.Plan) === DAILY_RECHARGE_PLAN && int(row.Type) === type)
        .sort((a, b) => int(a.Day) - int(b.Day));
      return {
        type,
        chargeDayNum,
        award: rewards.map((row) => {
          const day = int(row.Day);
          const charged = day <= today && Math.max(0, int(amountByDay[String(day)])) >= threshold;
          return { day, status: normalClaims.has(day) ? 2 : charged ? 1 : 0 };
        }),
        award2: rewards.filter((row) => String(row.Award2 || '').trim()).map((row) => {
          const day = int(row.Day);
          return { day, status: continuousClaims.has(day) ? 2 : day <= chargeDayNum ? 1 : 0 };
        }),
      };
    }),
  };
}

function grantConfiguredRewards(account, rewards, itemTemplates, bagCapacity, now) {
  const parsed = parsePackItems(rewards);
  if (!parsed) return { ok: false, reason: 'invalid-reward-data' };
  const working = {
    ...account,
    gameState: JSON.parse(JSON.stringify(account.gameState || {})),
  };
  const deliveries = [];
  for (const reward of parsed) {
    const delivery = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return delivery;
    deliveries.push(delivery);
  }
  account.gameState = working.gameState;
  return { ok: true, deliveries };
}

function claimDailyRechargeAward(account, { type, day, continuous = false } = {}, {
  dayChargeRows = [],
  awardRows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  realmClock = null,
} = {}) {
  const rewardType = int(type, -1);
  const rewardDay = int(day, -1);
  const period = dailyRechargePeriod(now, realmClock);
  if (!account || ![...dailyRechargeThresholds(dayChargeRows).keys()].includes(rewardType)
    || rewardDay < 1 || rewardDay > DAILY_RECHARGE_EVENT_DAYS || rewardDay > period.day) {
    return { ok: false, reason: 'invalid-daily-recharge-award' };
  }
  const template = (Array.isArray(awardRows) ? awardRows : []).find((row) => (
    int(row.Plan) === DAILY_RECHARGE_PLAN && int(row.Type) === rewardType && int(row.Day) === rewardDay
  ));
  if (!template) return { ok: false, reason: 'daily-recharge-award-not-configured' };

  const current = hotEventsState(account.gameState || {}, now, realmClock);
  const claimedSource = continuous ? current.claimedContinuousAwards : current.claimedAwards;
  const claimed = claimedDaySet(claimedSource, rewardType);
  if (claimed.has(rewardDay)) return { ok: false, reason: 'daily-recharge-award-already-claimed' };
  const amountByDay = current.amountByDay;
  const threshold = dailyRechargeThresholds(dayChargeRows).get(rewardType);
  if (continuous) {
    const progress = dailyRechargeState(account, dayChargeRows, awardRows, now, realmClock)
      .chargeTypeInfo.find((info) => info.type === rewardType);
    if (!progress || progress.chargeDayNum < rewardDay) {
      return { ok: false, reason: 'daily-recharge-continuous-reward-locked' };
    }
  } else if (Math.max(0, int(amountByDay[String(rewardDay)])) < threshold) {
    return { ok: false, reason: 'daily-recharge-threshold-not-met' };
  }

  const rewardItems = continuous ? template.Award2 : template.Award;
  const granted = grantConfiguredRewards(account, rewardItems, itemTemplates, bagCapacity, now);
  if (!granted.ok) return granted;

  const state = hotEventsState(account.gameState || {}, now, realmClock);
  const nextClaims = { ...(continuous ? state.claimedContinuousAwards : state.claimedAwards) };
  nextClaims[String(rewardType)] = [...claimed, rewardDay].sort((a, b) => a - b);
  const gameState = { ...account.gameState };
  gameState.hotEvents = {
    ...state.root,
    dailyRecharge: {
      ...state.stored,
      periodKey: period.periodKey,
      amountByDay: { ...state.amountByDay },
      claimedAwards: continuous ? { ...state.claimedAwards } : nextClaims,
      claimedContinuousAwards: continuous ? nextClaims : { ...state.claimedContinuousAwards },
    },
  };
  account.gameState = gameState;
  return { ok: true, type: rewardType, day: rewardDay, continuous, deliveries: granted.deliveries };
}

function lordPrivilegeCardState(account, awardRows = [], now = Date.now()) {
  const card = account && account.gameState && account.gameState.lordPrivilegeCard || {};
  const purchased = card.periodKey === localMonthKey(now);
  const planRows = (Array.isArray(awardRows) ? awardRows : [])
    .filter((row) => int(row.Plan) === LORD_PRIVILEGE_PLAN);
  const maxDay = planRows.reduce((maximum, row) => Math.max(maximum, int(row.Day)), 0);
  return {
    state: purchased ? 1 : 0,
    receiveDay: purchased ? Math.max(0, Math.min(maxDay, int(card.receiveDay))) : 0,
    betweenDay: purchased ? Math.max(0, Math.min(maxDay, currentDayOfMonth(now))) : 0,
  };
}

function claimLordPrivilegeCard(account, awardRows = [], {
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
} = {}) {
  const state = account && account.gameState || {};
  const card = state.lordPrivilegeCard && typeof state.lordPrivilegeCard === 'object'
    ? state.lordPrivilegeCard : {};
  if (card.periodKey !== localMonthKey(now)) return { ok: false, reason: 'lord-privilege-card-not-purchased' };
  const rows = (Array.isArray(awardRows) ? awardRows : [])
    .filter((row) => int(row.Plan) === LORD_PRIVILEGE_PLAN)
    .sort((a, b) => int(a.Day) - int(b.Day));
  const eligibleDay = Math.min(rows.reduce((maximum, row) => Math.max(maximum, int(row.Day)), 0), currentDayOfMonth(now));
  const receiveDay = Math.max(0, int(card.receiveDay));
  if (eligibleDay <= receiveDay) return { ok: false, reason: 'lord-privilege-card-no-reward-available' };

  const working = { ...account, gameState: JSON.parse(JSON.stringify(state)) };
  const deliveries = [];
  for (const row of rows) {
    const day = int(row.Day);
    if (day <= receiveDay || day > eligibleDay) continue;
    const delivery = grantVipPackItem(working, {
      itemId: int(row.ItemId),
      count: int(row.Count),
      isBind: true,
    }, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return delivery;
    deliveries.push(delivery);
  }
  working.gameState.lordPrivilegeCard = {
    ...card,
    periodKey: localMonthKey(now),
    receiveDay: eligibleDay,
  };
  account.gameState = working.gameState;
  return { ok: true, receiveDay: eligibleDay, betweenDay: eligibleDay, deliveries };
}

module.exports = {
  DAILY_RECHARGE_ACTIVE_ID,
  LORD_PRIVILEGE_ACTIVE_ID,
  claimDailyRechargeAward,
  claimLordPrivilegeCard,
  dailyRechargePeriod,
  dailyRechargeState,
  localMonthKey,
  lordPrivilegeCardState,
  recordDailyRechargeAmount,
};
