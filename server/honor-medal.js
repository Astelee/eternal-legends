'use strict';

const MEDAL_EQUIPMENT_SLOT = 14;
const MAX_MEDAL_EXTENSION_DAYS = 999;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const MEDAL_ATTRIBUTE_NAMES = new Map([
  [23, 'DefensePenetration'],
  [24, 'CriticalResistance'],
  [25, 'ParryPenetration'],
]);

function failure(reason, extra = {}) {
  return { ok: false, changed: false, reason, ...extra };
}

function parseItemCosts(value) {
  if (value === undefined || value === null || value === '') return [];
  const entries = String(value).split('|').map((part) => part.trim()).filter(Boolean);
  const costs = [];
  for (const entry of entries) {
    const [itemIdText, countText, ...rest] = entry.split(',').map((part) => part.trim());
    const itemId = Number(itemIdText);
    const count = Number(countText);
    if (rest.length || !Number.isSafeInteger(itemId) || itemId <= 0
      || !Number.isSafeInteger(count) || count <= 0) return null;
    costs.push({ itemId, count });
  }
  return costs;
}

function playerBagItem(entry) {
  return Number(entry && (entry.bagType ?? 1)) === 1
    && Number(entry && entry.objectId) === 0
    && Number(entry && entry.templateId) > 0;
}

