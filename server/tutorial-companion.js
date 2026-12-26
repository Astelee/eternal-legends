'use strict';

const DINAH_CAMPAIGN_NODE_ID = 1000107;
const GOLD_MOUNTAIN_MAP_ID = 10002;
const CAMPAIGN_CELL_SIZE = 20;

function tutorialDinahFollowerNode(account, mapId, dinahTemplate, playerPosition) {
  if (Number(mapId) !== GOLD_MOUNTAIN_MAP_ID
    || !(account && account.gameState && account.gameState.tutorialDinahFollowing)
    || !dinahTemplate || Number(dinahTemplate.Id) !== DINAH_CAMPAIGN_NODE_ID
    || !playerPosition) return null;

  const playerCellX = Math.max(0, Math.floor((Number(playerPosition.x) || 0) / CAMPAIGN_CELL_SIZE));
  const playerCellY = Math.max(0, Math.floor((Number(playerPosition.y) || 0) / CAMPAIGN_CELL_SIZE));
  // Spawn Dinah three map cells behind the hero so her sprite and name clear
  // the hero's movement/click area. The native follow packet then
  // lets the bundled CampaignNpc follower mediator path her after the player.
  return {
    ...dinahTemplate,
    CampaignId: GOLD_MOUNTAIN_MAP_ID,
    FixX: Math.max(0, playerCellX - 3) * CAMPAIGN_CELL_SIZE,
    FixY: playerCellY * CAMPAIGN_CELL_SIZE,
    NodeState: 1,
  };
}

function tutorialDinahFollowPayload(account, mapId, dinahTemplate, playerPosition) {
  const node = tutorialDinahFollowerNode(account, mapId, dinahTemplate, playerPosition);
  const followId = Number(account && account.userId) || 0;
  if (!node || followId <= 0) return null;

  return {
    escortId: DINAH_CAMPAIGN_NODE_ID,
    curPosX: Math.floor(node.FixX / CAMPAIGN_CELL_SIZE),
    curPosY: Math.floor(node.FixY / CAMPAIGN_CELL_SIZE),
    followId,
  };
}

module.exports = {
  DINAH_CAMPAIGN_NODE_ID,
  tutorialDinahFollowerNode,
  tutorialDinahFollowPayload,
};
