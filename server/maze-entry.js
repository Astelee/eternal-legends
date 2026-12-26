'use strict';

const { dayStartAtReset } = require('./daily-sign');
const { MAZE_VARIANTS } = require('./maze-info');
const { readRun, startReleaseCampaignRun } = require('./release-campaign');

const MAZE_STONE_ITEM_ID = 208008;
const PURGATORY_STONE_ITEM_ID = 208037;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function mazeIndexForCampaignId(campaignId) {
  const id = Number(campaignId);
  for (const [index, variant] of MAZE_VARIANTS) {
    if (variant.campaignId === id) return index;
  }
  return -1;
}

function dailyProgress(progress = {}, index, now = Date.now()) {
  const variant = MAZE_VARIANTS.get(Number(index));
  if (!variant) return null;
  const resetAt = dayStartAtReset(now);
  const storedResetAt = int(progress.dailyResetAt, -1);
  const sameDay = storedResetAt === resetAt;
  return {
    ...progress,
    enterCount: sameDay ? int(progress.enterCount) : 0,
    maxEnterCount: int(progress.maxEnterCount, variant.defaultMaxEnterCount),
    dailyResetAt: resetAt,
    maxIndex: Math.min(variant.maxFloor, int(progress.maxIndex)),
    towerIndex: Math.min(variant.maxFloor, int(progress.towerIndex)),
  };
}

function consumeMainBagItems(inventory, templateId, count) {
  const requested = int(count);
  const rows = Array.isArray(inventory) ? inventory : [];
  const available = rows.reduce((sum, item) => (
    Number(item && item.templateId) === Number(templateId)
      && Number(item && (item.bagType ?? 1)) === 1
      && (Number(item && item.objectId) || 0) === 0
      ? sum + int(item && item.count) : sum
  ), 0);
  if (!requested || available < requested) return null;

  let remaining = requested;
  const next = [];
  for (const source of rows) {
    const item = { ...source };
    const eligible = Number(item.templateId) === Number(templateId)
      && Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0;
    if (eligible && remaining > 0) {
      const consumed = Math.min(remaining, int(item.count));
      item.count = int(item.count) - consumed;
      remaining -= consumed;
    }
    if (int(item.count) > 0) next.push(item);
  }
  return remaining === 0 ? next : null;
}

function mazeEntryItemRequirement(index, isDouble, progress) {
  const firstGroundEntry = Number(index) === 0
    && int(progress.maxIndex) === 0 && int(progress.towerIndex) === 0;
  if (Number(index) === 0) {
    return Number(isDouble) === 2 && !firstGroundEntry
      ? { itemId: MAZE_STONE_ITEM_ID, count: 1 }
      : null;
  }
  if (Number(index) === 1) return { itemId: MAZE_STONE_ITEM_ID, count: 1 };
  if (Number(index) === 2) return { itemId: PURGATORY_STONE_ITEM_ID, count: 3 };
  return null;
}

function prepareMazeEntry(gameState = {}, {
  campaignId, chooseIndex, isDouble, campaign, maps, grade, stamina,
  runId, now = Date.now(),
} = {}) {
  const index = mazeIndexForCampaignId(campaignId);
  const variant = MAZE_VARIANTS.get(index);
  const mapRows = (Array.isArray(maps) ? maps : [])
    .filter((map) => Number(map && map.Id) > 0
      && Number(map.CampaignId) === Number(campaignId))
    .sort((left, right) => Number(left.Id) - Number(right.Id));
  if (!variant || !campaign || Number(campaign.CampaignId) !== Number(campaignId)
    || !mapRows.length || mapRows.length > variant.maxFloor) {
    return { ok: false, reason: 'maze-release-data-missing' };
  }

  const progressByIndex = gameState.mazeProgress && typeof gameState.mazeProgress === 'object'
    ? gameState.mazeProgress : {};
  const progress = dailyProgress(progressByIndex[String(index)] || {}, index, now);
  const storedRun = readRun(gameState, campaignId);
  const selection = Number(chooseIndex);

  if (selection === 0) {
    const activeRun = storedRun.activeRun;
    if (!activeRun || activeRun.status !== 'active'
      || !mapRows.some((map) => Number(map.Id) === Number(activeRun.mapId))) {
      return { ok: false, reason: 'no-active-run', index, progress };
    }
    return {
      ok: true,
      index,
      continueRun: true,
      mapId: Number(activeRun.mapId),
      activeRun,
      progress,
      gameState: {
        ...gameState,
        mazeProgress: { ...progressByIndex, [String(index)]: progress },
      },
      inventoryChanged: false,
      staminaAfter: Math.max(0, Math.floor(Number(stamina) || 0)),
    };
  }

  if (selection !== 1) return { ok: false, reason: 'invalid-entry-selection', index, progress };
  if (storedRun.activeRun && storedRun.activeRun.status === 'active') {
    return { ok: false, reason: 'active-run-exists', index, progress };
  }
  if (progress.enterCount >= progress.maxEnterCount) {
    return { ok: false, reason: 'daily-entry-limit', index, progress };
  }
  if ((Number(grade) || 1) < (Number(campaign.MinLevel) || 1)) {
    return { ok: false, reason: 'level-too-low', index, progress };
  }
  if (progress.maxIndex >= Math.min(variant.maxFloor, mapRows.length)) {
    return { ok: false, reason: 'maze-complete', index, progress };
  }

  const itemRequirement = mazeEntryItemRequirement(index, isDouble, progress);
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const nextInventory = itemRequirement
    ? consumeMainBagItems(inventory, itemRequirement.itemId, itemRequirement.count) : inventory;
  if (itemRequirement && !nextInventory) {
    return {
      ok: false,
      reason: 'required-entry-item-missing',
      index,
      progress,
      itemRequirement,
    };
  }

  // maxIndex is the highest completed floor. A new attempt begins at the next
  // uncleared floor; the Continue button is reserved for the persisted active run.
  const startMapIndex = Math.min(progress.maxIndex, mapRows.length - 1);
  const runMaps = mapRows.slice(startMapIndex);
  const run = startReleaseCampaignRun(gameState, {
    campaign,
    map: runMaps[0],
    maps: runMaps,
    grade,
    stamina,
    staminaCost: 0,
    runId,
    now,
    previousCampaignCleared: true,
  });
  if (!run.ok) return { ...run, index, progress };

  const nextProgress = {
    ...progress,
    enterCount: progress.enterCount + 1,
    maxEnterCount: progress.maxEnterCount,
    towerIndex: startMapIndex + 1,
  };
  const releaseCampaignRuns = { ...(gameState.releaseCampaignRuns || {}) };
  releaseCampaignRuns[String(campaignId)] = run.state;
  const nextGameState = {
    ...gameState,
    releaseCampaignRuns,
    mazeProgress: { ...progressByIndex, [String(index)]: nextProgress },
  };
  if (itemRequirement) nextGameState.inventory = nextInventory;
  return {
    ok: true,
    index,
    continueRun: false,
    mapId: Number(run.state.activeRun.mapId),
    activeRun: run.state.activeRun,
    progress: nextProgress,
    gameState: nextGameState,
    inventoryChanged: Boolean(itemRequirement),
    consumedItem: itemRequirement || null,
    staminaAfter: run.staminaAfter,
  };
}

module.exports = {
  MAZE_STONE_ITEM_ID,
  PURGATORY_STONE_ITEM_ID,
  mazeIndexForCampaignId,
  dailyProgress,
  consumeMainBagItems,
  mazeEntryItemRequirement,
  prepareMazeEntry,
};
