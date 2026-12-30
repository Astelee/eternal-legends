'use strict';

// Physical / magical damage immunity (P10 finding 1).
//
// The immunity buffers carry ValuePercent -100 on AttackType 69
// (physical) or 70 (magical): skill 65999 / buffer 65999 (physical),
// skill 66000 / buffer 66000 (magical), and the Will-boss variants
// 2801448 (physical) / 2801458 (magical). The battle executor dropped
// them because battlePassiveSkillEffects only accepted a fixed set of
// attack types — so a target with Physical Immunity still took full
// physical damage. Once 69/70 are seeded as statuses, this module is
// the combat-side check used by tutorialBattleAttack: a hit of the
// matching type deals 0 damage.
//
// Immunity is total in the data (ValuePercent -100 on every immunity
// buffer). A partial value is NOT immunity — that is a plain damage
// reduction, which the AT15 percent path already handles. So the check
// sums the live valuePercent for the type and only grants immunity at
// -100 or below.

const PHYSICAL_IMMUNITY_ATTACK_TYPE = 69;
const MAGICAL_IMMUNITY_ATTACK_TYPE = 70;
const IMMUNITY_VALUE_PERCENT = -100;

function isLiveImmunityStatus(status, round) {
  return Number(status.expiresRound) >= round
    && (status.remainingUses == null || Number(status.remainingUses) > 0)
    && (status.remainingTurns == null || Number(status.remainingTurns) > 0)
    && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0);
}

// True when the target takes no damage of the hit's type: the live
// immunity statuses for that type sum to -100% or less. `isMagicHit`
// uses the same determination as the damage loop (sylph magic skill or
// magicAttack > attack).
function targetHasDamageImmunity(battle, targetLivingId, isMagicHit) {
  if (!battle || Number(targetLivingId) <= 0) return false;
  const round = Math.max(0, Number(battle.round) || 0);
  const attackType = isMagicHit ? MAGICAL_IMMUNITY_ATTACK_TYPE : PHYSICAL_IMMUNITY_ATTACK_TYPE;
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  let total = 0;
  for (const status of statuses) {
    if (Number(status.targetId) !== Number(targetLivingId)
      || Number(status.attackType) !== attackType
      || !isLiveImmunityStatus(status, round)) continue;
    total += Number(status.valuePercent) || 0;
  }
  return total <= IMMUNITY_VALUE_PERCENT;
}

// Single-target rerouting (Cylon Twins, Diego's report 2026-12-30).
//
// UseSkillMsg carries no target field — the client cannot tell the
// server which twin it tapped — so a player-side single-target attack
// always struck the first living enemy (battle.enemyHp.findIndex).
// On the twins that made the fight unwinnable in practice: a physical
// attacker kept hitting the Physical Immune twin for 0 while the Magic
// Immune twin stood untouched behind it (and vice versa for a magical
// attacker), because the first living twin is exactly the one immune
// to that attack's type.
//
// When the picked target is immune to this attack's type and another
// living enemy is not immune to it, route the hit to the nearest such
// enemy (first in enemyHp order). When every living enemy is immune,
// or the picked target is not immune, the targets come back unchanged
// — immunity still shows 0, and fights without immunities (the
// overwhelming majority) behave exactly as before. Multi-target
// skills never reach this helper: the caller only applies it when the
// skill picked exactly one enemy target. Enemy attacks are never
// rerouted (their targets are the hero's side, where this does not
// apply).
function rerouteImmuneSingleTarget(battle, targets, isMagicHit) {
  if (!battle || !Array.isArray(targets) || targets.length !== 1) return targets;
  const picked = targets[0];
  if (!picked || !picked.isEnemy) return targets;
  const pickedLivingId = Number(picked.livingId) || 0;
  if (!targetHasDamageImmunity(battle, pickedLivingId, isMagicHit)) return targets;
  const enemyHp = Array.isArray(battle.enemyHp) ? battle.enemyHp : [];
  const enemyLivingIds = Array.isArray(battle.enemyLivingIds) ? battle.enemyLivingIds : [];
  for (let index = 0; index < enemyHp.length; index += 1) {
    if (Number(enemyHp[index]) <= 0) continue;
    const livingId = Number(enemyLivingIds[index]) || 0;
    if (!livingId || livingId === pickedLivingId) continue;
    if (targetHasDamageImmunity(battle, livingId, isMagicHit)) continue;
    return [{ ...picked, livingId, index }];
  }
  return targets;
}

module.exports = {
  PHYSICAL_IMMUNITY_ATTACK_TYPE,
  MAGICAL_IMMUNITY_ATTACK_TYPE,
  IMMUNITY_VALUE_PERCENT,
  targetHasDamageImmunity,
  rerouteImmuneSingleTarget,
};
