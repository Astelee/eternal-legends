'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ATTEMPT_COUNTER_VERSION,
  isHallOfHeroesCampaign,
  campaignAttemptDayKey,
  multiplayerCampaignAttemptState,
  normalizeMultiplayerCampaignAttemptGameState,
  grantMultiplayerCampaignAttempts,
  canUseMultiplayerCampaignRewardAttempt,
  completeMultiplayerCampaignRewardAttempt,
} = require('./multiplayer-campaign-attempts');

test('Hall of Heroes starts with one daily attempt and Crusade items add remaining attempts', () => {
  const firstDay = Date.parse('2026-10-30T10:00:00.000Z');
  // The daily reset is 05:00 Brasília (08:00 UTC), not 05:00 UTC.
  const nextReset = Date.parse('2026-10-31T08:00:00.000Z');
  assert.equal(isHallOfHeroesCampaign(9000), true);
  assert.equal(isHallOfHeroesCampaign(9013), true);
  assert.equal(isHallOfHeroesCampaign(8999), false);
  assert.deepEqual(multiplayerCampaignAttemptState({}, firstDay), {
    dayKey: '2026-10-30', campaignCount: 1, campaignMaxcount: 1,
  });

  const granted = grantMultiplayerCampaignAttempts({}, 2, firstDay);
  assert.equal(granted.ok, true);
  assert.deepEqual(granted.attempts, {
    dayKey: '2026-10-30', campaignCount: 3, campaignMaxcount: 3,
  });
  assert.deepEqual(granted.gameState.multiplayerCampaignAttempts, {
    dayKey: '2026-10-30', campaignCount: 3, campaignMaxcount: 3,
    counterVersion: ATTEMPT_COUNTER_VERSION,
  });
  assert.equal(canUseMultiplayerCampaignRewardAttempt(granted.gameState, firstDay).available, true);

  const firstClear = completeMultiplayerCampaignRewardAttempt(granted.gameState, firstDay);
  assert.equal(firstClear.ok, true);
  assert.equal(firstClear.attempts.campaignCount, 2);
  const secondClear = completeMultiplayerCampaignRewardAttempt(firstClear.gameState, firstDay);
  const thirdClear = completeMultiplayerCampaignRewardAttempt(secondClear.gameState, firstDay);
  assert.equal(thirdClear.attempts.campaignCount, 0);
  assert.equal(canUseMultiplayerCampaignRewardAttempt(thirdClear.gameState, firstDay).available, false);

  assert.deepEqual(multiplayerCampaignAttemptState(thirdClear.gameState, nextReset), {
    dayKey: '2026-10-31', campaignCount: 1, campaignMaxcount: 1,
  });
});

test('daily attempt allowance follows the server five o’clock reset', () => {
  // Five o'clock Brasília (08:00 UTC), not 05:00 UTC.
  const beforeReset = Date.parse('2026-10-31T07:59:59.999Z');
  const afterReset = Date.parse('2026-10-31T08:00:00.000Z');
  assert.equal(campaignAttemptDayKey(beforeReset), '2026-10-30');
  assert.equal(campaignAttemptDayKey(afterReset), '2026-10-31');
});

test('legacy used-attempt saves migrate to the client remaining-attempt count', () => {
  const now = Date.parse('2026-10-30T10:00:00.000Z');
  const migrated = multiplayerCampaignAttemptState({
    multiplayerCampaignAttempts: {
      dayKey: '2026-10-30', campaignCount: 1, campaignMaxcount: 5,
    },
  }, now);
  assert.deepEqual(migrated, {
    dayKey: '2026-10-30', campaignCount: 4, campaignMaxcount: 5,
  });
});

test('legacy UTC-date records migrate before reset and roll over at the next server reset', () => {
  // Five o'clock Brasília (08:00 UTC), not 05:00 UTC.
  const beforeReset = Date.parse('2026-10-30T07:59:00.000Z');
  const afterReset = Date.parse('2026-10-30T08:00:00.000Z');
  const normalized = normalizeMultiplayerCampaignAttemptGameState({
    multiplayerCampaignAttempts: {
      dayKey: '2026-10-30', campaignCount: 0, campaignMaxcount: 5,
    },
  }, beforeReset);
  assert.deepEqual(normalized.attempts, {
    dayKey: '2026-10-29', campaignCount: 5, campaignMaxcount: 5,
  });
  assert.equal(normalized.changed, true);
  assert.deepEqual(multiplayerCampaignAttemptState(normalized.gameState, afterReset), {
    dayKey: '2026-10-30', campaignCount: 1, campaignMaxcount: 1,
  });
});
