'use strict';

const { localRechargeProducts, purchaseLocalRecharge, usdPriceCents } = require('./recharge-system');
const { grantVipPackItem, parsePackItems } = require('./vip-system');
const { growthFundSchedule, legacyGrowthFundState, markLegacyGrowthFundPurchased } = require('./legacy-growth-fund');
const { localMonthKey, recordDailyRechargeAmount } = require('./hot-events');
const { vipGradeForExperience } = require('./online-rewards');
const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_CURRENCY = 0x7fffffff;
const SUPPORTED_PACK_TYPES = new Set([4, 7, 8]);
const PACK_RESET_TIME_ZONE = 'Europe/Bucharest';
const PACK_DAILY_RESET_HOUR = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function string(value) {
  return String(value ?? '').trim();
}

function packResetDateKey(now = Date.now()) {
  const date = new Date(Number(now));
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PACK_RESET_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  let calendarDate = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day));
  if (Number(values.hour) < PACK_DAILY_RESET_HOUR) calendarDate -= DAY_MS;
  const resetDate = new Date(calendarDate);
  return `${resetDate.getUTCFullYear()}-${String(resetDate.getUTCMonth() + 1).padStart(2, '0')}-${String(resetDate.getUTCDate()).padStart(2, '0')}`;
}

function isoWeekKey(dateKey) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const weekYear = date.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(weekYear, 0, 4));
  const firstWeekday = firstThursday.getUTCDay() || 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() + 4 - firstWeekday);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return `${weekYear}-W${String(week).padStart(2, '0')}`;
}

function dayKey(now) {
  return packResetDateKey(now);
}

function promotionPeriodKey(type, now = Date.now()) {
  const resetDate = packResetDateKey(now);
  if (!resetDate) return '';
  if (type === 1) return `daily:${resetDate}`;
  if (type === 2) return `weekly:${isoWeekKey(resetDate)}`;
  if (type === 3) return `monthly:${resetDate.slice(0, 7)}`;
  return '';
}

function giftPackPurchaseKey(row, now = Date.now()) {
  const id = int(row && row.Id);
  const type = int(row && row.Type);
  const period = [1, 2, 3].includes(type) ? promotionPeriodKey(type, now) : '';
  return period ? `4:${id}:period:${period}` : `4:${id}`;
}

function dailyPackPurchaseKey(row) {
  const id = int(row && row.Id);
  return `7:${id > 0 ? id : string(row && row.ProductId)}`;
}

function configuredPurchaseLimit(row, fallback = 0) {
  if (!row || row.PurchaseLimit === undefined || row.PurchaseLimit === null || row.PurchaseLimit === '') {
    return fallback;
  }
  return Math.max(0, int(row.PurchaseLimit, fallback));
}

function packageRowsForType(productType, tables = {}) {
  if (productType === 4) return Array.isArray(tables.giftPackages) ? tables.giftPackages : [];
  if (productType === 7) return Array.isArray(tables.dailyGiftPackages) ? tables.dailyGiftPackages : [];
  if (productType === 8) return Array.isArray(tables.activityGiftPackages) ? tables.activityGiftPackages : [];
  return [];
}

function selectConfiguredPack(productId, productType, request, account, tables, now = Date.now()) {
  const templateId = int(request.templateId);
  const activeType = int(request.activeType);
  const grade = Math.max(1, int(account.grade, 1));
  let candidates = packageRowsForType(productType, tables).filter((row) => (
    string(row.ProductId) === productId
  ));
  if (templateId > 0) candidates = candidates.filter((row) => int(row.Id) === templateId);
  if (activeType > 0) {
    candidates = candidates.filter((row) => productType === 8
      ? int(row.ActiveType) === activeType : int(row.Type) === activeType);
  }
  candidates = candidates.filter((row) => {
    const requiredGrade = productType === 7 ? int(row.Level)
      : productType === 8 ? (int(row.GiftLevel) || int(row.NeedGrades)) : int(row.NeedGrades);
    return requiredGrade <= grade;
  });

  if (productType === 4) {
    const usage = (account.gameState && account.gameState.localShopPurchases || {}).lifetime || {};
    candidates = candidates.filter((row) => {
      const limit = configuredPurchaseLimit(row);
      return !limit || int(usage[giftPackPurchaseKey(row, now)]) < limit;
    });
    candidates.sort((a, b) => int(b.NeedGrades) - int(a.NeedGrades) || int(a.Id) - int(b.Id));
  } else if (productType === 7) {
    const purchaseState = account.gameState && account.gameState.localShopPurchases || {};
    const today = dayKey(now);
    const daily = purchaseState.daily && purchaseState.daily[today] || {};
    candidates = candidates.filter((row) => {
      const limit = configuredPurchaseLimit(row, 1) || 1;
      return int(daily[dailyPackPurchaseKey(row)]) < limit;
    });
    candidates.sort((a, b) => int(a.Level) - int(b.Level) || int(a.Id) - int(b.Id));
  }
  if (productType === 8 && candidates.length > 1) {
    candidates.sort((a, b) => int(a.ActiveType) - int(b.ActiveType) || int(a.Id) - int(b.Id));
  }
  return candidates.length === 1 || (productType !== 8 && candidates.length > 0)
    ? candidates[0] : null;
}

