'use strict';

const MAX_PROTO_INT = 0x7fffffff;
const STAR_BAG_BASE_CAPACITY = 8;
const STAR_BAG_MAX_CAPACITY = 16;
const STAR_BAG_PURCHASE_STEP = 4;

function nonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(MAX_PROTO_INT, Math.floor(number));
}

function starBagBonusSlots(account) {
  const state = account && account.gameState || {};
  const maxBonus = STAR_BAG_MAX_CAPACITY - STAR_BAG_BASE_CAPACITY;
  const current = nonNegativeInt(state.starCount);
  return Math.min(maxBonus, Math.floor(current / STAR_BAG_PURCHASE_STEP) * STAR_BAG_PURCHASE_STEP);
}

function purchaseStarBagExpansion(account, request, pricePerStep = 200) {
  if (!account) return { ok: false, reason: 'account-missing' };

  const state = account.gameState || {};
  const currentBonus = starBagBonusSlots(account);
  const payType = Number(request && request.payType);
  if (payType !== 0 && payType !== 1) {
    return { ok: false, reason: 'invalid-pay-type', currentBonus };
  }
  if (currentBonus >= STAR_BAG_MAX_CAPACITY - STAR_BAG_BASE_CAPACITY) {
    return { ok: false, reason: 'bag-limit-reached', currentBonus };
  }

  const unitPrice = nonNegativeInt(pricePerStep);
  const cost = Math.min(MAX_PROTO_INT,
    (Math.floor(currentBonus / STAR_BAG_PURCHASE_STEP) + 1) * unitPrice);
  if (!Number.isSafeInteger(cost) || cost <= 0) {
    return { ok: false, reason: 'invalid-cost', currentBonus };
  }

  let balens = nonNegativeInt(state.balens ?? state.point);
  let boundBalens = nonNegativeInt(state.boundBalens ?? state.giftToken);
  let boundSpent = 0;
  if (payType === 0) {
    boundSpent = Math.min(boundBalens, cost);
    const regularDue = cost - boundSpent;
    if (balens < regularDue) {
      return {
        ok: false, reason: 'insufficient-balens', currentBonus, cost,
        balens, boundBalens, regularDue,
      };
    }
    boundBalens -= boundSpent;
    balens -= regularDue;
  } else {
    if (balens < cost) {
      return { ok: false, reason: 'insufficient-balens', currentBonus, cost, balens, boundBalens };
    }
    balens -= cost;
  }

  const starCount = currentBonus + STAR_BAG_PURCHASE_STEP;
  account.gameState = { ...state, starCount, balens, boundBalens };
  return {
    ok: true,
    previousBonus: currentBonus,
    currentBonus: starCount,
    capacity: STAR_BAG_BASE_CAPACITY + starCount,
    cost,
    payType,
    boundSpent,
    balensSpent: cost - boundSpent,
    balens,
    boundBalens,
  };
}

module.exports = {
  STAR_BAG_BASE_CAPACITY,
  STAR_BAG_MAX_CAPACITY,
  STAR_BAG_PURCHASE_STEP,
  starBagBonusSlots,
  purchaseStarBagExpansion,
};
