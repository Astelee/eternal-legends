'use strict';

const MAX_PROTO_INT = 0x7fffffff;

function nonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(MAX_PROTO_INT, Math.floor(number));
}

function playerBagBonusSlots(account, maxPurchasedSlots = 370) {
  const state = account && account.gameState || {};
  return Math.min(nonNegativeInt(maxPurchasedSlots), nonNegativeInt(state.bagCount));
}

function playerBagCapacity(account, baseSlots = 100, maxPurchasedSlots = 370) {
  return Math.min(MAX_PROTO_INT, nonNegativeInt(baseSlots)
    + playerBagBonusSlots(account, maxPurchasedSlots));
}

function purchasePlayerBagRows(account, request, {
  baseSlots = 100,
  maxPurchasedSlots = 370,
  slotsPerRow = 5,
  pricePerRow = 20,
} = {}) {
  if (!account) return { ok: false, reason: 'account-missing' };

  const rowCount = Number(request && request.property1);
  const payType = Number(request && request.payType);
  const rowSize = Math.max(1, nonNegativeInt(slotsPerRow));
  const maxExtra = nonNegativeInt(maxPurchasedSlots);
  const currentExtra = playerBagBonusSlots(account, maxExtra);
  const currentRows = Math.floor(currentExtra / rowSize);
  if (!Number.isSafeInteger(rowCount) || rowCount <= 0) {
    return { ok: false, reason: 'invalid-row-count', currentExtra };
  }
  if (payType !== 0 && payType !== 1) {
    return { ok: false, reason: 'invalid-pay-type', currentExtra };
  }

  const slotsToAdd = rowCount * rowSize;
  if (!Number.isSafeInteger(slotsToAdd) || slotsToAdd > maxExtra - currentExtra) {
    return { ok: false, reason: 'bag-limit-reached', currentExtra };
  }

  const unitPrice = nonNegativeInt(pricePerRow);
  let cost = 0;
  for (let index = 0; index < rowCount; index += 1) {
    cost += Math.min(currentRows + index + 1, 10) * unitPrice;
    if (!Number.isSafeInteger(cost) || cost > MAX_PROTO_INT) {
      return { ok: false, reason: 'invalid-cost', currentExtra };
    }
  }

  const state = { ...(account.gameState || {}) };
  let balens = nonNegativeInt(state.balens ?? state.point);
  let boundBalens = nonNegativeInt(state.boundBalens ?? state.giftToken);
  let boundSpent = 0;
  if (payType === 0) {
    boundSpent = Math.min(boundBalens, cost);
    const regularDue = cost - boundSpent;
    if (balens < regularDue) {
      return {
        ok: false, reason: 'insufficient-balens', currentExtra, cost,
        balens, boundBalens, regularDue,
      };
    }
    boundBalens -= boundSpent;
    balens -= regularDue;
  } else {
    if (balens < cost) {
      return { ok: false, reason: 'insufficient-balens', currentExtra, cost, balens, boundBalens };
    }
    balens -= cost;
  }

  account.gameState = {
    ...state,
    bagCount: currentExtra + slotsToAdd,
    balens,
    boundBalens,
  };
  return {
    ok: true,
    rows: rowCount,
    slotsAdded: slotsToAdd,
    previousExtra: currentExtra,
    currentExtra: currentExtra + slotsToAdd,
    bagCapacity: playerBagCapacity(account, baseSlots, maxExtra),
    cost,
    payType,
    boundSpent,
    balensSpent: cost - boundSpent,
    balens,
    boundBalens,
  };
}

module.exports = {
  playerBagBonusSlots,
  playerBagCapacity,
  purchasePlayerBagRows,
};
