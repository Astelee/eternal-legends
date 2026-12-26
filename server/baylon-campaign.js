'use strict';

// Baylon's campaign ID and map/node relationships are read from the bundled
// release tables by the caller. The 20 stamina attempt cost matches the
// campaign rules documented by the Wartune Wiki; no checkpoint survives an
// exit or a later entry.
const BAYLON_CAMPAIGN_ID = 1002;
const BAYLON_FIRST_MAP_ID = 1141;
const BAYLON_SECOND_MAP_ID = 1142;
const BAYLON_ENTRY_MIN_GRADE = 7;
const BAYLON_ENTRY_STAMINA_COST = 20;
const BAYLON_PORTAL_NODE_ID = 114106;
const BAYLON_NEXT_MAP_ENTRY_NODE_ID = 114201;

function baylonCampaignState(gameState = {}) {
  const stored = gameState && gameState.baylonPlains && typeof gameState.baylonPlains === 'object'
    ? gameState.baylonPlains : {};
  const activeRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: activeRun ? {
      runId: String(activeRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(activeRun.attempt) || 1)),
      status: String(activeRun.status || 'active'),
      mapId: Number(activeRun.mapId) === BAYLON_SECOND_MAP_ID
        ? BAYLON_SECOND_MAP_ID : BAYLON_FIRST_MAP_ID,
      clearedNodeIds: [...new Set((Array.isArray(activeRun.clearedNodeIds)
        ? activeRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      enteredAt: Math.max(0, Number(activeRun.enteredAt) || 0),
    } : null,
  };
}

function startBaylonRun(gameState, {
  grade, stamina, runId, now = Date.now(), previousCampaignCleared = false,
} = {}) {
  const current = baylonCampaignState(gameState);
  if (!previousCampaignCleared) {
    return { ok: false, reason: 'previous-campaign-incomplete', state: current };
  }
  if (Number(grade) < BAYLON_ENTRY_MIN_GRADE) {
    return { ok: false, reason: 'level-too-low', state: current };
  }
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < BAYLON_ENTRY_STAMINA_COST) {
    return { ok: false, reason: 'not-enough-stamina', state: current };
  }
  const attempt = current.attempts + 1;
  return {
    ok: true,
    resumed: false,
    staminaAfter: available - BAYLON_ENTRY_STAMINA_COST,
    state: {
      ...current,
      attempts: attempt,
      activeRun: {
        runId: String(runId || `baylon-${attempt}-${now}`),
        attempt,
        status: 'active',
        mapId: BAYLON_FIRST_MAP_ID,
        clearedNodeIds: [],
        enteredAt: Math.max(0, Number(now) || 0),
      },
    },
  };
}

function abandonBaylonRun(gameState) {
  const state = baylonCampaignState(gameState);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function isBaylonCombatNode(node) {
  return Boolean(node && (String(node.Soldiers || '').trim()
    || (Number(node.MasterType) === 41 && String(node.Heros || '').trim())));
}

function nextNodeIds(node) {
  const ids = Array.isArray(node && node.NextNodeIds)
    ? node.NextNodeIds
    : String(node && node.NextNodeIds || '').split('|');
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function campaignRouteCombatNodes(nodes, mapId, startNodeId) {
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId))
    .map((node) => [Number(node.Id), node]));
  const route = [];
  const visited = new Set();
  let currentId = Number(startNodeId);
  while (currentId > 0 && !visited.has(currentId)) {
    visited.add(currentId);
    const node = byId.get(currentId);
    if (!node || Number(node.NodeState) === 9 || Number(node.NodeState) === 8) break;
    if (isBaylonCombatNode(node)) route.push(node);
    currentId = nextNodeIds(node)[0] || 0;
  }
  return route;
}

function baylonRouteCombatNodes(nodes, mapId) {
  const startNodeId = Number(mapId) === BAYLON_FIRST_MAP_ID
    ? 114101 : Number(mapId) === BAYLON_SECOND_MAP_ID ? BAYLON_NEXT_MAP_ENTRY_NODE_ID : 0;
  return campaignRouteCombatNodes(nodes, mapId, startNodeId);
}

function visibleBaylonNodeIds(nodes, mapId) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId)
      && Number(node.NodeState) !== 8 && Number(node.NodeState) !== 9)
    .map((node) => Number(node.Id)).filter((id) => Number.isInteger(id) && id > 0);
}

function canFightBaylonNode(gameState, node, nodes) {
  const run = baylonCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || !isBaylonCombatNode(node)
    || Number(node.CampaignId) !== run.mapId
    || !visibleBaylonNodeIds(nodes, run.mapId).includes(Number(node.Id))) return false;
  return !run.clearedNodeIds.includes(Number(node.Id));
}

