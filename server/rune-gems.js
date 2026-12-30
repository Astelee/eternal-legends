'use strict';

const RUNE_BAG_TYPE = 25;
const RUNE_EQUIPMENT_BAG_TYPE = 26;
const PLAYER_BAG_TYPE = 1;
const RUNE_HOLE_SLOT_COUNT = 5;
const RUNE_GEM_SHARD_ITEM_ID = -1000;
const RUNE_GEM_LOTTERY_DROP_ID = 300000;
const RUNE_GEM_PROTOCOL_MAX = 0x7fffffff;
const DEFAULT_RUNE_ENERGY = Object.freeze({ recoveryAmount: 10, recoveryMinutes: 30, naturalCap: 200, cost: 10 });

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function runeGemBagCapacity(gameState = {}, options = {}) {
  const base = Math.max(0, integer(options.baseBagCapacity, 80));
  const maximum = Math.max(base, integer(options.maximumBagCapacity, 160));
  const purchased = Math.max(0, integer(gameState.runeGemBagCount, 0));
  return Math.min(maximum, base + purchased);
}

function nextRuneBagPosition(inventory, gameState, options = {}) {
  const capacity = runeGemBagCapacity(gameState, options);
  const occupied = new Set((Array.isArray(inventory) ? inventory : [])
    .filter((item) => Number(item && item.bagType) === RUNE_BAG_TYPE
      && (Number(item && item.objectId) || 0) === 0)
    .map((item) => integer(item && item.pos, -1)));
  for (let pos = 0; pos < capacity; pos += 1) {
    if (!occupied.has(pos)) return pos;
  }
  return -1;
}

function nextPlayerBagPosition(inventory, options = {}) {
  const capacity = Math.max(0, integer(options.playerBagCapacity, 0));
  if (!capacity) return -1;
  const occupied = new Set((Array.isArray(inventory) ? inventory : [])
    .filter((item) => Number(item && (item.bagType ?? 1)) === 1
      && (Number(item && item.objectId) || 0) === 0)
    .map((item) => integer(item && item.pos, -1)));
  for (let pos = 0; pos < capacity; pos += 1) {
    if (!occupied.has(pos)) return pos;
  }
  return -1;
}

function returnRuneGemToInventory(item, inventory, gameState, options = {}) {
  const runeBagPos = nextRuneBagPosition(inventory, gameState, options);
  if (runeBagPos >= 0) {
    item.bagType = RUNE_BAG_TYPE;
    item.pos = runeBagPos;
  } else {
    const playerBagPos = nextPlayerBagPosition(inventory, options);
    if (playerBagPos < 0) return false;
    item.bagType = 1;
    item.pos = playerBagPos;
  }
  item.objectId = 0;
  return true;
}

function normalizedRuneHole(gameState, holeId) {
  const source = Array.isArray(gameState.runeHoles) ? gameState.runeHoles : [];
  const existing = source.find((entry) => Number(entry && entry.holeId) === holeId);
  const positions = Array.isArray(existing && existing.pos)
    ? existing.pos.map((value) => integer(value, 0))
    : String(existing && existing.pos || '').split(',').map((value) => integer(value, 0));
  return {
    ...(existing || {}),
    id: Math.max(1, integer(existing && existing.id, holeId)),
    holeId,
    exp: Math.max(0, integer(existing && existing.exp, 0)),
    grade: Math.max(0, integer(existing && existing.grade, 0)),
    skill: Math.max(0, integer(existing && existing.skill, 0)),
    pos: Array.from({ length: RUNE_HOLE_SLOT_COUNT }, (_, index) => {
      const value = positions[index];
      return Number.isSafeInteger(value) && value >= -1 ? value : 0;
    }),
    tempSkillId: Math.max(0, integer(existing && existing.tempSkillId, 0)),
  };
}

function validRuneGemTemplate(template, runeGemRows) {
  if (!template || Number(template.MasterType) !== 2) return false;
  return (Array.isArray(runeGemRows) ? runeGemRows : []).some((row) => (
    Number(row && row.Types) === Number(template.SonType)
      && Number(row && row.RuneGemTypes) === Number(template.Property1)
  ));
}

