'use strict';

const { isHallOfHeroesCampaign } = require('./multiplayer-campaign-attempts');
const {
  isKingTowerCampaign,
  isKingTowerBossNode,
  kingTowerBossNodes,
} = require('./king-tower');

// Release-data-driven fallback for shipped campaign maps that do not yet have
// a bespoke campaign module. It reuses the native campaign map and battle
// protocols and follows the links shipped in release data.
const RELEASE_CAMPAIGN_STAMINA_COST = 20;
const SYLPH_ATOLL_CAMPAIGN_ID = 20000;
const SYLPH_ATOLL_MAP_IDS = new Set([20001, 20002, 20003, 20004]);
const GUARD_WAR_MAP_IDS = new Set([5911, 5912, 5913, 5914, 5915]);
const DAKAN_CAMPAIGN_ID = 9002;
const DAKAN_MAP_ID = 2033;
const DAKAN_NODE_ID = 203308;

// The Infernal Forest campaign (map 2341). It is outside the Hall of
// Heroes series (9000-9013 / 9104-9113), but Diego's decision
// (2026-12-30) applies the same no-gate rule to it: any encounter on
// the road is directly fightable, and clearing the last one finishes
// the run without the earlier ones.
const INFERNAL_FOREST_CAMPAIGN_ID = 9213;

function isTempleDakanOptionalBoss(campaignId, node) {
  return Number(campaignId) === DAKAN_CAMPAIGN_ID
    && Number(node && node.CampaignId) === DAKAN_MAP_ID
    && Number(node && node.Id) === DAKAN_NODE_ID;
}

function readRun(gameState, campaignId) {
  const key = String(Number(campaignId) || 0);
  const stored = gameState && gameState.releaseCampaignRuns
    && gameState.releaseCampaignRuns[key] && typeof gameState.releaseCampaignRuns[key] === 'object'
    ? gameState.releaseCampaignRuns[key] : {};
  const run = stored.activeRun && typeof stored.activeRun === 'object' ? stored.activeRun : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    completed: Boolean(stored.completed),
    activeRun: run ? {
      runId: String(run.runId || ''),
      attempt: Math.max(1, Math.floor(Number(run.attempt) || 1)),
      status: String(run.status || 'active'),
      mapId: Math.max(0, Math.floor(Number(run.mapId) || 0)),
      mapIds: [...new Set((Array.isArray(run.mapIds) ? run.mapIds : [run.mapId])
        .map(Number).filter((id) => Number.isInteger(id) && id > 0))],
      mapIndex: Math.max(0, Math.floor(Number(run.mapIndex) || 0)),
      clearedNodeIds: [...new Set((Array.isArray(run.clearedNodeIds)
        ? run.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      claimedChestNodeIds: [...new Set((Array.isArray(run.claimedChestNodeIds)
        ? run.claimedChestNodeIds : []).map(Number)
        .filter((id) => Number.isInteger(id) && id > 0))],
      consumedPortalNodeIds: [...new Set((Array.isArray(run.consumedPortalNodeIds)
        ? run.consumedPortalNodeIds : []).map(Number)
        .filter((id) => Number.isInteger(id) && id > 0))],
      pendingChestDrops: Object.fromEntries(Object.entries(run.pendingChestDrops || {})
        .map(([rawNodeId, pending]) => {
          const nodeId = Number(rawNodeId);
          if (!Number.isInteger(nodeId) || nodeId <= 0 || !pending || typeof pending !== 'object') return null;
          const drops = (Array.isArray(pending.drops) ? pending.drops : [])
            .map((drop) => ({
              itemId: Math.floor(Number(drop && drop.itemId)),
              count: Math.floor(Number(drop && drop.count)),
              isBind: Boolean(drop && drop.isBind),
            }))
            .filter((drop) => Number.isInteger(drop.itemId) && drop.itemId !== 0
              && Number.isInteger(drop.count) && drop.count > 0);
          const consumeItems = (Array.isArray(pending.consumeItems) ? pending.consumeItems : [])
            .map((item) => ({
              itemId: Math.floor(Number(item && item.itemId)),
              count: Math.floor(Number(item && item.count)),
            }))
            .filter((item) => Number.isInteger(item.itemId) && item.itemId > 0
              && Number.isInteger(item.count) && item.count > 0);
          return drops.length ? [String(nodeId), { drops, consumeItems }] : null;
        }).filter(Boolean)),
      enteredAt: Math.max(0, Number(run.enteredAt) || 0),
    } : null,
  };
}

function writeRun(gameState, campaignId, state) {
  const runs = { ...((gameState && gameState.releaseCampaignRuns) || {}) };
  runs[String(Number(campaignId) || 0)] = state;
  return { ...(gameState || {}), releaseCampaignRuns: runs };
}

function nextIds(node, key = 'NextNodeIds') {
  const value = node && node[key];
  const values = Array.isArray(value) ? value : String(value || '').split(/[|,;]/);
  return values.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

function hasReleaseCampaignComposition(value) {
  const groups = Array.isArray(value) ? value : String(value || '').split('|');
  return groups.some((group) => {
    const [rawTemplateId, rawCount] = String(group || '').split(',');
    const templateId = Number(rawTemplateId);
    const count = rawCount === undefined ? 1 : Number(rawCount);
    return Number.isInteger(templateId) && templateId > 0 && Number.isFinite(count) && count > 0;
  });
}

function isReleaseCampaignCombatNode(node) {
  const sylphAtollNode = node && SYLPH_ATOLL_MAP_IDS.has(Number(node.CampaignId))
    && [91, 1003].includes(Number(node.MasterType))
    && hasReleaseCampaignComposition(node.Heros);
  return Boolean(node && (hasReleaseCampaignComposition(node.Soldiers)
    // MasterType 66 is the "[Symbiosis]" mini-boss of the Elemental
    // Forest (Hall of Heroes maps 2271/2281/2341, e.g. node 227104
    // "[Symbiosis] Ice Spirit Cylon"): a hero composition with no
    // soldiers. Before this it matched nothing — not a small mob (no
    // soldiers), not a final boss (MasterType 41) — so
    // canFightReleaseCampaignNode returned false and the boss stood on
    // the map, visible, but unfightable: it never attacked and never
    // entered a battle (Diego's Forest report, 2026-12-30, problem 1).
    // MasterType 66 exists only in the three Cylon nodes, so this is
    // scoped to them.
    // MasterType 199 (AI CNNextBossAi) is the "Will" mini-boss of map
    // 2311 (nodes 231101 Wind Water Will and 231102 Fire Electro Will,
    // the latter holding Sam's passive): a hero composition with no
    // soldiers, like MT66. It exists nowhere else in the data, so this
    // is scoped to those two nodes. Without it the Will nodes are not
    // combat nodes at all — no battle, no passive, no Blitz sweep.
    || ([41, 42, 66, 199].includes(Number(node.MasterType))
      && hasReleaseCampaignComposition(node.Heros))
    || sylphAtollNode
    // King Tower boss nodes ship with empty Heros/Soldiers: the defender is
    // resolved from t_s_kingtowerboss (bots) or the server's top players, so
    // the node is a combat node even with no composition in the data.
    || isKingTowerBossNode(node)));
}

function isHallOfHeroesSmallMob(node) {
  return Boolean(node && Number(node.MasterType) === 42
    && !hasReleaseCampaignComposition(node.Heros));
}

function isHallOfHeroesMiniBossNode(node) {
  // MasterType 199 is the "Will" mini-boss tier (map 2311); it is not a
  // Hall map today, but a Hall map using it must gate like the other
  // mini-bosses (small mobs cleared first).
  return Boolean(node && [42, 66, 199].includes(Number(node.MasterType))
    && hasReleaseCampaignComposition(node.Heros));
}

function isHallOfHeroesOptionalEncounterNode(node) {
  return Boolean(node && Number(node.MasterType) === 61
    && /(?:^|\.)CNHoleAi$/.test(String(node.AI || ''))
    && hasReleaseCampaignComposition(node.Soldiers));
}

function isHallOfHeroesFinalBossNode(node) {
  return Boolean(node && Number(node.MasterType) === 41
    && isReleaseCampaignCombatNode(node));
}

function hallOfHeroesOptionalEncounterNodeIds(nodes, mapId) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  const rowIds = new Set(rows.map((node) => Number(node.Id)));
  const optionalIds = new Set();
  for (const encounter of rows.filter(isHallOfHeroesOptionalEncounterNode)) {
    optionalIds.add(Number(encounter.Id));
    for (const linkedId of nextIds(encounter, 'Param4')) {
      if (rowIds.has(linkedId)) optionalIds.add(linkedId);
    }
  }
  return optionalIds;
}

function isHallOfHeroesBossNode(node) {
  return isHallOfHeroesMiniBossNode(node) || isHallOfHeroesFinalBossNode(node);
}

function isHallOfHeroesCombatNode(node) {
  return Boolean(node && (
    ([41, 42, 66, 199].includes(Number(node.MasterType)) && isReleaseCampaignCombatNode(node))
    || isHallOfHeroesFinalBossNode(node)
  ));
}

function hallOfHeroesFinalBossCleared(run, nodes, clearedNodeIds = run && run.clearedNodeIds) {
  const cleared = new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : []).map(Number));
  return (Array.isArray(nodes) ? nodes : []).some((node) => (
    Number(node.CampaignId) === Number(run && run.mapId)
    && isHallOfHeroesFinalBossNode(node)
    && cleared.has(Number(node.Id))
  ));
}

