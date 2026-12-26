'use strict';

const FARM_UNLOCK_GRADE = 12;
const FARM_BASE_PLOT_COUNT = 3;
const FARM_MAX_CROP_PLOT_COUNT = 12;
const FARM_LAST_FREE_CROP_PLOT_COUNT = 9;
const FARM_BASE_PASTURE_COUNT = 3;
const FARM_MAX_PASTURE_COUNT = 12;
const FARM_PASTURE_POSITION_OFFSET = 1000;
const FARM_MAX_STEALS_PER_LAND = 3;
const FARM_OPERATION = Object.freeze({
  REQUEST: 0,
  PLANT: 1,
  WORM: 2,
  WEED: 3,
  PICK: 4,
  STEAL: 5,
  REVIVE: 6,
  ACCELERATE: 7,
  CLEAR: 8,
  LAND_UP: 9,
  PURCHASE_LAND: 10,
  FEED_LIVESTOCK: 11,
  CURE: 12,
  PACIFY: 13,
  ANIMAL_REAP: 14,
  GIVE_POWER: 10001,
  TREE_PICK: 10002,
});
const FARM_GOLD_REWARD = -100;
const FARM_EXPERIENCE_REWARD = -700;
const FARM_BOUND_BALENS_REWARD = -500;
const MAX_FARM_REWARD = 0x7fffffff;

function boundedInt(value, fallback = 0, max = MAX_FARM_REWARD) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(max, Math.floor(number)));
}

function farmDateKey(value = Date.now()) {
  return new Date(Number(value)).toISOString().slice(0, 10);
}

function cropHazards(seed, random = Math.random) {
  const susceptible = Number(seed && seed.Property4) > 0;
  return {
    isWormParam1: susceptible && random() < 0.5,
    isWormParam2: susceptible && random() < 0.5,
    isGrassParam1: susceptible && random() < 0.5,
    isGrassParam2: susceptible && random() < 0.5,
  };
}

function farmOperationGp(state, grade, farmUpgradeRows, config) {
  const rows = farmUpgradeRows instanceof Map ? farmUpgradeRows : new Map();
  const nextGrade = rows.get(Math.max(1, Number(grade) || 1) + 1);
  if (!nextGrade) return state;
  const cap = boundedInt(nextGrade.Data);
  const configured = Math.max(0, boundedInt(config && config.get('FarmCrop_Operate_GP'), 1));
  const gained = Math.min(configured, Math.max(0, cap - boundedInt(state.gp)));
  return gained ? { ...state, gp: state.gp + gained, totalGp: state.totalGp + gained } : state;
}

function activeHazard(plot, isPasture, isWorm, now, operatePercent) {
  const firstFlag = isWorm ? 'isWormParam1' : 'isGrassParam1';
  const secondFlag = isWorm ? 'isWormParam2' : 'isGrassParam2';
  const startTime = parseDate(isPasture ? plot.actFeedTime : plot.plantingTime);
  const matureTime = parseDate(plot.matureTime);
  if (!startTime || !matureTime || matureTime <= startTime || now >= matureTime) return '';
  if (isPasture && Number(plot.feedSate) !== 1) return '';

  let firstPercent = isWorm ? 40 : 30;
  let secondPercent = isWorm ? 60 : 50;
  if (isPasture) {
    const firstIndex = isWorm ? 0 : 2;
    const fallback = isWorm ? [40, 70] : [55, 85];
    firstPercent = Number(operatePercent && operatePercent[firstIndex]);
    secondPercent = Number(operatePercent && operatePercent[firstIndex + 1]);
    if (!Number.isFinite(firstPercent)) firstPercent = fallback[0];
    if (!Number.isFinite(secondPercent)) secondPercent = fallback[1];
  }
  const duration = matureTime - startTime;
  if (plot[firstFlag] && now > startTime + duration * firstPercent / 100) return firstFlag;
  if (plot[secondFlag] && now > startTime + duration * secondPercent / 100) return secondFlag;
  return '';
}

