'use strict';

const crypto = require('node:crypto');

const SKY_RELIC_CALENDAR_ID = 'sky-relic';
const SKY_RELIC_DRAW_CURRENCY_ID = 2200002;
const SKY_RELIC_VOUCHER_ID = 2200003;
const SKY_RELIC_DAILY_RESET_HOUR = 5;
const SKY_RELIC_DRAW_COSTS = Object.freeze({ 1: 1, 10: 10, 50: 45 });
const SKY_RELIC_BASE_PITY = Object.freeze({ fashion: 200, mount: 400 });
// The official score panels show 2 points after two draws and 80 after 80.
const SKY_RELIC_POINTS_PER_DRAW = 1;
const SKY_RELIC_ROUND_COUNT = 3;

// Display names shown in the Sky Relic window (tab titles, featured title, draw
// records). Official 4.2.1.0 pt-BR names: mount 8667 is "Monte de Neve
// Gigante"; the Frost Giant Heir fashion set pieces are "…do Herdeiro do
// Gigante de Gelo" (items 1098321/1108321/1118321/1128321).
const SKY_RELIC_FASHION_DISPLAY_NAME = 'O Herdeiro do Gigante de Gelo';
const SKY_RELIC_MOUNT_DISPLAY_NAME = 'Monte de Neve Gigante';

// Reward rows transcribed from the official Sky Relic ranking panel. Item IDs
// were matched to the shipped 4.2.1 item catalog and artwork.
const SKY_RELIC_ROUND_RANK_REWARDS = Object.freeze([
  Object.freeze({ minRank: 1, maxRank: 1, requiredScore: 3000, items: Object.freeze([
    Object.freeze([2100036, 1]), Object.freeze([208085, 1]), Object.freeze([2300306, 50]),
    Object.freeze([208056, 10]), Object.freeze([2030102, 10]),
  ]) }),
  Object.freeze({ minRank: 2, maxRank: 2, requiredScore: 2000, items: Object.freeze([
    Object.freeze([2300306, 40]), Object.freeze([208056, 8]),
    Object.freeze([2030102, 8]), Object.freeze([2200003, 150]),
  ]) }),
  Object.freeze({ minRank: 3, maxRank: 3, requiredScore: 1000, items: Object.freeze([
    Object.freeze([2300306, 30]), Object.freeze([208056, 5]),
    Object.freeze([2030102, 5]), Object.freeze([2200003, 100]),
  ]) }),
  Object.freeze({ minRank: 4, maxRank: 10, requiredScore: 500, items: Object.freeze([
    Object.freeze([2300306, 20]), Object.freeze([208056, 3]),
    Object.freeze([2030102, 3]), Object.freeze([2200003, 50]),
  ]) }),
  Object.freeze({ minRank: 11, maxRank: 50, requiredScore: 200, items: Object.freeze([
    Object.freeze([2300306, 10]), Object.freeze([208056, 1]),
    Object.freeze([2030102, 1]), Object.freeze([2200003, 30]),
  ]) }),
]);

const SKY_RELIC_TOTAL_RANK_REWARDS = Object.freeze([
  Object.freeze({ minRank: 1, maxRank: 1, requiredScore: 12000, items: Object.freeze([
    Object.freeze([2170005, 1]), Object.freeze([2160041, 36]), Object.freeze([2124002, 1]),
    Object.freeze([2200003, 800]), Object.freeze([208068, 3]), Object.freeze([2300302, 5]),
    Object.freeze([2273214, 5]), Object.freeze([208069, 3]),
  ]) }),
  Object.freeze({ minRank: 2, maxRank: 2, requiredScore: 10000, items: Object.freeze([
    Object.freeze([2124003, 1]), Object.freeze([2160041, 27]), Object.freeze([2200003, 500]),
    Object.freeze([208068, 2]), Object.freeze([2300302, 4]), Object.freeze([2273214, 4]),
    Object.freeze([208069, 2]),
  ]) }),
  Object.freeze({ minRank: 3, maxRank: 3, requiredScore: 8000, items: Object.freeze([
    Object.freeze([2124004, 1]), Object.freeze([2160041, 18]), Object.freeze([2200003, 300]),
    Object.freeze([208068, 1]), Object.freeze([2300302, 3]), Object.freeze([2273214, 3]),
    Object.freeze([208069, 1]),
  ]) }),
  Object.freeze({ minRank: 4, maxRank: 10, requiredScore: 4000, items: Object.freeze([
    Object.freeze([2160041, 9]), Object.freeze([2200003, 200]),
    Object.freeze([2300302, 2]), Object.freeze([2273214, 2]),
  ]) }),
]);

