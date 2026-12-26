'use strict';

const { MAZE_VARIANTS } = require('./maze-info');
const { dailyProgress } = require('./maze-entry');
const { readRun, writeRun } = require('./release-campaign');

const MAZE_REVIVE_COST = 5; // release config: Tower_Live, ID 5605

function nonNegativeInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function resetMazeAttempt(gameState = {}, requestedIndex, { now = Date.now() } = {}) {
  const index = Number(requestedIndex);
  const variant = MAZE_VARIANTS.get(index);
  if (!variant) return { ok: false, reason: 'invalid-maze-index' };

  const original = gameState && typeof gameState === 'object' ? gameState : {};
  const progressByIndex = original.mazeProgress && typeof original.mazeProgress === 'object'
    ? original.mazeProgress : {};
  const progress = dailyProgress(progressByIndex[String(index)] || {}, index, now);
  const runState = readRun(original, variant.campaignId);
  const activeRun = runState.activeRun && runState.activeRun.status === 'active'
    ? runState.activeRun : null;
  // towerIndex > maxIndex means the character is midway through an uncleared
  // floor even when recovering legacy progress without a saved run record.
  const incompleteFloor = progress.towerIndex > progress.maxIndex;
  if (!activeRun && !incompleteFloor) {
    return { ok: true, changed: false, index, progress, gameState: original };
  }

  const nextProgress = {
    ...progress,
    // Reset refunds the attempt currently being abandoned so Start can begin
    // that floor again without silently consuming another daily entry.
    enterCount: Math.max(0, progress.enterCount - 1),
    towerIndex: 0,
  };
  let nextGameState = {
    ...original,
    mazeProgress: { ...progressByIndex, [String(index)]: nextProgress },
  };

  if (activeRun) {
    nextGameState = writeRun(nextGameState, variant.campaignId, {
      ...runState,
      activeRun: { ...activeRun, status: 'abandoned', abandonedAt: now },
    });
  }

  const positions = { ...(nextGameState.campaignPositions || {}) };
  const activeMapIds = activeRun && activeRun.mapIds && activeRun.mapIds.length
    ? activeRun.mapIds : [variant.campaignId + Math.max(0, progress.towerIndex - 1)];
  for (const mapId of activeMapIds) delete positions[String(Number(mapId) || 0)];
  if (Object.keys(positions).length) nextGameState.campaignPositions = positions;
  else delete nextGameState.campaignPositions;

  return {
    ok: true,
    changed: true,
    index,
    campaignId: variant.campaignId,
    progress: nextProgress,
    abandonedRunId: activeRun && activeRun.runId || '',
    gameState: nextGameState,
  };
}

function chargeMazeRevive(gameState = {}, payType, cost = MAZE_REVIVE_COST) {
  const type = Number(payType);
  const price = Number(cost);
  if (![0, 1].includes(type)) return { ok: false, reason: 'invalid-pay-type' };
  if (!Number.isSafeInteger(price) || price <= 0) return { ok: false, reason: 'invalid-revive-cost' };

  const state = gameState && typeof gameState === 'object' ? gameState : {};
  const boundBefore = nonNegativeInt(state.boundBalens);
  const regularBefore = nonNegativeInt(state.balens);
  let boundSpent = 0;
  let balensSpent = 0;
  if (type === 0) {
    if (boundBefore + regularBefore < price) return { ok: false, reason: 'insufficient-balens' };
    boundSpent = Math.min(boundBefore, price);
    balensSpent = price - boundSpent;
  } else {
    if (regularBefore < price) return { ok: false, reason: 'insufficient-balens' };
    balensSpent = price;
  }

  return {
    ok: true,
    cost: price,
    boundSpent,
    balensSpent,
    gameState: {
      ...state,
      boundBalens: boundBefore - boundSpent,
      balens: regularBefore - balensSpent,
    },
  };
}

module.exports = { MAZE_REVIVE_COST, resetMazeAttempt, chargeMazeRevive };
