'use strict';

const { selectDropItemsById } = require('./campaign-drops');

const SYLPH_CAMPAIGN_PLAY_IDS = new Set([100, 101]);
const DATA_STATUS = 'mapped-uiplay-level-reward-and-first-clear-tables';

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function findSylphCampaignLevel(playId, levelId, levelRows) {
  const normalizedPlayId = Number(playId);
  const normalizedLevelId = Number(levelId);
  if (!SYLPH_CAMPAIGN_PLAY_IDS.has(normalizedPlayId)
    || !Number.isSafeInteger(normalizedLevelId) || normalizedLevelId <= 0) return null;
  return rows(levelRows).find((row) => Number(row.UiPlayId) === normalizedPlayId
    && Number(row.UiLevelId) === normalizedLevelId
    && Number(row.UiLevelSort) > 0) || null;
}

function resolveSylphCampaignDropIds(playId, levelId, levelRows, rewardType = 'normal') {
  const level = findSylphCampaignLevel(playId, levelId, levelRows);
  if (!level) return null;
  const field = rewardType === 'first' ? 'FristReward' : rewardType === 'normal' ? 'Reward' : null;
  if (!field) return null;
  const dropIds = String(level[field] || '').split('|').map((value) => Number(value.trim()))
    .filter((dropId) => Number.isSafeInteger(dropId) && dropId > 0);
  return dropIds.length ? dropIds : null;
}

function resolveSylphCampaignDropId(playId, levelId, levelRows, rewardType = 'normal') {
  return resolveSylphCampaignDropIds(playId, levelId, levelRows, rewardType)?.[0] || null;
}

function selectSylphCampaignDrops(playId, levelId, levelRows, dropItems,
  { rewardType = 'normal', random = Math.random, options = {} } = {}) {
  const dropIds = resolveSylphCampaignDropIds(playId, levelId, levelRows, rewardType);
  if (!dropIds) return null;
  const selected = [];
  for (const dropId of dropIds) {
    const tableDrops = selectDropItemsById(dropId, dropItems, random, options);
    if (!Array.isArray(tableDrops) || !tableDrops.length) return null;
    selected.push(...tableDrops);
  }
  return selected;
}

module.exports = {
  DATA_STATUS,
  SYLPH_CAMPAIGN_PLAY_IDS,
  findSylphCampaignLevel,
  resolveSylphCampaignDropIds,
  resolveSylphCampaignDropId,
  selectSylphCampaignDrops,
};
