'use strict';

const { scheduleOccurrence } = require('./realm-day-clock');

const MEMORY_CARD_KEY_ITEM_ID = 2131060;
const MEMORY_CARD_OPERATIONS = Object.freeze({ OPEN: 1, CHOOSE: 2, BUY: 3, REFRESH: 4 });
const MEMORY_CARD_COUNT = 20;
const MEMORY_CARD_PAIR_COUNT = MEMORY_CARD_COUNT / 2;
const MEMORY_CARD_EVENT_ID = 'local-memory-card-v1';

function dailyResetKey(now = Date.now(), timeZone = 'Europe/Bucharest') {
  const date = new Date(Number(now) || Date.now());
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const resetDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  if (Number(values.hour) < 5) resetDate.setUTCDate(resetDate.getUTCDate() - 1);
  return resetDate.toISOString().slice(0, 10);
}

function randomIndex(length, random = Math.random) {
  if (!Number.isInteger(length) || length <= 0) return -1;
  return Math.min(length - 1, Math.max(0, Math.floor(Number(random()) * length)));
}

function shuffle(values, random = Math.random) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = randomIndex(index + 1, random);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function validRewardRows(rows, type, itemTemplates) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row && row.Type) === type
      && Number.isInteger(Number(row && row.Id))
      && Number.isInteger(Number(row && row.ItemId))
      && Number(row.ItemId) > 0
      && Number.isInteger(Number(row && row.ItemNum))
      && Number(row.ItemNum) > 0
      && itemTemplates && itemTemplates.has(Number(row.ItemId)))
    .map((row) => ({
      rowId: Number(row.Id),
      itemId: Number(row.ItemId),
      count: Number(row.ItemNum),
      type,
    }));
}

function createBoard(rows, itemTemplates, random = Math.random) {
  const normalRows = validRewardRows(rows, 1, itemTemplates);
  const specialRows = validRewardRows(rows, 2, itemTemplates);
  if (normalRows.length < MEMORY_CARD_PAIR_COUNT - 1 || !specialRows.length) return null;

  const special = specialRows[randomIndex(specialRows.length, random)];
  const eligible = normalRows.filter((row) => row.itemId !== special.itemId || row.count !== special.count);
  if (eligible.length < MEMORY_CARD_PAIR_COUNT - 1) return null;
  const normal = shuffle(eligible, random).slice(0, MEMORY_CARD_PAIR_COUNT - 1);
  const pairs = [
    ...normal.map((reward, index) => ({ pairId: `normal-${index + 1}`, ...reward })),
    { pairId: 'special', ...special },
  ];
  const cards = pairs.flatMap((pair) => [
    { pairId: pair.pairId, itemId: pair.itemId, count: pair.count },
    { pairId: pair.pairId, itemId: pair.itemId, count: pair.count },
  ]);
  return {
    board: shuffle(cards, random),
    specialInfo: `${special.itemId},${special.count}`,
  };
}

function defaultState({ rows, itemTemplates, random = Math.random, now = Date.now(), defaults = {} } = {}) {
  const board = createBoard(rows, itemTemplates, random);
  if (!board) return null;
  return {
    eventId: MEMORY_CARD_EVENT_ID,
    dayKey: dailyResetKey(now),
    freeStep: Math.max(0, Math.floor(Number(defaults.freeSteps) || 15)),
    buyStep: 0,
    buyCount: 0,
    round: 1,
    board: board.board,
    specialInfo: board.specialInfo,
    canRefresh: false,
    matchedPositions: [],
    rewards: [],
  };
}