function nextBaylonTargetNodeId(gameState, nodes) {
  const run = baylonCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active') return null;
  const cleared = new Set(run.clearedNodeIds);
  const nextFight = baylonRouteCombatNodes(nodes, run.mapId)
    .find((node) => !cleared.has(Number(node.Id)));
  if (nextFight) return Number(nextFight.Id);
  if (run.mapId === BAYLON_FIRST_MAP_ID) {
    const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
      Number(node.Id) === BAYLON_PORTAL_NODE_ID
      && Number(node.CampaignId) === BAYLON_FIRST_MAP_ID
    ));
    return portal ? BAYLON_PORTAL_NODE_ID : null;
  }
  return null;
}

function canUseBaylonPortal(gameState, nodes, portalNodeId = BAYLON_PORTAL_NODE_ID) {
  const run = baylonCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || run.mapId !== BAYLON_FIRST_MAP_ID
    || Number(portalNodeId) !== BAYLON_PORTAL_NODE_ID) return false;
  const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.Id) === BAYLON_PORTAL_NODE_ID
    && Number(node.CampaignId) === BAYLON_FIRST_MAP_ID
  ));
  if (!portal) return false;
  const targets = Array.isArray(portal.MoveToNodeIds)
    ? portal.MoveToNodeIds.map(Number)
    : String(portal.MoveToNodeIds || '').split('|').map(Number);
  if (!targets.includes(BAYLON_NEXT_MAP_ENTRY_NODE_ID)) return false;
  const cleared = new Set(run.clearedNodeIds);
  return baylonRouteCombatNodes(nodes, BAYLON_FIRST_MAP_ID)
    .every((node) => cleared.has(Number(node.Id)));
}

function transitionBaylonMap(gameState, targetMapId, nodes) {
  const state = baylonCampaignState(gameState);
  const run = state.activeRun;
  if (!run || run.status !== 'active' || run.mapId !== BAYLON_FIRST_MAP_ID
    || Number(targetMapId) !== BAYLON_SECOND_MAP_ID
    || !canUseBaylonPortal(gameState, nodes)) {
    return { ok: false, reason: 'portal-locked', state };
  }
  return {
    ok: true,
    state: {
      ...state,
      activeRun: { ...run, mapId: BAYLON_SECOND_MAP_ID },
    },
  };
}

function completeBaylonNode(gameState, node, nodes) {
  const state = baylonCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(node && node.Id);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!isBaylonCombatNode(node) || Number(node.CampaignId) !== run.mapId
    || !visibleBaylonNodeIds(nodes, run.mapId).includes(id)) {
    return { ok: false, reason: 'invalid-node', state };
  }
  if (run.clearedNodeIds.includes(id)) return { ok: false, reason: 'node-already-cleared', state };
  const clearedNodeIds = [...run.clearedNodeIds, id];
  const route = baylonRouteCombatNodes(nodes, run.mapId);
  const routeComplete = route.every((routeNode) => clearedNodeIds.includes(Number(routeNode.Id)));
  const campaignComplete = run.mapId === BAYLON_SECOND_MAP_ID
    && routeComplete && Number(node.MasterType) === 41;
  const nextState = {
    ...state,
    completed: state.completed || campaignComplete,
    activeRun: {
      ...run,
      clearedNodeIds,
      status: campaignComplete ? 'completed' : 'active',
    },
  };
  return {
    ok: true,
    campaignComplete,
    routeComplete,
    state: nextState,
  };
}

function canFightBaylonBoss(gameState, nodes) {
  const run = baylonCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || run.mapId !== BAYLON_SECOND_MAP_ID) return false;
  const boss = baylonRouteCombatNodes(nodes, BAYLON_SECOND_MAP_ID).at(-1);
  return Boolean(boss && Number(boss.MasterType) === 41
    && canFightBaylonNode(gameState, boss, nodes));
}

module.exports = {
  BAYLON_CAMPAIGN_ID,
  BAYLON_FIRST_MAP_ID,
  BAYLON_SECOND_MAP_ID,
  BAYLON_ENTRY_MIN_GRADE,
  BAYLON_ENTRY_STAMINA_COST,
  BAYLON_PORTAL_NODE_ID,
  BAYLON_NEXT_MAP_ENTRY_NODE_ID,
  baylonCampaignState,
  startBaylonRun,
  abandonBaylonRun,
  isBaylonCombatNode,
  baylonRouteCombatNodes,
  visibleBaylonNodeIds,
  canFightBaylonNode,
  canFightBaylonBoss,
  nextBaylonTargetNodeId,
  canUseBaylonPortal,
  transitionBaylonMap,
  completeBaylonNode,
};
