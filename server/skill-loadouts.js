'use strict';

const SECOND_SKILL_UNLOCK_MIN_LEVEL = 38;
const SECOND_SKILL_UNLOCK_REQUEST_CODE = 8479;
const THIRD_SKILL_UNLOCK_REQUEST_CODE = 8482;
const CHANGE_SKILL_REQUEST_CODE = 8480;
const DEFAULT_SECOND_SKILL_COST = 600;
const DEFAULT_THIRD_SKILL_COST = 600;

function skillLoadoutState(account) {
  const gameState = account && account.gameState || {};
  const index = Number(gameState.skillIndex);
  const secondUnlocked = gameState.doubleSkillUnlocked === true
    || Number(gameState.doubleSkillUnlocked) === 1;
  const thirdUnlocked = gameState.thirdSkillUnlocked === true
    || Number(gameState.thirdSkillUnlocked) === 1
    || gameState.isActiveThird === true || Number(gameState.isActiveThird) === 1;
  return {
    index: Number.isInteger(index) && index >= 0 && index <= 2 ? index : 0,
    secondUnlocked,
    thirdUnlocked,
  };
}

function unlockSecondSkill(account, request, cost = DEFAULT_SECOND_SKILL_COST) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = skillLoadoutState(account);
  if (state.secondUnlocked) return { ok: true, alreadyUnlocked: true, cost: 0 };
  if (Number(account.grade) < SECOND_SKILL_UNLOCK_MIN_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }

  const payType = Number(request && request.payType);
  if (payType !== 0 && payType !== 1) return { ok: false, reason: 'invalid-payment-type' };
  const price = Math.max(0, Math.floor(Number(cost) || 0));
  const gameState = account.gameState || {};
  let balens = Math.max(0, Math.floor(Number(gameState.balens) || 0));
  let boundBalens = Math.max(0, Math.floor(Number(gameState.boundBalens) || 0));
  let boundSpent = 0;
  if (payType === 0) {
    boundSpent = Math.min(boundBalens, price);
    boundBalens -= boundSpent;
    balens -= price - boundSpent;
  } else {
    balens -= price;
  }
  if (balens < 0) return { ok: false, reason: 'not-enough-balens', cost: price };

  account.gameState = {
    ...gameState,
    doubleSkillUnlocked: true,
    skillIndex: 0,
    balens,
    boundBalens,
  };
  return {
    ok: true,
    cost: price,
    boundSpent,
    balensSpent: price - boundSpent,
  };
}

function unlockThirdSkill(account, request, cost = DEFAULT_THIRD_SKILL_COST) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = skillLoadoutState(account);
  if (state.thirdUnlocked) return { ok: true, alreadyUnlocked: true, cost: 0 };
  if (Number(account.grade) < SECOND_SKILL_UNLOCK_MIN_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }

  const payType = Number(request && request.payType);
  if (payType !== 0 && payType !== 1) return { ok: false, reason: 'invalid-payment-type' };
  const price = Math.max(0, Math.floor(Number(cost) || 0));
  const gameState = account.gameState || {};
  let balens = Math.max(0, Math.floor(Number(gameState.balens) || 0));
  let boundBalens = Math.max(0, Math.floor(Number(gameState.boundBalens) || 0));
  let boundSpent = 0;
  if (payType === 0) {
    boundSpent = Math.min(boundBalens, price);
    boundBalens -= boundSpent;
    balens -= price - boundSpent;
  } else {
    balens -= price;
  }
  if (balens < 0) return { ok: false, reason: 'not-enough-balens', cost: price };

  account.gameState = { ...gameState, thirdSkillUnlocked: true, balens, boundBalens };
  return { ok: true, cost: price, boundSpent, balensSpent: price - boundSpent };
}

function switchSkillLoadout(account, requestedIndex, allowThird = false) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const index = Number(requestedIndex);
  if (!Number.isInteger(index) || index < 0 || index > 2) {
    return { ok: false, reason: 'invalid-skill-index' };
  }
  if (index === 2 && !allowThird) return { ok: false, reason: 'third-skill-unavailable-in-client-version' };
  const state = skillLoadoutState(account);
  if (index === 1 && Number(account.grade) < SECOND_SKILL_UNLOCK_MIN_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }
  if (index === 1 && !state.secondUnlocked) {
    return { ok: false, reason: 'second-skill-locked' };
  }
  if (index === 2 && Number(account.grade) < SECOND_SKILL_UNLOCK_MIN_LEVEL) {
    return { ok: false, reason: 'character-level-too-low' };
  }
  if (index === 2 && !state.thirdUnlocked) {
    return { ok: false, reason: 'third-skill-locked' };
  }
  account.gameState = { ...(account.gameState || {}), skillIndex: index };
  return { ok: true, index };
}

module.exports = {
  SECOND_SKILL_UNLOCK_MIN_LEVEL,
  SECOND_SKILL_UNLOCK_REQUEST_CODE,
  THIRD_SKILL_UNLOCK_REQUEST_CODE,
  CHANGE_SKILL_REQUEST_CODE,
  DEFAULT_SECOND_SKILL_COST,
  DEFAULT_THIRD_SKILL_COST,
  skillLoadoutState,
  unlockSecondSkill,
  unlockThirdSkill,
  switchSkillLoadout,
};
