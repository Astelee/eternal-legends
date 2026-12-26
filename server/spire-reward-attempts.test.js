'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  consumeSpireRewardAttempt,
  grantSpireRewardAttempts,
  spireRewardAttemptPlayerFields,
  spireRewardAttemptState,
} = require('./spire-reward-attempts');

const TEST_DAY = Date.parse('2026-11-30T12:00:00Z');

test('Spire Normal and Hard keep independent reward-attempt pools', () => {
  const normalGrant = grantSpireRewardAttempts({}, 8201, 9, TEST_DAY);
  assert.equal(normalGrant.ok, true);
  assert.equal(normalGrant.attempts.campaignCount, 10);
  assert.equal(normalGrant.attempts.campaignMaxcount, 10);
  assert.equal(spireRewardAttemptState(normalGrant.gameState, 8205, TEST_DAY).campaignCount, 1);

  const normalUse = consumeSpireRewardAttempt(normalGrant.gameState, 8201, TEST_DAY);
  assert.equal(normalUse.attempts.campaignCount, 9);
  assert.equal(spireRewardAttemptState(normalUse.gameState, 8205, TEST_DAY).campaignCount, 1);
});

test('PlayerMsg exposes the last selected Spire difficulty counter', () => {
  const state = {
    lastSpireAttemptCampaignId: 8205,
    spireRewardAttempts: {
      8201: { dayKey: '2026-11-30', campaignCount: 9, campaignMaxcount: 10 },
      8205: { dayKey: '2026-11-30', campaignCount: 10, campaignMaxcount: 10 },
    },
  };
  assert.deepEqual(spireRewardAttemptPlayerFields(state, TEST_DAY), {
    trialCount: 0,
    trialMaxCount: 10,
  });
  state.lastSpireAttemptCampaignId = 8201;
  assert.deepEqual(spireRewardAttemptPlayerFields(state, TEST_DAY), {
    trialCount: 1,
    trialMaxCount: 10,
  });
});

test('Spire attempt pools reset independently on the daily reset key', () => {
  const today = grantSpireRewardAttempts({}, 8201, 9, TEST_DAY);
  const tomorrow = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(spireRewardAttemptState(today.gameState, 8201, tomorrow).campaignCount, 1);
  assert.equal(spireRewardAttemptState(today.gameState, 8201, tomorrow).campaignMaxcount, 1);
});

test('Spire attempt grant rejects non-Spire campaign IDs and non-positive counts', () => {
  assert.equal(grantSpireRewardAttempts({}, 9000, 1, TEST_DAY).reason,
    'unsupported-spire-difficulty');
  assert.equal(grantSpireRewardAttempts({}, 8205, 0, TEST_DAY).reason, 'invalid-count');
});
