'use strict';

function activeSkillTalentEffectRows(skillIds, skillSonType, skillTemplates, effectRows) {
  const effectsById = effectRows instanceof Map
    ? effectRows
    : new Map((Array.isArray(effectRows) ? effectRows : [])
      .map((row) => [Number(row && row.TemplateId), row]));
  const selectedByFamily = new Map();
  for (const rawId of skillIds || []) {
    const skillId = Math.floor(Number(rawId) || 0);
    const skill = skillTemplates && skillTemplates.get(skillId);
    const effect = effectsById.get(skillId);
    if (!skill || Number(skill.UseWay) !== 2 || !effect
      || Number(effect.EffSkillType) !== Number(skillSonType)) continue;
    const familyKey = [Number(skill.MasterType) || 0, Number(skill.Index) || 0,
      String(skill.Icons || '')].join(':');
    const previous = selectedByFamily.get(familyKey);
    if (!previous || Number(skill.Grades) > Number(previous.skill.Grades)) {
      selectedByFamily.set(familyKey, { skill, effect });
    }
  }
  return [...selectedByFamily.values()].map((entry) => entry.effect);
}

function skillTalentEffectTotals(effectRows) {
  return (Array.isArray(effectRows) ? effectRows : []).reduce((totals, row) => {
    for (const key of [
      'EffDamPercent', 'EffDamValue', 'EffSpPercent', 'EffSpValue',
      'EffCdPercent', 'EffCdValue', 'EffCriValue', 'EffCtPercent',
    ]) {
      totals[key] = (Number(totals[key]) || 0) + (Number(row && row[key]) || 0);
    }
    // EffBuffPercent is per buffer type (EffBufferType): the +20% on the
    // Hurricane detonation (type 519) and the +20% on [Poisoned] damage
    // (type 501) are different effects and must never be summed into one
    // number — a 519 bonus must not inflate a 501 tick or vice versa.
    const buffPercent = Number(row && row.EffBuffPercent) || 0;
    const buffType = Math.floor(Number(row && row.EffBufferType) || 0);
    if (buffPercent !== 0 && buffType > 0) {
      totals.EffBuffPercentByType[buffType] =
        (Number(totals.EffBuffPercentByType[buffType]) || 0) + buffPercent;
    }
    const bufferIds = Array.isArray(row && row.EffBufferIds) ? row.EffBufferIds
      : String(row && row.EffBufferIds || '').split(',');
    totals.EffBufferIds.push(...bufferIds.map((value) => Math.floor(Number(value) || 0))
      .filter((id) => id > 0));
    return totals;
  }, {
    EffDamPercent: 0, EffDamValue: 0, EffSpPercent: 0, EffSpValue: 0,
    EffCdPercent: 0, EffCdValue: 0, EffCriValue: 0, EffCtPercent: 0,
    EffBuffPercentByType: {}, EffBufferIds: [],
  });
}

// The summed EffBuffPercent for one buffer type (AttackType): the bonus
// a talent effect grants to the damage of that buffer family — e.g. +20%
// on the Hurricane detonation (519, Wind Mark) or +20% on the [Poisoned]
// tick (501, Windwhisper Ranger Mastery 4/6). Other types read 0.
function buffDamageBonusPercent(totals, bufferType) {
  const byType = totals && totals.EffBuffPercentByType;
  if (!byType || typeof byType !== 'object') return 0;
  return Number(byType[Math.floor(Number(bufferType) || 0)]) || 0;
}

// The class-skill Boost effect row for the skill being cast, resolved
// from the cast skill itself (SonType + rank).
//
// The Boost passives (Deep Freeze Boost 92121-92125, Poison Arrow Boost
// 92131-92135, … — MasterType 0, UseWay 2) are the rune-hole activation
// skills (audit Fase 6, §11): they ARE stored when a player unlocks
// one through a rune hole, so activeSkillTalentEffectRows() already
// sums their EffCriValue into the cast totals for those heroes. This
// resolution covers the heroes who have NOT unlocked the Boost: the
// Boost grade IS the cast skill's own rank by construction (one Boost
// row per SonType per grade), so the row resolves from the cast skill:
// same SonType, same Grades, MasterType 0 passive. Sylph rows
// (Grades 0) and the Block+ rows (Grades 110+) cannot match a cast
// skill (Grades 1-10), so the match is unique. Only the row is
// returned: the caller uses its EffCriValue via boostCritValue() (which
// dedupes against the totals). The Boost rows' other fields
// (EffDamPercent, EffCdValue, EffSpValue — e.g. Multi-shot +2%/rank,
// Intercept -2s/rank) are NOT applied from the cast skill itself: they
// would change every maxed skill's damage/cooldown and need Diego's
// decision first (see the Fase 2 report, pendency). They DO apply
// through activeSkillTalentEffectRows() when the Boost is unlocked via
// a rune hole — that is the §11 mechanism, not this one.

