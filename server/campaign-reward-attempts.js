'use strict';

const { dayStartAtReset } = require('./daily-sign');
const { brasiliaWeekKey } = require('./game-time');

const DEMON_DRAGON_LAIR_CAMPAIGN_ID = 4201;
const GUARD_WAR_CAMPAIGN_ID = 5911;
const GUARD_WAR_CRUSADE_ITEM_ID = 208085;
const GUARD_WAR_DAILY_REWARD_ATTEMPTS = 1;
// Tara Temple (Templo de Marte, release CampaignId 5902): the 3-player
// release campaign behind the 1st Class Change ("Complete o Templo de
// Terra", quest 971 — the same place; the pt-BR quest text says "Terra"
// while the campaign itself is "Tara"). Its Crusade scroll (208062,
// "Cruzada do Templo de Tara") adds +1 reward attempt, mirroring the
// Guard War Crusade (208085 -> 5911). Diego, 2026-12-30: the scroll
// failed with "unsupported-item-effect" because 5902 was not wired into
// this system at all.
// WEEKLY, not daily. Diego, 2026-12-31: Tara is in the Hall of Heroes
// "Masmorra Semanal" (Weekly Dungeon) — "essas só tem ganhos 1 vez por
// semana, não e todo dia". The reward attempt resets once per week, at
// Monday 00:00 Brasília (midnight Sunday turning to Monday), per account.
// The scroll still adds +1 each (cap 999). The 8b31228 daily 1 was wrong
// and is replaced here. Guard War is NOT changed — Diego spoke about
// Tara; if Guard War is also weekly it needs his confirmation first.
const TARA_TEMPLE_CAMPAIGN_ID = 5902;
const TARA_TEMPLE_CRUSADE_ITEM_ID = 208062;
const TARA_TEMPLE_WEEKLY_REWARD_ATTEMPTS = 1;
const SYLPH_ATOLL_CAMPAIGN_ID = 20000;
const DEMON_DRAGON_LAIR_ORDER_EFFECT = 31;
const MAX_CAMPAIGN_REWARD_ATTEMPTS = 999;

function campaignRewardAttemptDayKey(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return new Date(dayStartAtReset(timestamp)).toISOString().slice(0, 10);
}

// The Monday (Brasília) starting the current weekly cycle. The weekly
// reset is Monday 00:00 Brasília (midnight Sunday turning to Monday).
function campaignRewardAttemptWeekKey(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return brasiliaWeekKey(timestamp);
}

// The period key that decides whether a stored attempt state is still
// current: the weekKey for the weekly Tara Temple (5902), the dayKey for
// the daily campaigns.
function campaignRewardAttemptPeriodKey(campaignId, nowMs = Date.now()) {
  return Number(campaignId) === TARA_TEMPLE_CAMPAIGN_ID
    ? campaignRewardAttemptWeekKey(nowMs)
    : campaignRewardAttemptDayKey(nowMs);
}

function campaignRewardAttemptCampaignIdForItem(template) {
  if (!template || Number(template.MasterType) !== 2 || Number(template.SonType) !== 203) return 0;
  if (Number(template.TemplateId) === GUARD_WAR_CRUSADE_ITEM_ID) return GUARD_WAR_CAMPAIGN_ID;
  if (Number(template.TemplateId) === TARA_TEMPLE_CRUSADE_ITEM_ID) return TARA_TEMPLE_CAMPAIGN_ID;
  if (Number(template.Property1) === DEMON_DRAGON_LAIR_ORDER_EFFECT) {
    return DEMON_DRAGON_LAIR_CAMPAIGN_ID;
  }
  return 0;
}

function supportsCampaignRewardAttempts(campaignId) {
  return [DEMON_DRAGON_LAIR_CAMPAIGN_ID, GUARD_WAR_CAMPAIGN_ID, SYLPH_ATOLL_CAMPAIGN_ID,
    TARA_TEMPLE_CAMPAIGN_ID]
    .includes(Number(campaignId));
}

