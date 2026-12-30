'use strict';

const { BATTLE_BACK_ROW, BATTLE_MIDDLE_ROW, BATTLE_FRONT_ROW } = require('./battle-formation');

const PASSIVE_STAT_KEYS = [
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'Power', 'Agility',
  'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat',
  'DefensePenetration', 'CriticalResistance', 'ParryPenetration', 'ReduceResi',
  'FireResi', 'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi',
];

function passiveSkillStatBonuses(skillIds, skillTemplates, skillPropertyRows) {
  const properties = new Map((skillPropertyRows || [])
    .map((row) => [Number(row.TemplateId), row]));
  const totals = {};
  for (const rawId of skillIds || []) {
    const id = Number(rawId);
    const skill = skillTemplates && skillTemplates.get(id);
    if (!skill || Number(skill.UseWay) !== 2) continue;
    const property = properties.get(id);
    if (!property) continue;
    // The release table uses AddType=0 for percentage stats and AddType=1
    // for flat stats. Class passives such as PATK +6% use AddType=0.
    const addType = Number(property.AddType);
    const target = addType === 0 ? 'percentStats' : addType === 1 ? 'flatStats' : null;
    if (!target) continue;
    for (const key of PASSIVE_STAT_KEYS) {
      const value = Number(property[key]) || 0;
      if (value) {
        totals[target] ||= {};
        totals[target][key] = (Number(totals[target][key]) || 0) + value;
      }
    }
  }
  return totals;
}

function applyPassiveSkillStatBonuses(baseStats, bonuses) {
  const applied = {};
  for (const key of PASSIVE_STAT_KEYS) {
    const base = Number(baseStats && baseStats[key]) || 0;
    const percent = Number(bonuses && bonuses.percentStats && bonuses.percentStats[key]) || 0;
    const flat = Number(bonuses && bonuses.flatStats && bonuses.flatStats[key]) || 0;
    const value = flat + Math.floor(base * percent / 100);
    if (value) applied[key] = value;
  }
  return applied;
}

function normalizedSkillDescription(skill) {
  return String(skill && (skill.Description_en || skill.Description) || '')
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function livingIndexes(hpValues) {
  return (Array.isArray(hpValues) ? hpValues : [])
    .map((hp, index) => Number(hp) > 0 ? index : -1)
    .filter((index) => index >= 0);
}

function skillDamageTargetIndexes(skill, hpValues, maxHpValues = [], positions = []) {
  const living = livingIndexes(hpValues);
  if (!living.length) return [];

  const description = normalizedSkillDescription(skill);
  const acceptObject = Number(skill && skill.AcceptObject) || 0;
  const hasDirectDamageTerm = /\b(?:pdmg|mdmg|physical damage|magic damage|true damage)\b/i
    .test(description);
  const describesDamageAction = /\b(?:deal|deals|inflict|inflicts)\b/i.test(description)
    && /\b(?:dmg|damage)\b/i.test(description);
  const isDamageSkill = hasDirectDamageTerm || describesDamageAction;
  if (!isDamageSkill) return [living[0]];

  // Slot IDs are 2/3 (back), 5/6 (middle), and 8/9 (front).
  // A defeated row exposes the nearest occupied row to row-limited skills.
  const occupiedRow = (rowPositions) => living.filter((index) =>
    rowPositions.includes(Number(positions[index])));
  const frontRow = occupiedRow(BATTLE_FRONT_ROW);
  const middleRow = occupiedRow(BATTLE_MIDDLE_ROW);
  const backRow = occupiedRow(BATTLE_BACK_ROW);
  const nearestFrontRow = frontRow.length ? frontRow : middleRow.length ? middleRow : backRow;
  const nearestBackRow = backRow.length ? backRow : middleRow.length ? middleRow : frontRow;

  // These target patterns are explicit in t_s_skilltemplate's bundled English
  // descriptions. AcceptObject is also checked to avoid mistaking a friendly
  // group heal/buff for an enemy-area attack.
  if (acceptObject === 8 && /\benemies in the front row\b/.test(description)) {
    if (nearestFrontRow.length) return nearestFrontRow;
    return [living[0]];
  }
  if ([3, 4, 8].includes(acceptObject) && /\ball enemies\b|\ball enemy targets\b/.test(description)) {
    return living;
  }
  if (acceptObject === 6 && /\bfront row\b/.test(description)) {
    return [nearestFrontRow[0] ?? living[0]];
  }
  if (acceptObject === 7 && /\bback row\b|\brear enem(?:y|ies)\b|\brear row\b|\bbackline\b/.test(description)) {
    return [nearestBackRow[0] ?? living[0]];
  }
  if (acceptObject === 5 && /\blowest percentage? of hp\b|\blowest percent of hp\b/.test(description)) {
    return [living.reduce((best, index) => {
      const hp = Math.max(0, Number(hpValues[index]) || 0);
      const maxHp = Math.max(1, Number(maxHpValues[index]) || hp || 1);
      const bestHp = Math.max(0, Number(hpValues[best]) || 0);
      const bestMaxHp = Math.max(1, Number(maxHpValues[best]) || bestHp || 1);
      return hp / maxHp < bestHp / bestMaxHp ? index : best;
    }, living[0])];
  }

  const randomCount = description.match(/\b(\d+)\s*(?:to\s*(\d+)\s*)?random enemies?\b/);
  if (acceptObject === 12 && randomCount) {
    const count = Math.max(1, Number(randomCount[2] || randomCount[1]) || 1);
    return living.slice(0, count);
  }
  if (acceptObject === 2 && /\bstrike twice\b/.test(description)) {
    return [living[0], living[1] ?? living[0]];
  }
  // AcceptObject 1 is "a random enemy" (e.g. Delphic Sniper 21051:
  // "Deals 476% PDMG to a random enemy"). Without this branch every such
  // skill always hit the first living enemy instead of a random one.
  if (acceptObject === 1 && /\brandom\b/.test(description)) {
    return [living[Math.floor(Math.random() * living.length)]];
  }
  return [living[0]];
}

module.exports = {
  PASSIVE_STAT_KEYS,
  passiveSkillStatBonuses,
  applyPassiveSkillStatBonuses,
  skillDamageTargetIndexes,
};
