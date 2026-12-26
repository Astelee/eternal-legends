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
      'EffCdPercent', 'EffCdValue',
    ]) {
      totals[key] = (Number(totals[key]) || 0) + (Number(row && row[key]) || 0);
    }
    const bufferIds = Array.isArray(row && row.EffBufferIds) ? row.EffBufferIds
      : String(row && row.EffBufferIds || '').split(',');
    totals.EffBufferIds.push(...bufferIds.map((value) => Math.floor(Number(value) || 0))
      .filter((id) => id > 0));
    return totals;
  }, { EffDamPercent: 0, EffDamValue: 0, EffSpPercent: 0, EffSpValue: 0, EffBufferIds: [] });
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
  skillTalentEffectTotals,
};
