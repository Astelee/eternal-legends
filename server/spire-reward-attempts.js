'use strict';

const { dayStartAtReset } = require('./daily-sign');
const { SPIRE_DUNGEON_IDS, isSpireDungeon } = require('./spire-dungeon');
const DEFAULT_SPIRE_REWARD_ATTEMPTS = 1;
const MAX_SPIRE_REWARD_ATTEMPTS = 999;

function spireRewardAttemptDayKey(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return new Date(dayStartAtReset(timestamp)).toISOString().slice(0, 10);
}

function spireRewardAttemptState(
  gameState = {}, dungeonId, nowMs = Date.now(), initialCount = DEFAULT_SPIRE_REWARD_ATTEMPTS,
) {
  const id = Number(dungeonId);
  const dayKey = spireRewardAttemptDayKey(nowMs);
  if (!isSpireDungeon(id)) {
    return { campaignId: id || 0, dayKey, campaignCount: 0, campaignMaxcount: 0, available: false };
  }

  const dailyCount = Math.max(0, Math.min(MAX_SPIRE_REWARD_ATTEMPTS,
    Math.floor(Number(initialCount) || 0)));
  const stored = gameState && gameState.spireRewardAttempts
    && gameState.spireRewardAttempts[String(id)];
  if (!stored || stored.dayKey !== dayKey) {
    return {
      campaignId: id,
      dayKey,
      campaignCount: dailyCount,
      campaignMaxcount: dailyCount,
      available: dailyCount > 0,
    };
  }

  const campaignMaxcount = Math.max(0, Math.min(MAX_SPIRE_REWARD_ATTEMPTS,
    Math.floor(Number(stored.campaignMaxcount) || 0)));
  const campaignCount = Math.max(0, Math.min(campaignMaxcount,
    Math.floor(Number(stored.campaignCount) || 0)));
  return {
    campaignId: id,
    dayKey,
    campaignCount,
    campaignMaxcount,
    available: campaignCount > 0,
  };
}

function spireRewardAttemptPlayerFields(gameState = {}, nowMs = Date.now()) {
  const lastSelectedDungeonId = Number(gameState && (gameState.lastSpireAttemptDungeonId
    || gameState.lastSpireAttemptCampaignId));
  const dungeonId = isSpireDungeon(lastSelectedDungeonId) ? lastSelectedDungeonId : 8201;
  const attempts = spireRewardAttemptState(gameState, dungeonId, nowMs);
  return {
    trialCount: Math.max(0, attempts.campaignMaxcount - attempts.campaignCount),
    trialMaxCount: attempts.campaignMaxcount,
  };
}

function writeSpireRewardAttemptState(gameState, attempts) {
  const spireRewardAttempts = { ...((gameState && gameState.spireRewardAttempts) || {}) };
  spireRewardAttempts[String(attempts.campaignId)] = {
    dayKey: attempts.dayKey,
    campaignCount: attempts.campaignCount,
    campaignMaxcount: attempts.campaignMaxcount,
  };
  return { ...(gameState || {}), spireRewardAttempts };
}

function grantSpireRewardAttempts(gameState = {}, dungeonId, count = 1, nowMs = Date.now()) {
  const id = Number(dungeonId);
  const amount = Math.floor(Number(count));
  if (!isSpireDungeon(id)) return { ok: false, reason: 'unsupported-spire-difficulty' };
  if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'invalid-count' };
  const attempts = spireRewardAttemptState(gameState, id, nowMs);
  if (attempts.campaignMaxcount + amount > MAX_SPIRE_REWARD_ATTEMPTS) {
    return { ok: false, reason: 'attempt-limit', attempts };
  }
  const next = {
    ...attempts,
    campaignCount: attempts.campaignCount + amount,
    campaignMaxcount: attempts.campaignMaxcount + amount,
  };
  return { ok: true, attempts: next, gameState: writeSpireRewardAttemptState(gameState, next) };
}

function consumeSpireRewardAttempt(gameState = {}, dungeonId, nowMs = Date.now()) {
  const attempts = spireRewardAttemptState(gameState, dungeonId, nowMs);
  if (!isSpireDungeon(dungeonId)) {
    return { ok: false, reason: 'unsupported-spire-difficulty', attempts };
  }
  if (!attempts.available) return { ok: false, reason: 'no-reward-attempts', attempts };
  const next = { ...attempts, campaignCount: attempts.campaignCount - 1 };
  delete next.available;
  return { ok: true, attempts: next, gameState: writeSpireRewardAttemptState(gameState, next) };
}

module.exports = {
  DEFAULT_SPIRE_REWARD_ATTEMPTS,
  SPIRE_DUNGEON_IDS,
  consumeSpireRewardAttempt,
  grantSpireRewardAttempts,
  spireRewardAttemptPlayerFields,
  spireRewardAttemptDayKey,
  spireRewardAttemptState,
};