function hallOfHeroesActiveCombatNodes(run, nodes, mapId, clearedNodeIds = run && run.clearedNodeIds) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  const optionalEncounterNodeIds = hallOfHeroesOptionalEncounterNodeIds(rows, mapId);
  const progressionRun = Array.isArray(clearedNodeIds) ? { ...run, clearedNodeIds } : run;
  const unlocked = releaseCampaignUnlockedNodeIds(progressionRun, rows);
  const finalBossCleared = hallOfHeroesFinalBossCleared(progressionRun, rows, clearedNodeIds);
  return rows.filter((node) => {
    const nodeState = Number(node.NodeState);
    // Hole encounters such as Moonevil Lair and their linked hidden fights are
    // optional side content. They must never hold the mandatory floor exit.
    if (optionalEncounterNodeIds.has(Number(node.Id))) return false;
    // Some Hall maps point the final boss's Param4 back at its own node and
    // at hidden child nodes. Those children must not become post-boss fights:
    // the Hall route ends at the final boss, then opens the floor exit.
    if (finalBossCleared && nodeState === 9
      && isReleaseCampaignCombatNode(node)
      && !isHallOfHeroesFinalBossNode(node)) return false;
    return isHallOfHeroesCombatNode(node)
      && nodeState !== 8
      && (nodeState !== 9 || unlocked.has(Number(node.Id)));
  });
}

