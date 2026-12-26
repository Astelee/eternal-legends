'use strict';

const RESIST_GEM_SON_TYPE = 312;
const KINGDOM_MARK_TEMPLATE_ID = 2100032;
const BATTLE_GUARD_UNLOCK_TYPE = 28;
const SOCKET_COUNT = 3;
const RESIST_STATS = [
  'ReduceResi', 'FireResi', 'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi',
];

function gridKey(gridType, gridPos) {
  return `${Number(gridType)}:${Number(gridPos)}`;
}

function validGrid(gridType, gridPos) {
  return (gridType === 1 && gridPos === 1)
    || (gridType === 2 && gridPos >= 1 && gridPos <= 6);
}

function validCrystalForGrid(template, gridType) {
  if (!template || Number(template.MasterType) !== 2
      || Number(template.SonType) !== RESIST_GEM_SON_TYPE) return false;
  const property = Number(template.Property1);
  return gridType === 1 ? property === 100 : property >= 101 && property <= 106;
}

function normalizeBattleGuardState(rawState, itemTemplates) {
  const source = rawState && typeof rawState === 'object' && !Array.isArray(rawState)
    ? rawState : {};
  const sourceSlots = source.slots && typeof source.slots === 'object' && !Array.isArray(source.slots)
    ? source.slots : {};
  const sourceBound = source.bound && typeof source.bound === 'object' && !Array.isArray(source.bound)
    ? source.bound : {};
  const opened = new Set();
  const slots = {};
  const bound = {};

  for (const rawKey of Array.isArray(source.opened) ? source.opened : []) {
    const [rawType, rawPos] = String(rawKey).split(':');
    const type = Number(rawType);
    const pos = Number(rawPos);
    if (validGrid(type, pos)) opened.add(gridKey(type, pos));
  }

  for (const key of opened) {
    const [typeText] = key.split(':');
    const type = Number(typeText);
    const sourceItems = Array.isArray(sourceSlots[key]) ? sourceSlots[key] : [];
    const sourceBindings = Array.isArray(sourceBound[key]) ? sourceBound[key] : [];
    slots[key] = Array.from({ length: SOCKET_COUNT }, (_, index) => {
      const templateId = Math.max(0, Math.floor(Number(sourceItems[index]) || 0));
      const template = itemTemplates && itemTemplates.get(templateId);
      return templateId && validCrystalForGrid(template, type) ? templateId : 0;
    });
    bound[key] = Array.from({ length: SOCKET_COUNT }, (_, index) => Boolean(sourceBindings[index]));
  }

  return {
    opened: [...opened].sort((left, right) => {
      const [leftType, leftPos] = left.split(':').map(Number);
      const [rightType, rightPos] = right.split(':').map(Number);
      return leftType - rightType || leftPos - rightPos;
    }),
    slots,
    bound,
  };
}

function battleGuardInfoPayload(account, itemTemplates) {
  const state = normalizeBattleGuardState(
    account && account.gameState && account.gameState.battleGuard,
    itemTemplates,
  );
  return {
    userId: Number(account && account.userId) || 0,
    watchInfo: state.opened.map((key) => {
      const [gridType, gridPos] = key.split(':').map(Number);
      const items = state.slots[key] || [];
      return {
        gridType,
        gridPos,
        jion1: items[0] || 0,
        jion2: items[1] || 0,
        jion3: items[2] || 0,
      };
    }),
  };
}

function battleGuardStatBonuses(account, itemTemplates) {
  const bonuses = Object.fromEntries(RESIST_STATS.map((key) => [key, 0]));
  const state = normalizeBattleGuardState(
    account && account.gameState && account.gameState.battleGuard,
    itemTemplates,
  );
  for (const key of state.opened) {
    const [gridType] = key.split(':').map(Number);
    for (const templateId of state.slots[key] || []) {
      if (!templateId) continue;
      const template = itemTemplates.get(templateId);
      if (!validCrystalForGrid(template, gridType)) continue;
      for (const stat of RESIST_STATS) {
        bonuses[stat] += Number(template[stat]) || 0;
      }
    }
  }
  return bonuses;
}

function battleGuardElementalResistance(state, itemTemplates) {
  const totals = { FireResi: 0, WaterResi: 0, WindResi: 0, ElectResi: 0, DarkResi: 0, LightResi: 0 };
  for (const key of state.opened) {
    const [gridType] = key.split(':').map(Number);
    if (gridType !== 2) continue;
    for (const templateId of state.slots[key] || []) {
      if (!templateId) continue;
      const template = itemTemplates.get(templateId);
      if (!validCrystalForGrid(template, gridType)) continue;
      for (const stat of Object.keys(totals)) totals[stat] += Number(template[stat]) || 0;
    }
  }
  return Object.values(totals).reduce((sum, value) => sum + value, 0);
}

