'use strict';

const { dayStartAtReset } = require('./daily-sign');

const MAZE_VARIANTS = new Map([
  [0, { campaignId: 8001, maxFloor: 100, defaultMaxEnterCount: 1 }], // Forgotten Catacombs
  [1, { campaignId: 8101, maxFloor: 30, defaultMaxEnterCount: 1 }], // Tormented Necropolis
  [2, { campaignId: 8301, maxFloor: 30, defaultMaxEnterCount: 1 }], // Purgatory Crypt
]);

function nonNegativeInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function mazeInfoForAccount(account, requestedIndex, campaignTemplates, now = Date.now()) {
  const index = Number(requestedIndex);
  const variant = MAZE_VARIANTS.get(index);
  if (!account || !variant || !campaignTemplates || !campaignTemplates.has(variant.campaignId)) {
    return null;
  }

  const progressByIndex = account.gameState && account.gameState.mazeProgress;
  const progress = progressByIndex && typeof progressByIndex === 'object'
    ? progressByIndex[String(index)] || {}
    : {};
  const enterCount = Number(progress.dailyResetAt) === dayStartAtReset(now)
    ? nonNegativeInteger(progress.enterCount, 0) : 0;
  const maxIndex = Math.min(variant.maxFloor, nonNegativeInteger(progress.maxIndex, 0));
  // The shipped Maze UI blocks entry whenever enterCount >= maxEnterCount.
  // A brand-new character therefore needs a non-zero allowance before its
  // first entry. Preserve explicit persisted limits, including an intentional 0.
  const maxEnterCount = nonNegativeInteger(progress.maxEnterCount, variant.defaultMaxEnterCount);
  const storedTowerIndex = Math.min(variant.maxFloor, nonNegativeInteger(progress.towerIndex, 0));
  const runs = account.gameState && account.gameState.releaseCampaignRuns;
  const activeRun = runs && typeof runs === 'object'
    ? runs[String(variant.campaignId)] && runs[String(variant.campaignId)].activeRun
    : null;
  const activeRunFloor = activeRun && activeRun.status === 'active'
    ? Math.min(variant.maxFloor, Math.max(1,
      nonNegativeInteger(Number(activeRun.mapId) - variant.campaignId + 1, 1)))
    : 0;
  // The native Maze panel selects its Continue page from towerIndex. Older or
  // partial saves can retain an active run without that progress field, so
  // recover the current floor from the persisted run and keep Continue visible.
  const towerIndex = Math.max(storedTowerIndex, activeRunFloor);

  return {
    campaignId: variant.campaignId,
    index,
    enterCount,
    maxEnterCount,
    freeEnterCount: nonNegativeInteger(progress.freeEnterCount, 0),
    towerIndex,
    maxIndex,
    order: nonNegativeInteger(progress.order, 0),
    totalGp: nonNegativeInteger(progress.totalGp, 0),
    itemTempIds: typeof progress.itemTempIds === 'string' ? progress.itemTempIds : '',
    firstHitId: nonNegativeInteger(progress.firstHitId, 0),
    firstHitName: typeof progress.firstHitName === 'string' ? progress.firstHitName : '',
    passIndex: Math.min(variant.maxFloor, nonNegativeInteger(progress.passIndex, maxIndex)),
    pass: nonNegativeInteger(progress.pass, 0),
  };
}

module.exports = { MAZE_VARIANTS, mazeInfoForAccount };
