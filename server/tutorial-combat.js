'use strict';

const MAX_TUTORIAL_RAGE = 100;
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

// Critical hits for campaign battles.
//
// The battle engine used to deal fully deterministic damage: the attacker's
// ForceHit (crit) and the defender's Tenacity (crit resistance) were
// computed and sent to the client but never read by the damage formula, so
// no attack could ever crit. These helpers roll a crit from ForceHit vs
// Tenacity. The client renders a crit from the damage's `extraData` low
// bit (its "havoc" flag: red-screen flash + crit-styled number + stronger
// shake), so the roll result is carried as `isCrit` on the damage result
// and encoded as `extraData: 1` on the wire.
//
// Chance: base 5%, +1% per 150 net ForceHit (attacker ForceHit minus
// defender Tenacity — the net can be negative, pulling the chance below
// the base down to the 2% floor), capped at 35%, floored at 2%. A maxed
// hero (a few thousand ForceHit vs ~0 Tenacity on pawn enemies) crits
// roughly 1 in 4-5 hits; a pawn enemy (median ForceHit 722) against a
// high-Tenacity hero sits near the base rate.
const BATTLE_CRIT_BASE_CHANCE = 0.05;
const BATTLE_CRIT_MIN_CHANCE = 0.02;
const BATTLE_CRIT_MAX_CHANCE = 0.35;
const BATTLE_CRIT_CHANCE_PER_NET_FORCE_HIT = 1 / 15000;

function tutorialBattleCritChance(attackerForceHit, defenderTenacity) {
  // WARTUNE_BATTLE_CRIT_CHANCE overrides the chance outright (0..1) when
  // set, so the rate can be tuned without a code change and forced to 0 or
  // 1 in tests to prove the crit flag reaches the client.
  const override = Number(process.env.WARTUNE_BATTLE_CRIT_CHANCE);
  if (Number.isFinite(override) && override >= 0 && override <= 1) return override;
  // The net can be negative: a defender whose Tenacity exceeds the
  // attacker's ForceHit pulls the chance below the base 5%, down to the
  // 2% floor — Tenacity is a real reducer, not just a nullifier.
  const net = (Number(attackerForceHit) || 0) - (Number(defenderTenacity) || 0);
  return Math.min(
    BATTLE_CRIT_MAX_CHANCE,
    Math.max(BATTLE_CRIT_MIN_CHANCE,
      BATTLE_CRIT_BASE_CHANCE + net * BATTLE_CRIT_CHANCE_PER_NET_FORCE_HIT),
  );
}

function tutorialBattleCritMultiplier() {
  const raw = process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER;
  if (raw === undefined || raw === '') return 1.5;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 1.5;
}

function rollTutorialBattleCrit(attackerForceHit, defenderTenacity, randomFn = Math.random) {
  const chance = tutorialBattleCritChance(attackerForceHit, defenderTenacity);
  const roll = typeof randomFn === 'function' ? Number(randomFn()) : Math.random();
  return { isCrit: Number.isFinite(roll) && roll < chance, chance };
}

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
function persistedHeroRage(gameState) {
  return Math.max(0, Math.min(MAX_TUTORIAL_RAGE, Math.floor(Number(gameState && gameState.heroRage) || 0)));
}

// Starting rage for a new battle: the fashion-granted initial rage, or the
// rage carried over from the previous battle, whichever is higher. A new
// character with no fashion starts at 0, so without the carry-over the bar
// resets to empty at the start of every fight.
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
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
};
