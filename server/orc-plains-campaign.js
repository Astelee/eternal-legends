'use strict';

// Orc Plains (campaign 1005) follows three linked maps in the bundled Ultra
// release. Map, node, level, and route data are supplied from the release
// tables; the 20-stamina attempt cost follows the campaign rule documented by
// the Wartune Wiki.
const ORC_PLAINS_CAMPAIGN_ID = 1005;
const ORC_PLAINS_MAP_IDS = Object.freeze([1081, 1082, 1083]);
const ORC_PLAINS_ENTRY_MIN_GRADE = 13;
const ORC_PLAINS_ENTRY_STAMINA_COST = 20;
const ORC_PLAINS_MAP_ENTRY_NODE_IDS = Object.freeze([108101, 108201, 108301]);
const ORC_PLAINS_PORTAL_NODE_IDS = Object.freeze([108106, 108207]);
const ORC_PLAINS_MYSTERY_BOX_NODE_ID = 108202;
const ORC_PLAINS_MYSTERY_BOX_KEY_ITEM_ID = 208005;

function orcPlainsCampaignState(gameState = {}) {
  const stored = gameState && gameState.orcPlains && typeof gameState.orcPlains === 'object'
    ? gameState.orcPlains : {};
  const activeRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun : null;
  const rawMapId = Number(activeRun && activeRun.mapId);
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: activeRun ? {
      runId: String(activeRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(activeRun.attempt) || 1)),
      status: String(activeRun.status || 'active'),
      mapId: ORC_PLAINS_MAP_IDS.includes(rawMapId) ? rawMapId : ORC_PLAINS_MAP_IDS[0],
      clearedNodeIds: [...new Set((Array.isArray(activeRun.clearedNodeIds)
        ? activeRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      claimedDropNodeIds: [...new Set((Array.isArray(activeRun.claimedDropNodeIds)
        ? activeRun.claimedDropNodeIds : []).map(Number).filter(Number.isInteger))],
      pendingMysteryBoxDrops: activeRun.pendingMysteryBoxDrops
        && Number(activeRun.pendingMysteryBoxDrops.nodeId) === ORC_PLAINS_MYSTERY_BOX_NODE_ID
        && Array.isArray(activeRun.pendingMysteryBoxDrops.drops)
        ? {
          nodeId: ORC_PLAINS_MYSTERY_BOX_NODE_ID,
          drops: activeRun.pendingMysteryBoxDrops.drops.map((drop) => ({
            dropId: Math.max(0, Math.floor(Number(drop.dropId) || 0)),
            itemId: Math.floor(Number(drop.itemId) || 0),
            count: Math.max(0, Math.floor(Number(drop.count) || 0)),
            isBind: Boolean(drop.isBind),
          })),
        } : null,
      enteredAt: Math.max(0, Number(activeRun.enteredAt) || 0),
    } : null,
  };
}

function startOrcPlainsRun(gameState, {
  grade, stamina, runId, now = Date.now(), previousCampaignCleared = false,
} = {}) {
  const current = orcPlainsCampaignState(gameState);
  if (!previousCampaignCleared) {
    return { ok: false, reason: 'previous-campaign-incomplete', state: current };
  }
  if (Number(grade) < ORC_PLAINS_ENTRY_MIN_GRADE) {
    return { ok: false, reason: 'level-too-low', state: current };
  }
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < ORC_PLAINS_ENTRY_STAMINA_COST) {
    return { ok: false, reason: 'not-enough-stamina', state: current };
  }
  const attempt = current.attempts + 1;
  return {
    ok: true,
    staminaAfter: available - ORC_PLAINS_ENTRY_STAMINA_COST,
    state: {
      ...current,
      attempts: attempt,
      activeRun: {
        runId: String(runId || `orc-plains-${attempt}-${now}`),
        attempt,
        status: 'active',
        mapId: ORC_PLAINS_MAP_IDS[0],
        clearedNodeIds: [],
        claimedDropNodeIds: [],
        pendingMysteryBoxDrops: null,
        enteredAt: Math.max(0, Number(now) || 0),
      },
    },
  };
}

function abandonOrcPlainsRun(gameState) {
  const state = orcPlainsCampaignState(gameState);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function isOrcPlainsCombatNode(node) {
  return Boolean(node && (String(node.Soldiers || '').trim()
    || (Number(node.MasterType) === 41 && String(node.Heros || '').trim())));
}

function nextNodeIds(node) {
  const ids = Array.isArray(node && node.NextNodeIds)
    ? node.NextNodeIds
    : String(node && node.NextNodeIds || '').split('|');
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function orcPlainsRouteCombatNodes(nodes, mapId) {
  const index = ORC_PLAINS_MAP_IDS.indexOf(Number(mapId));
  if (index < 0) return [];
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId))
    .map((node) => [Number(node.Id), node]));
  const route = [];
  const visited = new Set();
  let currentId = ORC_PLAINS_MAP_ENTRY_NODE_IDS[index];
  while (currentId > 0 && !visited.has(currentId)) {
    visited.add(currentId);
    const node = byId.get(currentId);
    if (!node || [8, 9].includes(Number(node.NodeState))) break;
    if (isOrcPlainsCombatNode(node)) route.push(node);
    currentId = nextNodeIds(node)[0] || 0;
  }
  return route;
}

