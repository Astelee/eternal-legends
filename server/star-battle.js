'use strict';

// Equipped-Cosmos (Astral) DefaultSkill effects that fire on a battle event
// instead of sitting as permanent statuses. The statuses are created by
// battlePassiveSkillEffects (server/index.js) from equippedStarDefaultSkills
// (server/star-system.js) and live in battle.activeSkillBuffers:
//
//  - AT 33 afterAttack (Saúde Abençoada 80601-80603): after the hero deals
//    damage, a `Random`% chance to restore `ValuePercent`% of the hero's
//    max HP, at most once per `BufferCd` rounds.
//  - AT 33 onBlock (Bênção da Deusa Imaculada 81201-81203): the same heal
//    when the hero blocks a hit.
//  - AT 31 onAttacked (Ilusão 81001-81002): when the hero is attacked, a
//    `Random`% chance to reduce the chance of suffering a crit by
//    `AttackValue`% for `ValidCount` turns.
//
// This module only reads those statuses and applies the effects after a
// strike, so it stays unit-testable without the battle payload builder.
// Heal results use the same shape as tutorialBattleAttack's damage results
// (negative damageValue = healing, per the AttackOrderMsg contract); the
// caller appends them to damageResults and re-orders them.
function applyStarBattleTriggers(battle, {
  heroId,
  heroMaxHp,
  heroDealtDamage = false,
  heroBlocked = false,
  heroWasAttacked = false,
  random = Math.random,
} = {}) {
  const healResults = [];
  const events = [];
  if (!battle || Number(heroId) <= 0) return { healResults, events };
  const round = Math.max(0, Number(battle.round) || 0);
  const maxHp = Math.max(1, Number(heroMaxHp) || 1);
  const heroHp = () => Math.max(0, Number(battle.heroHp) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];

  // AT 33 heals: one roll per equipped trigger star, each with its own
  // cooldown. Never overheal, and a full-HP hero does not burn the cooldown.
  for (const status of statuses) {
    if (Number(status.attackType) !== 33 || Number(status.targetId) !== Number(heroId)) continue;
    const trigger = status.healTrigger;
    const fired = (trigger === 'afterAttack' && heroDealtDamage)
      || (trigger === 'onBlock' && heroBlocked);
    if (!fired) continue;
    if ((Number(status.nextAvailableRound) || 0) > round) continue;
    const chance = Math.max(0, Math.min(100, Number(status.healChance) || 0));
    if (!(random() * 100 < chance)) continue;
    const healPercent = Number(status.valuePercent) || 0;
    if (healPercent <= 0) continue;
    const missing = maxHp - heroHp();
    if (missing <= 0) continue;
    const heal = Math.min(missing, Math.max(1, Math.floor((maxHp * healPercent) / 100)));
    const newHp = heroHp() + heal;
    battle.heroHp = newHp;
    status.nextAvailableRound = round
      + Math.max(1, Number(status.healCooldownRounds) || 1);
    healResults.push({
      livingId: Number(heroId),
      damageValue: -heal,
      absorbedValue: 0,
      leftValue: newHp,
      hpLimit: maxHp,
      order: 0,
      index: 0,
      isHarmful: false,
      isCrit: false,
      isParry: false,
    });
    events.push({
      type: 'star-heal',
      trigger,
      skillId: Number(status.templateId) || 0,
      heal,
      newHp,
    });
  }

  // AT 31 onAttacked debuff (Ilusão): a temporary receive-crit reduction on
  // the hero. Refresh the existing debuff from the same star instead of
  // stacking a new one every time the 10% roll hits.
  if (heroWasAttacked) {
    for (const status of statuses) {
      if (Number(status.attackType) !== 31 || Number(status.targetId) !== Number(heroId)) continue;
      const trigger = status.onAttacked;
      if (!trigger || typeof trigger !== 'object') continue;
      const chance = Math.max(0, Math.min(100, Number(trigger.chance) || 0));
      if (!(random() * 100 < chance)) continue;
      const valueAdd = Number(trigger.valueAdd) || 0;
      if (!valueAdd) continue;
      const duration = Math.max(1, Number(trigger.durationRounds) || 1);
      const expiresRound = round + duration - 1;
      const existing = statuses.find((entry) => Number(entry.attackType) === 31
        && Number(entry.targetId) === Number(heroId)
        && Number(entry.templateId) === Number(status.templateId)
        && entry.starTemporaryDebuff === true);
      if (existing) {
        existing.valueAdd = valueAdd;
        existing.expiresRound = expiresRound;
      } else {
        battle.activeSkillBuffers = [...statuses, {
          templateId: Number(status.templateId) || 0,
          sourceId: Number(heroId),
          targetId: Number(heroId),
          attackType: 31,
          valueAdd,
          valuePercent: 0,
          expiresRound,
          remainingTriggers: null,
          starTemporaryDebuff: true,
          // Buff-bar visibility (see battle-buff-visibility.js): the
          // action handler sends a client buffer for this debuff
          // (bufferId = templateId); these fields let
          // battleClientBufferSync refresh its remaining turns on later
          // actions and remove it when it expires. CountWay 1 /
          // AttackWay 3 are the 81001/81002 template rows.
          clientBufferId: Number(status.templateId) || 0,
          clientMaxTurn: duration,
          clientCountWay: 1,
          clientExeWay: 3,
          clientPressedNum: 1,
        }];
      }
      events.push({
        type: 'star-receive-crit-debuff',
        skillId: Number(status.templateId) || 0,
        valueAdd,
        expiresRound,
      });
      break;
    }
  }

  return { healResults, events };
}

module.exports = {
  applyStarBattleTriggers,
};
