'use strict';

const { campaignAttemptDayKey } = require('./multiplayer-campaign-attempts');
const { grantCampaignDrop } = require('./campaign-drops');

const MAX_CURRENCY = 0x7fffffff;

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function limitedTimeGiftRows(value) {
  return Array.isArray(value) ? value : [];
}

function giftStateFor(gameState = {}, rows = [], level = 0, nowMs = Date.now()) {
  const today = campaignAttemptDayKey(nowMs);
  const source = gameState && gameState.limitedTimeGiftState
    && typeof gameState.limitedTimeGiftState === 'object'
    ? gameState.limitedTimeGiftState : {};
  const entries = source.entries && typeof source.entries === 'object'
    ? { ...source.entries } : {};
  const currentLevel = Math.max(0, int(level));
  let changed = source.dayKey !== today;

  for (const row of limitedTimeGiftRows(rows)) {
    const id = int(row && row.Id);
    const minLevel = Math.max(0, int(row && row.MinLevel));
    const maxLevel = Math.max(minLevel, int(row && row.MaxLevel, minLevel));
    if (id <= 0 || currentLevel < minLevel || currentLevel > maxLevel) continue;
    const previous = entries[String(id)];
    if (!previous || !Number.isFinite(Number(previous.expiresAt))) {
      const durationSeconds = Math.max(0, int(row.ItemTime));
      if (!durationSeconds) continue;
      entries[String(id)] = {
        activatedAt: nowMs,
        expiresAt: nowMs + durationSeconds * 1000,
        totalPurchased: 0,
        dayKey: today,
        dayPurchased: 0,
      };
      changed = true;
      continue;
    }
    if (previous.dayKey !== today) {
      entries[String(id)] = { ...previous, dayKey: today, dayPurchased: 0 };
      changed = true;
    }
  }

  const state = { ...source, dayKey: today, entries };
  return {
    changed,
    state,
    gameState: changed ? { ...gameState, limitedTimeGiftState: state } : gameState,
  };
}

function parseLimitedTimeGiftItems(value) {
  const serialized = String(value || '').trim();
  if (!serialized) return [];
  const parsed = serialized.split('|').map((entry) => {
    const [templateId, count, ...extra] = entry.split(',').map((field) => Number(field.trim()));
    if (extra.length || !Number.isSafeInteger(templateId) || templateId <= 0
      || !Number.isSafeInteger(count) || count <= 0) return null;
    return { itemId: templateId, count };
  });
  return parsed.length && parsed.every(Boolean) ? parsed : [];
}

function giftStatus(row, entry, nowMs) {
  const maximum = Math.max(1, int(row && row.MaxTimes, 1));
  if (int(entry && entry.totalPurchased) >= maximum
    || Number(entry && entry.expiresAt) <= nowMs) return 1;
  return 0;
}

function giftProtocolData(row, entry, nowMs, status = giftStatus(row, entry, nowMs)) {
  return {
    templateId: int(row.Id),
    lastShowTime: new Date(Math.max(nowMs, Number(entry.expiresAt))).toISOString().slice(0, 19).replace('T', ' '),
    showSecond: Math.max(0, Math.floor((Number(entry.expiresAt) - nowMs) / 1000)),
    status,
    type: 0,
  };
}

function limitedTimeGiftSnapshot(gameState = {}, rows = [], level = 0, nowMs = Date.now()) {
  const normalized = giftStateFor(gameState, rows, level, nowMs);
  const data = [];
  for (const row of limitedTimeGiftRows(rows)) {
    const entry = normalized.state.entries[String(int(row && row.Id))];
    if (!entry) continue;
    const status = giftStatus(row, entry, nowMs);
    if (status === 1) continue;
    data.push(giftProtocolData(row, entry, nowMs, status));
  }
  return {
    changed: normalized.changed,
    gameState: normalized.gameState,
    response: { op: 0, gifts: data },
  };
}

