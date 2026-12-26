'use strict';

const HOME_TREE_DAILY_WATER_LIMIT = 3;
const HOME_TREE_WATER_COOLDOWN_MS = 10 * 60 * 1000;
const HOME_TREE_CHARGE_LIMIT = 3;
const HOME_TREE_FRIEND_DAILY_LIMIT = 200;
const DIVINE_TREE_GRADE_MAX = 9;
const DIVINE_TREE_STATUS_MAX = 1000;
const DIVINE_TREE_STAGING_BAG_TYPE = 0;

function nonNegativeInt(value, fallback = 0, max = 0x7fffffff) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(max, Math.floor(parsed))) : fallback;
}

function utcDateKey(value = Date.now()) {
  return new Date(Number(value)).toISOString().slice(0, 10);
}

function dateTimeText(value) {
  return value ? new Date(Number(value)).toISOString().replace('T', ' ').slice(0, 19) : '';
}

function parseDateTime(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const raw = String(value || '');
  const parsed = Date.parse(raw.includes('T') ? raw : raw.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function nextUtcMidnight(value) {
  const date = new Date(Number(value));
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

function ensureFarmTreeState(account, now = Date.now()) {
  if (!account) return { homeTree: null, homeTreeHelp: null, divineTree: null, changed: false };
  const gameState = account.gameState && typeof account.gameState === 'object' ? account.gameState : {};
  const key = utcDateKey(now);
  const oldHome = gameState.homeTree && typeof gameState.homeTree === 'object' ? gameState.homeTree : {};
  const oldHelp = gameState.homeTreeHelp && typeof gameState.homeTreeHelp === 'object' ? gameState.homeTreeHelp : {};
  const oldDivine = gameState.divineTree && typeof gameState.divineTree === 'object' ? gameState.divineTree : {};

  const homeTree = {
    dateKey: key,
    waterCount: oldHome.dateKey === key ? nonNegativeInt(oldHome.waterCount, 0, HOME_TREE_DAILY_WATER_LIMIT) : 0,
    fruitCount: nonNegativeInt(oldHome.fruitCount, 0, 1),
    isFirstFruit: oldHome.isFirstFruit === undefined ? true : Boolean(oldHome.isFirstFruit),
    lastWaterAt: parseDateTime(oldHome.lastWaterAt),
    nextPickAt: parseDateTime(oldHome.nextPickAt),
  };
  const homeTreeHelp = {
    dateKey: key,
    userIds: oldHelp.dateKey === key && Array.isArray(oldHelp.userIds)
      ? [...new Set(oldHelp.userIds.map((id) => nonNegativeInt(id)).filter(Boolean))]
      : [],
  };
  const divineTree = {
    dateKey: key,
    treeGp: nonNegativeInt(oldDivine.treeGp),
    treeGrade: nonNegativeInt(oldDivine.treeGrade, 0, DIVINE_TREE_GRADE_MAX),
    treeGoldWater: oldDivine.dateKey === key ? nonNegativeInt(oldDivine.treeGoldWater) : 0,
    treeDiamondWater: oldDivine.dateKey === key ? nonNegativeInt(oldDivine.treeDiamondWater) : 0,
    treeStateValue: nonNegativeInt(oldDivine.treeStateValue, 0, DIVINE_TREE_STATUS_MAX),
    nextTrainTime: parseDateTime(oldDivine.nextTrainTime),
  };
  const changed = JSON.stringify(oldHome) !== JSON.stringify(homeTree)
    || JSON.stringify(oldHelp) !== JSON.stringify(homeTreeHelp)
    || JSON.stringify(oldDivine) !== JSON.stringify(divineTree);
  // Always attach the normalized objects we return. Rebuilding them without
  // assigning on an unchanged read leaves later operations mutating detached
  // copies, so counters and timers silently stop advancing after action one.
  account.gameState = { ...gameState, homeTree, homeTreeHelp, divineTree };
  return { homeTree, homeTreeHelp, divineTree, changed };
}

function homeTreeInfoPayload(account, now = Date.now()) {
  const { homeTree } = ensureFarmTreeState(account, now);
  const farm = account.gameState && account.gameState.farm || {};
  const landGrade = Math.max(1, nonNegativeInt(farm.landGrade, 1, 10));
  const untilWater = Math.max(0, homeTree.lastWaterAt + HOME_TREE_WATER_COOLDOWN_MS - Number(now));
  const leftTime = Math.ceil(untilWater / 1000);
  const nextPickAt = homeTree.fruitCount > 0 ? Number(now) : (homeTree.nextPickAt || nextUtcMidnight(now));
  return {
    userId: nonNegativeInt(account.userId),
    nickName: String(account.nickName || account.userName || ''),
    waterCount: homeTree.waterCount,
    fruitCount: homeTree.fruitCount,
    isFirstFruit: homeTree.isFirstFruit,
    nextPickTime: dateTimeText(nextPickAt),
    property1: homeTree.waterCount,
    property2: landGrade,
    lastWaterTime: dateTimeText(homeTree.lastWaterAt),
    leftTime,
    leftPickTime: homeTree.fruitCount > 0 ? 0 : Math.max(0, Math.ceil((nextPickAt - now) / 1000)),
    canWater: homeTree.waterCount < HOME_TREE_DAILY_WATER_LIMIT
      && homeTree.fruitCount === 0 && leftTime === 0,
  };
}

function divineTreeInfoPayload(account, now = Date.now()) {
  const { divineTree } = ensureFarmTreeState(account, now);
  return {
    treeGp: divineTree.treeGp,
    treeGrade: divineTree.treeGrade,
    treeGoldWater: divineTree.treeGoldWater,
    treeDiamondWater: divineTree.treeDiamondWater,
    treeStateValue: divineTree.treeStateValue,
    nextTrainTime: dateTimeText(divineTree.nextTrainTime),
  };
}

function attachFarmTreeInfo(payload, account, now = Date.now()) {
  if (!payload || !account) return payload;
  return {
    ...payload,
    treeInfo: homeTreeInfoPayload(account, now),
    divineTreeInfo: {
      userId: nonNegativeInt(account.userId),
      ...divineTreeInfoPayload(account, now),
    },
  };
}

function homeTreeWater(account, targetAccount, { now = Date.now(), farmOperationGp, farmUpgradeRows, config } = {}) {
  if (!account || !targetAccount) return { ok: false, reason: 'tree-owner-not-found' };
  const actorState = ensureFarmTreeState(account, now);
  const targetState = Number(account.userId) === Number(targetAccount.userId)
    ? actorState : ensureFarmTreeState(targetAccount, now);
  const isSelf = Number(account.userId) === Number(targetAccount.userId);
  const tree = targetState.homeTree;
  if (tree.fruitCount > 0) return { ok: false, reason: 'tree-harvest-ready', targetAccount };

  if (isSelf) {
    if (tree.waterCount >= HOME_TREE_DAILY_WATER_LIMIT) {
      return { ok: false, reason: 'daily-tree-energy-limit', targetAccount };
    }
    if (tree.lastWaterAt && Number(now) < tree.lastWaterAt + HOME_TREE_WATER_COOLDOWN_MS) {
      return { ok: false, reason: 'tree-energy-cooldown', targetAccount };
    }
  } else {
    const helped = actorState.homeTreeHelp.userIds;
    if (helped.includes(Number(targetAccount.userId))) {
      return { ok: false, reason: 'friend-tree-already-energized', targetAccount };
    }
    if (helped.length >= HOME_TREE_FRIEND_DAILY_LIMIT) {
      return { ok: false, reason: 'daily-friend-tree-limit', targetAccount };
    }
    actorState.homeTreeHelp.userIds = [...helped, Number(targetAccount.userId)];
  }

  tree.waterCount = Math.min(HOME_TREE_DAILY_WATER_LIMIT, tree.waterCount + 1);
  if (isSelf) tree.lastWaterAt = Number(now);
  if (tree.waterCount >= HOME_TREE_CHARGE_LIMIT) {
    tree.fruitCount = 1;
    tree.nextPickAt = Number(now);
  }

  const ownFarm = account.gameState && account.gameState.farm || { landGrade: 1, gp: 0, totalGp: 0 };
  const nextFarm = typeof farmOperationGp === 'function'
    ? farmOperationGp(ownFarm, ownFarm.landGrade, farmUpgradeRows, config)
    : ownFarm;
  const farmExp = Math.max(0, nonNegativeInt(nextFarm.gp) - nonNegativeInt(ownFarm.gp));
  account.gameState = { ...(account.gameState || {}), farm: nextFarm };

  return {
    ok: true,
    changed: true,
    isSelf,
    targetAccount,
    farmExp,
    becameHarvestable: tree.fruitCount > 0,
  };
}

function homeTreeHarvest(account, { now = Date.now() } = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const { homeTree } = ensureFarmTreeState(account, now);
  if (homeTree.fruitCount <= 0) return { ok: false, reason: 'tree-not-ready' };
  homeTree.fruitCount = 0;
  homeTree.nextPickAt = nextUtcMidnight(now);
  homeTree.isFirstFruit = false;
  return { ok: true, changed: true };
}

function configList(config, name, fallback) {
  const value = config instanceof Map ? config.get(name) : config && config[name];
  const parsed = String(value == null ? '' : value).split(',').map(Number);
  return parsed.length >= fallback.length && parsed.every(Number.isFinite) ? parsed : fallback;
}

function divineTreeReward(row) {
  const raw = String(row && (row.TemplateNameLang || row.TemplateName) || '');
  return raw.split('|').map((entry) => {
    const [itemId, count] = entry.split(',').map(Number);
    return Number.isInteger(itemId) && itemId > 0 && Number.isInteger(count) && count > 0
      ? { itemId, count } : null;
  }).filter(Boolean);
}

function advanceDivineTreeGrade(tree, upgradeRows) {
  let changed = false;
  while (tree.treeGrade < DIVINE_TREE_GRADE_MAX) {
    const next = upgradeRows instanceof Map
      ? upgradeRows.get(tree.treeGrade + 1)
      : (Array.isArray(upgradeRows) ? upgradeRows.find((row) => Number(row.Grades) === tree.treeGrade + 1) : null);
    if (!next || tree.treeGp < nonNegativeInt(next.Data)) break;
    tree.treeGrade += 1;
    changed = true;
  }
  return changed;
}

function divineTreeOperation(account, request, {
  now = Date.now(), config = new Map(), upgradeRows = new Map(), homeTreeItemRows = [], itemTemplates = new Map(),
} = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const { divineTree } = ensureFarmTreeState(account, now);
  const opType = nonNegativeInt(request && request.opType);
  const payType = nonNegativeInt(request && request.payType);
  const gameState = account.gameState || {};
  const itemData = new Map((Array.isArray(homeTreeItemRows) ? homeTreeItemRows : [])
    .map((row) => [Number(row.ItemId), Math.max(0, nonNegativeInt(row.treepoint))]));

  if (opType === 1) {
    const goldConfig = configList(config, 'FarmCrop_miraclewood_Gold', [5, 5, 10000000]);
    const pointConfig = configList(config, 'FarmCrop_miraclewood_Point', [10, 5, 15]);
    let gain;
    let counter;
    if (payType === 0) {
      if (divineTree.treeGoldWater >= goldConfig[1]) return { ok: false, reason: 'daily-gold-irrigation-limit', opType };
      if (nonNegativeInt(gameState.gold) < goldConfig[2]) return { ok: false, reason: 'not-enough-gold', opType };
      account.gameState = { ...gameState, gold: nonNegativeInt(gameState.gold) - goldConfig[2] };
      divineTree.treeGoldWater += 1;
      gain = nonNegativeInt(goldConfig[0]);
      counter = 'gold';
    } else if (payType === 1 || payType === 2) {
      if (divineTree.treeDiamondWater >= pointConfig[1]) return { ok: false, reason: 'daily-balens-irrigation-limit', opType };
      const cost = nonNegativeInt(pointConfig[2]);
      const bound = nonNegativeInt(gameState.boundBalens);
      const balens = nonNegativeInt(gameState.balens);
      if (payType === 1) {
        if (balens < cost) return { ok: false, reason: 'not-enough-balens', opType };
        account.gameState = { ...gameState, balens: balens - cost };
      } else {
        if (bound + balens < cost) return { ok: false, reason: 'not-enough-balens', opType };
        const boundSpent = Math.min(bound, cost);
        account.gameState = { ...gameState, boundBalens: bound - boundSpent, balens: balens - (cost - boundSpent) };
      }
      divineTree.treeDiamondWater += 1;
      gain = nonNegativeInt(pointConfig[0]);
      counter = 'balens';
    } else {
      return { ok: false, reason: 'unsupported-irrigation-payment', opType };
    }

    const previousGrade = divineTree.treeGrade;
    divineTree.treeGp = Math.min(0x7fffffff, divineTree.treeGp + gain);
    advanceDivineTreeGrade(divineTree, upgradeRows);
    return {
      ok: true,
      changed: true,
      opType,
      payType,
      counter,
      gain,
      levelChanged: divineTree.treeGrade > previousGrade,
    };
  }

  if (opType !== 0) return { ok: false, reason: 'unsupported-divine-tree-operation', opType };

  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const staged = inventory.filter((item) => Number(item && item.bagType || 0) === DIVINE_TREE_STAGING_BAG_TYPE
    && Number(item && item.objectId || 0) === 0 && Number(item && item.count) > 0
    && itemData.has(Number(item.templateId)));
  const full = divineTree.treeStateValue >= DIVINE_TREE_STATUS_MAX;
  if (full) {
    if (staged.length) return { ok: false, reason: 'tree-status-full-with-staged-items', opType };
    const rewardRow = upgradeRows instanceof Map ? upgradeRows.get(divineTree.treeGrade)
      : (Array.isArray(upgradeRows) ? upgradeRows.find((row) => Number(row.Grades) === divineTree.treeGrade) : null);
    const rewards = divineTreeReward(rewardRow);
    if (!rewards.length || rewards.some((reward) => !itemTemplates.has(Number(reward.itemId)))) {
      return { ok: false, reason: 'divine-tree-reward-not-configured', opType };
    }
    divineTree.treeStateValue = 0;
    return { ok: true, changed: true, opType, claimed: true, rewards };
  }

  if (divineTree.nextTrainTime > Number(now)) return { ok: false, reason: 'tree-training-cooldown', opType };
  if (!staged.length) return { ok: false, reason: 'no-divine-tree-items-staged', opType };
  const count = staged.reduce((sum, item) => sum + nonNegativeInt(item.count), 0);
  const pointGain = staged.reduce((sum, item) => sum
    + nonNegativeInt(item.count) * (itemData.get(Number(item.templateId)) || 0), 0);
  if (!pointGain) return { ok: false, reason: 'no-valid-divine-tree-items', opType };
  const remaining = DIVINE_TREE_STATUS_MAX - divineTree.treeStateValue;
  if (pointGain > remaining) return { ok: false, reason: 'divine-tree-items-exceed-status-cap', opType };
  const train = configList(config, 'FarmCrop_miraclewood_Train', [36, 1000]);
  const cost = Math.min(0x7fffffff, count * nonNegativeInt(train[1]));
  const gold = nonNegativeInt(gameState.gold);
  if (gold < cost) return { ok: false, reason: 'not-enough-gold', opType };

  const stagedIds = new Set(staged.map((item) => item.id));
  const nextInventory = inventory.filter((item) => !stagedIds.has(item.id));
  account.gameState = { ...gameState, gold: gold - cost, inventory: nextInventory };
  divineTree.treeStateValue += pointGain;
  divineTree.nextTrainTime = Number(now) + count * nonNegativeInt(train[0]) * 1000;
  return {
    ok: true,
    changed: true,
    opType,
    trainedItems: count,
    pointGain,
    goldSpent: cost,
    bagChanged: true,
  };
}

module.exports = {
  HOME_TREE_DAILY_WATER_LIMIT,
  HOME_TREE_WATER_COOLDOWN_MS,
  HOME_TREE_FRIEND_DAILY_LIMIT,
  DIVINE_TREE_GRADE_MAX,
  DIVINE_TREE_STATUS_MAX,
  ensureFarmTreeState,
  homeTreeInfoPayload,
  divineTreeInfoPayload,
  attachFarmTreeInfo,
  homeTreeWater,
  homeTreeHarvest,
  divineTreeOperation,
  divineTreeReward,
};
