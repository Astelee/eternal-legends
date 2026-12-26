'use strict';

// The release client treats these invisible scene triggers as completed path
// waypoints. On both tutorial maps they interrupt routes to nearby encounters,
// so omit them from the local client campaign-node list and let native
// Auto-Path/manual movement reach the actual objective.
const TUTORIAL_HIDDEN_ROUTE_TRIGGERS = new Map([
  [10001, 1000110], // Enna Pass: blocks the route to the opening Bear.
  [10002, 1000208], // Gold Mountain: sits immediately beside the first Bear.
]);

function shouldExposeTutorialCampaignNode(node, mapId) {
  const nodeId = Number(node && node.Id);
  const campaignId = Number(node && node.CampaignId);
  const tutorialMapId = Number(mapId);
  return !(campaignId === tutorialMapId
    && TUTORIAL_HIDDEN_ROUTE_TRIGGERS.get(tutorialMapId) === nodeId
    && String(node && node.AI || '').includes('CNHidenAi'));
}
module.exports = { shouldExposeTutorialCampaignNode };
