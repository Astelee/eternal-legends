'use strict';

const ENHANCED_BOUNTY_SCROLL_ID = 2130005;
const OFFER_REWARD_LIST_SIZE = 5;
const MAX_BOUNTY_COMPLETIONS_PER_DAY = 20;
const BOUNTY_RESET_HOUR = 5;

function asInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function bountyDayKey(nowMs = Date.now()) {
  const timestamp = Number(nowMs);
  const date = new Date(Number.isFinite(timestamp) ? timestamp : Date.now());
  if (date.getHours() < BOUNTY_RESET_HOUR) date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function bountyDailyCount(gameState = {}, nowMs = Date.now()) {
  const key = bountyDayKey(nowMs);
  const oldRefreshKey = String(gameState.offerRewardRefresh && gameState.offerRewardRefresh.dayKey || '');
  const day = String(gameState.offerRewardDailyDayKey || oldRefreshKey);
  return day === key ? Math.max(0, asInt(gameState.offerRewardDailyCount)) : 0;
}

function setBountyDailyCount(account, count, nowMs = Date.now()) {
  const gameState = account && account.gameState || {};
  account.gameState = {
    ...gameState,
    offerRewardDailyDayKey: bountyDayKey(nowMs),
    offerRewardDailyCount: Math.max(0, asInt(count)),
  };
  return account.gameState.offerRewardDailyCount;
}

function pickIndex(random, length) {
  const value = Number((typeof random === 'function' ? random : Math.random)());
  const normalized = Number.isFinite(value) ? Math.max(0, Math.min(0.999999999, value)) : 0;
  return Math.floor(normalized * length);
}

function eligibleRewardTemplates(rows, grade, nowMs) {
  const currentGrade = Math.max(1, asInt(grade, 1));
  const currentDate = new Date(nowMs).toISOString().slice(0, 10);
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (Number(row.Type) !== 0) return false;
    if (currentGrade < asInt(row.NeedMinLevel, 1) || currentGrade > asInt(row.NeedMaxLevel, 999)) return false;
    if (row.StartDate && String(row.StartDate).slice(0, 10) > currentDate) return false;
    if (row.EndDate && String(row.EndDate).slice(0, 10) < currentDate) return false;
    return Number(row.TemplateId) > 0;
  });
}

function pickUniqueOffers(pool, random = Math.random) {
  if (pool.length < OFFER_REWARD_LIST_SIZE) return null;
  const remaining = pool.slice();
  const offers = [];
  while (offers.length < OFFER_REWARD_LIST_SIZE) {
    offers.push(remaining.splice(pickIndex(random, remaining.length), 1)[0]);
  }
  return offers;
}

function rollStandardBountyQuality(random = Math.random) {
  const raw = Number((typeof random === 'function' ? random : Math.random)());
  const roll = Number.isFinite(raw) ? Math.max(0, Math.min(0.999999999, raw)) : 0.5;
  if (roll < 0.05) return 10;
  if (roll < 0.20) return 5;
  return 0;
}

function offerPayload(offers, nowMs, rewardTimes, freeTimes, additionalReward, random = Math.random) {
  const payload = {
    templateId: offers.map((row) => Number(row.TemplateId)),
    rewardLastdate: new Date(nowMs).toISOString().slice(0, 19).replace('T', ' '),
    isIsValid: offers.map(() => true),
    qualitys: offers.map(() => rollStandardBountyQuality(random)),
    rewardTimes: Math.max(0, asInt(rewardTimes)),
    freeTimes: Math.max(0, asInt(freeTimes)),
  };
  if (additionalReward) payload.additionalReward = additionalReward;
  return payload;
}

function createStandardBountyOffers(rows, grade, nowMs, random = Math.random, rewardTimes = 0, freeTimes = 0) {
  const offers = pickUniqueOffers(eligibleRewardTemplates(rows, grade, nowMs), random);
  if (!offers) return { ok: false, reason: 'bounty-list-unavailable' };
  return { ok: true, payload: offerPayload(offers, nowMs, rewardTimes, freeTimes, undefined, random) };
}