function normalizeRuneGemBag(account, options = {}) {
  if (!account || !account.gameState) return { changed: false, moved: [] };
  const source = Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [];
  const inventory = source.map((item) => ({ ...item }));
  const moved = [];
  let recoveredShards = 0;
  let runeNum = Math.max(0, Math.min(RUNE_GEM_PROTOCOL_MAX,
    integer(account.gameState.runeNum, 0)));
  for (const item of inventory) {
    if (integer(item && item.bagType, 1) !== 1
      || (integer(item && item.objectId, 0) || 0) !== 0) continue;
    if (Number(item && item.templateId) === RUNE_GEM_SHARD_ITEM_ID) {
      const stack = Math.max(0, integer(item.count, 0));
      const recovered = Math.min(stack, RUNE_GEM_PROTOCOL_MAX - runeNum);
      if (recovered > 0) {
        item.count = stack - recovered;
        runeNum += recovered;
        recoveredShards += recovered;
      }
      continue;
    }
    const template = options.itemTemplates && options.itemTemplates.get(Number(item.templateId));
    if (!validRuneGemTemplate(template, options.runeGemRows)) continue;
    const bagPosition = nextRuneBagPosition(inventory, account.gameState, options);
    if (bagPosition < 0) break;
    moved.push({
      id: integer(item.id, 0),
      templateId: integer(item.templateId, 0),
      fromPosition: integer(item.pos, -1),
      toPosition: bagPosition,
    });
    item.bagType = RUNE_BAG_TYPE;
    item.pos = bagPosition;
  }
  if (!moved.length && !recoveredShards) return { changed: false, moved: [], recoveredShards: 0 };
  const nextInventory = inventory.filter((item) => Number(item && item.templateId) !== RUNE_GEM_SHARD_ITEM_ID
    || Math.max(0, integer(item && item.count, 0)) > 0);
  account.gameState = {
    ...account.gameState,
    inventory: nextInventory,
    ...(recoveredShards > 0 ? { runeNum } : {}),
  };
  return { changed: true, moved, recoveredShards };
}

function runeGemFeatureOpenLevel(options = {}) {
  const levels = (Array.isArray(options.openLevels)
    ? options.openLevels
    : String(options.openLevels == null ? '' : options.openLevels).split(','))
    .map((value) => integer(typeof value === 'string' ? value.trim() : value, 0))
    .filter((value) => value > 0);
  return levels.length ? Math.min(...levels) : 35;
}

function runeEnergyConfig(options = {}) {
  const source = Array.isArray(options.energyConfig)
    ? options.energyConfig : String(options.energyConfig == null ? '' : options.energyConfig).split(',');
  return {
    recoveryAmount: Math.max(0, integer(options.recoveryAmount ?? source[0], DEFAULT_RUNE_ENERGY.recoveryAmount)),
    recoveryMs: Math.max(1, integer(options.recoveryMs, 0)
      || Math.max(1, integer(options.recoveryMinutes ?? source[1], DEFAULT_RUNE_ENERGY.recoveryMinutes)) * 60_000),
    naturalCap: Math.max(0, integer(options.naturalCap ?? source[2], DEFAULT_RUNE_ENERGY.naturalCap)),
    cost: Math.max(1, integer(options.energyCost, DEFAULT_RUNE_ENERGY.cost)),
    initialEnergy: Math.max(0, integer(options.initialEnergy, DEFAULT_RUNE_ENERGY.naturalCap)),
    progressPerDraw: Math.max(0, integer(options.progressPerDraw, 20)),
    progressCap: Math.max(1, integer(options.progressCap, 1000)),
  };
}

function runeGemEnergyItems(inventory, options = {}) {
  const templates = options.itemTemplates;
  const result = [];
  for (const item of Array.isArray(inventory) ? inventory : []) {
    if (integer(item && item.bagType, PLAYER_BAG_TYPE) !== PLAYER_BAG_TYPE
      || (integer(item && item.objectId, 0) || 0) !== 0) continue;
    const template = templates && typeof templates.get === 'function'
      ? templates.get(Number(item && item.templateId)) : null;
    if (Number(template && template.MasterType) !== 2 || Number(template && template.SonType) !== 402) continue;
    const energyPerItem = Math.max(0, integer(template && template.Property1, 0));
    const count = Math.max(0, integer(item && item.count, 0));
    if (energyPerItem <= 0 || count <= 0) continue;
    result.push({ item, energyPerItem, count });
  }
  return result;
}

function runeGemEnergyFromInventory(inventory, options = {}) {
  return runeGemEnergyItems(inventory, options).reduce((total, entry) => (
    Math.min(RUNE_GEM_PROTOCOL_MAX, total + entry.energyPerItem * entry.count)
  ), 0);
}

