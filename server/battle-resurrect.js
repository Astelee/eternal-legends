'use strict';

// Resurrection (AttackType 37, audit Fase 1, §3).
//
// What the 4.2 data actually holds (t_s_skillbuffertemplate):
//   - Scourge Mage Redenção 10040601-10 (AT37, VP 20-29, VC 1, AW 4,
//     AO 28): "Resurrect a teammate, and after resurrection, the
//     teammate has 20-29% of maximum HP". The skill also heals all
//     allies (AT501 VP -97..-132, "Restore HP equal to 97-132% of the
//     MDMG" — a negative-VP AT501 heal row, not a poison; the heal
//     itself is not implemented in Fase 1) and afflicts the revived
//     ally with [Exhausted] (AO 27 buffers: PATK/MATK -25%, healing
//     received -100%, 15% shield, VC 50/3).
//   - Generic Revive 103 (AT37, VP 100, AV 50, VC 1, AW 4): "Revives a
//     random team member or yourself if you're incapacitated."
//   - 23030504 (AT37, VP 100, VC 1, AW 1).
//
// Rules (audit §3 — eligibility, quantity, restored life, trigger
// moment, prevention of undue multiple resurrections):
//   - Eligibility: the resurrected ally must be DEAD (hp 0) at cast
//     time, on the caster's side. The caster must be alive — a dead
//     actor never acts, so no cast can resurrect from beyond death.
//   - Quantity: exactly ONE ally per cast — the first dead ally in
//     roster order (hero, troops, guard, Sylph; enemy roster in order
//     for an enemy caster).
//   - Restored life: ValuePercent% of the ally's max HP (min 1). A row
//     with VP <= 0 restores nothing and resurrects no one.
//   - Trigger moment: at cast time (AttackWay 4, immediate) — the HP
//     is written before the skill's buffers resolve, so the AO 27/28
//     companion buffers land on the revived ally through
//     options.resurrectedTargetIds (see tutorialSylphSkillBuffers).
//   - Prevention: one ally per cast (the plan picks at most one, and
//     the revived ally is alive by the time any second pick could run);
//     a cast with no dead ally is a no-op, never an error; the
//     [Exhausted] healing-received -100% stops the revived ally being
//     topped up immediately after.
//   - LIMITATION: skill 103 says "random" — the engine picks the first
//     dead ally in roster order (deterministic, testable), not a random
//     one. The "yourself if you're incapacitated" half cannot trigger
//     through a cast: a dead caster never acts.

// The hero's livingId in battle (mirrors LOCAL_BATTLE_PLAYER_HERO_ID in
// tutorial-combat.js).
const LOCAL_BATTLE_PLAYER_HERO_ID = 1;

const RESURRECT_ATTACK_TYPE = 37;

// The first AttackType 37 row in a skill's BufferIds, in data order —
// a skill carries at most one resurrect row in practice (Redenção has
// one per rank; Revive has one).
function resurrectRowForSkill(skill, bufferRowsById) {
  const ids = [...new Set(String(skill && skill.BufferIds || '')
    .split(/[|,;]/).map(Number))]
    .filter((id) => Number.isInteger(id) && id > 0);
  for (const id of ids) {
    const row = bufferRowsById && bufferRowsById.get(id);
    if (row && Number(row.AttackType) === RESURRECT_ATTACK_TYPE) return row;
  }
  return null;
}

// HP restored by a resurrect row: ValuePercent% of max HP, min 1. 0
// when the row restores nothing (VP <= 0) or the target has no max HP.
function reviveHpForRow(row, maxHp) {
  const percent = Number(row && row.ValuePercent) || 0;
  const max = Math.max(0, Math.floor(Number(maxHp) || 0));
  if (percent <= 0 || max <= 0) return 0;
  return Math.max(1, Math.floor(max * percent / 100));
}

// The caster's side in roster order: hero, troops, guard, Sylph (player
// side) or the enemy roster in order (enemy side).
function casterSideRoster(battle, sourceId) {
  if (!battle || typeof battle !== 'object') return [];
  const sourceIsEnemy = (battle.enemyLivingIds || []).map(Number)
    .includes(Number(sourceId));
  if (sourceIsEnemy) {
    return (battle.enemyLivingIds || []).map((id, index) => ({
      livingId: Number(id) || 0,
      hp: Number(battle.enemyHp && battle.enemyHp[index]) || 0,
      maxHp: Number(battle.enemyMaxHp && battle.enemyMaxHp[index]) || 0,
    })).filter((entry) => entry.livingId > 0);
  }
  const roster = [{
    livingId: LOCAL_BATTLE_PLAYER_HERO_ID,
    hp: Number(battle.heroHp) || 0,
    maxHp: Number(battle.heroMaxHp) || 0,
  }];
  (battle.allyLivingIds || []).forEach((id, index) => {
    roster.push({
      livingId: Number(id) || 0,
      hp: Number(battle.allyHp && battle.allyHp[index]) || 0,
      maxHp: Number(battle.allyMaxHp && battle.allyMaxHp[index]) || 0,
    });
  });
  if (battle.guardActor && Number(battle.guardActor.livingId) > 0) {
    roster.push({
      livingId: Number(battle.guardActor.livingId),
      hp: Number(battle.guardActor.hp) || 0,
      maxHp: Number(battle.guardActor.maxHp) || 0,
    });
  }
  if (battle.sylphActor && Number(battle.sylphActor.livingId) > 0) {
    roster.push({
      livingId: Number(battle.sylphActor.livingId),
      hp: Number(battle.sylphActor.hp) || 0,
      maxHp: Number(battle.sylphActor.maxHp) || 0,
    });
  }
  return roster.filter((entry) => entry.livingId > 0);
}

// The first dead ally in the roster (hp 0, real max HP), or null. The
// caller resurrects at most one ally per cast — this pick is the whole
// quantity rule.
function pickDeadAlly(roster) {
  for (const entry of Array.isArray(roster) ? roster : []) {
    if (Number(entry.hp) <= 0 && Number(entry.maxHp) > 0) return entry;
  }
  return null;
}

// Plan one resurrection for a cast. Pure (no writes) — the caller
// writes the HP, announces the revive on the battle, and passes the
// livingId to the buffer resolver as options.resurrectedTargetIds.
// Returns { livingId, reviveHp, maxHp, templateId } or null when the
// skill carries no AT37 row, the row restores nothing, or no ally is
// dead.
function planResurrect({ battle, sourceId, skill, bufferRowsById } = {}) {
  const row = resurrectRowForSkill(skill, bufferRowsById);
  if (!row) return null;
  const dead = pickDeadAlly(casterSideRoster(battle, sourceId));
  if (!dead) return null;
  const reviveHp = reviveHpForRow(row, dead.maxHp);
  if (reviveHp <= 0) return null;
  return {
    livingId: Number(dead.livingId),
    reviveHp,
    maxHp: Number(dead.maxHp),
    templateId: Number(row.Id || row.TemplateId) || 0,
  };
}

module.exports = {
  RESURRECT_ATTACK_TYPE,
  resurrectRowForSkill,
  reviveHpForRow,
  casterSideRoster,
  pickDeadAlly,
  planResurrect,
};