function createEnhancedBountyOffer(rows, grade, nowMs, random = Math.random) {
  const eligible = eligibleRewardTemplates(rows, grade, nowMs);
  const orange = eligible.filter((row) => Number(row.Rands) > 4);
  if (!orange.length) return { ok: false, reason: 'orange-bounty-unavailable' };

  const additional = orange[pickIndex(random, orange.length)];
  const pool = eligible.filter((row) => Number(row.TemplateId) !== Number(additional.TemplateId));
  const offers = pickUniqueOffers(pool, random);
  if (!offers) return { ok: false, reason: 'bounty-list-unavailable' };
  return {
    ok: true,
    payload: offerPayload(offers, nowMs, 0, 0, {
        id: Number(additional.TemplateId),
        isValid: true,
        quality: Math.max(5, asInt(additional.Rands)),
    }, random),
  };
}

function refreshStandardBountyOffers(account, request, rows, price = 3, options = {}) {
  const gameState = account.gameState || {};
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const dayKey = bountyDayKey(nowMs);
  const stored = gameState.offerRewardRefresh || {};
  let freeRefreshCount = String(stored.dayKey || '') === dayKey
    ? Math.max(0, asInt(stored.freeRefreshCount))
    : 0;
  const refreshState = { dayKey, freeRefreshCount };
  const isButton = Boolean(request && request.isButton);
  let paidWithBound = 0;
  let paidWithBalens = 0;
  let nextFreeRefreshCount = freeRefreshCount;

  if (!isButton && gameState.offerRewardOffers
    && Array.isArray(gameState.offerRewardOffers.templateId)
    && gameState.offerRewardOffers.templateId.length > 0) {
    const payload = {
      ...gameState.offerRewardOffers,
      rewardTimes: bountyDailyCount(gameState, nowMs),
      freeTimes: freeRefreshCount,
    };
    account.gameState = {
      ...gameState,
      offerRewardOffers: payload,
      offerRewardRefresh: refreshState,
      offerRewardDailyDayKey: dayKey,
      offerRewardDailyCount: bountyDailyCount(gameState, nowMs),
    };
    return { ok: true, resource: 'offer-reward-refresh', offerRewardPayload: payload,
      paidWithBound: 0, paidWithBalens: 0, freeRefreshCount };
  }

  if (isButton && freeRefreshCount >= 2) {
    const refreshPrice = Math.max(0, asInt(price, 3));
    const boundBalens = Math.max(0, asInt(gameState.boundBalens ?? gameState.giftToken));
    const balens = Math.max(0, asInt(gameState.balens ?? gameState.point));
    const allowBound = Number(request && request.payType) === 0;
    paidWithBound = allowBound ? Math.min(boundBalens, refreshPrice) : 0;
    paidWithBalens = refreshPrice - paidWithBound;
    if (balens < paidWithBalens) return { ok: false, reason: 'insufficient-balens' };
  } else if (isButton) {
    nextFreeRefreshCount += 1;
  }

  const rewardTimes = bountyDailyCount(gameState, nowMs);
  const generated = createStandardBountyOffers(
    rows,
    account.grade,
    nowMs,
    options.random,
    rewardTimes,
    nextFreeRefreshCount,
  );
  if (!generated.ok) return generated;

  const nextState = {
    ...gameState,
    offerRewardOffers: generated.payload,
    offerRewardRefresh: { ...refreshState, freeRefreshCount: nextFreeRefreshCount },
    offerRewardDailyDayKey: dayKey,
    offerRewardDailyCount: rewardTimes,
  };
  if (paidWithBound) {
    nextState.boundBalens = Math.max(0, asInt(gameState.boundBalens ?? gameState.giftToken) - paidWithBound);
  }
  if (paidWithBalens) {
    nextState.balens = Math.max(0, asInt(gameState.balens ?? gameState.point) - paidWithBalens);
  }
  account.gameState = nextState;
  return {
    ok: true,
    resource: 'offer-reward-refresh',
    offerRewardPayload: generated.payload,
    paidWithBound,
    paidWithBalens,
    freeRefreshCount: nextFreeRefreshCount,
  };
}

