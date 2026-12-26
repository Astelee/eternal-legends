'use strict';

const { grantCampaignDrop } = require('./campaign-drops');

function positiveInt(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function weightedChoice(entries, random = Math.random) {
  const valid = (Array.isArray(entries) ? entries : [])
    .filter((entry) => Number(entry && entry.weight) > 0 && Number.isFinite(Number(entry.weight)));
  const total = valid.reduce((sum, entry) => sum + Number(entry.weight), 0);
  if (!valid.length || total <= 0) return null;
  const sampled = Number(random());
  const roll = Math.min(0.999999999999, Math.max(0, Number.isFinite(sampled) ? sampled : 0)) * total;
  let cumulative = 0;
  return valid.find((entry) => {
    cumulative += Number(entry.weight);
    return roll < cumulative;
  }) || valid[valid.length - 1];
}

function parsePoolWeights(value) {
  const entries = String(value || '').split('|').map((part) => {
    const [poolId, weight] = part.split(',').map(Number);
    return Number.isInteger(poolId) && poolId > 0 && Number.isFinite(weight) && weight > 0
      ? { poolId, weight }
      : null;
  });
  return entries.length && entries.every(Boolean) ? entries : [];
}

function selectWishReward(pool, wishSetRows, itemTemplates, random = Math.random, lucky = false) {
  const poolWeights = parsePoolWeights(lucky ? pool && pool.LuckPoolRandom : pool && pool.PoolRandom);
  const selectedPool = weightedChoice(poolWeights.map((entry) => ({
    ...entry,
    weight: entry.weight,
  })), random);
  if (!selectedPool) return null;
  const choices = (Array.isArray(wishSetRows) ? wishSetRows : [])
    .filter((row) => Number(row.PoolId) === selectedPool.poolId
      && Number(row.Data) > 0 && Number(row.Random) > 0
      && Number.isInteger(Number(row.ItemId)) && Number(row.ItemId) > 0
      && itemTemplates.has(Number(row.ItemId)))
    .map((row) => ({
      itemId: Number(row.ItemId),
      count: Math.floor(Number(row.Data)),
      weight: Number(row.Random),
    }));
  return weightedChoice(choices, random);
}

function isoWeekKey(now) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const year = utc.getUTCFullYear();
  const first = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil((((utc - first) / 86400000) + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function wishPoolSnapshot(gameState = {}, pools = [], now = Date.now()) {
  const key = isoWeekKey(now);
  const progress = gameState.wishPoolProgress && typeof gameState.wishPoolProgress === 'object'
    ? gameState.wishPoolProgress : {};
  return (Array.isArray(pools) ? pools : []).map((pool) => {
    const id = positiveInt(pool && pool.Id);
    const saved = progress[id] && typeof progress[id] === 'object' ? progress[id] : {};
    return {
      Id: id,
      buyCount: Math.max(0, Math.floor(Number(saved.buyCount) || 0)),
      WeekBuyCount: saved.weekKey === key
        ? Math.max(0, Math.floor(Number(saved.weekBuyCount) || 0)) : 0,
    };
  }).filter((entry) => entry.Id > 0);
}

function consumePlayerBagItem(gameState, templateId, count) {
  const inventory = Array.isArray(gameState.inventory)
    ? gameState.inventory.map((item) => item && ({ ...item })) : [];
  let remaining = Math.max(0, Math.floor(Number(count) || 0));
  const matching = inventory.map((item, index) => ({ item, index }))
    .filter(({ item }) => item && Number(item.templateId) === Number(templateId)
      && Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0)
    .sort((a, b) => (Number(a.item.pos) || 0) - (Number(b.item.pos) || 0));
  const available = matching.reduce((sum, entry) => sum + Math.max(0, Number(entry.item.count) || 0), 0);
  if (available < remaining) return { ok: false, reason: 'required-item-missing', available };
  for (const { item, index } of matching) {
    const amount = Math.min(Math.max(0, Number(item.count) || 0), remaining);
    item.count = Math.max(0, Number(item.count) || 0) - amount;
    remaining -= amount;
    if (!item.count) inventory[index] = null;
    if (!remaining) break;
  }
  gameState.inventory = inventory.filter(Boolean);
  return { ok: true, consumed: Math.max(0, Math.floor(Number(count) || 0)) };
}

function performWishPool(account, request, {
  pools = [],
  wishSetRows = [],
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  random = Math.random,
  createDeliveryMail = null,
} = {}) {
  const poolId = positiveInt(request && request.poolId);
  const optype = Math.floor(Number(request && request.optype) || 0);
  if (!account || !account.gameState || optype !== 1) return { ok: false, reason: 'invalid-request' };
  const pool = (Array.isArray(pools) ? pools : []).find((entry) => Number(entry.Id) === poolId);
  if (!pool) return { ok: false, reason: 'wish-pool-not-found' };

  const costItemId = positiveInt(pool.CostItemId);
  const costItemCount = positiveInt(pool.CostItemNum);
  const unitPrice = Math.max(0, Math.floor(Number(pool.UnitPrice) || 0));
  const weeklyLimit = Math.max(0, Math.floor(Number(pool.WeeklyLimit) || 0));
  const maxLuckValue = Math.max(0, Math.floor(Number(pool.MaxLuckValue) || 0));
  if (!costItemId || !costItemCount) return { ok: false, reason: 'invalid-pool-cost' };

  const weekKey = isoWeekKey(now);
  const originalState = account.gameState;
  const progress = originalState.wishPoolProgress && typeof originalState.wishPoolProgress === 'object'
    ? originalState.wishPoolProgress : {};
  const saved = progress[poolId] && typeof progress[poolId] === 'object' ? progress[poolId] : {};
  const buyCount = Math.max(0, Math.floor(Number(saved.buyCount) || 0));
  const weekBuyCount = saved.weekKey === weekKey
    ? Math.max(0, Math.floor(Number(saved.weekBuyCount) || 0)) : 0;
  const lucky = maxLuckValue > 0 && buyCount >= maxLuckValue;
  if (!lucky && weeklyLimit > 0 && weekBuyCount >= weeklyLimit) {
    return { ok: false, reason: 'weekly-limit' };
  }

  const reward = selectWishReward(pool, wishSetRows, itemTemplates, random, lucky);
  if (!reward) return { ok: false, reason: 'wish-reward-table-invalid' };

  const working = {
    ...account,
    gameState: structuredClone(originalState),
  };
  const gameState = working.gameState;
  const itemCount = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
    .filter((item) => item && Number(item.templateId) === costItemId
      && Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0)
    .reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.count) || 0)), 0);
  const itemCost = Math.min(itemCount, costItemCount);
  const balensCost = (costItemCount - itemCost) * unitPrice;
  const balensKey = gameState.balens !== undefined || gameState.point === undefined ? 'balens' : 'point';
  const balens = Math.max(0, Math.floor(Number(gameState[balensKey]) || 0));
  if (balens < balensCost) {
    return {
      ok: false,
      reason: itemCost < costItemCount && !unitPrice ? 'required-item-missing' : 'insufficient-balens',
      costItemId,
      requiredItems: costItemCount,
      availableItems: itemCount,
      requiredBalens: balensCost,
      availableBalens: balens,
    };
  }
  if (itemCost > 0) {
    const consumed = consumePlayerBagItem(gameState, costItemId, itemCost);
    if (!consumed.ok) return consumed;
  }
  if (balensCost > 0) gameState[balensKey] = balens - balensCost;

  let delivery = 'bag';
  let mail = null;
  const granted = grantCampaignDrop(working, { ...reward, isBind: false }, itemTemplates, bagCapacity);
  if (!granted.ok && granted.reason === 'bag-full' && typeof createDeliveryMail === 'function') {
    const mailed = createDeliveryMail(working, {
      itemId: reward.itemId,
      count: reward.count,
      isBind: false,
    }, itemTemplates.get(reward.itemId), now, {
      title: 'Wish Pool Reward',
      contents: 'Your wish reward is attached because your bag was full.',
    });
    if (!mailed.ok) return { ok: false, reason: mailed.reason || 'bag-full' };
    delivery = 'mail';
    mail = mailed.mail;
  } else if (!granted.ok) {
    return granted;
  }

  const nextBuyCount = lucky ? 0 : buyCount + 1;
  const nextWeekBuyCount = weekBuyCount + 1;
  working.gameState.wishPoolProgress = {
    ...progress,
    [poolId]: {
      buyCount: nextBuyCount,
      weekBuyCount: nextWeekBuyCount,
      weekKey,
    },
  };
  account.gameState = working.gameState;
  return {
    ok: true,
    poolId,
    optype,
    lucky,
    reward,
    delivery,
    mail,
    consumedItems: itemCost,
    costItemId,
    balensSpent: balensCost,
    nextInfo: { Id: poolId, buyCount: nextBuyCount, WeekBuyCount: nextWeekBuyCount },
  };
}

module.exports = {
  isoWeekKey,
  parsePoolWeights,
  selectWishReward,
  wishPoolSnapshot,
  performWishPool,
};
