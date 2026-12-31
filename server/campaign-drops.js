'use strict';

const { SAFE_CURRENCY_CAP } = require('./currencies');

const CAMPAIGN_NODE_DROP_CONDITION = 22;
const CAMPAIGN_BATTLE_DROP_CONDITION = 4;
const CAMPAIGN_GOLD_ITEM_ID = -100;
const CAMPAIGN_RUNE_GEM_SHARD_ITEM_ID = -1000;

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function values(value) {
  return Array.isArray(value) ? value : String(value || '').split(',').filter(Boolean);
}

function selectCampaignNodeDrop(nodeId, dropConditions, dropItems, random = Math.random) {
  const id = Number(nodeId);
  const condition = rows(dropConditions).find((row) => (
    Number(row.CondictionType) === CAMPAIGN_NODE_DROP_CONDITION
    && values(row.Para2).some((candidate) => Number(candidate) === id)
  ));
  if (!condition) return null;

  const options = rows(dropItems)
    .filter((row) => Number(row.DropId) === Number(condition.DropId)
      && Number(row.Random) > 0)
    .map((row) => ({
      dropId: Number(row.DropId),
      itemId: Number(row.ItemId),
      count: Math.max(0, Math.floor(Number(row.Data) || 0)),
      weight: Number(row.Random),
      isBind: Boolean(Number(row.IsBind)),
    }))
    .filter((row) => row.count > 0 && Number.isFinite(row.weight));
  const totalWeight = options.reduce((sum, row) => sum + row.weight, 0);
  if (!options.length || totalWeight <= 0) return null;

  const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0)) * totalWeight;
  let cumulativeWeight = 0;
  for (const option of options) {
    cumulativeWeight += option.weight;
    if (roll < cumulativeWeight) return option;
  }
  return options[options.length - 1];
}

function selectWeightedDrop(items, random = Math.random, weightOf = (row) => row.weight) {
  const candidates = rows(items).filter((row) => Number(weightOf(row)) > 0);
  const totalWeight = candidates.reduce((sum, row) => sum + Number(weightOf(row)), 0);
  if (!candidates.length || totalWeight <= 0) return null;
  const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0)) * totalWeight;
  let cumulativeWeight = 0;
  return candidates.find((row) => {
    cumulativeWeight += Number(weightOf(row));
    return roll < cumulativeWeight;
  }) || candidates[candidates.length - 1];
}

function selectDropItemsById(dropId, dropItems, random = Math.random, selectionOptions = {}) {
  const options = rows(dropItems)
    .filter((row) => Number(row.DropId) === Number(dropId)
      && (Number(row.AppearType) === 1 || Number(row.Random) > 0))
    .map((row) => ({
      itemId: Number(row.ItemId),
      count: Math.max(0, Math.floor(Number(row.Data) || 0)),
      weight: Number(row.Random),
      appearType: Number(row.AppearType),
      isBind: Boolean(Number(row.IsBind)),
    }))
    .filter((row) => row.count > 0 && Number.isFinite(row.weight)
      && (row.appearType === 1 || row.weight > 0)
      && (typeof selectionOptions.isEligibleItem !== 'function'
        || selectionOptions.isEligibleItem(row.itemId)));
  const guaranteed = options.filter((row) => row.appearType === 1);
  // The release uses AppearType 2 for random gem packs and AppearType 4 for
  // weighted bags/cards. Both use Random as the selection weight. Type 1 rows
  // are guaranteed contents. Type 3 is an independent chance with the same
  // Random / 100,000 rate displayed by the shipped item tooltip. Mystery-box
  // tables include type 3; rejecting the whole table left these chests empty.
  const weighted = options.filter((row) => [2, 4].includes(row.appearType));
  const probabilistic = options.filter((row) => row.appearType === 3);
  if (options.length === 0 || options.some((row) => ![1, 2, 3, 4].includes(row.appearType))) return null;
  if (!guaranteed.length && !weighted.length && !probabilistic.length) return null;

  const selected = [...guaranteed];
  const totalWeight = weighted.reduce((sum, row) => sum + row.weight, 0);
  if (weighted.length && totalWeight > 0) {
    const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0)) * totalWeight;
    let cumulativeWeight = 0;
    const weightedDrop = weighted.find((row) => {
      cumulativeWeight += row.weight;
      return roll < cumulativeWeight;
    }) || weighted[weighted.length - 1];
    selected.push(weightedDrop);
  }

  for (const row of probabilistic) {
    const probability = Math.max(0, Math.min(1, row.weight / 100_000));
    const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0));
    if (roll < probability) selected.push(row);
  }

  if (!selected.length && selectionOptions.ensureAtLeastOne) {
    const fallback = selectWeightedDrop(options.filter((row) => row.itemId > 0
      || row.itemId === CAMPAIGN_GOLD_ITEM_ID), random);
    if (fallback) selected.push(fallback);
  }

  if (selectionOptions.ensureAtLeastOneVisible
    && typeof selectionOptions.isVisibleItem === 'function'
    && !selected.some((row) => row.itemId > 0 && selectionOptions.isVisibleItem(row.itemId))) {
    const fallback = selectWeightedDrop(
      options.filter((row) => row.itemId > 0 && selectionOptions.isVisibleItem(row.itemId)),
      random,
      (row) => row.appearType === 3 ? row.weight / 100_000 : row.weight / 1_000,
    );
    if (fallback) selected.push(fallback);
  }

  return selected.map(({ appearType, ...drop }) => drop);
}

