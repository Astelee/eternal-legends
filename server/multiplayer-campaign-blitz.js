'use strict';

const {
  selectHallOfHeroesBattleDrops,
} = require('./hall-of-heroes-drops');
const {
  selectCampaignBattleDrops,
  selectCampaignCompletionDrops,
  splitCampaignBattleDrops,
} = require('./campaign-drops');
const {
  isHallOfHeroesSmallMob,
  isHallOfHeroesBossNode,
  isHallOfHeroesOptionalEncounterNode,
  isReleaseCampaignCombatNode,
  releaseCampaignRoute,
} = require('./release-campaign');
const { isHallOfHeroesCampaign } = require('./multiplayer-campaign-attempts');

// C_ROOM_CAMPAIGN_BLITZ: instant-clear a multiplayer campaign room ("Modo
// Blitz"). Code 8600 is free on both sides: the server has no handler for it
// and the shipped 4.2.1.0 client bundle never references it.
const ROOM_CAMPAIGN_BLITZ_CODE = 8600;
// RoomReqMsg ready state 1 is "Pronto" (ready). State 0 is explicitly not
// ready and state 2 is the default in-room state (never marked ready).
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
    // isNoGet is the existing room reward opt-out: true means the player
    // unchecked "Recompensa Tentativa" and plays without gains. The Blitz
    // respects that choice instead of inventing a second no-gains toggle.
    isNoGet: Boolean(player.isNoGet),
  };
}

// The room roster is room.roomPlayer (owner + joined members). The owner is
// always a member even if a payload rebuild dropped them from the roster.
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

// Blitz gate: solo (only the requester in the room) is always allowed. With
// another player in the room, every other member must have clicked "Pronto"
// (readyState 1). The requester never needs to be ready themselves.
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

// The combat nodes a full clear of this dungeon fights. Hall of Heroes maps
// fight every small mob and boss on the floor (optional hole encounters and
// chests are side content, never part of the clear). Other release dungeons
// fight the combat nodes on their route.
function multiplayerBlitzClearedNodeIds({ campaignId, nodes, mapId }) {
  const rows = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number(node && node.CampaignId) === Number(mapId));
  if (isHallOfHeroesCampaign(campaignId)) {
    return rows
      .filter((node) => (isHallOfHeroesSmallMob(node) || isHallOfHeroesBossNode(node))
        && !isHallOfHeroesOptionalEncounterNode(node)
        && Number(node.NodeState) !== 8)
      .map((node) => int(node.Id))
      .filter((id) => id > 0);
  }
  return releaseCampaignRoute(rows, mapId)
    .filter((node) => isReleaseCampaignCombatNode(node))
    .map((node) => int(node.Id))
    .filter((id) => id > 0);
}

// Roll the rewards of one full clear: the per-node battle drops a fought run
// would grant, plus the campaign completion drops. This is the same drop
// source the live battle flow uses, so a Blitz pays exactly one clear's loot.
function rollMultiplayerBlitzDrops({
  campaignId, nodes, clearedNodeIds, dropConditions, dropItems, itemTemplates,
  random = Math.random,
} = {}) {
  const id = int(campaignId);
  const cleared = [...new Set((Array.isArray(clearedNodeIds) ? clearedNodeIds : [])
    .map((value) => int(value)).filter((value) => value > 0))];
  const rolled = [];
  for (const nodeId of cleared) {
    const drops = isHallOfHeroesCampaign(id)
      ? selectHallOfHeroesBattleDrops(nodeId, dropConditions, dropItems, itemTemplates, random)
      : selectCampaignBattleDrops(nodeId, dropConditions, dropItems, random);
    rolled.push(...drops);
  }
  rolled.push(...selectCampaignCompletionDrops(id, dropConditions, dropItems, random));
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
  multiplayerBlitzClearedNodeIds,
  rollMultiplayerBlitzDrops,
};
