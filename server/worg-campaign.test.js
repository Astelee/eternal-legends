'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  WORG_ENTRY_STAMINA_COST,
  WORG_ENTRY_NODE_ID,
  WORG_MOB_NODE_IDS,
  WORG_BOSS_NODE_ID,
  startWorgRun,
  abandonWorgRun,
  worgVisibleNodeIds,
  nextWorgTargetNodeId,
  completeWorgNode,
  prepareWorgChest,
  claimWorgChest,
  canFightWorgNode,
} = require('./worg-campaign');

test('Worg Lair entry uses the shipped level and stamina gate', () => {
  assert.equal(startWorgRun({}, { grade: 4, stamina: 200 }).reason, 'level-too-low');
  assert.equal(startWorgRun({}, { grade: 5, stamina: WORG_ENTRY_STAMINA_COST - 1 }).reason,
    'not-enough-stamina');
  const entry = startWorgRun({}, { grade: 5, stamina: 200, runId: 'first', now: 100 });
  assert.equal(entry.ok, true);
  assert.equal(entry.staminaAfter, 180);
  assert.equal(entry.state.activeRun.runId, 'first');
});

test('re-entering Worg after refresh starts a fresh attempt and charges stamina again', () => {
  const first = startWorgRun({}, { grade: 6, stamina: 200, runId: 'active', now: 100 });
  const refreshed = startWorgRun({
    worgLair: {
      ...first.state,
      activeRun: {
        ...first.state.activeRun,
        clearedNodeIds: [WORG_MOB_NODE_IDS[0]],
        chestClaimed: true,
      },
    },
  }, {
    grade: 6,
    stamina: first.staminaAfter,
    runId: 'after-refresh',
    now: 200,
  });
  assert.equal(refreshed.resumed, false);
  assert.equal(refreshed.staminaAfter, 160);
  assert.equal(refreshed.state.attempts, 2);
  assert.equal(refreshed.state.activeRun.runId, 'after-refresh');
  assert.deepEqual(refreshed.state.activeRun.clearedNodeIds, []);
  assert.equal(refreshed.state.activeRun.chestClaimed, false);
});

test('Worg Bronze Chest opens once, reuses its pending reward, and hides after claim', () => {
  const first = startWorgRun({}, { grade: 5, stamina: 200, runId: 'chest', now: 100 });
  const opened = prepareWorgChest({ worgLair: first.state }, 102104, 30000);
  assert.equal(opened.ok, true);
  assert.equal(opened.rewardGold, 30000);

  const reopened = prepareWorgChest({ worgLair: opened.state }, 102104, 50000);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.rewardGold, 30000, 'declining and reopening keeps the offered amount');

  const claimed = claimWorgChest({ worgLair: reopened.state }, 102104);
  assert.equal(claimed.ok, true);
  assert.equal(claimed.rewardGold, 30000);
  assert.equal(claimed.state.activeRun.chestClaimed, true);
  assert.equal(claimed.state.activeRun.pendingChestGold, 0);
  assert.equal(worgVisibleNodeIds({ worgLair: claimed.state }).includes(102104), false);
  assert.equal(claimWorgChest({ worgLair: claimed.state }, 102104).reason, 'chest-already-claimed');
});

test('Worg Bronze Chest cannot be claimed before opening or outside an active run', () => {
  const first = startWorgRun({}, { grade: 5, stamina: 200, runId: 'chest', now: 100 });
  assert.equal(claimWorgChest({ worgLair: first.state }, 102104).reason, 'chest-not-opened');
  assert.equal(prepareWorgChest({ worgLair: first.state }, 102104, 0).reason, 'invalid-chest-reward');
  assert.equal(prepareWorgChest({}, 102104, 10000).reason, 'no-active-run');
});

test('exiting an unfinished Worg run makes the next entry a fresh attempt', () => {
  const first = startWorgRun({}, { grade: 6, stamina: 200, runId: 'first', now: 100 });
  const afterMob = completeWorgNode({ worgLair: first.state }, WORG_MOB_NODE_IDS[0]);
  const exited = abandonWorgRun({ worgLair: afterMob.state });
  assert.equal(exited.activeRun.status, 'abandoned');
  assert.deepEqual(exited.activeRun.clearedNodeIds, [WORG_MOB_NODE_IDS[0]]);

  const next = startWorgRun({ worgLair: exited }, {
    grade: 6,
    stamina: first.staminaAfter,
    runId: 'second',
    now: 200,
  });
  assert.equal(next.ok, true);
  assert.equal(next.resumed, false);
  assert.equal(next.staminaAfter, 160);
  assert.equal(next.state.activeRun.attempt, 2);
  assert.deepEqual(next.state.activeRun.clearedNodeIds, []);
  assert.equal(nextWorgTargetNodeId({ worgLair: next.state }), WORG_MOB_NODE_IDS[0]);
  assert.deepEqual(worgVisibleNodeIds({ worgLair: next.state }), [
    WORG_ENTRY_NODE_ID, ...WORG_MOB_NODE_IDS, 102104,
  ]);
});

