'use strict';

function makeDamageRageStatus({
  templateId,
  sourceId,
  targetId,
  round,
  attackValue,
  validRounds,
  triggerCount,
}) {
  const value = Number(attackValue) || 0;
  const rounds = Math.max(1, Number(validRounds) || 1);
  const triggers = Math.max(1, Number(triggerCount) || 1);
  if (value <= 0 || Number(targetId) <= 0) return null;
  return {
    templateId: Number(templateId) || 0,
    sourceId: Number(sourceId) || 0,
    targetId: Number(targetId),
    attackType: 6,
    ragePerDamage: value,
    remainingTriggers: triggers,
    expiresRound: Math.max(0, Number(round) || 0) + rounds - 1,
  };
}

function triggerDamageRage({ battle, targetId, damage, heroId, maxRage }) {
  const actualDamage = Math.max(0, Number(damage) || 0);
  if (!battle || actualDamage <= 0 || Number(targetId) !== Number(heroId)) return 0;
  const round = Math.max(0, Number(battle.round) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  let added = 0;
  for (const status of statuses) {
    if (Number(status.targetId) !== Number(heroId) || Number(status.attackType) !== 6
      || Number(status.expiresRound) < round || Number(status.remainingTriggers) <= 0) continue;
    const previous = Math.max(0, Number(battle.heroSp) || 0);
    const cap = Math.max(0, Number(maxRage) || 0);
    const next = Math.min(cap, previous + Math.max(0, Number(status.ragePerDamage) || 0));
    added += next - previous;
    battle.heroSp = next;
    status.remainingTriggers = Math.max(0, Number(status.remainingTriggers) - 1);
  }
  battle.activeSkillBuffers = statuses.filter((status) =>
    Number(status.expiresRound) >= round
      && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0));
  return added;
}

function damageTakenPercentForTarget({ battle, targetId, attackerId = 0 }) {
  if (!battle || Number(targetId) <= 0) return 0;
  const round = Math.max(0, Number(battle.round) || 0);
  // A Burn-conditional damage-taken reduction (Proteção do Deus do Fogo
  // 7014001: -35% from [Burn] targets) only counts when the attacker
  // carries an active [Burn] (AttackType 305, template 704102).
  const attackerHasBurn = Number(attackerId) > 0
    && (Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [])
      .some((status) => Number(status.targetId) === Number(attackerId)
        && Number(status.attackType) === 305
        && Number(status.templateId) === 704102
        && Number(status.expiresRound) >= round
        && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0));
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  const base = statuses
    .filter((status) => Number(status.targetId) === Number(targetId)
      && Number(status.attackType) === 15
      && Number(status.expiresRound) >= round
      && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0)
      && (!status.onlyVsBurnAttacker || attackerHasBurn))
    .reduce((sum, status) => sum + (Number(status.valuePercent) || 0), 0);
  // AttackType 502 (Sacred Knight Mastery 10110200/10110400/10110600:
  // "Reduce 10/20/30% DMG taken when protected by shield", ValuePercent
  // -10/-20/-30, ValidCount -1 permanent passive): counts only while
  // the target has a LIVE shield (an activeSkillShields entry with
  // remaining HP that has not expired) — without a shield the mastery
  // does nothing. The shield itself still absorbs first (the per-target
  // loop), so this is the extra reduction on the damage that gets
  // through, applied in the same percentModifier as AT15.
  const hasLiveShield = (Array.isArray(battle.activeSkillShields) ? battle.activeSkillShields : [])
    .some((shield) => Number(shield.targetId) === Number(targetId)
      && Number(shield.expiresRound) >= round
      && Number(shield.remainingHp) > 0);
  if (!hasLiveShield) return base;
  return base + statuses
    .filter((status) => Number(status.targetId) === Number(targetId)
      && Number(status.attackType) === 502
      && Number(status.expiresRound) >= round
      && (status.remainingTurns == null || Number(status.remainingTurns) > 0))
    .reduce((sum, status) => sum + (Number(status.valuePercent) || 0), 0);
}

function damageTakenFlatForTarget({ battle, targetId }) {
  if (!battle || Number(targetId) <= 0) return 0;
  const round = Math.max(0, Number(battle.round) || 0);
  return (Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [])
    .filter((status) => Number(status.targetId) === Number(targetId)
      && Number(status.attackType) === 15
      && Number(status.expiresRound) >= round
      && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0))
    .reduce((sum, status) => sum + (Number(status.valueAdd) || 0), 0);
}

function consumeDamageTakenTriggers({ battle, targetId, damage }) {
  if (!battle || Number(targetId) <= 0 || Number(damage) <= 0) return 0;
  const round = Math.max(0, Number(battle.round) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  let consumed = 0;
  for (const status of statuses) {
    if (Number(status.targetId) !== Number(targetId) || Number(status.attackType) !== 15
      || Number(status.expiresRound) < round || status.remainingTriggers == null
      || Number(status.remainingTriggers) <= 0) continue;
    status.remainingTriggers = Math.max(0, Number(status.remainingTriggers) - 1);
    consumed += 1;
  }
  battle.activeSkillBuffers = statuses.filter((status) =>
    Number(status.expiresRound) >= round
      && (status.remainingTriggers == null || Number(status.remainingTriggers) > 0));
  return consumed;
}

module.exports = {
  consumeDamageTakenTriggers,
  damageTakenFlatForTarget,
  damageTakenPercentForTarget,
  makeDamageRageStatus,
  triggerDamageRage,
};
