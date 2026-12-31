'use strict';

// Templo de Marte (5902) reward attempts are WEEKLY, not daily.
// Diego, 2026-12-31: Tara is in the Hall of Heroes "Masmorra Semanal"
// (Weekly Dungeon) — "essas só tem ganhos 1 vez por semana, não e todo
// dia". One reward attempt per week, reset Monday 00:00 Brasília
// (midnight Sunday turning to Monday), per account. The Crusade scroll
// (208062) still adds +1 each (cap 999). Guard War (5911) is NOT changed
// — it stays daily until Diego confirms otherwise.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TARA_TEMPLE_CAMPAIGN_ID,
  TARA_TEMPLE_WEEKLY_REWARD_ATTEMPTS,
  GUARD_WAR_CAMPAIGN_ID,
  campaignRewardAttemptState,
  campaignRewardAttemptWeekKey,
  grantCampaignRewardAttempts,
  consumeCampaignRewardAttempt,
} = require('./campaign-reward-attempts');

// Monday Dec 28 2026, 09:00 Brasília (12:00 UTC). Week of Mon 2026-12-28.
const MON_DEC28 = Date.UTC(2026, 11, 28, 12, 0, 0);
// Thursday Dec 31 2026, 09:00 Brasília. Same week (Mon 2026-12-28).
const THU_DEC31 = Date.UTC(2026, 11, 31, 12, 0, 0);
// Monday Jan 4 2027, 09:00 Brasília. Next week (Mon 2027-01-04).
const MON_JAN4 = Date.UTC(2027, 0, 4, 12, 0, 0);

test('Tara weekly attempts are 1 per week (not daily)', () => {
  assert.equal(TARA_TEMPLE_WEEKLY_REWARD_ATTEMPTS, 1);
  const fresh = campaignRewardAttemptState({}, TARA_TEMPLE_CAMPAIGN_ID, MON_DEC28);
  assert.equal(fresh.campaignCount, 1);
  assert.equal(fresh.campaignMaxcount, 1);
  assert.equal(fresh.weekKey, '2026-12-28');
});

test('Tara attempts do not reset mid-week (Thursday keeps Monday state)', () => {
  // Consume the weekly attempt on Monday.
  const consumed = consumeCampaignRewardAttempt({}, TARA_TEMPLE_CAMPAIGN_ID, MON_DEC28);
  assert.equal(consumed.ok, true);
  assert.equal(consumed.attempts.campaignCount, 0);
  // Thursday (same week) still shows 0 — no daily refill.
  const thursday = campaignRewardAttemptState(consumed.gameState, TARA_TEMPLE_CAMPAIGN_ID, THU_DEC31);
  assert.equal(thursday.campaignCount, 0);
  assert.equal(thursday.campaignMaxcount, 1);
  assert.equal(thursday.weekKey, '2026-12-28');
});

test('Tara attempts reset on Monday 00:00 Brasília (new week)', () => {
  const consumed = consumeCampaignRewardAttempt({}, TARA_TEMPLE_CAMPAIGN_ID, MON_DEC28);
  // Next Monday (new week) the attempt is back.
  const nextWeek = campaignRewardAttemptState(consumed.gameState, TARA_TEMPLE_CAMPAIGN_ID, MON_JAN4);
  assert.equal(nextWeek.campaignCount, 1);
  assert.equal(nextWeek.campaignMaxcount, 1);
  assert.equal(nextWeek.weekKey, '2027-01-04');
});

test('Tara scroll adds +1 per use, persists within the week, resets Monday', () => {
  const granted = grantCampaignRewardAttempts({}, TARA_TEMPLE_CAMPAIGN_ID, 1, MON_DEC28);
  assert.equal(granted.ok, true);
  assert.equal(granted.attempts.campaignCount, 2);
  assert.equal(granted.attempts.campaignMaxcount, 2);
  // Thursday (same week) still 2/2.
  const thursday = campaignRewardAttemptState(granted.gameState, TARA_TEMPLE_CAMPAIGN_ID, THU_DEC31);
  assert.equal(thursday.campaignCount, 2);
  assert.equal(thursday.campaignMaxcount, 2);
  // Next Monday resets to the weekly 1 (scroll bonus does not carry over).
  const nextWeek = campaignRewardAttemptState(granted.gameState, TARA_TEMPLE_CAMPAIGN_ID, MON_JAN4);
  assert.equal(nextWeek.campaignCount, 1);
  assert.equal(nextWeek.campaignMaxcount, 1);
});

test('a stored Tara record from the old daily system is expired (fresh weekly 1)', () => {
  // 8b31228 stored {dayKey, campaignCount, campaignMaxcount} with no weekKey.
  const oldDaily = {
    campaignRewardAttempts: {
      5902: { dayKey: '2026-12-28', campaignCount: 0, campaignMaxcount: 1 },
    },
  };
  const state = campaignRewardAttemptState(oldDaily, TARA_TEMPLE_CAMPAIGN_ID, MON_DEC28);
  assert.equal(state.campaignCount, 1);
  assert.equal(state.campaignMaxcount, 1);
});

test('Guard War stays daily (not changed by the Tara weekly fix)', () => {
  const fresh = campaignRewardAttemptState({}, GUARD_WAR_CAMPAIGN_ID, MON_DEC28);
  assert.equal(fresh.campaignCount, 1);
  assert.equal(fresh.campaignMaxcount, 1);
  // A stored Guard War state from yesterday is expired (daily reset).
  const yesterday = {
    campaignRewardAttempts: {
      5911: { dayKey: '2026-12-27', campaignCount: 0, campaignMaxcount: 1 },
    },
  };
  const today = campaignRewardAttemptState(yesterday, GUARD_WAR_CAMPAIGN_ID, MON_DEC28);
  assert.equal(today.campaignCount, 1);
});

test('campaignRewardAttemptWeekKey is the Monday of the week (Brasília)', () => {
  assert.equal(campaignRewardAttemptWeekKey(MON_DEC28), '2026-12-28');
  assert.equal(campaignRewardAttemptWeekKey(THU_DEC31), '2026-12-28');
  assert.equal(campaignRewardAttemptWeekKey(MON_JAN4), '2027-01-04');
  // Sunday Dec 27 23:59 Brasília still belongs to the week of Mon Dec 21.
  assert.equal(campaignRewardAttemptWeekKey(Date.UTC(2026, 11, 28, 2, 59, 59)), '2026-12-21');
});