function inventoryItemCount(inventory, templateId) {
  return inventory.reduce((total, item) => total
    + (Number(item.templateId) === templateId && Number(item.bagType ?? 1) === 1
      && Number(item.objectId ?? 0) === 0
      ? Math.max(0, Math.floor(Number(item.count) || 0)) : 0), 0);
}

function consumeOne(inventory, index) {
  const item = inventory[index];
  const count = Math.max(0, Math.floor(Number(item && item.count) || 0));
  if (!item || count < 1) return null;
  if (count === 1) inventory.splice(index, 1);
  else inventory[index] = { ...item, count: count - 1 };
  return item;
}

function returnOneToBag(inventory, templateId, isBound, bagCapacity, itemTemplates) {
  const template = itemTemplates.get(templateId);
  const maxStack = Math.max(1, Math.floor(Number(template && template.MaxCount) || 1));
  let remaining = 1;
  for (const item of inventory) {
    if (Number(item.templateId) !== templateId || Number(item.bagType ?? 1) !== 1
        || Number(item.objectId ?? 0) !== 0 || Boolean(item.bind) !== isBound) continue;
    const current = Math.max(0, Math.floor(Number(item.count) || 0));
    const added = Math.min(remaining, Math.max(0, maxStack - current));
    if (!added) continue;
    item.count = current + added;
    remaining -= added;
    if (!remaining) return true;
  }

  const occupied = new Set(inventory.filter((item) => Number(item.bagType ?? 1) === 1
      && Number(item.objectId ?? 0) === 0)
    .map((item) => Number(item.pos)));
  let pos = 0;
  while (pos < bagCapacity && occupied.has(pos)) pos += 1;
  if (pos >= bagCapacity) return false;
  const id = inventory.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  inventory.push({ id, templateId, pos, bagType: 1, objectId: 0, count: 1,
    bind: isBound, used: false, strengthenGrade: 0 });
  return true;
}

function battleGuardUnlockRule(gridType, gridPos, unlockRows) {
  if (gridType === 1) {
    const row = (unlockRows || []).find((entry) => Number(entry.Types) === BATTLE_GUARD_UNLOCK_TYPE
      && Number(entry.ActiveObject) === 7);
    if (!row) return null;
    // ActiveObject 7's Data=300 is the release's elemental-resistance
    // threshold for opening the Will/RES-reduction shield.
    return {
      grade: Math.max(1, Number(row.Grades) || 1),
      itemId: 0,
      count: 0,
      requiredElementalResistance: Math.max(0, Number(row.Data) || 0),
    };
  }
  const row = (unlockRows || []).find((entry) => Number(entry.Types) === BATTLE_GUARD_UNLOCK_TYPE
    && Number(entry.ActiveObject) === gridPos);
  if (!row) return null;
  // In this release, rows 3–5 name Kingdom Mark (2100032), whose item text says
  // it opens Battle Protection slots. The table omits a quantity, so each
  // named slot consumes one mark. Other rows are level-only unlocks.
  const itemId = Number(row.TemplateId) || 0;
  return {
    grade: Math.max(1, Number(row.Grades) || 1),
    itemId,
    count: itemId === KINGDOM_MARK_TEMPLATE_ID ? 1 : 0,
    requiredElementalResistance: 0,
  };
}