function localShopProductForRequest(request, account, { rechargeRows = [], now = Date.now(), ...tables } = {}) {
  if (!request || !account) return { ok: false, reason: 'invalid-purchase' };
  const productId = string(request.productId);
  if (!productId || int(request.count, 1) !== 1) return { ok: false, reason: 'invalid-purchase' };
  const recharge = rechargeRows.find((row) => string(row.ProductId) === productId);
  if (!recharge || string(recharge.MoneyType).toUpperCase() !== 'USD') {
    return { ok: false, reason: 'unsupported-product' };
  }
  const productType = int(recharge.ProductType);
  const priceCents = usdPriceCents(recharge.MoneyNum);
  if (priceCents <= 0) return { ok: false, reason: 'invalid-product' };

  if (productType === 1) {
    const product = localRechargeProducts([recharge])[0];
    return product ? { ok: true, product: { ...product, productType } }
      : { ok: false, reason: 'unsupported-product' };
  }
  if (productType === 9) {
    const vipExperience = int(recharge.VIPEx, -1);
    const hasOtherRewardFields = [recharge.Para1, recharge.Para2, recharge.Para3, recharge.Para4]
      .some((value) => int(value, 0) !== 0);
    if (!productId.startsWith('wartuneh5.godgift.') || vipExperience <= 0 || hasOtherRewardFields) {
      return { ok: false, reason: 'unsupported-angelic-benediction-product' };
    }
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName) || 'Guardian of Angels',
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
        vipExperience,
      },
    };
  }
  if (productType === 2) {
    const cardType = int(recharge.Para1, 0);
    if (cardType === 10) {
      const immediateRewards = parsePackItems(recharge.Para2);
      const dailyRewards = parsePackItems(recharge.Para3);
      const durationDays = int(recharge.Para4, -1);
      const saved = account.gameState && account.gameState.monthlyPasses
        && account.gameState.monthlyPasses['10'] || {};
      if (!productId.startsWith('wartuneh5.legendmonthpass.') || !immediateRewards
        || !immediateRewards.length || !dailyRewards || !dailyRewards.length || durationDays <= 0) {
        return { ok: false, reason: 'invalid-rare-weapon-monthly-pass-product' };
      }
      if (int(saved.expiresAt, 0) > Number(now)) {
        return { ok: false, reason: 'rare-weapon-monthly-pass-already-active' };
      }
      return {
        ok: true,
        product: {
          productId,
          name: string(recharge.ProductName_en || recharge.ProductName) || 'Might Weapon Monthly Pass',
          priceCents,
          priceUsd: (priceCents / 100).toFixed(2),
          adminCoinsCost: Math.ceil(priceCents / 100),
          productType,
          cardType,
          durationDays,
          immediateRewards,
          dailyRewards,
        },
      };
    }
    const immediateBalens = int(recharge.Para2, -1);
    const dailyBoundBalens = int(recharge.Para3, -1);
    const durationDays = int(recharge.Para4, -1);
    const card = account.gameState && account.gameState.monthlyPasses
      && account.gameState.monthlyPasses[String(cardType)] || {};
    if (!productId.startsWith('wartuneh5.monthlypass.') || ![1, 2].includes(cardType)
      || immediateBalens < 0 || dailyBoundBalens <= 0 || durationDays <= 0
      || int(recharge.VIPEx, -1) < 0) {
      return { ok: false, reason: 'invalid-monthly-pass-product' };
    }
    if (int(card.expiresAt, 0) > Number(now)) {
      return { ok: false, reason: 'monthly-pass-already-active' };
    }
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName)
          || (cardType === 1 ? 'Basic Monthly Pass' : 'Premium Monthly Pass'),
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
        cardType,
        immediateBalens,
        dailyBoundBalens,
        durationDays,
        vipExperience: int(recharge.VIPEx),
      },
    };
  }
  if (productType === 5) {
    const passContext = tables.legacyPassContext;
    const cardTier = int(recharge.Para1, 0);
    if (!passContext || !int(passContext.passIndex) || Number(passContext.state) !== 1
      || ![1, 2].includes(cardTier)) {
      return { ok: false, reason: 'welfare-pass-not-active' };
    }
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName) || 'Welfare Pass Card',
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
        passIndex: int(passContext.passIndex),
        passCardTier: cardTier,
        vipExperience: Math.max(0, int(recharge.VIPEx)),
      },
    };
  }
  if (productType === 10) {
    if (!productId.startsWith('wartuneh5.privilegecard.') || int(recharge.VIPEx, -1) < 0) {
      return { ok: false, reason: 'unsupported-product' };
    }
    const card = account.gameState && account.gameState.lordPrivilegeCard || {};
    if (card.periodKey === localMonthKey()) return { ok: false, reason: 'lord-privilege-card-already-purchased' };
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName) || 'Lord Privilege Card',
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
        vipExperience: int(recharge.VIPEx),
      },
    };
  }
  if (productType === 3) {
    if (!growthFundSchedule(recharge)) return { ok: false, reason: 'invalid-growth-fund-data' };
    if (legacyGrowthFundState(account).purchased) return { ok: false, reason: 'growth-fund-already-purchased' };
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName) || 'Growth Fund',
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
      },
    };
  }
  if (productType === 100) {
    const starPoints = int(recharge.Para2, -1);
    if (!productId.includes('.starcoins.') || starPoints <= 0 || int(recharge.VIPEx, 0) !== 0) {
      return { ok: false, reason: 'unsupported-star-coin-product' };
    }
    return {
      ok: true,
      product: {
        productId,
        name: string(recharge.ProductName_en || recharge.ProductName) || `${starPoints} Star Coins`,
        priceCents,
        priceUsd: (priceCents / 100).toFixed(2),
        adminCoinsCost: Math.ceil(priceCents / 100),
        productType,
        starPoints,
        unsettledFreePoint: Math.max(0, int(recharge.FreePoint)),
      },
    };
  }
  if (!SUPPORTED_PACK_TYPES.has(productType)) return { ok: false, reason: 'unsupported-product' };

  const pack = selectConfiguredPack(productId, productType, request, account, tables, now);
  if (!pack) return { ok: false, reason: 'pack-unavailable' };
  const seasonPassUnlock = productType === 8 && int(pack.ActiveType) === 1002
    && int(pack.Id) === 100115 && !string(pack.Item);
  const rewards = seasonPassUnlock ? [] : parsePackItems(pack.Item);
  if (!rewards) return { ok: false, reason: 'invalid-pack-data' };
  if (!seasonPassUnlock && rewards.length === 0) {
    return { ok: false, reason: 'empty-pack-rewards' };
  }
  return {
    ok: true,
    product: {
      productId,
      name: string(recharge.ProductName_en || recharge.ProductName) || `Local pack ${int(pack.Id)}`,
      priceCents,
      priceUsd: (priceCents / 100).toFixed(2),
      adminCoinsCost: Math.ceil(priceCents / 100),
      productType,
      packId: int(pack.Id),
      activeType: int(pack.ActiveType),
      seasonPassUnlock,
      seasonPassLinkId: 0,
      issue: int(pack.Issue),
      packType: int(pack.Type),
      purchaseLimit: configuredPurchaseLimit(pack, productType === 7 ? 1 : 0),
      requiredGrade: productType === 7 ? int(pack.Level)
        : productType === 8 ? (int(pack.GiftLevel) || int(pack.NeedGrades)) : int(pack.NeedGrades),
      pack,
      rewards,
    },
  };
}