function campaignRewardAttemptState(
  gameState = {}, campaignId, nowMs = Date.now(), initialDailyCount = 0,
) {
  const id = Number(campaignId);
  const dayKey = campaignRewardAttemptDayKey(nowMs);
  const weekKey = campaignRewardAttemptWeekKey(nowMs);
  if (!supportsCampaignRewardAttempts(id)) {
    return {
      campaignId: id || 0, dayKey, weekKey, campaignCount: 0, campaignMaxcount: 0,
    };
  }
  const isWeekly = id === TARA_TEMPLE_CAMPAIGN_ID;
  const baseCount = id === GUARD_WAR_CAMPAIGN_ID
    ? GUARD_WAR_DAILY_REWARD_ATTEMPTS
    : isWeekly
      ? TARA_TEMPLE_WEEKLY_REWARD_ATTEMPTS
      : id === SYLPH_ATOLL_CAMPAIGN_ID
        ? Math.max(0, Math.min(MAX_CAMPAIGN_REWARD_ATTEMPTS,
          Math.floor(Number(initialDailyCount) || 0))) : 0;
  const stored = gameState && gameState.campaignRewardAttempts
    && gameState.campaignRewardAttempts[String(id)];
  // Freshness: the weekly Tara compares weekKey (Monday Brasília); the
  // daily campaigns compare dayKey. A stored Tara record from the old
  // daily system has no weekKey, so it is expired and the account starts
  // the week with the fresh weekly 1.
  const storedPeriodKey = isWeekly ? stored && stored.weekKey
    : (stored && (stored.periodKey || stored.dayKey));
  const currentPeriodKey = isWeekly ? weekKey : dayKey;
  if (!stored || storedPeriodKey !== currentPeriodKey) {
    return {
      campaignId: id,
      dayKey,
      weekKey,
      campaignCount: baseCount,
      campaignMaxcount: baseCount,
    };
  }
  const campaignMaxcount = Math.max(0, Math.min(MAX_CAMPAIGN_REWARD_ATTEMPTS,
    Math.floor(Number(stored.campaignMaxcount) || 0)));
  return {
    campaignId: id,
    dayKey,
    weekKey,
    campaignMaxcount,
    campaignCount: Math.max(0, Math.min(campaignMaxcount,
      Math.floor(Number(stored.campaignCount) || 0))),
  };
}

function writeCampaignRewardAttemptState(gameState, attempts) {
  const campaigns = { ...((gameState && gameState.campaignRewardAttempts) || {}) };
  campaigns[String(attempts.campaignId)] = {
    dayKey: attempts.dayKey,
    weekKey: attempts.weekKey,
    periodKey: attempts.campaignId === TARA_TEMPLE_CAMPAIGN_ID ? attempts.weekKey : attempts.dayKey,
    campaignCount: attempts.campaignCount,
    campaignMaxcount: attempts.campaignMaxcount,
  };
  return { ...(gameState || {}), campaignRewardAttempts: campaigns };
}

function grantCampaignRewardAttempts(gameState = {}, campaignId, count = 1, nowMs = Date.now()) {
  const id = Number(campaignId);
  const amount = Math.floor(Number(count));
  if (!supportsCampaignRewardAttempts(id)) return { ok: false, reason: 'unsupported-campaign' };
  if (!Number.isInteger(amount) || amount < 1) return { ok: false, reason: 'invalid-count' };
  const attempts = campaignRewardAttemptState(gameState, id, nowMs);
  if (attempts.campaignMaxcount + amount > MAX_CAMPAIGN_REWARD_ATTEMPTS) {
    return { ok: false, reason: 'attempt-limit', attempts };
  }
  const next = {
    ...attempts,
    campaignCount: attempts.campaignCount + amount,
    campaignMaxcount: attempts.campaignMaxcount + amount,
  };
  return { ok: true, attempts: next, gameState: writeCampaignRewardAttemptState(gameState, next) };
}

function consumeCampaignRewardAttempt(
  gameState = {}, campaignId, nowMs = Date.now(), initialDailyCount = 0,
) {
  const attempts = campaignRewardAttemptState(gameState, campaignId, nowMs, initialDailyCount);
  if (attempts.campaignCount < 1) return { ok: false, reason: 'no-reward-attempts', attempts };
  const next = { ...attempts, campaignCount: attempts.campaignCount - 1 };
  return { ok: true, attempts: next, gameState: writeCampaignRewardAttemptState(gameState, next) };
}

module.exports = {
  DEMON_DRAGON_LAIR_CAMPAIGN_ID,
  GUARD_WAR_CAMPAIGN_ID,
  GUARD_WAR_CRUSADE_ITEM_ID,
  GUARD_WAR_DAILY_REWARD_ATTEMPTS,
  TARA_TEMPLE_CAMPAIGN_ID,
  TARA_TEMPLE_CRUSADE_ITEM_ID,
  TARA_TEMPLE_WEEKLY_REWARD_ATTEMPTS,
  SYLPH_ATOLL_CAMPAIGN_ID,
  campaignRewardAttemptCampaignIdForItem,
  supportsCampaignRewardAttempts,
  campaignRewardAttemptDayKey,
  campaignRewardAttemptWeekKey,
  campaignRewardAttemptPeriodKey,
  campaignRewardAttemptState,
  grantCampaignRewardAttempts,
  consumeCampaignRewardAttempt,
};