function unlockedOrcPlainsNodeIds(gameState, nodes, mapId) {
  const run = orcPlainsCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || run.mapId !== Number(mapId)) return new Set();
  const nodeRows = Array.isArray(nodes) ? nodes : [];
  const mapNodeIds = new Set(nodeRows
    .filter((node) => Number(node.CampaignId) === Number(mapId))
    .map((node) => Number(node.Id)));
  const unlocked = new Set();
  for (const clearedId of run.clearedNodeIds) {
    const source = nodeRows.find((node) => Number(node.Id) === clearedId
      && Number(node.CampaignId) === Number(mapId));
    if (!source) continue;
    const ids = Array.isArray(source.Param4)
      ? source.Param4 : String(source.Param4 || '').split('|');
    for (const rawId of ids) {
      const id = Number(rawId);
      if (Number.isInteger(id) && mapNodeIds.has(id) && id !== clearedId) unlocked.add(id);
    }
  }
  return unlocked;
}

function visibleOrcPlainsNodeIds(nodes, mapId, gameState = {}) {
  const unlocked = unlockedOrcPlainsNodeIds(gameState, nodes, mapId);
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId)
      && (Number(node.NodeState) !== 8
        && (Number(node.NodeState) !== 9 || unlocked.has(Number(node.Id)))))
    .map((node) => Number(node.Id)).filter((id) => Number.isInteger(id) && id > 0);
}

function canFightOrcPlainsNode(gameState, node, nodes) {
  const run = orcPlainsCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || !isOrcPlainsCombatNode(node)
    || Number(node.CampaignId) !== run.mapId
    || !visibleOrcPlainsNodeIds(nodes, run.mapId, gameState).includes(Number(node.Id))) return false;
  return !run.clearedNodeIds.includes(Number(node.Id));
}

function prepareOrcPlainsMysteryBox(gameState, nodeId, drops) {
  const state = orcPlainsCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== ORC_PLAINS_MAP_IDS[1]) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== ORC_PLAINS_MYSTERY_BOX_NODE_ID) {
    return { ok: false, reason: 'unsupported-drop-node', state };
  }
  if (run.claimedDropNodeIds.includes(id)) return { ok: false, reason: 'already-claimed', state };
  if (run.pendingMysteryBoxDrops) {
    if (Number(run.pendingMysteryBoxDrops.nodeId) !== id) {
      return { ok: false, reason: 'another-drop-pending', state };
    }
    return { ok: true, drops: run.pendingMysteryBoxDrops.drops, state };
  }
  if (!Array.isArray(drops) || drops.length === 0
    || drops.some((drop) => !Number.isInteger(Number(drop.itemId))
      || !Number.isFinite(Number(drop.count)) || Number(drop.count) <= 0)) {
    return { ok: false, reason: 'invalid-drop', state };
  }
  const pendingMysteryBoxDrops = {
    nodeId: id,
    drops: drops.map((drop) => ({
      dropId: Math.max(0, Math.floor(Number(drop.dropId) || 0)),
      itemId: Math.floor(Number(drop.itemId)),
      count: Math.max(1, Math.floor(Number(drop.count))),
      isBind: Boolean(drop.isBind),
    })),
  };
  return {
    ok: true,
    drops: pendingMysteryBoxDrops.drops,
    state: { ...state, activeRun: { ...run, pendingMysteryBoxDrops } },
  };
}

function claimOrcPlainsMysteryBox(gameState, nodeId) {
  const state = orcPlainsCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== ORC_PLAINS_MAP_IDS[1]) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== ORC_PLAINS_MYSTERY_BOX_NODE_ID) {
    return { ok: false, reason: 'unsupported-drop-node', state };
  }
  if (run.claimedDropNodeIds.includes(id)) return { ok: false, reason: 'already-claimed', state };
  if (!run.pendingMysteryBoxDrops || Number(run.pendingMysteryBoxDrops.nodeId) !== id) {
    return { ok: false, reason: 'drop-not-prepared', state };
  }
  return {
    ok: true,
    drops: run.pendingMysteryBoxDrops.drops,
    state: {
      ...state,
      activeRun: {
        ...run,
        claimedDropNodeIds: [...run.claimedDropNodeIds, id],
        pendingMysteryBoxDrops: null,
      },
    },
  };
}

function nextOrcPlainsTargetNodeId(gameState, nodes) {
  const run = orcPlainsCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active') return null;
  const index = ORC_PLAINS_MAP_IDS.indexOf(run.mapId);
  if (index < 0) return null;
  const cleared = new Set(run.clearedNodeIds);
  const nextFight = orcPlainsRouteCombatNodes(nodes, run.mapId)
    .find((node) => !cleared.has(Number(node.Id)));
  if (nextFight) return Number(nextFight.Id);
  const portalId = ORC_PLAINS_PORTAL_NODE_IDS[index];
  if (portalId) {
    const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
      Number(node.Id) === portalId && Number(node.CampaignId) === run.mapId
    ));
    return portal ? portalId : null;
  }
  return null;
}

