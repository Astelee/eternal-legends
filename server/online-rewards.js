'use strict';

const { createItemDeliveryMail } = require('./local-mail');

const MAX_PROTO_INT = 0x7fffffff;
const ONLINE_REWARD_INTERVALS_MINUTES = Object.freeze([5, 10, 15, 20, 25, 30, 35, 40]);
const ONLINE_REWARD_LIMIT_MS = ONLINE_REWARD_INTERVALS_MINUTES.at(-1) * 60 * 1000;
const BOUND_BALENS_ITEM_ID = -500;
const VIP_EXP_ITEM_ID = -5500;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function nonNegativeInt(value) {
  return Math.max(0, Math.min(MAX_PROTO_INT, integer(value)));
}

function utcDayKey(nowMs = Date.now()) {
  return new Date(Number(nowMs)).toISOString().slice(0, 10);
}

function safePendingReward(value) {
  if (!value || typeof value !== 'object') return null;
  const reward = {
    dayKey: String(value.dayKey || ''),
    id: integer(value.id, -1),
    itemId: integer(value.itemId),
    num: integer(value.num),
    weight: integer(value.weight),
  };
  return reward.id > 0 && reward.num > 0 && reward.weight > 0 ? reward : null;
}

function onlineRewardProgress(gameState = {}, nowMs = Date.now()) {
  const saved = gameState && gameState.onlineRewardProgress;
  const dayKey = utcDayKey(nowMs);
  const sameDay = saved && saved.dayKey === dayKey;
  return {
    dayKey,
    onlineMs: sameDay ? Math.min(ONLINE_REWARD_LIMIT_MS, nonNegativeInt(saved.onlineMs)) : 0,
    claimedDraws: sameDay ? Math.min(ONLINE_REWARD_INTERVALS_MINUTES.length, nonNegativeInt(saved.claimedDraws)) : 0,
    pendingReward: safePendingReward(saved && saved.pendingReward),
  };
}

function withOnlineRewardProgress(gameState, progress) {
  return { ...(gameState || {}), onlineRewardProgress: progress };
}

function recordOnlineDuration(gameState = {}, deltaMs = 0, nowMs = Date.now()) {
  const progress = onlineRewardProgress(gameState, nowMs);
  progress.onlineMs = Math.min(
    ONLINE_REWARD_LIMIT_MS,
    progress.onlineMs + nonNegativeInt(deltaMs),
  );
  return withOnlineRewardProgress(gameState, progress);
}

function normalizeRewardRows(rewardRows) {
  return (Array.isArray(rewardRows) ? rewardRows : [])
    .map((row) => ({
      id: integer(row && row.Id),
      itemId: integer(row && row.ItemId),
      num: nonNegativeInt(row && row.ItemNum),
      weight: nonNegativeInt(row && row.Random),
    }))
    .filter((row) => row.id > 0 && row.itemId !== 0 && row.num > 0 && row.weight > 0)
    .sort((a, b) => a.id - b.id);
}

function earnedDrawCount(onlineMs) {
  return ONLINE_REWARD_INTERVALS_MINUTES.reduce((count, minute) => (
    onlineMs >= minute * 60 * 1000 ? count + 1 : count
  ), 0);
}

function onlineRewardSnapshot(gameState, rewardRows, nowMs = Date.now()) {
  const progress = onlineRewardProgress(gameState, nowMs);
  const nextInterval = ONLINE_REWARD_INTERVALS_MINUTES
    .map((minute) => minute * 60 * 1000)
    .find((intervalMs) => progress.onlineMs < intervalMs);
  const rewardTime = Math.max(0, earnedDrawCount(progress.onlineMs) - progress.claimedDraws);
  return {
    progress,
    response: {
      op: 1,
      rewardTime,
      leftTime: nextInterval === undefined
        ? -1
        : Math.max(0, Math.ceil((nextInterval - progress.onlineMs) / 1000)),
      allItem: normalizeRewardRows(rewardRows),
      id: 0,
    },
  };
}

