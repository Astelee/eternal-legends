'use strict';

const DRAGON_SOUL_TYPE = 101;
const DRAGON_SOUL_MATERIAL_ID = 2125150;
const DRAGON_SOUL_MAX_GRADE = 13;

const ATTRIBUTE_KEYS = [
  'Attack', 'MagicAttack', 'Defence', 'MagicDefence', 'Live', 'Power', 'Agility',
  'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat', 'FireResi',
  'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi', 'ReduceResi',
];

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nonNegative(value) {
  return Math.max(0, integer(value));
}

function snapshot(account) {
  const state = account && account.gameState || {};
  return {
    type: DRAGON_SOUL_TYPE,
    grade: Math.min(DRAGON_SOUL_MAX_GRADE, nonNegative(state.dragonSoulGrade)),
    exp: nonNegative(state.dragonSoulGp),
  };
}

function materialCount(inventory) {
  return inventory.reduce((total, item) => total
    + (Number(item && item.templateId) === DRAGON_SOUL_MATERIAL_ID
      && Number((item && item.bagType) ?? 1) === 1
      && Number((item && item.objectId) ?? 0) === 0 ? nonNegative(item.count) : 0), 0);
}

function consumeMaterials(inventory, amount) {
  let remaining = nonNegative(amount);
  const next = inventory.map((item) => ({ ...item }));
  for (const item of next) {
    if (!remaining) break;
    if (Number(item.templateId) !== DRAGON_SOUL_MATERIAL_ID
      || Number(item.bagType ?? 1) !== 1 || Number(item.objectId ?? 0) !== 0) continue;
    const taken = Math.min(nonNegative(item.count), remaining);
    item.count = nonNegative(item.count) - taken;
    remaining -= taken;
  }
  if (remaining) return null;
  return next.filter((item) => !(Number(item.templateId) === DRAGON_SOUL_MATERIAL_ID
    && Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0
    && nonNegative(item.count) === 0));
}

function normalizedRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row.Types) === DRAGON_SOUL_TYPE)
    .slice()
    .sort((a, b) => Number(a.Grades) - Number(b.Grades));
}

function gradeLimit(playerLevel, rows) {
  return Math.min(DRAGON_SOUL_MAX_GRADE, normalizedRows(rows).reduce((limit, row) => (
    nonNegative(row.PlayerLevel) <= nonNegative(playerLevel)
      ? Math.max(limit, nonNegative(row.Grades)) : limit
  ), 0));
}

function applyDragonSoulOperation(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const current = snapshot(account);
  const reqType = integer(request && request.type, DRAGON_SOUL_TYPE);
  const op = integer(request && request.op, -1);
  const unchanged = (reason) => ({
    ok: false,
    reason,
    response: { ...current },
  });

  if (reqType !== DRAGON_SOUL_TYPE) return unchanged('unsupported-dragon-soul-type');
  if (op === 0) return { ok: true, changed: false, response: { ...current } };
  if (op !== 1 && op !== 2) return unchanged('unsupported-dragon-soul-operation');
  // The wiki identifies level 40 and the Path to Power quest as the system
  // unlock; the exact per-grade gates and experience are from this release's
  // Type 101 upgrade table.
  if (nonNegative(account.grade) < 40) return unchanged('dragon-soul-level-required');

  const rows = normalizedRows(options.upgradeRows);
  const maxGrade = gradeLimit(account.grade, rows);
  if (current.grade >= maxGrade) return unchanged('dragon-soul-grade-gated');
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const owned = materialCount(inventory);
  if (owned <= 0) return unchanged('dragon-soul-material-required');

  let expToCap = -current.exp;
  for (let grade = current.grade + 1; grade <= maxGrade; grade += 1) {
    const nextRow = rows.find((row) => Number(row.Grades) === grade);
    if (nextRow) expToCap += nonNegative(nextRow.Data);
  }
  if (expToCap <= 0) return unchanged('dragon-soul-grade-gated');

  // The bundled client feeds one Spirit per op=1 and uses op=2 for one-key:
  // consume only the owned amount needed to reach the current level cap.
  const materialSpent = op === 1 ? 1 : Math.min(owned, expToCap);
  const nextInventory = consumeMaterials(inventory, materialSpent);
  if (!nextInventory) return unchanged('dragon-soul-material-required');

  let grade = current.grade;
  let exp = current.exp + materialSpent;
  while (grade < maxGrade) {
    const nextRow = rows.find((row) => Number(row.Grades) === grade + 1);
    const required = nonNegative(nextRow && nextRow.Data);
    if (!required || exp < required) break;
    grade += 1;
    exp -= required;
  }

  account.gameState = {
    ...state,
    inventory: nextInventory,
    dragonSoulType: DRAGON_SOUL_TYPE,
    dragonSoulGrade: grade,
    dragonSoulGp: exp,
  };
  return {
    ok: true,
    changed: true,
    materialSpent,
    response: { type: DRAGON_SOUL_TYPE, grade, exp },
  };
}

function dragonSoulStatBonuses(account, options = {}) {
  const soul = snapshot(account);
  const rows = normalizedRows(options.upgradeRows);
  const skillProperties = new Map((Array.isArray(options.skillPropertyRows)
    ? options.skillPropertyRows : []).map((row) => [Number(row.TemplateId), row]));
  const result = { flatStats: {}, percentStats: {} };
  for (let grade = 1; grade <= soul.grade; grade += 1) {
    const upgrade = rows.find((row) => Number(row.Grades) === grade);
    const property = skillProperties.get(Number(upgrade && upgrade.ActiveObject));
    if (!property) continue;
    const destination = Number(property.AddType) === 1 ? result.flatStats : result.percentStats;
    for (const key of ATTRIBUTE_KEYS) {
      const value = Number(property[key]) || 0;
      if (value) destination[key] = (Number(destination[key]) || 0) + value;
    }
  }
  return result;
}

function appliedDragonSoulStatBonuses(account, hero, options = {}) {
  const configured = dragonSoulStatBonuses(account, options);
  const { flatStats, percentStats } = configured;
  if (!hero) return { ...flatStats };
  const equipment = typeof options.equipmentStats === 'function'
    ? options.equipmentStats(account) : {};
  const passive = typeof options.passiveStats === 'function'
    ? options.passiveStats(account, hero) : {};
  const sylph = typeof options.sylphStats === 'function'
    ? options.sylphStats(account) : {};
  const mount = typeof options.mountStats === 'function'
    ? options.mountStats(account) : {};
  const applied = {};
  for (const key of new Set([...Object.keys(flatStats), ...Object.keys(percentStats)])) {
    const base = key === 'Live' ? Number(options.heroHp) || 0 : Number(hero[key]) || 0;
    const current = Math.max(0, base + (Number(equipment[key]) || 0)
      + (Number(passive[key]) || 0) + (Number(sylph[key]) || 0) + (Number(mount[key]) || 0));
    applied[key] = (Number(flatStats[key]) || 0)
      + Math.floor(current * (Number(percentStats[key]) || 0) / 100);
  }
  return applied;
}

module.exports = {
  applyDragonSoulOperation,
  appliedDragonSoulStatBonuses,
  dragonSoulStatBonuses,
  DRAGON_SOUL_MATERIAL_ID,
  DRAGON_SOUL_TYPE,
};
