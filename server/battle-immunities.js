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

module.exports = {
  PHYSICAL_IMMUNITY_ATTACK_TYPE,
  MAGICAL_IMMUNITY_ATTACK_TYPE,
  IMMUNITY_VALUE_PERCENT,
  targetHasDamageImmunity,
};