function dateText(value) {
  const date = new Date(Number(value));
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function parseDate(value) {
  const text = String(value || '');
  const parsed = Date.parse(text.includes('T') ? text : text.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function emptyPlot(userId, pos) {
  return {
    userId,
    type: 0,
    pos,
    itemTemplateId: 0,
    plantingTime: '',
    matureTime: '',
    originMatureTime: '',
    cropState: 0,
    accelerateCount: 0,
    stolenCount: 0,
    isWormParam1: false,
    isWormParam2: false,
    isGrassParam1: false,
    isGrassParam2: false,
    stolenUsers: [],
    rewardCount: 0,
    opType: 0,
    result: 0,
    param1: '',
    param2: '',
    originFeedTime: '',
    feedTime: '',
    feedSate: 0,
    actFeedTime: '',
  };
}

function normalizeLand(userId, pos, stored) {
  if (!stored || typeof stored !== 'object' || !boundedInt(stored.itemTemplateId)) {
    return emptyPlot(userId, pos);
  }
  return {
    ...emptyPlot(userId, pos),
    ...stored,
    userId,
    pos,
    itemTemplateId: boundedInt(stored.itemTemplateId),
    plantingTime: String(stored.plantingTime || ''),
    matureTime: String(stored.matureTime || ''),
    originMatureTime: String(stored.originMatureTime || stored.matureTime || ''),
    originFeedTime: String(stored.originFeedTime || ''),
    feedTime: String(stored.feedTime || ''),
    actFeedTime: String(stored.actFeedTime || ''),
    accelerateCount: boundedInt(stored.accelerateCount),
    stolenCount: boundedInt(stored.stolenCount),
    rewardCount: boundedInt(stored.rewardCount),
    feedSate: boundedInt(stored.feedSate),
    isWormParam1: Boolean(stored.isWormParam1),
    isWormParam2: Boolean(stored.isWormParam2),
    isGrassParam1: Boolean(stored.isGrassParam1),
    isGrassParam2: Boolean(stored.isGrassParam2),
    stolenUsers: Array.isArray(stored.stolenUsers) ? stored.stolenUsers.map((id) => boundedInt(id)) : [],
  };
}

function ensureFarmState(account, now = Date.now()) {
  if (!account) return { state: null, changed: false };
  const gameState = account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const current = gameState.farm && typeof gameState.farm === 'object' ? gameState.farm : {};
  const userId = boundedInt(account.userId);
  const storedPlots = Array.isArray(current.plots) ? current.plots : [];
  const storedPastures = Array.isArray(current.pastures) ? current.pastures : [];
  const legacyCropPlotCount = storedPlots.reduce((count, entry) => {
    const pos = Number(entry && entry.pos);
    return Number.isInteger(pos) && pos >= 0 && pos < FARM_MAX_CROP_PLOT_COUNT
      ? Math.max(count, pos + 1) : count;
  }, FARM_BASE_PLOT_COUNT);
  // Release FarmLandItem marks crop plots 0-8 open by character grade:
  // plot 3 at level 5, plot 4 at level 10, and so on through plot 8 at 30.
  // Plots 9-11 are the three paid unlocks from Farm_Unlock_Point.
  const grade = Math.max(1, boundedInt(account.grade, 1, 1000));
  const autoCropPlotCount = Math.min(FARM_LAST_FREE_CROP_PLOT_COUNT,
    Math.max(FARM_BASE_PLOT_COUNT, Math.floor(grade / 5) + 3));
  const cropPlotCount = Math.max(autoCropPlotCount, Math.min(FARM_MAX_CROP_PLOT_COUNT,
    boundedInt(current.cropPlotCount, legacyCropPlotCount, FARM_MAX_CROP_PLOT_COUNT)));
  const legacyPastures = storedPlots.filter((entry) => Number(entry && entry.pos) >= FARM_PASTURE_POSITION_OFFSET);
  const legacyPastureCount = legacyPastures.reduce((count, entry) => Math.max(
    count, Number(entry && entry.pos) - FARM_PASTURE_POSITION_OFFSET + 1,
  ), FARM_BASE_PASTURE_COUNT);
  const pastureCount = Math.max(FARM_BASE_PASTURE_COUNT, Math.min(FARM_MAX_PASTURE_COUNT,
    boundedInt(current.pastureCount, legacyPastureCount, FARM_MAX_PASTURE_COUNT)));
  const plots = Array.from({ length: cropPlotCount }, (_, pos) =>
    normalizeLand(userId, pos, storedPlots.find((entry) => Number(entry && entry.pos) === pos)));
  const pastures = Array.from({ length: pastureCount }, (_, index) => {
    const pos = FARM_PASTURE_POSITION_OFFSET + index;
    const stored = storedPastures.find((entry) => Number(entry && entry.pos) === pos)
      || legacyPastures.find((entry) => Number(entry && entry.pos) === pos);
    return normalizeLand(userId, pos, stored);
  });
  const today = farmDateKey(now);
  const storedDate = String(current.dateKey || '');
  const resetDaily = Boolean(storedDate && storedDate !== today);
  const state = {
    landGrade: Math.max(1, boundedInt(current.landGrade, 1, 10)),
    gp: resetDaily ? 0 : boundedInt(current.gp),
    totalGp: boundedInt(current.totalGp),
    todayFromFriendGp: resetDaily ? 0 : boundedInt(current.todayFromFriendGp),
    todayStolenCount: resetDaily ? 0 : boundedInt(current.todayStolenCount),
    todayFeedCount: resetDaily ? 0 : boundedInt(current.todayFeedCount),
    dateKey: today,
    cropPlotCount,
    pastureCount,
    plots,
    pastures,
  };
  const changed = JSON.stringify(current) !== JSON.stringify(state);
  if (changed) account.gameState = { ...gameState, farm: state };
  return { state, changed };
}

function plotReward(template) {
  if (!template) return null;
  const rewardType = Math.floor(Number(template.Property2));
  const count = boundedInt(template.Property3);
  if (!count) return null;
  if (rewardType === FARM_GOLD_REWARD) return { kind: 'gold', itemId: rewardType, count };
  if (rewardType === FARM_EXPERIENCE_REWARD) return { kind: 'experience', itemId: rewardType, count };
  if (rewardType === FARM_BOUND_BALENS_REWARD) return { kind: 'bound-balens', itemId: rewardType, count };
  if (Number.isInteger(rewardType) && rewardType > 0) {
    return { kind: 'item', itemId: rewardType, count };
  }
  return null;
}

function allLands(state) {
  return [...state.plots, ...state.pastures];
}

function farmInfoPayload(account, ownerAccount = account, now = Date.now()) {
  const { state } = ensureFarmState(ownerAccount, now);
  if (!state) return null;
  const userId = boundedInt(ownerAccount.userId);
  return {
    userId,
    nickName: String(ownerAccount.nickName || ownerAccount.userName || ''),
    grades: Math.max(1, boundedInt(ownerAccount.grade, 1, 1000)),
    landGrades: state.landGrade,
    gp: state.gp,
    totalGp: state.totalGp,
    todayFromFriendGp: state.todayFromFriendGp,
    farmLandInfo: allLands(state).map((plot) => ({ ...plot, stolenUsers: [] })),
    todayStolenCount: state.todayStolenCount,
    petInfo: [],
    guardPetInfo: { userId, petId: 0, pos: 0, petName: '' },
    todayFeedCount: state.todayFeedCount,
  };
}

function failure(account, request, reason, plot = null, now = Date.now(), changed = false) {
  const payload = farmInfoPayload(account, account, now);
  const opType = Number(request && request.opType) || 0;
  const pos = Number(request && request.pos);
  const existing = plot || payload.farmLandInfo.find((entry) => entry.pos === pos);
  if (opType !== FARM_OPERATION.REQUEST && existing) {
    payload.farmLandInfo = [{ ...existing, opType, result: 1, stolenUsers: [] }];
  }
  return { ok: false, changed, reason, opType, payload, kind: 'failure' };
}

function itemFromBag(account, bagPos, templateId) {
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const index = inventory.findIndex((item) => Number(item.pos) === bagPos
    && Number(item.bagType ?? 1) === 1
    && (Number(item.objectId) || 0) === 0
    && Number(item.templateId) === templateId);
  return index >= 0 ? { inventory: inventory.map((item) => ({ ...item })), index } : null;
}

function consumeInventory(account, templateId, count, bagPos = null) {
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory.map((item) => ({ ...item })) : [];
  let remaining = count;
  const indexes = inventory.map((item, index) => ({ item, index }))
    .filter(({ item }) => Number(item.templateId) === templateId
      && Number(item.bagType ?? 1) === 1
      && (Number(item.objectId) || 0) === 0
      && (bagPos === null || Number(item.pos) === bagPos))
    .map(({ index }) => index);
  for (const index of indexes) {
    if (remaining <= 0) break;
    const item = inventory[index];
    const available = boundedInt(item.count);
    const consumed = Math.min(available, remaining);
    remaining -= consumed;
    if (consumed === available) inventory[index] = null;
    else item.count = available - consumed;
  }
  if (remaining > 0) return false;
  account.gameState = {
    ...(account.gameState || {}),
    inventory: inventory.filter(Boolean),
  };
  return true;
}

function deductBalens(account, cost, payType) {
  const gameState = account.gameState || {};
  const bound = boundedInt(gameState.boundBalens);
  const regular = boundedInt(gameState.balens);
  const requestedType = Number(payType) === 1 ? 1 : 0;
  if (requestedType === 1) {
    if (regular < cost) return { ok: false, reason: 'insufficient-balens' };
    account.gameState = { ...gameState, balens: regular - cost };
    return { ok: true, balensSpent: cost, boundBalensSpent: 0 };
  }
  if (bound + regular < cost) return { ok: false, reason: 'insufficient-balens' };
  const boundBalensSpent = Math.min(bound, cost);
  const balensSpent = cost - boundBalensSpent;
  account.gameState = {
    ...gameState,
    boundBalens: bound - boundBalensSpent,
    balens: regular - balensSpent,
  };
  return { ok: true, balensSpent, boundBalensSpent };
}

function getLand(state, pos) {
  if (pos >= FARM_PASTURE_POSITION_OFFSET) {
    return state.pastures.find((entry) => entry.pos === pos) || null;
  }
  return state.plots.find((entry) => entry.pos === pos) || null;
}

function checkSeed(seed, grade, isPasture) {
  if (!seed || Number(seed.MasterType) !== 2) return false;
  if (isPasture) return Number(seed.SonType) === 1500 && Number(seed.NeedGrades || 0) <= grade;
  return Number(seed.SonType) === 216 && String(seed.Avata || '').toLowerCase().startsWith('/farm/')
    && Number(seed.NeedGrades || 0) <= grade
    && Number(seed.Property1) > 0 && Number(seed.Property1) <= 10080;
}

function landUpgradeCost(landGrade, multiplier = 1) {
  const level = Math.max(1, boundedInt(landGrade, 1, 10));
  return Math.max(1, Math.floor((level * (level + 1) * (level + 2) / 2 + 15) * multiplier));
}

function actorFriendFarmGp(actor, farmState, grade, farmUpgradeRows, config) {
  const configured = Math.max(0, boundedInt(config.get('FarmCrop_Operate_GP'), 1));
  const dailyLimit = Math.max(0, boundedInt(config.get('Farm_TodayFromFriend_GP'), 500));
  const dailyRemaining = Math.max(0, dailyLimit - boundedInt(farmState.todayFromFriendGp));
  const nextGrade = farmUpgradeRows instanceof Map
    ? farmUpgradeRows.get(Math.max(1, Number(grade) || 1) + 1) : null;
  const gradeRemaining = nextGrade
    ? Math.max(0, boundedInt(nextGrade.Data) - boundedInt(farmState.gp)) : 0;
  const gained = Math.min(configured, dailyRemaining, gradeRemaining);
  if (!gained) return { ...farmState, todayFromFriendGp: farmState.todayFromFriendGp };
  return {
    ...farmState,
    gp: farmState.gp + gained,
    totalGp: farmState.totalGp + gained,
    todayFromFriendGp: farmState.todayFromFriendGp + gained,
  };
}

function friendFarmState(actorAccount, friendAccount, {
  itemTemplates = new Map(), config = new Map(), now = Date.now(), canChargeEnergy = false,
} = {}) {
  if (!actorAccount || !friendAccount) return null;
  const actorState = ensureFarmState(actorAccount, now).state;
  const { state } = ensureFarmState(friendAccount, now);
  const grade = Math.max(1, Number(friendAccount.grade) || 1);
  const crops = state.plots.filter((plot) => plot.itemTemplateId > 0);
  const pastures = state.pastures.filter((plot) => plot.itemTemplateId > 0);
  const maxSteals = Math.max(0, boundedInt(config.get('Farm_TodayStolen_Count'), 200));
  const maxFriendFeed = Math.max(0, boundedInt(config.get('Farm_Today_HelpFeed_Count'), 10));
  const canSteal = actorState.todayStolenCount < maxSteals && crops.some((plot) => {
    const matureAt = parseDate(plot.matureTime);
    return matureAt > 0 && matureAt <= Number(now)
      && plot.stolenCount < FARM_MAX_STEALS_PER_LAND
      && plot.rewardCount >= 10
      && !plot.stolenUsers.includes(boundedInt(actorAccount.userId));
  });
  const hasHazard = (lands, isPasture, isWorm) => lands.some((plot) => {
    const seed = itemTemplates.get(Number(plot.itemTemplateId));
    return seed && Number(seed.Property4) > 0
      && Boolean(activeHazard(plot, isPasture, isWorm, Number(now),
        String(config.get('Farm_Operate_Percent') || '40,70,55,85').split(',').map(Number)));
  });
  const canRevive = crops.some((plot) => {
    const seed = itemTemplates.get(Number(plot.itemTemplateId));
    const matureAt = parseDate(plot.matureTime);
    return seed && matureAt > 0 && Number(now) > matureAt + Number(seed.Property1) * 60_000;
  });
  const canFeedLivestock = actorState.todayFeedCount < maxFriendFeed && pastures.some((plot) => {
    const animal = itemTemplates.get(Number(plot.itemTemplateId));
    const feedAt = parseDate(plot.feedTime);
    return animal && Number(animal.SonType) === 1500 && Number(plot.feedSate) !== 1
      && feedAt > 0 && feedAt <= Number(now)
      && Number(animal.Property6) > 0 && itemTemplates.has(Number(animal.Property6));
  });
  const canAnimalReap = pastures.some((plot) => {
    const animal = itemTemplates.get(Number(plot.itemTemplateId));
    const matureAt = parseDate(plot.matureTime);
    return animal && Number(animal.SonType) === 1500 && Number(plot.feedSate) === 1
      && matureAt > 0 && matureAt <= Number(now)
      && Number(animal.Property2) > 0 && Number(animal.Property3) > 0
      && itemTemplates.has(Number(animal.Property2));
  });
  return {
    userId: boundedInt(friendAccount.userId),
    isReap: Boolean(canSteal),
    isChargeEnergy: Boolean(typeof canChargeEnergy === 'function'
      ? canChargeEnergy(friendAccount) : canChargeEnergy),
    isRevive: Boolean(canRevive),
    isWorm: hasHazard(crops, false, true),
    isGrass: hasHazard(crops, false, false),
    isFeed: false,
    isFeedLivestock: Boolean(canFeedLivestock),
    isCure: hasHazard(pastures, true, true),
    isPacify: hasHazard(pastures, true, false),
    isAnimalReap: Boolean(canAnimalReap),
    isOpenPasture: grade >= 10,
  };
}

function applyFriendFarmOperation(actorAccount, targetAccount, request, {
  itemTemplates = new Map(), farmUpgradeRows = new Map(), config = new Map(), now = Date.now(), random = Math.random,
} = {}) {
  if (!actorAccount || !targetAccount || !request
    || Number(actorAccount.userId) === Number(targetAccount.userId)) {
    return { ok: false, changed: false, reason: 'friend-farm-owner-not-found' };
  }
  // Work on detached state until validation is complete. A rejected help action
  // must not consume forage or partially update one character's farm.
  const actorWorking = { ...actorAccount,
    gameState: JSON.parse(JSON.stringify(actorAccount.gameState || {})) };
  const targetWorking = { ...targetAccount,
    gameState: JSON.parse(JSON.stringify(targetAccount.gameState || {})) };
  const { state: targetState } = ensureFarmState(targetWorking, now);
  const { state: actorState } = ensureFarmState(actorWorking, now);
  const actorGrade = Math.max(1, Number(actorWorking.grade) || 1);
  const targetGrade = Math.max(1, Number(targetWorking.grade) || 1);
  const opType = Math.floor(Number(request && request.opType) || 0);
  const pos = Number(request && request.pos);
  const plot = Number.isInteger(pos) ? getLand(targetState, pos) : null;
  const isPasture = Number.isInteger(pos) && pos >= FARM_PASTURE_POSITION_OFFSET;
  const commit = (nextTargetState, changedPlot, reward = null, extras = {}, {
    nextActorState = actorState, giveGp = false,
  } = {}) => {
    let nextActorFarm = nextActorState;
    let friendFarmExp = 0;
    if (giveGp) {
      nextActorFarm = actorFriendFarmGp(actorWorking, nextActorState, actorGrade,
        farmUpgradeRows, config);
      friendFarmExp = nextActorFarm.gp - nextActorState.gp;
    }
    actorWorking.gameState = { ...(actorWorking.gameState || {}), farm: nextActorFarm };
    targetWorking.gameState = { ...(targetWorking.gameState || {}), farm: nextTargetState };
    actorAccount.gameState = actorWorking.gameState;
    targetAccount.gameState = targetWorking.gameState;
    const targetPayload = farmInfoPayload(actorAccount, targetAccount, now);
    if (changedPlot) targetPayload.farmLandInfo = [{ ...changedPlot, stolenUsers: [] }];
    return {
      ok: true, changed: true, opType, kind: 'plot', reward,
      targetAccount,
      actorPayload: farmInfoPayload(actorAccount, actorAccount, now),
      payload: targetPayload,
      friendFarmExp,
      ...extras,
    };
  };
  const reject = (reason) => failure(targetWorking, request, reason, plot, now);

  if (actorGrade < FARM_UNLOCK_GRADE || targetGrade < FARM_UNLOCK_GRADE) {
    return reject('farm-locked');
  }

  if (!plot || !plot.itemTemplateId) return reject('invalid-plot');
  if (opType === FARM_OPERATION.STEAL) {
    if (isPasture) return reject('not-a-crop');
    if (actorState.todayStolenCount >= Math.max(0, boundedInt(config.get('Farm_TodayStolen_Count'), 200))) {
      return reject('daily-farm-steal-limit');
    }
    const matureAt = parseDate(plot.matureTime);
    if (!matureAt || matureAt > Number(now)) return reject('crop-not-ready');
    if (plot.stolenUsers.includes(boundedInt(actorAccount.userId))) return reject('crop-already-stolen-by-player');
    if (plot.stolenCount >= FARM_MAX_STEALS_PER_LAND || plot.rewardCount < 10) return reject('crop-no-longer-stealable');
    const seed = itemTemplates.get(Number(plot.itemTemplateId));
    const baseReward = plotReward(seed);
    if (!baseReward || (baseReward.kind === 'item' && !itemTemplates.has(baseReward.itemId))) {
      return reject('unsupported-seed-reward');
    }
    const stolenAmount = Math.max(1, Math.floor(plot.rewardCount * 0.1));
    const reward = { ...baseReward, count: Math.min(stolenAmount, plot.rewardCount) };
    const stolen = { ...plot, rewardCount: plot.rewardCount - reward.count,
      stolenCount: plot.stolenCount + 1,
      stolenUsers: [...plot.stolenUsers, boundedInt(actorAccount.userId)],
      opType, result: 0 };
    const nextTarget = { ...targetState,
      plots: targetState.plots.map((land) => land.pos === pos ? stolen : land) };
    const nextActor = { ...actorState, todayStolenCount: actorState.todayStolenCount + 1 };
    return commit(nextTarget, stolen, reward, { stolenAmount: reward.count }, { nextActorState: nextActor });
  }

  if (opType === FARM_OPERATION.REVIVE) {
    if (isPasture) return reject('crop-not-revivable');
    const seed = itemTemplates.get(Number(plot.itemTemplateId));
    const matureAt = parseDate(plot.matureTime);
    if (!seed || !matureAt || Number(now) <= matureAt + Number(seed.Property1) * 60_000) {
      return reject('crop-not-dead');
    }
    const duration = Math.max(1, Number(seed.Property1) || 1) * 60_000;
    const revived = { ...plot, plantingTime: dateText(now), matureTime: dateText(now + duration),
      originMatureTime: dateText(now + duration), ...cropHazards(seed, random), opType, result: 0 };
    const nextTarget = { ...targetState,
      plots: targetState.plots.map((land) => land.pos === pos ? revived : land) };
    return commit(nextTarget, revived);
  }

  if ([FARM_OPERATION.WORM, FARM_OPERATION.WEED, FARM_OPERATION.FEED_LIVESTOCK,
    FARM_OPERATION.CURE, FARM_OPERATION.PACIFY, FARM_OPERATION.ANIMAL_REAP].includes(opType)) {
    if (opType === FARM_OPERATION.FEED_LIVESTOCK) {
      if (!isPasture) return reject('animal-not-found');
      const dailyLimit = Math.max(0, boundedInt(config.get('Farm_Today_HelpFeed_Count'), 10));
      if (actorState.todayFeedCount >= dailyLimit) return reject('daily-farm-feed-limit');
      const animal = itemTemplates.get(Number(plot.itemTemplateId));
      const feedAt = parseDate(plot.feedTime);
      if (!animal || Number(animal.SonType) !== 1500 || Number(plot.feedSate) === 1
        || !feedAt || feedAt > Number(now)) return reject('animal-not-hungry');
      const feedItemId = boundedInt(animal.Property6);
      const feedCount = Math.max(1, boundedInt(animal.Property4, 1));
      if (!feedItemId || !itemTemplates.has(feedItemId)) return reject('animal-feed-not-configured');
      if (!consumeInventory(actorWorking, feedItemId, feedCount)) return reject('not-enough-forage');
      const matureTime = dateText(now + Math.max(1, Number(animal.Property1) || 1) * 60_000);
      const fed = { ...plot, feedSate: 1, actFeedTime: dateText(now), matureTime,
        originMatureTime: matureTime, ...cropHazards(animal, random), opType, result: 0 };
      const nextTarget = { ...targetState,
        pastures: targetState.pastures.map((land) => land.pos === pos ? fed : land) };
      const nextActor = { ...actorState, todayFeedCount: actorState.todayFeedCount + 1 };
      return commit(nextTarget, fed, null, { forageConsumed: { itemId: feedItemId, count: feedCount } }, {
        nextActorState: nextActor, giveGp: true,
      });
    }

    if (opType === FARM_OPERATION.ANIMAL_REAP) {
      if (!isPasture) return reject('animal-not-found');
      const animal = itemTemplates.get(Number(plot.itemTemplateId));
      const matureAt = parseDate(plot.matureTime);
      if (!animal || Number(animal.SonType) !== 1500 || Number(plot.feedSate) !== 1
        || !matureAt || matureAt > Number(now)) return reject('animal-not-ready');
      const reward = { kind: 'item', itemId: boundedInt(animal.Property2), count: boundedInt(animal.Property3) };
      if (!reward.itemId || !reward.count || !itemTemplates.has(reward.itemId)) return reject('unsupported-animal-reward');
      const nextFeedTime = dateText(now + Math.max(1, Number(animal.Property1) || 1) * 60_000);
      const harvested = { ...plot, feedSate: 0, actFeedTime: '', feedTime: nextFeedTime,
        originFeedTime: nextFeedTime, matureTime: nextFeedTime, originMatureTime: nextFeedTime,
        isWormParam1: false, isWormParam2: false, isGrassParam1: false, isGrassParam2: false,
        opType, result: 0 };
      const nextTarget = { ...targetState,
        pastures: targetState.pastures.map((land) => land.pos === pos ? harvested : land) };
      return commit(nextTarget, harvested, reward);
    }

    // The friend-farm UI sends CURE/PACIFY for crop as well as Ranch plots;
    // self-farm uses WORM/WEED for crops. Resolve the action by the land kind.
    const isWorm = [FARM_OPERATION.WORM, FARM_OPERATION.CURE].includes(opType);
    const correctLand = isPasture
      ? [FARM_OPERATION.CURE, FARM_OPERATION.PACIFY].includes(opType)
      : [FARM_OPERATION.WORM, FARM_OPERATION.WEED, FARM_OPERATION.CURE, FARM_OPERATION.PACIFY].includes(opType);
    if (!correctLand) return reject('farm-hazard-operation-mismatch');
    const seed = itemTemplates.get(Number(plot.itemTemplateId));
    const hazard = activeHazard(plot, isPasture, isWorm, Number(now),
      String(config.get('Farm_Operate_Percent') || '40,70,55,85').split(',').map(Number));
    if (!seed || Number(seed.Property4) <= 0 || !hazard) return reject('farm-hazard-not-active');
    const handled = { ...plot, [hazard]: false, opType, result: 0 };
    const nextTarget = isPasture
      ? { ...targetState, pastures: targetState.pastures.map((land) => land.pos === pos ? handled : land) }
      : { ...targetState, plots: targetState.plots.map((land) => land.pos === pos ? handled : land) };
    return commit(nextTarget, handled, null, {}, { giveGp: true });
  }
  return reject('unsupported-friend-farm-operation');
}

function applyFarmOperation(account, request, {
  itemTemplates, farmUpgradeRows = new Map(), config = new Map(), now = Date.now(), random = Math.random,
} = {}) {
  if (!account || !request) return { ok: false, changed: false, reason: 'missing-account-or-request' };
  const { state, changed: initialized } = ensureFarmState(account, now);
  const fail = (reason, plot = null) => failure(account, request, reason, plot, now, initialized);
  const opType = Math.floor(Number(request.opType) || 0);
  const grade = Math.max(1, Number(account.grade) || 1);
  if (grade < FARM_UNLOCK_GRADE) return fail('farm-locked');

  const friendId = boundedInt(request.friendId);
  if (friendId && friendId !== boundedInt(account.userId)) {
    return fail('friend-farms-not-supported');
  }
  if (opType === FARM_OPERATION.REQUEST) {
    return { ok: true, changed: initialized, opType, kind: 'info', payload: farmInfoPayload(account, account, now) };
  }

  if (opType === FARM_OPERATION.PURCHASE_LAND) {
    const requestedPos = Number(request.pos);
    if (Number.isInteger(requestedPos) && requestedPos >= 0
      && requestedPos < FARM_MAX_CROP_PLOT_COUNT) {
      // A level-up can open several free plots at once. Treat late or
      // duplicated unlock clicks as an idempotent success and send the
      // current native FarmInfo back instead of leaving the client waiting.
      if (requestedPos < state.cropPlotCount) {
        return { ok: true, changed: initialized, opType, kind: 'info',
          payload: farmInfoPayload(account, account, now), cost: 0 };
      }
      if (requestedPos !== state.cropPlotCount) return fail('invalid-crop-land-unlock');
      const requiredGrade = 5 * (requestedPos - 2);
      if (grade < requiredGrade) return fail('player-level-too-low');

      let cost = 0;
      if (requestedPos >= FARM_LAST_FREE_CROP_PLOT_COUNT) {
        const unlockCosts = String(config.get('Farm_Unlock_Point') || '300,600,900')
          .split(',').map((value) => boundedInt(value));
        cost = boundedInt(unlockCosts[requestedPos - FARM_LAST_FREE_CROP_PLOT_COUNT]);
        if (cost <= 0) return fail('invalid-crop-land-unlock-price');
        const payment = deductBalens(account, cost, request.payType);
        if (!payment.ok) return fail(payment.reason);
      }
      const cropPlotCount = state.cropPlotCount + 1;
      const plots = [...state.plots, emptyPlot(account.userId, requestedPos)];
      const nextState = { ...state, cropPlotCount, plots };
      account.gameState = { ...(account.gameState || {}), farm: nextState };
      return {
        ok: true, changed: true, currencyChanged: cost > 0, opType, kind: 'info',
        payload: farmInfoPayload(account, account, now), cost,
      };
    }

    const expectedPos = FARM_PASTURE_POSITION_OFFSET + state.pastureCount;
    if (!Number.isInteger(requestedPos) || requestedPos !== expectedPos
      || state.pastureCount >= FARM_MAX_PASTURE_COUNT) {
      return fail('invalid-pasture-unlock');
    }
    const requiredGrade = 5 * (state.pastureCount - FARM_BASE_PASTURE_COUNT) + 15;
    if (grade < requiredGrade) return fail('player-level-too-low');
    const unlockCosts = String(config.get('Farm_Unlock_Point') || '300,600,900')
      .split(',').map((value) => boundedInt(value));
    const cost = state.pastureCount >= 9 ? unlockCosts[state.pastureCount - 9] : 0;
    if (cost > 0) {
      const payment = deductBalens(account, cost, request.payType);
      if (!payment.ok) return fail(payment.reason);
    }
    const pastureCount = state.pastureCount + 1;
    const pastures = [...state.pastures, emptyPlot(account.userId, expectedPos)];
    const nextState = { ...state, pastureCount, pastures };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, currencyChanged: cost > 0, opType, kind: 'info',
      payload: farmInfoPayload(account, account, now), cost,
    };
  }

  if (opType === FARM_OPERATION.LAND_UP) {
    if (state.landGrade >= 10) return fail('farm-land-level-maxed');
    const multiplier = Number(config.get('Land_Up_Mulriple')) || 1;
    const cost = landUpgradeCost(state.landGrade, multiplier);
    const payment = deductBalens(account, cost, request.payType);
    if (!payment.ok) return fail(payment.reason);
    const nextState = { ...state, landGrade: state.landGrade + 1 };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return { ok: true, changed: true, currencyChanged: true, opType, kind: 'info', payload: farmInfoPayload(account, account, now), cost };
  }

  const pos = Number(request.pos);
  if (!Number.isInteger(pos)) return fail('invalid-plot');
  const plot = getLand(state, pos);
  if (!plot) return fail('invalid-plot');
  const isPasture = pos >= FARM_PASTURE_POSITION_OFFSET;

  if (opType === FARM_OPERATION.PLANT) {
    if (plot.itemTemplateId) return fail('plot-occupied', plot);
    if (isPasture && grade < 10) return fail('ranch-locked', plot);
    const bagPos = Number(request.bagPos);
    const templateId = Number(request.templateId);
    const bagEntry = itemFromBag(account, bagPos, templateId);
    if (!Number.isInteger(bagPos) || bagPos < 0 || !bagEntry) {
      return fail('seed-not-in-bag', plot);
    }
    const seed = itemTemplates && itemTemplates.get(templateId);
    if (!checkSeed(seed, grade, isPasture)) {
      return fail(isPasture ? 'item-is-not-a-ranch-animal' : 'item-is-not-a-farm-seed', plot);
    }
    const duration = Number(seed.Property1);
    const reward = isPasture ? null : plotReward(seed);
    if (!isPasture && (!reward || (reward.kind === 'item' && !itemTemplates.has(reward.itemId)))) {
      return fail('unsupported-seed-reward', plot);
    }
    if (!consumeInventory(account, templateId, 1, bagPos)) {
      return fail('seed-stack-empty', plot);
    }
    const plantingTime = dateText(now);
    const initialMature = dateText(now + duration * 60 * 1000);
    const planted = {
      ...emptyPlot(account.userId, pos),
      itemTemplateId: templateId,
      plantingTime,
      matureTime: initialMature,
      originMatureTime: initialMature,
      cropState: 1,
      rewardCount: isPasture ? boundedInt(seed.Property3) : reward.count,
      feedTime: isPasture ? initialMature : '',
      originFeedTime: isPasture ? initialMature : '',
      feedSate: 0,
      ...cropHazards(seed, random),
      opType,
      result: 0,
    };
    const nextState = {
      ...state,
      plots: isPasture ? state.plots : state.plots.map((entry) => entry.pos === pos ? planted : entry),
      pastures: isPasture ? state.pastures.map((entry) => entry.pos === pos ? planted : entry) : state.pastures,
    };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...planted, stolenUsers: [] }] },
      seedConsumed: { templateId, bagPos },
    };
  }

  if (opType === FARM_OPERATION.PICK) {
    if (isPasture) return fail('use-animal-reap-for-ranch', plot);
    if (!plot.itemTemplateId) return fail('plot-empty', plot);
    const seed = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    const reward = plotReward(seed);
    if (!reward || (reward.kind === 'item' && !itemTemplates.has(reward.itemId))) {
      return fail('unsupported-seed-reward', plot);
    }
    const matureAt = parseDate(plot.matureTime);
    if (!matureAt) return fail('invalid-crop-maturity', plot);
    if (matureAt > Number(now)) return fail('crop-not-ready', plot);
    const harvested = { ...emptyPlot(account.userId, pos), opType, result: 0 };
    const nextState = { ...state, plots: state.plots.map((entry) => entry.pos === pos ? harvested : entry) };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...harvested, stolenUsers: [] }] }, reward,
    };
  }

  if (opType === FARM_OPERATION.FEED_LIVESTOCK) {
    if (!isPasture || !plot.itemTemplateId) return fail('animal-not-found', plot);
    const animal = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    if (!animal || Number(animal.SonType) !== 1500) return fail('invalid-ranch-animal', plot);
    if (Number(plot.feedSate) === 1) return fail('animal-not-hungry', plot);
    const feedAt = parseDate(plot.feedTime);
    if (!feedAt || feedAt > Number(now)) return fail('animal-not-hungry', plot);
    const feedItemId = boundedInt(animal.Property6);
    const feedCount = Math.max(1, boundedInt(animal.Property4, 1));
    if (!feedItemId || !itemTemplates || !itemTemplates.has(feedItemId)) {
      return fail('animal-feed-not-configured', plot);
    }
    if (!consumeInventory(account, feedItemId, feedCount)) return fail('not-enough-forage', plot);
    const matureTime = dateText(now + Math.max(1, Number(animal.Property1) || 1) * 60 * 1000);
    const fed = {
      ...plot,
      feedSate: 1,
      actFeedTime: dateText(now),
      matureTime,
      originMatureTime: matureTime,
      ...cropHazards(animal, random),
      opType,
      result: 0,
    };
    const nextState = farmOperationGp({
      ...state,
      // The client uses this counter only to cap feeding livestock on other
      // players' farms. Self-feeding must not consume the daily help quota.
      todayFeedCount: friendId && friendId !== boundedInt(account.userId)
        ? state.todayFeedCount + 1 : state.todayFeedCount,
      pastures: state.pastures.map((entry) => entry.pos === pos ? fed : entry),
    }, grade, farmUpgradeRows, config);
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...fed, stolenUsers: [] }] },
      forageConsumed: { itemId: feedItemId, count: feedCount },
    };
  }

  if (opType === FARM_OPERATION.ANIMAL_REAP) {
    if (!isPasture || !plot.itemTemplateId) return fail('animal-not-found', plot);
    const animal = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    if (!animal || Number(animal.SonType) !== 1500) return fail('invalid-ranch-animal', plot);
    const matureAt = parseDate(plot.matureTime);
    if (Number(plot.feedSate) !== 1 || !matureAt || matureAt > Number(now)) {
      return fail('animal-not-ready', plot);
    }
    const reward = { kind: 'item', itemId: boundedInt(animal.Property2), count: boundedInt(animal.Property3) };
    if (!reward.itemId || !reward.count || !itemTemplates || !itemTemplates.has(reward.itemId)) {
      return fail('unsupported-animal-reward', plot);
    }
    const delay = Math.max(1, Number(animal.Property1) || 1) * 60 * 1000;
    const nextFeedTime = dateText(now + delay);
    const harvested = {
      ...plot,
      feedSate: 0,
      actFeedTime: '',
      feedTime: nextFeedTime,
      originFeedTime: nextFeedTime,
      matureTime: nextFeedTime,
      originMatureTime: nextFeedTime,
      isWormParam1: false,
      isWormParam2: false,
      isGrassParam1: false,
      isGrassParam2: false,
      opType,
      result: 0,
    };
    const nextState = {
      ...state,
      pastures: state.pastures.map((entry) => entry.pos === pos ? harvested : entry),
    };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...harvested, stolenUsers: [] }] },
      reward,
    };
  }

  if (opType === FARM_OPERATION.ACCELERATE) {
    if (!plot.itemTemplateId || plot.accelerateCount > 0) return fail('cannot-accelerate', plot);
    const matureAt = parseDate(plot.matureTime);
    if (!matureAt || matureAt <= Number(now)) return fail('cannot-accelerate', plot);
    const cost = Math.max(0, boundedInt(config.get('Farm_Accelerate_Point'), 15));
    const payment = deductBalens(account, cost, request.payType);
    if (!payment.ok) return fail(payment.reason, plot);
    const accelerated = {
      ...plot,
      matureTime: dateText(Number(now) + Math.ceil((matureAt - Number(now)) / 2)),
      accelerateCount: plot.accelerateCount + 1,
      opType,
      result: 0,
    };
    const nextState = isPasture
      ? { ...state, pastures: state.pastures.map((entry) => entry.pos === pos ? accelerated : entry) }
      : { ...state, plots: state.plots.map((entry) => entry.pos === pos ? accelerated : entry) };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return { ok: true, changed: true, currencyChanged: cost > 0, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...accelerated, stolenUsers: [] }] } };
  }

  if (opType === FARM_OPERATION.CLEAR) {
    if (!plot.itemTemplateId) return fail('plot-empty', plot);
    const template = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    const gold = isPasture ? boundedInt(template && template.SellGold) : 0;
    const cleared = { ...emptyPlot(account.userId, pos), opType, result: 0 };
    const nextState = isPasture
      ? { ...state, pastures: state.pastures.map((entry) => entry.pos === pos ? cleared : entry) }
      : { ...state, plots: state.plots.map((entry) => entry.pos === pos ? cleared : entry) };
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, goldChanged: gold > 0, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...cleared, stolenUsers: [] }] },
      ...(gold ? { reward: { kind: 'gold', itemId: FARM_GOLD_REWARD, count: gold } } : {}),
    };
  }

  if (opType === FARM_OPERATION.REVIVE) {
    if (isPasture || !plot.itemTemplateId) return fail('crop-not-revivable', plot);
    const seed = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    if (!seed || now <= parseDate(plot.matureTime) + Number(seed.Property1) * 60000) {
      return fail('crop-not-dead', plot);
    }
    const revived = {
      ...plot,
      plantingTime: dateText(now),
      matureTime: dateText(now + Math.max(1, Number(seed.Property1) || 1) * 60000),
      originMatureTime: dateText(now + Math.max(1, Number(seed.Property1) || 1) * 60000),
      ...cropHazards(seed, random),
      opType,
      result: 0,
    };
    const nextState = farmOperationGp({ ...state,
      plots: state.plots.map((entry) => entry.pos === pos ? revived : entry),
    }, grade, farmUpgradeRows, config);
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return { ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...revived, stolenUsers: [] }] } };
  }

  if ([FARM_OPERATION.WORM, FARM_OPERATION.WEED, FARM_OPERATION.CURE, FARM_OPERATION.PACIFY].includes(opType)) {
    const isWorm = opType === FARM_OPERATION.WORM || opType === FARM_OPERATION.CURE;
    const correctLand = isPasture
      ? [FARM_OPERATION.CURE, FARM_OPERATION.PACIFY].includes(opType)
      : [FARM_OPERATION.WORM, FARM_OPERATION.WEED].includes(opType);
    if (!correctLand) return fail('farm-hazard-operation-mismatch', plot);
    if (!plot.itemTemplateId) return fail('plot-empty', plot);
    const seed = itemTemplates && itemTemplates.get(plot.itemTemplateId);
    const hazard = activeHazard(plot, isPasture, isWorm, Number(now),
      String(config.get('Farm_Operate_Percent') || '40,70,55,85').split(',').map(Number));
    if (!seed || Number(seed.Property4) <= 0 || !hazard) return fail('farm-hazard-not-active', plot);

    const handled = { ...plot, [hazard]: false, opType, result: 0 };
    const nextState = farmOperationGp({
      ...state,
      plots: isPasture ? state.plots : state.plots.map((entry) => entry.pos === pos ? handled : entry),
      pastures: isPasture ? state.pastures.map((entry) => entry.pos === pos ? handled : entry) : state.pastures,
    }, grade, farmUpgradeRows, config);
    account.gameState = { ...(account.gameState || {}), farm: nextState };
    return {
      ok: true, changed: true, opType, kind: 'plot',
      payload: { ...farmInfoPayload(account, account, now), farmLandInfo: [{ ...handled, stolenUsers: [] }] },
    };
  }

  return fail('unsupported-farm-operation', plot);
}

module.exports = {
  FARM_UNLOCK_GRADE,
  FARM_BASE_PLOT_COUNT,
  FARM_BASE_PASTURE_COUNT,
  FARM_MAX_PASTURE_COUNT,
  FARM_PASTURE_POSITION_OFFSET,
  FARM_OPERATION,
  farmOperationGp,
  ensureFarmState,
  farmInfoPayload,
  friendFarmState,
  applyFriendFarmOperation,
  applyFarmOperation,
  landUpgradeCost,
};