test('the first Worg run clears four shipped mob nodes and keeps Wulfgar locked', () => {
  let state = startWorgRun({}, { grade: 6, stamina: 200, runId: 'first', now: 100 }).state;
  assert.deepEqual(worgVisibleNodeIds({ worgLair: state }), [
    WORG_ENTRY_NODE_ID, ...WORG_MOB_NODE_IDS, 102104,
  ]);
  assert.equal(nextWorgTargetNodeId({ worgLair: state }), WORG_MOB_NODE_IDS[0]);
  assert.equal(canFightWorgNode({ worgLair: state }, 102109), false);
  assert.equal(canFightWorgNode({ worgLair: state }, WORG_MOB_NODE_IDS[0]), true);

  for (const [index, nodeId] of WORG_MOB_NODE_IDS.entries()) {
    const result = completeWorgNode({ worgLair: state }, nodeId);
    assert.equal(result.ok, true);
    assert.equal(result.firstRunFinished, index === WORG_MOB_NODE_IDS.length - 1);
    state = result.state;
  }
  assert.equal(state.firstClear, true);
  assert.equal(state.activeRun.status, 'first-clear');
  assert.equal(worgVisibleNodeIds({ worgLair: state }).includes(WORG_BOSS_NODE_ID), false);
  assert.equal(nextWorgTargetNodeId({ worgLair: state }), null);
  assert.equal(completeWorgNode({ worgLair: state }, WORG_MOB_NODE_IDS[0]).reason,
    'no-active-run');
});

test('Wulfgar appears after the first clear and respawns on every later attempt', () => {
  let state = startWorgRun({}, { grade: 6, stamina: 200, runId: 'first', now: 100 }).state;
  for (const nodeId of WORG_MOB_NODE_IDS) state = completeWorgNode({ worgLair: state }, nodeId).state;
  const later = startWorgRun({ worgLair: state }, {
    grade: 6,
    stamina: 180,
    runId: 'second',
    now: 200,
  });
  assert.equal(later.state.activeRun.attempt, 2);
  assert.equal(worgVisibleNodeIds({ worgLair: later.state }).includes(WORG_BOSS_NODE_ID), false);
  let secondRunState = later.state;
  for (const nodeId of WORG_MOB_NODE_IDS) {
    const result = completeWorgNode({ worgLair: secondRunState }, nodeId);
    assert.equal(result.ok, true);
    secondRunState = result.state;
  }
  assert.equal(worgVisibleNodeIds({ worgLair: secondRunState }).includes(WORG_BOSS_NODE_ID), true);
  assert.equal(nextWorgTargetNodeId({ worgLair: secondRunState }), WORG_BOSS_NODE_ID);
  const win = completeWorgNode({ worgLair: secondRunState }, WORG_BOSS_NODE_ID);
  assert.equal(win.ok, true);
  assert.equal(win.state.bossDefeated, true);
  assert.equal(win.state.activeRun.status, 'boss-defeated');

  const replay = startWorgRun({ worgLair: win.state }, {
    grade: 6,
    stamina: 140,
    runId: 'third',
    now: 300,
  });
  let replayState = replay.state;
  for (const nodeId of WORG_MOB_NODE_IDS) {
    const result = completeWorgNode({ worgLair: replayState }, nodeId);
    assert.equal(result.ok, true);
    replayState = result.state;
  }
  assert.equal(worgVisibleNodeIds({ worgLair: replayState }).includes(WORG_BOSS_NODE_ID), true,
    'the account-level bossDefeated flag must not hide Wulfgar on a replay');
  assert.equal(nextWorgTargetNodeId({ worgLair: replayState }), WORG_BOSS_NODE_ID);
  const replayBoss = completeWorgNode({ worgLair: replayState }, WORG_BOSS_NODE_ID);
  assert.equal(replayBoss.ok, true, 'a replay can defeat Wulfgar and earn this run’s rewards');
  assert.equal(replayBoss.state.activeRun.status, 'boss-defeated');
});