function pickWeightedReward(rewardRows, random = Math.random) {
  const rewards = normalizeRewardRows(rewardRows);
  const totalWeight = rewards.reduce((sum, row) => sum + row.weight, 0);
  if (!rewards.length || totalWeight <= 0) return null;
  const sampled = Number(random());
  const roll = Math.min(0.999999999999, Math.max(0, Number.isFinite(sampled) ? sampled : 0)) * totalWeight;
  let cumulative = 0;
  for (const reward of rewards) {
    cumulative += reward.weight;
    if (roll < cumulative) return reward;
  }
  return rewards[rewards.length - 1];
}

function drawOnlineReward(gameState, rewardRows, nowMs = Date.now(), random = Math.random) {
  const { progress, response: info } = onlineRewardSnapshot(gameState, rewardRows, nowMs);
  let reward = progress.pendingReward;
  if (!reward) {
    if (info.rewardTime <= 0) return { ok: false, reason: 'no-draws-available', progress, response: info };
    reward = pickWeightedReward(rewardRows, random);
    if (!reward) return { ok: false, reason: 'reward-table-empty', progress, response: info };
    progress.pendingReward = { ...reward, dayKey: progress.dayKey };
    reward = progress.pendingReward;
  }
  const pendingConsumesToday = reward.dayKey === progress.dayKey;
  return {
    ok: true,
    progress,
    reward,
    response: {
      op: 2,
      rewardTime: Math.max(0, info.rewardTime - (pendingConsumesToday ? 1 : 0)),
      leftTime: info.leftTime,
      allItem: [],
      id: reward.id,
    },
  };
}

function addRewardItemsToBag(inventory, templateId, count, template, bagCapacity) {
  const items = Array.isArray(inventory) ? inventory.map((entry) => ({ ...entry })) : [];
  let remaining = count;
  const maxCount = Math.max(1, nonNegativeInt(template && template.MaxCount) || 99);
  const playerBagItems = () => items.filter((item) => Number(item.bagType ?? 1) === 1
    && (Number(item.objectId) || 0) === 0);

  for (const item of playerBagItems()) {
    if (Number(item.templateId) !== templateId || Boolean(item.bind)) continue;
    const room = Math.max(0, maxCount - nonNegativeInt(item.count));
    const amount = Math.min(room, remaining);
    if (amount > 0) {
      item.count = nonNegativeInt(item.count) + amount;
      remaining -= amount;
    }
    if (!remaining) return { ok: true, inventory: items };
  }

  const occupied = new Set(playerBagItems().map((item) => Number(item.pos))
    .filter((position) => Number.isInteger(position) && position >= 0));
  let nextId = items.reduce((max, item) => Math.max(max, nonNegativeInt(item && item.id)), 0) + 1;
  for (let pos = 0; pos < bagCapacity && remaining > 0; pos += 1) {
    if (occupied.has(pos)) continue;
    const stack = Math.min(maxCount, remaining);
    items.push({ id: nextId++, templateId, count: stack, bagType: 1, objectId: 0, pos });
    occupied.add(pos);
    remaining -= stack;
  }
  return remaining > 0 ? { ok: false, reason: 'bag-full' } : { ok: true, inventory: items };
}

function vipGradeForExperience(vipGp, vipGradeThresholds = []) {
  const experience = nonNegativeInt(vipGp);
  return (Array.isArray(vipGradeThresholds) ? vipGradeThresholds : [])
    .filter((row) => Number(row && row.Types) === 4
      && nonNegativeInt(row && row.Data) <= experience)
    .reduce((grade, row) => Math.max(grade, nonNegativeInt(row.Grades)), 0);
}