function selectExplicitDropItemByRowId(dropId, dropItems, rowId) {
  const selectedRowId = Number(rowId);
  if (!Number.isInteger(selectedRowId) || selectedRowId <= 0) return null;
  const row = rows(dropItems).find((candidate) => Number(candidate.DropId) === Number(dropId)
    && Number(candidate.Id) === selectedRowId
    && Number(candidate.Random) > 0
    && Number(candidate.ItemId) > 0
    && Number(candidate.Data) > 0);
  if (!row) return null;
  return {
    itemId: Number(row.ItemId),
    count: Math.max(1, Math.floor(Number(row.Data) || 0)),
    isBind: Boolean(Number(row.IsBind)),
  };
}

function selectCampaignNodeDrops(nodeId, dropConditions, dropItems, random = Math.random, selectionOptions = {}) {
  const id = Number(nodeId);
  const condition = rows(dropConditions).find((row) => (
    Number(row.CondictionType) === CAMPAIGN_NODE_DROP_CONDITION
    && values(row.Para2).some((candidate) => Number(candidate) === id)
  ));
  if (!condition) return null;
  return selectDropItemsById(condition.DropId, dropItems, random, selectionOptions);
}

// Release campaign battle drops use condition type 4. The shipped client's
// item tooltip displays AppearType 3 rates as Random / 100,000 and type 4
// rates as Random / 1,000. Type 1 rows are guaranteed contents; probabilistic
// rows are rolled independently, matching the table's per-item rate display.
function selectCampaignBattleDrops(nodeId, dropConditions, dropItems, random = Math.random, selectionOptions = {}) {
  const id = Number(nodeId);
  const matchingConditions = rows(dropConditions).filter((row) => (
    [CAMPAIGN_BATTLE_DROP_CONDITION, 51].includes(Number(row.CondictionType))
    && values(row.Para2).some((candidate) => Number(candidate) === id)
  ));
  const condition = matchingConditions.find((row) => Number(row.CondictionType)
    === CAMPAIGN_BATTLE_DROP_CONDITION) || matchingConditions[0];
  if (!condition) return [];

  const options = rows(dropItems)
    .filter((row) => Number(row.DropId) === Number(condition.DropId))
    .map((row) => ({
      itemId: Math.floor(Number(row.ItemId)),
      count: Math.max(0, Math.floor(Number(row.Data) || 0)),
      appearType: Number(row.AppearType),
      chance: Number(row.Random),
      isBind: Boolean(Number(row.IsBind)),
    }))
    .filter((row) => row.count > 0 && Number.isInteger(row.itemId)
      && (row.itemId > 0 || row.itemId === CAMPAIGN_GOLD_ITEM_ID)
      && [1, 3, 4].includes(row.appearType));

  const selected = [];
  for (const option of options) {
    if (option.appearType === 1) {
      selected.push({ itemId: option.itemId, count: option.count, isBind: option.isBind });
      continue;
    }
    const denominator = option.appearType === 3 ? 100_000 : 1_000;
    const probability = Math.max(0, Math.min(1, option.chance / denominator));
    const roll = Math.max(0, Math.min(0.999999999999, Number(random()) || 0));
    if (roll < probability) {
      selected.push({ itemId: option.itemId, count: option.count, isBind: option.isBind });
    }
  }
  if (!selected.length && selectionOptions.ensureAtLeastOne) {
    const fallback = selectWeightedDrop(options, random, (row) => row.appearType === 3
      ? row.chance / 100_000 : row.chance / 1_000);
    if (fallback) {
      selected.push({ itemId: fallback.itemId, count: fallback.count, isBind: fallback.isBind });
    }
  }
  const combined = new Map();
  for (const drop of selected) {
    const key = `${drop.itemId}:${drop.isBind ? 1 : 0}`;
    const existing = combined.get(key);
    if (existing) existing.count += drop.count;
    else combined.set(key, { ...drop });
  }
  return [...combined.values()];
}