function hallOfHeroesCombatNodeOrder(run, nodes, mapId) {
  // The order a Hall of Heroes map is fought in, for the next-target
  // hint only: the active combat nodes by distance from the map entry,
  // nearest first (ties break by node id). The shipped data carries no
  // route links for these maps (NextNodeIds and Param4 are empty), so
  // the route is the road itself: the entry node is where the player
  // spawns, and the encounters lie along the road away from it.
  //
  // This order used to GATE fights (canFightReleaseCampaignNode required
  // every nearer encounter cleared first). That gate is gone — Diego's
  // decision (2026-12-30): the player may walk straight to the last
  // encounter and finish without killing the ones before it. The order
  // survives only as the suggestion in nextReleaseCampaignTarget and as
  // the definition of "the last encounter" for finishing
  // (hallOfHeroesLastRoadNodeCleared). The class-staged rule it replaced
  // (all small mobs, then all mini-bosses, then the final boss) deadlocked
  // the Elemental Forest: the Cylon (227104) sits mid-map, with the Wind
  // Elemental mobs 227105/227106 past it, so it waited for mobs the player
  // could only reach by walking past the Cylon itself. The client's
  // engagement zone cancels the hero's path on every step within 2 cells
  // of an unfightable boss and re-sends the arrival the server silently
  // drops, so the hero looked stuck next to the boss and could never
  // reach the mobs that would unlock it (Diego's Forest report,
  // 2026-12-30, problem 2). The same inversion exists on most Hall maps
  // — e.g. 2091 (mini-boss 209104 between mobs 209102/209103) and 2054
  // (the final boss nearest the entry). Distance from the entry orders
  // every one of them along its road.
  const rows = hallOfHeroesActiveCombatNodes(run, nodes, mapId);
  const entry = releaseCampaignEntryNode(nodes, mapId);
  const originX = Number(entry && entry.FixX);
  const originY = Number(entry && entry.FixY);
  const hasOrigin = Number.isFinite(originX) && Number.isFinite(originY);
  return [...rows].sort((left, right) => {
    if (hasOrigin) {
      const leftDistance = Math.hypot(Number(left.FixX) - originX, Number(left.FixY) - originY);
      const rightDistance = Math.hypot(Number(right.FixX) - originX, Number(right.FixY) - originY);
      if (leftDistance !== rightDistance) return leftDistance - rightDistance;
    }
    return Number(left.Id) - Number(right.Id);
  });
}

// The last encounter on the road, in road order, is cleared: killing
// it finishes the map's route even when earlier encounters were skipped
// (Diego's decision, 2026-12-30 — walk straight to the last one and
// finish). The order is read from the run BEFORE this clear, so killing
// the final boss itself cannot reshuffle the road underneath the check.
function hallOfHeroesLastRoadNodeCleared(run, nodes, mapId, clearedNodeIds) {
  const order = hallOfHeroesCombatNodeOrder(run, nodes, mapId);
  if (!order.length) return false;
  const cleared = new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : []).map(Number));
  return cleared.has(Number(order[order.length - 1].Id));
}

// The last encounter on the route is cleared: the map's route finishes
// even when earlier encounters were skipped (Diego's decision, 2026-12-30
// — the Infernal Forest follows the Hall no-gate rule, so clearing only
// the Chaotic Gate finishes the run). The route is read from the shipped
// data, so killing the final boss cannot reshuffle it underneath the
// check. Only the cleared nodes pay XP/items — the skipped ones pay
// nothing (the rewards are computed from clearedNodeIds downstream).
function releaseCampaignLastRouteNodeCleared(nodes, mapId, clearedNodeIds) {
  const route = releaseCampaignRoute(nodes, mapId);
  if (!route.length) return false;
  const cleared = new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : []).map(Number));
  return cleared.has(Number(route[route.length - 1].Id));
}

function hallOfHeroesCombatNodesCleared(run, nodes, mapId, clearedNodeIds = run && run.clearedNodeIds) {
  const cleared = new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : []).map(Number));
  const combatNodes = hallOfHeroesActiveCombatNodes(run, nodes, mapId, clearedNodeIds);
  return combatNodes.length > 0 && combatNodes.every((node) => cleared.has(Number(node.Id)));
}

function isReleaseCampaignFloorSequence(nodes, mapId) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  const combat = rows.filter(isReleaseCampaignCombatNode);
  if (combat.length < 2 || !combat.some((node) => Number(node.NodeState) === 8)) return false;

  // Some shipped tower campaigns encode floors as ordered boss nodes instead
  // of graph links: Param1 is the floor number and later floors start locked.
  const floors = combat.map((node) => Number(node.Param1));
  if (floors.some((floor) => !Number.isInteger(floor) || floor < 1)
    || new Set(floors).size !== floors.length) return false;
  const sortedFloors = [...floors].sort((left, right) => left - right);
  if (sortedFloors.some((floor, index) => floor !== index + 1)) return false;
  return combat.every((node) => nextIds(node).length === 0
    && nextIds(node, 'PreNodeIds').length === 0);
}