function consumeRuneGemEnergyItems(inventory, energyNeeded, options = {}) {
  const required = Math.max(0, integer(energyNeeded, 0));
  const nextInventory = (Array.isArray(inventory) ? inventory : []).map((item) => ({ ...item }));
  if (!required) return { ok: true, inventory: nextInventory, energyConsumed: 0, surplusEnergy: 0 };

  const energyItems = runeGemEnergyItems(nextInventory, options)
    .map((entry) => ({ ...entry, index: nextInventory.indexOf(entry.item) }))
    .sort((left, right) => right.energyPerItem - left.energyPerItem);
  const energyItemIndexes = new Set(energyItems.map((entry) => entry.index));
  let remaining = required;
  let energyConsumed = 0;
  for (const energyPerItem of [...new Set(energyItems.map((entry) => entry.energyPerItem))]) {
    for (const entry of energyItems.filter((candidate) => candidate.energyPerItem === energyPerItem)) {
      if (remaining < energyPerItem) continue;
      const units = Math.min(entry.count, Math.floor(remaining / energyPerItem));
      if (!units) continue;
      nextInventory[entry.index].count -= units;
      const amount = units * energyPerItem;
      energyConsumed += amount;
      remaining -= amount;
    }
  }

  if (remaining > 0) {
    const overpay = energyItems
      .filter((entry) => entry.energyPerItem >= remaining && nextInventory[entry.index].count > 0)
      .sort((left, right) => left.energyPerItem - right.energyPerItem)[0];
    if (!overpay) return { ok: false, inventory: nextInventory, energyConsumed: 0, surplusEnergy: 0 };
    nextInventory[overpay.index].count -= 1;
    energyConsumed += overpay.energyPerItem;
  }

  return {
    ok: true,
    inventory: nextInventory.filter((item, index) => !energyItemIndexes.has(index)
      || Math.max(0, integer(item && item.count, 0)) > 0),
    energyConsumed,
    surplusEnergy: Math.max(0, energyConsumed - required),
  };
}

function runeEnergySnapshot(gameState = {}, options = {}) {
  const now = Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now();
  const config = runeEnergyConfig(options);
  const hasEnergy = gameState.runePowerPoint !== undefined && gameState.runePowerPoint !== null;
  let energy = hasEnergy
    ? Math.max(0, Math.min(RUNE_GEM_PROTOCOL_MAX, integer(gameState.runePowerPoint, 0)))
    : Math.min(RUNE_GEM_PROTOCOL_MAX, config.initialEnergy);
  let updatedAt = integer(gameState.runePowerPointAt, now);
  if (!Number.isFinite(updatedAt) || updatedAt < 0 || updatedAt > now) updatedAt = now;

  if (energy >= config.naturalCap) {
    // Natural recovery pauses at the cap. Starting a new recovery clock when
    // energy is later spent gives the client a stable 30-minute countdown.
    updatedAt = now;
  } else if (config.recoveryAmount > 0) {
    const intervals = Math.floor((now - updatedAt) / config.recoveryMs);
    if (intervals > 0) {
      energy = Math.min(config.naturalCap, energy + intervals * config.recoveryAmount);
      updatedAt = energy >= config.naturalCap ? now : updatedAt + intervals * config.recoveryMs;
    }
  }

  const bagEnergyNum = runeGemEnergyFromInventory(gameState.inventory, options);
  return {
    gameState: { ...gameState, runePowerPoint: energy, runePowerPointAt: updatedAt },
    powerPointNum: Math.min(RUNE_GEM_PROTOCOL_MAX, energy + bagEnergyNum),
    storedPowerPointNum: energy,
    bagEnergyNum,
    runeChipNum: Math.max(0, Math.min(RUNE_GEM_PROTOCOL_MAX, integer(gameState.runeNum, 0))),
    runePointNum: Math.max(0, Math.min(runeEnergyConfig(options).progressCap - 1,
      integer(gameState.runePointNum, 0))),
    leftTime: energy >= config.naturalCap || config.recoveryAmount <= 0
      ? -1 : Math.max(1, Math.ceil((updatedAt + config.recoveryMs - now) / 1000)),
    config,
  };
}

