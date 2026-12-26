'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { createItemDeliveryMail } = require('./local-mail');

const CAMPAIGN_BLITZ_TYPE = 1;
const CAMPAIGN_BLITZ_STAMINA_COST = 20;
const CAMPAIGN_BLITZ_STATUS = Object.freeze({
  RUNNING: 1,
  COMPLETE: 10,
  CANCELLED: 11,
  INVALID: 2,
  INSUFFICIENT_STAMINA: 6,
  EMPTY: 9,
});

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function campaignBlitzDropItems(sweep) {
  const totals = new Map();
  for (const result of Array.isArray(sweep && sweep.results) ? sweep.results : []) {
    for (const item of Array.isArray(result && result.items) ? result.items : []) {
      const templateId = int(item && item.templateId);
      const count = Math.max(0, int(item && item.count));
      if (templateId > 0 && count > 0) totals.set(templateId, (totals.get(templateId) || 0) + count);
    }
  }
  return [...totals].map(([templateId, count]) => ({ templateId, count }));
}

function startCampaignBlitz(account, {
  campaign,
  campaignId,
  count,
  completed = false,
  itemTemplates,
  staminaCost = CAMPAIGN_BLITZ_STAMINA_COST,
  secondsPerRun = 1,
  settlementDelayMs,
  maxCount = 250,
  now = Date.now(),
  random = Math.random,
} = {}) {
  const gameState = { ...(account && account.gameState || {}) };
  const active = gameState.campaignSweep;
  const id = int(campaignId || campaign && campaign.CampaignId);
  const requestedCount = int(count);
  const cost = Math.max(1, int(staminaCost, CAMPAIGN_BLITZ_STAMINA_COST));
  const runLimit = Math.max(1, int(maxCount, 250));

  if (!account || !campaign || !id || !completed) {
    return { ok: false, reason: 'campaign-not-cleared', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  if (active && active.status === 'running') {
    if (Number(active.campaignId) === id && Number(active.count) === requestedCount) {
      return { ok: true, duplicate: true, sweep: active };
    }
    return { ok: false, reason: 'sweep-already-running', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  const stamina = Math.max(0, int(gameState.weary));
  if (requestedCount < 1 || requestedCount > runLimit) {
    return { ok: false, reason: 'invalid-count', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  if (requestedCount * cost > stamina) {
    return { ok: false, reason: 'insufficient-stamina', status: CAMPAIGN_BLITZ_STATUS.INSUFFICIENT_STAMINA };
  }

  const pool = (Array.isArray(campaign.Item) ? campaign.Item : [])
    .map(Number)
    .filter((templateId) => Number.isInteger(templateId) && templateId > 0
      && itemTemplates && itemTemplates.has(templateId));
  if (!pool.length) {
    return { ok: false, reason: 'reward-pool-unavailable', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }

  const baseGp = Math.max(0, int(campaign.BaseGp));
  const seconds = Math.max(1, int(secondsPerRun, 1));
  const fullSweepDurationMs = seconds * requestedCount * 1000;
  const sweepSettlementDelayMs = settlementDelayMs === undefined
    ? fullSweepDurationMs
    : Math.max(0, int(settlementDelayMs));
  const results = [];
  for (let index = 0; index < requestedCount; index += 1) {
    const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0));
    const itemIndex = Math.min(pool.length - 1, Math.floor(roll * pool.length));
    results.push({
      type: 1,
      gold: 0,
      gp: baseGp,
      campaignId: id,
      time: seconds,
      items: [{ templateId: pool[itemIndex], count: 1 }],
      cIndex: index,
      eIndex: 0,
      finishCount: index + 1,
      count: 1,
      mailIn: 0,
      level: Math.max(0, int(account.grade)),
    });
  }

  const sweep = {
    status: 'running',
    campaignId: id,
    count: requestedCount,
    // Result records keep the configured per-run time for the client UI, but
    // the local server settles the bounded batch on its own short queue. This
    // avoids making a 250-run Blitz wait 250 seconds before rewards arrive.
    durationSeconds: Math.ceil(sweepSettlementDelayMs / 1000),
    readyAt: int(now) + sweepSettlementDelayMs,
    staminaCost: cost,
    staminaSpent: requestedCount * cost,
    totalGp: baseGp * requestedCount,
    results,
    createdAt: int(now),
  };
  gameState.weary = stamina - sweep.staminaSpent;
  gameState.campaignSweep = sweep;
  account.gameState = gameState;
  return { ok: true, duplicate: false, sweep };
}

function completeCampaignBlitz(account, {
  itemTemplates,
  bagCapacity = 100,
  now = Date.now(),
  allowEarly = false,
} = {}) {
  const saved = account && account.gameState && account.gameState.campaignSweep;
  if (!account || !saved || !['running', 'complete'].includes(String(saved.status))) {
    return { ok: false, reason: 'no-active-sweep' };
  }
  if (saved.status === 'complete') return { ok: true, duplicate: true, sweep: saved, mails: [] };
  if (!allowEarly && int(now) < Math.max(0, int(saved.readyAt))) {
    return { ok: false, reason: 'not-ready', sweep: saved };
  }

  const working = { ...account, gameState: { ...(account.gameState || {}) } };
  const sweep = {
    ...saved,
    results: (Array.isArray(saved.results) ? saved.results : []).map((result) => ({
      ...result,
      items: (Array.isArray(result.items) ? result.items : []).map((item) => ({ ...item })),
    })),
  };
  const mails = [];
  for (const result of sweep.results) {
    for (const reward of result.items) {
      const itemId = int(reward.templateId);
      const count = Math.max(1, int(reward.count, 1));
      const delivery = { itemId, count, isBind: true };
      const granted = grantCampaignDrop(working, delivery, itemTemplates, bagCapacity);
      if (granted.ok) continue;
      if (granted.reason !== 'bag-full') return { ok: false, reason: granted.reason };
      const mailed = createItemDeliveryMail(working, delivery, itemTemplates && itemTemplates.get(itemId), now);
      if (!mailed.ok) return { ok: false, reason: mailed.reason };
      mails.push(mailed.mail);
      result.mailIn = Math.max(0, int(result.mailIn)) + 1;
    }
  }

  sweep.status = 'complete';
  sweep.completedAt = int(now);
  working.gameState = { ...working.gameState, campaignSweep: sweep };
  account.gameState = working.gameState;
  return { ok: true, duplicate: false, sweep, mails };
}

function cancelCampaignBlitz(account, { maxStamina = 5000 } = {}) {
  const gameState = { ...(account && account.gameState || {}) };
  const sweep = gameState.campaignSweep;
  if (!account || !sweep || sweep.status !== 'running') {
    return { ok: false, reason: 'no-active-sweep' };
  }
  const staminaBefore = Math.max(0, int(gameState.weary));
  const staminaRefund = Math.max(0, int(sweep.staminaSpent));
  gameState.weary = Math.min(Math.max(0, int(maxStamina, 5000)), staminaBefore + staminaRefund);
  gameState.campaignSweep = { ...sweep, status: 'cancelled', cancelledAt: Date.now() };
  account.gameState = gameState;
  return { ok: true, staminaRefund, staminaAfter: gameState.weary };
}

function campaignBlitzResponse(sweep, status) {
  const state = sweep || {};
  const complete = Number(status) === CAMPAIGN_BLITZ_STATUS.COMPLETE;
  return {
    result: complete && Array.isArray(state.results)
      ? state.results : [],
    status: int(status),
    sweepType: CAMPAIGN_BLITZ_TYPE,
    totalGp: complete ? Math.max(0, int(state.totalGp)) : 0,
    dropItems: complete ? campaignBlitzDropItems(state) : [],
    campaignId: Math.max(0, int(state.campaignId)),
  };
}

module.exports = {
  CAMPAIGN_BLITZ_TYPE,
  CAMPAIGN_BLITZ_STAMINA_COST,
  CAMPAIGN_BLITZ_STATUS,
  campaignBlitzDropItems,
  startCampaignBlitz,
  completeCampaignBlitz,
  cancelCampaignBlitz,
  campaignBlitzResponse,
};