function applyBattleGuardOperation(account, request, options) {
  const itemTemplates = options && options.itemTemplates;
  const unlockRows = options && options.unlockRows;
  const bagCapacity = Math.max(0, Math.floor(Number(options && options.bagCapacity) || 0));
  const opType = Math.floor(Number(request && request.opType) || 0);
  const gridType = Math.floor(Number(request && request.gridType) || 0);
  const gridPos = Math.floor(Number(request && request.gridPos) || 0);
  const socketPos = Math.floor(Number(request && request.jionPos) || 0);
  const invalid = (reason) => ({ ok: false, changed: false, inventoryChanged: false, reason, account });

  if (!account || !itemTemplates) return invalid('missing-account-or-items');
  if (!validGrid(gridType, gridPos)) return invalid('invalid-grid');
  if (opType !== 1 && opType !== 2 && opType !== 3) return invalid('invalid-operation');
  if ((opType === 2 || opType === 3) && (socketPos < 1 || socketPos > SOCKET_COUNT)) {
    return invalid('invalid-socket-position');
  }

  const gameState = account.gameState || {};
  const state = normalizeBattleGuardState(gameState.battleGuard, itemTemplates);
  const key = gridKey(gridType, gridPos);
  const slots = state.slots[key] || Array(SOCKET_COUNT).fill(0);
  const bound = state.bound[key] || Array(SOCKET_COUNT).fill(false);
  const inventory = Array.isArray(gameState.inventory)
    ? gameState.inventory.map((item) => ({ ...item })) : [];

  if (opType === 1) {
    if (state.opened.includes(key)) {
      return { ok: true, changed: false, inventoryChanged: false, reason: 'already-open', account };
    }
    const rule = battleGuardUnlockRule(gridType, gridPos, unlockRows);
    if (!rule) return invalid('missing-unlock-config');
    if (Number(account.grade) < rule.grade) return invalid('grade-gate');
    if (battleGuardElementalResistance(state, itemTemplates)
        < Number(rule.requiredElementalResistance || 0)) return invalid('elemental-resistance-gate');
    if (rule.count > 0 && inventoryItemCount(inventory, rule.itemId) < rule.count) {
      return invalid('missing-unlock-item');
    }
    if (rule.count > 0) {
      let remaining = rule.count;
      for (let index = inventory.length - 1; index >= 0 && remaining > 0; index -= 1) {
        const item = inventory[index];
        if (Number(item.templateId) !== rule.itemId || Number(item.bagType ?? 1) !== 1
            || Number(item.objectId ?? 0) !== 0) continue;
        const count = Math.max(0, Math.floor(Number(item.count) || 0));
        const take = Math.min(remaining, count);
        if (take === count) inventory.splice(index, 1);
        else inventory[index] = { ...item, count: count - take };
        remaining -= take;
      }
    }
    state.opened.push(key);
    state.opened.sort((left, right) => {
      const [leftType, leftPos] = left.split(':').map(Number);
      const [rightType, rightPos] = right.split(':').map(Number);
      return leftType - rightType || leftPos - rightPos;
    });
    state.slots[key] = slots;
    state.bound[key] = bound;
  } else {
    if (!state.opened.includes(key)) return invalid('grid-closed');
    const index = socketPos - 1;
    const templateId = Number(opType === 2 ? request.itemPos : slots[index]) || 0;
    if (opType === 2) {
      const bagIndex = inventory.findIndex((item) => Number(item.pos) === templateId
        && Number(item.bagType ?? 1) === 1 && Number(item.objectId ?? 0) === 0);
      if (bagIndex < 0) return invalid('source-item-not-found');
      const bagItem = inventory[bagIndex];
      const crystalId = Math.floor(Number(bagItem.templateId) || 0);
      const crystal = itemTemplates.get(crystalId);
      if (!validCrystalForGrid(crystal, gridType)) return invalid('invalid-crystal-for-grid');
      if (slots[index]) return invalid('socket-occupied');
      if (gridType === 2 && slots.some((itemId) => {
        const item = itemTemplates.get(Number(itemId) || 0);
        return item && Number(item.Property1) === Number(crystal.Property1);
      })) return invalid('duplicate-element-in-grid');
      const consumed = consumeOne(inventory, bagIndex);
      if (!consumed) return invalid('source-stack-empty');
      state.slots[key] = slots;
      state.bound[key] = bound;
      state.slots[key][index] = crystalId;
      state.bound[key][index] = Boolean(consumed.bind);
    } else {
      if (!templateId) return invalid('socket-empty');
      if (!returnOneToBag(inventory, templateId, Boolean(bound[index]), bagCapacity, itemTemplates)) {
        return invalid('bag-full');
      }
      state.slots[key] = slots;
      state.bound[key] = bound;
      state.slots[key][index] = 0;
      state.bound[key][index] = false;
    }
  }

  const updatedAccount = {
    ...account,
    gameState: {
      ...gameState,
      battleGuard: state,
      inventory,
    },
  };
  return {
    ok: true,
    changed: true,
    inventoryChanged: JSON.stringify(inventory) !== JSON.stringify(gameState.inventory || []),
    reason: 'success',
    account: updatedAccount,
  };
}

module.exports = {
  applyBattleGuardOperation,
  battleGuardInfoPayload,
  battleGuardElementalResistance,
  battleGuardStatBonuses,
  normalizeBattleGuardState,
};
