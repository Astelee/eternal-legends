'use strict';

const MAX_PROTO_INT = 0x7fffffff;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, int(value)));
}

function guardianRowsForAccount(account, templates = [], upgradeRows = [], starRows = []) {
  const saved = Array.isArray(account && account.gameState && account.gameState.combatGuardians)
    ? account.gameState.combatGuardians : [];
  const savedById = new Map(saved.map((row) => [int(row && row.templateId), row]));
  return templates
    .filter((row) => int(account && account.grade, 1) >= Math.max(1, int(row.UnlockLevel, 1)))
    .map((template) => {
      const id = int(template.TemplateId);
      const state = savedById.get(id) || {};
      // The active 4.2 release extends guardians from level 300 to 400 and
      // adds a sixth star. Resolve caps from the same release rows used by
      // upgrades so persisted values and operation results cannot be clamped
      // back to the older 4.1 limits.
      const maxLevel = (upgradeRows || []).reduce((maximum, row) => (
        int(row.GuardianID) === id && int(row.StarLevel) === 0
          ? Math.max(maximum, int(row.Level)) : maximum
      ), Math.max(0, int(template.MaxLevel, 0)));
      const maxStar = (starRows || []).reduce((maximum, row) => (
        int(row.GuardianID) === id
          ? Math.max(maximum, int(row.StarLevel)) : maximum
      ), Math.max(0, int(template.MaxStar, 0)));
      return {
        templateId: id,
        level: clamp(state.level ?? template.InitialLevel, 0, maxLevel),
        star: clamp(state.star ?? template.InitialStar, 0, maxStar),
      };
    });
}

function parseAttributes(value) {
  const attributes = new Map();
  for (const pair of String(value || '').split('|')) {
    if (!pair) continue;
    const [rawId, rawValue, ...extra] = pair.split(',');
    const id = Number(rawId);
    const amount = Number(rawValue);
    if (extra.length || !Number.isInteger(id) || id <= 0
      || !Number.isFinite(amount) || amount < 0) continue;
    attributes.set(id, (attributes.get(id) || 0) + Math.floor(amount));
  }
  return attributes;
}

function combatGuardianStatBonuses(guardians, upgradeRows = [], starRows = [], attributeRows = []) {
  const propertyKeys = new Map(attributeRows.map((row) => [int(row.AttributeId), String(row.AttributeKey || '')]));
  const totals = new Map();
  for (const guardian of Array.isArray(guardians) ? guardians : []) {
    const id = int(guardian && guardian.templateId);
    const level = Math.max(0, int(guardian && guardian.level));
    const star = Math.max(0, int(guardian && guardian.star));
    const levelRow = upgradeRows.find((row) => int(row.GuardianID) === id
      && int(row.Level) === level && int(row.StarLevel) === 0);
    const starRow = starRows.find((row) => int(row.GuardianID) === id
      && int(row.StarLevel) === star);
    if (!levelRow || !starRow) continue;
    const levelAttributes = parseAttributes(levelRow.Attribute);
    const starAttributes = parseAttributes(starRow.Attribute);
    const percent = Math.max(0, int(starRow.AllAttribute));
    for (const [attributeId, value] of levelAttributes) {
      const starValue = starAttributes.get(attributeId) || 0;
      const combined = Math.ceil(value * (10000 + percent) / 10000) + starValue;
      totals.set(attributeId, (totals.get(attributeId) || 0) + combined);
      if (starValue) starAttributes.delete(attributeId);
    }
    for (const [attributeId, value] of starAttributes) {
      totals.set(attributeId, (totals.get(attributeId) || 0) + value);
    }
  }

  const statBonuses = {};
  const attributes = {};
  for (const [attributeId, value] of totals) {
    attributes[attributeId] = Math.min(MAX_PROTO_INT, value);
    const key = propertyKeys.get(attributeId);
    if (key) statBonuses[key] = (Number(statBonuses[key]) || 0) + value;
  }
  return { attributes, statBonuses };
}

function parseConsume(value) {
  const entries = [];
  for (const part of String(value || '').split('|')) {
    if (!part) continue;
    const [rawId, rawCount, ...extra] = part.split(',');
    const templateId = Number(rawId);
    const count = Number(rawCount);
    if (extra.length || !Number.isInteger(templateId) || !Number.isInteger(count) || count < 0) {
      return null;
    }
    if (count > 0) entries.push({ templateId, count });
  }
  return entries;
}

