'use strict';

const { clampCurrency } = require('./currencies');

const PLAYER_BAG_TYPE = 1;
const DEFAULT_PLAYER_BAG_CAPACITY = 100;
const ATTRIBUTES = Object.freeze({
  1: 'Power', 2: 'Agility', 3: 'Intellect', 4: 'Physique', 5: 'Captain',
  6: 'Attack', 7: 'Defence', 8: 'MagicAttack', 9: 'MagicDefence', 10: 'Live',
  11: 'Conat', 12: 'ForceHit', 13: 'Parry', 14: 'FireResi', 15: 'WaterResi',
  16: 'WindResi', 17: 'ElectResi', 18: 'DarkResi', 19: 'LightResi',
  20: 'ReduceResi', 21: 'Tenacity', 22: 'Strength', 23: 'DefensePenetration',
  24: 'CriticalResistance', 25: 'ParryPenetration',
});

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function cloneInventory(gameState) {
  return (Array.isArray(gameState && gameState.inventory) ? gameState.inventory : [])
    .map((item) => ({ ...item }));
}

function firstTemplateByType(templateRows) {
  const result = new Map();
  for (const row of templateRows || []) {
    if (Number(row.Call) !== 1 || result.has(Number(row.Type))) continue;
    result.set(Number(row.Type), row);
  }
  return result;
}

function defaultRareWeaponInfo(templateRows) {
  return [...firstTemplateByType(templateRows).values()].map((row) => ({
    tempId: int(row.TemplateId),
    type: int(row.Type),
    level: -1,
    index: -1,
    holePos: -1,
  })).sort((left, right) => left.type - right.type);
}

function normalizeRareWeaponInfo(gameState, templateRows) {
  const defaults = defaultRareWeaponInfo(templateRows);
  const saved = Array.isArray(gameState && gameState.rareWeaponInfo)
    ? gameState.rareWeaponInfo : [];
  const savedByType = new Map(saved.filter((entry) => entry && Number.isInteger(Number(entry.type)))
    .map((entry) => [int(entry.type), entry]));
  return defaults.map((base) => {
    const entry = savedByType.get(base.type);
    if (!entry) return base;
    return {
      tempId: int(entry.tempId, base.tempId),
      type: base.type,
      level: int(entry.level, -1),
      index: int(entry.index, -1),
      holePos: int(entry.holePos, -1),
    };
  });
}

function rareWeaponMainSnapshot(account, templateRows) {
  return { info: normalizeRareWeaponInfo(account && account.gameState, templateRows) };
}

function normalizeRareWeaponDraws(gameState) {
  const saved = Array.isArray(gameState && gameState.rareWeaponDraws)
    ? gameState.rareWeaponDraws : [];
  return saved.filter((entry) => entry && Number.isInteger(Number(entry.tempId)))
    .map((entry) => ({
      tempId: int(entry.tempId),
      finishTime: int(entry.finishTime),
      finish: Boolean(entry.finish),
      get: Boolean(entry.get),
      guaranteedVal: Math.max(0, int(entry.guaranteedVal)),
      rewards: Array.isArray(entry.rewards) ? entry.rewards.map((reward) => ({
        itemId: int(reward && reward.itemId),
        amount: Math.max(0, int(reward && reward.amount)),
      })).filter((reward) => reward.itemId > 0 && reward.amount > 0) : [],
    }));
}

function rareWeaponDrawSnapshot(account) {
  const state = account && account.gameState || {};
  return {
    info: normalizeRareWeaponDraws(state).map(({ tempId, finishTime, finish, get, guaranteedVal }) => ({
      tempId, finishTime, finish, get, guaranteedVal,
    })),
    drawPoint: Math.max(0, int(state.rareWeaponDrawPoint)),
    specialDrawPoint: Math.max(0, int(state.rareWeaponSpecialDrawPoint)),
  };
}

function parsePairs(value, separator = '|') {
  return String(value || '').split(separator).filter(Boolean).map((part) => {
    const [first, second] = part.split(',').map(Number);
    return { first, second };
  }).filter((entry) => Number.isInteger(entry.first) && entry.first > 0
    && Number.isFinite(entry.second) && entry.second > 0);
}

