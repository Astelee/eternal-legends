'use strict';

const {
  readRun,
  writeRun,
  isReleaseCampaignCombatNode,
  isHallOfHeroesBossNode,
  isHallOfHeroesSmallMob,
  isHallOfHeroesOptionalEncounterNode,
  isReleaseCampaignFloorSequence,
  releaseCampaignRoute,
  startReleaseCampaignRun,
  nextReleaseCampaignTarget,
  completeReleaseCampaignNode,
  transitionReleaseCampaignMap,
} = require('./release-campaign');
const { isHallOfHeroesCampaign } = require('./multiplayer-campaign-attempts');
const {
  isSpireDungeon,
  startSpireDungeonRun,
  completeSpireDungeonBattle,
  spireDungeonRoute,
} = require('./spire-dungeon');
const {
  selectCampaignBattleDrops,
  selectCampaignCompletionDrops,
  splitCampaignBattleDrops,
  campaignBattleClientVisibleDrops,
} = require('./campaign-drops');
const {
  selectHallOfHeroesBattleDrops,
  selectHallOfHeroesChestDrops,
} = require('./hall-of-heroes-drops');
const { isLabyrinthCampaign, selectLabyrinthBattleDrops } = require('./labyrinth-drops');

const ROOM_CAMPAIGN_BLITZ_CODE = 8600;
const MULTIPLAYER_BLITZ_READY_STATE = 1;
const MULTIPLAYER_BLITZ_DEFAULT_STATE = 2;

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function normalizeRoomBlitzMember(player) {
  if (!player || typeof player !== 'object') return null;
  const userId = int(player.playerId ?? player.userId);
  if (!userId) return null;
  return {
    userId,
    readyState: Number.isInteger(Number(player.playerState))
      ? int(player.playerState) : MULTIPLAYER_BLITZ_DEFAULT_STATE,
    isNoGet: Boolean(player.isNoGet),
  };
}

function roomBlitzMembers(room) {
  const players = Array.isArray(room && room.roomPlayer) ? room.roomPlayer : [];
  const members = [];
  const seen = new Set();
  for (const player of players) {
    const member = normalizeRoomBlitzMember(player);
    if (!member || seen.has(member.userId)) continue;
    seen.add(member.userId);
    members.push(member);
  }
  const ownerUserId = int(room && room.ownerUserId);
  if (ownerUserId && !seen.has(ownerUserId)) {
    members.unshift({
      userId: ownerUserId,
      readyState: MULTIPLAYER_BLITZ_DEFAULT_STATE,
      isNoGet: !Boolean(room && room.rewardAttemptSelected),
    });
  }
  return members;
}

function canBlitzRoom(room, requesterUserId) {
  if (!room) return { ok: false, reason: 'no-room', members: [] };
  const requester = int(requesterUserId);
  const members = roomBlitzMembers(room);
  if (!requester || !members.some((member) => member.userId === requester)) {
    return { ok: false, reason: 'not-a-member', members };
  }
  const blocking = members.filter((member) => member.userId !== requester
    && member.readyState !== MULTIPLAYER_BLITZ_READY_STATE);
  if (blocking.length) {
    return {
      ok: false,
      reason: 'member-not-ready',
      members,
      blockingUserIds: blocking.map((member) => member.userId),
    };
  }
  return { ok: true, members };
}

/**
 * Simulate a complete release-backed run using the same progression engine as
 * ordinary dungeon battles. This is deliberately a pure state transformation:
 * callers can validate every party member before persisting any settlement.
 */
