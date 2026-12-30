'use strict';

const MAX_TUTORIAL_RAGE = 100;
const { isLabyrinthCampaign } = require('./labyrinth-drops');
// The bundled battle protocol identifies the single playable hero by its
// battle-local hero ID. This is independent of the SQLite account/user ID.
const LOCAL_BATTLE_PLAYER_HERO_ID = 1;

function isLocalBattlePlayerHeroOrder(battle, request) {
  const expectedHeroId = Number(battle && battle.playerHeroId)
    || LOCAL_BATTLE_PLAYER_HERO_ID;
  return Number(request && request.heroId) === expectedHeroId;
}

function updateTutorialRage(currentValue, skill, maxValue = MAX_TUTORIAL_RAGE) {
  const max = Math.max(0, Math.floor(Number(maxValue) || 0));
  const current = Math.min(max, Math.max(0, Math.floor(Number(currentValue) || 0)));
  const cost = Number(skill && skill.Cost) || 0;
  const description = String(skill && (skill.Description_en || skill.Description) || '');
  const actionBonus = /gains an additional 2 Rage when taking action/i.test(description) ? 2 : 0;
  const desired = current + cost + actionBonus;
  const rage = Math.min(max, Math.max(0, desired));
  return {
    rage,
    spAdded: rage - current,
    cost,
    actionBonus,
    canUse: cost >= 0 || current >= Math.abs(cost),
  };
}

// Critical hits, blocks, resistances and penetrations live in the central
// core (server/combat-mechanics.js) — one implementation shared by every
// combat path. The crit helpers are re-exported here so existing imports
// keep working.
//
// The old crit pity timer (resolveTutorialBattleCrit / heroCritDrought,
// commit 16008c4) is REMOVED: it was an artificial guarantee added by us
// after four straight non-crit hero attacks, and no original data supports
// it — t_s_config has no pity row, the 4.2 client never references one,
// and the skill/buffer tables describe only attribute-based modifiers.
// Crit now depends only on the attacker's ForceHit, the defender's
// CriticalResistance and skill modifiers, exactly as the core computes.
const {
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
} = require('./combat-mechanics');

function queueTutorialHeroSkill(battle, requestedSkillId) {
  const skillId = Math.floor(Number(requestedSkillId) || 0);
  if (!battle || skillId <= 0) return false;
  battle.queuedHeroSkillId = skillId;
  if (battle.awaitingBlessingSkillInput) battle.queuedBlessingSkillId = skillId;
  return true;
}

function takeQueuedTutorialHeroSkill(battle) {
  if (!battle) return 0;
  const skillId = Math.floor(Number(battle.queuedBlessingSkillId)
    || Number(battle.queuedHeroSkillId) || 0);
  battle.queuedHeroSkillId = 0;
  battle.queuedBlessingSkillId = 0;
  if (skillId && battle.awaitingBlessingSkillInput) battle.awaitingBlessingSkillInput = false;
  return skillId;
}

// Rage left over from the previous battle, persisted in gameState.heroRage.
// Clamped to [0, MAX_TUTORIAL_RAGE]; a missing or corrupt value reads as 0.
// It is only written back by battles where rage accumulates (see
// rageAccumulatesInBattle below); other battles clear it.
function persistedHeroRage(gameState) {
  return Math.max(0, Math.min(MAX_TUTORIAL_RAGE, Math.floor(Number(gameState && gameState.heroRage) || 0)));
}

// Starting rage for a battle where rage accumulates: the fashion-granted
// initial rage, or the rage carried over from the previous battle,
// whichever is higher. A new character with no fashion starts at 0.
// Battles where rage does NOT accumulate start at 0 instead (see
// rageAccumulatesInBattle) — they never call this helper.
function startingHeroRage(gameState, initialRage) {
  return Math.min(MAX_TUTORIAL_RAGE, Math.max(
    Math.floor(Number(initialRage) || 0),
    persistedHeroRage(gameState),
  ));
}

// Rage to persist when a battle ends (victory or defeat).
function clampHeroRage(value) {
  return Math.max(0, Math.min(MAX_TUTORIAL_RAGE, Math.floor(Number(value) || 0)));
}

// Rage (fury / Awakening energy) accumulation policy — Diego's rule
// (2026-12-30): rage starts at 0 in every battle and only accumulates
// (carries over between fights) in THREE places: the World Boss
// (campaignType 'world-boss'), the Battlefield (campaignType 'warfield')
// and the Labyrinth (a release campaign whose id is in
// LABYRINTH_CAMPAIGN_IDS: 8001 Forgotten Catacombs, 8101 Tormented
// Necropolis, 8301 Purgatory Crypt).
//
// The tutorial keeps carry-over too, even though it is not one of the
// three: its scripted fights bank rage in one fight to afford the area
// skill (30811 Chuva de Fogo, cost 16) on the first turn of the next —
// the phase-1 Bear's first tap and the Tauren's first turn — verified by
// the 26/26 tutorial playthrough. A new character enters the tutorial at
// 0 anyway (no fashion, no stored rage), so the carry-over only moves
// rage the player earned inside the tutorial itself; it never makes a
// maxed character start a fight with a full bar.
//
// Why the fashion bonus alone filled the bar: a maxed fashion grade
// (200) grants "Initial Rage +110", clamped to the 100 maximum — so Dex
// started every fight at 100 even with no carry-over at all. That is why
// the rule zeroes the starting rage outright instead of only dropping
// the carry-over: in a non-accumulating battle neither the fashion
// initial rage nor the stored rage applies.
const RAGE_ACCUMULATING_CAMPAIGN_TYPES = new Set(['world-boss', 'warfield', 'tutorial']);
function isRageAccumulatingCampaignType(campaignType) {
  return RAGE_ACCUMULATING_CAMPAIGN_TYPES.has(String(campaignType || ''));
}
function rageAccumulatesInBattle(campaignType, campaignId) {
  return isRageAccumulatingCampaignType(campaignType) || isLabyrinthCampaign(campaignId);
}

module.exports = {
  MAX_TUTORIAL_RAGE,
  LOCAL_BATTLE_PLAYER_HERO_ID,
  isLocalBattlePlayerHeroOrder,
  updateTutorialRage,
  queueTutorialHeroSkill,
  takeQueuedTutorialHeroSkill,
  persistedHeroRage,
  startingHeroRage,
  clampHeroRage,
  isRageAccumulatingCampaignType,
  rageAccumulatesInBattle,
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
};