function purchaseLimitedTimeGift({
  account = {},
  gameState = {},
  rows = [],
  level = 0,
  templateId = 0,
  type = 0,
  nowMs = Date.now(),
  itemTemplates,
  bagCapacity = 100,
  createDeliveryMail,
} = {}) {
  if (int(type) !== 0) return { ok: false, reason: 'external-payment-unavailable' };
  const id = int(templateId);
  const row = limitedTimeGiftRows(rows).find((candidate) => int(candidate.Id) === id);
  if (!row) return { ok: false, reason: 'gift-not-found' };

  const normalized = giftStateFor(gameState, rows, level, nowMs);
  const entries = normalized.state.entries;
  const entry = entries[String(id)];
  if (!entry || giftStatus(row, entry, nowMs) !== 0) {
    return { ok: false, reason: 'gift-expired-or-unavailable', gameState: normalized.gameState };
  }
  const price = int(row.Price, -1);
  if (price <= 0) return { ok: false, reason: 'invalid-release-price' };
  const dailyLimit = Math.max(1, int(row.DayTimes, 1));
  const totalLimit = Math.max(1, int(row.MaxTimes, 1));
  if (int(entry.dayPurchased) >= dailyLimit) {
    return { ok: false, reason: 'daily-purchase-limit', gameState: normalized.gameState };
  }
  if (int(entry.totalPurchased) >= totalLimit) {
    return { ok: false, reason: 'purchase-limit', gameState: normalized.gameState };
  }

  const balance = Math.max(0, int(gameState.balens ?? gameState.point));
  if (balance < price) return { ok: false, reason: 'insufficient-balens', gameState: normalized.gameState };
  const rewards = parseLimitedTimeGiftItems(row.Item);
  if (!rewards.length) return { ok: false, reason: 'unsupported-release-reward' };
  if (rewards.some((reward) => !itemTemplates || !itemTemplates.has(reward.itemId))) {
    return { ok: false, reason: 'reward-item-template-missing' };
  }

  const working = { ...account, gameState: { ...normalized.gameState,
    inventory: Array.isArray(normalized.gameState.inventory)
      ? normalized.gameState.inventory.map((item) => ({ ...item })) : [] } };
  const deliveries = [];
  for (const reward of rewards) {
    const granted = grantCampaignDrop(working, reward, itemTemplates, bagCapacity);
    if (granted.ok) {
      deliveries.push({ ...reward, delivery: 'bag' });
      continue;
    }
    if (granted.reason !== 'bag-full' || typeof createDeliveryMail !== 'function') {
      return { ok: false, reason: granted.reason || 'reward-delivery-failed', gameState: normalized.gameState };
    }
    const mailed = createDeliveryMail(working, reward, itemTemplates.get(reward.itemId), nowMs);
    if (!mailed || !mailed.ok) {
      return { ok: false, reason: mailed && mailed.reason || 'mail-delivery-failed', gameState: normalized.gameState };
    }
    deliveries.push({ ...reward, delivery: 'mail', mailId: int(mailed.mail && mailed.mail.id) });
  }

  const nextEntries = { ...normalized.state.entries };
  nextEntries[String(id)] = {
    ...entry,
    totalPurchased: int(entry.totalPurchased) + 1,
    dayPurchased: int(entry.dayPurchased) + 1,
    dayKey: normalized.state.dayKey,
  };
  working.gameState = {
    ...working.gameState,
    balens: Math.min(MAX_CURRENCY, balance - price),
    limitedTimeGiftState: { ...normalized.state, entries: nextEntries },
  };
  return {
    ok: true,
    gameState: working.gameState,
    deliveries,
    response: {
      op: 1,
      gifts: [giftProtocolData(row, nextEntries[String(id)], nowMs)],
    },
  };
}

module.exports = {
  giftStateFor,
  parseLimitedTimeGiftItems,
  limitedTimeGiftSnapshot,
  purchaseLimitedTimeGift,
};
