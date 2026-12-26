'use strict';

function nonNegativeInt(value, fallback = 0) {
  const number = Math.floor(Number(value));
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function parsePairs(value, separator = '|') {
  return String(value || '').split(separator).map((entry) => {
    const [left, right] = entry.split(',');
    const key = Math.floor(Number(left));
    const amount = Number(right);
    return Number.isSafeInteger(key) && Number.isFinite(amount) ? [key, amount] : null;
  }).filter(Boolean);
}

function parseCosts(value) {
  return parsePairs(value).map(([itemId, count]) => ({
    itemId,
    count: Math.max(0, Math.ceil(count)),
  })).filter((entry) => entry.itemId > 0 && entry.count > 0);
}

function rowMap(rows, field) {
  return new Map((Array.isArray(rows) ? rows : []).map((row) => [Number(row[field]), row]));
}

function normalizeOriginRelicState(gameState = {}, tables = {}) {
  const saved = gameState && gameState.originRelic && typeof gameState.originRelic === 'object'
    ? gameState.originRelic : {};
  const templates = rowMap(tables.equipRows, 'TemplateId');
  const seen = new Set();
  const equip = (Array.isArray(saved.equip) ? saved.equip : [])
    .map((entry, index) => {
      const id = nonNegativeInt(entry && entry.id);
      const templateId = nonNegativeInt(entry && entry.templateId);
      const template = templates.get(templateId);
      if (!id || !template || seen.has(id)) return null;
      seen.add(id);
      const codexType = nonNegativeInt(entry.codexType, Number(template.Codex) || 0);
      const equipPos = nonNegativeInt(entry.equipPos);
      const codexPos = nonNegativeInt(entry.codexPos);
      return {
        id,
        templateId,
        pos: nonNegativeInt(entry.pos, index + 1),
        equipPos: equipPos >= 1 && equipPos <= 6 ? equipPos : 0,
        codexPos: codexPos >= 1 && codexPos <= 6 ? codexPos : 0,
        codexType: codexType || Number(template.Codex) || 0,
        grade: nonNegativeInt(entry.grade),
        subAttr: (Array.isArray(entry.subAttr) ? entry.subAttr : [])
          .map((value) => nonNegativeInt(value)).filter((value) => value > 0),
        isLocked: Boolean(entry.isLocked),
        isExist: entry.isExist !== false,
      };
    }).filter(Boolean);
  const defaultBagCount = nonNegativeInt(tables.defaultBagCount);
  const maxBagCount = nonNegativeInt(tables.maxBagCount);
  const maxPurchased = maxBagCount > 0 ? Math.max(0, maxBagCount - defaultBagCount) : Infinity;
  return {
    equip,
    buyBagCount: Math.min(maxPurchased, nonNegativeInt(saved.buyBagCount)),
  };
}

function rollWeightedRow(rows, random = Math.random, weightOf = (row) => row.weight) {
  const eligible = (Array.isArray(rows) ? rows : []).filter((row) => Number(weightOf(row)) > 0);
  const total = eligible.reduce((sum, row) => sum + Number(weightOf(row)), 0);
  if (!eligible.length || total <= 0) return null;
  const value = Math.max(0, Math.min(0.999999999999, Number(random()) || 0)) * total;
  let cumulative = 0;
  return eligible.find((row) => {
    cumulative += Number(weightOf(row));
    return value < cumulative;
  }) || eligible[eligible.length - 1];
}

function generatedOriginRelicSubattrs(template, tables = {}, random = Math.random) {
  const [subAttrType, subRandomType] = String(template && template.SubAttr || '')
    .split(',').map((value) => Math.floor(Number(value) || 0));
  const count = nonNegativeInt(template && template.SubCount);
  const levelWeights = parsePairs((tables.subRandomRows || [])
    .find((row) => Number(row.SubRandomType) === subRandomType)?.Random)
    .map(([level, weight]) => ({ level, weight }));
  const candidates = (tables.subAttrRows || []).filter((row) => Number(row.SubAttrType) === subAttrType);
  if (!count || !levelWeights.length || !candidates.length) return null;

  const selected = [];
  const usedAttributes = new Set();
  for (let index = 0; index < count; index += 1) {
    const level = rollWeightedRow(levelWeights, random, (row) => row.weight)?.level;
    if (!level) return null;
    const row = rollWeightedRow(candidates.filter((candidate) => Number(candidate.Level) === level
      && !usedAttributes.has(Number(candidate.AttrType))), random,
    (candidate) => Number(candidate.Weight) || 0);
    if (!row) return null;
    usedAttributes.add(Number(row.AttrType));
    selected.push(Number(row.TemplateId));
  }
  return selected;
}

function grantOriginRelicTemplate(gameState = {}, templateId, tables = {}, random = Math.random) {
  const state = normalizeOriginRelicState(gameState, tables);
  const template = rowMap(tables.equipRows, 'TemplateId').get(nonNegativeInt(templateId));
  if (!template) return { ok: false, reason: 'origin-relic-template-missing', state };
  const capacity = nonNegativeInt(tables.defaultBagCount) + state.buyBagCount;
  const occupied = state.equip.filter((entry) => entry.isExist && entry.equipPos <= 0).length;
  if (capacity > 0 && occupied >= capacity) return { ok: false, reason: 'relic-bag-full', state };
  const subAttr = generatedOriginRelicSubattrs(template, tables, random);
  if (!subAttr || subAttr.length !== nonNegativeInt(template.SubCount)) {
    return { ok: false, reason: 'origin-relic-subattributes-unavailable', state };
  }
  const usedPositions = new Set(state.equip.filter((entry) => entry.isExist && entry.equipPos <= 0)
    .map((entry) => entry.pos));
  let pos = 1;
  while (usedPositions.has(pos) && pos <= capacity) pos += 1;
  const id = state.equip.reduce((highest, entry) => Math.max(highest, entry.id), 0) + 1;
  const entry = {
    id,
    templateId: Number(template.TemplateId),
    pos,
    equipPos: 0,
    codexPos: 0,
    codexType: nonNegativeInt(template.Codex),
    grade: 0,
    subAttr,
    isLocked: false,
    isExist: true,
  };
  state.equip.push(entry);
  return { ok: true, reason: 'success', state, entry };
}

function importOriginRelicItemsFromPlayerBag(gameState = {}, tables = {}, random = Math.random) {
  const inventory = Array.isArray(gameState && gameState.inventory) ? gameState.inventory : [];
  const templates = rowMap(tables.equipRows, 'TemplateId');
  if (!inventory.length || !templates.size) {
    return {
      changed: false,
      inventory,
      state: normalizeOriginRelicState(gameState, tables),
      changedEquip: [],
    };
  }

  let state = normalizeOriginRelicState(gameState, tables);
  const remainingInventory = [];
  const changedEquip = [];
  for (const item of inventory) {
    const templateId = nonNegativeInt(item && item.templateId);
    const count = nonNegativeInt(item && item.count);
    if (Number(item && (item.bagType ?? 1)) !== 1 || !templates.has(templateId) || !count) {
      remainingInventory.push(item);
      continue;
    }

    let remaining = count;
    while (remaining > 0) {
      const imported = grantOriginRelicTemplate({ originRelic: state }, templateId, tables, random);
      if (!imported.ok) break;
      state = imported.state;
      const entry = state.equip.find((candidate) => candidate.id === imported.entry.id);
      if (entry && item.isLocked) entry.isLocked = true;
      if (entry) changedEquip.push({ ...entry, subAttr: [...entry.subAttr] });
      remaining -= 1;
    }
    if (remaining > 0) remainingInventory.push({ ...item, count: remaining });
  }

  const changed = changedEquip.length > 0;
  return {
    changed,
    inventory: changed ? remainingInventory : inventory,
    state,
    changedEquip,
  };
}

function originRelicListPayload(gameState = {}, tables = {}) {
  const state = normalizeOriginRelicState(gameState, tables);
  return {
    equip: state.equip,
    buyBagCount: state.buyBagCount,
  };
}

function originRelicStatBonuses(gameState = {}, tables = {}) {
  const state = normalizeOriginRelicState(gameState, tables);
  const equipRows = rowMap(tables.equipRows, 'TemplateId');
  const attrRows = Array.isArray(tables.attributeRows) ? tables.attributeRows : [];
  const attrKeyById = new Map(attrRows.map((row) => [
    Number(row.AttributeId), String(row.AttributeKey || '') === 'conat' ? 'Conat' : String(row.AttributeKey || ''),
  ]));
  const subRows = rowMap(tables.subAttrRows, 'TemplateId');
  const codexRows = Array.isArray(tables.codexRows) ? tables.codexRows : [];
  const growthRows = Array.isArray(tables.growthRows) ? tables.growthRows : [];
  const upRows = Array.isArray(tables.upRows) ? tables.upRows : [];
  const bonus = {};
  const add = (attributeId, amount) => {
    const key = attrKeyById.get(Number(attributeId));
    const value = Number(amount);
    if (!key || !Number.isFinite(value) || value === 0) return;
    bonus[key] = (Number(bonus[key]) || 0) + value;
  };

  for (const entry of state.equip) {
    if (!entry.isExist) continue;
    const template = equipRows.get(entry.templateId);
    if (!template) continue;
    if (entry.equipPos > 0) {
      const base = parsePairs(template.MainAttr);
      const totals = new Map(base.map(([id, value]) => [id, value]));
      const [attributeType] = String(template.Type || '').split(',').map(Number);
      const upgrades = growthRows.filter((row) => Number(row.AttrType) === Number(attributeType))
        .sort((left, right) => Number(left.UpMix) - Number(right.UpMix));
      let previousMax = 0;
      for (const row of upgrades) {
        if (Number(row.UpMix) > entry.grade) continue;
        const delta = Math.max(0, Number(row.UpMax) - previousMax);
        for (const [attributeId, value] of parsePairs(row.UpValue)) {
          if (totals.has(attributeId)) totals.set(attributeId, totals.get(attributeId) + value * delta);
        }
        previousMax = Number(row.UpMax) || previousMax;
      }
      // The official client applies `t_s_originrelic_attr` rows whose AttrType
      // matches the first component of equipment Type, accumulating each
      // UpMax delta through the current grade.
      for (const [attributeId, value] of totals) add(attributeId, value);
      for (const subAttrId of entry.subAttr) {
        const subAttr = subRows.get(subAttrId);
        if (subAttr) add(subAttr.AttrType, subAttr.AttrNum);
      }
    }
  }

  const codexGroups = new Map();
  for (const entry of state.equip) {
    if (!entry.isExist) continue;
    if (entry.codexPos <= 0) continue;
    const codexType = entry.codexType || Number(equipRows.get(entry.templateId)?.Codex) || 0;
    if (!codexType) continue;
    const group = codexGroups.get(codexType) || { count: 0, grade: 0 };
    group.count += 1;
    group.grade += entry.grade;
    codexGroups.set(codexType, group);
  }
  for (const [codexType, progress] of codexGroups) {
    const active = codexRows.filter((row) => Number(row.Codex) === codexType
      && Number(row.Condition1) <= progress.count
      && Number(row.Condition2) <= progress.grade)
      .sort((left, right) => Number(left.Star) - Number(right.Star)).at(-1);
    if (active) for (const [attributeId, amount] of parsePairs(active.ActivateAttr)) add(attributeId, amount);
  }
  return bonus;
}

function originRelicSuitBonuses(gameState = {}, tables = {}) {
  const state = normalizeOriginRelicState(gameState, tables);
  const equipRows = rowMap(tables.equipRows, 'TemplateId');
  const suits = rowMap(tables.suitRows, 'TemplateId');
  const properties = rowMap(tables.skillPropertyRows, 'TemplateId');
  const equippedBySet = new Map();
  for (const entry of state.equip) {
    if (!entry.isExist || entry.equipPos <= 0) continue;
    const codex = Number(entry.codexType || equipRows.get(entry.templateId)?.Codex) || 0;
    if (codex > 0) equippedBySet.set(codex, (equippedBySet.get(codex) || 0) + 1);
  }

  const bonuses = { flatStats: {}, percentStats: {}, activeSets: [] };
  for (const [setId, count] of equippedBySet) {
    const suit = suits.get(setId);
    if (!suit) continue;
    const thresholds = [
      [Number(suit.Condition1) || 0, Number(suit.Effect1) || 0],
      [Number(suit.Condition2) || 0, Number(suit.Effect2) || 0],
      [Number(suit.Condition3) || 0, Number(suit.Effect3) || 0],
    ];
    for (const [required, effectId] of thresholds) {
      if (!required || !effectId || count < required) continue;
      bonuses.activeSets.push({ setId, pieces: required, effectId });
      const property = properties.get(effectId);
      if (!property) continue;
      const target = Number(property.AddType) === 0 ? bonuses.percentStats
        : Number(property.AddType) === 1 ? bonuses.flatStats : null;
      if (!target) continue;
      for (const key of [
        'Attack', 'MagicAttack', 'Defence', 'MagicDefence', 'Live', 'Power', 'Agility',
        'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat', 'Strength',
        'Tenacity', 'DefensePenetration', 'CriticalResistance', 'ParryResistance',
        'ParryPenetration', 'ReduceResi', 'FireResi', 'WaterResi', 'WindResi',
        'ElectResi', 'DarkResi', 'LightResi',
      ]) {
        const amount = Number(property[key]);
        if (Number.isFinite(amount) && amount !== 0) {
          target[key] = (Number(target[key]) || 0) + amount;
        }
      }
    }
  }
  return bonuses;
}

function resetRefunds(equip, template, tables) {
  const upType = Number(String(template && template.Type || '').split(',')[1]);
  const upgrades = (tables.upRows || []).filter((row) => Number(row.UpType) === upType
    && Number(row.UpLevel) <= Number(equip.grade));
  const totals = new Map();
  for (const row of upgrades) {
    const [cost] = parseCosts(row.UpItem);
    if (!cost) continue;
    const rebate = Math.max(0, Number(row.Rebate) || 0) / 100;
    const amount = Math.ceil(cost.count * rebate);
    totals.set(cost.itemId, (totals.get(cost.itemId) || 0) + amount);
  }
  return [...totals].map(([itemId, count]) => ({ itemId, count }));
}

function fail(reason) {
  return { ok: false, reason };
}

function applyOriginRelicOperation(gameState = {}, request = {}, tables = {}) {
  const state = normalizeOriginRelicState(gameState, tables);
  const opType = nonNegativeInt(request.opType);
  const id = nonNegativeInt(request.id);
  const ids = (Array.isArray(request.ids) ? request.ids : [])
    .map((value) => nonNegativeInt(value)).filter((value) => value > 0);
  const get = (itemId) => state.equip.find((entry) => entry.id === itemId && entry.isExist);
  const byTemplate = rowMap(tables.equipRows, 'TemplateId');
  const changed = new Set();
  const rewards = [];
  const costs = { gold: 0, items: [], balens: 0, payType: nonNegativeInt(request.payType, 0) };
  let updateOpType = opType;
  const addReward = (rows) => {
    for (const reward of rows) {
      const itemId = nonNegativeInt(reward.itemId);
      const count = nonNegativeInt(reward.count);
      if (!itemId || !count) continue;
      const current = rewards.find((entry) => entry.itemId === itemId);
      if (current) current.count += count;
      else rewards.push({ itemId, count });
    }
  };

  if (opType === 1) {
    const target = get(id);
    if (!target || target.isLocked) return fail('equip-item-unavailable');
    const template = byTemplate.get(target.templateId);
    const part = Number(template && template.Part) || 0;
    if (part < 1 || part > 6) return fail('equip-part-invalid');
    for (const other of state.equip) {
      if (other.id !== target.id && other.isExist && other.equipPos === part) {
        other.equipPos = 0;
        changed.add(other.id);
      }
    }
    target.equipPos = part;
    changed.add(target.id);
  } else if (opType === 2) {
    const target = get(id);
    if (!target || target.equipPos <= 0) return fail('equipped-item-unavailable');
    target.equipPos = 0;
    changed.add(target.id);
  } else if (opType === 3) {
    if (!ids.length || ids.length > 6 || new Set(ids).size !== ids.length) return fail('codex-selection-invalid');
    const selected = ids.map(get);
    if (selected.some((entry) => !entry || entry.isLocked)) return fail('codex-item-unavailable');
    const codexTypes = new Set(selected.map((entry) => Number(byTemplate.get(entry.templateId)?.Codex) || 0));
    if (codexTypes.size !== 1 || codexTypes.has(0)) return fail('codex-set-mismatch');
    for (const target of selected) {
      const template = byTemplate.get(target.templateId);
      const part = Number(template && template.Part) || 0;
      const codexType = Number(template && template.Codex) || 0;
      if (part < 1 || part > 6 || !codexType) return fail('codex-part-invalid');
      for (const other of state.equip) {
        if (other.id !== target.id && other.isExist && other.codexType === codexType
          && other.codexPos === part) {
          other.codexPos = 0;
          changed.add(other.id);
        }
      }
      target.codexType = codexType;
      target.codexPos = part;
      changed.add(target.id);
    }
  } else if (opType === 4) {
    const target = get(id);
    if (!target || target.codexPos <= 0) return fail('codex-item-unavailable');
    target.codexPos = 0;
    changed.add(target.id);
  } else if (opType === 6) {
    const target = get(id);
    if (!target) return fail('upgrade-item-unavailable');
    const template = byTemplate.get(target.templateId);
    const upType = Number(String(template && template.Type || '').split(',')[1]);
    const next = (tables.upRows || []).find((row) => Number(row.UpType) === upType
      && Number(row.UpLevel) === target.grade + 1);
    if (!next) return fail('upgrade-max-level');
    if (Number(next.Rate) < 100) return fail('upgrade-rate-contract-unverified');
    costs.gold = nonNegativeInt(next.UpGold);
    costs.items = parseCosts(next.UpItem);
    target.grade += 1;
    changed.add(target.id);
  } else if (opType === 7) {
    if (!ids.length || ids.length > 300 || new Set(ids).size !== ids.length) return fail('resolve-selection-invalid');
    const selected = ids.map(get);
    if (selected.some((entry) => !entry || entry.isLocked || entry.equipPos > 0 || entry.codexPos > 0)) {
      return fail('resolve-item-protected');
    }
    for (const target of selected) {
      const template = byTemplate.get(target.templateId);
      addReward(parseCosts(template && template.Dismantle));
      addReward(resetRefunds(target, template, tables));
      target.isExist = false;
      target.equipPos = 0;
      target.codexPos = 0;
      changed.add(target.id);
    }
  } else if (opType === 8) {
    const target = get(id);
    if (!target || target.grade <= 0) return fail('reset-item-unavailable');
    const template = byTemplate.get(target.templateId);
    addReward(resetRefunds(target, template, tables));
    target.grade = 0;
    changed.add(target.id);
  } else if (opType === 9) {
    if (ids.length !== 4) return fail('devour-selection-invalid');
    const [targetId, targetAttrId, donorId, donorAttrId] = ids;
    const target = get(targetId);
    const donor = get(donorId);
    const targetTemplate = byTemplate.get(target && target.templateId);
    const donorTemplate = byTemplate.get(donor && donor.templateId);
    const subAttrRows = rowMap(tables.subAttrRows, 'TemplateId');
    if (!target || !donor || target.id === donor.id || !targetTemplate || !donorTemplate
      || target.templateId !== donor.templateId || target.isLocked || donor.isLocked
      || donor.grade > 0 || donor.equipPos > 0 || donor.codexPos > 0) {
      return fail('devour-item-unavailable');
    }
    const targetIndex = target.subAttr.indexOf(targetAttrId);
    if (targetIndex < 0 || !donor.subAttr.includes(donorAttrId)) return fail('devour-attribute-unavailable');
    const targetAttr = subAttrRows.get(targetAttrId);
    const donorAttr = subAttrRows.get(donorAttrId);
    if (!targetAttr || !donorAttr) return fail('devour-attribute-template-missing');
    const targetAttrType = nonNegativeInt(targetAttr.AttrType);
    const donorAttrType = nonNegativeInt(donorAttr.AttrType);
    const targetAttrLevel = nonNegativeInt(targetAttr.Level);
    const donorAttrLevel = nonNegativeInt(donorAttr.Level);
    const targetAttributes = target.subAttr.map((subAttrId) => subAttrRows.get(subAttrId));
    if (!targetAttrType || !donorAttrType || !targetAttrLevel || !donorAttrLevel
      || targetAttributes.some((subAttr) => !subAttr || !nonNegativeInt(subAttr.AttrType))) {
      return fail('devour-attribute-template-missing');
    }
    if (targetAttrType === donorAttrType
      && donorAttrLevel <= targetAttrLevel) {
      return fail('devour-star-not-higher');
    }
    const resultAttributeTypes = targetAttributes.map((subAttr) => nonNegativeInt(subAttr.AttrType));
    resultAttributeTypes[targetIndex] = donorAttrType;
    if (new Set(resultAttributeTypes).size !== resultAttributeTypes.length) {
      return fail('devour-duplicate-attribute');
    }
    const refineCost = parseCosts(tables.refineCost)[0];
    if (!refineCost) return fail('devour-cost-unavailable');
    costs.items = [refineCost];
    target.subAttr[targetIndex] = donorAttrId;
    donor.isExist = false;
    donor.equipPos = 0;
    donor.codexPos = 0;
    changed.add(target.id);
    changed.add(donor.id);
  } else if (opType === 10) {
    const defaultCount = nonNegativeInt(tables.defaultBagCount);
    const maxCount = nonNegativeInt(tables.maxBagCount);
    const addCount = nonNegativeInt(tables.addBagCount);
    const currentCount = defaultCount + state.buyBagCount;
    if (!addCount || currentCount >= maxCount) return fail('relic-bag-full');
    if (![0, 1].includes(Number(request.payType))) return fail('invalid-payment-type');
    costs.balens = nonNegativeInt(tables.bagPrice);
    if (!costs.balens) return fail('relic-bag-cost-unavailable');
    state.buyBagCount = Math.min(maxCount - defaultCount, state.buyBagCount + addCount);
    changed.clear();
    updateOpType = 10;
  } else {
    return fail('unsupported-origin-relic-operation');
  }

  return {
    ok: true,
    reason: 'success',
    opType: updateOpType,
    state,
    changedEquip: state.equip.filter((entry) => changed.has(entry.id)),
    rewards,
    costs,
  };
}

module.exports = {
  applyOriginRelicOperation,
  grantOriginRelicTemplate,
  generatedOriginRelicSubattrs,
  importOriginRelicItemsFromPlayerBag,
  normalizeOriginRelicState,
  originRelicListPayload,
  originRelicStatBonuses,
  originRelicSuitBonuses,
};