function releaseCampaignRoute(nodes, mapId) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  if (SYLPH_ATOLL_MAP_IDS.has(Number(mapId))) {
    // Atoll encounters are keyed by element and have no linked campaign path.
    // Use all currently visible enemy nodes as the stable route for result
    // tracking while allowing the player to choose any one from the map.
    return rows.filter((node) => ![8, 9].includes(Number(node.NodeState))
      && isReleaseCampaignCombatNode(node))
      .sort((left, right) => Number(left.Id) - Number(right.Id));
  }
  if (isKingTowerCampaign(mapId)) {
    // The tower's 5 boss floors are one route ordered by floor (Param2).
    // PreNodeIds/NextNodeIds do not chain them (every floor's Param1 is 1),
    // so the generic entry-following walk below finds nothing.
    return kingTowerBossNodes(rows, mapId);
  }
  const byId = new Map(rows.map((node) => [Number(node.Id), node]));
  const entry = rows.find((node) => Number(node.MasterType) === 40)
    || rows.find((node) => nextIds(node, 'PreNodeIds').includes(0))
    || rows.find((node) => String(node.PreNodeIds || '') === '0');
  if (!entry) return [];
  const route = [];
  const seen = new Set();
  let current = entry;
  while (current && !seen.has(Number(current.Id))) {
    const id = Number(current.Id);
    seen.add(id);
    if (isReleaseCampaignCombatNode(current)) route.push(current);
    current = byId.get(nextIds(current)[0]);
  }
  if (route.length) return route;

  if (isReleaseCampaignFloorSequence(rows, mapId)) {
    return rows.filter(isReleaseCampaignCombatNode)
      .sort((left, right) => Number(left.Param1) - Number(right.Param1)
        || Number(left.Id) - Number(right.Id));
  }

  // Some shipped campaign maps have no NextNodeIds at all. In those maps the
  // client otherwise gets routed straight to the exit and never reaches a
  // battle. Use the visible primary encounters as a stable fallback sequence;
  // leave maps with an explicit route in the exact order supplied by release data.
  // MasterType 66 is a boss like 41/42 (the Elemental Forest Cylon): the
  // Hell map (2341) has no Hall classification, so without it the Cylon
  // never joins the route and can never be fought (Diego's Forest report,
  // 2026-12-30, problem 2). MasterType 66 exists only in the three Cylon
  // nodes, so this is scoped to them.
  // MasterType 199 belongs here too: map 2311's entry node has no Next chain
  // (its route falls through to this fallback), and without 199 the Will
  // nodes 231101/231102 never enter the route — Sam's node stays unfightable
  // even though it is a combat node.
  return rows.filter((node) => [41, 42, 66, 199].includes(Number(node.MasterType))
    && ![8, 9].includes(Number(node.NodeState))
    && isReleaseCampaignCombatNode(node))
    .sort((left, right) => Number(left.Id) - Number(right.Id));
}

function releaseCampaignEntryNode(nodes, mapId) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  return rows.find((node) => Number(node.MasterType) === 40)
    || rows.find((node) => Number(node.MasterType) === 62)
    || rows.find((node) => nextIds(node, 'PreNodeIds').includes(0))
    || rows.find((node) => String(node.PreNodeIds || '') === '0') || null;
}

function isGuardWarFloorPortal(node, mapId) {
  const floorMapId = Number(mapId) || 0;
  return GUARD_WAR_MAP_IDS.has(floorMapId)
    && Number(node && node.CampaignId) === floorMapId
    && Number(node && node.Id) === floorMapId * 100 + 1
    && Number(node && node.MasterType) === 62
    && Number(node && node.SonType) === 2336;
}

function guardWarFloorCleared(run, rows) {
  if (!run || !GUARD_WAR_MAP_IDS.has(Number(run.mapId))) return false;
  const encounters = releaseCampaignRoute(rows, run.mapId);
  return encounters.length > 0 && encounters.every((node) => (
    run.clearedNodeIds.includes(Number(node.Id))
  ));
}

function releaseCampaignExitPortal(nodes, mapId, nextMapId = 0) {
  if (SYLPH_ATOLL_MAP_IDS.has(Number(mapId))) {
    const orderedMapIds = [...SYLPH_ATOLL_MAP_IDS].sort((left, right) => left - right);
    const targetMapId = Number(nextMapId)
      || orderedMapIds.find((id) => id > Number(mapId)) || 0;
    return sylphAtollGateForNextMap(nodes, mapId, targetMapId);
  }
  const entry = releaseCampaignEntryNode(nodes, mapId);
  return (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.CampaignId) === Number(mapId)
    && Number(node.MasterType) === 62
    && (Number(node.Id) !== Number(entry && entry.Id) || isGuardWarFloorPortal(node, mapId))
    && nextIds(node).length === 0
  )) || null;
}

function sylphAtollGateForNextMap(nodes, mapId, nextMapId) {
  const expectedMapId = Number(nextMapId) || 0;
  if (!SYLPH_ATOLL_MAP_IDS.has(Number(mapId)) || !expectedMapId) return null;
  return (Array.isArray(nodes) ? nodes : []).find((node) => (
    Number(node.CampaignId) === Number(mapId)
    && Number(node.MasterType) === 171
    && nextIds(node, 'MoveToNodeIds').some((id) => Math.floor(id / 100) === expectedMapId)
  )) || null;
}

function releaseCampaignUnlockedNodeIds(run, rows) {
  const allIds = new Set(rows.map((node) => Number(node.Id)));
  const unlocked = new Set();
  for (const clearedId of run.clearedNodeIds) {
    const source = rows.find((node) => Number(node.Id) === clearedId);
    for (const id of nextIds(source, 'Param4')) {
      if (allIds.has(id) && id !== clearedId) unlocked.add(id);
    }
  }
  return unlocked;
}

function releaseCampaignExitPortalReady(run, rows, unlocked) {
  const nextMapId = Number(run.mapIds[run.mapIndex + 1]) || 0;
  const portal = releaseCampaignExitPortal(rows, run.mapId, nextMapId);
  if (!portal || run.mapIndex >= run.mapIds.length - 1) return false;
  // Guard War's gate is available only after both Guardians on the floor are
  // defeated. Keep its transition rule scoped to this dungeon.
  if (GUARD_WAR_MAP_IDS.has(Number(run.mapId))) return guardWarFloorCleared(run, rows);
  if (SYLPH_ATOLL_MAP_IDS.has(Number(run.mapId))) return true;
  if (unlocked.has(Number(portal.Id))) return true;
  const route = releaseCampaignRoute(rows, run.mapId);
  return route.length === 0 || route.every((node) => (
    run.clearedNodeIds.includes(Number(node.Id))
  ));
}