function useRuneGemEnergy(account, request, template, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requiredLevel = runeGemFeatureOpenLevel(options);
  if (integer(account.grade, 1) < requiredLevel) {
    return { ok: false, reason: 'rune-gem-feature-locked', requiredLevel };
  }
  const position = integer(request && request.pos, -1);
  const count = integer(request && request.count, 1);
  const bagType = integer(request && request.bagType, 1);
  const inventory = Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [];
  const itemIndex = inventory.findIndex((entry) => integer(entry && entry.pos, -1) === position
    && integer(entry && entry.bagType, 1) === bagType && (integer(entry && entry.objectId, 0) || 0) === 0
    && Number(entry && entry.templateId) === Number(template && template.TemplateId));
  if (bagType !== 1 || itemIndex < 0) return { ok: false, reason: 'rune-energy-item-not-found' };
  const item = inventory[itemIndex];
  const available = Math.max(0, integer(item.count, 0));
  const energyPerItem = Math.max(0, integer(template && template.Property1, 0));
  if (!Number.isInteger(count) || count < 1 || count > available || energyPerItem <= 0) {
    return { ok: false, reason: 'insufficient-count' };
  }

  const snapshot = runeEnergySnapshot(account.gameState, options);
  const amountAdded = energyPerItem * count;
  const energy = Math.min(RUNE_GEM_PROTOCOL_MAX, snapshot.storedPowerPointNum + amountAdded);
  const nextInventory = inventory.map((entry) => ({ ...entry }));
  nextInventory[itemIndex].count = available - count;
  if (nextInventory[itemIndex].count === 0) nextInventory.splice(itemIndex, 1);
  account.gameState = {
    ...snapshot.gameState,
    inventory: nextInventory,
    runePowerPoint: energy,
    runePowerPointAt: energy >= snapshot.config.naturalCap
      ? (Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now())
      : snapshot.gameState.runePowerPointAt,
  };
  return {
    ok: true,
    changed: true,
    resource: 'rune-gem-energy',
    consumed: count,
    amountAdded,
    powerPointNum: runeEnergySnapshot(account.gameState, options).powerPointNum,
    gradeBefore: integer(account.grade, 1),
    gradeAfter: integer(account.grade, 1),
  };
}

function runeGemStrengthen(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requiredLevel = runeGemFeatureOpenLevel(options);
  if (integer(account.grade, 1) < requiredLevel) {
    return { ok: false, reason: 'rune-gem-feature-locked', requiredLevel };
  }
  const itemId = integer(request && request.id, 0);
  const position = integer(request && request.pos, -1);
  const bagType = integer(request && request.bagType, -1);
  const requested = integer(request && request.runeNum, 0);
  if (!itemId || position < 0 || ![RUNE_BAG_TYPE, RUNE_EQUIPMENT_BAG_TYPE].includes(bagType)
    || requested <= 0) return { ok: false, reason: 'invalid-rune-upgrade-request' };

  const inventory = (Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [])
    .map((item) => ({ ...item }));
  const item = inventory.find((entry) => Number(entry.id) === itemId
    && integer(entry.bagType, -1) === bagType
    && integer(entry.pos, -1) === position
    && (integer(entry.objectId, 0) || 0) === 0);
  if (!item) return { ok: false, reason: 'rune-gem-not-found' };
  const template = options.itemTemplates && options.itemTemplates.get(Number(item.templateId));
  if (!validRuneGemTemplate(template, options.runeGemRows)) {
    return { ok: false, reason: 'invalid-rune-gem-template' };
  }

  const rows = (Array.isArray(options.strengthenRows) ? options.strengthenRows : [])
    .filter((row) => Number(row && row.Types) === 200
      && Number(row && row.TemplateId) === Number(template.SonType))
    .sort((left, right) => Number(left.Grades) - Number(right.Grades));
  if (!rows.length) return { ok: false, reason: 'rune-upgrade-config-unavailable' };
  const currentGrade = Math.max(0, integer(item.strengthenGrade, 0));
  const maxGrade = Math.max(...rows.map((row) => integer(row.Grades, 0)));
  if (currentGrade >= maxGrade) return { ok: false, reason: 'rune-gem-maxed' };
  const shardBalance = Math.max(0, Math.min(RUNE_GEM_PROTOCOL_MAX, integer(account.gameState.runeNum, 0)));
  if (requested > shardBalance) return { ok: false, reason: 'insufficient-rune-shards', requiredCount: requested, currentCount: shardBalance };

  let grade = currentGrade;
  let exp = Math.max(0, integer(item.gp, 0));
  let remaining = Math.min(requested, shardBalance);
  let spent = 0;
  while (remaining > 0 && grade < maxGrade) {
    const nextRow = rows.find((row) => Number(row.Grades) === grade + 1);
    if (!nextRow) return { ok: false, reason: 'rune-upgrade-config-unavailable' };
    const threshold = Math.max(1, integer(nextRow.Data, 0));
    const needed = Math.max(0, threshold - exp);
    const use = Math.min(remaining, needed);
    exp += use;
    spent += use;
    remaining -= use;
    if (exp >= threshold) {
      grade += 1;
      exp = Math.max(0, exp - threshold);
    }
    if (use === 0 && grade < maxGrade) break;
  }
  if (!spent) return { ok: false, reason: 'rune-gem-maxed' };
  item.strengthenGrade = grade;
  item.gp = exp;
  account.gameState = {
    ...account.gameState,
    inventory,
    runeNum: shardBalance - spent,
  };
  return { ok: true, changed: true, item, spent, runeNum: shardBalance - spent, grade, exp, operation: 'strengthen' };
}

