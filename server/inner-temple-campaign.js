'use strict';

// Temple of Ibalize (Inner) follows the single-map route in the bundled Ultra
// release. The 20 stamina attempt cost is documented by the Wartune Wiki;
// level and node progression come from the client release tables.
const INNER_TEMPLE_CAMPAIGN_ID = 1004;
const INNER_TEMPLE_MAP_ID = 1061;
const INNER_TEMPLE_ENTRY_MIN_GRADE = 11;
const INNER_TEMPLE_ENTRY_STAMINA_COST = 20;
const INNER_TEMPLE_SILVER_CHEST_NODE_ID = 106110;
const INNER_TEMPLE_MYSTERY_BOX_NODE_ID = 106112;
const INNER_TEMPLE_MYSTERY_BOX_KEY_ITEM_ID = 208005;

function innerTempleCampaignState(gameState = {}) {
  const stored = gameState && gameState.templeIbalizeInner
    && typeof gameState.templeIbalizeInner === 'object' ? gameState.templeIbalizeInner : {};
  const activeRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: activeRun ? {
      runId: String(activeRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(activeRun.attempt) || 1)),
      status: String(activeRun.status || 'active'),
      mapId: INNER_TEMPLE_MAP_ID,
      clearedNodeIds: [...new Set((Array.isArray(activeRun.clearedNodeIds)
        ? activeRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      claimedDropNodeIds: [...new Set((Array.isArray(activeRun.claimedDropNodeIds)
        ? activeRun.claimedDropNodeIds : []).map(Number).filter(Number.isInteger))],
      pendingChestDrop: activeRun.pendingChestDrop && typeof activeRun.pendingChestDrop === 'object'
        ? {
          nodeId: Math.floor(Number(activeRun.pendingChestDrop.nodeId) || 0),
          dropId: Math.floor(Number(activeRun.pendingChestDrop.dropId) || 0),
          itemId: Math.floor(Number(activeRun.pendingChestDrop.itemId) || 0),
          count: Math.max(0, Math.floor(Number(activeRun.pendingChestDrop.count) || 0)),
          isBind: Boolean(activeRun.pendingChestDrop.isBind),
        } : null,
      pendingMysteryBoxDrops: activeRun.pendingMysteryBoxDrops
        && Number(activeRun.pendingMysteryBoxDrops.nodeId) === INNER_TEMPLE_MYSTERY_BOX_NODE_ID
        && Array.isArray(activeRun.pendingMysteryBoxDrops.drops)
        ? {
          nodeId: INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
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

function startInnerTempleRun(gameState, {
  grade, stamina, runId, now = Date.now(), previousCampaignCleared = false,
} = {}) {
  const current = innerTempleCampaignState(gameState);
  if (!previousCampaignCleared) {
    return { ok: false, reason: 'previous-campaign-incomplete', state: current };
  }
  if (Number(grade) < INNER_TEMPLE_ENTRY_MIN_GRADE) {
    return { ok: false, reason: 'level-too-low', state: current };
  }
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < INNER_TEMPLE_ENTRY_STAMINA_COST) {
    return { ok: false, reason: 'not-enough-stamina', state: current };
  }
  const attempt = current.attempts + 1;
  return {
    ok: true,
    staminaAfter: available - INNER_TEMPLE_ENTRY_STAMINA_COST,
    state: {
      ...current,
      attempts: attempt,
      activeRun: {
        runId: String(runId || `inner-temple-${attempt}-${now}`),
        attempt,
        status: 'active',
        mapId: INNER_TEMPLE_MAP_ID,
        clearedNodeIds: [],
        claimedDropNodeIds: [],
        pendingChestDrop: null,
        pendingMysteryBoxDrops: null,
        enteredAt: Math.max(0, Number(now) || 0),
      },
    },
  };
}

function abandonInnerTempleRun(gameState) {
  const state = innerTempleCampaignState(gameState);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function isInnerTempleCombatNode(node) {
  return Boolean(node && (String(node.Soldiers || '').trim()
    || (Number(node.MasterType) === 41 && String(node.Heros || '').trim())));
}

function nextNodeIds(node) {
  const ids = Array.isArray(node && node.NextNodeIds)
    ? node.NextNodeIds
    : String(node && node.NextNodeIds || '').split('|');
  return ids.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function innerTempleRouteCombatNodes(nodes) {
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === INNER_TEMPLE_MAP_ID)
    .map((node) => [Number(node.Id), node]));
  const route = [];
  const visited = new Set();
  let currentId = INNER_TEMPLE_MAP_ID * 100 + 1;
  while (currentId > 0 && !visited.has(currentId)) {
    visited.add(currentId);
    const node = byId.get(currentId);
    if (!node || [8, 9].includes(Number(node.NodeState))) break;
    if (isInnerTempleCombatNode(node)) route.push(node);
    currentId = nextNodeIds(node)[0] || 0;
  }
  return route;
}

function visibleInnerTempleNodeIds(nodes) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === INNER_TEMPLE_MAP_ID
      && ![8, 9].includes(Number(node.NodeState)))
    .map((node) => Number(node.Id)).filter((id) => Number.isInteger(id) && id > 0);
}

function canFightInnerTempleNode(gameState, node, nodes) {
  const run = innerTempleCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active' || !isInnerTempleCombatNode(node)
    || Number(node.CampaignId) !== INNER_TEMPLE_MAP_ID
    || !visibleInnerTempleNodeIds(nodes).includes(Number(node.Id))) return false;
  return !run.clearedNodeIds.includes(Number(node.Id));
}

function nextInnerTempleTargetNodeId(gameState, nodes) {
  const run = innerTempleCampaignState(gameState).activeRun;
  if (!run || run.status !== 'active') return null;
  const cleared = new Set(run.clearedNodeIds);
  const nextFight = innerTempleRouteCombatNodes(nodes)
    .find((node) => !cleared.has(Number(node.Id)));
  return nextFight ? Number(nextFight.Id) : null;
}

function prepareInnerTempleChest(gameState, nodeId, drop) {
  const state = innerTempleCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== INNER_TEMPLE_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== INNER_TEMPLE_SILVER_CHEST_NODE_ID) {
    return { ok: false, reason: 'unsupported-drop-node', state };
  }
  if (run.claimedDropNodeIds.includes(id)) return { ok: false, reason: 'already-claimed', state };
  if (run.pendingChestDrop) {
    if (Number(run.pendingChestDrop.nodeId) !== id) {
      return { ok: false, reason: 'another-drop-pending', state };
    }
    return { ok: true, drop: run.pendingChestDrop, state };
  }
  if (!drop || !Number.isInteger(Number(drop.itemId))
    || !Number.isFinite(Number(drop.count)) || Number(drop.count) <= 0) {
    return { ok: false, reason: 'invalid-drop', state };
  }
  const pendingChestDrop = {
    nodeId: id,
    dropId: Math.max(0, Math.floor(Number(drop.dropId) || 0)),
    itemId: Math.floor(Number(drop.itemId)),
    count: Math.max(1, Math.floor(Number(drop.count))),
    isBind: Boolean(drop.isBind),
  };
  return {
    ok: true,
    drop: pendingChestDrop,
    state: { ...state, activeRun: { ...run, pendingChestDrop } },
  };
}