function useEnhancedBountyScroll(account, request, template, rows, options = {}) {
  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const position = Number(request && request.pos);
  const count = Math.floor(Number(request && request.count) || 1);
  const stack = inventory.find((entry) => Number(entry.pos) === position
    && Number(entry.bagType ?? 1) === bagType
    && (Number(entry.objectId) || 0) === 0
    && Number(entry.templateId) === ENHANCED_BOUNTY_SCROLL_ID);
  if (bagType !== 1 || count !== 1 || !stack || Number(stack.count) < 1) {
    return { ok: false, reason: 'insufficient-count' };
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const created = createEnhancedBountyOffer(rows, account.grade, nowMs, options.random);
  if (!created.ok) return created;

  const nextInventory = inventory.map((entry) => ({ ...entry }));
  const index = nextInventory.findIndex((entry) => Number(entry.pos) === position
    && Number(entry.bagType ?? 1) === bagType
    && (Number(entry.objectId) || 0) === 0
    && Number(entry.templateId) === ENHANCED_BOUNTY_SCROLL_ID);
  nextInventory[index].count = Math.max(0, Number(nextInventory[index].count) - 1);
  if (nextInventory[index].count === 0) nextInventory.splice(index, 1);

  account.gameState = {
    ...gameState,
    inventory: nextInventory,
    offerRewardOffers: {
      ...created.payload,
      rewardTimes: bountyDailyCount(gameState, nowMs),
      freeTimes: String((gameState.offerRewardRefresh || {}).dayKey || '')
        === bountyDayKey(nowMs)
        ? Math.max(0, asInt((gameState.offerRewardRefresh || {}).freeRefreshCount))
        : 0,
    },
  };
  return {
    ok: true,
    resource: 'offer-reward-scroll',
    consumed: 1,
    offerRewardPayload: account.gameState.offerRewardOffers,
    gradeBefore: Math.max(1, asInt(account.grade, 1)),
    gradeAfter: Math.max(1, asInt(account.grade, 1)),
  };
}

function bountyConditions(conditionRows, templateId) {
  return (Array.isArray(conditionRows) ? conditionRows : [])
    .filter((row) => Number(row.TemplateId) === Number(templateId))
    .sort((left, right) => asInt(left.CondictionId) - asInt(right.CondictionId))
    .slice(0, 4);
}

function bountyTaskInfo(active, conditionRows, overrides = {}) {
  if (!active || !Number(active.templateId)) return null;
  const conditions = bountyConditions(conditionRows, active.templateId);
  const progress = Array.isArray(active.conditionProgress) ? active.conditionProgress : [];
  const payload = {
    templateId: Number(active.templateId),
    // `isComplete` is the server's removal/claim signal. Objective completion
    // is represented by the condition counters so the client keeps the card
    // visible until the player claims it.
    isComplete: false,
    completedDate: '',
    repeatFinish: 0,
    isAccept: true,
    isSelect: true,
    quality: Math.max(0, asInt(active.quality)),
  };
  for (let index = 0; index < 4; index += 1) {
    payload[`condition_${index + 1}`] = Math.max(0, asInt(progress[index]));
  }
  return { ...payload, ...overrides };
}

function conditionTarget(row) {
  return Math.max(1, asInt(row && row.Para2, 1));
}

function liveConditionProgress(row, account, pawnTemplates) {
  const gameState = account && account.gameState || {};
  if (Number(row && row.CondictionType) === 1) {
    const sonType = Number(row.Para1) || 0;
    const templates = pawnTemplates instanceof Map ? pawnTemplates : new Map(
      (Array.isArray(pawnTemplates) ? pawnTemplates : [])
        .map((entry) => [Number(entry.TemplateId), entry]),
    );
    const countMatchingTroops = (rows) => (Array.isArray(rows) ? rows : [])
      .reduce((sum, stock) => {
        const template = templates.get(Number(stock.templateId));
        return Number(template && template.SonType) === sonType
          ? sum + Math.max(0, asInt(stock.count)) : sum;
      }, 0);
    // Reserve troops and deployed formation troops are stored separately.
    // Bounty cards describe the player's owned troop count, so the live HUD
    // must include both pools instead of appearing stuck after assignment.
    return countMatchingTroops(gameState.troopStock)
      + countMatchingTroops(gameState.armyPawns);
  }
  if (Number(row && row.CondictionType) === 4) {
    const itemId = Number(row.Para1) || 0;
    return (Array.isArray(gameState.inventory) ? gameState.inventory : [])
      .filter((item) => Number(item.templateId) === itemId
        && Number(item.bagType ?? 1) === 1 && (Number(item.objectId) || 0) === 0)
      .reduce((sum, item) => sum + Math.max(0, asInt(item.count)), 0);
  }
  return null;
}

function refreshBountyLiveProgress(account, conditionRows, pawnTemplates) {
  const gameState = account && account.gameState || {};
  const active = gameState.offerRewardActiveTask;
  if (!active || !Number(active.templateId)) return { changed: false, taskInfo: null };
  const conditions = bountyConditions(conditionRows, active.templateId);
  const progress = Array.isArray(active.conditionProgress) ? active.conditionProgress.slice(0, 4) : [];
  while (progress.length < conditions.length) progress.push(0);
  let changed = false;
  conditions.forEach((condition, index) => {
    const live = liveConditionProgress(condition, account, pawnTemplates);
    if (live === null) return;
    const next = Math.min(conditionTarget(condition), Math.max(0, asInt(live)));
    if (asInt(progress[index]) !== next) {
      progress[index] = next;
      changed = true;
    }
  });
  if (changed) {
    account.gameState = {
      ...gameState,
      offerRewardActiveTask: { ...active, conditionProgress: progress },
    };
  }
  return {
    changed,
    taskInfo: bountyTaskInfo(account.gameState.offerRewardActiveTask, conditionRows),
  };
}

function bountyTaskIsObjectiveComplete(account, conditionRows, pawnTemplates) {
  refreshBountyLiveProgress(account, conditionRows, pawnTemplates);
  const active = account && account.gameState && account.gameState.offerRewardActiveTask;
  if (!active || !Number(active.templateId)) return false;
  const conditions = bountyConditions(conditionRows, active.templateId);
  if (!conditions.length) return false;
  return conditions.every((condition, index) =>
    asInt(active.conditionProgress && active.conditionProgress[index]) >= conditionTarget(condition));
}

function bountyCampaignKillCount(characterLevel, campaignMaxLevel, levelRange, enemies) {
  const grade = Math.max(1, asInt(characterLevel, 1));
  const campaignCap = Math.max(0, asInt(campaignMaxLevel));
  const referenceLevel = campaignCap > 0 ? Math.min(grade, campaignCap) : grade;
  const range = Math.max(0, asInt(levelRange));
  return (Array.isArray(enemies) ? enemies : []).reduce((total, enemy) => {
    if (!enemy || enemy.defeated === false) return total;
    const level = Math.max(0, asInt(enemy.level));
    if (!level || Math.abs(level - referenceLevel) > range) return total;
    return total + Math.max(1, asInt(enemy.count, 1));
  }, 0);
}

function resolveBountyOfferIndex(gameState, rewardId) {
  const offers = gameState && gameState.offerRewardOffers;
  if (!offers || !Array.isArray(offers.templateId)) return 0;
  const index = asInt(rewardId, -999);
  if (index === -1) {
    const extra = offers.additionalReward;
    return extra && Number(extra.isValid) !== 0 ? Number(extra.id) || 0 : 0;
  }
  const offerIndex = index - (offers.additionalReward ? 1 : 0);
  if (offerIndex < 0 || offerIndex >= offers.templateId.length) return 0;
  if (Array.isArray(offers.isIsValid) && Number(offers.isIsValid[offerIndex]) === 0) return 0;
  return Number(offers.templateId[offerIndex]) || 0;
}

function removeBountyOfferFromList(offers, templateId) {
  if (!offers || !Array.isArray(offers.templateId)) return offers;
  const index = offers.templateId.findIndex((id) => Number(id) === Number(templateId));
  const isAdditional = offers.additionalReward
    && Number(offers.additionalReward.id) === Number(templateId);
  if (index < 0 && !isAdditional) return offers;
  const next = { ...offers };
  if (index >= 0) {
    next.templateId = offers.templateId.filter((_, i) => i !== index);
    if (Array.isArray(offers.isIsValid)) next.isIsValid = offers.isIsValid.filter((_, i) => i !== index);
    if (Array.isArray(offers.qualitys)) next.qualitys = offers.qualitys.filter((_, i) => i !== index);
  }
  if (isAdditional) delete next.additionalReward;
  return next;
}

function acceptBountyTask(account, rewardId, templateRows, conditionRows, options = {}) {
  if (!account) return { ok: false, reason: 'missing-account' };
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const gameState = account.gameState || {};
  const dailyCount = bountyDailyCount(gameState, nowMs);
  const active = gameState.offerRewardActiveTask;
  if (active && Number(active.templateId)) return { ok: false, reason: 'bounty-already-active' };
  if (dailyCount >= MAX_BOUNTY_COMPLETIONS_PER_DAY) {
    return { ok: false, reason: 'bounty-daily-limit' };
  }
  const templateId = resolveBountyOfferIndex(gameState, rewardId);
  const template = (Array.isArray(templateRows) ? templateRows : [])
    .find((row) => Number(row.TemplateId) === templateId && Number(row.Type) === 0);
  if (!template || Number(account.grade) < asInt(template.NeedMinLevel, 1)
    || Number(account.grade) > asInt(template.NeedMaxLevel, 999)) {
    return { ok: false, reason: 'bounty-offer-unavailable' };
  }
  const conditions = bountyConditions(conditionRows, templateId);
  const activeTask = {
    templateId,
    quality: Math.max(0, asInt(
      gameState.offerRewardOffers.additionalReward
        && asInt(rewardId, -999) === -1
        ? gameState.offerRewardOffers.additionalReward.quality
        : gameState.offerRewardOffers.qualitys
          && gameState.offerRewardOffers.qualitys[asInt(rewardId) - (gameState.offerRewardOffers.additionalReward ? 1 : 0)],
      template.Rands,
    )),
    conditionProgress: conditions.map((condition) => {
      const live = liveConditionProgress(condition, account, options.pawnTemplates);
      return live === null ? 0 : Math.min(conditionTarget(condition), Math.max(0, asInt(live)));
    }),
    acceptedAt: nowMs,
  };
  account.gameState = {
    ...gameState,
    offerRewardDailyDayKey: bountyDayKey(nowMs),
    offerRewardDailyCount: dailyCount,
    offerRewardActiveTask: activeTask,
    // The accepted offer leaves the board so it cannot be accepted again
    // while it is active or after it is completed.
    offerRewardOffers: removeBountyOfferFromList(gameState.offerRewardOffers, templateId),
  };
  return {
    ok: true,
    template,
    activeTask,
    taskInfo: bountyTaskInfo(activeTask, conditionRows),
  };
}

function abandonBountyTask(account, templateId) {
  const active = account && account.gameState && account.gameState.offerRewardActiveTask;
  if (!active || Number(active.templateId) !== Number(templateId)) {
    return { ok: false, reason: 'bounty-task-not-active' };
  }
  const removedInfo = bountyTaskInfo(active, [], {
    isComplete: true,
    completedDate: new Date().toLocaleString('sv-SE'),
  });
  account.gameState = { ...(account.gameState || {}), offerRewardActiveTask: null };
  return { ok: true, removedInfo };
}

function recordBountyProgress(account, conditionType, action = {}, conditionRows = []) {
  const gameState = account && account.gameState || {};
  const active = gameState.offerRewardActiveTask;
  if (!active || !Number(active.templateId)) return { changed: false, taskInfo: null };
  const conditions = bountyConditions(conditionRows, active.templateId);
  const progress = Array.isArray(active.conditionProgress) ? active.conditionProgress.slice(0, 4) : [];
  while (progress.length < conditions.length) progress.push(0);
  const amount = Math.max(0, asInt(action.amount, 1));
  let changed = false;
  conditions.forEach((row, index) => {
    if (Number(row.CondictionType) !== Number(conditionType)) return;
    if (action.conditionId !== undefined && Number(row.CondictionId) !== Number(action.conditionId)) return;
    if (typeof action.predicate === 'function' && !action.predicate(row)) return;
    if (amount <= 0) return;
    const next = Math.min(conditionTarget(row), Math.max(0, asInt(progress[index])) + amount);
    if (next !== asInt(progress[index])) {
      progress[index] = next;
      changed = true;
    }
  });
  if (changed) {
    account.gameState = {
      ...gameState,
      offerRewardActiveTask: { ...active, conditionProgress: progress },
    };
  }
  return {
    changed,
    taskInfo: bountyTaskInfo(account.gameState.offerRewardActiveTask || active, conditionRows),
  };
}

function recordBountyNpcVisit(account, conditionRows, node) {
  if (!node || Number(node.MapId) !== 10000) return { changed: false, taskInfo: null };
  const active = account && account.gameState && account.gameState.offerRewardActiveTask;
  if (!active) return { changed: false, taskInfo: null };
  let changed = false;
  for (const row of bountyConditions(conditionRows, active.templateId)) {
    const type = Number(row.CondictionType);
    if (![16, 21].includes(type)) continue;
    const [mapId, nodeId] = String(row.Para4 || '').split(',').map((value) => Number(value.trim()));
    if (mapId !== Number(node.MapId) || nodeId !== Number(node.Id)) continue;
    changed = recordBountyProgress(account, type, {
      conditionId: row.CondictionId,
      amount: 1,
    }, conditionRows).changed || changed;
  }
  return {
    changed,
    taskInfo: bountyTaskInfo(account.gameState.offerRewardActiveTask, conditionRows),
  };
}

function bountyOfferPayloadForAccount(account, nowMs = Date.now()) {
  const offers = account && account.gameState && account.gameState.offerRewardOffers;
  if (!offers || !Array.isArray(offers.templateId)) return null;
  const refresh = account.gameState.offerRewardRefresh || {};
  return {
    ...offers,
    rewardTimes: bountyDailyCount(account.gameState, nowMs),
    freeTimes: String(refresh.dayKey || '') === bountyDayKey(nowMs)
      ? Math.max(0, asInt(refresh.freeRefreshCount)) : 0,
  };
}

function completeBountyTask(account, templateId, nowMs = Date.now()) {
  const active = account && account.gameState && account.gameState.offerRewardActiveTask;
  if (!active || Number(active.templateId) !== Number(templateId)) {
    return { ok: false, reason: 'bounty-task-not-active' };
  }
  const nextCount = bountyDailyCount(account.gameState, nowMs) + 1;
  const heroRoadProgress = { ...(account.gameState.heroRoadProgress || {}) };
  if (Number(active.quality) >= 5) {
    heroRoadProgress.goldBountyCompletions = Math.min(0x7fffffff,
      Math.max(0, asInt(heroRoadProgress.goldBountyCompletions)) + 1);
  }
  account.gameState = {
    ...account.gameState,
    offerRewardDailyDayKey: bountyDayKey(nowMs),
    offerRewardDailyCount: nextCount,
    offerRewardActiveTask: null,
    heroRoadProgress,
    // Also drop the offer here so a bounty accepted before this fix does
    // not stay on the board after it is completed.
    offerRewardOffers: removeBountyOfferFromList(
      account.gameState.offerRewardOffers, templateId),
  };
  return {
    ok: true,
    completedCount: nextCount,
    completedInfo: bountyTaskInfo(active, [], {
      isComplete: true,
      completedDate: new Date(nowMs).toLocaleString('sv-SE'),
    }),
  };
}

module.exports = {
  ENHANCED_BOUNTY_SCROLL_ID,
  MAX_BOUNTY_COMPLETIONS_PER_DAY,
  OFFER_REWARD_LIST_SIZE,
  acceptBountyTask,
  abandonBountyTask,
  bountyCampaignKillCount,
  bountyDailyCount,
  bountyOfferPayloadForAccount,
  bountyTaskInfo,
  bountyTaskIsObjectiveComplete,
  completeBountyTask,
  createEnhancedBountyOffer,
  createStandardBountyOffers,
  eligibleRewardTemplates,
  recordBountyNpcVisit,
  recordBountyProgress,
  refreshBountyLiveProgress,
  refreshStandardBountyOffers,
  setBountyDailyCount,
  useEnhancedBountyScroll,
};
