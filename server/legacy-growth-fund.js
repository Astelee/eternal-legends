'use strict';

const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_CURRENCY = 0x7fffffff;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function nonNegative(value) {
  return Math.max(0, Math.min(MAX_CURRENCY, integer(value)));
}

function parsePositiveList(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return [];
  const parts = String(value).split('|');
  if (!parts.length || parts.some((part) => !/^\d+$/.test(part.trim()))) return [];
  return parts.map((part) => integer(part, 0));
}

function growthFundSchedule(row) {
  const grades = parsePositiveList(row && row.Para2);
  const amounts = parsePositiveList(row && row.Para3);
  const initialAmount = integer(row && row.Para1, 0);
  if (!row || Number(row.ProductType) !== 3 || initialAmount <= 0
    || grades.length === 0 || grades.length !== amounts.length
    || grades.some((grade) => grade <= 0)
    || amounts.some((amount) => amount <= 0)
    || new Set(grades).size !== grades.length) {
    return null;
  }
  return {
    initialAmount,
    rewards: grades.map((grade, index) => ({ grade, amount: amounts[index] }))
      .sort((left, right) => left.grade - right.grade),
  };
}

function normalizeLegacyGrowthFund(value = {}) {
  const claimedGrades = [...new Set((Array.isArray(value && value.claimedGrades)
    ? value.claimedGrades : [])
    .map((grade) => integer(grade, -1))
    .filter((grade) => grade >= 0))].sort((left, right) => left - right);
  return {
    purchased: Boolean(value && value.purchased),
    purchasedAt: Math.max(0, integer(value && value.purchasedAt, 0)),
    claimedGrades,
  };
}

function legacyGrowthFundState(account) {
  return normalizeLegacyGrowthFund(account && account.gameState && account.gameState.legacyGrowthFund);
}

function legacyGrowthFundSnapshot(account, schedule) {
  const state = legacyGrowthFundState(account);
  const claimed = new Set(state.claimedGrades);
  const fundMsg = (schedule && Array.isArray(schedule.rewards) ? schedule.rewards : []).map(({ grade }) => ({
    grade,
    status: claimed.has(grade) ? 3 : (state.purchased && integer(account && account.grade) >= grade ? 2 : 1),
  }));
  const recNum = state.claimedGrades.reduce((total, grade) => {
    if (grade === 0) return total + (schedule ? schedule.initialAmount : 0);
    const reward = schedule && schedule.rewards.find((entry) => entry.grade === grade);
    return total + (reward ? reward.amount : 0);
  }, 0);
  return {
    fundMsg,
    isPay: !state.purchased ? 1 : (claimed.has(0) ? 4 : 2),
    recNum: nonNegative(recNum),
    isOpen: 1,
  };
}

function markLegacyGrowthFundPurchased(account, now = Date.now()) {
  if (!account || !account.gameState) return false;
  const prior = legacyGrowthFundState(account);
  if (prior.purchased) return false;
  account.gameState = {
    ...account.gameState,
    legacyGrowthFund: { purchased: true, purchasedAt: Math.max(0, integer(now)), claimedGrades: [] },
  };
  return true;
}

function claimLegacyGrowthFundReward(account, gradeValue, schedule) {
  const grade = integer(gradeValue, -1);
  const state = legacyGrowthFundState(account);
  if (!account || !account.gameState || !schedule || ![0, ...schedule.rewards.map((entry) => entry.grade)].includes(grade)) {
    return { ok: false, reason: 'invalid-grade', ...legacyGrowthFundSnapshot(account, schedule) };
  }
  if (!state.purchased) {
    return { ok: false, reason: 'fund-not-purchased', ...legacyGrowthFundSnapshot(account, schedule) };
  }
  if (grade > 0 && integer(account.grade) < grade) {
    return { ok: false, reason: 'level-locked', ...legacyGrowthFundSnapshot(account, schedule) };
  }
  if (state.claimedGrades.includes(grade)) {
    return { ok: false, reason: 'already-claimed', ...legacyGrowthFundSnapshot(account, schedule) };
  }

  const reward = grade === 0
    ? { grade: 0, amount: schedule.initialAmount }
    : schedule.rewards.find((entry) => entry.grade === grade);
  if (!reward || nonNegative(account.gameState.boundBalens ?? account.gameState.giftToken) + reward.amount > SAFE_CURRENCY_CAP) {
    return { ok: false, reason: 'currency-limit', ...legacyGrowthFundSnapshot(account, schedule) };
  }

  const claimedGrades = [...state.claimedGrades, grade].sort((left, right) => left - right);
  account.gameState = {
    ...account.gameState,
    boundBalens: nonNegative(account.gameState.boundBalens ?? account.gameState.giftToken) + reward.amount,
    legacyGrowthFund: {
      purchased: true,
      purchasedAt: state.purchasedAt,
      claimedGrades,
    },
  };
  return {
    ok: true,
    reason: 'claimed',
    grade,
    amount: reward.amount,
    ...legacyGrowthFundSnapshot(account, schedule),
  };
}

module.exports = {
  growthFundSchedule,
  normalizeLegacyGrowthFund,
  legacyGrowthFundState,
  legacyGrowthFundSnapshot,
  markLegacyGrowthFundPurchased,
  claimLegacyGrowthFundReward,
};