function ensureState(gameState, options = {}) {
  const currentGameState = gameState && typeof gameState === 'object' ? gameState : {};
  const now = Number(options.now) || Date.now();
  let state = currentGameState.memoryCard && typeof currentGameState.memoryCard === 'object'
    ? currentGameState.memoryCard : null;
  let changed = false;
  if (!state || state.eventId !== MEMORY_CARD_EVENT_ID
    || !Array.isArray(state.board) || state.board.length !== MEMORY_CARD_COUNT
    || !Array.isArray(state.matchedPositions) || !Array.isArray(state.rewards)) {
    state = defaultState({ ...options, now });
    if (!state) return { ok: false, reason: 'release-rewards-unavailable', gameState: currentGameState, changed: false };
    changed = true;
  }
  const today = dailyResetKey(now);
  if (state.dayKey !== today) {
    state = {
      ...state,
      dayKey: today,
      freeStep: Math.max(0, Math.floor(Number(options.defaults && options.defaults.freeSteps) || 15)),
      buyCount: 0,
      rewards: [],
    };
    changed = true;
  }
  const matchedPositions = [...new Set(state.matchedPositions.map(Number)
    .filter((value) => Number.isInteger(value) && value >= 0 && value < MEMORY_CARD_COUNT))]
    .sort((a, b) => a - b);
  if (matchedPositions.length !== state.matchedPositions.length
    || matchedPositions.some((value, index) => value !== state.matchedPositions[index])) {
    state = { ...state, matchedPositions };
    changed = true;
  }
  const normalized = {
    ...state,
    freeStep: Math.max(0, Math.floor(Number(state.freeStep) || 0)),
    buyStep: Math.max(0, Math.floor(Number(state.buyStep) || 0)),
    buyCount: Math.max(0, Math.floor(Number(state.buyCount) || 0)),
    round: Math.max(1, Math.floor(Number(state.round) || 1)),
    matchedPositions,
    rewards: state.rewards.filter((reward) => Number(reward && reward.itemId) > 0
      && Number(reward && reward.count) > 0)
      .map((reward) => ({ itemId: Number(reward.itemId), count: Math.floor(Number(reward.count)) })),
    canRefresh: Boolean(state.canRefresh) || matchedPositions.length === MEMORY_CARD_COUNT,
  };
  if (JSON.stringify(normalized) !== JSON.stringify(state)) changed = true;
  return {
    ok: true,
    gameState: { ...currentGameState, memoryCard: normalized },
    state: normalized,
    changed,
  };
}

function rewardString(rewards) {
  return (Array.isArray(rewards) ? rewards : [])
    .map((reward) => `${Math.floor(Number(reward.itemId))},${Math.floor(Number(reward.count))}`)
    .filter((value) => !value.startsWith('NaN,') && !value.endsWith(',NaN'))
    .join('|');
}

function memoryCardSnapshot(gameState, opType = MEMORY_CARD_OPERATIONS.OPEN, overrides = {}) {
  const state = gameState && gameState.memoryCard || {};
  return {
    opType: Number(opType) || MEMORY_CARD_OPERATIONS.OPEN,
    freeStep: Math.max(0, Math.floor(Number(state.freeStep) || 0)),
    buyStep: Math.max(0, Math.floor(Number(state.buyStep) || 0)),
    buyCount: Math.max(0, Math.floor(Number(state.buyCount) || 0)),
    dropInfo: rewardString(state.rewards),
    posInfo: (Array.isArray(state.matchedPositions) ? state.matchedPositions : []).join(','),
    specialInfo: String(state.specialInfo || ''),
    canRefresh: Boolean(state.canRefresh),
    isMatch: false,
    result: '',
    ...overrides,
  };
}

function stepStateAfterUse(state, amount) {
  let freeStep = Math.max(0, Math.floor(Number(state.freeStep) || 0));
  let buyStep = Math.max(0, Math.floor(Number(state.buyStep) || 0));
  let remaining = amount;
  const free = Math.min(freeStep, remaining);
  freeStep -= free;
  remaining -= free;
  buyStep = Math.max(0, buyStep - remaining);
  return { freeStep, buyStep };
}