function visibleReleaseCampaignNodeIds(gameState, campaignId, nodes) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return [];
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(run.mapId));
  const unlocked = releaseCampaignUnlockedNodeIds(run, rows);
  const floorSequence = isKingTowerCampaign(run.mapId)
    ? kingTowerBossNodes(rows, run.mapId)
    : isReleaseCampaignFloorSequence(rows, run.mapId)
      ? releaseCampaignRoute(rows, run.mapId) : [];
  const nextFloor = floorSequence.find((node) => !run.clearedNodeIds.includes(Number(node.Id)));
  const nextFloorNodeId = Number(nextFloor && nextFloor.Id) || 0;
  const floorNodeIds = new Set(floorSequence.map((node) => Number(node.Id)));
  const exitPortal = releaseCampaignExitPortal(rows, run.mapId, run.mapIds[run.mapIndex + 1]);
  const hallFinalBossCleared = isHallOfHeroesCampaign(campaignId)
    && hallOfHeroesFinalBossCleared(run, rows);
  const exitPortalReady = isHallOfHeroesCampaign(campaignId)
    ? run.mapIndex < run.mapIds.length - 1
      && hallOfHeroesCombatNodesCleared(run, rows, run.mapId)
    : releaseCampaignExitPortalReady(run, rows, unlocked);
  return rows.filter((node) => {
    const nodeId = Number(node.Id);
    const nodeState = Number(node.NodeState);
    if (hallFinalBossCleared && nodeState === 9
      && isReleaseCampaignCombatNode(node)
      && !isHallOfHeroesFinalBossNode(node)) return false;
    const isExitPortal = Number(exitPortal && exitPortal.Id) === nodeId;
    const isCurrentFloorNode = floorNodeIds.has(nodeId) && nodeId === nextFloorNodeId;
    const isReadyExitPortal = isExitPortal && exitPortalReady;
    // King Tower floors all share one position and all ship in state 1, so
    // without this rule the client renders all 5 boss NPCs stacked on top of
    // each other (and the MT61 ones fall through to the chest handler).
    // Only the next uncleared floor is ever visible.
    if (isKingTowerCampaign(run.mapId) && isKingTowerBossNode(node)) {
      return isCurrentFloorNode;
    }
    // Exit portals can be shipped in state 16 (dormant) as well as state 8
    // (hidden). Keep them out of the visible set until the floor is cleared;
    // otherwise the unlock delta never includes them and the client misses the
    // live state-change packet that turns on their portal animation.
    if (SYLPH_ATOLL_MAP_IDS.has(Number(run.mapId)) && Number(node.MasterType) === 171) {
      return isExitPortal && isReadyExitPortal;
    }
    if (isExitPortal) return isReadyExitPortal;
    return (nodeState !== 8 && (nodeState !== 9 || unlocked.has(nodeId)))
      || isCurrentFloorNode;
  })
    .map((node) => Number(node.Id));
}

function releaseCampaignNodesForAccount(gameState, campaignId, mapId, nodes) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  if (!run || run.status !== 'active' || run.mapId !== Number(mapId)) return [];
  const visible = new Set(visibleReleaseCampaignNodeIds(gameState, campaignId, nodes));
  const cleared = new Set(run.clearedNodeIds);
  const claimedChests = new Set(run.claimedChestNodeIds);
  const consumedPortals = new Set(run.consumedPortalNodeIds);
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node.CampaignId) === Number(mapId));
  const unlocked = releaseCampaignUnlockedNodeIds(run, rows);
  const exitPortal = releaseCampaignExitPortal(nodes, mapId, run.mapIds[run.mapIndex + 1]);
  const exitPortalReady = isHallOfHeroesCampaign(campaignId)
    ? run.mapIndex < run.mapIds.length - 1
      && hallOfHeroesCombatNodesCleared(run, rows, run.mapId)
    : releaseCampaignExitPortalReady(run, rows, unlocked);
  if (exitPortalReady && exitPortal) unlocked.add(Number(exitPortal.Id));
  const floorSequenceRows = isKingTowerCampaign(mapId)
    ? kingTowerBossNodes(nodes, mapId)
    : isReleaseCampaignFloorSequence(nodes, mapId)
      ? releaseCampaignRoute(nodes, mapId) : [];
  const floorSequenceNodeIds = new Set(floorSequenceRows.map((node) => Number(node.Id)));
  return (Array.isArray(nodes) ? nodes : []).filter((node) => (
    Number(node.CampaignId) === Number(mapId)
    && visible.has(Number(node.Id))
    && !cleared.has(Number(node.Id))
    && !claimedChests.has(Number(node.Id))
    && !consumedPortals.has(Number(node.Id))
  )).map((node) => {
    const nodeId = Number(node.Id);
    if (exitPortalReady && exitPortal && nodeId === Number(exitPortal.Id)) {
      return { ...node, NodeState: 1 };
    }
    if ((Number(node.NodeState) === 16 && unlocked.has(nodeId))
      || Number(node.NodeState) === 9
      || (Number(node.NodeState) === 8 && floorSequenceNodeIds.has(nodeId))) {
      return { ...node, NodeState: 1 };
    }
    return node;
  });
}