function consumePlayerBagCosts(inventory, costs) {
  const required = new Map();
  for (const cost of costs) {
    required.set(cost.itemId, (required.get(cost.itemId) || 0) + cost.count);
  }
  for (const [itemId, count] of required) {
    const available = inventory.reduce((sum, entry) => (
      playerBagItem(entry) && Number(entry.templateId) === itemId
        ? sum + Math.max(0, Math.floor(Number(entry.count) || 0)) : sum
    ), 0);
    if (available < count) return { ok: false, reason: 'required-item-missing', itemId, required: count, available };
  }

  const remainingByItem = new Map(required);
  const nextInventory = [];
  for (const entry of inventory) {
    const itemId = Number(entry && entry.templateId) || 0;
    const remaining = remainingByItem.get(itemId) || 0;
    if (!remaining || !playerBagItem(entry)) {
      nextInventory.push(entry);
      continue;
    }
    const stack = Math.max(0, Math.floor(Number(entry.count) || 0));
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

function parseGameDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (match) {
    const [, year, month, day, hour, minute, second] = match;
    const timestamp = new Date(Number(year), Number(month) - 1, Number(day),
      Number(hour), Number(minute), Number(second)).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function formatGameDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function getTemplate(itemTemplates, templateId) {
  if (typeof itemTemplates === 'function') return itemTemplates(Number(templateId)) || null;
  if (itemTemplates instanceof Map) return itemTemplates.get(Number(templateId)) || null;
  if (Array.isArray(itemTemplates)) {
    return itemTemplates.find((entry) => Number(entry && entry.TemplateId) === Number(templateId)) || null;
  }
  return null;
}

function findEquippedMedal(account, itemTemplates, { upgradeOnly = false } = {}) {
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const item = inventory.find((entry) => Number(entry && (entry.bagType ?? 1)) === 4
    && Number(entry && entry.objectId) === Number(account && account.userId)
    && Number(entry && entry.pos) === MEDAL_EQUIPMENT_SLOT);
  if (!item) return { item: null, template: null, reason: 'medal-not-equipped' };
  const template = getTemplate(itemTemplates, item.templateId);
  const allowedSonTypes = upgradeOnly ? [1302] : [1301, 1302];
  if (!template || Number(template.MasterType) !== 1
    || !allowedSonTypes.includes(Number(template.SonType))) {
    return { item: null, template: null, reason: 'equipped-item-is-not-a-medal' };
  }
  const requiredGrade = Math.max(0, Math.floor(Number(template.NeedGrades) || 0));
  if (requiredGrade > Math.max(0, Number(account && account.grade) || 0)) {
    return { item: null, template: null, reason: 'medal-level-restricted', requiredGrade };
  }
  return { item, template, reason: '' };
}

function performHonorMedalOperation(account, request, context = {}) {
  const op = Math.floor(Number(request && request.op) || 0);
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const now = Number.isFinite(Number(context.now)) ? Number(context.now) : Date.now();
  const medalRows = Array.isArray(context.medalRows) ? context.medalRows : [];
  const itemTemplates = context.itemTemplates;

  if (!account || !account.gameState) return failure('account-state-missing');

  if (op === 1) {
    const equipped = findEquippedMedal(account, itemTemplates, { upgradeOnly: true });
    if (!equipped.item) return failure(equipped.reason, { requiredGrade: equipped.requiredGrade || 0 });
    const medalId = Number(equipped.item.templateId);
    const currentLevel = Math.max(0, Math.floor(Number(equipped.item.medalLv) || 0));
    const currentRow = medalRows.find((row) => Number(row.MedalId) === medalId
      && Number(row.MedalLv) === currentLevel);
    if (!currentRow) return failure('medal-upgrade-not-configured', { medalId, currentLevel });
    const nextRow = medalRows.find((row) => Number(row.MedalId) === medalId
      && Number(row.MedalLv) === currentLevel + 1);
    if (!nextRow) return failure('medal-already-maxed', { medalId, currentLevel });

    const goldCost = Number(currentRow.Consume);
    const costs = parseItemCosts(currentRow.Item);
    if (!Number.isSafeInteger(goldCost) || goldCost < 0 || costs === null) {
      return failure('medal-upgrade-cost-invalid', { medalId, currentLevel });
    }
    const gold = Math.max(0, Math.floor(Number(account.gameState.gold) || 0));
    if (gold < goldCost) return failure('insufficient-gold', { goldCost, goldAvailable: gold });
    const consumed = consumePlayerBagCosts(inventory, costs);
    if (!consumed.ok) return failure(consumed.reason, consumed);

    const updatedInventory = consumed.inventory.map((entry) => (
      entry === equipped.item ? { ...entry, medalLv: currentLevel + 1 } : entry
    ));
    return {
      ok: true,
      changed: true,
      op,
      medalId,
      previousLevel: currentLevel,
      medalLv: currentLevel + 1,
      goldSpent: goldCost,
      consumed: consumed.consumed,
      gameState: {
        ...account.gameState,
        gold: gold - goldCost,
        inventory: updatedInventory,
      },
    };
  }

  if (op === 2) {
    const delayDays = Math.floor(Number(request && request.delayDays));
    if (!Number.isSafeInteger(delayDays) || delayDays < 1 || delayDays > MAX_MEDAL_EXTENSION_DAYS) {
      return failure('invalid-extension-days', { delayDays: Number(request && request.delayDays) || 0 });
    }
    const equipped = findEquippedMedal(account, itemTemplates);
    if (!equipped.item) return failure(equipped.reason, { requiredGrade: equipped.requiredGrade || 0 });

    const extensionDays = Number(context.extensionDays);
    const timeCost = parseItemCosts(context.timeCost);
    if (!Number.isSafeInteger(extensionDays) || extensionDays <= 0 || timeCost === null || !timeCost.length) {
      return failure('medal-extension-config-invalid');
    }
    const validMinutes = Math.max(0, Math.floor(Number(equipped.item.validDate) || 0));
    const dateStart = parseGameDate(equipped.item.beginDate);
    // A medal granted without a validity (no validDate/beginDate) is
    // treated as expired: the extension starts a fresh validity from now.
    // This only applies to timed medals (template Property1 > 0 seconds);
    // a permanent medal has no expiration to extend.
    const templateDurationSeconds = Math.max(0, Math.floor(Number(equipped.template && equipped.template.Property1) || 0));
    if (validMinutes <= 0 && templateDurationSeconds <= 0) return failure('medal-has-no-expiration');
    const currentExpiry = (validMinutes > 0 && dateStart !== null)
      ? dateStart + validMinutes * MINUTE_MS
      : now;
    const updatedExpiry = Math.max(now, currentExpiry) + delayDays * extensionDays * DAY_MS;
    const newValidMinutes = Math.ceil((updatedExpiry - now) / MINUTE_MS);
    if (!Number.isSafeInteger(newValidMinutes) || newValidMinutes <= 0 || newValidMinutes > 0x7fffffff) {
      return failure('medal-extension-out-of-range');
    }

    const costs = timeCost.map((cost) => ({ itemId: cost.itemId, count: cost.count * delayDays }));
    if (costs.some((cost) => !Number.isSafeInteger(cost.count))) return failure('medal-extension-out-of-range');
    const consumed = consumePlayerBagCosts(inventory, costs);
    if (!consumed.ok) return failure(consumed.reason, consumed);
    const updatedInventory = consumed.inventory.map((entry) => (
      entry === equipped.item
        ? { ...entry, beginDate: formatGameDate(now), validDate: newValidMinutes }
        : entry
    ));
    return {
      ok: true,
      changed: true,
      op,
      medalId: Number(equipped.item.templateId),
      delayDays,
      validDate: newValidMinutes,
      consumed: consumed.consumed,
      gameState: { ...account.gameState, inventory: updatedInventory },
    };
  }

  return failure('unsupported-medal-operation', { op });
}

function honorMedalBonuses(account, medalRows, itemTemplates, now = Date.now()) {
  const bonus = {};
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  for (const item of inventory) {
    if (Number(item && (item.bagType ?? 1)) !== 4
      || Number(item && item.objectId) !== Number(account && account.userId)) continue;
    const template = getTemplate(itemTemplates, item.templateId);
    if (!template || Number(template.MasterType) !== 1
      || ![1301, 1302].includes(Number(template.SonType))) continue;
    const validMinutes = Math.max(0, Math.floor(Number(item.validDate) || 0));
    if (validMinutes > 0) {
      const start = parseGameDate(item.beginDate);
      if (start !== null && start + validMinutes * MINUTE_MS <= now) continue;
    }
    const medalId = Number(item.templateId);
    const medalLv = Math.max(0, Math.floor(Number(item.medalLv) || 0));
    const row = medalRows.find((entry) => Number(entry.MedalId) === medalId
      && Number(entry.MedalLv) === medalLv);
    if (!row || !row.Attr) continue;
    for (const encoded of String(row.Attr).split('|')) {
      const [idText, valueText, ...rest] = encoded.split(',').map((part) => part.trim());
      const key = MEDAL_ATTRIBUTE_NAMES.get(Number(idText));
      const value = Number(valueText);
      if (!key || rest.length || !Number.isFinite(value) || value < 0) continue;
      bonus[key] = (Number(bonus[key]) || 0) + Math.floor(value);
    }
  }
  return bonus;
}

module.exports = {
  MAX_MEDAL_EXTENSION_DAYS,
  MEDAL_EQUIPMENT_SLOT,
  honorMedalBonuses,
  parseGameDate,
  parseItemCosts,
  performHonorMedalOperation,
};
