'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CAMPAIGN_BLITZ_STATUS,
  startCampaignBlitz,
  completeCampaignBlitz,
  cancelCampaignBlitz,
  campaignBlitzResponse,
} = require('./campaign-blitz');

const campaign = {
  CampaignId: 1001,
  BaseGp: 700,
  Item: [208005, 2040105],
};
const itemTemplates = new Map([
  [208005, { TemplateId: 208005, MaxCount: 9999 }],
  [2040105, { TemplateId: 2040105, MaxCount: 9999 }],
]);

function account(weary = 100) {
  return {
    userId: 8,
    nickName: 'BlitzTester',
    grade: 5,
    gameState: { weary },
  };
}

test('campaign Blitz requires a completed campaign and reserves stamina once', () => {
  const player = account();
  const locked = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 2,
    completed: false,
    itemTemplates,
  });
  assert.equal(locked.ok, false);
  assert.equal(locked.reason, 'campaign-not-cleared');
  assert.equal(player.gameState.weary, 100);

  const started = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 2,
    completed: true,
    itemTemplates,
    random: () => 0,
    now: 1000,
  });
  assert.equal(started.ok, true);
  assert.equal(started.sweep.staminaSpent, 40);
  assert.equal(player.gameState.weary, 60);
  assert.equal(started.sweep.results.length, 2);
  assert.equal(started.sweep.results[0].items[0].templateId, 208005);
  assert.equal(started.sweep.totalGp, 1400);
  const pendingResponse = campaignBlitzResponse(started.sweep, CAMPAIGN_BLITZ_STATUS.RUNNING);
  assert.equal(pendingResponse.status, CAMPAIGN_BLITZ_STATUS.RUNNING);
  assert.deepEqual(pendingResponse.result, []);
  assert.deepEqual(pendingResponse.dropItems, []);
  assert.equal(pendingResponse.totalGp, 0);
  const tooEarly = completeCampaignBlitz(player, { itemTemplates, now: 2999 });
  assert.equal(tooEarly.ok, false);
  assert.equal(tooEarly.reason, 'not-ready');
  assert.equal(player.gameState.weary, 60);

  const duplicate = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 2,
    completed: true,
    itemTemplates,
  });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(player.gameState.weary, 60);
});

test('campaign Blitz rejects stamina overdraw and rewards once with native result fields', () => {
  const player = account(39);
  const rejected = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 2,
    completed: true,
    itemTemplates,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, CAMPAIGN_BLITZ_STATUS.INSUFFICIENT_STAMINA);
  assert.equal(player.gameState.weary, 39);

  player.gameState.weary = 40;
  startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 2,
    completed: true,
    itemTemplates,
    random: () => 0.99,
    now: 1000,
  });
  const result = completeCampaignBlitz(player, { itemTemplates, bagCapacity: 10, now: 3000 });
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(player.gameState.inventory[0].templateId, 2040105);
  assert.equal(player.gameState.inventory[0].count, 2);
  assert.equal(player.gameState.inventory[0].bind, true);
  assert.equal(player.gameState.weary, 0);

  const response = campaignBlitzResponse(result.sweep, CAMPAIGN_BLITZ_STATUS.COMPLETE);
  assert.equal(response.status, 10);
  assert.equal(response.sweepType, 1);
  assert.equal(response.campaignId, 1001);
  assert.equal(response.result.length, 2);
  assert.deepEqual(response.dropItems, [{ templateId: 2040105, count: 2 }]);

  const duplicate = completeCampaignBlitz(player, { itemTemplates, bagCapacity: 10 });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(player.gameState.inventory[0].count, 2);
});

test('campaign Blitz caps runs at the stored-stamina limit and can settle a bounded batch quickly', () => {
  const player = account(5000);
  const tooMany = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 251,
    completed: true,
    itemTemplates,
    maxCount: 250,
    now: 1000,
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.reason, 'invalid-count');
  assert.equal(player.gameState.weary, 5000,
    'an over-limit request is rejected before stamina is reserved');

  const started = startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 250,
    completed: true,
    itemTemplates,
    maxCount: 250,
    secondsPerRun: 1,
    settlementDelayMs: 250,
    now: 1000,
    random: () => 0,
  });
  assert.equal(started.ok, true);
  assert.equal(started.sweep.results.length, 250);
  assert.equal(started.sweep.readyAt, 1250,
    'the local server settles the whole batch after a short queue delay');
  assert.equal(started.sweep.results[0].time, 1,
    'each result retains the configured per-run display time');
  assert.equal(player.gameState.weary, 0);
});

test('campaign Blitz mails item rewards when the player bag has no room', () => {
  const player = account(20);
  player.gameState.inventory = [{
    id: 1, templateId: 208005, count: 1, bagType: 1, objectId: 0, pos: 0, bind: true,
  }];
  startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 1,
    completed: true,
    itemTemplates,
    random: () => 0.99,
    now: 1000,
  });
  const result = completeCampaignBlitz(player, { itemTemplates, bagCapacity: 1, now: 2000 });
  assert.equal(result.ok, true);
  assert.equal(result.mails.length, 1);
  assert.equal(result.mails[0].attachments[0].templateId, 2040105);
  assert.equal(result.sweep.results[0].mailIn, 1);
  assert.equal(player.gameState.inventory.length, 1);
});

test('cancelling an unsettled campaign Blitz refunds its reserved stamina', () => {
  const player = account(100);
  startCampaignBlitz(player, {
    campaign,
    campaignId: 1001,
    count: 3,
    completed: true,
    itemTemplates,
  });
  assert.equal(player.gameState.weary, 40);
  const cancelled = cancelCampaignBlitz(player, { maxStamina: 200 });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.staminaRefund, 60);
  assert.equal(player.gameState.weary, 100);
  assert.equal(player.gameState.campaignSweep.status, 'cancelled');
  assert.equal(cancelCampaignBlitz(player).ok, false);
});
