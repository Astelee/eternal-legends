'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRewardArrest } = require('./reward-arrest');

const conditions = [
  { CondictionType: 14, Para1: 20000 },
  { CondictionType: 14, Para1: 20001 },
];
const campaigns = new Map([
  [20000, { CampaignId: 20000, CampaignName_en: 'Sylph Atoll', MinLevel: 40, Types: 10 }],
]);

test('Reward Arrest validates the configured Sylph Atoll bounty and character level', () => {
  assert.deepEqual(resolveRewardArrest({ condictionType: 14, param1: 20000 }, {
    rewardConditionRows: conditions,
    campaignTemplates: campaigns,
    characterLevel: 30,
  }), {
    ok: false,
    reason: 'level-required',
    message: 'Sylph Atoll requires character level 40.',
  });
});

test('eligible Sylph Atoll requests explain that the required shared service is unavailable', () => {
  const result = resolveRewardArrest({ condictionType: 14, param1: 20000 }, {
    rewardConditionRows: conditions,
    campaignTemplates: campaigns,
    characterLevel: 50,
  });
  assert.equal(result.reason, 'multiplayer-service-unavailable');
  assert.match(result.message, /Sylph Atoll is a multiplayer activity/);
});

test('unknown or malformed Reward Arrest requests are rejected without resolving another campaign', () => {
  for (const request of [
    { condictionType: 0, param1: 20000 },
    { condictionType: 14, param1: 20001 },
    { condictionType: 14, param1: -1 },
  ]) {
    const result = resolveRewardArrest(request, {
      rewardConditionRows: conditions,
      campaignTemplates: campaigns,
      characterLevel: 80,
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /unavailable/);
  }
});
