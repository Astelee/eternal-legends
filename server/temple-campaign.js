'use strict';

// Temple of Ibalize (Outer) uses the two linked maps in the shipped Ultra
// release. The campaign attempt cost follows the Wartune Wiki's documented
// 20-stamina rule; map and level gates come from the client tables.
const TEMPLE_CAMPAIGN_ID = 1003;
const TEMPLE_FIRST_MAP_ID = 1031;
const TEMPLE_SECOND_MAP_ID = 1032;
const TEMPLE_ENTRY_MIN_GRADE = 9;
const TEMPLE_ENTRY_STAMINA_COST = 20;
const TEMPLE_PORTAL_NODE_ID = 103107;
const TEMPLE_NEXT_MAP_ENTRY_NODE_ID = 103201;
const TEMPLE_MYSTERY_BOX_NODE_ID = 103108;
const TEMPLE_MYSTERY_BOX_KEY_ITEM_ID = 208005;

function templeCampaignState(gameState = {}) {
  const stored = gameState && gameState.templeIbalizeOuter
    && typeof gameState.templeIbalizeOuter === 'object' ? gameState.templeIbalizeOuter : {};
  const activeRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: activeRun ? {
      runId: String(activeRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(activeRun.attempt) || 1)),
      status: String(activeRun.status || 'active'),
      mapId: Number(activeRun.mapId) === TEMPLE_SECOND_MAP_ID
        ? TEMPLE_SECOND_MAP_ID : TEMPLE_FIRST_MAP_ID,
      clearedNodeIds: [...new Set((Array.isArray(activeRun.clearedNodeIds)
        ? activeRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      claimedDropNodeIds: [...new Set((Array.isArray(activeRun.claimedDropNodeIds)
        ? activeRun.claimedDropNodeIds : []).map(Number).filter(Number.isInteger))],
      pendingMysteryBoxDrops: activeRun.pendingMysteryBoxDrops
        && Number(activeRun.pendingMysteryBoxDrops.nodeId) === TEMPLE_MYSTERY_BOX_NODE_ID
        && Array.isArray(activeRun.pendingMysteryBoxDrops.drops)
        ? {
          nodeId: TEMPLE_MYSTERY_BOX_NODE_ID,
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

function startTempleRun(gameState, {
  grade, stamina, runId, now = Date.now(), previousCampaignCleared = false,
} = {}) {
  const current = templeCampaignState(gameState);
  if (!previousCampaignCleared) {
    return { ok: false, reason: 'previous-campaign-incomplete', state: current };
  }
  if (Number(grade) < TEMPLE_ENTRY_MIN_GRADE) {
    return { ok: false, reason: 'level-too-low', state: current };
  }
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < TEMPLE_ENTRY_STAMINA_COST) {
    return { ok: false, reason: 'not-enough-stamina', state: current };
  }
  const attempt = current.attempts + 1;
  return {
    ok: true,
    staminaAfter: available - TEMPLE_ENTRY_STAMINA_COST,
    state: {
      ...current,
      attempts: attempt,
      activeRun: {
        runId: String(runId || `temple-${attempt}-${now}`),
        attempt,
        status: 'active',
        mapId: TEMPLE_FIRST_MAP_ID,
        clearedNodeIds: [],
        claimedDropNodeIds: [],
        pendingMysteryBoxDrops: null,
        enteredAt: Math.max(0, Number(now) || 0),
      },
    },
  };
}

function abandonTempleRun(gameState) {
  const state = templeCampaignState(gameState);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function isTempleCombatNode(node) {
  return Boolean(node && (String(node.Soldiers || '').trim()
    || (Number(node.MasterType) === 41 && String(node.Heros || '').trim())));
}

function nextNodeIds(node) {
  const ids = Array.isArray(node && node.NextNodeIds)
    ? node.NextNodeIds
    : String(node && node.NextNodeIds || '').split('|');
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function templeRouteCombatNodes(nodes, mapId) {
  const startNodeId = Number(mapId) === TEMPLE_FIRST_MAP_ID
    ? 103101 : Number(mapId) === TEMPLE_SECOND_MAP_ID ? TEMPLE_NEXT_MAP_ENTRY_NODE_ID : 0;
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId))
    .map((node) => [Number(node.Id), node]));
  const route = [];
  const visited = new Set();
  let currentId = startNodeId;
  while (currentId > 0 && !visited.has(currentId)) {
    visited.add(currentId);
    const node = byId.get(currentId);
    if (!node || [8, 9].includes(Number(node.NodeState))) break;
    if (isTempleCombatNode(node)) route.push(node);
    currentId = nextNodeIds(node)[0] || 0;
  }
  return route;
}

function visibleTempleNodeIds(nodes, mapId) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId)
      && ![8, 9].includes(Number(node.NodeState)))
    .map((node) => Number(node.Id)).filter((id) => Number.isInteger(id) && id > 0);
}

