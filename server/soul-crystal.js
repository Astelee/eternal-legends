'use strict';

const SOUL_CRYSTAL_SON_TYPE = 293;
const SOUL_UPGRADE_TYPE = 15;
const SOUL_ENGRAVING_GEM_ATTRIBUTE_KEYS = Object.freeze([
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'ForceHit', 'Live', 'Captain', 'Parry',
]);
const SOUL_ENGRAVING_GEM_STAT_KEYS = Object.freeze([
  'Power', 'Agility', 'Intellect', 'Physique', 'Captain', 'Attack', 'Defence',
  'MagicAttack', 'MagicDefence', 'ForceHit', 'Live', 'Parry',
]);

function soulEngravingEffectPercent(grade) {
  const level = Math.max(0, Math.floor(Number(grade) || 0));
  if (level <= 50) return level * 2;
  if (level <= 70) return 100 + (level - 50) * 3;
  if (level <= 80) return 160 + (level - 70) * 4;
  return 0;
}

function soulEngravingGemStatBonuses(template, grade) {
  if (!template) return {};
  const effectPercent = soulEngravingEffectPercent(grade);
  if (effectPercent <= 0) return {};
  const totalAttribute = SOUL_ENGRAVING_GEM_ATTRIBUTE_KEYS.reduce((total, key) =>
    total + Math.max(0, Number(template[key]) || 0), 0);
  const bonus = Math.floor(totalAttribute * effectPercent / 100);
  if (bonus <= 0) return {};
  return Object.fromEntries(SOUL_ENGRAVING_GEM_STAT_KEYS
    .filter((key) => Number(template[key]) > 0)
    .map((key) => [key, bonus]));
}

function soulCrystalProgress({ gameState = {}, requestedCount, inventory, itemTemplates, upgradeRows }) {
  const count = Number(requestedCount);
  if (!Number.isSafeInteger(count) || count <= 0) {
    return { ok: false, reason: 'invalid-count' };
  }

  const thresholds = new Map((Array.isArray(upgradeRows) ? upgradeRows : [])
    .filter((row) => Number(row.Types) === SOUL_UPGRADE_TYPE
      && Number.isSafeInteger(Number(row.Grades))
      && Number.isSafeInteger(Number(row.Data)))
    .map((row) => [Number(row.Grades), Math.max(0, Number(row.Data))]));
  const maxGrade = Math.max(0, ...thresholds.keys());
  if (!thresholds.size || !thresholds.has(0) || maxGrade < 1) {
    return { ok: false, reason: 'upgrade-config-missing' };
  }

  const originalInventory = Array.isArray(inventory) ? inventory : [];
  const itemCounts = originalInventory.map((item) => {
    const template = itemTemplates && itemTemplates.get(Number(item && item.templateId));
    return {
      item,
      template,
      count: Math.max(0, Math.floor(Number(item && item.count) || 0)),
      bagType: Number((item && item.bagType) ?? 1),
      objectId: Number(item && item.objectId) || 0,
    };
  }).filter(({ template, bagType, objectId }) => template
    && Number(template.SonType) === SOUL_CRYSTAL_SON_TYPE
    && bagType === 1 && objectId === 0);
  const available = itemCounts.reduce((total, entry) => total + entry.count, 0);
  if (count > available) return { ok: false, reason: 'insufficient-soul-crystals', available };

  let grade = Math.max(0, Math.floor(Number(gameState.storeGrade) || 0));
  let gp = Math.max(0, Math.floor(Number(gameState.storeGp) || 0));
  if (grade > maxGrade) return { ok: false, reason: 'invalid-soul-grade', grade, maxGrade };
  if (grade >= maxGrade) return { ok: false, reason: 'soul-grade-cap', grade, maxGrade };

  // Match the native panel: storeGp is progress within the current grade, and
  // each carried Soul Crystal adds one point. Spend only enough to reach the
  // configured cap, so extra crystals in the selected quantity are preserved.
  let usable = 0;
  let simulatedGrade = grade;
  let simulatedGp = gp;
  while (simulatedGrade < maxGrade) {
    const threshold = thresholds.get(simulatedGrade + 1);
    if (!Number.isSafeInteger(threshold) || threshold <= 0) {
      return { ok: false, reason: 'upgrade-config-gap', grade: simulatedGrade + 1 };
    }
    const remaining = Math.max(0, threshold - simulatedGp);
    usable += remaining;
    simulatedGrade += 1;
    simulatedGp = 0;
  }
  const consumed = Math.min(count, usable);
  if (consumed <= 0) return { ok: false, reason: 'soul-grade-cap', grade, maxGrade };

  let points = consumed;
  while (grade < maxGrade) {
    const threshold = thresholds.get(grade + 1);
    const remaining = Math.max(0, threshold - gp);
    if (points < remaining) {
      gp += points;
      points = 0;
      break;
    }
    points -= remaining;
    grade += 1;
    gp = 0;
  }

  const nextInventory = originalInventory.map((item) => ({ ...item }));
  let toRemove = consumed;
  for (let index = 0; index < nextInventory.length && toRemove > 0; index += 1) {
    const item = nextInventory[index];
    const template = itemTemplates && itemTemplates.get(Number(item.templateId));
    if (!template || Number(template.SonType) !== SOUL_CRYSTAL_SON_TYPE
      || Number(item.bagType ?? 1) !== 1 || (Number(item.objectId) || 0) !== 0) continue;
    const stackCount = Math.max(0, Math.floor(Number(item.count) || 0));
    const take = Math.min(stackCount, toRemove);
    item.count = stackCount - take;
    toRemove -= take;
  }
  const nextFilteredInventory = nextInventory.filter((item) => {
    const template = itemTemplates && itemTemplates.get(Number(item.templateId));
    const isSpendableSoulStack = template && Number(template.SonType) === SOUL_CRYSTAL_SON_TYPE
      && Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0;
    return !isSpendableSoulStack || Math.max(0, Math.floor(Number(item.count) || 0)) > 0;
  });
  return {
    ok: true,
    inventory: nextFilteredInventory,
    storeGrade: grade,
    storeGp: gp,
    consumed,
    requested: count,
    available,
    gradeBefore: Math.max(0, Math.floor(Number(gameState.storeGrade) || 0)),
    gpBefore: Math.max(0, Math.floor(Number(gameState.storeGp) || 0)),
    maxGrade,
  };
}

module.exports = {
  SOUL_CRYSTAL_SON_TYPE,
  SOUL_UPGRADE_TYPE,
  soulEngravingEffectPercent,
  soulEngravingGemStatBonuses,
  soulCrystalProgress,
};