function claimOnlineReward(gameState, suppliedRewards, rewardRows, itemTemplates, bagCapacity = 100,
  vipGradeThresholds = [], nowMs = Date.now()) {
  const progress = onlineRewardProgress(gameState, nowMs);
  const pending = progress.pendingReward;
  const supplied = Array.isArray(suppliedRewards) ? suppliedRewards : [];
  if (!pending) return { ok: false, reason: 'no-pending-reward', progress };
  if (supplied.length !== 1) return { ok: false, reason: 'invalid-reward-count', progress };
  const item = supplied[0] || {};
  if (integer(item.id, -1) !== pending.id || integer(item.itemId) !== pending.itemId
    || nonNegativeInt(item.num) !== pending.num || nonNegativeInt(item.weight) !== pending.weight) {
    return { ok: false, reason: 'reward-does-not-match-draw', progress };
  }
  const configured = normalizeRewardRows(rewardRows).find((row) => row.id === pending.id);
  if (!configured || configured.itemId !== pending.itemId || configured.num !== pending.num
    || configured.weight !== pending.weight) {
    return { ok: false, reason: 'reward-no-longer-configured', progress };
  }

  const nextState = { ...(gameState || {}) };
  if (pending.itemId === BOUND_BALENS_ITEM_ID) {
    const current = nonNegativeInt(nextState.boundBalens ?? nextState.giftToken);
    if (current + pending.num > MAX_PROTO_INT) return { ok: false, reason: 'currency-limit', progress };
    nextState.boundBalens = current + pending.num;
  } else if (pending.itemId === VIP_EXP_ITEM_ID) {
    const current = nonNegativeInt(nextState.vipGp ?? nextState.vipExp);
    if (current + pending.num > MAX_PROTO_INT) return { ok: false, reason: 'vip-exp-limit', progress };
    nextState.vipGp = current + pending.num;
    nextState.vipGrade = vipGradeForExperience(nextState.vipGp, vipGradeThresholds);
  } else if (pending.itemId > 0) {
    const template = itemTemplates instanceof Map ? itemTemplates.get(pending.itemId) : null;
    if (!template) return { ok: false, reason: 'item-template-missing', templateId: pending.itemId, progress };
    const inventoryResult = addRewardItemsToBag(
      nextState.inventory, pending.itemId, pending.num, template, bagCapacity,
    );
    if (inventoryResult.ok) {
      nextState.inventory = inventoryResult.inventory;
    } else {
      // Mochila cheia: entrega pelo correio, senão o mesmo sorteio fica preso.
      const holder = { gameState: nextState };
      const mailed = createItemDeliveryMail(holder, { itemId: pending.itemId, count: pending.num },
        template, nowMs, { title: 'Recompensa Online' });
      if (!mailed.ok) return { ...mailed, progress };
      nextState.mailbox = holder.gameState.mailbox;
    }
  } else {
    return { ok: false, reason: 'unsupported-currency-item', itemId: pending.itemId, progress };
  }

  if (pending.dayKey === progress.dayKey) {
    progress.claimedDraws = Math.min(
      ONLINE_REWARD_INTERVALS_MINUTES.length,
      progress.claimedDraws + 1,
    );
  }
  progress.pendingReward = null;
  nextState.onlineRewardProgress = progress;
  return {
    ok: true,
    gameState: nextState,
    reward: { ...pending },
    currencyChanged: pending.itemId === BOUND_BALENS_ITEM_ID,
    vipExpChanged: pending.itemId === VIP_EXP_ITEM_ID,
    bagChanged: pending.itemId > 0,
    vipGrade: pending.itemId === VIP_EXP_ITEM_ID ? nextState.vipGrade : undefined,
  };
}

module.exports = {
  BOUND_BALENS_ITEM_ID,
  ONLINE_REWARD_INTERVALS_MINUTES,
  ONLINE_REWARD_LIMIT_MS,
  VIP_EXP_ITEM_ID,
  claimOnlineReward,
  drawOnlineReward,
  onlineRewardProgress,
  onlineRewardSnapshot,
  pickWeightedReward,
  recordOnlineDuration,
  utcDayKey,
  vipGradeForExperience,
};