function chooseCards(gameState, value1, value2) {
  const state = gameState && gameState.memoryCard || {};
  const first = Math.floor(Number(value1));
  const second = Math.floor(Number(value2));
  const response = (reason) => ({
    ok: false,
    reason,
    gameState,
    response: memoryCardSnapshot(gameState, MEMORY_CARD_OPERATIONS.CHOOSE),
  });
  if (!Number.isInteger(first) || !Number.isInteger(second)
    || first < 0 || second < 0 || first >= MEMORY_CARD_COUNT || second >= MEMORY_CARD_COUNT
    || first === second) return response('invalid-card-selection');
  const matched = new Set(state.matchedPositions || []);
  if (matched.has(first) || matched.has(second)) return response('card-already-matched');
  // The client spends one "step" for one pair selection (two cards), not
  // one step per card.
  const step = Math.max(0, Number(state.freeStep) || 0) + Math.max(0, Number(state.buyStep) || 0);
  if (step < 1) return response('not-enough-steps');
  const card1 = state.board && state.board[first];
  const card2 = state.board && state.board[second];
  if (!card1 || !card2) return response('board-unavailable');
  const isMatch = card1.pairId === card2.pairId;
  const result = `${first},${card1.itemId},${card1.count}|${second},${card2.itemId},${card2.count}`;
  const next = {
    ...state,
    ...stepStateAfterUse(state, 1),
    matchedPositions: isMatch
      ? [...new Set([...state.matchedPositions, first, second])].sort((a, b) => a - b)
      : [...state.matchedPositions],
  };
  const specialPairMatched = isMatch && card1.pairId === 'special';
  next.canRefresh = Boolean(state.canRefresh) || specialPairMatched
    || next.matchedPositions.length === MEMORY_CARD_COUNT;
  const nextGameState = { ...(gameState || {}), memoryCard: next };
  return {
    ok: true,
    reason: '',
    gameState: nextGameState,
    reward: isMatch ? { itemId: card1.itemId, count: card1.count, isBind: true } : null,
    isMatch,
    specialPairMatched,
    response: memoryCardSnapshot(nextGameState, MEMORY_CARD_OPERATIONS.CHOOSE, { isMatch, result }),
  };
}

function recordReward(gameState, reward) {
  if (!reward || Number(reward.itemId) <= 0 || Number(reward.count) <= 0) return gameState;
  const state = { ...(gameState && gameState.memoryCard || {}) };
  const rewards = [...(state.rewards || [])];
  const existing = rewards.find((entry) => Number(entry.itemId) === Number(reward.itemId));
  if (existing) existing.count += Math.floor(Number(reward.count));
  else rewards.push({ itemId: Math.floor(Number(reward.itemId)), count: Math.floor(Number(reward.count)) });
  state.rewards = rewards;
  return { ...(gameState || {}), memoryCard: state };
}

function buySteps(gameState, { steps = 10, stepLimit = 99, maxBuys = 10 } = {}) {
  const state = gameState && gameState.memoryCard || {};
  const amount = Math.max(1, Math.floor(Number(steps) || 10));
  const limit = Math.max(1, Math.floor(Number(stepLimit) || 99));
  const max = Math.max(0, Math.floor(Number(maxBuys) || 0));
  const currentStep = Math.max(0, Number(state.freeStep) || 0) + Math.max(0, Number(state.buyStep) || 0);
  let reason = '';
  if (Number(state.buyCount) >= max) reason = 'daily-buy-limit';
  else if (currentStep >= limit) reason = 'step-limit';
  if (reason) return { ok: false, reason, gameState, addedSteps: 0,
    response: memoryCardSnapshot(gameState, MEMORY_CARD_OPERATIONS.BUY) };
  const addedSteps = Math.min(amount, limit - currentStep);
  const next = { ...state, buyStep: Math.max(0, Number(state.buyStep) || 0) + addedSteps,
    buyCount: Math.max(0, Number(state.buyCount) || 0) + 1 };
  const nextGameState = { ...(gameState || {}), memoryCard: next };
  return { ok: true, reason: '', gameState: nextGameState, addedSteps,
    response: memoryCardSnapshot(nextGameState, MEMORY_CARD_OPERATIONS.BUY) };
}

