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
  shouldClaimReclaimCityQuest,
  shouldClaimReclaimCityFromTaskArrival,
  isTutorialCampaignReadyToFinish,
  shouldFinishTutorialCampaign,
  isTutorialCampaignFinished,
};
