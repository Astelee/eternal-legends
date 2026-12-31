'use strict';

// Depth columns of the 3x3 battle board (bundle 4.2.1.0 rolePointByPos;
// see battle-formation.js): the front column (closest to the enemy) is
// 1/4/7, the middle column is 2/5/8 and the back column (farthest from
// the enemy) is 3/6/9. The player's side only ever uses the middle and
// back columns, so the front-most occupied column is usually the middle
// one. This is the axis "front row" / "back row" skills mean — NOT the
// horizontal rows (BATTLE_*_ROW groups positions by top/middle/bottom on
// the screen). Using the horizontal rows made the Guard (pos 2, middle
// column) the "back row" and the hero (pos 5, middle column) the
// "middle row", so AcceptObject 6 ("a single enemy in the front row")
// always hit the hero alone and AcceptObject 7 always hit the Guard
// alone — the front-most column, where both of them stand, was never
// the target (Diego's Forest report, 2026-12-30, problems 1 and 3).
const BATTLE_DEPTH_FRONT_COLUMN = [1, 4, 7];
const BATTLE_DEPTH_MIDDLE_COLUMN = [2, 5, 8];
const BATTLE_DEPTH_BACK_COLUMN = [3, 6, 9];

// Audit Fase 6, §14 — Tenacity and ParryResistance were missing here,
// so any passive source that produced them was dropped at the apply
// step: originRelicSuitBonuses() folds both keys into flatStats /
// percentStats, but applyPassiveSkillStatBonuses() below only iterates
// this list. The official t_s_skillpropertytemplate has no such columns
// (verified in 4.2 and 4.2.1.0), and the live relic property rows
// (660001/660011) carry neither — so today the fix is future-proofing,
// not a behaviour change for current data. Equipment Tenacity already
// reaches combat through the sheet (totalTenacity -> combatStatsFrom
// HeroSheet -> tenacityCritReduction); this list is the passive fold.
const PASSIVE_STAT_KEYS = [
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'Power', 'Agility',
  'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat',
  'DefensePenetration', 'CriticalResistance', 'ParryPenetration', 'ReduceResi',
  'FireResi', 'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi',
  'Tenacity', 'ParryResistance',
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
  // AcceptObject 6/7/8 are row-targeting patterns whose skills often carry
  // NO description at all (most monster default attacks, e.g. pawn 60417,
  // AcceptObject 6, empty description). The row branches below must run
  // for them even when the description cannot prove the skill deals
  // damage — otherwise the early return hands every such attack to
  // living[0] (roster order: troops, sylph, guard, hero) and the Guard
  // absorbs 100% of single-target attacks while the hero is never hit
  // (Diego's Forest report, 2026-12-30, problem 3). Pure buff skills are
  // still filtered out by the damage-clause check in the caller, not here.
  if (!isDamageSkill && ![6, 7, 8].includes(acceptObject)) return [living[0]];

  // A defeated column exposes the nearest occupied column to
  // column-limited skills. The front-most occupied column is the
  // "front row", the back-most occupied column is the "back row".
  const occupiedColumn = (columnPositions) => living.filter((index) =>
    columnPositions.includes(Number(positions[index])));
  const frontColumn = occupiedColumn(BATTLE_DEPTH_FRONT_COLUMN);
  const middleColumn = occupiedColumn(BATTLE_DEPTH_MIDDLE_COLUMN);
  const backColumn = occupiedColumn(BATTLE_DEPTH_BACK_COLUMN);
  const nearestFrontColumn = frontColumn.length ? frontColumn
    : middleColumn.length ? middleColumn : backColumn;
  const nearestBackColumn = backColumn.length ? backColumn
    : middleColumn.length ? middleColumn : frontColumn;

  // These target patterns are explicit in t_s_skilltemplate's bundled English
  // descriptions. AcceptObject is also checked to avoid mistaking a friendly
  // group heal/buff for an enemy-area attack. The description is only a
  // second signal: most monster default attacks (e.g. pawn 60417,
  // AcceptObject 6, empty description) carry NO description at all, so the
  // AcceptObject alone must drive the row choice — otherwise every such
  // attack falls through to living[0], which is the roster order
  // (troops, sylph, guard, hero) and makes a deployed Guard absorb 100%
  // of single-target attacks while the hero is never hit at all
  // (Diego's Forest report, 2026-12-30: the hero felt "immortal" and the
  // Guard "only took hits"). AcceptObject 6 is "a single enemy in the
  // front row" (skill 11: "Deals 200% PDMG to a single enemy in the front
  // row"; 60449: "random one target in the front row"), 7 is the back
  // row, 8 is the front row as a group.
  if (acceptObject === 8
    && (/\benemies in the front row\b/.test(description) || !description)) {
    if (nearestFrontColumn.length) return nearestFrontColumn;
    return [living[0]];
  }
  if ([3, 4, 8].includes(acceptObject) && /\ball enemies\b|\ball enemy targets\b/.test(description)) {
    return living;
  }
  // Single-target column skills pick a RANDOM living target in the
  // nearest column (skill 60449: "random one target in the front row").
  // Picking the first entry in roster order would hand every such
  // attack to the same actor — the Guard, which the roster lists before
  // the hero — and the hero would never be hit at all (Diego's Forest
  // report, 2026-12-30, problem 3).
  if (acceptObject === 6) {
    return [nearestFrontColumn.length
      ? nearestFrontColumn[Math.floor(Math.random() * nearestFrontColumn.length)]
      : living[0]];
  }
  if (acceptObject === 7) {
    return [nearestBackColumn.length
      ? nearestBackColumn[Math.floor(Math.random() * nearestBackColumn.length)]
      : living[0]];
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
