'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { soloArenaRankRewardGold } = require('./solo-arena-rank-rewards');

test('Solo Arena daily Gold matches the client rank schedule at every tier boundary', () => {
  const cases = [
    [0, 0], [1, 800_000], [2, 600_000], [3, 500_000], [4, 400_000],
    [5, 390_000], [11, 330_000], [12, 325_000], [51, 130_000],
    [52, 129_900], [1340, 1_100], [1341, 1_000], [1342, 1_000],
  ];
  for (const [rank, reward] of cases) {
    assert.equal(soloArenaRankRewardGold(rank), reward, `rank ${rank}`);
  }
});

test('invalid Solo Arena rank values do not produce a reward', () => {
  for (const rank of [-1, Number.NaN, Number.POSITIVE_INFINITY, 'invalid']) {
    assert.equal(soloArenaRankRewardGold(rank), 0);
  }
});
