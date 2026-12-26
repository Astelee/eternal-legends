'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dayStartAtReset } = require('./daily-sign');
const { MAZE_REVIVE_COST, chargeMazeRevive, resetMazeAttempt } = require('./maze-operations');
const { readRun } = require('./release-campaign');

test('resetting an unfinished Maze floor refunds its attempt but preserves the record', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const original = {
    mazeProgress: { 0: {
      dailyResetAt: dayStartAtReset(now), enterCount: 2, maxEnterCount: 2,
      freeEnterCount: 1, towerIndex: 3, maxIndex: 2, totalGp: 1000,
    } },
    releaseCampaignRuns: { 8001: { attempts: 2, completed: false, activeRun: {
      runId: 'maze-reset-test', attempt: 2, status: 'active', mapId: 8003,
      mapIds: [8003, 8004], mapIndex: 0, clearedNodeIds: [1001], enteredAt: now - 1000,
    } } },
    campaignPositions: { 8003: { x: 1, y: 2 }, 8004: { x: 3, y: 4 }, 8005: { x: 5, y: 6 } },
  };
  const result = resetMazeAttempt(original, 0, { now });

  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.progress.enterCount, 1, 'the unfinished attempt is refunded');
  assert.equal(result.progress.towerIndex, 0);
  assert.equal(result.progress.maxIndex, 2, 'the highest cleared floor remains a record');
  assert.equal(result.progress.totalGp, 1000);
  assert.equal(readRun(result.gameState, 8001).activeRun.status, 'abandoned');
  assert.deepEqual(result.gameState.campaignPositions, { 8005: { x: 5, y: 6 } });
  assert.equal(original.mazeProgress['0'].enterCount, 2, 'input is not mutated');
});

test('legacy unfinished-floor state can reset and a completed Maze is an idempotent no-op', () => {
  const now = Date.parse('2026-10-29T12:00:00.000Z');
  const legacy = { mazeProgress: { 1: {
    dailyResetAt: dayStartAtReset(now), enterCount: 1, maxEnterCount: 1,
    towerIndex: 4, maxIndex: 3,
  } }, campaignPositions: { 8104: { x: 10, y: 20 } } };
  const reset = resetMazeAttempt(legacy, 1, { now });
  assert.equal(reset.ok, true);
  assert.equal(reset.progress.enterCount, 0);
  assert.equal(reset.progress.towerIndex, 0);
  assert.equal(reset.gameState.campaignPositions, undefined);

  const completed = { mazeProgress: { 1: {
    dailyResetAt: dayStartAtReset(now), enterCount: 1, maxEnterCount: 1,
    towerIndex: 4, maxIndex: 4,
  } } };
  const noOp = resetMazeAttempt(completed, 1, { now });
  assert.equal(noOp.ok, true);
  assert.equal(noOp.changed, false);
  assert.equal(noOp.gameState, completed);
  assert.equal(resetMazeAttempt({}, 9, { now }).reason, 'invalid-maze-index');
});

test('Maze revival honors bound-first versus regular-only payment and is atomic on failure', () => {
  assert.equal(MAZE_REVIVE_COST, 5);
  const boundFirst = chargeMazeRevive({ balens: 3, boundBalens: 4 }, 0);
  assert.deepEqual([boundFirst.ok, boundFirst.boundSpent, boundFirst.balensSpent], [true, 4, 1]);
  assert.deepEqual([boundFirst.gameState.boundBalens, boundFirst.gameState.balens], [0, 2]);

  const regularOnly = chargeMazeRevive({ balens: 5, boundBalens: 100 }, 1);
  assert.deepEqual([regularOnly.ok, regularOnly.boundSpent, regularOnly.balensSpent], [true, 0, 5]);
  const insufficientRegular = { balens: 4, boundBalens: 100 };
  const failed = chargeMazeRevive(insufficientRegular, 1);
  assert.equal(failed.reason, 'insufficient-balens');
  assert.deepEqual(insufficientRegular, { balens: 4, boundBalens: 100 });
  assert.equal(chargeMazeRevive({ balens: 5 }, 2).reason, 'invalid-pay-type');
});