// Audit Fase 6, §11 — the Boost crit must not be counted twice.
//
// The 150 rune-hole activation skills ARE the "Boost" passives: when a
// player unlocks one through a rune hole, activeSkillTalentEffectRows()
// already sums its EffCriValue into the cast totals. The row resolved
// by skillBoostTalentEffectRow() is the SAME row, so adding both
// double-counts the crit bonus (+25 becomes +50 at rank 5). Returns 0
// when the row is already in the totals, else its EffCriValue.
function boostCritValue(talentEffectRows, boostRow) {
  if (!boostRow || typeof boostRow !== 'object') return 0;
  const boostId = Number(boostRow.TemplateId) || 0;
  if (boostId && (Array.isArray(talentEffectRows) ? talentEffectRows : [])
    .some((row) => Number(row && row.TemplateId) === boostId)) return 0;
  return Number(boostRow.EffCriValue) || 0;
}
function skillBoostTalentEffectRow(castSkill, skillTemplates, effectRows) {
  if (!castSkill || typeof castSkill !== 'object') return null;
  const sonType = Number(castSkill.SonType) || 0;
  const grades = Number(castSkill.Grades) || 0;
  if (!sonType || grades < 1 || grades > 10) return null;
  const rows = effectRows instanceof Map ? [...effectRows.values()]
    : Array.isArray(effectRows) ? effectRows : [];
  for (const row of rows) {
    if (!row || Number(row.EffSkillType) !== sonType) continue;
    const skill = skillTemplates && skillTemplates.get(Number(row.TemplateId));
    if (!skill || Number(skill.UseWay) !== 2 || Number(skill.MasterType) !== 0
      || Number(skill.Grades) !== grades) continue;
    return row;
  }
  return null;
}

function parseEffectIds(value) {
  return String(value || '').split(/[|,;]/)
    .map((entry) => Math.floor(Number(entry) || 0))
    .filter((id) => id > 0);
}

// The summed EffBuffPercent for one buffer type from the owner's learned
// passives whose talent-effect rows carry EffSkillType -2 — the special
// match (audit Fase 2, §13): -2 rows never match the normal SonType
// filter, so they are resolved here instead of through
// activeSkillTalentEffectRows()/guardSkillTalentEffectRows(). Two
// linkages, deduped by effect TemplateId: the effect row keyed by the
// passive skill id itself (Windwhisper Ranger Mastery 4/6, 10160400/
// 10160600: "[Poisoned] Increase damage dealt by 20%", EffBufferType
// 501) and the guard linkage via the passive's buffers' TalentEffIds.
// Only rows with a matching EffBufferType count — a 519 row never
// inflates a 501 tick. Returns 0 when the owner learned none.
function specialBuffDamageBonusPercent(passiveSkillIds, skillTemplates,
  skillBufferRowsById, effectRows, bufferType) {
  const type = Math.floor(Number(bufferType) || 0);
  if (!type) return 0;
  const effectsById = effectRows instanceof Map ? effectRows
    : new Map((Array.isArray(effectRows) ? effectRows : [])
      .map((row) => [Number(row && row.TemplateId), row]));
  const seen = new Set();
  let bonus = 0;
  const consider = (effect) => {
    if (!effect || Number(effect.EffSkillType) !== -2) return;
    if (Math.floor(Number(effect.EffBufferType) || 0) !== type) return;
    const key = Number(effect.TemplateId) || 0;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    bonus += Number(effect.EffBuffPercent) || 0;
  };
  for (const rawId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skillId = Math.floor(Number(rawId) || 0);
    const skill = skillTemplates && skillTemplates.get(skillId);
    if (!skill || Number(skill.UseWay) !== 2) continue;
    consider(effectsById.get(skillId));
    for (const bufferId of parseEffectIds(skill.BufferIds)) {
      const buffer = skillBufferRowsById && skillBufferRowsById.get(bufferId);
      if (!buffer) continue;
      for (const effectId of parseEffectIds(buffer.TalentEffIds)) {
        consider(effectsById.get(effectId));
      }
    }
  }
  return bonus;
}

function adjustedSkillDamage(baseDamage, totals) {
  const base = Math.max(0, Number(baseDamage) || 0);
  const percent = Number(totals && totals.EffDamPercent) || 0;
  const flat = Number(totals && totals.EffDamValue) || 0;
  return Math.max(0, Math.floor(base * (1 + percent / 100) + flat));
}

function adjustedSkillRageCost(baseCost, totals) {
  const base = Number(baseCost) || 0;
  const percent = Number(totals && totals.EffSpPercent) || 0;
  const flat = Number(totals && totals.EffSpValue) || 0;
  return Math.round(base * (1 + percent / 100) + flat);
}

function adjustedSkillCooldown(baseCooldown, totals) {
  const base = Math.max(0, Number(baseCooldown) || 0);
  const percent = Number(totals && totals.EffCdPercent) || 0;
  const flat = Number(totals && totals.EffCdValue) || 0;
  return Math.max(0, Math.round(base * (1 + percent / 100) + flat));
}

module.exports = {
  activeSkillTalentEffectRows,
  adjustedSkillCooldown,
  adjustedSkillDamage,
  adjustedSkillRageCost,
  boostCritValue,
  buffDamageBonusPercent,
  skillBoostTalentEffectRow,
  skillTalentEffectTotals,
  specialBuffDamageBonusPercent,
};