function runeGemResolveReward(item, options = {}) {
  const template = options.itemTemplates && options.itemTemplates.get(Number(item && item.templateId));
  if (!validRuneGemTemplate(template, options.runeGemRows)) return null;
  const baseTemplate = options.itemTemplates && options.itemTemplates.get(Number(template.Refresh));
  const baseProperty = Number(baseTemplate && baseTemplate.Property2);
  const property = Number(template.Property2);
  if (!(baseProperty > 0) || !(property >= 0)) return null;
  const strengthRows = Array.isArray(options.strengthenRows) ? options.strengthenRows : [];
  const sonType = Number(template.SonType);
  const grade = Math.max(0, integer(item && item.strengthenGrade, 0));
  let strengthenCost = 0;
  for (let level = 1; level <= grade; level += 1) {
    const row = strengthRows.find((entry) => Number(entry && entry.Types) === 200
      && Number(entry.TemplateId) === sonType && Number(entry.Grades) === level);
    if (!row) return null;
    strengthenCost += Math.max(0, integer(row.Data, 0));
  }
  const ratio = property / baseProperty;
  const percent = Math.max(0, Number(options.decomposePercent ?? 100));
  const reward = Math.floor((ratio + strengthenCost) * percent / 100);
  return Number.isSafeInteger(reward) && reward >= 0 ? reward : null;
}

function resolveRuneGems(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requiredLevel = runeGemFeatureOpenLevel(options);
  if (integer(account.grade, 1) < requiredLevel) {
    return { ok: false, reason: 'rune-gem-feature-locked', requiredLevel };
  }
  const positions = [...new Set(String(request && request.pos || '').split(',')
    .map((value) => value.trim()).filter(Boolean).map((value) => Number(value)))];
  if (!positions.length || positions.length > 160
    || positions.some((value) => !Number.isInteger(value) || value < 0)) {
    return { ok: false, reason: 'invalid-rune-resolve-position' };
  }
  const inventory = (Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [])
    .map((item) => ({ ...item }));
  const selected = [];
  let shardReward = 0;
  for (const pos of positions) {
    const index = inventory.findIndex((entry) => integer(entry && entry.pos, -1) === pos
      && integer(entry && entry.bagType, -1) === RUNE_BAG_TYPE
      && (integer(entry && entry.objectId, 0) || 0) === 0);
    if (index < 0) return { ok: false, reason: 'rune-gem-not-found', pos };
    const item = inventory[index];
    const reward = runeGemResolveReward(item, options);
    if (reward === null) return { ok: false, reason: 'rune-decompose-config-unavailable', pos };
    selected.push({ ...item, reward });
    shardReward += reward;
  }
  const oldShards = Math.max(0, Math.min(RUNE_GEM_PROTOCOL_MAX, integer(account.gameState.runeNum, 0)));
  if (!Number.isSafeInteger(shardReward) || oldShards + shardReward > RUNE_GEM_PROTOCOL_MAX) {
    return { ok: false, reason: 'rune-shard-limit' };
  }
  const removePositions = new Set(positions);
  account.gameState = {
    ...account.gameState,
    inventory: inventory.filter((item) => !(integer(item && item.bagType, -1) === RUNE_BAG_TYPE
      && (integer(item && item.objectId, 0) || 0) === 0 && removePositions.has(integer(item && item.pos, -1)))),
    runeNum: oldShards + shardReward,
  };
  return { ok: true, changed: true, operation: 'resolve', resolved: selected, shardReward, runeNum: oldShards + shardReward };
}

