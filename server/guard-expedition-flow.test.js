'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  completeExpeditionBattle,
  expeditionPayload,
  performExpedition,
  useExpeditionOrder,
} = require('./guard-activities');
const { dayStartAtReset } = require('./daily-sign');

function config() {
  return {
    dailyTimes: 5,
    maxTimes: 45,
    nodes: [
      { AreaId: 1, NodeId: 1, FirstRewards: '2271001,2|-500,10', SweepRewards: '2271001,1' },
      { AreaId: 1, NodeId: 2, FirstRewards: '2271001,3', SweepRewards: '2271001,1' },
      { AreaId: 2, NodeId: 1, FirstRewards: '2271001,4', SweepRewards: '2271001,1' },
    ],
    milestones: [{ Num: 2, AccumulateRewards: '2271002,3' }],
  };
}

function grantLog() {
  const rewards = [];
  return {
    rewards,
    grant(account, drops) {
      rewards.push(...drops);
      return { ok: true, rewards: drops };
    },
  };
}

test('challenge reserves an attempt and only a battle win grants first-clear rewards', () => {
  const account = { userId: 7, gameState: {} };
  const drops = grantLog();
  const started = performExpedition(account, { op: 2, areaId: 1, nodeId: 1 }, config(), drops.grant);

  assert.equal(started.ok, true);
  assert.equal(started.action, 'challenge');
  assert.equal(started.state.rewardTimes, 1);
  assert.equal(started.state.areas[0].finishNodeId, 0);
  assert.equal(started.state.num, 0);
  assert.deepEqual(drops.rewards, []);

  const cleared = completeExpeditionBattle(account, 1, 1, config(), drops.grant);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.action, 'clear');
  assert.equal(cleared.state.areas[0].finishNodeId, 1);
  assert.equal(cleared.state.num, 1);
  assert.deepEqual(drops.rewards, [
    { itemId: 2271001, count: 2, isBind: true },
    { itemId: -500, count: 10, isBind: true },
  ]);
  assert.equal(expeditionPayload(account, config()).areaInfo[0].finishNodeId, 1);
});

test('a loss keeps its attempt spent and does not advance progression or grant rewards', () => {
  const account = { userId: 8, gameState: {} };
  const drops = grantLog();
  performExpedition(account, { op: 2, areaId: 1, nodeId: 1 }, config(), drops.grant);

  const state = expeditionPayload(account, config());
  assert.equal(state.rewardTimes, 1);
  assert.equal(state.areaInfo[0].finishNodeId, 0);
  assert.equal(state.num, 0);
  assert.deepEqual(drops.rewards, []);
});

test('a failed reward grant leaves the stage uncleared and a later area stays locked', () => {
  const account = { userId: 9, gameState: {} };
  const started = performExpedition(account, { op: 2, areaId: 1, nodeId: 1 }, config(),
    () => ({ ok: true }));
  const failed = completeExpeditionBattle(account, 1, 1, config(),
    () => ({ ok: false, reason: 'bag-full' }));

  assert.equal(started.ok, true);
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'bag-full');
  assert.equal(expeditionPayload(account, config()).areaInfo[0].finishNodeId, 0);
  assert.equal(expeditionPayload(account, config()).areaInfo.length, 1);
});

test('single sweep, sweep-all, and milestone claim honor progress and settle once', () => {
  const day = new Date(dayStartAtReset(Date.now())).toISOString().slice(0, 10);
  const account = {
    userId: 11,
    gameState: {
      guardExpedition: {
        day, rewardTimes: 0, buyTimes: 5, payRewardTimes: 0, num: 2,
        rewards: [], areas: [{ areaId: 1, maxNodeId: 2, finishNodeId: 2 }],
      },
    },
  };
  const drops = grantLog();

  const singleSweep = performExpedition(account, { op: 3, areaId: 1, nodeId: 2 }, config(), drops.grant);
  assert.equal(singleSweep.ok, true);
  assert.equal(singleSweep.action, 'sweep');
  assert.deepEqual(drops.rewards, [
    { itemId: 2271001, count: 1, isBind: true },
  ]);
  assert.equal(singleSweep.state.areas[0].finishNodeId, 2,
    'repeat sweep does not advance first-clear progress');
  assert.equal(singleSweep.state.num, 2,
    'repeat sweep does not increment milestone progress');

  const sweepAll = performExpedition(account, { op: 6 }, config(), drops.grant);
  assert.equal(sweepAll.ok, true);
  assert.equal(sweepAll.action, 'sweep-all');
  assert.deepEqual(drops.rewards.slice(1), [
    { itemId: 2271001, count: 1, isBind: true },
    { itemId: 2271001, count: 1, isBind: true },
  ], 'one-click sweep grants only release rewards for previously cleared nodes');
  assert.equal(sweepAll.state.rewardTimes, 3);

  const milestone = performExpedition(account, { op: 5, num: 2 }, config(), drops.grant);
  assert.equal(milestone.ok, true);
  assert.equal(milestone.action, 'milestone');
  assert.deepEqual(milestone.rewards, [{ itemId: 2271002, count: 3, isBind: true }]);
  assert.deepEqual(account.gameState.guardExpedition.rewards, ['2']);
  const duplicate = performExpedition(account, { op: 5, num: 2 }, config(), drops.grant);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.reason, 'expedition-milestone-claimed');
  assert.equal(drops.rewards.length, 4, 'duplicate claim grants no second reward');
});

test('unused purchased Guard Expedition Orders roll over and item use refreshes the paid balance', () => {
  const account = {
    userId: 10,
    gameState: {
      guardExpedition: {
        day: '2000-01-01', rewardTimes: 4, buyTimes: 5, payRewardTimes: 2,
        num: 0, rewards: [], areas: [{ areaId: 1, maxNodeId: 2, finishNodeId: 0 }],
      },
      inventory: [{ pos: 3, bagType: 1, objectId: 0, templateId: 208088, count: 2 }],
    },
  };
  const settings = config();
  const before = expeditionPayload(account, settings);
  assert.equal(before.rewardTimes, 0);
  assert.equal(before.buyTimes, 3);
  assert.equal(before.payRewardTimes, 0);

  const used = useExpeditionOrder(account, { pos: 3, count: 2, bagType: 1 }, settings);
  assert.equal(used.ok, true);
  assert.equal(used.count, 2);
  assert.equal(used.state.buyTimes, 5);
  assert.deepEqual(account.gameState.inventory, []);
});