function prepareReleaseCampaignChest(gameState, campaignId, mapId, nodeId, drops, consumeItems = []) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  const targetId = Math.floor(Number(nodeId));
  if (!run || run.status !== 'active' || run.mapId !== Number(mapId)) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return { ok: false, reason: 'invalid-chest', state };
  }
  if (run.claimedChestNodeIds.includes(targetId)) {
    return { ok: false, reason: 'already-claimed', state };
  }
  const existing = run.pendingChestDrops[String(targetId)];
  if (existing) return { ok: true, state, drops: existing.drops, consumeItems: existing.consumeItems };
  if (!Array.isArray(drops) || !drops.length) {
    return { ok: false, reason: 'drop-table-not-found', state };
  }
  const pending = {
    drops: drops.map((drop) => ({
      itemId: Math.floor(Number(drop && drop.itemId)),
      count: Math.floor(Number(drop && drop.count)),
      isBind: Boolean(drop && drop.isBind),
    })),
    consumeItems: (Array.isArray(consumeItems) ? consumeItems : []).map((item) => ({
      itemId: Math.floor(Number(item && item.itemId)),
      count: Math.floor(Number(item && item.count)),
    })),
  };
  if (pending.drops.some((drop) => !Number.isInteger(drop.itemId) || drop.itemId === 0
    || !Number.isInteger(drop.count) || drop.count <= 0)
    || pending.consumeItems.some((item) => !Number.isInteger(item.itemId) || item.itemId <= 0
      || !Number.isInteger(item.count) || item.count <= 0)) {
    return { ok: false, reason: 'invalid-chest-reward', state };
  }
  const nextRun = {
    ...run,
    pendingChestDrops: { ...run.pendingChestDrops, [String(targetId)]: pending },
  };
  const nextState = { ...state, activeRun: nextRun };
  return { ok: true, state: nextState, drops: pending.drops, consumeItems: pending.consumeItems };
}

function claimReleaseCampaignChest(gameState, campaignId, mapId, nodeId) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  const targetId = Math.floor(Number(nodeId));
  if (!run || run.status !== 'active' || run.mapId !== Number(mapId)) {
    return { ok: false, reason: 'no-active-run', state };
  }
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return { ok: false, reason: 'invalid-chest', state };
  }
  if (run.claimedChestNodeIds.includes(targetId)) {
    return { ok: false, reason: 'already-claimed', state };
  }
  const pending = run.pendingChestDrops[String(targetId)];
  if (!pending) return { ok: false, reason: 'chest-not-opened', state };
  const pendingChestDrops = { ...run.pendingChestDrops };
  delete pendingChestDrops[String(targetId)];
  const nextRun = {
    ...run,
    pendingChestDrops,
    claimedChestNodeIds: [...run.claimedChestNodeIds, targetId],
  };
  const nextState = { ...state, activeRun: nextRun };
  return { ok: true, state: nextState, drops: pending.drops, consumeItems: pending.consumeItems };
}

function releaseCampaignUnlockedNodeState(node) {
  // This is called only for nodes newly unlocked by campaign progression.
  // State 16 renders the shipped 2336 portal in its dormant state2 animation;
  // EXIST (1) selects the active state1 portal animation.
  void node;
  return 1;
}

function startReleaseCampaignRun(gameState, {
  campaign, map, maps, grade, stamina, staminaCost = RELEASE_CAMPAIGN_STAMINA_COST,
  runId, now = Date.now(), previousCampaignCleared = false,
} = {}) {
  const campaignId = Number(campaign && campaign.CampaignId) || 0;
  const mapRows = (Array.isArray(maps) && maps.length ? maps : [map])
    .filter((row) => Number(row && row.Id) > 0)
    .sort((a, b) => Number(a.Id) - Number(b.Id));
  const mapIds = [...new Set(mapRows.map((row) => Number(row.Id)))];
  const mapId = mapIds[0] || 0;
  const state = readRun(gameState, campaignId);
  if (!campaignId || !mapId || mapRows.some((row) => Number(row.CampaignId) !== campaignId)) {
    return { ok: false, reason: 'campaign-map-data-missing', state };
  }
  if (!previousCampaignCleared) return { ok: false, reason: 'previous-campaign-incomplete', state };
  if (Number(grade) < Number(campaign.MinLevel || map.MinLevel || 1)) {
    return { ok: false, reason: 'level-too-low', state };
  }
  const entryStaminaCost = Number.isSafeInteger(Number(staminaCost)) && Number(staminaCost) >= 0
    ? Number(staminaCost) : RELEASE_CAMPAIGN_STAMINA_COST;
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < entryStaminaCost) {
    return { ok: false, reason: 'not-enough-stamina', state };
  }
  const attempt = state.attempts + 1;
  const nextState = {
    ...state,
    activeRun: {
      runId: String(runId || `campaign-${campaignId}-${attempt}-${now}`),
      attempt,
      status: 'active',
      mapId,
      mapIds,
      mapIndex: 0,
      clearedNodeIds: [],
      consumedPortalNodeIds: [],
      enteredAt: Math.max(0, Number(now) || 0),
    },
  };
  return {
    ok: true,
    staminaAfter: available - entryStaminaCost,
    state: { ...nextState, attempts: attempt },
  };
}

function abandonReleaseCampaignRun(gameState, campaignId) {
  const state = readRun(gameState, campaignId);
  if (!state.activeRun || state.activeRun.status !== 'active') return state;
  return { ...state, activeRun: { ...state.activeRun, status: 'abandoned' } };
}

function consumeReleaseCampaignPortal(gameState, campaignId, portalNodeId) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  const nodeId = Math.floor(Number(portalNodeId));
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!Number.isInteger(nodeId) || nodeId <= 0) {
    return { ok: false, reason: 'invalid-portal', state };
  }
  if (run.consumedPortalNodeIds.includes(nodeId)) {
    return { ok: false, reason: 'portal-already-used', state };
  }
  const nextRun = {
    ...run,
    consumedPortalNodeIds: [...run.consumedPortalNodeIds, nodeId],
  };
  return {
    ok: true,
    state: { ...state, activeRun: nextRun },
    gameState: writeRun(gameState, campaignId, { ...state, activeRun: nextRun }),
  };
}