// Whether release data configures any battle drop for this node at all
// (condition type 4, or 51). The Elemental Forest road mobs have none —
// no type-4/51 row names 227102/227103/227105/227106 (nor their nightmare
// / hell twins) — so a battle roll for them is always empty and any chest
// shown for them is invented by the server-side fallback, not the data.
function hasCampaignBattleDropCondition(nodeId, dropConditions) {
  const id = Number(nodeId);
  return rows(dropConditions).some((row) => (
    [CAMPAIGN_BATTLE_DROP_CONDITION, 51].includes(Number(row.CondictionType))
    && values(row.Para2).some((candidate) => Number(candidate) === id)
  ));
}

function selectCampaignCompletionDrops(campaignId, dropConditions, dropItems, random = Math.random) {
  const id = Number(campaignId);
  const condition = rows(dropConditions).find((row) => Number(row.CondictionType) === 3
    && values(row.Para2).some((candidate) => Number(candidate) === id));
  if (!condition) return [];
  return selectDropItemsById(condition.DropId, dropItems, random) || [];
}

function campaignBattleDropPosition(drops, node) {
  if (!Array.isArray(drops) || drops.length === 0) return {};
  return {
    posX: Number(node && node.FixX) || 0,
    posY: Number(node && node.FixY) || 0,
  };
}

// BattleReportMsg.baseItem is rendered as regular item templates by the
// client. Gold uses a server-only pseudo item id (-100), so keep it out of
// that list and credit it as currency instead. Otherwise the map can show a
// chest whose only entry has no icon or name.
function splitCampaignBattleDrops(drops) {
  const visibleItems = [];
  let gold = 0;
  for (const drop of rows(drops)) {
    const itemId = Number(drop && drop.itemId);
    const count = Math.max(0, Math.floor(Number(drop && drop.count) || 0));
    if (!count) continue;
    if (itemId === CAMPAIGN_GOLD_ITEM_ID) gold += count;
    else if (Number.isInteger(itemId) && itemId > 0) visibleItems.push({ ...drop, count });
  }
  return { items: visibleItems, gold };
}

// The bundled map creates a temporary treasure chest from BattleReportMsg only
// when its item list can resolve each entry to a visible item template. Keep
// the server's chest payload and its pending claim record aligned with that
// same rule; positive IDs alone can still refer to hidden/malformed templates.
function campaignBattleClientVisibleDrops(drops, itemTemplates) {
  return rows(drops).filter((drop) => {
    const itemId = Math.floor(Number(drop && drop.itemId));
    const count = Math.floor(Number(drop && drop.count));
    if (!Number.isInteger(itemId) || itemId <= 0 || !Number.isInteger(count) || count <= 0) {
      return false;
    }
    const template = itemTemplates instanceof Map ? itemTemplates.get(itemId) : null;
    return Boolean(template && String(template.Icon || '').trim());
  });
}

// Campaign map nodes can also define an inline reward pool in Param5. Each
// pipe-delimited option is `rewardType,itemId,count,weight`; the Ultra release
// uses -300 for an item, -100 for Gold, and -500 for an empty outcome.
function selectCampaignNodeParamReward(node, random = Math.random) {
  const serialized = String(node && node.Param5 || '').trim();
  if (!serialized || serialized === '0') return null;
  const options = serialized.split('|').map((entry) => {
    const fields = entry.split(',').map(Number);
    if (fields.length !== 4 || fields.some((field) => !Number.isFinite(field))) return null;
    const [type, itemId, count, weight] = fields;
    if (![-100, -300, -500].includes(type) || weight <= 0) return null;
    if (type !== -500 && (!Number.isInteger(count) || count <= 0)) return null;
    if (type === -300 && (!Number.isInteger(itemId) || itemId <= 0)) return null;
    return {
      type,
      itemId: type === -100 ? CAMPAIGN_GOLD_ITEM_ID : type === -300 ? itemId : 0,
      count: type === -500 ? 0 : Math.floor(count),
      weight,
      isBind: false,
    };
  });
  if (options.length === 0 || options.some((option) => !option)) return null;
  // A -500 row is the release data's "empty chest" outcome. Do not expose an
  // empty reward panel to players: roll among the configured rewards instead.
  const rewardOptions = options.filter((option) => option.type !== -500);
  if (rewardOptions.length === 0) return null;
  const totalWeight = rewardOptions.reduce((sum, option) => sum + option.weight, 0);
  if (totalWeight <= 0) return null;
  const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0)) * totalWeight;
  let cumulativeWeight = 0;
  const selected = rewardOptions.find((option) => {
    cumulativeWeight += option.weight;
    return roll < cumulativeWeight;
  }) || rewardOptions[rewardOptions.length - 1];
  return {
    itemId: selected.itemId,
    count: selected.count,
    isBind: selected.isBind,
    weight: selected.weight,
  };
}

