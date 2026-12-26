'use strict';

const { MAZE_VARIANTS } = require('./maze-info');
const { selectCampaignNodeDrops, selectCampaignBattleDrops } = require('./campaign-drops');

const LABYRINTH_CAMPAIGN_IDS = new Set([...MAZE_VARIANTS.values()].map((row) => Number(row.campaignId)));

function isLabyrinthCampaign(campaignId) {
  return LABYRINTH_CAMPAIGN_IDS.has(Number(campaignId));
}

function selectLabyrinthNodeDrops(campaignId, nodeId, dropConditions, dropItems,
  random = Math.random, options = {}) {
  if (!isLabyrinthCampaign(campaignId)) return null;
  return selectCampaignNodeDrops(nodeId, dropConditions, dropItems, random, options);
}

function selectLabyrinthBattleDrops(campaignId, nodeId, dropConditions, dropItems,
  random = Math.random) {
  if (!isLabyrinthCampaign(campaignId)) return [];
  return selectCampaignBattleDrops(nodeId, dropConditions, dropItems, random);
}

module.exports = {
  LABYRINTH_CAMPAIGN_IDS,
  isLabyrinthCampaign,
  selectLabyrinthNodeDrops,
  selectLabyrinthBattleDrops,
};