function sealReleaseCampaignPortalPair(gameState, campaignId, outboundPortalNodeId,
  arrivalPortalNodeId, options = {}) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  const outboundId = Math.floor(Number(outboundPortalNodeId));
  const arrivalId = Math.floor(Number(arrivalPortalNodeId));
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!Number.isInteger(outboundId) || outboundId <= 0
    || !Number.isInteger(arrivalId) || arrivalId <= 0 || outboundId === arrivalId) {
    return { ok: false, reason: 'invalid-portal-pair', state };
  }
  if (run.consumedPortalNodeIds.includes(outboundId) && !options.allowAlreadyUsedSource) {
    return { ok: false, reason: 'portal-already-used', state };
  }

  const consumedPortalNodeIds = [...new Set([
    ...run.consumedPortalNodeIds,
    outboundId,
    arrivalId,
  ])];
  const newlyConsumedNodeIds = consumedPortalNodeIds.filter((id) => (
    !run.consumedPortalNodeIds.includes(id)
  ));
  const nextState = {
    ...state,
    activeRun: { ...run, consumedPortalNodeIds },
  };
  return {
    ok: true,
    state: nextState,
    gameState: newlyConsumedNodeIds.length
      ? writeRun(gameState, campaignId, nextState)
      : gameState,
    newlyConsumedNodeIds,
  };
}

function nextReleaseCampaignTarget(gameState, campaignId, nodes) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return null;
  if (isHallOfHeroesCampaign(campaignId)) {
    // The next fight SUGGESTED is the nearest uncleared encounter on
    // the road from the entry — the route order, not the node's class.
    // It is only a hint now (Diego's decision, 2026-12-30): fights are
    // no longer gated on it, so the player may ignore the suggestion
    // and walk straight to the last encounter instead. See
    // hallOfHeroesCombatNodeOrder.
    const order = hallOfHeroesCombatNodeOrder(run, nodes, run.mapId);
    const cleared = new Set(run.clearedNodeIds);
    const nextCombat = order.find((node) => !cleared.has(Number(node.Id)));
    if (nextCombat) return Number(nextCombat.Id);
    if (run.mapIndex < run.mapIds.length - 1) {
      const portal = releaseCampaignExitPortal(nodes, run.mapId, run.mapIds[run.mapIndex + 1]);
      return portal ? Number(portal.Id) : null;
    }
    return null;
  }
  const cleared = new Set(run.clearedNodeIds);
  const route = releaseCampaignRoute(nodes, run.mapId);
  const target = route.find((node) => !cleared.has(Number(node.Id)));
  if (target) return Number(target.Id);
  if (run.mapIndex < run.mapIds.length - 1) {
    const portal = releaseCampaignExitPortal(nodes, run.mapId, run.mapIds[run.mapIndex + 1]);
    return portal ? Number(portal.Id) : null;
  }
  return null;
}

function canFightReleaseCampaignNode(gameState, campaignId, node, nodes) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  const commonChecks = Boolean(run && run.status === 'active' && isReleaseCampaignCombatNode(node)
    && Number(node.CampaignId) === run.mapId
    && visibleReleaseCampaignNodeIds(gameState, campaignId, nodes).includes(Number(node.Id))
    && !run.clearedNodeIds.includes(Number(node.Id)));
  if (!commonChecks) return false;
  if (Number(campaignId) === SYLPH_ATOLL_CAMPAIGN_ID) return true;
  if (isHallOfHeroesCampaign(campaignId)) {
    const optionalEncounterNodeIds = hallOfHeroesOptionalEncounterNodeIds(nodes, run.mapId);
    if (optionalEncounterNodeIds.has(Number(node.Id))) return true;
    // Diego's decision (2026-12-30): no road-order gate. Any visible,
    // uncleared Hall combat encounter is directly fightable — the player
    // may walk straight to the last encounter (the Cylon, the Chaotic
    // Gate) and finish without killing the ones before it. The road
    // order survives only as the next-target hint
    // (nextReleaseCampaignTarget) and as the definition of "the last
    // encounter" for finishing (completeReleaseCampaignNode).
    return isHallOfHeroesCombatNode(node);
  }
  if (Number(campaignId) === INFERNAL_FOREST_CAMPAIGN_ID) {
    // Diego's decision (2026-12-30): the Infernal Forest follows the
    // same no-gate rule as the Hall of Heroes — any encounter on the
    // road is directly fightable, so the player may walk straight to
    // the Cylon or the Chaotic Gate and finish without killing the
    // ones before it. Scoped to the road's encounters: the Haunted
    // Cemetery tombstone (234109, MasterType 61, CNTombStoneAi) is side
    // content, not a road encounter, and stays as it is.
    return releaseCampaignRoute(nodes, run.mapId)
      .some((entry) => Number(entry.Id) === Number(node.Id));
  }
  if (isTempleDakanOptionalBoss(campaignId, node)) return true;
  return Number(nextReleaseCampaignTarget(gameState, campaignId, nodes)) === Number(node.Id);
}

