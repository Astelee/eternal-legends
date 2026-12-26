'use strict';

const EXTRA_JOB_TYPES_BY_CLASS = new Map([
  [1, [42, 43, 44]],
  [2, [41, 43, 44]],
  [3, [41, 42, 44]],
  [4, [42, 43, 44]],
  [5, [41, 43, 44]],
  [6, [41, 42, 44]],
]);
const EXTRA_JOB_EQUIP_TYPES = Object.freeze([1, 2, 3, 4, 5, 6]);
const EXTRA_JOB_EQUIP_STAT_KEYS = Object.freeze([
  'Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'Power', 'Agility',
  'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat', 'Strength',
  'Tenacity', 'DefensePenetration', 'CriticalResistance', 'ParryResistance',
  'ParryPenetration', 'ReduceResi', 'FireResi', 'WaterResi', 'WindResi', 'ElectResi',
  'DarkResi', 'LightResi',
]);
const { grantCampaignDrop } = require('./campaign-drops');
const { soulEngravingGemStatBonuses } = require('./soul-crystal');

function nonNegativeInt(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function normalizedExtraJobs(gameState = {}) {
  const source = Array.isArray(gameState.extraJobs) ? gameState.extraJobs : [];
  const seen = new Set();
  return source.flatMap((entry) => {
    const jobType = Math.floor(Number(entry && entry.jobType) || 0);
    const jobLevel = nonNegativeInt(entry && entry.jobLevel);
    if (jobType < 41 || jobType > 44 || jobLevel < 1 || seen.has(jobType)) return [];
    seen.add(jobType);
    return [{
      jobType,
      jobLevel,
      skillScript: String(entry && entry.skillScript || ''),
    }];
  }).sort((left, right) => left.jobType - right.jobType);
}

function normalizedExtraJobEquips(gameState = {}) {
  const source = Array.isArray(gameState.extraJobEquips) ? gameState.extraJobEquips : [];
  const byType = new Map();
  for (const entry of source) {
    const equipType = Math.floor(Number(entry && entry.equipType) || 0);
    if (!EXTRA_JOB_EQUIP_TYPES.includes(equipType) || byType.has(equipType)) continue;
    const normalized = {
      equipType,
      equipLevel: Math.max(0, Math.floor(Number(entry && entry.equipLevel) || 0)),
      strengthenLevel: Math.max(0, Math.floor(Number(entry && entry.strengthenLevel) || 0)),
      join1: Math.max(0, Math.floor(Number(entry && entry.join1) || 0)),
      join2: Math.max(0, Math.floor(Number(entry && entry.join2) || 0)),
      join3: Math.max(0, Math.floor(Number(entry && entry.join3) || 0)),
      join4: Math.max(0, Math.floor(Number(entry && entry.join4) || 0)),
    };
    for (let slot = 1; slot <= 4; slot += 1) {
      if (normalized[`join${slot}`] > 0 && entry[`join${slot}Bind`] === true) {
        normalized[`join${slot}Bind`] = true;
      }
    }
    byType.set(equipType, normalized);
  }
  return EXTRA_JOB_EQUIP_TYPES.map((equipType) => byType.get(equipType) || ({
    equipType,
    equipLevel: 0,
    strengthenLevel: 0,
    join1: 0,
    join2: 0,
    join3: 0,
    join4: 0,
  }));
}

function extraJobEquipStatBonuses(gameState = {}, options = {}) {
  const equipRows = Array.isArray(options.equipRows) ? options.equipRows : [];
  const strengthenRows = Array.isArray(options.strengthenRows) ? options.strengthenRows : [];
  const itemTemplates = options.itemTemplates;
  const bonuses = {};
  const add = (key, value) => {
    const amount = Math.max(0, Number(value) || 0);
    if (amount) bonuses[key] = (Number(bonuses[key]) || 0) + amount;
  };
  for (const equip of normalizedExtraJobEquips(gameState)) {
    if (equip.equipLevel <= 0) continue;
    const row = equipRows.find((candidate) => Number(candidate.EquipType) === equip.equipType
      && Number(candidate.EquipLevel) === equip.equipLevel);
    if (!row) continue;
    const strengthen = strengthenRows.find((candidate) => (
      Number(candidate.StrengthenLevel) === equip.strengthenLevel
      && Number(candidate.NeedEquipLevel) <= equip.equipLevel
    ));
    for (const key of EXTRA_JOB_EQUIP_STAT_KEYS) {
      const base = Math.max(0, Number(row[key]) || 0);
      const percent = Math.max(0, Number(strengthen && strengthen.ExtraPropertyPercent) || 0);
      add(key, base + (base > 0 && percent > 0 ? Math.floor(base * percent / 100) : 0));
    }
    for (let slot = 1; slot <= 4; slot += 1) {
      const template = itemTemplates && typeof itemTemplates.get === 'function'
        ? itemTemplates.get(equip[`join${slot}`]) : null;
      if (!template || Number(template.MasterType) !== 2 || Number(template.SonType) !== 205) continue;
      const engravingBonus = soulEngravingGemStatBonuses(template, gameState.storeGrade);
      for (const key of EXTRA_JOB_EQUIP_STAT_KEYS) {
        add(key, Number(template[key]) + Number(engravingBonus[key] || 0));
      }
    }
  }
  return bonuses;
}

function consumeExtraJobGem(gameState = {}, bagPos, templateId) {
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const sourceIndex = inventory.findIndex((item) => Number((item && item.bagType) ?? 1) === 1
    && Number(item && item.objectId || 0) === 0
    && Number(item && item.pos) === bagPos
    && Number(item && item.templateId) === templateId
    && Number(item && item.count) > 0);
  if (sourceIndex < 0) return { ok: false, reason: 'gem-not-found' };
  const nextInventory = inventory.map((item) => ({ ...item }));
  const source = nextInventory[sourceIndex];
  if (Number(source.count) > 1) source.count = Math.floor(Number(source.count)) - 1;
  else nextInventory.splice(sourceIndex, 1);
  return {
    ok: true,
    gameState: { ...gameState, inventory: nextInventory },
    inventoryChanged: true,
  };
}

function performExtraJobEquipOperation(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const op = Math.floor(Number(request && request.op) || 0);
  const equipType = Math.floor(Number(request && request.equipType) || 0);
  const bagType = Math.floor(Number(request && request.bagType) || 0);
  const bagPos = Math.floor(Number(request && request.bagPos) || 0);
  const pos = Math.floor(Number(request && request.pos) || 0);
  const equips = normalizedExtraJobEquips(account.gameState);
  const current = equips.find((entry) => entry.equipType === equipType);
  const fail = (reason, fields = {}) => ({ ok: false, reason, op, equipType, equips, ...fields });
  if (![1, 2, 3, 4, 5].includes(op)) return fail('unsupported-operation');
  if (!current) return fail('invalid-equip-type');

  let gameState = { ...account.gameState };
  let inventoryChanged = false;
  let itemId = 0;
  let itemCount = 0;
  let costGold = 0;

  if (op === 1 || op === 2) {
    const nextLevel = op === 1 ? 1 : current.equipLevel + 1;
    if (op === 1 && current.equipLevel > 0) return fail('amulet-already-active');
    if (op === 2 && current.equipLevel <= 0) return fail('amulet-not-active');
    const row = (Array.isArray(options.equipRows) ? options.equipRows : []).find((candidate) => (
      Number(candidate.EquipType) === equipType && Number(candidate.EquipLevel) === nextLevel
    ));
    if (!row) return fail('amulet-level-unavailable', { nextLevel });
    const requiredLevel = Math.max(0, Number(row.NeedTotalJobLevel) || 0);
    if (Math.max(0, Number(account.grade) || 0) < requiredLevel) {
      return fail('character-level-required', { requiredLevel, nextLevel });
    }
    const charged = consumeExtraJobCost(gameState, row);
    if (!charged.ok) return fail(charged.reason, { nextLevel, requiredLevel });
    gameState = charged.gameState;
    costGold = charged.costGold;
    itemId = charged.itemId;
    itemCount = charged.itemCount;
    inventoryChanged = charged.itemCount > 0;
    current.equipLevel = nextLevel;
  } else if (op === 3) {
    if (current.equipLevel <= 0) return fail('amulet-not-active');
    const nextStrengthenLevel = current.strengthenLevel + 1;
    const row = (Array.isArray(options.strengthenRows) ? options.strengthenRows : [])
      .find((candidate) => Number(candidate.StrengthenLevel) === nextStrengthenLevel);
    if (!row) return fail('strengthen-level-unavailable', { nextStrengthenLevel });
    const requiredEquipLevel = Math.max(0, Number(row.NeedEquipLevel) || 0);
    if (current.equipLevel < requiredEquipLevel) {
      return fail('amulet-level-required', { requiredEquipLevel, nextStrengthenLevel });
    }
    const charged = consumeExtraJobCost(gameState, row);
    if (!charged.ok) return fail(charged.reason, { nextStrengthenLevel, requiredEquipLevel });
    gameState = charged.gameState;
    costGold = charged.costGold;
    itemId = charged.itemId;
    itemCount = charged.itemCount;
    inventoryChanged = charged.itemCount > 0;
    current.strengthenLevel = nextStrengthenLevel;
  } else {
    if (current.equipLevel <= 0) return fail('amulet-not-active');
    if (!Number.isInteger(pos) || pos < 1 || pos > 4) return fail('invalid-gem-slot');
    const gemOpenLevels = Array.isArray(options.gemOpenLevels) ? options.gemOpenLevels : [2, 3, 4, 5];
    const requiredEquipLevel = Math.max(0, Number(gemOpenLevels[pos - 1]) || 0);
    if (current.equipLevel < requiredEquipLevel) {
      return fail('gem-slot-locked', { requiredEquipLevel });
    }
    const joinKey = `join${pos}`;
    if (op === 4) {
      if (current[joinKey] > 0) return fail('gem-slot-occupied');
      if (bagType !== 1) return fail('invalid-gem-bag');
      const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
      const gem = inventory.find((item) => Number((item && item.bagType) ?? 1) === 1
        && Number(item && item.objectId || 0) === 0
        && Number(item && item.pos) === bagPos);
      const template = gem && options.itemTemplates && options.itemTemplates.get(Number(gem.templateId));
      if (!gem || !template || Number(template.MasterType) !== 2 || Number(template.SonType) !== 205) {
        return fail('selected-item-is-not-a-gem');
      }
      if ([1, 2, 3, 4].some((slot) => {
        const gemTemplate = options.itemTemplates && options.itemTemplates.get(current[`join${slot}`]);
        return gemTemplate && Number(gemTemplate.Property1) === Number(template.Property1);
      })) return fail('duplicate-gem-type');
      const consumed = consumeExtraJobGem(gameState, bagPos, Number(gem.templateId));
      if (!consumed.ok) return fail(consumed.reason);
      gameState = consumed.gameState;
      inventoryChanged = true;
      current[joinKey] = Math.floor(Number(gem.templateId));
      if (gem.bind === true) current[`${joinKey}Bind`] = true;
      else delete current[`${joinKey}Bind`];
      itemId = Math.floor(Number(gem.templateId));
      itemCount = 1;
    } else {
      const gemTemplateId = current[joinKey];
      const gemTemplate = options.itemTemplates && options.itemTemplates.get(gemTemplateId);
      if (!gemTemplate || Number(gemTemplate.MasterType) !== 2 || Number(gemTemplate.SonType) !== 205) {
        return fail('socket-does-not-contain-a-gem');
      }
      const draftEquips = equips.map((entry) => entry.equipType === equipType
        ? { ...entry, [joinKey]: 0 } : { ...entry });
      delete draftEquips.find((entry) => entry.equipType === equipType)[`${joinKey}Bind`];
      const draftAccount = {
        ...account,
        gameState: { ...gameState, extraJobEquips: draftEquips },
      };
      const granted = grantCampaignDrop(draftAccount, {
        itemId: gemTemplateId,
        count: 1,
        isBind: current[`${joinKey}Bind`] === true,
      }, options.itemTemplates, options.bagCapacity);
      if (!granted.ok) return fail(granted.reason || 'bag-full');
      gameState = draftAccount.gameState;
      inventoryChanged = true;
      itemId = gemTemplateId;
      itemCount = 1;
      current[joinKey] = 0;
      delete current[`${joinKey}Bind`];
    }
  }

  const nextEquips = equips.map((entry) => ({ ...entry }));
  gameState = { ...gameState, extraJobEquips: nextEquips };
  return {
    ok: true,
    changed: true,
    gameState,
    equips: nextEquips,
    op,
    equipType,
    equipLevel: current.equipLevel,
    strengthenLevel: current.strengthenLevel,
    costGold,
    itemId,
    itemCount,
    inventoryChanged,
    goldChanged: costGold > 0,
  };
}

function extraJobSkillIds(account, skillTemplates) {
  if (!account || !skillTemplates || typeof skillTemplates.get !== 'function') return [];
  const allowedTypes = EXTRA_JOB_TYPES_BY_CLASS.get(Math.floor(Number(account.job) || 0)) || [];
  const highestBySkill = new Map();
  for (const entry of normalizedExtraJobs(account.gameState || {})) {
    if (!allowedTypes.includes(entry.jobType)) continue;
    for (const rawId of String(entry.skillScript || '').split(',')) {
      const skillId = Math.floor(Number(rawId.trim()) || 0);
      const skill = skillTemplates.get(skillId);
      if (!skill || Number(skill.MasterType) !== entry.jobType
        || ![1, 2].includes(Number(skill.UseWay))) continue;
      const familyKey = `${entry.jobType}:${Number(skill.Index) || Number(skill.SonType) || skillId}`;
      const previous = highestBySkill.get(familyKey);
      if (!previous || Number(skill.Grades) > Number(previous.Grades)) {
        highestBySkill.set(familyKey, skill);
      }
    }
  }
  return [...highestBySkill.values()]
    .sort((left, right) => (Number(left.MasterType) - Number(right.MasterType))
      || (Number(left.Index) - Number(right.Index)))
    .map((skill) => Number(skill.TemplateId));
}

function performExtraJobSkillUpgrade(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requestedTemplateId = Math.floor(Number(request && request.skillTempId) || 0);
  const requestedMasterType = Math.floor(Number(request && request.subType) || 0);
  const skillTemplates = options.skillTemplates;
  const target = skillTemplates && skillTemplates.get(requestedTemplateId);
  if (!target || ![41, 42, 43, 44].includes(Number(target.MasterType))
    || Number(target.MasterType) !== requestedMasterType) {
    return { ok: false, reason: 'invalid-codex-skill' };
  }

  const jobType = Number(target.MasterType);
  const entries = normalizedExtraJobs(account.gameState);
  const active = entries.find((entry) => entry.jobType === jobType);
  if (!active) return { ok: false, reason: 'codex-not-active', jobType };
  if (Number(active.jobLevel) < Math.max(0, Number(target.NeedPlayerGrade) || 0)) {
    return {
      ok: false,
      reason: 'codex-level-required',
      jobType,
      requiredLevel: Math.max(0, Number(target.NeedPlayerGrade) || 0),
      jobLevel: Number(active.jobLevel) || 0,
    };
  }

  const family = [...skillTemplates.values()]
    .filter((skill) => Number(skill.MasterType) === jobType
      && Number(skill.Index) === Number(target.Index))
    .sort((left, right) => (Number(left.Grades) - Number(right.Grades))
      || (Number(left.TemplateId) - Number(right.TemplateId)));
  if (!family.length || !Number(target.Index)) {
    return { ok: false, reason: 'codex-skill-chain-not-found', jobType };
  }
  const savedIds = String(active.skillScript || '').split(',')
    .map((value) => Math.floor(Number(value.trim()) || 0)).filter((id) => id > 0);
  const current = savedIds.map((id) => skillTemplates.get(id))
    .filter((skill) => skill && Number(skill.MasterType) === jobType
      && Number(skill.Index) === Number(target.Index))
    .sort((left, right) => (Number(right.Grades) - Number(left.Grades))
      || (Number(right.TemplateId) - Number(left.TemplateId)))[0] || null;
  const first = family[0];
  const expectedTemplateId = current
    ? Math.floor(Number(current.NextTemplateId) || 0)
    : Math.floor(Number(first.TemplateId) || 0);
  if (!expectedTemplateId || requestedTemplateId !== expectedTemplateId) {
    return { ok: false, reason: 'codex-skill-rank-not-next', jobType };
  }

  const prerequisiteIds = String(target.PreTemplateId || '').split(',')
    .map((value) => Math.floor(Number(value.trim()) || 0)).filter((id) => id > 0);
  if (prerequisiteIds.some((id) => !savedIds.includes(id))) {
    return { ok: false, reason: 'codex-skill-prerequisite-not-learned', jobType };
  }

  const costGold = nonNegativeInt(target.Parameter3);
  const currentGold = nonNegativeInt(account.gameState.gold);
  if (currentGold < costGold) return { ok: false, reason: 'insufficient-gold', jobType, costGold };

  const nextScript = [...new Set([
    ...savedIds.filter((id) => {
      const skill = skillTemplates.get(id);
      return !skill || !(Number(skill.MasterType) === jobType
        && Number(skill.Index) === Number(target.Index));
    }),
    requestedTemplateId,
  ])].join(',');
  const nextEntries = entries.map((entry) => entry.jobType === jobType
    ? { ...entry, skillScript: nextScript } : entry);
  const gameState = {
    ...account.gameState,
    gold: currentGold - costGold,
    extraJobs: nextEntries,
  };
  account.gameState = gameState;
  return {
    ok: true,
    changed: true,
    gameState,
    entries: nextEntries,
    response: {
      templateId: requestedTemplateId,
      index: Number(target.Index),
      resetResult: false,
      type: 2,
    },
    jobType,
    skillLevel: Number(active.jobLevel) || 0,
    templateId: requestedTemplateId,
    skillIndex: Number(target.Index),
    costGold,
    remainingGold: currentGold - costGold,
  };
}

function extraJobTotalLevel(entries) {
  return (Array.isArray(entries) ? entries : []).reduce((sum, entry) => (
    sum + nonNegativeInt(entry && entry.jobLevel)
  ), 0);
}

function extraJobActivationLimit(totalLevel, thresholds) {
  const configured = (Array.isArray(thresholds) ? thresholds : [])
    .map(nonNegativeInt).filter((value, index, values) => values.indexOf(value) === index)
    .sort((left, right) => left - right);
  const rows = configured.length ? configured : [0];
  return rows.filter((requiredLevel) => nonNegativeInt(totalLevel) >= requiredLevel).length;
}

function consumeExtraJobCost(gameState, row) {
  const costGold = nonNegativeInt(row && row.CostGold);
  const itemId = nonNegativeInt(row && row.CostItemId);
  const itemCount = nonNegativeInt(row && row.CostItemCount);
  const currentGold = nonNegativeInt(gameState && gameState.gold);
  const inventory = Array.isArray(gameState && gameState.inventory) ? gameState.inventory : [];
  if (currentGold < costGold) return { ok: false, reason: 'insufficient-gold' };
  if (itemCount > 0) {
    if (!itemId) return { ok: false, reason: 'invalid-cost-item' };
    const available = inventory.reduce((sum, item) => (
      Number(item && item.bagType || 1) === 1
        && Number(item && item.objectId || 0) === 0
        && Number(item && item.templateId) === itemId
        ? sum + nonNegativeInt(item && item.count) : sum
    ), 0);
    if (available < itemCount) return { ok: false, reason: 'insufficient-items' };
  }

  let nextInventory = inventory;
  if (itemCount > 0) {
    let remaining = itemCount;
    nextInventory = [];
    for (const item of inventory) {
      if (remaining > 0 && Number(item && item.bagType || 1) === 1
          && Number(item && item.objectId || 0) === 0
          && Number(item && item.templateId) === itemId) {
        const count = nonNegativeInt(item.count);
        const take = Math.min(count, remaining);
        remaining -= take;
        if (count > take) nextInventory.push({ ...item, count: count - take });
      } else nextInventory.push(item);
    }
  }

  return {
    ok: true,
    gameState: {
      ...(gameState || {}),
      gold: currentGold - costGold,
      inventory: nextInventory,
    },
    costGold,
    itemId: itemCount > 0 ? itemId : 0,
    itemCount,
  };
}

function performExtraJobOperation(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const op = Math.floor(Number(request && request.op) || 0);
  const jobType = Math.floor(Number(request && request.jobType) || 0);
  const classJob = Math.floor(Number(account.job) || 0);
  const allowedTypes = EXTRA_JOB_TYPES_BY_CLASS.get(classJob);
  if (![0, 1, 2].includes(op)) return { ok: false, reason: 'unsupported-operation', op, jobType };

  const entries = normalizedExtraJobs(account.gameState);
  if (op === 0) return { ok: true, changed: false, entries, op, jobType };
  if (!allowedTypes || !allowedTypes.includes(jobType)) {
    return { ok: false, reason: 'codex-class-mismatch', entries, op, jobType };
  }

  const rows = Array.isArray(options.rows) ? options.rows : [];
  const current = entries.find((entry) => entry.jobType === jobType) || null;
  const totalLevel = extraJobTotalLevel(entries);
  let nextLevel;
  let row;
  if (op === 1) {
    if (current) return { ok: false, reason: 'codex-already-active', entries, op, jobType };
    const maximumActive = extraJobActivationLimit(totalLevel, options.activeThresholds);
    if (entries.length >= maximumActive) {
      return { ok: false, reason: 'codex-activation-limit', entries, op, jobType, maximumActive };
    }
    nextLevel = 1;
  } else {
    if (!current) return { ok: false, reason: 'codex-not-active', entries, op, jobType };
    nextLevel = current.jobLevel + 1;
  }

  row = rows.find((candidate) => Number(candidate.JobType) === jobType
    && Number(candidate.JobLevel) === nextLevel);
  if (!row) return { ok: false, reason: 'codex-level-unavailable', entries, op, jobType, nextLevel };
  const requiredPlayerLevel = nonNegativeInt(row.NeedPlayerLevel);
  const requiredTotalLevel = nonNegativeInt(row.NeedTotalJobLevel);
  if (nonNegativeInt(account.grade) < requiredPlayerLevel) {
    return { ok: false, reason: 'character-level-required', entries, op, jobType, requiredPlayerLevel };
  }
  if (totalLevel < requiredTotalLevel) {
    return { ok: false, reason: 'total-codex-level-required', entries, op, jobType, requiredTotalLevel };
  }

  const charged = consumeExtraJobCost(account.gameState, row);
  if (!charged.ok) return { ...charged, entries, op, jobType };
  const nextEntries = current
    ? entries.map((entry) => entry.jobType === jobType
      ? { ...entry, jobLevel: nextLevel } : entry)
    : [...entries, { jobType, jobLevel: nextLevel, skillScript: '' }]
      .sort((left, right) => left.jobType - right.jobType);
  const gameState = { ...charged.gameState, extraJobs: nextEntries };
  return {
    ok: true,
    changed: true,
    entries: nextEntries,
    gameState,
    op,
    jobType,
    jobLevel: nextLevel,
    costGold: charged.costGold,
    itemId: charged.itemId,
    itemCount: charged.itemCount,
    inventoryChanged: charged.itemCount > 0,
    goldChanged: charged.costGold > 0,
  };
}

module.exports = {
  extraJobActivationLimit,
  extraJobEquipStatBonuses,
  extraJobSkillIds,
  extraJobTotalLevel,
  normalizedExtraJobs,
  normalizedExtraJobEquips,
  performExtraJobOperation,
  performExtraJobEquipOperation,
  performExtraJobSkillUpgrade,
};
