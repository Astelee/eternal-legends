'use strict';

const { BATTLE_FORMATION_POSITIONS } = require('./battle-formation');

// Spire is a Hall of Heroes dungeon with its own attempts and wave progression.
// Its numeric IDs are supplied by the release tables and also travel in the
// client's Campaign map protobuf; that wire field does not make Spire Campaign.
const SPIRE_DUNGEON_IDS = new Set([8201, 8205]);
const SPIRE_HELPER_WAVES = new Set([2, 15, 21]);

function isSpireDungeon(dungeonId) {
  return SPIRE_DUNGEON_IDS.has(Number(dungeonId));
}

function hasSpireArmy(value) {
  const groups = Array.isArray(value) ? value : String(value || '').split('|');
  return groups.some((group) => {
    const [rawTemplateId, rawCount] = String(group || '').split(',');
    const templateId = Number(rawTemplateId);
    const count = rawCount === undefined ? 1 : Number(rawCount);
    return Number.isInteger(templateId) && templateId > 0
      && Number.isFinite(count) && count > 0;
  });
}

function isSpireCombatNode(node) {
  return Boolean(node && (
    hasSpireArmy(node.Soldiers)
    || ([41, 42].includes(Number(node.MasterType)) && hasSpireArmy(node.Heros))
  ));
}

function spireDungeonRoute(nodes, dungeonId) {
  const id = Number(dungeonId) || 0;
  if (!isSpireDungeon(id)) return [];
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === id
      && Number(node.Param1) === 1
      && Number(node.Param2) >= 1
      && isSpireCombatNode(node))
    .sort((left, right) => Number(left.Param2) - Number(right.Param2)
      || Number(left.Id) - Number(right.Id));
}

function configureSpireBattlePayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  payload.soldiers = (Array.isArray(payload.soldiers) ? payload.soldiers : [])
    .filter((entry) => Number(entry && entry.side) !== 1);
  payload.allyArmyCounts = [];
  const sylph = (Array.isArray(payload.pets) ? payload.pets : [])
    .find((entry) => Number(entry && entry.side) === 1);
  if (sylph) {
    sylph.livingId = 2;
    sylph.pos = 0;
  }
  const guard = (Array.isArray(payload.guards) ? payload.guards : [])
    .find((entry) => Number(entry && entry.side) === 1);
  if (guard) guard.livingId = 3;
  return payload;
}

function spireDungeonHeroPositions(node) {
  if (!node || !isSpireDungeon(node.CampaignId)) return [];
  // Heros is `templateId,grade`, not `templateId,position`. Official Spire
  // places the wave boss in slot 5 and its paired Goblin in slot 6.
  if (Number(node.Param1) === 2 && Number(node.Param2) === 10) return [6];
  if (Number(node.Param1) === 1 && Number(node.Param2) > 0) return [5];
  return [];
}

function spireDungeonBattleHeroPositions(node) {
  return spireDungeonHeroPositions(node)
    .filter((position) => BATTLE_FORMATION_POSITIONS.includes(position));
}

function spireDungeonWaveEncounters(nodes, waveNumber, dungeonId) {
  const id = Number(dungeonId) || 0;
  if (!isSpireDungeon(id)) return [];
  const wave = Math.floor(Number(waveNumber) || 0);
  const rows = Array.isArray(nodes) ? nodes : [];
  const main = spireDungeonRoute(rows, id)
    .find((node) => Number(node.Param2) === wave);
  if (!main) return [];
  const encounters = [main];
  if (SPIRE_HELPER_WAVES.has(wave)) {
    const helper = rows.find((node) => Number(node.CampaignId) === id
      && Number(node.Param1) === 2 && Number(node.Param2) === 10
      && isSpireCombatNode(node));
    if (helper) encounters.push(helper);
  }
  return encounters;
}