function canUseOrcPlainsPortal(gameState, nodes, portalNodeId) {
  const run = orcPlainsCampaignState(gameState).activeRun;
  const index = run && ORC_PLAINS_MAP_IDS.indexOf(run.mapId);
  if (!run || run.status !== 'active' || index < 0
    || index >= ORC_PLAINS_PORTAL_NODE_IDS.length
    || Number(portalNodeId) !== ORC_PLAINS_PORTAL_NODE_IDS[index]) return false;
  const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.Id) === Number(portalNodeId) && Number(node.CampaignId) === run.mapId
  ));
  if (!portal) return false;
  const targetMapId = ORC_PLAINS_MAP_IDS[index + 1];
  const targetNodeId = ORC_PLAINS_MAP_ENTRY_NODE_IDS[index + 1];
  const targets = Array.isArray(portal.MoveToNodeIds)
    ? portal.MoveToNodeIds.map(Number)
    : String(portal.MoveToNodeIds || '').split('|').map(Number);
  if (!targets.includes(targetNodeId)) return false;
  const cleared = new Set(run.clearedNodeIds);
  return targetMapId > 0 && orcPlainsRouteCombatNodes(nodes, run.mapId)
    .every((node) => cleared.has(Number(node.Id)));
}

function transitionOrcPlainsMap(gameState, targetMapId, nodes, portalNodeId) {
  const state = orcPlainsCampaignState(gameState);
  const run = state.activeRun;
  const index = run && ORC_PLAINS_MAP_IDS.indexOf(run.mapId);
  if (!run || run.status !== 'active' || index < 0
    || Number(targetMapId) !== ORC_PLAINS_MAP_IDS[index + 1]
    || !canUseOrcPlainsPortal(gameState, nodes, portalNodeId)) {
    return { ok: false, reason: 'portal-locked', state };
  }
  return {
    ok: true,
    state: { ...state, activeRun: { ...run, mapId: Number(targetMapId) } },
  };
}

function completeOrcPlainsNode(gameState, node, nodes) {
  const state = orcPlainsCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(node && node.Id);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!isOrcPlainsCombatNode(node) || Number(node.CampaignId) !== run.mapId
    || !visibleOrcPlainsNodeIds(nodes, run.mapId, gameState).includes(id)) {
    return { ok: false, reason: 'invalid-node', state };
  }
  if (run.clearedNodeIds.includes(id)) return { ok: false, reason: 'node-already-cleared', state };
  const visibleBefore = new Set(visibleOrcPlainsNodeIds(nodes, run.mapId, gameState));
  const clearedNodeIds = [...run.clearedNodeIds, id];
  const route = orcPlainsRouteCombatNodes(nodes, run.mapId);
  const routeComplete = route.length > 0
    && route.every((routeNode) => clearedNodeIds.includes(Number(routeNode.Id)));
  const campaignComplete = run.mapId === ORC_PLAINS_MAP_IDS.at(-1)
    && routeComplete && Number(node.MasterType) === 41;
  const nextState = {
    ...state,
    completed: state.completed || campaignComplete,
    activeRun: { ...run, clearedNodeIds, status: campaignComplete ? 'completed' : 'active' },
  };
  const visibleAfter = visibleOrcPlainsNodeIds(nodes, run.mapId, { orcPlains: nextState });
  return {
    ok: true,
    campaignComplete,
    unlockedNodeIds: visibleAfter.filter((nodeId) => !visibleBefore.has(nodeId)),
    state: nextState,
  };
}

module.exports = {
  ORC_PLAINS_CAMPAIGN_ID,
  ORC_PLAINS_MAP_IDS,
  ORC_PLAINS_ENTRY_MIN_GRADE,
  ORC_PLAINS_ENTRY_STAMINA_COST,
  ORC_PLAINS_MAP_ENTRY_NODE_IDS,
  ORC_PLAINS_PORTAL_NODE_IDS,
  ORC_PLAINS_MYSTERY_BOX_NODE_ID,
  ORC_PLAINS_MYSTERY_BOX_KEY_ITEM_ID,
  orcPlainsCampaignState,
  startOrcPlainsRun,
  abandonOrcPlainsRun,
  isOrcPlainsCombatNode,
  orcPlainsRouteCombatNodes,
  visibleOrcPlainsNodeIds,
  unlockedOrcPlainsNodeIds,
  canFightOrcPlainsNode,
  prepareOrcPlainsMysteryBox,
  claimOrcPlainsMysteryBox,
  nextOrcPlainsTargetNodeId,
  canUseOrcPlainsPortal,
  transitionOrcPlainsMap,
  completeOrcPlainsNode,
};