function canFightTempleNode(gameState, node, nodes) {
  const run = templeCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || !isTempleCombatNode(node)
    || Number(node.CampaignId) !== run.mapId
    || !visibleTempleNodeIds(nodes, run.mapId).includes(Number(node.Id))) return false;
  return !run.clearedNodeIds.includes(Number(node.Id));
}

function nextTempleTargetNodeId(gameState, nodes) {
  const run = templeCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active') return null;
  const cleared = new Set(run.clearedNodeIds);
  const nextFight = templeRouteCombatNodes(nodes, run.mapId)
    .find((node) => !cleared.has(Number(node.Id)));
  if (nextFight) return Number(nextFight.Id);
  if (run.mapId === TEMPLE_FIRST_MAP_ID) {
    const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
      Number(node.Id) === TEMPLE_PORTAL_NODE_ID
      && Number(node.CampaignId) === TEMPLE_FIRST_MAP_ID
    ));
    return portal ? TEMPLE_PORTAL_NODE_ID : null;
  }
  return null;
}

function canUseTemplePortal(gameState, nodes, portalNodeId = TEMPLE_PORTAL_NODE_ID) {
  const run = templeCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || run.mapId !== TEMPLE_FIRST_MAP_ID
    || Number(portalNodeId) !== TEMPLE_PORTAL_NODE_ID) return false;
  const portal = (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.Id) === TEMPLE_PORTAL_NODE_ID
    && Number(node.CampaignId) === TEMPLE_FIRST_MAP_ID
  ));
  if (!portal) return false;
  const targets = Array.isArray(portal.MoveToNodeIds)
    ? portal.MoveToNodeIds.map(Number)
    : String(portal.MoveToNodeIds || '').split('|').map(Number);
  if (!targets.includes(TEMPLE_NEXT_MAP_ENTRY_NODE_ID)) return false;
  const cleared = new Set(run.clearedNodeIds);
  return templeRouteCombatNodes(nodes, TEMPLE_FIRST_MAP_ID)
    .every((node) => cleared.has(Number(node.Id)));
}

function transitionTempleMap(gameState, targetMapId, nodes) {
  const state = templeCampaignState(gameState);
  const run = state.activeRun;
  if (!run || run.status !== 'active' || run.mapId !== TEMPLE_FIRST_MAP_ID
    || Number(targetMapId) !== TEMPLE_SECOND_MAP_ID
    || !canUseTemplePortal(gameState, nodes)) {
    return { ok: false, reason: 'portal-locked', state };
  }
  return {
    ok: true,
    state: { ...state, activeRun: { ...run, mapId: TEMPLE_SECOND_MAP_ID } },
  };
}

function prepareTempleMysteryBox(gameState, nodeId, drops) {
  const state = templeCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== TEMPLE_FIRST_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== TEMPLE_MYSTERY_BOX_NODE_ID) {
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

function claimTempleMysteryBox(gameState, nodeId) {
  const state = templeCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== TEMPLE_FIRST_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== TEMPLE_MYSTERY_BOX_NODE_ID) {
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

function completeTempleNode(gameState, node, nodes) {
  const state = templeCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(node && node.Id);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!isTempleCombatNode(node) || Number(node.CampaignId) !== run.mapId
    || !visibleTempleNodeIds(nodes, run.mapId).includes(id)) {
    return { ok: false, reason: 'invalid-node', state };
  }
  if (run.clearedNodeIds.includes(id)) return { ok: false, reason: 'node-already-cleared', state };
  const clearedNodeIds = [...run.clearedNodeIds, id];
  const routeComplete = templeRouteCombatNodes(nodes, run.mapId)
    .every((routeNode) => clearedNodeIds.includes(Number(routeNode.Id)));
  const campaignComplete = run.mapId === TEMPLE_SECOND_MAP_ID
    && routeComplete && Number(node.MasterType) === 41;
  return {
    ok: true,
    campaignComplete,
    state: {
      ...state,
      completed: state.completed || campaignComplete,
      activeRun: {
        ...run,
        clearedNodeIds,
        status: campaignComplete ? 'completed' : 'active',
      },
    },
  };
}

module.exports = {
  TEMPLE_CAMPAIGN_ID,
  TEMPLE_FIRST_MAP_ID,
  TEMPLE_SECOND_MAP_ID,
  TEMPLE_ENTRY_MIN_GRADE,
  TEMPLE_ENTRY_STAMINA_COST,
  TEMPLE_PORTAL_NODE_ID,
  TEMPLE_NEXT_MAP_ENTRY_NODE_ID,
  TEMPLE_MYSTERY_BOX_NODE_ID,
  TEMPLE_MYSTERY_BOX_KEY_ITEM_ID,
  templeCampaignState,
  startTempleRun,
  abandonTempleRun,
  isTempleCombatNode,
  templeRouteCombatNodes,
  visibleTempleNodeIds,
  canFightTempleNode,
  nextTempleTargetNodeId,
  canUseTemplePortal,
  transitionTempleMap,
  prepareTempleMysteryBox,
  claimTempleMysteryBox,
  completeTempleNode,
};
