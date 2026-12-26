'use strict';

const HONOR_EQUIPMENT_LEVEL_TYPE = 0;
const HONOR_EQUIPMENT_STAGE_TYPE = 1;
const HONOR_EQUIPMENT_STAT_KEYS = [
  'Power', 'Agility', 'Intellect', 'Physique', 'Captain',
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'ForceHit', 'Parry', 'Live',
  'Conat', 'Strength', 'Tenacity',
];

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nonNegative(value) {
  return Math.max(0, integer(value));
}

function honorEquipRowsForType(rows, type) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row && row.UpgradeType) === type)
    .slice()
    .sort((left, right) => Number(left.Level) - Number(right.Level));
}

function honorEquipRow(rows, type, level) {
  return (Array.isArray(rows) ? rows : []).find((row) => Number(row && row.UpgradeType) === type
    && Number(row.Level) === level) || null;
}

function honorEquipmentSnapshot(account, rows = []) {
  const state = account && account.gameState || {};
  const levelRows = honorEquipRowsForType(rows, HONOR_EQUIPMENT_LEVEL_TYPE);
  const stageRows = honorEquipRowsForType(rows, HONOR_EQUIPMENT_STAGE_TYPE);
  const maximumLevel = levelRows.length ? nonNegative(levelRows.at(-1).Level) : 0;
  const maximumStage = stageRows.length ? nonNegative(stageRows.at(-1).Level) : 0;
  return {
    level: Math.min(maximumLevel, nonNegative(state.honorEquipLevel)),
    stage: Math.min(maximumStage, nonNegative(state.honorEquipStage)),
  };
}

function parseHonorItemCosts(value) {
  if (value === undefined || value === null || value === '') return [];
  const costs = [];
  for (const entry of String(value).split('|').map((part) => part.trim()).filter(Boolean)) {
    const parts = entry.split(',').map((part) => part.trim());
    if (parts.length !== 2) return null;
    const itemId = Number(parts[0]);
    const count = Number(parts[1]);
    if (!Number.isSafeInteger(itemId) || itemId <= 0
      || !Number.isSafeInteger(count) || count <= 0) return null;
    costs.push({ itemId, count });
  }
  return costs;
}

function consumeHonorItems(inventory, costs) {
  const required = new Map();
  for (const cost of costs) {
    required.set(cost.itemId, (required.get(cost.itemId) || 0) + cost.count);
  }
  for (const [itemId, count] of required) {
    const available = inventory.reduce((sum, entry) => (
      Number(entry && (entry.bagType ?? 1)) === 1
      && Number(entry && (entry.objectId ?? 0)) === 0
      && Number(entry && entry.templateId) === itemId
        ? sum + nonNegative(entry.count) : sum
    ), 0);
    if (available < count) return { ok: false, reason: 'honor-material-required', itemId, required: count, available };
  }

  const remainingByItem = new Map(required);
  const nextInventory = [];
  for (const entry of inventory) {
    const itemId = Number(entry && entry.templateId) || 0;
    const remaining = remainingByItem.get(itemId) || 0;
    if (!remaining || Number(entry && (entry.bagType ?? 1)) !== 1
      || Number(entry && (entry.objectId ?? 0)) !== 0) {
      nextInventory.push(entry);
      continue;
    }
    const stack = nonNegative(entry.count);
    const consumed = Math.min(stack, remaining);
    remainingByItem.set(itemId, remaining - consumed);
    if (stack > consumed) nextInventory.push({ ...entry, count: stack - consumed });
  }
  return {
    ok: true,
    inventory: nextInventory,
    consumed: [...required].map(([itemId, count]) => ({ itemId, count })),
  };
}

function honorEquipmentBonuses(account, rows = []) {
  const state = account && account.gameState || {};
  const { level, stage } = honorEquipmentSnapshot(account, rows);
  const bonuses = {};
  for (const row of [
    honorEquipRow(rows, HONOR_EQUIPMENT_LEVEL_TYPE, level),
    honorEquipRow(rows, HONOR_EQUIPMENT_STAGE_TYPE, stage),
  ]) {
    if (!row) continue;
    for (const key of HONOR_EQUIPMENT_STAT_KEYS) {
      const value = nonNegative(row[key]);
      if (value) bonuses[key] = (bonuses[key] || 0) + value;
    }
  }
  return bonuses;
}