function lotteryStatus(account, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requiredLevel = runeGemFeatureOpenLevel(options);
  if (integer(account.grade, 1) < requiredLevel) return { ok: false, reason: 'rune-gem-feature-locked', requiredLevel };
  const snapshot = runeEnergySnapshot(account.gameState, options);
  account.gameState = snapshot.gameState;
  return { ok: true, changed: true, ...snapshot };
}

function chooseRuneGemDrop(dropRows, itemTemplates, runeGemRows, random = Math.random, highQuality = false) {
  let candidates = (Array.isArray(dropRows) ? dropRows : []).filter((row) => (
    Number(row && row.DropId) === RUNE_GEM_LOTTERY_DROP_ID
      && Number(row && row.Random) > 0
      && Number(row && row.Data) > 0
      && validRuneGemTemplate(itemTemplates && itemTemplates.get(Number(row.ItemId)), runeGemRows)
  ));
  if (highQuality) {
    const high = candidates.filter((row) => Number(itemTemplates.get(Number(row.ItemId)).Profile) >= 4);
    if (high.length) candidates = high;
  }
  const total = candidates.reduce((sum, row) => sum + Math.max(0, Number(row.Random) || 0), 0);
  if (!total) return null;
  const value = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
  let cursor = 0;
  for (const row of candidates) {
    cursor += Math.max(0, Number(row.Random) || 0);
    if (value < cursor) return row;
  }
  return candidates[candidates.length - 1] || null;
}

function freeRuneGemBagSlots(inventory, gameState, options = {}) {
  const capacity = runeGemBagCapacity(gameState, options);
  const occupied = new Set((Array.isArray(inventory) ? inventory : [])
    .filter((item) => integer(item && item.bagType, -1) === RUNE_BAG_TYPE
      && (integer(item && item.objectId, 0) || 0) === 0)
    .map((item) => integer(item && item.pos, -1))
    .filter((pos) => pos >= 0 && pos < capacity));
  return Math.max(0, capacity - occupied.size);
}

function drawRuneGems(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const requiredLevel = runeGemFeatureOpenLevel(options);
  if (integer(account.grade, 1) < requiredLevel) return { ok: false, reason: 'rune-gem-feature-locked', requiredLevel };
  const op = integer(request && request.op, 0);
  if (op === 1) return lotteryStatus(account, options);
  if (![2, 3].includes(op)) return { ok: false, reason: 'unsupported-rune-lottery-operation' };

  const gameState = account.gameState || {};
  const inventory = (Array.isArray(gameState.inventory) ? gameState.inventory : []).map((item) => ({ ...item }));
  const freeSlots = freeRuneGemBagSlots(inventory, gameState, options);
  const drawCount = Math.min(op === 2 ? 1 : 10, freeSlots);
  if (drawCount < 1) return { ok: false, reason: 'rune-gem-bag-full' };
  const snapshot = runeEnergySnapshot(gameState, options);
  const energyCost = drawCount * snapshot.config.cost;
  if (snapshot.powerPointNum < energyCost) {
    return { ok: false, reason: 'insufficient-rune-energy', requiredCount: energyCost, currentCount: snapshot.powerPointNum, status: snapshot };
  }
  const storedEnergyUsed = Math.min(snapshot.storedPowerPointNum, energyCost);
  const bagEnergyNeeded = energyCost - storedEnergyUsed;
  const consumedEnergy = consumeRuneGemEnergyItems(inventory, bagEnergyNeeded, options);
  if (!consumedEnergy.ok) {
    return { ok: false, reason: 'insufficient-rune-energy', requiredCount: energyCost, currentCount: snapshot.powerPointNum, status: snapshot };
  }
  const nextInventory = consumedEnergy.inventory;
  const drops = Array.isArray(options.dropRows) ? options.dropRows : [];
  const templates = options.itemTemplates;
  let progress = snapshot.runePointNum;
  let nextId = nextInventory.reduce((max, item) => Math.max(max, integer(item && item.id, 0)), 0) + 1;
  const rewards = [];
  const random = typeof options.random === 'function' ? options.random : Math.random;
  for (let index = 0; index < drawCount; index += 1) {
    progress += snapshot.config.progressPerDraw;
    const guaranteed = progress >= snapshot.config.progressCap;
    if (guaranteed) progress %= snapshot.config.progressCap;
    const row = chooseRuneGemDrop(drops, templates, options.runeGemRows, random, guaranteed);
    if (!row) return { ok: false, reason: 'rune-drop-table-unavailable' };
    const pos = nextRuneBagPosition(nextInventory, gameState, options);
    if (pos < 0) return { ok: false, reason: 'rune-gem-bag-full' };
    const item = {
      id: nextId++,
      templateId: Number(row.ItemId),
      count: Math.max(1, integer(row.Data, 1)),
      bagType: RUNE_BAG_TYPE,
      objectId: 0,
      pos,
      bind: Boolean(Number(row.IsBind)),
      strengthenGrade: 0,
      gp: 0,
      userId: integer(account.userId, 0),
    };
    nextInventory.push(item);
    rewards.push(item);
  }
  const now = Number.isFinite(Number(options.nowMs)) ? Math.floor(Number(options.nowMs)) : Date.now();
  account.gameState = {
    ...snapshot.gameState,
    inventory: nextInventory,
    runePowerPoint: snapshot.storedPowerPointNum - storedEnergyUsed + consumedEnergy.surplusEnergy,
    runePowerPointAt: snapshot.gameState.runePowerPointAt,
    runePointNum: progress,
  };
  return {
    ok: true,
    changed: true,
    operation: 'lottery',
    drawCount,
    energyCost,
    rewards,
    ...runeEnergySnapshot(account.gameState, { ...options, nowMs: now }),
  };
}