function claimInnerTempleChest(gameState, nodeId) {
  const state = innerTempleCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== INNER_TEMPLE_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (run.claimedDropNodeIds.includes(id)) return { ok: false, reason: 'already-claimed', state };
  if (!run.pendingChestDrop || Number(run.pendingChestDrop.nodeId) !== id) {
    return { ok: false, reason: 'drop-not-prepared', state };
  }
  return {
    ok: true,
    drop: run.pendingChestDrop,
    state: {
      ...state,
      activeRun: {
        ...run,
        claimedDropNodeIds: [...run.claimedDropNodeIds, id],
        pendingChestDrop: null,
      },
    },
  };
}

function prepareInnerTempleMysteryBox(gameState, nodeId, drops) {
  const state = innerTempleCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== INNER_TEMPLE_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== INNER_TEMPLE_MYSTERY_BOX_NODE_ID) {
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

function claimInnerTempleMysteryBox(gameState, nodeId) {
  const state = innerTempleCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active' || run.mapId !== INNER_TEMPLE_MAP_ID) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (id !== INNER_TEMPLE_MYSTERY_BOX_NODE_ID) {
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

function completeInnerTempleNode(gameState, node, nodes) {
  const state = innerTempleCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(node && node.Id);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!isInnerTempleCombatNode(node) || Number(node.CampaignId) !== INNER_TEMPLE_MAP_ID
    || !visibleInnerTempleNodeIds(nodes).includes(id)) {
    return { ok: false, reason: 'invalid-node', state };
  }
  if (run.clearedNodeIds.includes(id)) {
    return { ok: false, reason: 'node-already-cleared', state };
  }
  const clearedNodeIds = [...run.clearedNodeIds, id];
  const route = innerTempleRouteCombatNodes(nodes);
  const routeComplete = route.length > 0
    && route.every((routeNode) => clearedNodeIds.includes(Number(routeNode.Id)));
  const campaignComplete = routeComplete && Number(node.MasterType) === 41;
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
  INNER_TEMPLE_CAMPAIGN_ID,
  INNER_TEMPLE_MAP_ID,
  INNER_TEMPLE_ENTRY_MIN_GRADE,
  INNER_TEMPLE_ENTRY_STAMINA_COST,
  INNER_TEMPLE_SILVER_CHEST_NODE_ID,
  INNER_TEMPLE_MYSTERY_BOX_NODE_ID,
  INNER_TEMPLE_MYSTERY_BOX_KEY_ITEM_ID,
  innerTempleCampaignState,
  startInnerTempleRun,
  abandonInnerTempleRun,
  isInnerTempleCombatNode,
  innerTempleRouteCombatNodes,
  visibleInnerTempleNodeIds,
  canFightInnerTempleNode,
  nextInnerTempleTargetNodeId,
  prepareInnerTempleChest,
  claimInnerTempleChest,
  prepareInnerTempleMysteryBox,
  claimInnerTempleMysteryBox,
  completeInnerTempleNode,
};