function consumeConfiguredCost(account, inventory, costRows) {
  const costs = new Map();
  for (const cost of costRows) costs.set(cost.templateId, (costs.get(cost.templateId) || 0) + cost.count);
  const goldCost = costs.get(-100) || 0;
  const currentGold = Math.max(0, int(account.gameState && account.gameState.gold));
  if (currentGold < goldCost) return { ok: false, reason: 'not-enough-gold', goldCost, currentGold };

  for (const [templateId, count] of costs) {
    if (templateId === -100) continue;
    const available = inventory.filter((item) => Number(item.bagType ?? 1) === 1
      && Number(item.objectId || 0) === 0 && int(item.templateId) === templateId)
      .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
    if (available < count) return { ok: false, reason: 'missing-materials', templateId, count, available };
  }

  for (const [templateId, count] of costs) {
    if (templateId === -100) continue;
    let remaining = count;
    for (let index = 0; index < inventory.length && remaining > 0; index += 1) {
      const item = inventory[index];
      if (Number(item.bagType ?? 1) !== 1 || Number(item.objectId || 0) !== 0
        || int(item.templateId) !== templateId) continue;
      const consumed = Math.min(remaining, Math.max(0, int(item.count)));
      item.count = int(item.count) - consumed;
      remaining -= consumed;
    }
  }
  for (let index = inventory.length - 1; index >= 0; index -= 1) {
    if (int(inventory[index].count) <= 0) inventory.splice(index, 1);
  }
  return { ok: true, goldCost, gold: currentGold - goldCost };
}

function combatGuardianSnapshot(account, {
  templates = [], upgradeRows = [], starRows = [], attributeRows = [],
} = {}) {
  const guardians = guardianRowsForAccount(account, templates, upgradeRows, starRows);
  const bonuses = combatGuardianStatBonuses(guardians, upgradeRows, starRows, attributeRows);
  return { guardians, attributes: bonuses.attributes, statBonuses: bonuses.statBonuses };
}

function performCombatGuardianOperation(account, request, config = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const op = int(request && request.op, -1);
  const templateId = int(request && request.templateId);
  const snapshot = combatGuardianSnapshot(account, config);
  if (op === 0) return { ok: true, changed: false, ...snapshot };
  if (op !== 1 && op !== 2) return { ok: false, changed: false, reason: 'invalid-operation', ...snapshot };

  const guardian = snapshot.guardians.find((row) => row.templateId === templateId);
  const template = (config.templates || []).find((row) => int(row.TemplateId) === templateId);
  if (!guardian || !template) {
    return { ok: false, changed: false, reason: 'guardian-locked-or-not-found', ...snapshot };
  }

  let targetRow;
  let nextGuardian;
  if (op === 1) {
    nextGuardian = { ...guardian, level: guardian.level + 1 };
    targetRow = (config.upgradeRows || []).find((row) => int(row.GuardianID) === templateId
      && int(row.Level) === nextGuardian.level && int(row.StarLevel) === 0);
    if (!targetRow) return { ok: false, changed: false, reason: 'maximum-level', ...snapshot };
    const breakCondition = Math.max(0, int(targetRow.BreakCondition));
    const minimumLevel = snapshot.guardians.reduce((minimum, item) => Math.min(minimum, item.level), Infinity);
    if (int(targetRow.IsBreak) === 1 && breakCondition > 0 && minimumLevel < breakCondition) {
      return {
        ok: false, changed: false, reason: 'guardian-break-level-required',
        breakCondition, ...snapshot,
      };
    }
  } else {
    nextGuardian = { ...guardian, star: guardian.star + 1 };
    targetRow = (config.starRows || []).find((row) => int(row.GuardianID) === templateId
      && int(row.StarLevel) === nextGuardian.star);
    if (!targetRow) return { ok: false, changed: false, reason: 'maximum-star', ...snapshot };
  }

  const costRows = parseConsume(targetRow.Consume);
  if (!costRows) return { ok: false, changed: false, reason: 'invalid-cost-config', ...snapshot };
  const inventory = (Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : []).map((item) => ({ ...item }));
  const payment = consumeConfiguredCost(account, inventory, costRows);
  if (!payment.ok) return { ...payment, changed: false, ...snapshot };

  const guardians = snapshot.guardians.map((row) => row.templateId === templateId ? nextGuardian : row);
  account.gameState = {
    ...(account.gameState || {}),
    inventory,
    gold: payment.gold,
    combatGuardians: guardians,
  };
  const next = combatGuardianSnapshot(account, config);
  return {
    ok: true,
    changed: true,
    op,
    templateId,
    level: nextGuardian.level,
    star: nextGuardian.star,
    goldSpent: payment.goldCost,
    guardians: next.guardians,
    attributes: next.attributes,
    statBonuses: next.statBonuses,
  };
}

module.exports = {
  combatGuardianSnapshot,
  combatGuardianStatBonuses,
  guardianRowsForAccount,
  parseAttributes,
  parseConsume,
  performCombatGuardianOperation,
};
