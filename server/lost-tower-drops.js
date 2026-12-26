'use strict';

const { selectDropItemsById } = require('./campaign-drops');

const LOST_TOWER_PLAY_ID = 211;
const DATA_STATUS = 'mapped-uiplay-level-reward-table';

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function findLostTowerLevel(levelId, levelRows) {
  const normalizedLevelId = Number(levelId);
  if (!Number.isSafeInteger(normalizedLevelId) || normalizedLevelId <= 0) return null;
  return rows(levelRows).find((row) => Number(row.UiPlayId) === LOST_TOWER_PLAY_ID
    && Number(row.UiLevelId) === normalizedLevelId
    && Number(row.UiLevelSort) > 0) || null;
}

function resolveLostTowerDropId(levelId, levelRows, rewardType = 'normal') {
  const level = findLostTowerLevel(levelId, levelRows);
  if (!level) return null;
  const field = rewardType === 'first' ? 'FristReward' : rewardType === 'normal' ? 'Reward' : null;
  if (!field) return null;
  const dropId = Number(level[field]);
  return Number.isSafeInteger(dropId) && dropId > 0 ? dropId : null;
}

function selectLostTowerDrops(levelId, levelRows, dropItems,
  { rewardType = 'normal', random = Math.random, options = {} } = {}) {
  const dropId = resolveLostTowerDropId(levelId, levelRows, rewardType);
  if (!dropId) return null;
  // `Item` on t_s_uiplaylevel is a display preview. The server reward is the
  // configured Reward/FristReward DropId; granting both would duplicate loot.
  return selectDropItemsById(dropId, dropItems, random, options);
}

module.exports = {
  DATA_STATUS,
  LOST_TOWER_PLAY_ID,
  findLostTowerLevel,
  resolveLostTowerDropId,
  selectLostTowerDrops,
};
