'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  acceptBountyTask,
  abandonBountyTask,
  bountyCampaignKillCount,
  bountyDailyCount,
  bountyTaskIsObjectiveComplete,
  completeBountyTask,
  createStandardBountyOffers,
  recordBountyProgress,
  refreshBountyLiveProgress,
  refreshStandardBountyOffers,
} = require('./offer-rewards');

function accountWithOffers(ids, quality = 1) {
  return {
    userId: 9,
    grade: 80,
    gameState: {
      offerRewardOffers: {
        templateId: ids,
        qualitys: ids.map(() => quality),
        isIsValid: ids.map(() => true),
      },
    },
  };
}

test('the full level-valid bounty pool remains assignable, including shared-activity objectives', () => {
  const rows = [
    { TemplateId: 100, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 1 },
    { TemplateId: 101, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
    { TemplateId: 102, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
    { TemplateId: 103, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
    { TemplateId: 104, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
    { TemplateId: 105, Type: 1, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
    { TemplateId: 106, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 },
  ];
  const generated = createStandardBountyOffers(rows, 80, new Date(2026, 0, 1, 12).getTime(), () => 0);
  assert.equal(generated.ok, true);
  assert.deepEqual(generated.payload.templateId, [100, 101, 102, 103, 104]);

  const unsupportedActivity = accountWithOffers([200]);
  const accepted = acceptBountyTask(unsupportedActivity, 0,
    [{ TemplateId: 200, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 }],
    [{ TemplateId: 200, CondictionId: 1, CondictionType: 14, Para1: 20000, Para2: 1 }]);
  assert.equal(accepted.ok, true, 'Sylph Atoll bounties can still be assigned');
  assert.equal(accepted.taskInfo.templateId, 200);
});

test('standard bounty refresh rolls quality at 80% regular, 15% orange, and 5% higher orange', () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({
    TemplateId: 800 + index,
    Type: 0,
    NeedMinLevel: 1,
    NeedMaxLevel: 100,
    Rands: index === 0 ? 0 : 10,
  }));
  const rolls = [0, 0, 0, 0, 0, 0.02, 0.10, 0.19, 0.20, 0.99];
  let index = 0;
  const generated = createStandardBountyOffers(rows, 80, Date.UTC(2026, 0, 1),
    () => rolls[index++] ?? 0.99);
  assert.equal(generated.ok, true);
  assert.deepEqual(generated.payload.qualitys, [10, 5, 5, 0, 0]);
  assert.equal(generated.payload.templateId.length, 5,
    'quality rolls do not remove any task templates from the offer pool');
});

test('a bounty with no local condition rows remains assignable but never appears objectively complete', () => {
  const account = accountWithOffers([201]);
  const template = [{ TemplateId: 201, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100 }];
  const accepted = acceptBountyTask(account, 0, template, []);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.taskInfo.templateId, 201);
  assert.equal(bountyTaskIsObjectiveComplete(account, []), false);
  assert.equal(account.gameState.offerRewardActiveTask.templateId, 201);
});

test('campaign Blitz kills use the campaign level cap for high-level bounty comparisons', () => {
  const enemies = [
    { level: 80, count: 4 },
    { level: 72, count: 6 },
    { level: 69, count: 20 },
  ];
  assert.equal(bountyCampaignKillCount(160, 80, 10, enemies), 10,
    'level-80 and level-72 Blitz enemies match a level-160 character in a campaign capped at 80');
  assert.equal(bountyCampaignKillCount(160, 0, 10, enemies), 0,
    'without a campaign cap, under-level enemies still do not count');
  assert.equal(bountyCampaignKillCount(160, 80, 10,
    [{ level: 80, count: 10, defeated: false }]), 0,
  'only enemies defeated by the Blitz run count');
});

test('only matching bounty objectives advance, and the active task stays visible until claimed', () => {
  const account = accountWithOffers([301]);
  const templates = [{ TemplateId: 301, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 3 }];
  const conditions = [{ TemplateId: 301, CondictionId: 1, CondictionType: 7, Para1: 10, Para2: 3 }];
  const accepted = acceptBountyTask(account, 0, templates, conditions);
  assert.equal(accepted.ok, true);
  assert.equal(acceptBountyTask(account, 0, templates, conditions).reason, 'bounty-already-active');

  assert.equal(recordBountyProgress(account, 2, { amount: 1 }, conditions).changed, false);
  const progressed = recordBountyProgress(account, 7, { amount: 2, conditionId: 1 }, conditions);
  assert.equal(progressed.changed, true);
  assert.equal(progressed.taskInfo.condition_1, 2);
  assert.equal(progressed.taskInfo.isComplete, false);
  assert.equal(bountyTaskIsObjectiveComplete(account, conditions), false);

  recordBountyProgress(account, 7, { amount: 1 }, conditions);
  assert.equal(bountyTaskIsObjectiveComplete(account, conditions), true);
  const finished = completeBountyTask(account, 301);
  assert.equal(finished.ok, true);
  assert.equal(finished.completedCount, 1);
  assert.equal(finished.completedInfo.isComplete, true);
  assert.equal(account.gameState.offerRewardActiveTask, null);
  assert.equal(bountyDailyCount(account.gameState), 1);
});

test('troop and inventory bounties use live held counts and release each cap', () => {
  const account = accountWithOffers([401]);
  account.gameState.troopStock = [{ templateId: 5001, count: 2 }];
  account.gameState.armyPawns = [
    { templateId: 5001, count: 3 },
    { templateId: 5002, count: 9 },
  ];
  account.gameState.inventory = [
    { templateId: 2100022, count: 3, bagType: 1, objectId: 0 },
    { templateId: 2100022, count: 20, bagType: 0, objectId: 9 },
  ];
  const templates = [{ TemplateId: 401, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 2 }];
  const conditions = [{ TemplateId: 401, CondictionId: 1, CondictionType: 1, Para1: 10, Para2: 10 }];
  const pawns = new Map([
    [5001, { TemplateId: 5001, SonType: 10 }],
    [5002, { TemplateId: 5002, SonType: 20 }],
  ]);
  const accepted = acceptBountyTask(account, 0, templates, conditions, { pawnTemplates: pawns });
  assert.equal(accepted.taskInfo.condition_1, 5,
    'the active bounty HUD includes the matching formation as well as reserve troops');
  account.gameState.armyPawns[0].count = 8;
  assert.equal(refreshBountyLiveProgress(account, conditions, pawns).changed, true);
  assert.equal(account.gameState.offerRewardActiveTask.conditionProgress[0], 10,
    'deployed and reserve counts cap at the objective target and ignore other troop types');

  const gatheringAccount = accountWithOffers([402]);
  gatheringAccount.gameState.inventory = [{ templateId: 2100022, count: 3, bagType: 1, objectId: 0 }];
  const gatheringConditions = [
    { TemplateId: 402, CondictionId: 1, CondictionType: 4, Para1: 2100022, Para2: 10 },
  ];
  const gatheringTemplate = [{ TemplateId: 402, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100 }];
  acceptBountyTask(gatheringAccount, 0, gatheringTemplate, gatheringConditions);
  gatheringAccount.gameState.inventory[0].count = 25;
  refreshBountyLiveProgress(gatheringAccount, gatheringConditions);
  assert.equal(gatheringAccount.gameState.offerRewardActiveTask.conditionProgress[0], 10);
  assert.equal(bountyTaskIsObjectiveComplete(gatheringAccount, gatheringConditions), true);
});

test('bounty daily completions reset at 05:00 local server time', () => {
  const beforeReset = new Date(2026, 5, 7, 4, 59, 0).getTime();
  const afterReset = new Date(2026, 5, 7, 5, 0, 0).getTime();
  const account = accountWithOffers([500]);
  completeBountyTask({
    gameState: { offerRewardActiveTask: { templateId: 500, conditionProgress: [1] } },
  }, 500, beforeReset);
  account.gameState.offerRewardDailyDayKey = '2026-06-06';
  account.gameState.offerRewardDailyCount = 4;
  assert.equal(bountyDailyCount(account.gameState, beforeReset), 4);
  assert.equal(bountyDailyCount(account.gameState, afterReset), 0);
});

test('abandoning a bounty removes it without recording a completion', () => {
  const account = accountWithOffers([601]);
  const template = [{ TemplateId: 601, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100 }];
  const condition = [{ TemplateId: 601, CondictionId: 1, CondictionType: 17, Para1: 20001, Para2: 2 }];
  acceptBountyTask(account, 0, template, condition);
  const abandoned = abandonBountyTask(account, 601);
  assert.equal(abandoned.ok, true);
  assert.equal(abandoned.removedInfo.isComplete, true);
  assert.equal(account.gameState.offerRewardActiveTask, null);
  assert.equal(bountyDailyCount(account.gameState), 0);
});

test('accepting a bounty removes it from the board so it cannot be accepted again', () => {
  const account = accountWithOffers([26, 100, 101, 102, 103]);
  const template = [{ TemplateId: 26, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 5 }];
  const condition = [{ TemplateId: 26, CondictionId: 1, CondictionType: 6, Para1: 0, Para2: 1 }];
  const accepted = acceptBountyTask(account, 0, template, condition);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.taskInfo.templateId, 26);
  assert.deepEqual(account.gameState.offerRewardOffers.templateId, [100, 101, 102, 103]);
  assert.deepEqual(account.gameState.offerRewardOffers.qualitys, [1, 1, 1, 1]);
  assert.deepEqual(account.gameState.offerRewardOffers.isIsValid, [true, true, true, true]);
  // The removed offer can no longer be resolved for acceptance.
  const again = acceptBountyTask(account, 0, template, condition);
  assert.equal(again.ok, false);
  assert.equal(again.reason, 'bounty-already-active');
});

test('completing a bounty removes it from the board for bounties accepted before the fix', () => {
  const account = {
    userId: 9,
    grade: 80,
    gameState: {
      offerRewardOffers: { templateId: [26, 100], qualitys: [1, 1], isIsValid: [true, true] },
      offerRewardActiveTask: { templateId: 26, quality: 5, conditionProgress: [1] },
    },
  };
  const completed = completeBountyTask(account, 26);
  assert.equal(completed.ok, true);
  assert.equal(account.gameState.offerRewardActiveTask, null);
  assert.deepEqual(account.gameState.offerRewardOffers.templateId, [100]);
});

test('a partially consumed board is reused on reopen instead of regenerating', () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    TemplateId: 700 + index, Type: 0, NeedMinLevel: 1, NeedMaxLevel: 100, Rands: 1,
  }));
  const account = accountWithOffers([700, 701, 702, 703]);
  const result = refreshStandardBountyOffers(account, { isButton: false }, rows, 3, { nowMs: Date.now() });
  assert.equal(result.ok, true);
  assert.deepEqual(result.offerRewardPayload.templateId, [700, 701, 702, 703]);
});