const SKY_RELIC_TYPES = Object.freeze({
  FASHION: 100,
  MOUNT: 101,
  EXCHANGE: 110,
  TOTAL_RANK: 120,
  ROUND_RANK: 121,
});

const COMMON_REWARDS = Object.freeze([
  [2200003, 10, 6.6],
  [208051, 1, 2.2],
  [208020, 1, 3.6],
  [208067, 1, 2.2],
  [2125092, 20, 3.0],
  [2125143, 10, 3.5],
  [208037, 2, 4.0],
  [2126473, 2, 8.0],
  [-910, 100, 3.2],
  [2060011, 1, 3.2],
  [2126219, 1, 3.2],
  [2271001, 50, 5.0],
  [2300303, 3, 8.0],
  [208052, 2, 8.0],
  [2300001, 100, 2.5],
  [208017, 5, 8.8],
  [208023, 5, 8.8],
  [3040001, 5, 8.8],
  [2030102, 2, 7.0],
]);

const FASHION_FEATURED_REWARDS = Object.freeze([
  [1098321, 1, 0.1],
  [1108321, 1, 0.1],
  [1118321, 1, 0.1],
  [1128321, 1, 0.1],
]);

const MOUNT_FEATURED_REWARDS = Object.freeze([
  [2183446, 1, 0.4],
]);

const SKY_RELIC_EXCHANGE_OFFERS = Object.freeze([
  [208027, 4, 1, 1, 20],
  [208051, 1, 12, 1, 50],
  [208053, 5, 15, 1, 30],
  [208055, 1, 400, 1, 1],
  [208062, 1, 30, 1, 1],
  [208079, 1, 100, 2, 1],
  [1098235, 1, 240, 1, 1],
  [1108235, 1, 160, 1, 1],
  [1118235, 1, 160, 1, 1],
  [1128235, 1, 200, 1, 1],
  [2030101, 100, 1, 0, 0],
  [2030503, 1, 7, 2, 10],
  [2032101, 1, 15, 1, 1],
  [2032201, 1, 50, 1, 1],
  [2124031, 1, 200, 1, 1],
  [2124066, 1, 200, 1, 1],
  [2125057, 10, 10, 1, 30],
  [2125087, 1, 6, 1, 100],
  [2125147, 10, 20, 1, 20],
  [2125148, 10, 5, 1, 50],
  [2125150, 1, 2, 1, 50],
  [2131058, 1, 5, 1, 10],
  [2131141, 1, 18, 1, 100],
  [2131150, 1, 30, 1, 50],
  [2131179, 1, 10, 1, 10],
  [2131180, 1, 10, 1, 10],
  [2180867, 1, 540, 1, 1],
  [2230033, 1, 30, 1, 1],
  [2230052, 1, 30, 1, 1],
  [2300302, 1, 20, 1, 50],
  [2300306, 1, 2, 1, 100],
].map(([templateId, rewardCount, voucherCost, limitType, limit]) => Object.freeze({
  templateId, rewardCount, voucherCost, limitType, limit,
})));

function typeKey(type) {
  return Number(type) === SKY_RELIC_TYPES.MOUNT ? 'mount' : 'fashion';
}