function unlockedRuneHole(gameState, grade, holeId, options = {}) {
  const levels = (Array.isArray(options.openLevels)
    ? options.openLevels
    : String(options.openLevels == null ? '' : options.openLevels).split(','))
    .map((value) => integer(typeof value === 'string' ? value.trim() : value, 0));
  if (!Number.isInteger(holeId) || holeId < 1 || holeId > levels.length
    || levels[holeId - 1] > integer(grade, 0)) return null;
  return normalizedRuneHole(gameState, holeId);
}

function commitRuneHoleAndInventory(account, hole, inventory) {
  const gameState = account.gameState || {};
  const holes = Array.isArray(gameState.runeHoles) ? gameState.runeHoles.slice() : [];
  const index = holes.findIndex((entry) => Number(entry && entry.holeId) === hole.holeId);
  const storedHole = { ...hole, pos: hole.pos.join(',') };
  if (index < 0) holes.push(storedHole);
  else holes[index] = storedHole;
  holes.sort((left, right) => Number(left.holeId) - Number(right.holeId));
  account.gameState = { ...gameState, runeHoles: holes, inventory };
}

function equipRuneGem(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const holeId = integer(request && request.runeId, 0);
  const slot = integer(request && request.runeIndex, 0);
  const templateId = integer(request && request.runeStoneId, 0);
  const sourcePos = integer(request && request.beginPos, -1);
  const hole = unlockedRuneHole(account.gameState, account.grade, holeId, options);
  if (!hole) return { ok: false, reason: 'rune-hole-locked', holeId };
  if (slot < 1 || slot > RUNE_HOLE_SLOT_COUNT) return { ok: false, reason: 'invalid-rune-position', holeId, slot };
  const positionState = hole.pos[slot - 1];
  if (positionState === 0) return { ok: false, reason: 'rune-position-locked', holeId, slot };
  if (!Number.isInteger(sourcePos) || sourcePos < 0) return { ok: false, reason: 'invalid-source-position', sourcePos };

  const inventory = (Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [])
    .map((item) => ({ ...item }));
  const replacedItem = positionState > 0
    ? inventory.find((item) => Number(item && item.id) === positionState
      && Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE
      && (Number(item && item.objectId) || 0) === 0)
    : null;
  if (positionState > 0 && !replacedItem) {
    return { ok: false, reason: 'equipped-rune-gem-not-found', holeId, slot, itemId: positionState };
  }
  const itemIndex = inventory.findIndex((item) => Number(item && item.bagType) === RUNE_BAG_TYPE
    && (Number(item && item.objectId) || 0) === 0
    && Number(item && item.pos) === sourcePos
    && Number(item && item.templateId) === templateId);
  if (itemIndex < 0) return { ok: false, reason: 'rune-gem-not-found', sourcePos, templateId };
  const template = options.itemTemplates && options.itemTemplates.get(templateId);
  if (!validRuneGemTemplate(template, options.runeGemRows)) {
    return { ok: false, reason: 'invalid-rune-gem-template', templateId };
  }
  if (Number(template.NeedGrades) > Number(account.grade)) {
    return { ok: false, reason: 'rune-gem-level-restricted', requiredLevel: Number(template.NeedGrades) || 0 };
  }
  const duplicateType = hole.pos.some((itemId, index) => {
    if (index === slot - 1 || itemId <= 0) return false;
    const equipped = inventory.find((item) => Number(item && item.id) === itemId
      && Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE
      && (Number(item && item.objectId) || 0) === 0);
    const equippedTemplate = equipped && options.itemTemplates
      && options.itemTemplates.get(Number(equipped.templateId));
    return validRuneGemTemplate(equippedTemplate, options.runeGemRows)
      && Number(equippedTemplate.Property1) === Number(template.Property1);
  });
  if (duplicateType) return { ok: false, reason: 'duplicate-rune-gem-type', holeId, slot };

  const source = inventory[itemIndex];
  const sourceCount = Math.max(0, integer(source.count, 0));
  if (sourceCount < 1) return { ok: false, reason: 'rune-gem-stack-empty' };
  const targetPos = (holeId - 1) * 10 + slot - 1;
  let equippedItem;
  if (sourceCount === 1) {
    source.bagType = RUNE_EQUIPMENT_BAG_TYPE;
    source.objectId = 0;
    source.pos = targetPos;
    equippedItem = source;
  } else {
    source.count = sourceCount - 1;
    const nextId = inventory.reduce((max, item) => Math.max(max, integer(item && item.id, 0)), 0) + 1;
    equippedItem = {
      ...source,
      id: nextId,
      count: 1,
      bagType: RUNE_EQUIPMENT_BAG_TYPE,
      objectId: 0,
      pos: targetPos,
    };
    inventory.push(equippedItem);
  }
  if (replacedItem) {
    // A replacement must preserve the old jewel. Prefer the dedicated Rune
    // Gem bag, but keep the replace action usable when that bag is full by
    // returning it to the regular inventory bag. The normal Realm-open
    // normalization will move it back into the Rune Gem bag if space opens.
    if (!returnRuneGemToInventory(replacedItem, inventory, account.gameState, options)) {
      return { ok: false, reason: 'rune-gem-bag-full' };
    }
  }
  hole.pos[slot - 1] = integer(equippedItem.id, 0);
  commitRuneHoleAndInventory(account, hole, inventory);
  return {
    ok: true,
    changed: true,
    hole,
    item: equippedItem,
    replacedItem: replacedItem || null,
    operation: replacedItem ? 'replace' : 'equip',
  };
}