function planMultiplayerBlitzRun({
  gameState = {},
  context,
  grade,
  stamina,
  staminaCost,
  previousCampaignCleared = false,
  runId,
  now = Date.now(),
  terminalMasterTypes,
} = {}) {
  const campaignId = int(context && context.campaignId);
  const nodes = Array.isArray(context && context.nodes) ? context.nodes : [];
  const maps = Array.isArray(context && context.maps) && context.maps.length
    ? context.maps : (context && context.map ? [context.map] : []);
  if (!campaignId || !context || !context.campaign || !maps.length || !nodes.length) {
    return { ok: false, reason: 'campaign-data-missing' };
  }
  if (isSpireDungeon(campaignId)) {
    const startedSpire = startSpireDungeonRun(gameState, {
      dungeonId: campaignId,
      map: context.map || maps[0],
      grade,
      runId,
      now,
    });
    if (!startedSpire.ok) return startedSpire;
    const completedSpire = completeSpireDungeonBattle(
      startedSpire.gameState, nodes, campaignId,
    );
    if (!completedSpire.ok) return completedSpire;
    const run = completedSpire.state && completedSpire.state.activeRun;
    return {
      ok: true,
      campaignId,
      campaignType: 'spire-dungeon',
      gameState: completedSpire.gameState,
      clearedNodeIds: completedSpire.spireClearedNodeIds,
      staminaAfter: Math.max(0, int(stamina)),
      attempt: Number(run && run.attempt) || 0,
      run,
    };
  }

  const started = startReleaseCampaignRun(gameState, {
    campaign: context.campaign,
    map: context.map || maps[0],
    maps,
    grade,
    stamina,
    staminaCost,
    runId,
    now,
    previousCampaignCleared,
  });
  if (!started.ok) return started;

  let nextGameState = writeRun(gameState, campaignId, started.state);
  const clearedNodeIds = [];
  const maxSteps = Math.max(16, nodes.length * 3 + maps.length * 4);
  for (let step = 0; step < maxSteps; step += 1) {
    const state = readRun(nextGameState, campaignId);
    const run = state && state.activeRun;
    if (state && state.completed && run && run.status === 'completed') {
      return {
        ok: true,
        campaignId,
        campaignType: 'release-campaign',
        gameState: nextGameState,
        clearedNodeIds,
        staminaAfter: started.staminaAfter,
        attempt: Number(run.attempt) || 0,
        run,
      };
    }
    if (!run || run.status !== 'active') {
      return { ok: false, reason: 'run-ended-before-completion' };
    }

    const targetId = Number(nextReleaseCampaignTarget(nextGameState, campaignId, nodes)) || 0;
    if (!targetId) return { ok: false, reason: 'route-incomplete' };
    const target = nodes.find((node) => Number(node.Id) === targetId);
    if (!target) return { ok: false, reason: 'route-target-missing', targetId };

    if (isReleaseCampaignCombatNode(target)) {
      const isGuardWar = [5911, 5921, 5931].includes(campaignId);
      const useBossTerminalTypes = !isGuardWar && (
        Array.isArray(terminalMasterTypes)
        || isHallOfHeroesCampaign(campaignId)
        || isReleaseCampaignFloorSequence(nodes, run.mapId)
      );
      const completionOptions = Array.isArray(terminalMasterTypes)
        ? { terminalMasterTypes }
        // MasterType 66 is a boss like 41/42 (the Elemental Forest
        // Cylon): a route that ends on it completes the campaign too.
        : useBossTerminalTypes ? { terminalMasterTypes: [41, 42, 66] } : {};
      const completion = completeReleaseCampaignNode(
        nextGameState, campaignId, target, nodes, completionOptions,
      );
      if (!completion.ok) {
        return { ok: false, reason: 'node-completion-rejected', nodeId: targetId };
      }
      nextGameState = completion.gameState;
      clearedNodeIds.push(targetId);
      continue;
    }

    // The release engine returns an exit portal only after the current map's
    // required combat route has been cleared. Never auto-open optional chests.
    const transition = transitionReleaseCampaignMap(
      nextGameState, campaignId, target, nodes,
    );
    if (!transition.ok) {
      return {
        ok: false,
        reason: 'map-transition-rejected',
        nodeId: targetId,
        detail: transition.reason,
      };
    }
    nextGameState = transition.gameState;
  }

  return { ok: false, reason: 'route-step-limit' };
}