function purchaseKey(product, now = Date.now()) {
  const key = product.productType === 4
    ? giftPackPurchaseKey(product.pack || { Id: product.packId, Type: product.packType }, now)
    : product.productType === 7 ? dailyPackPurchaseKey(product.pack || { Id: product.packId, ProductId: product.productId })
      : `8:${product.activeType}:${product.issue}:${product.packId}`;
  const calendarCycleKey = string(product.calendarCycleKey);
  return calendarCycleKey ? `${key}:calendar:${calendarCycleKey}` : key;
}

function trackPaidPurchase(account, product, result, now, realmClock = null) {
  if (result && result.ok && int(product && product.priceCents) > 0) {
    recordDailyRechargeAmount(account, product.priceCents, now, realmClock);
  }
  return result;
}

function purchaseLocalShopProduct(account, product, {
  vipGradeThresholds = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  realmClock = null,
} = {}) {
  if (!account || !product || typeof product !== 'object') return { ok: false, reason: 'invalid-purchase' };
  if (product.productType === 1) {
    const purchase = purchaseLocalRecharge(account, product, { vipGradeThresholds, now });
    return trackPaidPurchase(account, product, purchase, now, realmClock);
  }
  if (int(product.productType) === 9) {
    const coinBalance = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    const vipExperience = int(product.vipExperience, -1);
    if (cost <= 0 || vipExperience <= 0) return { ok: false, reason: 'invalid-product' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    const gameState = JSON.parse(JSON.stringify(account.gameState || {}));
    const currentVipExperience = Math.max(0, int(gameState.vipGp ?? gameState.vipExp));
    if (currentVipExperience + vipExperience > SAFE_CURRENCY_CAP) return { ok: false, reason: 'currency-limit' };
    const nextVipExperience = currentVipExperience + vipExperience;
    gameState.vipGp = nextVipExperience;
    if (gameState.vipExp !== undefined) gameState.vipExp = nextVipExperience;
    gameState.vipGrade = vipGradeForExperience(nextVipExperience, vipGradeThresholds);
    account.adminCoins = coinBalance - cost;
    account.gameState = gameState;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(gameState.gold)),
        balens: Math.max(0, int(gameState.balens ?? gameState.point)),
        boundBalens: Math.max(0, int(gameState.boundBalens ?? gameState.giftToken)),
        vipExperience: nextVipExperience,
        vipGrade: gameState.vipGrade,
      },
      deliveries: [],
    }, now);
  }
  if (int(product.productType) === 2) {
    const coinBalance = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    const cardType = int(product.cardType, 0);
    const immediateBalens = int(product.immediateBalens, -1);
    const dailyBoundBalens = int(product.dailyBoundBalens, -1);
    const durationDays = int(product.durationDays, -1);
    const vipExperience = int(product.vipExperience, -1);
    const previous = account.gameState && account.gameState.monthlyPasses
      && account.gameState.monthlyPasses[String(cardType)] || {};
    if (cardType === 10) {
      const immediateRewards = Array.isArray(product.immediateRewards) ? product.immediateRewards : [];
      const dailyRewards = Array.isArray(product.dailyRewards) ? product.dailyRewards : [];
      const durationDays = int(product.durationDays, -1);
      if (cost <= 0 || immediateRewards.length === 0 || dailyRewards.length === 0 || durationDays <= 0) {
        return { ok: false, reason: 'invalid-product' };
      }
      if (int(previous.expiresAt, 0) > now) return { ok: false, reason: 'rare-weapon-monthly-pass-already-active' };
      if (coinBalance < cost) {
        return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
      }
      const working = { ...account, gameState: JSON.parse(JSON.stringify(account.gameState || {})) };
      const deliveries = [];
      for (const reward of immediateRewards) {
        const delivery = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
        if (!delivery.ok) return delivery;
        deliveries.push(delivery);
      }
      const passes = { ...(working.gameState.monthlyPasses || {}) };
      passes['10'] = {
        cardType: 10,
        purchasedAt: now,
        expiresAt: now + durationDays * 86_400_000,
        lastClaimDate: '',
      };
      const nextVipExperience = Math.max(0,
        int(working.gameState.vipGp ?? working.gameState.vipExp));
      working.gameState = {
        ...working.gameState,
        monthlyPasses: passes,
        vipGrade: vipGradeForExperience(nextVipExperience, vipGradeThresholds),
      };
      account.adminCoins = coinBalance - cost;
      account.gameState = working.gameState;
      return trackPaidPurchase(account, product, {
        ok: true,
        balance: account.adminCoins,
        product: { ...product, immediateRewards: undefined, dailyRewards: undefined },
        balances: {
          gold: Math.max(0, int(working.gameState.gold)),
          balens: Math.max(0, int(working.gameState.balens ?? working.gameState.point)),
          boundBalens: Math.max(0, int(working.gameState.boundBalens ?? working.gameState.giftToken)),
          vipExperience: nextVipExperience,
          vipGrade: working.gameState.vipGrade,
        },
        deliveries,
      }, now);
    }
    if (cost <= 0 || ![1, 2].includes(cardType) || immediateBalens < 0
      || dailyBoundBalens <= 0 || durationDays <= 0 || vipExperience < 0) {
      return { ok: false, reason: 'invalid-product' };
    }
    if (int(previous.expiresAt, 0) > now) return { ok: false, reason: 'monthly-pass-already-active' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    const gameState = JSON.parse(JSON.stringify(account.gameState || {}));
    const currentBalens = Math.max(0, int(gameState.balens ?? gameState.point));
    const currentVipExperience = Math.max(0, int(gameState.vipGp ?? gameState.vipExp));
    if (currentBalens + immediateBalens > SAFE_CURRENCY_CAP
      || currentVipExperience + vipExperience > SAFE_CURRENCY_CAP) {
      return { ok: false, reason: 'currency-limit' };
    }
    gameState.balens = currentBalens + immediateBalens;
    if (gameState.point !== undefined) gameState.point = currentBalens + immediateBalens;
    const nextVipExperience = currentVipExperience + vipExperience;
    gameState.vipGp = nextVipExperience;
    if (gameState.vipExp !== undefined) gameState.vipExp = nextVipExperience;
    gameState.vipGrade = vipGradeForExperience(nextVipExperience, vipGradeThresholds);
    const passes = gameState.monthlyPasses && typeof gameState.monthlyPasses === 'object'
      ? { ...gameState.monthlyPasses } : {};
    passes[String(cardType)] = {
      cardType,
      purchasedAt: now,
      expiresAt: now + durationDays * 86_400_000,
      lastClaimDate: '',
    };
    gameState.monthlyPasses = passes;
    account.adminCoins = coinBalance - cost;
    account.gameState = gameState;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(gameState.gold)),
        balens: currentBalens + immediateBalens,
        boundBalens: Math.max(0, int(gameState.boundBalens ?? gameState.giftToken)),
        vipExperience: nextVipExperience,
        vipGrade: gameState.vipGrade,
      },
      deliveries: [],
    }, now);
  }
  if (int(product.productType) === 5) {
    const coinBalance = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    const tier = int(product.passCardTier, 0);
    const passIndex = int(product.passIndex, 0);
    const passField = tier === 1 ? 'isPay' : tier === 2 ? 'isPayLuxury' : '';
    if (cost <= 0 || passIndex <= 0 || !passField) return { ok: false, reason: 'invalid-product' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    const state = JSON.parse(JSON.stringify(account.gameState || {}));
    const passes = state.legacyWelfarePasses && typeof state.legacyWelfarePasses === 'object'
      ? { ...state.legacyWelfarePasses } : {};
    const previous = passes[String(passIndex)] && typeof passes[String(passIndex)] === 'object'
      ? passes[String(passIndex)] : {};
    if (previous[passField]) return { ok: false, reason: 'welfare-pass-card-already-purchased' };
    const currentVipExperience = Math.max(0, int(state.vipGp ?? state.vipExp));
    const vipExperience = Math.max(0, int(product.vipExperience));
    if (currentVipExperience + vipExperience > SAFE_CURRENCY_CAP) return { ok: false, reason: 'currency-limit' };
    const nextVipExperience = currentVipExperience + vipExperience;
    passes[String(passIndex)] = { ...previous, [passField]: true };
    account.adminCoins = coinBalance - cost;
    account.gameState = {
      ...state,
      legacyWelfarePasses: passes,
      vipGp: nextVipExperience,
      vipGrade: vipGradeForExperience(nextVipExperience, vipGradeThresholds),
    };
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(account.gameState.gold)),
        balens: Math.max(0, int(account.gameState.balens ?? account.gameState.point)),
        boundBalens: Math.max(0, int(account.gameState.boundBalens ?? account.gameState.giftToken)),
        vipExperience: nextVipExperience,
        vipGrade: account.gameState.vipGrade,
      },
      deliveries: [],
    }, now);
  }
  if (int(product.productType) === 10) {
    const adminCoins = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    const vipExperience = int(product.vipExperience, -1);
    const previousCard = account.gameState && account.gameState.lordPrivilegeCard || {};
    if (cost <= 0 || vipExperience < 0) return { ok: false, reason: 'invalid-product' };
    if (previousCard.periodKey === localMonthKey(now)) {
      return { ok: false, reason: 'lord-privilege-card-already-purchased' };
    }
    if (adminCoins < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: adminCoins };
    }
    const gameState = JSON.parse(JSON.stringify(account.gameState || {}));
    const currentVipExperience = Math.max(0, int(gameState.vipGp ?? gameState.vipExp));
    if (currentVipExperience + vipExperience > SAFE_CURRENCY_CAP) return { ok: false, reason: 'currency-limit' };
    const nextVipExperience = currentVipExperience + vipExperience;
    gameState.vipGp = nextVipExperience;
    gameState.vipGrade = vipGradeForExperience(nextVipExperience, vipGradeThresholds);
    gameState.lordPrivilegeCard = {
      periodKey: localMonthKey(now),
      purchasedAt: now,
      receiveDay: 0,
    };
    account.adminCoins = adminCoins - cost;
    account.gameState = gameState;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(gameState.gold)),
        balens: Math.max(0, int(gameState.balens ?? gameState.point)),
        boundBalens: Math.max(0, int(gameState.boundBalens ?? gameState.giftToken)),
        vipExperience: nextVipExperience,
        vipGrade: gameState.vipGrade,
      },
      deliveries: [],
    }, now);
  }
  if (int(product.productType) === 3) {
    const coinBalance = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    if (cost <= 0) return { ok: false, reason: 'invalid-product' };
    if (legacyGrowthFundState(account).purchased) return { ok: false, reason: 'growth-fund-already-purchased' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    const state = JSON.parse(JSON.stringify(account.gameState || {}));
    const working = { ...account, gameState: state };
    if (!markLegacyGrowthFundPurchased(working, now)) {
      return { ok: false, reason: 'growth-fund-already-purchased' };
    }
    account.adminCoins = coinBalance - cost;
    account.gameState = working.gameState;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(account.gameState.gold)),
        balens: Math.max(0, int(account.gameState.balens ?? account.gameState.point)),
        boundBalens: Math.max(0, int(account.gameState.boundBalens ?? account.gameState.giftToken)),
        vipExperience: Math.max(0, int(account.gameState.vipGp ?? account.gameState.vipExp)),
        vipGrade: Math.max(0, int(account.gameState.vipGrade)),
      },
      deliveries: [],
    }, now);
  }
  if (int(product.productType) === 100) {
    const cost = int(product.adminCoinsCost, -1);
    const starPoints = int(product.starPoints, -1);
    const state = JSON.parse(JSON.stringify(account.gameState || {}));
    const rawStarPoints = state.starpoint ?? state.starPoint;
    const current = rawStarPoints === undefined || rawStarPoints === null
      ? 0 : int(rawStarPoints, -1);
    const coinBalance = Math.max(0, int(account.adminCoins));
    if (cost <= 0 || starPoints <= 0 || current < 0) return { ok: false, reason: 'invalid-product' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    if (current + starPoints > MAX_CURRENCY) return { ok: false, reason: 'currency-limit' };
    const nextStarPoints = current + starPoints;
    state.starpoint = nextStarPoints;
    if (state.starPoint !== undefined) state.starPoint = nextStarPoints;
    account.adminCoins = coinBalance - cost;
    account.gameState = state;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: { starPoints: nextStarPoints },
      deliveries: [],
    }, now);
  }
  if (product.productType === 8 && product.seasonPassUnlock) {
    const linkId = int(product.seasonPassLinkId);
    if (linkId <= 0) return { ok: false, reason: 'season-pass-not-active' };
    const coinBalance = Math.max(0, int(account.adminCoins));
    const cost = int(product.adminCoinsCost, -1);
    const state = JSON.parse(JSON.stringify(account.gameState || {}));
    const passes = state.seasonPasses && typeof state.seasonPasses === 'object'
      ? { ...state.seasonPasses } : {};
    const pass = passes[String(linkId)] && typeof passes[String(linkId)] === 'object'
      ? { ...passes[String(linkId)] } : {};
    if (int(pass.status) === 1) return { ok: false, reason: 'season-pass-premium-already-unlocked' };
    if (cost <= 0) return { ok: false, reason: 'invalid-product' };
    if (coinBalance < cost) {
      return { ok: false, reason: 'insufficient-admin-coins', required: cost, balance: coinBalance };
    }
    pass.status = 1;
    passes[String(linkId)] = pass;
    state.seasonPasses = passes;
    account.adminCoins = coinBalance - cost;
    account.gameState = state;
    return trackPaidPurchase(account, product, {
      ok: true,
      balance: account.adminCoins,
      product: { ...product },
      balances: {
        gold: Math.max(0, int(state.gold)),
        balens: Math.max(0, int(state.balens ?? state.point)),
        boundBalens: Math.max(0, int(state.boundBalens ?? state.giftToken)),
        vipExperience: Math.max(0, int(state.vipGp ?? state.vipExp)),
        vipGrade: Math.max(0, int(state.vipGrade)),
      },
      deliveries: [],
    }, now);
  }
  if (!SUPPORTED_PACK_TYPES.has(int(product.productType)) || !Array.isArray(product.rewards)) {
    return { ok: false, reason: 'unsupported-product' };
  }
  if (Math.max(1, int(account.grade, 1)) < int(product.requiredGrade)) {
    return { ok: false, reason: 'pack-level-locked' };
  }

  const gameState = JSON.parse(JSON.stringify(account.gameState || {}));
  const purchaseState = gameState.localShopPurchases && typeof gameState.localShopPurchases === 'object'
    ? gameState.localShopPurchases : {};
  const lifetime = { ...(purchaseState.lifetime || {}) };
  const daily = { ...(purchaseState.daily || {}) };
  const key = purchaseKey(product, now);
  let usage;
  if (product.productType === 7) {
    const today = dayKey(now);
    daily[today] = { ...(daily[today] || {}) };
    usage = daily[today];
  } else {
    usage = lifetime;
  }
  const limit = product.productType === 7 ? Math.max(1, int(product.purchaseLimit, 1))
    : Math.max(0, int(product.purchaseLimit));
  if (limit && int(usage[key]) >= limit) return { ok: false, reason: 'pack-purchase-limit' };

  const coinBalance = Math.max(0, int(account.adminCoins));
  if (coinBalance < int(product.adminCoinsCost)) {
    return {
      ok: false,
      reason: 'insufficient-admin-coins',
      required: int(product.adminCoinsCost),
      balance: coinBalance,
    };
  }

  const working = { ...account, gameState };
  const deliveries = [];
  for (const reward of product.rewards) {
    const delivery = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return delivery;
    deliveries.push(delivery);
  }
  const committedState = working.gameState;
  usage[key] = int(usage[key]) + 1;
  committedState.localShopPurchases = { lifetime, daily };
  if (committedState.vipGp !== undefined || committedState.vipExp !== undefined) {
    const { vipGradeForExperience } = require('./online-rewards');
    committedState.vipGrade = vipGradeForExperience(
      committedState.vipGp ?? committedState.vipExp, vipGradeThresholds,
    );
  }
  account.adminCoins = coinBalance - int(product.adminCoinsCost);
  account.gameState = committedState;
  const before = account.gameState;
  const balances = {
    gold: Math.max(0, int(before.gold)),
    balens: Math.max(0, int(before.balens ?? before.point)),
    boundBalens: Math.max(0, int(before.boundBalens ?? before.giftToken)),
    vipExperience: Math.max(0, int(before.vipGp ?? before.vipExp)),
    vipGrade: Math.max(0, int(before.vipGrade)),
  };
  return trackPaidPurchase(account, product, {
    ok: true,
    balance: account.adminCoins,
    product: { ...product, pack: undefined, rewards: undefined },
    balances,
    deliveries,
  }, now);
}