function readSpireDungeonRun(gameState, dungeonId) {
  const key = String(Number(dungeonId) || 0);
  const dedicated = gameState && gameState.spireDungeonRuns
    && gameState.spireDungeonRuns[key];
  // One-time compatibility read: older saves kept Spire under the generic
  // release-campaign bucket. The next Spire write migrates it out of that map.
  const legacy = gameState && gameState.releaseCampaignRuns
    && gameState.releaseCampaignRuns[key];
  const stored = dedicated && typeof dedicated === 'object' ? dedicated
    : legacy && typeof legacy === 'object' ? legacy : {};
  const rawRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: rawRun ? {
      ...rawRun,
      runId: String(rawRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(rawRun.attempt) || 1)),
      status: String(rawRun.status || 'active'),
      mapId: Math.max(0, Math.floor(Number(rawRun.mapId) || 0)),
      mapIds: [...new Set((Array.isArray(rawRun.mapIds) ? rawRun.mapIds : [rawRun.mapId])
        .map(Number).filter((value) => Number.isInteger(value) && value > 0))],
      mapIndex: Math.max(0, Math.floor(Number(rawRun.mapIndex) || 0)),
      clearedNodeIds: [...new Set((Array.isArray(rawRun.clearedNodeIds)
        ? rawRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      enteredAt: Math.max(0, Number(rawRun.enteredAt) || 0),
    } : null,
  };
}

function writeSpireDungeonRun(gameState, dungeonId, state) {
  const key = String(Number(dungeonId) || 0);
  const next = { ...(gameState || {}) };
  const dedicatedRuns = { ...(next.spireDungeonRuns || {}), [key]: state };
  next.spireDungeonRuns = dedicatedRuns;
  const legacyRuns = { ...(next.releaseCampaignRuns || {}) };
  delete legacyRuns[key];
  if (Object.keys(legacyRuns).length) next.releaseCampaignRuns = legacyRuns;
  else delete next.releaseCampaignRuns;
  return next;
}

function startSpireDungeonRun(gameState, { dungeonId, map, grade, runId, now = Date.now() } = {}) {
  const id = Number(dungeonId) || 0;
  const state = readSpireDungeonRun(gameState, id);
  if (!isSpireDungeon(id) || !map || Number(map.Id) !== id
    || Number(map.CampaignId) !== id) {
    return { ok: false, reason: 'spire-map-data-missing', state };
  }
  if (Number(grade) < Number(map.MinLevel || 1)) {
    return { ok: false, reason: 'level-too-low', state };
  }
  const attempt = state.attempts + 1;
  const nextState = {
    ...state,
    attempts: attempt,
    activeRun: {
      runId: String(runId || `spire-${id}-${attempt}-${now}`),
      attempt,
      status: 'active',
      mapId: id,
      mapIds: [id],
      mapIndex: 0,
      clearedNodeIds: [],
      claimedChestNodeIds: [],
      consumedPortalNodeIds: [],
      pendingChestDrops: {},
      enteredAt: Math.max(0, Number(now) || 0),
    },
  };
  return { ok: true, state: nextState, gameState: writeSpireDungeonRun(gameState, id, nextState) };
}

function abandonSpireDungeonRun(gameState, dungeonId) {
  const state = readSpireDungeonRun(gameState, dungeonId);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function nextSpireDungeonTarget(gameState, dungeonId, nodes) {
  const run = readSpireDungeonRun(gameState, dungeonId).activeRun;
  if (!run || run.status !== 'active' || Number(run.mapId) !== Number(dungeonId)) return null;
  const cleared = new Set(run.clearedNodeIds);
  const target = spireDungeonRoute(nodes, dungeonId)
    .find((node) => !cleared.has(Number(node.Id)));
  return target ? Number(target.Id) : null;
}

function visibleSpireDungeonNodeIds(gameState, dungeonId, nodes) {
  const run = readSpireDungeonRun(gameState, dungeonId).activeRun;
  if (!run || run.status !== 'active' || Number(run.mapId) !== Number(dungeonId)) return [];
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(run.mapId));
  const route = spireDungeonRoute(rows, dungeonId);
  const nextWave = route.find((node) => !run.clearedNodeIds.includes(Number(node.Id)));
  const nextWaveId = Number(nextWave && nextWave.Id) || 0;
  return rows.filter((node) => Number(node.NodeState) !== 8
    && Number(node.NodeState) !== 9 || Number(node.Id) === nextWaveId)
    .map((node) => Number(node.Id));
}

function spireDungeonNodesForAccount(gameState, dungeonId, mapId, nodes) {
  const visible = new Set(visibleSpireDungeonNodeIds(gameState, dungeonId, nodes));
  const run = readSpireDungeonRun(gameState, dungeonId).activeRun;
  if (!run || Number(run.mapId) !== Number(mapId)) return [];
  const cleared = new Set(run.clearedNodeIds);
  return (Array.isArray(nodes) ? nodes : []).filter((node) => (
    Number(node.CampaignId) === Number(mapId)
    && visible.has(Number(node.Id))
    && !cleared.has(Number(node.Id))
  )).map((node) => [8, 9].includes(Number(node.NodeState))
    ? { ...node, NodeState: 1 } : node);
}

function canFightSpireDungeonNode(gameState, dungeonId, node, nodes) {
  if (!node || !isSpireDungeon(dungeonId)
    || Number(node.CampaignId) !== Number(dungeonId)
    || !isSpireCombatNode(node)
    || !visibleSpireDungeonNodeIds(gameState, dungeonId, nodes).includes(Number(node.Id))) return false;
  return Number(nextSpireDungeonTarget(gameState, dungeonId, nodes)) === Number(node.Id);
}

function spireChallengeWaveForNpc(gameState, dungeonId, npcNode, nodes) {
  if (!isSpireDungeon(dungeonId) || !npcNode
    || Number(npcNode.CampaignId) !== Number(dungeonId)
    || Number(npcNode.MasterType) !== 42
    || !/(?:^|\.)CNTrialAi$/.test(String(npcNode.AI || ''))
    || hasSpireArmy(npcNode.Heros) || hasSpireArmy(npcNode.Soldiers)) return null;
  const firstWave = spireDungeonRoute(nodes, dungeonId)[0];
  if (!firstWave || !canFightSpireDungeonNode(gameState, dungeonId, firstWave, nodes)) return null;
  return firstWave;
}

function completeSpireDungeonBattle(gameState, nodes, dungeonId) {
  const id = Number(dungeonId) || 0;
  const state = readSpireDungeonRun(gameState, id);
  const run = state.activeRun;
  if (!isSpireDungeon(id)) return { ok: false, reason: 'unsupported-spire-dungeon', state };
  if (!run || run.status !== 'active' || Number(run.mapId) !== id) {
    return { ok: false, reason: 'no-active-spire-dungeon', state };
  }
  const route = spireDungeonRoute(nodes, id);
  if (!route.length) return { ok: false, reason: 'spire-wave-data-missing', state };
  const clearedNodeIds = [...new Set([
    ...run.clearedNodeIds,
    ...route.map((node) => Number(node.Id)),
  ])];
  const nextState = {
    ...state,
    completed: true,
    activeRun: { ...run, clearedNodeIds, status: 'completed' },
  };
  return {
    ok: true,
    spireComplete: true,
    state: nextState,
    gameState: writeSpireDungeonRun(gameState, id, nextState),
    unlockedNodeIds: [],
    spireClearedNodeIds: route.map((node) => Number(node.Id)),
  };
}

module.exports = {
  SPIRE_DUNGEON_IDS,
  isSpireDungeon,
  configureSpireBattlePayload,
  spireDungeonHeroPositions,
  spireDungeonBattleHeroPositions,
  spireDungeonRoute,
  spireDungeonWaveEncounters,
  readSpireDungeonRun,
  writeSpireDungeonRun,
  startSpireDungeonRun,
  abandonSpireDungeonRun,
  nextSpireDungeonTarget,
  visibleSpireDungeonNodeIds,
  spireDungeonNodesForAccount,
  canFightSpireDungeonNode,
  spireChallengeWaveForNpc,
  completeSpireDungeonBattle,
};
