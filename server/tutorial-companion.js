'use strict';

const DINAH_CAMPAIGN_NODE_ID = 1000107;
const ENNA_PASS_MAP_ID = 10001;
const GOLD_MOUNTAIN_MAP_ID = 10002;
const CAMPAIGN_CELL_SIZE = 20;

// Dinah follows the player on BOTH tutorial maps once she is rescued: on
// Enna Pass (10001) after the Bear, and on Gold Mountain (10002) after the
// portal. Before the rescue she is a stationary map node (1000107 in the
// 127 list) standing by the Bear; after it she must only reach the client
// as the native escort follower (4124), never as a stationary node — the
// client merges 127 lists across refreshes and retains cached sprites, so
// a re-sent Dinah node renders a second Dinah, and the stationary node is
// treated as an arrival target that stops the walk every time the player
// passes her on the way to the portal.
const TUTORIAL_MAP_IDS = new Set([ENNA_PASS_MAP_ID, GOLD_MOUNTAIN_MAP_ID]);

function isDinahFollowing(account) {
  return Boolean(account && account.gameState && account.gameState.tutorialDinahFollowing);
}

function tutorialDinahFollowerNode(account, mapId, dinahTemplate, playerPosition) {
  if (!TUTORIAL_MAP_IDS.has(Number(mapId))
    || !isDinahFollowing(account)
    || !dinahTemplate || Number(dinahTemplate.Id) !== DINAH_CAMPAIGN_NODE_ID
    || !playerPosition) return null;

  const playerCellX = Math.max(0, Math.floor((Number(playerPosition.x) || 0) / CAMPAIGN_CELL_SIZE));
  const playerCellY = Math.max(0, Math.floor((Number(playerPosition.y) || 0) / CAMPAIGN_CELL_SIZE));
  // Spawn Dinah three map cells behind the hero so her sprite and name clear
  // the hero's movement/click area. The native follow packet then
  // lets the bundled CampaignNpc follower mediator path her after the player.
  return {
    ...dinahTemplate,
    CampaignId: Number(mapId),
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
  isDinahFollowing,
  tutorialDinahFollowerNode,
  tutorialDinahFollowPayload,
};