function honorEquipmentBattlePower(account, rows = []) {
  const bonuses = honorEquipmentBonuses(account, rows);
  // Intensity (Strength) and Tenacity are Honor rank stats outside the normal
  // attribute-rating weights. Count each point once so rank ascensions affect BR.
  return nonNegative(bonuses.Strength) + nonNegative(bonuses.Tenacity);
}

function performHonorEquipmentOperation(account, request, rows = []) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-state-missing' };
  const operation = integer(request && request.param1, 0);
  const state = account.gameState;
  const current = honorEquipmentSnapshot(account, rows);
  const unchanged = (reason, details = {}) => ({
    ok: false,
    changed: false,
    reason,
    level: current.level,
    stage: current.stage,
    ...details,
  });

  if (operation === 1) {
    const currentRow = honorEquipRow(rows, HONOR_EQUIPMENT_LEVEL_TYPE, current.level);
    const nextRow = honorEquipRow(rows, HONOR_EQUIPMENT_LEVEL_TYPE, current.level + 1);
    if (!currentRow || !nextRow) return unchanged('honor-level-maxed');

    const rankRequired = nonNegative(currentRow.Honor);
    const requiredStage = honorEquipRowsForType(rows, HONOR_EQUIPMENT_STAGE_TYPE)
      .find((row) => nonNegative(row.Honor) >= rankRequired);
    if (!requiredStage || current.stage < nonNegative(requiredStage.Level)) {
      return unchanged('honor-stage-required', {
        requiredStage: nonNegative(requiredStage && requiredStage.Level),
      });
    }

    const goldCost = Number(currentRow.ConsumeGold);
    const itemCosts = parseHonorItemCosts(currentRow.ConsumeItem);
    if (!Number.isSafeInteger(goldCost) || goldCost < 0 || itemCosts === null) {
      return unchanged('honor-level-cost-invalid');
    }
    const gold = nonNegative(state.gold);
    if (gold < goldCost) return unchanged('insufficient-gold', { goldCost, goldAvailable: gold });
    const inventory = Array.isArray(state.inventory) ? state.inventory : [];
    const consumed = consumeHonorItems(inventory, itemCosts);
    if (!consumed.ok) return unchanged(consumed.reason, consumed);

    return {
      ok: true,
      changed: true,
      operation,
      previousLevel: current.level,
      level: current.level + 1,
      stage: current.stage,
      goldSpent: goldCost,
      honorSpent: 0,
      consumed: consumed.consumed,
      gameState: {
        ...state,
        gold: gold - goldCost,
        inventory: consumed.inventory,
        honorEquipLevel: current.level + 1,
        honorEquipStage: current.stage,
      },
    };
  }

  if (operation === 2) {
    const nextRow = honorEquipRow(rows, HONOR_EQUIPMENT_STAGE_TYPE, current.stage + 1);
    if (!nextRow) return unchanged('honor-stage-maxed');
    const requiredGrade = nonNegative(nextRow.LevelLimit);
    if (nonNegative(account.grade) < requiredGrade) {
      return unchanged('honor-player-level-required', { requiredGrade });
    }

    const honorCost = nonNegative(nextRow.Honor);
    const honor = nonNegative(state.geste ?? state.honor);
    if (honor < honorCost) {
      return unchanged('insufficient-honor', { honorCost, honorAvailable: honor });
    }

    return {
      ok: true,
      changed: true,
      operation,
      previousStage: current.stage,
      level: current.level,
      stage: current.stage + 1,
      goldSpent: 0,
      honorSpent: honorCost,
      consumed: [],
      gameState: {
        ...state,
        geste: honor - honorCost,
        honorEquipLevel: current.level,
        honorEquipStage: current.stage + 1,
      },
    };
  }

  return unchanged('unsupported-honor-operation', { operation });
}

module.exports = {
  HONOR_EQUIPMENT_LEVEL_TYPE,
  HONOR_EQUIPMENT_STAGE_TYPE,
  honorEquipmentBattlePower,
  honorEquipmentBonuses,
  honorEquipmentSnapshot,
  performHonorEquipmentOperation,
};
