'use strict';

function shouldEnterSecondTutorialMap({
  mapId,
  nodeId,
  command,
  activeMapId,
  completedNodeIds,
}) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  return Number(mapId) === 10001
    && Number(nodeId) === 1000106
    && Number(command) === 2
    && Number(activeMapId) === 10001
    && completed.has(1000106);
}

function shouldEnterSecondTutorialMapAtPortal({
  mapId,
  nodeId,
  activeMapId,
  completedNodeIds,
}) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  return Number(mapId) === 10001
    && Number(nodeId) === 1000108
    && Number(activeMapId) === 10001
    && completed.has(1000106);
}

// A non-combat tutorial route node (Dinah, the map-two portal) is "reached"
// by standing at it: the client does not reliably send U_C_CAMPAIGN_ARRIVE
// for NPC/portal nodes, so a player who walks to Dinah and stands there
// never advances the route — the auto-path target stays Dinah, clicking the
// mission walks her to a node she is already standing on, and she appears
// completely stuck. Advance past every non-combat route node the player is
// already standing within the arrival radius of, and report the first node
// she still has to reach. Combat nodes are never skipped this way: standing
// on a Bear must not mark the fight as done.
function advanceTutorialRoutePastReachedNodes({
  route,
  completedNodeIds,
  visitedNodeIds,
  position,
  mapId,
  nodePositions,
  arrivalRadius,
}) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  const visited = visitedNodeIds instanceof Set
    ? visitedNodeIds
    : new Set(Array.isArray(visitedNodeIds) ? visitedNodeIds.map(Number) : []);
  const reachedNodeIds = [];
  let nextNodeId = null;
  const px = Number(position && position.x);
  const py = Number(position && position.y);
  const hasPosition = position
    && Number(position.mapId) === Number(mapId)
    && Number.isFinite(px) && Number.isFinite(py);
  const radius = Math.max(0, Number(arrivalRadius) || 0);
  for (const rawId of Array.isArray(route) ? route : []) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || completed.has(id) || visited.has(id)) continue;
    const nodePos = nodePositions instanceof Map ? nodePositions.get(id) : null;
    if (nodePos && !nodePos.isCombat && hasPosition) {
      const dx = px - Number(nodePos.x);
      const dy = py - Number(nodePos.y);
      if (Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) <= radius) {
        reachedNodeIds.push(id);
        visited.add(id);
        continue;
      }
    }
    nextNodeId = id;
    break;
  }
  return { reachedNodeIds, nextNodeId };
}

function shouldClaimReclaimCityQuest({ activeMapId, questId, completedNodeIds }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  return Number(activeMapId) === 10002
    && Number(questId) === 50
    && completed.has(1000205);
}

// In the bundled client, selecting the completed Reclaim the City task on
// map two reports an arrival at the stale Dinah node ID (1000107) instead of
// sending U_C_QUEST_FINISH. Accept that specific task-click signal only while
// quest 50 is active and after the Tauren boss is defeated.
function shouldClaimReclaimCityFromTaskArrival({ activeMapId, nodeId, completedNodeIds, activeQuestIds }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  const active = activeQuestIds instanceof Set
    ? activeQuestIds
    : new Set(Array.isArray(activeQuestIds) ? activeQuestIds.map(Number) : []);
  return Number(activeMapId) === 10002
    && Number(nodeId) === 1000107
    && completed.has(1000205)
    && active.has(50);
}

function isTutorialCampaignReadyToFinish({ activeMapId, completedNodeIds, completedQuestIds }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  const completedQuests = completedQuestIds instanceof Set
    ? completedQuestIds
    : new Set(Array.isArray(completedQuestIds) ? completedQuestIds.map(Number) : []);
  return Number(activeMapId) === 10002
    && completed.has(1000205)
    && completedQuests.has(50);
}

function shouldFinishTutorialCampaign({ activeMapId, parameter, completedNodeIds, completedQuestIds }) {
  return Number(parameter) === -1 && isTutorialCampaignReadyToFinish({
    activeMapId,
    completedNodeIds,
    completedQuestIds,
  });
}

// The client can report novice-process node 150 immediately after the final
// battle without emitting C_CAMPAIGN_FINISH. The server accepts that marker
// only on map 10002 after the boss victory; either validated signal then
// writes tutorialCompletedAt as the durable reconnect state.
function isTutorialCampaignFinished(account) {
  const completedAt = Number(account && account.gameState && account.gameState.tutorialCompletedAt);
  return Number.isFinite(completedAt) && completedAt > 0;
}

module.exports = {
  shouldEnterSecondTutorialMap,
  shouldEnterSecondTutorialMapAtPortal,
  advanceTutorialRoutePastReachedNodes,
  shouldClaimReclaimCityQuest,
  shouldClaimReclaimCityFromTaskArrival,
  isTutorialCampaignReadyToFinish,
  shouldFinishTutorialCampaign,
  isTutorialCampaignFinished,
};
