'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  achievementBoardInfo,
  achievementListInfo,
  achievementSummary,
  claimAchievement,
  createAchievementMetrics,
  createAchievementProgress,
  parseAchievementAwards,
} = require('./achievement-system');

const achievementRows = [
  { Id: 1, Type1: 0, Type2: 0, Type3: 1, Target: 10, Achievement: 0, Award: '-1000,10' },
  { Id: 2, Type1: 1, Type2: 1, Type3: 2, Target: 5, Achievement: 10, Award: '-1000,2' },
  { Id: 3, Type1: 1, Type2: 1, Type3: 2, Target: 8, Achievement: 20, Award: '-1000,3' },
  { Id: 4, Type1: 1, Type2: 2, Type3: 3, Target: 500, Achievement: 40, Award: '-1000,4' },
];

const categories = [
  { Type1: 1, Type2: 1 },
  { Type1: 1, Type2: 2 },
];

test('achievement metrics use live level, rating, equipped item level and strengthen grade', () => {
  const account = {
    userId: 7,
    grade: 6,
    gameState: {
      inventory: [
        { templateId: 101, bagType: 4, objectId: 7, strengthenGrade: 3 },
        { templateId: 102, bagType: 1, objectId: 0, strengthenGrade: 99 },
      ],
    },
  };
  const metric = createAchievementMetrics({
    account,
    itemTemplates: new Map([
      [101, { MasterType: 1, NeedGrades: 10 }],
      [102, { MasterType: 1, NeedGrades: 90 }],
    ]),
    battlePower: () => 650,
  });
  assert.equal(metric({ Type3: 2 }), 6);
  assert.equal(metric({ Type3: 3 }), 650);
  assert.equal(metric({ Type3: 4, Limit: 5 }), 1);
  assert.equal(metric({ Type3: 6, Limit: 3 }), 1);
  assert.equal(metric({ Type3: 4, Limit: 11 }), 0);
});

test('Character Journey metrics read Maze, Sylph Expedition, Sylph Island and Outland state', () => {
  const account = {
    userId: 8,
    grade: 80,
    gameState: {
      mazeProgress: {
        0: { maxIndex: 7, towerIndex: 8 },
        1: { maxIndex: 12, towerIndex: 13 },
      },
      sylphExpedition: { nowIndex: 8, clearedStageIds: [1, 2, 3, 4, 5, 6, 7, 8] },
      achievementCounters: { sylphIslandBattles: 23 },
      petChallenge: { outlandBattleCount: 4, challengeLog: [{}, {}, {}, {}, {}] },
    },
  };
  const metric = createAchievementMetrics({ account });
  assert.equal(metric({ Type3: 1201 }), 12, 'Maze progress counts completed maxIndex, not an active towerIndex');
  assert.equal(metric({ Type3: 1202 }), 8);
  assert.equal(metric({ Type3: 1203 }), 23);
  assert.equal(metric({ Type3: 1204 }), 5, 'legacy challenge logs preserve completed Outland history');
});

test('achievement summaries and board progress use persistent claimed IDs', () => {
  const state = { claimedAchievementIds: [2] };
  const metrics = (row) => row.Type3 === 1 ? 0 : row.Id === 2 ? 5 : 0;
  const progress = createAchievementProgress({ state, achievementRows, metrics });
  assert.deepEqual(achievementSummary(state, achievementRows, progress), {
    totalPoint: 10,
    pointInfo: [{ type1: 1, point: 10 }],
  });
  assert.deepEqual(achievementListInfo(state, achievementRows, 1, 1, progress), [
    { id: 2, value: 5, status: 2 },
    { id: 3, value: 0, status: 0 },
  ]);
  const boards = achievementBoardInfo(state, achievementRows, categories, progress);
  assert.deepEqual(boards, [
    { type1: 0, type2: 0, value: 1, showRedPoint: true },
    { type1: 1, type2: 1, value: 1, showRedPoint: false },
    { type1: 1, type2: 2, value: 0, showRedPoint: false },
  ]);
});

test('achievement claim validates client field order and grants exactly once', () => {
  const state = {};
  let grants = 0;
  const progress = () => 5;
  const request = { op: 2, id: 2, type1: 1, type2: 1 };
  const result = claimAchievement({
    state,
    request,
    achievementRows,
    progressFor: progress,
    grantRewards(rewards, inputState) {
      grants += 1;
      assert.deepEqual(rewards, [{ itemId: -1000, count: 2, isBind: true }]);
      return { ok: true, state: { ...inputState, inventory: [{ templateId: -1000, count: 2 }] } };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.row.Id, 2);
  assert.deepEqual(result.state.claimedAchievementIds, [2]);
  assert.equal(state.claimedAchievementIds, undefined);

  const duplicate = claimAchievement({
    state: result.state,
    request,
    achievementRows,
    progressFor: progress,
    grantRewards() { grants += 1; return { ok: true, state: {} }; },
  });
  assert.equal(duplicate.reason, 'already-claimed');
  assert.equal(grants, 1);
});

test('achievement claims reject insufficient progress and unsupported reward definitions', () => {
  const request = { op: 2, id: 2, type1: 1, type2: 1 };
  const incomplete = claimAchievement({
    state: {}, request, achievementRows, progressFor: () => 4,
    grantRewards() { assert.fail('must not grant before target'); },
  });
  assert.equal(incomplete.reason, 'achievement-not-complete');

  assert.deepEqual(parseAchievementAwards('-1000,10|701,2'), [
    { itemId: -1000, count: 10, isBind: true },
    { itemId: 701, count: 2, isBind: true },
  ]);
  assert.equal(parseAchievementAwards('not-an-item,1'), null);
});

test('summary milestone claims are separate from achievement points', () => {
  const result = claimAchievement({
    state: { claimedAchievementIds: [2] },
    request: { op: 2, id: 1, type1: 0, type2: 0 },
    achievementRows,
    progressFor: (row) => row.Type1 === 0 ? 10 : 0,
    grantRewards: () => ({ ok: true, state: {} }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.claimedAchievementIds, [2]);
  assert.deepEqual(result.state.claimedAchievementSummaryIds, [1]);
});