function multiplayerBlitzClearedNodeIds({ campaignId, nodes, mapId, mapIds } = {}) {
  const allNodes = Array.isArray(nodes) ? nodes : [];
  if (isSpireDungeon(campaignId)) {
    return spireDungeonRoute(allNodes, campaignId).map((node) => int(node.Id)).filter((id) => id > 0);
  }
  const ids = Array.isArray(mapIds) && mapIds.length
    ? mapIds.map((id) => int(id)).filter((id) => id > 0)
    : [int(mapId)].filter((id) => id > 0);
  const cleared = [];
  for (const id of ids) {
    const rows = allNodes.filter((node) => Number(node && node.CampaignId) === id);
    const route = isHallOfHeroesCampaign(campaignId)
      ? rows.filter((node) => (isHallOfHeroesSmallMob(node) || isHallOfHeroesBossNode(node))
        && !isHallOfHeroesOptionalEncounterNode(node)
        && Number(node.NodeState) !== 8)
      : releaseCampaignRoute(rows, id).filter((node) => isReleaseCampaignCombatNode(node));
    cleared.push(...route.map((node) => int(node.Id)).filter((nodeId) => nodeId > 0));
  }
  return [...new Set(cleared)];
}

/**
 * Roll only the same ordinary battle drops a real clear would produce.
 * Completion drops are limited to Origin Sanctuary, matching the normal
 * battle-result path. Optional chests are not opened or charged by Blitz.
 */
function rollMultiplayerBlitzDrops({
  campaignId,
  context,
  clearedNodeIds,
  dropConditions,
  dropItems,
  itemTemplates,
  originSanctuaryCompleted = false,
  random = Math.random,
} = {}) {
  const id = int(campaignId);
  if (isSpireDungeon(id)) return { items: [], gold: 0 };
  const nodes = Array.isArray(context && context.nodes) ? context.nodes : [];
  const rolled = [];
  for (const nodeId of [...new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : [])
    .map((value) => int(value)).filter((value) => value > 0))]) {
    const node = nodes.find((row) => Number(row.Id) === nodeId);
    if (!node) continue;
    let nodeDrops;
    if (isHallOfHeroesCampaign(id)) {
      nodeDrops = selectHallOfHeroesBattleDrops(
        nodeId, dropConditions, dropItems, itemTemplates, random,
      );
      if (!campaignBattleClientVisibleDrops(nodeDrops, itemTemplates).length) {
        nodeDrops = selectHallOfHeroesChestDrops(
          context, node, Number(node.CampaignId), {
            dropConditions, dropItems, itemTemplates, random,
          },
        );
      }
    } else if (isLabyrinthCampaign(id)) {
      nodeDrops = selectLabyrinthBattleDrops(id, nodeId, dropConditions, dropItems, random);
    } else {
      nodeDrops = selectCampaignBattleDrops(nodeId, dropConditions, dropItems, random);
    }
    rolled.push(...campaignBattleClientVisibleDrops(nodeDrops, itemTemplates));
    // Gold is a non-visible special drop and must be retained for the split.
    for (const drop of Array.isArray(nodeDrops) ? nodeDrops : []) {
      if (Number(drop && drop.itemId) === -100) rolled.push(drop);
    }
  }

  if (originSanctuaryCompleted) {
    const completionDrops = selectCampaignCompletionDrops(
      id, dropConditions, dropItems, random,
    );
    for (const drop of Array.isArray(completionDrops) ? completionDrops : []) {
      if (Number(drop && drop.itemId) === -100) rolled.push(drop);
      else if (campaignBattleClientVisibleDrops([drop], itemTemplates).length) rolled.push(drop);
    }
  }

  const { items, gold } = splitCampaignBattleDrops(rolled);
  const combined = new Map();
  for (const drop of items) {
    const templateId = int(drop && drop.itemId);
    const count = Math.max(0, int(drop && drop.count));
    if (!templateId || !count) continue;
    const key = `${templateId}:${drop.isBind ? 1 : 0}`;
    const existing = combined.get(key);
    if (existing) existing.count += count;
    else combined.set(key, { templateId, count, isBind: Boolean(drop.isBind) });
  }
  return { items: [...combined.values()], gold: Math.max(0, int(gold)) };
}

module.exports = {
  ROOM_CAMPAIGN_BLITZ_CODE,
  MULTIPLAYER_BLITZ_READY_STATE,
  MULTIPLAYER_BLITZ_DEFAULT_STATE,
  roomBlitzMembers,
  canBlitzRoom,
  planMultiplayerBlitzRun,
  multiplayerBlitzClearedNodeIds,
  rollMultiplayerBlitzDrops,
};
