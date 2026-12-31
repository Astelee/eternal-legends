'use strict';

// [Blood Embrace] (AttackType 504) + [Blood Sacrifice] (AttackType 505)
// — audit Fase 1, Commit 6.
//
// Blood Embrace (Delphic·Blood Storm 10050601, guard Delphic, MasterType
// 2100): "Apply [Blood Embrace] to yourself, last for 3 turns. 40% of
// the damage you take during this period will be settled when this
// effect expires" — the buffer rows carry the IMMEDIATE share in
// ValuePercent (10050601 VP 60 = 60% now, 40% deferred; 10050610 VP 42
// = 42% now, 58% deferred) and ValidCount 3. Only (100 - VP)% of the
// damage taken applies immediately; the rest accumulates on the status
// (deferredDamage) and is dealt as true damage when the effect expires.
//
// Blood Sacrifice (buffer 10050821, AT505, VP 25, PressCount 4): "Each
// stack of [Blood Sacrifice] will reduce the settled DMG of [Blood
// Embrace] by 25%" — each live AT505 stack on the bearer cuts the
// settlement by 25% (4 stacks = 100% = no settlement).
//
// The deferral happens in the per-target damage loop (index.js): the
// immediate share is the HP damage, the deferred share accumulates.
// The settlement happens at the START of the next tutorialBattleAttack,
// before the HoT-loop prune removes the expired status — an expired
// status is no longer "live", so the settlement reads the raw
// activeSkillBuffers, not the live-status filter.

const { battleRoleHp, setBattleRoleHp } = require('./battle-proc-passives');

const BLOOD_EMBRACE_ATTACK_TYPE = 504;
const BLOOD_SACRIFICE_ATTACK_TYPE = 505;
const BLOOD_SACRIFICE_REDUCTION_PER_STACK = 25;

// The live [Blood Embrace] status on a target, if any. There is one
// instance per bearer (the skill applies it to the caster); if several
// somehow coexist, the first live one governs the split.
function bloodEmbraceStatus(battle, targetId) {
  if (!battle || Number(targetId) <= 0) return null;
  const round = Math.max(0, Number(battle.round) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  return statuses.find((status) => Number(status.targetId) === Number(targetId)
    && Number(status.attackType) === BLOOD_EMBRACE_ATTACK_TYPE
    && Number(status.expiresRound) >= round
    && (status.remainingTurns == null || Number(status.remainingTurns) > 0)) || null;
}

// Split a hit's HP damage under Blood Embrace: VP% applies now, the
// rest accumulates on the status for the expiry settlement. Returns
// { immediate, deferred } (both floored, summing to hpDamage). The
// deferred share is added to status.deferredDamage.
function splitDeferredDamage(status, hpDamage) {
  const damage = Math.max(0, Number(hpDamage) || 0);
  if (!status || damage <= 0) return { immediate: damage, deferred: 0 };
  const immediatePercent = Math.max(0, Math.min(100, Number(status.valuePercent) || 0));
  const immediate = Math.floor(damage * immediatePercent / 100);
  const deferred = Math.max(0, damage - immediate);
  status.deferredDamage = Math.max(0, Number(status.deferredDamage) || 0) + deferred;
  return { immediate, deferred };
}

// Live [Blood Sacrifice] stacks on a bearer — one status entry per
// stack (the merge caps at PressCount 4).
function bloodSacrificeStacks(battle, targetId) {
  if (!battle || Number(targetId) <= 0) return 0;
  const round = Math.max(0, Number(battle.round) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  return statuses.filter((status) => Number(status.targetId) === Number(targetId)
    && Number(status.attackType) === BLOOD_SACRIFICE_ATTACK_TYPE
    && Number(status.expiresRound) >= round
    && (status.remainingTurns == null || Number(status.remainingTurns) > 0)).length;
}

// The settlement for one expired [Blood Embrace] status: the deferred
// total, reduced by 25% per live [Blood Sacrifice] stack on the bearer
// (floored at 0 — 4 stacks settle nothing).
function settlementForStatus(battle, status) {
  const deferred = Math.max(0, Number(status.deferredDamage) || 0);
  if (deferred <= 0) return 0;
  const stacks = bloodSacrificeStacks(battle, Number(status.targetId));
  const reduction = Math.min(100, stacks * BLOOD_SACRIFICE_REDUCTION_PER_STACK);
  return Math.max(0, Math.floor(deferred * (100 - reduction) / 100));
}

// Settle every expired [Blood Embrace] status that still carries
// deferred damage. Runs at the start of tutorialBattleAttack, before
// the HoT-loop prune removes expired statuses. Each settlement is true
// damage on the bearer (no mitigation/block/resistance); a bearer it
// kills is pushed to symbiosisDeaths (same as the DoT kills). The
// status's deferredDamage is zeroed so it never settles twice, and the
// damage is reported as a damage result (the client shows the number
// on the next order — the HP bar syncs then, a recorded limitation).
// Returns the settlements [{ livingId, settled }].
function settleExpiredDeferredDamage(battle, { damageResults = [], symbiosisDeaths = [] } = {}) {
  if (!battle) return [];
  const round = Math.max(0, Number(battle.round) || 0);
  const statuses = Array.isArray(battle.activeSkillBuffers) ? battle.activeSkillBuffers : [];
  const settlements = [];
  for (const status of statuses) {
    if (Number(status.attackType) !== BLOOD_EMBRACE_ATTACK_TYPE) continue;
    const expired = Number(status.expiresRound) < round
      || (status.remainingTurns != null && Number(status.remainingTurns) <= 0);
    if (!expired) continue;
    const deferred = Math.max(0, Number(status.deferredDamage) || 0);
    if (deferred <= 0) continue;
    const settled = settlementForStatus(battle, status);
    status.deferredDamage = 0;
    if (settled <= 0) continue;
    const targetId = Number(status.targetId) || 0;
    const hp = battleRoleHp(battle, targetId);
    if (!hp) continue;
    const hpAfter = Math.max(0, Number(hp.hp) - settled);
    setBattleRoleHp(battle, targetId, hpAfter);
    damageResults.push({
      livingId: targetId,
      damageValue: settled,
      absorbedValue: 0,
      leftValue: hpAfter,
      hpLimit: Number(hp.maxHp) || 0,
      order: damageResults.length,
      index: 0,
      isHarmful: true,
      isCrit: false,
      isParry: false,
      resistValue: 0,
      resistType: 0,
      resistPercent: 0,
    });
    if (Number(hp.hp) > 0 && hpAfter === 0) symbiosisDeaths.push(targetId);
    settlements.push({ livingId: targetId, settled });
  }
  return settlements;
}

module.exports = {
  BLOOD_EMBRACE_ATTACK_TYPE,
  BLOOD_SACRIFICE_ATTACK_TYPE,
  BLOOD_SACRIFICE_REDUCTION_PER_STACK,
  bloodEmbraceStatus,
  bloodSacrificeStacks,
  settlementForStatus,
  settleExpiredDeferredDamage,
  splitDeferredDamage,
};
