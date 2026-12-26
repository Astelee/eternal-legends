'use strict';

const { vipGradeForExperience } = require('./online-rewards');

const MAX_CURRENCY = 0x7fffffff;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function usdPriceCents(value) {
  const match = String(value ?? '').trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return 0;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
}

function localRechargeProducts(rows = []) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row && row.ProductType) === 1
      && String(row && row.MoneyType || '').toUpperCase() === 'USD')
    .map((row) => {
      const priceCents = usdPriceCents(row.MoneyNum);
      const balens = integer(row.Para2);
      const vipExperience = integer(row.VIPEx);
      const productId = String(row.ProductId || '').trim();
      if (!productId || priceCents <= 0 || balens <= 0 || vipExperience < 0) return null;
      return {
        productId,
        name: String(row.ProductName_en || row.ProductName || `${balens} Balens`),
        description: String(row.ProductDesc || ''),
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        balens,
        vipExperience,
        unsettledFreePoint: Math.max(0, integer(row.FreePoint)),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.priceCents - b.priceCents || a.productId.localeCompare(b.productId));
}

function purchaseLocalRecharge(account, product, {
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || !product || typeof product !== 'object') {
    return { ok: false, reason: 'invalid-purchase' };
  }
  const adminCoins = Math.max(0, integer(account.adminCoins));
  const cost = integer(product.adminCoinsCost, -1);
  const balens = integer(product.balens, -1);
  const vipExperience = integer(product.vipExperience, -1);
  if (cost <= 0 || balens <= 0 || vipExperience < 0) {
    return { ok: false, reason: 'invalid-product' };
  }
  if (adminCoins < cost) {
    return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: adminCoins };
  }

  const gameState = { ...(account.gameState || {}) };
  const currentBalens = Math.max(0, integer(gameState.balens ?? gameState.point));
  const currentRecharge = Math.max(0, integer(gameState.rechargedBalens));
  const currentVipExperience = Math.max(0, integer(gameState.vipGp ?? gameState.vipExp));
  if (currentBalens + balens > MAX_CURRENCY
    || currentRecharge + balens > MAX_CURRENCY
    || currentVipExperience + vipExperience > MAX_CURRENCY) {
    return { ok: false, reason: 'currency-limit' };
  }

  const nextVipExperience = currentVipExperience + vipExperience;
  gameState.balens = currentBalens + balens;
  gameState.rechargedBalens = currentRecharge + balens;
  gameState.vipGp = nextVipExperience;
  gameState.vipGrade = vipGradeForExperience(nextVipExperience, vipGradeThresholds);
  gameState.firstCharge = true;
  if (!Number.isFinite(Number(gameState.firstChargeAt)) || Number(gameState.firstChargeAt) <= 0) {
    gameState.firstChargeAt = now;
  }
  if (!Array.isArray(gameState.firstRechargeClaimedDays)) gameState.firstRechargeClaimedDays = [];

  account.adminCoins = adminCoins - cost;
  account.gameState = gameState;
  return {
    ok: true,
    balance: account.adminCoins,
    product: { ...product },
    balances: {
      balens: gameState.balens,
      rechargedBalens: gameState.rechargedBalens,
      vipExperience: gameState.vipGp,
      vipGrade: gameState.vipGrade,
    },
  };
}

module.exports = { localRechargeProducts, purchaseLocalRecharge, usdPriceCents };
