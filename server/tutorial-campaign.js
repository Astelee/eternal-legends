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

// After the last fight (Tauren 1000205) the route is exhausted: both map
// 10002 nodes are completed, so sendTutorialAutoPathTarget has no next node
// and sends no 129 — Autodirigir has nowhere to go. The only way to the
// city used to be the client reporting arrival at the stale Dinah node
// (1000107), which can take half a minute of standing around with nothing
// happening while the player wanders without a target. Claim Reclaim the
// City (50) as soon as the client is back on the map after the Tauren
// victory instead: the delivery is a formality — Dinah is standing right
// next to the player — and the city handoff must be immediate, not gated
// on a node arrival that may never come.
function shouldClaimReclaimCityAfterBattle({ activeMapId, activeQuestIds, completedNodeIds }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  const active = activeQuestIds instanceof Set
    ? activeQuestIds
    : new Set(Array.isArray(activeQuestIds) ? activeQuestIds.map(Number) : []);
  return Number(activeMapId) === 10002
    && completed.has(1000205)
    && active.has(50);
}

// The portal ball (node 1000108, MasterType 62) at the top of the phase-1
// map is sent in the 127 node list only on map entry — when the last
// phase-1 monster (Bear 1000106) is still alive. The client renders it
// black/inactive until it sees a node list in which the Bear is gone
// (completed nodes are filtered from the list); the 128 node-state-8 for
// the Bear alone does not light it. That is why Diego saw the ball black
// until he relogged (the relog re-sent the 127 without the Bear, and the
// ball lit up). Re-send the 127 on the first map sync after the Bear dies
// so the portal lights up immediately, with no relog needed.
function shouldRefreshTutorialPortalNodeList({ activeMapId, completedNodeIds, refreshSent }) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  return Number(activeMapId) === 10001
    && completed.has(1000106)
    && !refreshSent;
}

// In the original Wartune tutorial, walking the wrong way (back toward the
// start) after killing all the phase-1 monsters makes Dinah stop the
// player with: "Tenho uma forte sensação de que não estamos indo na
// direção certa. Vamos economizar tempo e usar o Portão do Místico para
// voltar para a vila." The block itself works in our build (the bundled
// campaign controller refuses the backward route), but the line never
// appears — the native newbie script that would show it is stalled, and
// the line is not in t_s_novicedialogue.json, so the server never sent it.
// Detect the backward walk from the position syncs: on map 10001, once
// the Bear is dead and the way forward is Dinah or the portal, a sync
// whose new position is at least 100 px farther from the current target
// than the previous position is the player walking the wrong way.
function isDinahWrongDirectionMove({
  activeMapId,
  completedNodeIds,
  targetNodeId,
  previousPosition,
  position,
  targetPosition,
}) {
  const completed = completedNodeIds instanceof Set
    ? completedNodeIds
    : new Set(Array.isArray(completedNodeIds) ? completedNodeIds.map(Number) : []);
  if (Number(activeMapId) !== 10001
    || !completed.has(1000106)
    || ![1000107, 1000108].includes(Number(targetNodeId))) return false;
  const px = Number(previousPosition && previousPosition.x);
  const py = Number(previousPosition && previousPosition.y);
  const nx = Number(position && position.x);
  const ny = Number(position && position.y);
  const tx = Number(targetPosition && targetPosition.x);
  const ty = Number(targetPosition && targetPosition.y);
  if (![px, py, nx, ny, tx, ty].every(Number.isFinite)) return false;
  const prevDistance = Math.hypot(px - tx, py - ty);
  const newDistance = Math.hypot(nx - tx, ny - ty);
  return newDistance - prevDistance >= 100;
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
  shouldClaimReclaimCityAfterBattle,
  shouldRefreshTutorialPortalNodeList,
  isDinahWrongDirectionMove,
  isTutorialCampaignReadyToFinish,
  shouldFinishTutorialCampaign,
  isTutorialCampaignFinished,
};