function grantCampaignDrop(account, drop, itemTemplates, bagCapacity = 100) {
  if (!account || !drop || !Number.isInteger(Number(drop.itemId))
    || !Number.isInteger(Number(drop.count)) || Number(drop.count) <= 0) {
    return { ok: false, reason: 'invalid-drop' };
  }
  const gameState = { ...(account.gameState || {}) };
  if (Number(drop.itemId) === CAMPAIGN_GOLD_ITEM_ID) {
    const gold = Math.max(0, Math.floor(Number(gameState.gold) || 0));
    gameState.gold = Math.min(0x7fffffff, gold + Math.floor(Number(drop.count)));
    account.gameState = gameState;
    return {
      ok: true,
      reward: { itemId: CAMPAIGN_GOLD_ITEM_ID, count: Math.floor(Number(drop.count)) },
    };
  }

  // The 4.1.12 release uses -400 for the player's regular Balens currency.
  // Several native collection milestones and reward mail paths use this ID.
  if (Number(drop.itemId) === -400) {
    const current = Math.max(0, Math.floor(Number(gameState.balens ?? gameState.point) || 0));
    const added = Math.floor(Number(drop.count));
    // Reject a Balens drop that would push the wallet over the safe cap
    // (never over INT32_MAX — the client black-screens at the absolute max).
    if (current + added > SAFE_CURRENCY_CAP) return { ok: false, reason: 'balens-limit' };
    gameState.balens = current + added;
    if (gameState.point !== undefined) gameState.point = current + added;
    account.gameState = gameState;
    return { ok: true, reward: { itemId: -400, count: added } };
  }

  // Guild Battle result rewards use the same negative template ID as the
  // player's Bound Balens wallet. Mail attachments must credit the wallet,
  // rather than creating a phantom inventory item.
  if (Number(drop.itemId) === -500) {
    const current = Math.max(0, Math.floor(Number(gameState.boundBalens ?? gameState.giftToken) || 0));
    // Clamp the bound-Balens drop to the safe cap (never over INT32_MAX).
    const next = Math.min(SAFE_CURRENCY_CAP, current + Math.floor(Number(drop.count)));
    gameState.boundBalens = next;
    if (gameState.giftToken !== undefined) gameState.giftToken = next;
    account.gameState = gameState;
    return { ok: true, reward: { itemId: -500, count: Math.floor(Number(drop.count)) } };
  }

  // Rune Gem drops use the release's server-only -1000 pseudo item. Keep the
  // shards in the Realm currency balance instead of creating an invisible bag
  // item with that ID.
  if (Number(drop.itemId) === CAMPAIGN_RUNE_GEM_SHARD_ITEM_ID) {
    const current = Math.max(0, Math.floor(Number(gameState.runeNum) || 0));
    const added = Math.floor(Number(drop.count));
    if (current + added > 0x7fffffff) return { ok: false, reason: 'rune-shard-limit' };
    gameState.runeNum = current + added;
    account.gameState = gameState;
    return {
      ok: true,
      reward: { itemId: CAMPAIGN_RUNE_GEM_SHARD_ITEM_ID, count: added },
    };
  }

  const templateId = Math.floor(Number(drop.itemId));
  const template = itemTemplates && itemTemplates.get(templateId);
  if (!template) return { ok: false, reason: 'item-template-missing', templateId };
  const inventory = Array.isArray(gameState.inventory)
    ? gameState.inventory.map((item) => ({ ...item })) : [];
  const capacity = Math.max(1, Math.floor(Number(bagCapacity) || 100));
  const count = Math.floor(Number(drop.count));
  const maxCount = Math.max(1, Math.floor(Number(template.MaxCount) || 99));
  let remaining = count;
  const playerItems = () => inventory.filter((item) => Number(item.bagType ?? 1) === 1
    && (Number(item.objectId) || 0) === 0);
  for (const item of playerItems()) {
    if (Number(item.templateId) !== templateId || Boolean(item.bind) !== Boolean(drop.isBind)) continue;
    const stackRoom = Math.max(0, maxCount - Math.max(0, Number(item.count) || 0));
    const amount = Math.min(stackRoom, remaining);
    if (amount > 0) {
      item.count = Math.max(0, Number(item.count) || 0) + amount;
      remaining -= amount;
    }
    if (!remaining) break;
  }

  const occupied = new Set(playerItems().map((item) => Number(item.pos))
    .filter((position) => Number.isInteger(position) && position >= 0));
  const nextId = () => inventory.reduce((highest, item) => (
    Math.max(highest, Number(item && item.id) || 0)
  ), 0) + 1;
  for (let position = 0; position < capacity && remaining > 0; position += 1) {
    if (occupied.has(position)) continue;
    const stack = Math.min(maxCount, remaining);
    inventory.push({
      id: nextId(),
      templateId,
      count: stack,
      bagType: 1,
      objectId: 0,
      pos: position,
      bind: Boolean(drop.isBind),
    });
    occupied.add(position);
    remaining -= stack;
  }
  if (remaining > 0) return { ok: false, reason: 'bag-full', templateId };
  gameState.inventory = inventory;
  account.gameState = gameState;
  return {
    ok: true,
    reward: { itemId: templateId, count },
  };
}