function unloadRuneGem(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const holeId = integer(request && request.runeId, 0);
  const slot = integer(request && request.index, 0);
  const hole = unlockedRuneHole(account.gameState, account.grade, holeId, options);
  if (!hole) return { ok: false, reason: 'rune-hole-locked', holeId };
  if (slot < 1 || slot > RUNE_HOLE_SLOT_COUNT) return { ok: false, reason: 'invalid-rune-position', holeId, slot };
  const itemId = hole.pos[slot - 1];
  if (itemId <= 0) return { ok: false, reason: 'rune-position-empty', holeId, slot };

  const inventory = (Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [])
    .map((item) => ({ ...item }));
  const item = inventory.find((entry) => Number(entry && entry.id) === itemId
    && Number(entry && entry.bagType) === RUNE_EQUIPMENT_BAG_TYPE);
  if (!item) return { ok: false, reason: 'equipped-rune-gem-not-found', holeId, slot, itemId };
  if (!returnRuneGemToInventory(item, inventory, account.gameState, options)) {
    return { ok: false, reason: 'rune-gem-bag-full' };
  }
  hole.pos[slot - 1] = -1;
  commitRuneHoleAndInventory(account, hole, inventory);
  return { ok: true, changed: true, hole, item, operation: 'unload' };
}

module.exports = {
  DEFAULT_RUNE_ENERGY,
  RUNE_GEM_LOTTERY_DROP_ID,
  RUNE_GEM_PROTOCOL_MAX,
  RUNE_GEM_SHARD_ITEM_ID,
  RUNE_BAG_TYPE,
  RUNE_EQUIPMENT_BAG_TYPE,
  drawRuneGems,
  equipRuneGem,
  freeRuneGemBagSlots,
  lotteryStatus,
  normalizeRuneGemBag,
  nextRuneBagPosition,
  resolveRuneGems,
  returnRuneGemToInventory,
  runeEnergyConfig,
  runeEnergySnapshot,
  runeGemFeatureOpenLevel,
  runeGemBagCapacity,
  runeGemResolveReward,
  runeGemStrengthen,
  unloadRuneGem,
  useRuneGemEnergy,
};