function promotionPackClaimCounts(gameState = {}, packageRows = [], now = Date.now()) {
  const state = gameState.localShopPurchases && typeof gameState.localShopPurchases === 'object'
    ? gameState.localShopPurchases : {};
  const lifetime = state.lifetime && typeof state.lifetime === 'object' ? state.lifetime : {};
  const claims = state.promotionClaims && typeof state.promotionClaims === 'object'
    ? state.promotionClaims : {};
  const counts = new Map();
  for (const row of Array.isArray(packageRows) ? packageRows : []) {
    const id = int(row && row.Id);
    const type = int(row && row.Type);
    if (id <= 0) continue;
    let count = 0;
    if (string(row.ProductId)) {
      count = Math.max(0, int(lifetime[giftPackPurchaseKey(row, now)]));
    } else {
      const period = promotionPeriodKey(type, now);
      const periodClaims = claims[period] && typeof claims[period] === 'object' ? claims[period] : {};
      count = Math.max(0, int(periodClaims[id]));
    }
    counts.set(id, count);
  }
  return counts;
}

function claimFreePromotionPack(account, packageRow, {
  itemTemplates = new Map(),
  bagCapacity = 100,
  vipGradeThresholds = [],
  now = Date.now(),
} = {}) {
  if (!account || !packageRow || typeof packageRow !== 'object') {
    return { ok: false, reason: 'invalid-promotion-pack' };
  }
  const id = int(packageRow.Id);
  const type = int(packageRow.Type);
  const period = promotionPeriodKey(type, now);
  if (id <= 0 || !period || string(packageRow.ProductId)) {
    return { ok: false, reason: 'promotion-pack-not-free' };
  }
  if (Math.max(1, int(account.grade, 1)) < int(packageRow.NeedGrades)) {
    return { ok: false, reason: 'promotion-pack-level-locked' };
  }
  const rewards = parsePackItems(packageRow.Item);
  if (!rewards) return { ok: false, reason: 'invalid-promotion-pack-data' };

  const gameState = JSON.parse(JSON.stringify(account.gameState || {}));
  const purchaseState = gameState.localShopPurchases && typeof gameState.localShopPurchases === 'object'
    ? gameState.localShopPurchases : {};
  const promotionClaims = purchaseState.promotionClaims
    && typeof purchaseState.promotionClaims === 'object' ? { ...purchaseState.promotionClaims } : {};
  const periodClaims = promotionClaims[period] && typeof promotionClaims[period] === 'object'
    ? { ...promotionClaims[period] } : {};
  const purchaseLimit = Math.max(1, int(packageRow.PurchaseLimit, 1));
  const priorCount = Math.max(0, int(periodClaims[id]));
  if (priorCount >= purchaseLimit) return { ok: false, reason: 'promotion-pack-already-claimed' };

  const working = { ...account, gameState };
  const deliveries = [];
  for (const reward of rewards) {
    const delivery = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return delivery;
    deliveries.push(delivery);
  }
  const committedState = working.gameState;
  periodClaims[id] = priorCount + 1;
  promotionClaims[period] = periodClaims;
  committedState.localShopPurchases = {
    ...purchaseState,
    promotionClaims,
  };
  if (committedState.vipGp !== undefined || committedState.vipExp !== undefined) {
    const { vipGradeForExperience } = require('./online-rewards');
    committedState.vipGrade = vipGradeForExperience(
      committedState.vipGp ?? committedState.vipExp, vipGradeThresholds,
    );
  }
  account.gameState = committedState;
  return {
    ok: true,
    period,
    count: periodClaims[id],
    deliveries,
  };
}

module.exports = {
  claimFreePromotionPack,
  localShopProductForRequest,
  purchaseLocalShopProduct,
  promotionPeriodKey,
  promotionPackClaimCounts,
};
