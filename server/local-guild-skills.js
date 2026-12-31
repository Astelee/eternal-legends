'use strict';

// Guild skills (audit Fase 6, §15) — pure functions, extracted from
// server/index.js so they are unit-testable without the server.
//
// The official t_s_consortialevel rows carry 10 levels per skill type.
// The bonus is the CURRENT level row's absolute value (levels are
// totals, not cumulative): Type 6 Strength +40..+400, Type 8 Armor
// +40..+400, Type 9 Intellect +40..+400, Type 10 Charisma +20..+200,
// Type 12 Endurance +40..+400 (combat stats), Type 11 Gold Production
// +1%..+10% (castle yield). Property1 maps the row to the sheet stat
// (3001 Power, 3002 Agility, 3003 Intellect, 3004 Captain, 3006
// Physique); Property2 is the upgrade COST, never the bonus. The bonus
// is parsed from Description_en ("Strength +400") because no numeric
// bonus column exists.

const LOCAL_GUILD_HIGH_SKILL_TYPES = Array.from({ length: 24 }, (_, index) => index + 21);

// PlayerMsg's wire field is consortiaAttack; the client maps it to its
// internal consortiaPower property after decoding.
const LOCAL_GUILD_PLAYER_SKILL_FIELDS = new Map([
  [6, 'consortiaAttack'], [8, 'consortiaAgility'], [9, 'consortiaAbility'],
  [10, 'consortiaCaptain'], [11, 'consortiaGold'], [12, 'consortiaPhysique'],
]);
const LOCAL_GUILD_PLAYER_SKILL_LEGACY_FIELDS = new Map([
  [6, 'consortiaPower'], [9, 'consortiaIntellect'],
]);

function guildPlayerSkillLevels(gameState) {
  const state = gameState && typeof gameState === 'object' ? gameState : {};
  const result = {};
  const saved = state.guildSkillLevels && typeof state.guildSkillLevels === 'object'
    ? state.guildSkillLevels : {};
  for (const [type, field] of LOCAL_GUILD_PLAYER_SKILL_FIELDS) {
    const legacyField = LOCAL_GUILD_PLAYER_SKILL_LEGACY_FIELDS.get(type);
    result[type] = Math.max(0, Number(saved[type] ?? state[field]
      ?? (legacyField ? state[legacyField] : undefined)) || 0);
  }
  const high = state.guildHighSkillLevels && typeof state.guildHighSkillLevels === 'object'
    ? state.guildHighSkillLevels : {};
  for (const type of LOCAL_GUILD_HIGH_SKILL_TYPES) result[type] = Math.max(0, Number(high[type]) || 0);
  return result;
}

function guildPlayerStatBonuses(skillLevels, levelRows) {
  const levels = skillLevels && typeof skillLevels === 'object' ? skillLevels : {};
  const rows = Array.isArray(levelRows) ? levelRows : [];
  const statByProperty = new Map([
    [3001, 'Power'], [3002, 'Agility'], [3003, 'Intellect'],
    [3004, 'Captain'], [3006, 'Physique'],
  ]);
  const bonuses = {};
  for (const type of [6, 8, 9, 10, 12]) {
    const level = Math.max(0, Number(levels[type]) || 0);
    if (!level) continue;
    const row = rows.find((entry) => Number(entry.Types) === type
      && Number(entry.Levels) === level);
    const stat = row && statByProperty.get(Number(row.Property1));
    const match = String(row && row.Description_en || '').match(/\+\s*([\d,]+)/);
    if (stat && match) bonuses[stat] = Number(match[1].replace(/,/g, '')) || 0;
  }
  return bonuses;
}

function guildPlayerGoldProductionPercent(skillLevels, levelRows) {
  const levels = skillLevels && typeof skillLevels === 'object' ? skillLevels : {};
  const level = Math.max(0, Number(levels[11]) || 0);
  if (!level) return 0;
  const rows = Array.isArray(levelRows) ? levelRows : [];
  const row = rows.find((entry) => Number(entry.Types) === 11
    && Number(entry.Levels) === level);
  const match = String(row && row.Description_en || '').match(/\+\s*([\d,]+)\s*%/);
  return match ? Math.max(0, Number(match[1].replace(/,/g, '')) || 0) : 0;
}

module.exports = {
  guildPlayerGoldProductionPercent,
  guildPlayerSkillLevels,
  guildPlayerStatBonuses,
};
