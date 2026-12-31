'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ONLINE_REWARD_LIMIT_MS,
  claimOnlineReward,
  drawOnlineReward,
  onlineRewardSnapshot,
  pickWeightedReward,
  recordOnlineDuration,
  utcDayKey,
  vipGradeForExperience,
} = require('./online-rewards');

const NOW = Date.UTC(2026, 9, 26, 12);
const rewards = [
  { Id: 1, ItemId: 208056, ItemNum: 1, Random: 50 },
  { Id: 2, ItemId: -500, ItemNum: 20, Random: 150 },
  { Id: 3, ItemId: -5500, ItemNum: 10, Random: 100 },
];

test('online time awards one draw at each shipped five-minute threshold up to 40 minutes', () => {
  const dayKey = utcDayKey(NOW);
  let gameState = recordOnlineDuration({}, 5 * 60_000 - 1, NOW);
  let info = onlineRewardSnapshot(gameState, rewards, NOW).response;
  assert.equal(info.rewardTime, 0);
  assert.equal(info.leftTime, 1);

  gameState = recordOnlineDuration(gameState, 1, NOW);
  info = onlineRewardSnapshot(gameState, rewards, NOW).response;
  assert.equal(info.rewardTime, 1);
  assert.equal(info.leftTime, 300);
  assert.equal(info.allItem.length, rewards.length);
  assert.equal(info.allItem[1].itemId, -500);

  gameState = recordOnlineDuration(gameState, ONLINE_REWARD_LIMIT_MS, NOW + 1);
  info = onlineRewardSnapshot(gameState, rewards, NOW + 1).response;
  assert.equal(info.rewardTime, 8);
  assert.equal(info.leftTime, -1);
  assert.equal(gameState.onlineRewardProgress.onlineMs, ONLINE_REWARD_LIMIT_MS);

  const nextDay = NOW + 24 * 60 * 60_000;
  info = onlineRewardSnapshot(gameState, rewards, nextDay).response;
  assert.equal(info.rewardTime, 0);
  assert.equal(info.leftTime, 300);
  assert.equal(gameState.onlineRewardProgress.dayKey, dayKey);
});

test('weighted online rewards follow the shipped item weights and clamp the random input', () => {
  assert.equal(pickWeightedReward(rewards, () => 0).id, 1);
  assert.equal(pickWeightedReward(rewards, () => 0.17).id, 2);
  assert.equal(pickWeightedReward(rewards, () => 0.7).id, 3);
  assert.equal(pickWeightedReward(rewards, () => 1).id, 3);
});

test('draw selection is reserved across repeated requests and claimed once into the right destination', () => {
  let gameState = recordOnlineDuration({}, 5 * 60_000, NOW);
  const firstDraw = drawOnlineReward(gameState, rewards, NOW, () => 0);
  assert.equal(firstDraw.ok, true);
  assert.equal(firstDraw.response.op, 2);
  assert.equal(firstDraw.response.rewardTime, 0);
  gameState = { ...gameState, onlineRewardProgress: firstDraw.progress };

  const repeatedDraw = drawOnlineReward(gameState, rewards, NOW, () => 0.99);
  assert.equal(repeatedDraw.reward.id, firstDraw.reward.id);

  const rejected = claimOnlineReward(gameState, [{ ...firstDraw.reward, itemId: 9999 }], rewards,
    new Map([[208056, { MaxCount: 10 }]]), 100, [], NOW);
  assert.equal(rejected.ok, false);
  assert.equal(gameState.onlineRewardProgress.claimedDraws, 0);

  const claimed = claimOnlineReward(gameState, [firstDraw.reward], rewards,
    new Map([[208056, { MaxCount: 10 }]]), 100, [], NOW);
  assert.equal(claimed.ok, true);
  assert.deepEqual(claimed.gameState.inventory, [
    { id: 1, templateId: 208056, count: 1, bagType: 1, objectId: 0, pos: 0 },
  ]);
  assert.equal(claimed.gameState.onlineRewardProgress.claimedDraws, 1);
  assert.equal(claimed.gameState.onlineRewardProgress.pendingReward, null);

  const replay = claimOnlineReward(claimed.gameState, [firstDraw.reward], rewards,
    new Map([[208056, { MaxCount: 10 }]]), 100, [], NOW);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'no-pending-reward');
});

test('bound Balens and VIP EXP rewards update their local account balances', () => {
  const vipThresholds = [
    { Types: 4, Grades: 0, Data: 0 },
    { Types: 4, Grades: 1, Data: 60 },
    { Types: 4, Grades: 2, Data: 120 },
  ];
  assert.equal(vipGradeForExperience(119, vipThresholds), 1);
  assert.equal(vipGradeForExperience(120, vipThresholds), 2);

  for (const reward of [rewards[1], rewards[2]]) {
    let gameState = recordOnlineDuration({}, 5 * 60_000, NOW);
    const draw = drawOnlineReward(gameState, [reward], NOW, () => 0);
    gameState = { ...gameState, onlineRewardProgress: draw.progress };
    const result = claimOnlineReward(gameState, [draw.reward], [reward], new Map(), 100,
      vipThresholds, NOW);
    assert.equal(result.ok, true);
    if (reward.ItemId === -500) {
      assert.equal(result.gameState.boundBalens, 20);
      assert.equal(result.currencyChanged, true);
    } else {
      assert.equal(result.gameState.vipGp, 10);
      assert.equal(result.gameState.vipGrade, 0);
      assert.equal(result.vipExpChanged, true);
    }
  }
});

test('a full bag sends the reward by mail and consumes the draw', () => {
  const bagCapacity = 1;
  const fullInventory = [
    { id: 1, templateId: 100, count: 1, bagType: 1, objectId: 0, pos: 0 },
  ];
  let gameState = recordOnlineDuration({ inventory: fullInventory }, 5 * 60_000, NOW);
  const draw = drawOnlineReward(gameState, [rewards[0]], NOW, () => 0);
  gameState = { ...gameState, onlineRewardProgress: draw.progress };
  const result = claimOnlineReward(gameState, [draw.reward], [rewards[0]],
    new Map([[208056, { MaxCount: 10 }]]), bagCapacity, [], NOW);
  assert.equal(result.ok, true);
  assert.equal(result.gameState.mailbox[0].attachments[0].templateId, 208056);
  assert.equal(result.gameState.onlineRewardProgress.claimedDraws, 1);
  assert.equal(result.gameState.onlineRewardProgress.pendingReward, null);
});