function activeIdForEvent(event, type) {
  const eventNumber = Math.max(1, Math.floor(Number(event && event.event_id) || 1));
  const tail = String(eventNumber * 1000 + Math.max(0, Math.floor(Number(type) || 0)))
    .slice(-12).padStart(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
}

function activeIdsForEvent(event) {
  return Object.fromEntries(Object.values(SKY_RELIC_TYPES)
    .map((type) => [type, activeIdForEvent(event, type)]));
}

function skyRelicRoundWindows(event) {
  // Official rank rewards show three rounds; local temporary events divide
  // their configured window into three equal periods.
  const startAt = Math.max(0, Math.floor(Number(event && event.starts_at) || Date.now()));
  const configuredEnd = Math.floor(Number(event && event.ends_at) || 0);
  const endAt = configuredEnd > startAt
    ? configuredEnd : startAt + 7 * 24 * 60 * 60 * 1000;
  const duration = Math.max(SKY_RELIC_ROUND_COUNT, endAt - startAt);
  return Array.from({ length: SKY_RELIC_ROUND_COUNT }, (_, index) => ({
    round: index + 1,
    startAt: Math.floor(startAt + (duration * index) / SKY_RELIC_ROUND_COUNT),
    endAt: index + 1 === SKY_RELIC_ROUND_COUNT
      ? endAt : Math.floor(startAt + (duration * (index + 1)) / SKY_RELIC_ROUND_COUNT),
  }));
}

function skyRelicRoundIndex(event, now = Date.now()) {
  const windows = skyRelicRoundWindows(event);
  const timestamp = Math.floor(Number(now) || Date.now());
  return windows.find((window) => timestamp >= window.startAt && timestamp < window.endAt)?.round
    || (timestamp < windows[0].startAt ? 1 : SKY_RELIC_ROUND_COUNT);
}

function skyRelicRoundActiveId(event, round) {
  const index = Math.min(SKY_RELIC_ROUND_COUNT, Math.max(1, Math.floor(Number(round) || 1)));
  return activeIdForEvent(event, SKY_RELIC_TYPES.ROUND_RANK + ((index - 1) * 1000));
}

function skyRelicRankAwardTemplates(activeId, tiers) {
  return tiers.map((tier) => buildAwardTemplate(activeId, {
    templateId: tier.items[0] && tier.items[0][0],
    templateCount: tier.items[0] && tier.items[0][1],
  }, {
    remain_1: `${tier.minRank},${tier.maxRank}`,
    remain_2: tier.items.map(([itemId, count]) => `${itemId},${count}`).join('|'),
    remain_3: tier.requiredScore,
  }));
}

function selectSkyRelicRankReward(isTotal, rank, score) {
  const safeRank = Math.floor(Number(rank) || 0);
  const safeScore = Math.floor(Number(score) || 0);
  if (safeRank <= 0 || safeScore <= 0) return null;
  const tiers = isTotal ? SKY_RELIC_TOTAL_RANK_REWARDS : SKY_RELIC_ROUND_RANK_REWARDS;
  return tiers.find((tier) => safeRank <= tier.maxRank && safeScore >= tier.requiredScore) || null;
}

function eventWindowKey(event) {
  return String(Math.max(0, Math.floor(Number(event && event.event_id) || 0)));
}

function freshLottery(eventKey, key) {
  return {
    eventKey,
    totalScore: 0,
    roundScore: 0,
    roundScores: { 1: 0, 2: 0, 3: 0 },
    totalDraws: 0,
    lottery: {
      fashion: { draws: 0, jackpotRemaining: SKY_RELIC_BASE_PITY.fashion, nextFreeAt: 0 },
      mount: { draws: 0, jackpotRemaining: SKY_RELIC_BASE_PITY.mount, nextFreeAt: 0 },
    },
    exchangeEventCounts: {},
    exchangeDailyCounts: {},
    records: [],
    settlement: { rounds: {}, total: null },
    archive: Array.isArray(key && key.archive) ? key.archive.slice(-5) : [],
  };
}

function normalizeSkyRelicState(gameState, event) {
  const key = eventWindowKey(event);
  const prior = gameState && gameState.skyRelic;
  if (!prior || String(prior.eventKey || '') !== key) {
    const archive = Array.isArray(prior && prior.archive) ? [...prior.archive] : [];
    if (prior && prior.eventKey && (Number(prior.totalDraws) || 0) > 0) {
      archive.push({
        eventKey: String(prior.eventKey),
        totalScore: Math.max(0, Math.floor(Number(prior.totalScore) || 0)),
        totalDraws: Math.max(0, Math.floor(Number(prior.totalDraws) || 0)),
        endedAt: Date.now(),
      });
    }
    return freshLottery(key, { archive });
  }

  const state = freshLottery(key, prior);
  state.totalScore = Math.max(0, Math.floor(Number(prior.totalScore) || 0));
  if (prior.roundScores && typeof prior.roundScores === 'object' && !Array.isArray(prior.roundScores)) {
    for (let round = 1; round <= SKY_RELIC_ROUND_COUNT; round += 1) {
      state.roundScores[round] = Math.max(0, Math.floor(Number(prior.roundScores[round]) || 0));
    }
  } else {
    // Preserve scores from the initial single-round implementation when the
    // temporary event is upgraded to its three official ranking periods.
    state.roundScores[skyRelicRoundIndex(event)] = Math.max(0,
      Math.floor(Number(prior.roundScore) || 0));
  }
  state.roundScore = state.roundScores[skyRelicRoundIndex(event)];
  state.totalDraws = Math.max(0, Math.floor(Number(prior.totalDraws) || 0));
  for (const keyName of ['fashion', 'mount']) {
    const old = prior.lottery && prior.lottery[keyName];
    if (!old || typeof old !== 'object') continue;
    state.lottery[keyName] = {
      draws: Math.max(0, Math.floor(Number(old.draws) || 0)),
      jackpotRemaining: Math.max(1, Math.floor(Number(old.jackpotRemaining)
        || SKY_RELIC_BASE_PITY[keyName])),
      nextFreeAt: Math.max(0, Math.floor(Number(old.nextFreeAt) || 0)),
    };
  }
  state.exchangeEventCounts = prior.exchangeEventCounts && typeof prior.exchangeEventCounts === 'object'
    ? { ...prior.exchangeEventCounts } : {};
  state.exchangeDailyCounts = prior.exchangeDailyCounts && typeof prior.exchangeDailyCounts === 'object'
    ? { ...prior.exchangeDailyCounts } : {};
  state.records = Array.isArray(prior.records) ? prior.records.slice(-200) : [];
  const priorSettlement = prior.settlement && typeof prior.settlement === 'object'
    ? prior.settlement : {};
  state.settlement = {
    rounds: priorSettlement.rounds && typeof priorSettlement.rounds === 'object'
      ? { ...priorSettlement.rounds } : {},
    total: priorSettlement.total && typeof priorSettlement.total === 'object'
      ? { ...priorSettlement.total } : null,
  };
  return state;
}

function drawPool(type) {
  const featured = Number(type) === SKY_RELIC_TYPES.MOUNT
    ? MOUNT_FEATURED_REWARDS : FASHION_FEATURED_REWARDS;
  const common = Number(type) === SKY_RELIC_TYPES.MOUNT
    ? COMMON_REWARDS.map(([id, count, weight]) => [id === 2300303 ? 2300305 : id, count, weight])
    : COMMON_REWARDS;
  return [
    ...featured.map(([itemId, count, chance]) => ({
      itemId, count, chance, weight: Math.round(chance * 1000), featured: true,
    })),
    ...common.map(([itemId, count, chance]) => ({
      itemId, count, chance, weight: Math.round(chance * 1000), featured: false,
    })),
  ];
}

function buildAwardTemplate(uuid, item, options = {}) {
  return {
    uuid,
    templateId: Math.floor(Number(item.templateId ?? item.itemId) || 0),
    templateType: Math.floor(Number(item.templateType) || 1),
    templateCount: Math.max(1, Math.floor(Number(item.templateCount ?? item.count) || 1)),
    templateShow: options.templateShow === undefined ? 1 : Number(options.templateShow) || 0,
    isBind: Number(options.isBind) || 0,
    isNotice: Number(options.isNotice) || 0,
    remain_1: String(options.remain_1 ?? ''),
    remain_2: String(options.remain_2 ?? ''),
    remain_3: String(options.remain_3 ?? ''),
    remain_4: String(options.remain_4 ?? ''),
  };
}

function lotteryAwardTemplates(activeId, type) {
  return drawPool(type).map((reward) => buildAwardTemplate(activeId, reward, {
    // The client uses templateShow to assemble the central featured avatar or
    // mount as well as to render the probability list. Only jackpot items are
    // part of that featured display; all pool entries still remain in the
    // probability list.
    templateShow: reward.featured ? 1 : 0,
    isNotice: reward.featured ? 1 : 0,
    remain_3: `${reward.chance}%`,
  }));
}

function exchangeAwardTemplates(activeId) {
  return SKY_RELIC_EXCHANGE_OFFERS.map((offer) => buildAwardTemplate(activeId, {
    templateId: offer.templateId,
    templateCount: offer.rewardCount,
  }, {
    remain_1: offer.limitType,
    remain_2: offer.limit,
    remain_3: offer.voucherCost,
  }));
}

function activeTemplates(event) {
  const activeIds = activeIdsForEvent(event);
  const roundWindows = skyRelicRoundWindows(event);
  const startTime = Number(event.starts_at) || Date.now();
  const endTime = Number(event.ends_at) || (startTime + 7 * 24 * 60 * 60 * 1000);
  const date = (timestamp) => {
    const d = new Date(timestamp);
    const part = (value) => String(value).padStart(2, '0');
    return `${d.getFullYear()}-${part(d.getMonth() + 1)}-${part(d.getDate())} `
      + `${part(d.getHours())}:${part(d.getMinutes())}:${part(d.getSeconds())}`;
  };
  const common = {
    startTime: date(startTime),
    endTime: date(endTime),
    showTime: date(endTime),
    param1: SKY_RELIC_DRAW_CURRENCY_ID,
    param2: 0,
    param3: 0,
    param5: '',
    param6: '100',
    desc: '',
  };
  return [
    {
      ...common, uuid: activeIds[SKY_RELIC_TYPES.FASHION], type: SKY_RELIC_TYPES.FASHION,
      param4: SKY_RELIC_BASE_PITY.fashion, param5: SKY_RELIC_FASHION_DISPLAY_NAME,
      desc: 'Relíquia de Moda',
      awardTemp: lotteryAwardTemplates(activeIds[SKY_RELIC_TYPES.FASHION], SKY_RELIC_TYPES.FASHION),
    },
    {
      ...common, uuid: activeIds[SKY_RELIC_TYPES.MOUNT], type: SKY_RELIC_TYPES.MOUNT,
      param4: SKY_RELIC_BASE_PITY.mount, param5: SKY_RELIC_MOUNT_DISPLAY_NAME,
      desc: 'Relíquia de Montaria',
      awardTemp: lotteryAwardTemplates(activeIds[SKY_RELIC_TYPES.MOUNT], SKY_RELIC_TYPES.MOUNT),
    },
    {
      ...common, uuid: activeIds[SKY_RELIC_TYPES.EXCHANGE], type: SKY_RELIC_TYPES.EXCHANGE,
      param1: SKY_RELIC_VOUCHER_ID,
      param4: 0, desc: 'Troca de Relíquia',
      awardTemp: exchangeAwardTemplates(activeIds[SKY_RELIC_TYPES.EXCHANGE]),
    },
    {
      ...common, uuid: activeIds[SKY_RELIC_TYPES.TOTAL_RANK], type: SKY_RELIC_TYPES.TOTAL_RANK,
      param4: 0, desc: 'Ranking de Pontuação Total',
      awardTemp: skyRelicRankAwardTemplates(activeIds[SKY_RELIC_TYPES.TOTAL_RANK],
        SKY_RELIC_TOTAL_RANK_REWARDS),
    },
    ...roundWindows.map((window) => {
      const activeId = skyRelicRoundActiveId(event, window.round);
      return {
        ...common,
        uuid: activeId,
        type: SKY_RELIC_TYPES.ROUND_RANK,
        startTime: date(window.startAt),
        endTime: date(window.endAt),
        showTime: date(window.endAt),
        param4: 0,
        desc: `Ranking da ${['1ª', '2ª', '3ª'][window.round - 1]} rodada`,
        awardTemp: skyRelicRankAwardTemplates(activeId, SKY_RELIC_ROUND_RANK_REWARDS),
      };
    }),
  ];
}

function selectReward(type, jackpotRemaining, randomInt = crypto.randomInt) {
  const pool = drawPool(type);
  if (Number(jackpotRemaining) <= 1) {
    const featured = pool.filter((entry) => entry.featured);
    return featured[randomInt(featured.length)];
  }
  const total = pool.reduce((sum, entry) => sum + entry.weight, 0);
  let roll = randomInt(total);
  for (const entry of pool) {
    roll -= entry.weight;
    if (roll < 0) return entry;
  }
  return pool[pool.length - 1];
}

function nextDailyResetAt(now = Date.now()) {
  const next = new Date(now);
  next.setHours(SKY_RELIC_DAILY_RESET_HOUR, 0, 0, 0);
  if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return next.getTime();
}

function dailyResetKey(now = Date.now()) {
  const shifted = new Date(now - SKY_RELIC_DAILY_RESET_HOUR * 60 * 60 * 1000);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}`
    + `-${String(shifted.getDate()).padStart(2, '0')}`;
}

function availableLotteryState(state, type) {
  const key = typeKey(type);
  const lottery = state.lottery[key];
  const freeAt = Math.max(0, Number(lottery.nextFreeAt) || 0);
  const date = new Date(freeAt);
  const pad = (part) => String(part).padStart(2, '0');
  return {
    activeId: '',
    freshTime: freeAt > 0 ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
      : '2000-01-01 00:00:00',
    times: Math.max(1, Number(lottery.jackpotRemaining) || SKY_RELIC_BASE_PITY[key]),
  };
}

function offerById(templateId) {
  return SKY_RELIC_EXCHANGE_OFFERS.find((offer) => offer.templateId === Number(templateId)) || null;
}

function exchangeCounter(state, offer, now = Date.now()) {
  const eventCount = Math.max(0, Math.floor(Number(state.exchangeEventCounts[offer.templateId]) || 0));
  const day = dailyResetKey(now);
  const daily = state.exchangeDailyCounts[day] && typeof state.exchangeDailyCounts[day] === 'object'
    ? state.exchangeDailyCounts[day] : {};
  return offer.limitType === 2
    ? Math.max(0, Math.floor(Number(daily[offer.templateId]) || 0))
    : eventCount;
}

function incrementExchangeCounter(state, offer, count, now = Date.now()) {
  state.exchangeEventCounts[offer.templateId] = Math.max(0,
    Math.floor(Number(state.exchangeEventCounts[offer.templateId]) || 0)) + count;
  if (offer.limitType === 2) {
    const day = dailyResetKey(now);
    const daily = state.exchangeDailyCounts[day] && typeof state.exchangeDailyCounts[day] === 'object'
      ? { ...state.exchangeDailyCounts[day] } : {};
    daily[offer.templateId] = Math.max(0, Math.floor(Number(daily[offer.templateId]) || 0)) + count;
    state.exchangeDailyCounts = { [day]: daily };
  }
}

module.exports = {
  SKY_RELIC_CALENDAR_ID,
  SKY_RELIC_DRAW_CURRENCY_ID,
  SKY_RELIC_VOUCHER_ID,
  SKY_RELIC_DAILY_RESET_HOUR,
  SKY_RELIC_DRAW_COSTS,
  SKY_RELIC_BASE_PITY,
  SKY_RELIC_POINTS_PER_DRAW,
  SKY_RELIC_ROUND_COUNT,
  SKY_RELIC_FASHION_DISPLAY_NAME,
  SKY_RELIC_MOUNT_DISPLAY_NAME,
  SKY_RELIC_ROUND_RANK_REWARDS,
  SKY_RELIC_TOTAL_RANK_REWARDS,
  SKY_RELIC_TYPES,
  SKY_RELIC_EXCHANGE_OFFERS,
  activeIdForEvent,
  activeIdsForEvent,
  activeTemplates,
  availableLotteryState,
  dailyResetKey,
  drawPool,
  eventWindowKey,
  exchangeCounter,
  incrementExchangeCounter,
  normalizeSkyRelicState,
  nextDailyResetAt,
  offerById,
  selectSkyRelicRankReward,
  selectReward,
  skyRelicRoundActiveId,
  skyRelicRoundIndex,
  skyRelicRoundWindows,
  typeKey,
};