function consumeCosts(inventory, costs) {
  const required = new Map();
  for (const cost of costs || []) {
    const itemId = int(cost.itemId);
    const count = Math.max(0, int(cost.count));
    if (!itemId || !count) continue;
    required.set(itemId, (required.get(itemId) || 0) + count);
  }
  for (const [itemId, count] of required) {
    const available = inventory.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
      && Number(item.objectId) === 0 && Number(item.templateId) === itemId)
      .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
    if (available < count) return { ok: false, reason: 'not-enough-materials', inventory };
  }
  for (const [itemId, amount] of required) {
    let remaining = amount;
    const stacks = inventory.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
      && Number(item.objectId) === 0 && Number(item.templateId) === itemId)
      .sort((left, right) => Number(Boolean(right.bind)) - Number(Boolean(left.bind)));
    for (const item of stacks) {
      if (!remaining) break;
      const used = Math.min(remaining, Math.max(0, int(item.count)));
      item.count = int(item.count) - used;
      remaining -= used;
    }
  }
  for (let index = inventory.length - 1; index >= 0; index -= 1) {
    if (int(inventory[index].count) <= 0) inventory.splice(index, 1);
  }
  return { ok: true, inventory };
}

function addRewardItems(inventory, rewards, itemTemplates, capacity = DEFAULT_PLAYER_BAG_CAPACITY) {
  const items = inventory.map((item) => ({ ...item }));
  const usedPositions = new Set(items.filter((item) => Number(item.bagType ?? PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
    && Number(item.objectId) === 0).map((item) => int(item.pos, -1)));
  let nextId = items.reduce((max, item) => Math.max(max, int(item.id)), 0) + 1;
  for (const reward of rewards || []) {
    const templateId = int(reward.itemId);
    let remaining = Math.max(0, int(reward.amount));
    const template = itemTemplates.get(templateId);
    if (!template || remaining <= 0) return { ok: false, reason: 'reward-template-missing', inventory };
    const maxCount = Math.max(1, int(template.MaxCount, 99));
    for (const stack of items) {
      if (Number(stack.bagType ?? PLAYER_BAG_TYPE) !== PLAYER_BAG_TYPE || Number(stack.objectId) !== 0
        || Number(stack.templateId) !== templateId || Boolean(stack.bind)) continue;
      const added = Math.min(remaining, Math.max(0, maxCount - int(stack.count)));
      stack.count = int(stack.count) + added;
      remaining -= added;
      if (remaining <= 0) break;
    }
    while (remaining > 0) {
      let position = -1;
      for (let candidate = 0; candidate < capacity; candidate += 1) {
        if (!usedPositions.has(candidate)) { position = candidate; break; }
      }
      if (position < 0) return { ok: false, reason: 'bag-full', inventory };
      const added = Math.min(remaining, maxCount);
      items.push({ id: nextId++, templateId, count: added, bagType: PLAYER_BAG_TYPE, objectId: 0, pos: position, bind: false });
      usedPositions.add(position);
      remaining -= added;
    }
  }
  return { ok: true, inventory: items };
}

function fail(reason, info, inventory, gold) {
  return { ok: false, changed: false, reason, info, inventory, gold };
}

function performRareWeaponOperation(account, request, config = {}) {
  const gameState = account && account.gameState || {};
  const templates = config.templates || [];
  const templateById = config.templateById || new Map(templates.map((row) => [int(row.TemplateId), row]));
  const upgrades = config.upgrades || [];
  const holes = config.holes || [];
  const info = normalizeRareWeaponInfo(gameState, templates);
  const inventory = cloneInventory(gameState);
  const gold = Math.max(0, int(gameState.gold));
  if (!account || int(account.grade) < 81) return fail('level-locked', info, inventory, gold);
  const op = int(request && request.op);
  const type = int(request && request.type);
  const pos = int(request && request.pos, -1);
  const entry = info.find((item) => item.type === type);
  if (!entry) return fail('weapon-type-not-found', info, inventory, gold);

  const consume = (costs) => consumeCosts(inventory, costs);
  if (op === 1) {
    const current = templateById.get(entry.tempId);
    if (!current || int(current.Type) !== type) return fail('weapon-template-invalid', info, inventory, gold);
    if (entry.level < 0) {
      if (int(current.Call) !== 1) return fail('activation-template-invalid', info, inventory, gold);
      const consumed = consume(parsePairs(current.CostItem).map(({ first, second }) => ({ itemId: first, count: second })));
      if (!consumed.ok) return fail(consumed.reason, info, inventory, gold);
      entry.level = 0;
    } else {
      const next = templateById.get(int(current.NextTemplateId));
      if (!next || int(next.Type) !== type) return fail('maximum-star', info, inventory, gold);
      const price = Math.max(0, int(next.Gold));
      if (gold < price) return fail('not-enough-gold', info, inventory, gold);
      const consumed = consume(parsePairs(next.CostItem).map(({ first, second }) => ({ itemId: first, count: second })));
      if (!consumed.ok) return fail(consumed.reason, info, inventory, gold);
      entry.tempId = int(next.TemplateId);
      return {
        ok: true, changed: true, action: 'advance', info, inventory, gold: gold - price,
        goldSpent: price, rareWeaponState: info,
      };
    }
    return { ok: true, changed: true, action: 'activate', info, inventory, gold, rareWeaponState: info };
  }

  if (op === 2) {
    if (entry.level < 0) return fail('weapon-not-activated', info, inventory, gold);
    const current = templateById.get(entry.tempId);
    if (!current || entry.level >= int(current.Levelmax)) return fail('maximum-level', info, inventory, gold);
    const nextLevel = entry.level + 1;
    const costRow = upgrades.find((row) => int(row.Type) === type && int(row.Level) === nextLevel);
    if (!costRow) return fail('upgrade-config-missing', info, inventory, gold);
    const price = Math.max(0, int(costRow.UpGold));
    if (gold < price) return fail('not-enough-gold', info, inventory, gold);
    const consumed = consume([{ itemId: int(costRow.UpItem), count: int(costRow.UpItemNum) }]);
    if (!consumed.ok) return fail(consumed.reason, info, inventory, gold);
    entry.level = nextLevel;
    return {
      ok: true, changed: true, action: 'upgrade', info, inventory, gold: gold - price,
      goldSpent: price, rareWeaponState: info,
    };
  }

  if (op === 3) {
    if (entry.level < 0) return fail('weapon-not-activated', info, inventory, gold);
    if (entry.holePos >= 0) return fail('socketed-weapon-cannot-equip', info, inventory, gold);
    if (pos === -1) {
      if (entry.index < 0) return fail('weapon-not-equipped', info, inventory, gold);
      entry.index = -1;
    } else {
      if (pos !== 0) {
        const unlockedGuards = Array.isArray(gameState.guardMasteryGuards) ? gameState.guardMasteryGuards : [];
        if (!unlockedGuards.some((guard) => int(guard && guard.guardId) === pos)) {
          return fail('guard-not-unlocked', info, inventory, gold);
        }
      }
      for (const other of info) {
        if (other.type !== type && other.index === pos) other.index = -1;
      }
      entry.index = pos;
    }
    return { ok: true, changed: true, action: 'equip', info, inventory, gold, rareWeaponState: info };
  }

  if (op === 4) {
    if (pos === -1) {
      if (entry.holePos < 0) return fail('weapon-not-socketed', info, inventory, gold);
      entry.holePos = -1;
      return { ok: true, changed: true, action: 'remove-hole', info, inventory, gold, rareWeaponState: info };
    }
    const targetType = Math.floor(pos / 10);
    const slotIndex = pos % 10;
    const target = info.find((item) => item.type === targetType);
    const targetTemplate = target && templateById.get(target.tempId);
    const hole = holes.find((row) => int(row.TemplateId) === slotIndex);
    if (!target || !targetTemplate || !hole || slotIndex <= 0) return fail('hole-not-found', info, inventory, gold);
    if (entry.level < 0 || target.level < 0) return fail('weapon-not-activated', info, inventory, gold);
    if (entry.type === targetType) return fail('cannot-socket-weapon-into-itself', info, inventory, gold);
    if (entry.index !== -1) return fail('equipped-weapon-cannot-be-socketed', info, inventory, gold);
    if (entry.holePos >= 0) return fail('weapon-already-socketed', info, inventory, gold);
    if (int(targetTemplate.Star) < int(hole.Property1)) return fail('hole-locked', info, inventory, gold);
    if (info.some((other) => other.type !== type && other.holePos === pos)) {
      return fail('hole-occupied', info, inventory, gold);
    }
    entry.holePos = pos;
    return { ok: true, changed: true, action: 'socket', info, inventory, gold, rareWeaponState: info };
  }

  if (op === 5) {
    // The bundled 4.2 client sends the Rare Weapon Reset as op=5, with
    // pos=0 for the level-only reset and pos=1 for the full level/star reset.
    if (config.allowReset === false) return fail('unsupported-operation', info, inventory, gold);
    if (entry.level < 0) return fail('weapon-not-activated', info, inventory, gold);
    if (pos !== 0 && pos !== 1) return fail('invalid-reset-type', info, inventory, gold);
    const current = templateById.get(entry.tempId);
    const baseTemplate = firstTemplateByType(templates).get(type);
    if (!current || int(current.Type) !== type || !baseTemplate) {
      return fail('weapon-template-invalid', info, inventory, gold);
    }

    const ratioRow = parsePairs(config.recycleRatio)[0];
    if (pos === 0 && (!ratioRow || ratioRow.first < 0 || ratioRow.second < 0)) {
      return fail('reset-config-missing', info, inventory, gold);
    }
    const resetCosts = new Map();
    let resetGold = 0;
    const addCosts = (pairs) => {
      for (const { first, second } of pairs) {
        resetCosts.set(first, (resetCosts.get(first) || 0) + second);
      }
    };

    for (let level = 1; level <= entry.level; level += 1) {
      const row = upgrades.find((candidate) => int(candidate.Type) === type
        && int(candidate.Level) === level);
      if (!row) return fail('reset-config-missing', info, inventory, gold);
      resetGold += Math.max(0, int(row.UpGold));
      if (int(row.UpItem) > 0 && int(row.UpItemNum) > 0) {
        resetCosts.set(int(row.UpItem), (resetCosts.get(int(row.UpItem)) || 0)
          + int(row.UpItemNum));
      }
    }

    if (pos === 1) {
      const currentStar = Math.max(0, int(current.Star));
      for (let star = 1; star <= currentStar; star += 1) {
        const row = templates.find((candidate) => int(candidate.Type) === type
          && int(candidate.Star) === star);
        if (!row) return fail('reset-config-missing', info, inventory, gold);
        resetGold += Math.max(0, int(row.Gold));
        addCosts(parsePairs(row.CostItem));
      }
    }

    const refundGoldPercent = pos === 0 ? Math.max(0, int(ratioRow.first)) : 100;
    const refundItemPercent = pos === 0 ? Math.max(0, int(ratioRow.second)) : 100;

    if (pos === 1) {
      const resetPay = parsePairs(config.recyclePay)
        .map(({ first, second }) => ({ itemId: first, count: second }));
      if (!resetPay.length) return fail('reset-config-missing', info, inventory, gold);
      const paid = consume(resetPay);
      if (!paid.ok) return fail('not-enough-reset-scroll', info, inventory, gold);
    }

    const refunds = [...resetCosts].map(([itemId, amount]) => ({
      itemId,
      amount: Math.ceil(amount * refundItemPercent / 100),
    })).filter((reward) => reward.amount > 0);
    const refunded = addRewardItems(inventory, refunds, config.itemTemplates,
      config.bagCapacity);
    if (!refunded.ok) return fail(refunded.reason, info, inventory, gold);

    entry.level = 0;
    if (pos === 1) {
      entry.tempId = int(baseTemplate.TemplateId);
      // A full star reset can lock sockets again. Keep the donor weapons and
      // clear only the socket assignments that the reset template cannot open.
      for (const donor of info) {
        if (donor.type === type || donor.holePos < 0
            || Math.floor(donor.holePos / 10) !== type) continue;
        const slot = donor.holePos % 10;
        const hole = holes.find((row) => int(row.TemplateId) === slot);
        if (!hole || int(hole.Property1) > int(baseTemplate.Star)) donor.holePos = -1;
      }
    }

    const goldRefunded = Math.ceil(resetGold * refundGoldPercent / 100);
    return {
      ok: true, changed: true, action: pos === 0 ? 'reset-level' : 'reset-full',
      // Clamp the refunded gold to the safe currency cap (never over INT32_MAX).
      info, inventory: refunded.inventory, gold: clampCurrency(gold + goldRefunded),
      goldRefunded, rareWeaponState: info,
    };
  }

  return fail('unsupported-operation', info, inventory, gold);
}

function performRareWeaponDrawOperation(account, request, config = {}) {
  const gameState = account && account.gameState || {};
  const controls = config.controls || [];
  const gachaSets = config.gachaSets || [];
  const itemTemplates = config.itemTemplates || new Map();
  const inventory = cloneInventory(gameState);
  const info = normalizeRareWeaponDraws(gameState);
  if (!account || int(account.grade) < 81) return { ok: false, reason: 'level-locked', info, inventory };
  const op = int(request && request.op);
  const tempId = int(request && request.tempId);
  const existing = info.find((draw) => draw.tempId === tempId);
  if (op === 1) {
    const control = controls.find((row) => int(row.TemplateId) === tempId && int(row.Open) === 1);
    if (!control) return { ok: false, reason: 'draw-unavailable', info, inventory };
    if (int(request.payType) !== 0) return { ok: false, reason: 'unsupported-payment-mode', info, inventory };
    const times = int(request.times) === 10 ? 10 : 1;
    if (int(request.times) !== 0 && int(request.times) !== 1 && int(request.times) !== 10) {
      return { ok: false, reason: 'unsupported-draw-count', info, inventory };
    }
    if (existing && !existing.get) return { ok: false, reason: 'pending-reward', info, inventory };
    const cost = parsePairs(control.Cost).map(({ first, second }) => ({ itemId: first, count: second * times }));
    const consumed = consumeCosts(inventory, cost);
    if (!consumed.ok) return { ok: false, reason: consumed.reason, info, inventory };
    const rewardRows = new Map(gachaSets.map((row) => [int(row.TemplateId), row]));
    const box = parsePairs(control.GachaBox).map(({ first, second }) => ({ templateId: first, weight: second }));
    const poolWeights = parsePairs(control.PoolRandom).map(({ first, second }) => ({ poolId: first, weight: second }));
    const pickFromPool = (poolId) => weightedPick(box.filter((entry) => {
      const reward = rewardRows.get(entry.templateId);
      return reward && int(reward.PoolId) === int(poolId);
    }), config.random || Math.random);
    const pity = parsePairs(control.PityCounter)[0] || { first: 0, second: 0 };
    const oldGuarantee = Math.max(0, int(gameState.rareWeaponGachaGuarantees
      && gameState.rareWeaponGachaGuarantees[tempId]));
    let guaranteedVal = oldGuarantee;
    const rewards = [];
    for (let draw = 0; draw < times; draw += 1) {
      let choice = null;
      if (pity.first && pity.second && guaranteedVal + 1 >= pity.second) {
        choice = pickFromPool(pity.first);
      }
      if (!choice && poolWeights.length) {
        const selectedPool = weightedPick(poolWeights, config.random || Math.random);
        if (selectedPool) choice = pickFromPool(selectedPool.poolId);
      }
      if (!choice && !poolWeights.length) choice = weightedPick(box, config.random || Math.random);
      const reward = choice && rewardRows.get(choice.templateId);
      if (!reward || !itemTemplates.has(int(reward.ItemId)) || int(reward.Data) <= 0) {
        return { ok: false, reason: 'draw-reward-config-invalid', info, inventory };
      }
      rewards.push({ itemId: int(reward.ItemId), amount: int(reward.Data) });
      if (pity.first && int(reward.PoolId) === pity.first) guaranteedVal = 0;
      else guaranteedVal += 1;
    }
    const drawInfo = {
      tempId,
      finishTime: Math.max(0, Math.floor(Date.now() / 1000) - 1),
      finish: true,
      get: false,
      guaranteedVal,
      rewards,
    };
    if (existing) Object.assign(existing, drawInfo);
    else info.push(drawInfo);
    const guarantees = { ...(gameState.rareWeaponGachaGuarantees || {}), [tempId]: guaranteedVal };
    const poolType = int(control.Type);
    const previousDrawPoint = Math.max(0, int(gameState.rareWeaponDrawPoint));
    const previousSpecialDrawPoint = Math.max(0, int(gameState.rareWeaponSpecialDrawPoint));
    return {
      ok: true, changed: true, action: 'draw-start', info, inventory,
      rareWeaponDrawPoint: previousDrawPoint + ([4, 5].includes(poolType) ? times : 0),
      rareWeaponSpecialDrawPoint: previousSpecialDrawPoint + (poolType === 6 ? times : 0),
      rareWeaponGachaGuarantees: guarantees,
      showRewards: null,
    };
  }

  if (op === 2) {
    if (!existing || existing.get) return { ok: false, reason: 'no-pending-forge', info, inventory };
    if (existing.finish) return { ok: false, reason: 'draw-already-finished', info, inventory };
    return { ok: false, reason: 'draw-speed-unconfigured', info, inventory };
  }

  if (op === 3) {
    if (!existing || existing.get || !existing.finish) return { ok: false, reason: 'draw-not-ready', info, inventory };
    const added = addRewardItems(inventory, existing.rewards, itemTemplates,
      int(config.bagCapacity, DEFAULT_PLAYER_BAG_CAPACITY));
    if (!added.ok) return { ok: false, reason: added.reason, info, inventory };
    existing.get = true;
    return { ok: true, changed: true, action: 'draw-claim', info, inventory: added.inventory,
      showRewards: existing.rewards.map((reward) => ({ ...reward })) };
  }

  if (op === 4) {
    const special = int(request.payType) === 1;
    const pointIndex = special ? 1 : 0;
    const pointType = special ? 6 : 4;
    const pointPool = special
      ? controls.find((row) => int(row.Type) === pointType)
      : null;
    if (special && (!pointPool || int(pointPool.TemplateId) !== tempId)) {
      return { ok: false, reason: 'point-reward-pool-invalid', info, inventory };
    }
    if (!special && (int(request.payType) !== 0 || tempId !== 0)) {
      return { ok: false, reason: 'point-reward-pool-invalid', info, inventory };
    }

    const pointConfig = String(config.forgeChestExp || '').split(',').map((value) => int(value));
    const rewardConfig = String(config.forgeChestItem || '').split('|').map((pair) => {
      const [itemId, amount] = pair.split(',').map(Number);
      return { itemId: int(itemId), amount: int(amount) };
    });
    const threshold = pointConfig[pointIndex] || 0;
    const reward = rewardConfig[pointIndex];
    if (threshold <= 0 || !reward || reward.itemId <= 0 || reward.amount <= 0
        || !itemTemplates.has(reward.itemId)) {
      return { ok: false, reason: 'point-reward-config-invalid', info, inventory };
    }

    const pointStateKey = special ? 'rareWeaponSpecialDrawPoint' : 'rareWeaponDrawPoint';
    const points = Math.max(0, int(gameState[pointStateKey]));
    const claimCount = Math.floor(points / threshold);
    if (claimCount < 1) return { ok: false, reason: 'point-reward-not-ready', info, inventory };

    const rewards = [{ itemId: reward.itemId, amount: reward.amount * claimCount }];
    const added = addRewardItems(inventory, rewards, itemTemplates,
      int(config.bagCapacity, DEFAULT_PLAYER_BAG_CAPACITY));
    if (!added.ok) return { ok: false, reason: added.reason, info, inventory };

    return {
      ok: true, changed: true, action: 'point-reward-claim', info,
      inventory: added.inventory,
      rareWeaponDrawPoint: special ? Math.max(0, int(gameState.rareWeaponDrawPoint))
        : points - claimCount * threshold,
      rareWeaponSpecialDrawPoint: special ? points - claimCount * threshold
        : Math.max(0, int(gameState.rareWeaponSpecialDrawPoint)),
      showRewards: rewards,
    };
  }

  return { ok: false, reason: 'unsupported-operation', info, inventory };
}

function weightedPick(entries, random = Math.random) {
  const valid = (entries || []).filter((entry) => Number(entry.weight) > 0);
  const total = valid.reduce((sum, entry) => sum + Number(entry.weight), 0);
  if (!total) return null;
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
  let accumulated = 0;
  for (const entry of valid) {
    accumulated += Number(entry.weight);
    if (roll < accumulated) return entry;
  }
  return valid[valid.length - 1];
}

function propertyMap(value) {
  const result = new Map();
  for (const { first, second } of parsePairs(value)) result.set(first, second);
  return result;
}

function rareWeaponSelfProperties(weapon, templates, upgrades) {
  const template = templates.get(int(weapon && weapon.tempId));
  if (!template || int(weapon && weapon.level, -1) < 0) return new Map();
  const level = upgrades.get(`${int(weapon.type)}:${int(weapon.level)}`);
  const properties = propertyMap(level && level.ProId);
  for (const [attributeId, value] of propertyMap(template.Starpro)) {
    properties.set(attributeId, (properties.get(attributeId) || 0) + value);
  }
  return properties;
}

function rareWeaponResonanceRate(weapon, donor, resonanceRows = [], targetProfile = 0) {
  const profile = int(targetProfile, int(weapon && weapon.Profile));
  const level = Math.max(0, int(weapon && weapon.holeLevel));
  const socket = int(donor && donor.holePos, -1) % (10 * Math.max(1, int(weapon && weapon.type)));
  const usesHoleId = resonanceRows.some((row) => row && row.HoleId !== undefined);
  const isProfileScoped = resonanceRows.some((row) => row && row.Profile !== undefined);
  return resonanceRows.find((row) => int(row.Level) === level
    && int(usesHoleId ? row.HoleId : row.Number, -1) === socket
    && (!isProfileScoped || int(row.Profile, -1) === profile)) || null;
}

function rareWeaponTotalProperties(weapon, info, templates, upgrades, resonanceRows) {
  const properties = new Map();
  const add = (source, percent = 100) => {
    for (const [attributeId, value] of source) {
      properties.set(attributeId, (properties.get(attributeId) || 0)
        + Math.floor(value * percent / 100));
    }
  };
  for (const candidate of info) {
    if (candidate.type === weapon.type) {
      add(rareWeaponSelfProperties(candidate, templates, upgrades));
      continue;
    }
    if (candidate.level < 0 || candidate.holePos < 0
      || Math.floor(candidate.holePos / 10) !== weapon.type) continue;
    const targetProfile = int((templates.get(int(weapon.tempId)) || {}).Profile);
    const rate = rareWeaponResonanceRate(weapon, candidate, resonanceRows, targetProfile);
    if (rate) add(rareWeaponSelfProperties(candidate, templates, upgrades),
      Math.max(0, int(rate.AttrPercent)));
  }
  return properties;
}

function rareWeaponGuardFightCapacity(properties) {
  const value = (id) => Number(properties.get(id)) || 0;
  return Math.floor(value(6) + value(8) + value(7) + value(9) + Math.floor(value(10) / 5)
    + value(11) + value(12) + value(13)
    + 2 * value(23) + value(24) + value(25) + 3 * value(20)
    + 2 * (value(14) + value(15) + value(16) + value(17) + value(18) + value(19)));
}

function rareWeaponGuardCapacities(account, templateRows = [], upgradeRows = [], resonanceRows = []) {
  if (!account || int(account.grade) < 81) return {};
  const templates = new Map(templateRows.map((row) => [int(row.TemplateId), row]));
  const upgrades = new Map(upgradeRows.map((row) => [`${int(row.Type)}:${int(row.Level)}`, row]));
  const info = normalizeRareWeaponInfo(account.gameState || {}, templateRows);
  const capacities = {};
  for (const weapon of info) {
    if (weapon.level < 0 || weapon.index <= 0) continue;
    const properties = rareWeaponTotalProperties(weapon, info, templates, upgrades, resonanceRows);
    const guardId = String(weapon.index);
    capacities[guardId] = (capacities[guardId] || 0) + rareWeaponGuardFightCapacity(properties);
  }
  return capacities;
}

// The equipped weapon's own properties (self + resonance from weapons
// socketed into it) for a guard's battle payload. The capacity above is
// only the guard's displayed Battle Rating — without this the weapon's
// Attack/Defence/HP never reached the guard's strikes or its damage
// taken, so a maxed weapon on a guard changed the number on the panel
// and nothing in the fight. Same level-81 gate and slot rule as the
// capacities: the weapon must be activated (level >= 0) and equipped on
// this guard (index === guardId); the player's weapon (index 0) and
// unequipped weapons (index -1) contribute nothing here.
function rareWeaponBattlePropertiesForGuard(account, guardId, templateRows = [], upgradeRows = [], resonanceRows = []) {
  if (!account || int(account.grade) < 81 || int(guardId) <= 0) return new Map();
  const templates = new Map(templateRows.map((row) => [int(row.TemplateId), row]));
  const upgrades = new Map(upgradeRows.map((row) => [`${int(row.Type)}:${int(row.Level)}`, row]));
  const info = normalizeRareWeaponInfo(account.gameState || {}, templateRows);
  const weapon = info.find((entry) => entry.level >= 0 && entry.index === int(guardId));
  if (!weapon) return new Map();
  return rareWeaponTotalProperties(weapon, info, templates, upgrades, resonanceRows);
}

function rareWeaponPlayerOtherAddProperties(account, templateRows = [], upgradeRows = [], resonanceRows = [], baseRates = {}) {
  if (!account || int(account.grade) < 81) return {};
  const templates = new Map(templateRows.map((row) => [int(row.TemplateId), row]));
  const upgrades = new Map(upgradeRows.map((row) => [`${int(row.Type)}:${int(row.Level)}`, row]));
  const info = normalizeRareWeaponInfo(account.gameState || {}, templateRows);
  const rateKeys = {
    1: 'power', 2: 'agility', 3: 'intel', 4: 'physi', 5: 'captain',
    6: 'attack', 7: 'defence', 8: 'magicattack', 9: 'magicdefence', 10: 'live',
    11: 'conat', 12: 'forcehit', 13: 'parry', 14: 'fireResi', 15: 'waterResi',
    16: 'windResi', 17: 'electResi', 18: 'darkResi', 19: 'lightResi',
    20: 'reduceResi', 23: 'defensePenetration', 24: 'criticalResistance',
    25: 'parryPenetration',
  };
  const result = {};
  for (const weapon of info) {
    if (weapon.level < 0 || weapon.index !== 0) continue;
    const properties = rareWeaponTotalProperties(weapon, info, templates, upgrades, resonanceRows);
    for (const [attributeId, value] of properties) {
      const key = rateKeys[attributeId];
      if (!key) continue;
      const baseRate = Number(baseRates && baseRates[key]);
      if (!Number.isFinite(baseRate)) continue;
      result[attributeId] = (result[attributeId] || 0) - Math.floor(baseRate * value / 100);
    }
  }
  return result;
}

function rareWeaponBonuses(account, templateRows = [], upgradeRows = [], resonanceRows = []) {
  const result = {};
  if (!account || int(account.grade) < 81) return result;
  const templates = new Map(templateRows.map((row) => [int(row.TemplateId), row]));
  const upgrades = new Map(upgradeRows.map((row) => [`${int(row.Type)}:${int(row.Level)}`, row]));
  const info = normalizeRareWeaponInfo(account.gameState || {}, templateRows);
  const add = (source, percent = 100) => {
    for (const [attributeId, value] of source) {
      const key = ATTRIBUTES[attributeId];
      if (key) result[key] = (Number(result[key]) || 0) + Math.floor(value * percent / 100);
    }
  };
  for (const weapon of info) {
    if (weapon.level < 0 || weapon.index !== 0) continue;
    add(rareWeaponTotalProperties(weapon, info, templates, upgrades, resonanceRows));
  }
  return result;
}

// Audit Fase 6, §12: the equipped rare-weapon SKILLS for combat. Same equip
// rule as the attributes (P9): the player owns the weapon (level >= 0) and
// it is equipped on the player (index === 0, not on a guard), and the
// account passed the grade-81 unlock. The template is resolved by the
// weapon's tempId (TemplateId = Type*100 + Star); the type-based fallback
// covers saved entries whose tempId does not match any template row.
// The skill ids feed heroCombatSkillIdsForAccount, so the four weapon
// skills (50000031-50000096) reach the battle seeding / proc machinery.
function equippedRareWeaponSkillIds(account, templateRows = []) {
  if (!account || int(account.grade) < 81) return [];
  const templates = new Map(templateRows.map((row) => [int(row.TemplateId), row]));
  const byType = new Map();
  for (const row of templateRows) {
    const type = int(row.Type);
    if (!byType.has(type)) byType.set(type, row);
  }
  const info = normalizeRareWeaponInfo(account.gameState || {}, templateRows);
  const ids = [];
  for (const weapon of info) {
    if (weapon.level < 0 || weapon.index !== 0) continue;
    const row = templates.get(int(weapon.tempId))
      || byType.get(int(weapon.type));
    const skillId = row ? int(row.SkillId) : 0;
    if (skillId > 0) ids.push(skillId);
  }
  return [...new Set(ids)];
}

module.exports = {
  defaultRareWeaponInfo,
  rareWeaponMainSnapshot,
  rareWeaponDrawSnapshot,
  performRareWeaponOperation,
  performRareWeaponDrawOperation,
  rareWeaponBonuses,
  equippedRareWeaponSkillIds,
  rareWeaponGuardCapacities,
  rareWeaponBattlePropertiesForGuard,
  rareWeaponPlayerOtherAddProperties,
  parsePairs,
  consumeCosts,
  addRewardItems,
  weightedPick,
};