function refreshBoard(gameState, options = {}) {
  const state = gameState && gameState.memoryCard || {};
  if (!state.canRefresh && (state.matchedPositions || []).length < MEMORY_CARD_COUNT) {
    return { ok: false, reason: 'special-prize-not-found', gameState,
      response: memoryCardSnapshot(gameState, MEMORY_CARD_OPERATIONS.REFRESH) };
  }
  const board = createBoard(options.rows, options.itemTemplates, options.random || Math.random);
  if (!board) return { ok: false, reason: 'release-rewards-unavailable', gameState,
    response: memoryCardSnapshot(gameState, MEMORY_CARD_OPERATIONS.REFRESH) };
  const next = {
    ...state,
    board: board.board,
    specialInfo: board.specialInfo,
    canRefresh: false,
    matchedPositions: [],
    round: Math.max(1, Number(state.round) || 1) + 1,
  };
  const nextGameState = { ...(gameState || {}), memoryCard: next };
  return { ok: true, reason: '', gameState: nextGameState,
    response: memoryCardSnapshot(nextGameState, MEMORY_CARD_OPERATIONS.REFRESH) };
}

function formatLocalDateTime(timestamp, timeZone = 'Europe/Bucharest') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(Number(timestamp) || Date.now()));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

function memoryCardRewardRowsForCalendar(releaseRows, calendarEvent) {
  if (!calendarEvent || String(calendarEvent.status || 'scheduled') !== 'scheduled') return releaseRows;
  let rewards = [];
  try { rewards = JSON.parse(String(calendarEvent.rewards_json || '[]')); } catch {}
  if (!Array.isArray(rewards) || rewards.length === 0) return releaseRows;
  if (rewards.length < MEMORY_CARD_PAIR_COUNT || rewards.length > 12
    || rewards.some((reward) => !reward || reward.type !== 'item'
      || !Number.isSafeInteger(Number(reward.templateId)) || Number(reward.templateId) <= 0
      || !Number.isSafeInteger(Number(reward.count)) || Number(reward.count) <= 0)) return releaseRows;
  return rewards.map((reward, index) => ({
    Id: index + 1,
    ItemId: Number(reward.templateId),
    ItemNum: Number(reward.count),
    Type: index === rewards.length - 1 ? 2 : 1,
  }));
}

function memoryCardEventWindow(now = Date.now(), calendarEvent = null) {
  const timestamp = Number(now) || Date.now();
  const defaultStartAt = Math.floor(timestamp / (60 * 60 * 1000)) * (60 * 60 * 1000);
  const managed = Boolean(calendarEvent);
  const occurrence = managed ? scheduleOccurrence(calendarEvent, timestamp) : null;
  const requestedStart = managed ? Number(occurrence && occurrence.startsAt) : defaultStartAt;
  const requestedEnd = managed ? Number(occurrence && occurrence.endsAt)
    : defaultStartAt + 60 * 60 * 1000;
  const validWindow = Number.isSafeInteger(requestedStart) && requestedStart > 0
    && Number.isSafeInteger(requestedEnd) && requestedEnd > requestedStart;
  const startAt = validWindow ? requestedStart : defaultStartAt;
  const endAt = validWindow ? requestedEnd : defaultStartAt + 60 * 60 * 1000;
  const isOpen = managed
    ? validWindow && String(calendarEvent.status || 'scheduled') === 'scheduled'
      && occurrence && occurrence.status === 'active'
      && timestamp >= startAt && timestamp <= endAt
    : true;
  return {
    isOpen,
    beginDate: formatLocalDateTime(startAt),
    endDate: formatLocalDateTime(endAt),
    startsAt: startAt,
    endsAt: endAt,
    managed,
  };
}

module.exports = {
  MEMORY_CARD_KEY_ITEM_ID,
  MEMORY_CARD_OPERATIONS,
  MEMORY_CARD_COUNT,
  MEMORY_CARD_EVENT_ID,
  dailyResetKey,
  createBoard,
  ensureState,
  memoryCardSnapshot,
  chooseCards,
  recordReward,
  buySteps,
  refreshBoard,
  memoryCardRewardRowsForCalendar,
  memoryCardEventWindow,
};