function transitionReleaseCampaignMap(gameState, campaignId, portalNode, nodes) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (run.mapIndex >= run.mapIds.length - 1) return { ok: false, reason: 'last-map', state };
  const portal = releaseCampaignExitPortal(nodes, run.mapId, run.mapIds[run.mapIndex + 1]);
  if (SYLPH_ATOLL_MAP_IDS.has(Number(run.mapId))) {
    if (!portal || Number(portal.Id) !== Number(portalNode && portalNode.Id)) {
      return { ok: false, reason: 'invalid-exit-portal', state };
    }
    const mapIndex = run.mapIndex + 1;
    const nextRun = { ...run, mapIndex, mapId: run.mapIds[mapIndex] };
    const nextState = { ...state, activeRun: nextRun };
    return {
      ok: true,
      state: nextState,
      gameState: writeRun(gameState, campaignId, nextState),
    };
  }
  const remaining = GUARD_WAR_MAP_IDS.has(Number(run.mapId))
    ? !guardWarFloorCleared(run, nodes)
    : isHallOfHeroesCampaign(campaignId)
    ? !hallOfHeroesCombatNodesCleared(run, nodes, run.mapId)
    : releaseCampaignRoute(nodes, run.mapId)
      .some((node) => !run.clearedNodeIds.includes(Number(node.Id)));
  if (!portal || Number(portal.Id) !== Number(portalNode && portalNode.Id) || remaining) {
    return { ok: false, reason: remaining ? 'map-route-incomplete' : 'invalid-exit-portal', state };
  }
  const mapIndex = run.mapIndex + 1;
  const nextRun = { ...run, mapIndex, mapId: run.mapIds[mapIndex] };
  const nextState = { ...state, activeRun: nextRun };
  return {
    ok: true,
    state: nextState,
    gameState: writeRun(gameState, campaignId, nextState),
  };
}

function completeReleaseCampaignNode(gameState, campaignId, node, nodes, options = {}) {
  const state = readRun(gameState, campaignId);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!canFightReleaseCampaignNode(gameState, campaignId, node, nodes)) {
    return { ok: false, reason: 'invalid-node', state };
  }
  const visibleBefore = new Set(visibleReleaseCampaignNodeIds(gameState, campaignId, nodes));
  const clearedNodeIds = [...run.clearedNodeIds, Number(node.Id)];
  const routeComplete = isHallOfHeroesCampaign(campaignId)
    ? hallOfHeroesCombatNodesCleared(run, nodes, run.mapId, clearedNodeIds)
      // ...or the last encounter on the road was just cleared, even with
      // earlier encounters skipped (Diego's decision, 2026-12-30). Only
      // the cleared nodes pay XP/items — the skipped ones pay nothing
      // (the rewards are computed from clearedNodeIds downstream).
      || hallOfHeroesLastRoadNodeCleared(run, nodes, run.mapId, clearedNodeIds)
    : releaseCampaignRoute(nodes, run.mapId).length > 0
      && (releaseCampaignRoute(nodes, run.mapId)
        .every((row) => clearedNodeIds.includes(Number(row.Id)))
        // Diego's decision (2026-12-30): the Infernal Forest (9213)
        // follows the Hall no-gate rule — clearing the last encounter
        // on the route finishes it even with earlier encounters
        // skipped. Only the cleared nodes pay XP/items (the rewards
        // are computed from clearedNodeIds downstream).
        || (Number(campaignId) === INFERNAL_FOREST_CAMPAIGN_ID
          && releaseCampaignLastRouteNodeCleared(nodes, run.mapId, clearedNodeIds)));
  const terminalMasterTypes = Array.isArray(options.terminalMasterTypes)
    ? options.terminalMasterTypes.map(Number).filter(Number.isInteger)
    // Default: a run completes on the final map when the whole route is
    // cleared and the last node is a boss (MT 41 or MT 42). The old
    // [41]-only default could never complete campaigns whose route ends
    // on an MT 42 boss — Tara Temple (5902: final node 235304 "Árbitro
    // Escuro", MT 42; its MT 41 node 235305 is a non-combat exit) and
    // Demon Dragon Lair (4201: no MT 41 node at all). That made quest
    // 971 ("Complete o Templo de Terra", the 1st Class Change) impossible
    // even after clearing Tara. Guard War floors keep their [42] only.
    : GUARD_WAR_MAP_IDS.has(Number(run.mapId)) ? [42] : [41, 42];
  const campaignComplete = routeComplete
    && run.mapIndex >= run.mapIds.length - 1
    && terminalMasterTypes.includes(Number(node.MasterType));
  const nextState = {
    ...state,
    completed: state.completed || campaignComplete,
    activeRun: { ...run, clearedNodeIds, status: campaignComplete ? 'completed' : 'active' },
  };
  const nextGameState = writeRun(gameState, campaignId, nextState);
  const visibleAfter = visibleReleaseCampaignNodeIds(nextGameState, campaignId, nodes);
  return {
    ok: true,
    campaignComplete,
    unlockedNodeIds: visibleAfter.filter((id) => !visibleBefore.has(id)),
    state: nextState,
    gameState: nextGameState,
  };
}

module.exports = {
  RELEASE_CAMPAIGN_STAMINA_COST,
  isTempleDakanOptionalBoss,
  readRun,
  writeRun,
  isReleaseCampaignCombatNode,
  isHallOfHeroesSmallMob,
  isHallOfHeroesOptionalEncounterNode,
  isHallOfHeroesFinalBossNode,
  isHallOfHeroesBossNode,
  hallOfHeroesCombatNodeOrder,
  isReleaseCampaignFloorSequence,
  releaseCampaignRoute,
  releaseCampaignEntryNode,
  releaseCampaignExitPortal,
  visibleReleaseCampaignNodeIds,
  releaseCampaignNodesForAccount,
  prepareReleaseCampaignChest,
  claimReleaseCampaignChest,
  releaseCampaignUnlockedNodeState,
  startReleaseCampaignRun,
  abandonReleaseCampaignRun,
  consumeReleaseCampaignPortal,
  sealReleaseCampaignPortalPair,
  nextReleaseCampaignTarget,
  transitionReleaseCampaignMap,
  canFightReleaseCampaignNode,
  completeReleaseCampaignNode,
};
