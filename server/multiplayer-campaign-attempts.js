'use strict';

const { dayStartAtReset } = require('./daily-sign');

const MAX_ATTEMPT_COUNT = 999;
const ATTEMPT_COUNTER_VERSION = 2;
const EMPIRE_CRUSADE_ITEM_ID = 2032101;

function campaignAttemptDayKey(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return new Date(dayStartAtReset(timestamp)).toISOString().slice(0, 10);
}

function isHallOfHeroesCampaign(campaignId) {
  const id = Number(campaignId);
  // Hall of Heroes has a normal-difficulty series (9000-9013) and a
  // separate Hero-difficulty series (9104-9113). Both draw from the same
  // Hall reward-attempt pool; their per-campaign progress remains separate.
  return Number.isInteger(id)
    && ((id >= 9000 && id <= 9013) || (id >= 9104 && id <= 9113));
}

function multiplayerCampaignAttemptState(gameState = {}, nowMs = Date.now()) {
  const dayKey = campaignAttemptDayKey(nowMs);
  const stored = gameState && gameState.multiplayerCampaignAttempts;
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const legacyUtcDayKey = new Date(timestamp).toISOString().slice(0, 10);
  const isLegacy = stored && Number(stored.counterVersion) !== ATTEMPT_COUNTER_VERSION;
  // Legacy records were keyed to UTC midnight. Keep an unversioned record
  // created earlier on the current UTC date long enough to migrate it at
  // login, then persist the five-o'clock reset key and new counter format.
  const sameDay = stored && (stored.dayKey === dayKey
    || (isLegacy && stored.dayKey === legacyUtcDayKey));
  if (!sameDay) return { dayKey, campaignCount: 1, campaignMaxcount: 1 };

  const campaignMaxcount = Math.max(1, Math.min(MAX_ATTEMPT_COUNT,
    Math.floor(Number(stored.campaignMaxcount) || 1)));
  const storedCount = Math.max(0, Math.min(campaignMaxcount,
    Math.floor(Number(stored.campaignCount) || 0)));
  // Older saves stored the number already used. The client protocol expects
  // campaignCount to be the number still available, so migrate legacy records
  // as max minus used and persist the new semantics on the next mutation.
  const campaignCount = Number(stored.counterVersion) === ATTEMPT_COUNTER_VERSION
    ? storedCount : campaignMaxcount - storedCount;
  return { dayKey, campaignCount, campaignMaxcount };
}

function persistableAttemptState(attempts) {
  return { ...attempts, counterVersion: ATTEMPT_COUNTER_VERSION };
}

function normalizeMultiplayerCampaignAttemptGameState(gameState = {}, nowMs = Date.now()) {
  const attempts = multiplayerCampaignAttemptState(gameState, nowMs);
  const saved = gameState && gameState.multiplayerCampaignAttempts;
  const nextSaved = persistableAttemptState(attempts);
  const changed = !saved || saved.dayKey !== nextSaved.dayKey
    || Number(saved.campaignCount) !== nextSaved.campaignCount
    || Number(saved.campaignMaxcount) !== nextSaved.campaignMaxcount
    || Number(saved.counterVersion) !== ATTEMPT_COUNTER_VERSION;
  return {
    attempts,
    gameState: changed
      ? { ...(gameState || {}), multiplayerCampaignAttempts: nextSaved }
      : gameState,
    changed,
  };
}

function grantMultiplayerCampaignAttempts(gameState = {}, count = 1, nowMs = Date.now()) {
  const amount = Math.floor(Number(count));
  if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'invalid-count' };
  const attempts = multiplayerCampaignAttemptState(gameState, nowMs);
  if (attempts.campaignMaxcount + amount > MAX_ATTEMPT_COUNT) {
    return { ok: false, reason: 'attempt-limit', ...attempts };
  }
  const nextAttempts = {
    ...attempts,
    campaignCount: attempts.campaignCount + amount,
    campaignMaxcount: attempts.campaignMaxcount + amount,
  };
  return {
    ok: true,
    attempts: nextAttempts,
    gameState: {
      ...(gameState || {}),
      multiplayerCampaignAttempts: persistableAttemptState(nextAttempts),
    },
  };
}

function canUseMultiplayerCampaignRewardAttempt(gameState = {}, nowMs = Date.now()) {
  const attempts = multiplayerCampaignAttemptState(gameState, nowMs);
  return { ...attempts, available: attempts.campaignCount > 0 };
}

function completeMultiplayerCampaignRewardAttempt(gameState = {}, nowMs = Date.now()) {
  const attempts = canUseMultiplayerCampaignRewardAttempt(gameState, nowMs);
  if (!attempts.available) return { ok: false, reason: 'no-reward-attempts', attempts };
  const nextAttempts = { ...attempts, campaignCount: attempts.campaignCount - 1 };
  delete nextAttempts.available;
  return {
    ok: true,
    attempts: nextAttempts,
    gameState: {
      ...(gameState || {}),
      multiplayerCampaignAttempts: persistableAttemptState(nextAttempts),
    },
  };
}

module.exports = {
  ATTEMPT_COUNTER_VERSION,
  EMPIRE_CRUSADE_ITEM_ID,
  isHallOfHeroesCampaign,
  campaignAttemptDayKey,
  multiplayerCampaignAttemptState,
  normalizeMultiplayerCampaignAttemptGameState,
  grantMultiplayerCampaignAttempts,
  canUseMultiplayerCampaignRewardAttempt,
  completeMultiplayerCampaignRewardAttempt,
};
