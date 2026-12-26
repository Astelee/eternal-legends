'use strict';

const FASHION_SON_TYPES = new Set([109, 110, 111, 112]);

function fashionShopRows(shopRows, itemTemplates) {
  return (Array.isArray(shopRows) ? shopRows : []).filter((row) => {
    const template = itemTemplates && itemTemplates.get(Number(row && row.ItemId));
    return template && Number(template.MasterType) === 1
      && FASHION_SON_TYPES.has(Number(template.SonType));
  });
}

function fashionShopPurchase(account, request, options = {}) {
  const entries = Array.isArray(request && request.buyInfos) ? request.buyInfos : [];
  const base = {
    ok: false,
    result: 5,
    reason: 'invalid-fashion-shop-request',
    goodId: Number(entries[0] && entries[0].goodId) || 0,
    count: Number(entries[0] && entries[0].count) || 0,
  };
  if (entries.length !== 1) return base;
  if (!account || !account.userId) return { ...base, result: 2, reason: 'account-not-found' };

  const eligibleRows = fashionShopRows(options.shopRows, options.itemTemplates);
  const nativePurchase = options.nativeShopPurchase;
  if (typeof nativePurchase !== 'function') {
    return { ...base, result: 5, reason: 'fashion-shop-purchase-handler-unavailable' };
  }

  // Fashion purchases use the release catalogue and the same validated price,
  // limits, wallet, bag, and full-bag mail rules as the native shop. The
  // bundled release currently has no eligible fashion offers, so unknown or
  // non-fashion IDs are rejected without charging the character.
  return nativePurchase(account, {
    buyInfo: entries[0],
    payType: Number(request.payType) || 0,
  }, { ...options, shopRows: eligibleRows });
}

function fashionShopPurchaseResponse(request, purchase) {
  const source = Array.isArray(request && request.buyInfos) ? request.buyInfos : [];
  const accepted = Boolean(purchase && purchase.ok);
  const resultCode = Number(purchase && purchase.result) || 5;
  return {
    buyInfos: source.map((entry) => ({
      ...(entry || {}),
      result: resultCode,
    })),
    result: accepted,
    payType: Number(request && request.payType) || 0,
  };
}

module.exports = { fashionShopRows, fashionShopPurchase, fashionShopPurchaseResponse };
