'use strict';

const REWARD_ARREST_CONDITION_TYPE = 14;

function resolveRewardArrest(request, {
  rewardConditionRows = [],
  campaignTemplates = new Map(),
  characterLevel = 0,
} = {}) {
  const condictionType = Math.floor(Number(request && request.condictionType));
  const campaignId = Math.floor(Number(request && request.param1));
  if (condictionType !== REWARD_ARREST_CONDITION_TYPE || campaignId <= 0) {
    return { ok: false, reason: 'invalid-request', message: 'This bounty encounter is unavailable.' };
  }

  const condition = rewardConditionRows.find((row) =>
    Number(row.CondictionType) === condictionType && Number(row.Para1) === campaignId);
  const campaign = campaignTemplates instanceof Map
    ? campaignTemplates.get(campaignId)
    : campaignTemplates.find((row) => Number(row.CampaignId) === campaignId);
  if (!condition || !campaign) {
    return { ok: false, reason: 'unknown-encounter', message: 'This bounty encounter is unavailable.' };
  }

  const minLevel = Math.max(0, Math.floor(Number(campaign.MinLevel) || 0));
  if (Number(characterLevel) < minLevel) {
    const name = String(campaign.CampaignName_en || 'This campaign');
    return {
      ok: false,
      reason: 'level-required',
      message: `${name} requires character level ${minLevel}.`,
    };
  }

  // Campaign type 10 is Sylph Atoll in the release and requires its shared
  // multiplayer event service. No local instance/reward protocol is present.
  if (Number(campaign.Types) === 10) {
    const name = String(campaign.CampaignName_en || 'This campaign');
    return {
      ok: false,
      reason: 'multiplayer-service-unavailable',
      message: `${name} is a multiplayer activity unavailable in this local realm.`,
    };
  }

  return {
    ok: false,
    reason: 'local-encounter-unavailable',
    message: 'This bounty encounter is not available in the local realm yet.',
  };
}

module.exports = { REWARD_ARREST_CONDITION_TYPE, resolveRewardArrest };
