'use strict';

// Amnesia (AttackType 19's sibling, AttackType 39, audit Fase 1):
// "disables N of the target's skills (including Holy Seal and Runes)
// for 2 turns (ineffective on BOSS)" — the Amnesia Runes 9701/9702
// disable 1 skill, 9703-9705 disable 3 (AttackValue = N). The duration
// is the buffer's ValidCount (2 turns), stored as remainingTurns on the
// status; the count is stored as disabledCount.
//
// Which skills are disabled: the FIRST N non-default actives of the
// actor's skill list, in list order. The default attack is never
// disabled — a fully-amnesiac actor still takes its turn with the basic
// attack. Runes count as skills (the description says so), so the
// hero's list includes equipped rune skills.
//
// amnesiaDisabledSkillIds is pure (unit-tested here); the caller
// supplies the actor's skill list and default skill id.
function amnesiaDisabledSkillIds({ skillIds, defaultSkillId, disabledCount } = {}) {
  const count = Math.max(0, Math.floor(Number(disabledCount) || 0));
  if (!count) return [];
  const defaultId = Number(defaultSkillId) || 0;
  const actives = [...new Set((Array.isArray(skillIds) ? skillIds : []).map(Number))]
    .filter((id) => Number.isInteger(id) && id > 0 && id !== defaultId);
  return actives.slice(0, count);
}

module.exports = {
  amnesiaDisabledSkillIds,
};
