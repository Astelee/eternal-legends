'use strict';

const { selectDropItemsById } = require('./campaign-drops');

const SYLPH_ATOLL_CAMPAIGN_ID = 20000;
const SYLPH_ATOLL_DROP_CONDITION = 37;

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function values(value) {
  return Array.isArray(value) ? value : String(value || '').split(',').filter(Boolean);
}

// Sylph Atoll (campaign 20000) uses condition type 37, keyed by the enemy's
// Param3 element. Expedition rewards are loaded from t_s_remotepet instead.
function selectSylphAtollBattleDrops(node, dropConditions, dropItems, random = Math.random) {
  if (!node || ![91, 1003].includes(Number(node.MasterType))) return [];
  const elementId = Number(node.Param3);
  if (!Number.isInteger(elementId) || elementId <= 0) return [];
  const condition = rows(dropConditions).find((row) => Number(row.CondictionType) === 37
    && values(row.Para2).some((candidate) => Number(candidate) === elementId));
  if (!condition) return [];
  return selectDropItemsById(condition.DropId, dropItems, random) || [];
}

function ensureSylphQuestEssence(drops, { active = false, alreadyOwned = false } = {}) {
  const selected = Array.isArray(drops) ? drops.map((drop) => ({ ...drop })) : [];
  if (active && !alreadyOwned && !selected.some((drop) => Number(drop.itemId) === 2100025)) {
    selected.push({ itemId: 2100025, count: 1, isBind: true });
  }
  return selected;
}

module.exports = {
  SYLPH_ATOLL_CAMPAIGN_ID,
  SYLPH_ATOLL_DROP_CONDITION,
  selectSylphAtollBattleDrops,
  ensureSylphQuestEssence,
};
