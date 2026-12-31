'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  claimMilestone,
  claimPendingDraw,
  goldenTreeDropList,
  goldenTreeScorePayload,
  prepareDraw,
} = require('./golden-tree');

test('Golden Tree exposes native reward and milestone packages', () => {
  const snapshot = goldenTreeDropList(1_800_000_000_000, {});
  assert.equal(snapshot.open, true);
  assert.equal(snapshot.activeUuid, 'astelye-golden-tree');
  assert.ok(snapshot.dropItem.length > 20);
  assert.ok(snapshot.startTime > 1_000_000_000_000, 'native client timestamps are milliseconds');
  assert.ok(snapshot.endTime > snapshot.startTime);
  assert.deepEqual(snapshot.score.map((entry) => entry.param), [10, 50, 100, 300, 500]);
  assert.deepEqual(snapshot.storey.map((entry) => entry.param), [5, 10, 20, 30, 50]);
  assert.ok(snapshot.dropItem.every((entry) => entry.tempId > 0 && entry.count > 0));
  assert.ok(!snapshot.dropItem.some((entry) => [2030102, 2131168].includes(entry.tempId)),
    'the reward pool must not contain the rejected gold bag or fashion chest');
  assert.ok(snapshot.dropItem.some((entry) => entry.tempId === 2060901),
    'the rare mount cultivation chest must be present in the Golden Tree reward list');
  for (const set of [[1098105, 1108105, 1118105, 1128105], [1098031, 1108031, 1118031, 1128031]]) {
    assert.equal(set.every((itemId) => snapshot.dropItem.some((entry) => entry.tempId === itemId)), true,
      'Moda S rewards must include all four pieces of the set');
  }
});

test('a Balens draw charges once and creates a pending reward without granting it early', () => {
  const account = { gameState: { balens: 300, inventory: [] } };
  const result = prepareDraw(account, { alterType: 2, stickFirst: 1 }, () => 0);
  assert.equal(result.ok, true);
  assert.equal(result.count, 10);
  assert.equal(result.state.balens, 0);
  assert.equal(result.state.goldenTree.count, 10);
  assert.equal(result.state.goldenTree.pending.claimed, false);
  assert.equal(result.rewards.length, 40, 'ten complete four-piece Moda B kits in deterministic first-pool test');
  assert.equal(account.gameState.balens, 300, 'operation returns a new state and does not mutate the account');
});

test('a Golden Wand draw consumes exactly one wand per draw', () => {
  const account = { gameState: {
    balens: 0,
    inventory: [{ id: 1, templateId: 208022, count: 3, bagType: 1, objectId: 0, pos: 0 }],
  } };
  const result = prepareDraw(account, { alterType: 1, stickFirst: 0 }, () => 0);
  assert.equal(result.ok, true);
  assert.equal(result.state.inventory[0].count, 2);
  assert.equal(result.state.balens, 0);
});

test('claim request without a pending draw is safely identified', () => {
  const result = claimPendingDraw({ gameState: {} });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no-pending-draw');
});

test('pending draw is claimable once and cannot be claimed twice', () => {
  const draw = prepareDraw({ gameState: { balens: 30 } },
    { alterType: 1, stickFirst: 1 }, () => 0);
  const account = { gameState: draw.state };
  const first = claimPendingDraw(account);
  assert.equal(first.ok, true);
  assert.equal(first.alreadyClaimed, false);
  assert.equal(first.rewards.length, 4);
  const second = claimPendingDraw({ gameState: first.state });
  assert.equal(second.ok, true);
  assert.equal(second.alreadyClaimed, true);
  assert.deepEqual(second.rewards, []);
});

test('count and floor milestones reject early and duplicate claims', () => {
  const tooEarly = claimMilestone({ gameState: { goldenTree: { count: 9 } } },
    { opType: 5, alterType: 10, processType: 0 });
  assert.equal(tooEarly.reason, 'milestone-not-reached');

  const eligible = { gameState: { goldenTree: { count: 10, floor: 5 } } };
  const claimed = claimMilestone(eligible, { opType: 5, alterType: 10, processType: 0 });
  assert.equal(claimed.ok, true);
  const duplicate = claimMilestone({ gameState: claimed.state },
    { opType: 5, alterType: 10, processType: 0 });
  assert.equal(duplicate.reason, 'milestone-already-claimed');

  const floor = claimMilestone(eligible, { opType: 5, alterType: 5, processType: 1 });
  assert.equal(floor.ok, true);
  const legacyFloor = claimMilestone(eligible, { opType: 6, alterType: 5, processType: 0 });
  assert.equal(legacyFloor.ok, true);
});

test('score snapshot exposes persistent personal draw count', () => {
  const score = goldenTreeScorePayload({ goldenTree: {
    count: 25, claimedCount: [10, 50], claimedFloor: [5, 10],
  } });
  assert.equal(score.count, 25);
  assert.equal(score.curCount, 25);
  assert.equal(score.personRecord, '10,50');
  assert.equal(score.serverRecord, '5,10');
});