function grantCampaignDrops(account, drops, itemTemplates, bagCapacity = 100, consumeItems = []) {
  if (!account || !Array.isArray(drops) || drops.length === 0
    || !Array.isArray(consumeItems)) return { ok: false, reason: 'invalid-reward-transaction' };
  const working = { gameState: { ...(account.gameState || {}) } };
  let inventory = Array.isArray(working.gameState.inventory)
    ? working.gameState.inventory.map((item) => ({ ...item })) : [];
  const isPlayerBagItem = (item) => Number(item?.bagType ?? 1) === 1
    && (Number(item && item.objectId) || 0) === 0;

  for (const consumed of consumeItems) {
    const templateId = Math.floor(Number(consumed && consumed.itemId));
    let remaining = Math.floor(Number(consumed && consumed.count));
    if (!Number.isInteger(templateId) || templateId <= 0 || remaining <= 0) {
      return { ok: false, reason: 'invalid-consume-item' };
    }
    const matches = inventory.map((item, index) => ({ item, index }))
      .filter(({ item }) => isPlayerBagItem(item) && Number(item.templateId) === templateId);
    const available = matches.reduce((sum, entry) => sum + Math.max(0, Number(entry.item.count) || 0), 0);
    if (available < remaining) return { ok: false, reason: 'required-item-missing', templateId };
    for (const { item, index } of matches) {
      const take = Math.min(Math.max(0, Number(item.count) || 0), remaining);
      if (take <= 0) continue;
      item.count = Math.max(0, Number(item.count) || 0) - take;
      remaining -= take;
      if (item.count === 0) inventory[index] = null;
      if (remaining === 0) break;
    }
    inventory = inventory.filter(Boolean);
  }
  working.gameState.inventory = inventory;

  const rewards = [];
  for (const drop of drops) {
    const result = grantCampaignDrop(working, drop, itemTemplates, bagCapacity);
    if (!result.ok) return result;
    rewards.push(result.reward);
  }
  account.gameState = working.gameState;
  return { ok: true, rewards };
}

module.exports = {
  CAMPAIGN_GOLD_ITEM_ID,
  CAMPAIGN_RUNE_GEM_SHARD_ITEM_ID,
  CAMPAIGN_NODE_DROP_CONDITION,
  CAMPAIGN_BATTLE_DROP_CONDITION,
  selectCampaignNodeDrop,
  selectCampaignNodeDrops,
  selectCampaignBattleDrops,
  hasCampaignBattleDropCondition,
  selectCampaignCompletionDrops,
  campaignBattleDropPosition,
  splitCampaignBattleDrops,
  campaignBattleClientVisibleDrops,
  selectDropItemsById,
  selectExplicitDropItemByRowId,
  selectCampaignNodeParamReward,
  grantCampaignDrop,
  grantCampaignDrops,
};
