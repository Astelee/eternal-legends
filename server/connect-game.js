'use strict';

const { checkGameBoxOpen } = require('./game-box');
const { GAME_HALL_DAILY_PURCHASE_ATTEMPT_CAP } = require('./game-attempt-policy');

const CONNECT_GAME_TYPE = 6;
const CONNECT_GAME_OP = Object.freeze({
  GET_MSG: 0,
  START_GAME: 1,
  CLICK: 2,
  GET_REWARD: 3,
  BUY_COUNT: 4,
  PASS_GAME: 5,
});
const CONNECT_REWARD_CONDITION_TYPE = 8413;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function localDayKey(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function configValues(releaseConfig) {
  const get = (name) => String(releaseConfig && releaseConfig.get(name) || '');
  const freeAndBuy = get('TieBoguFreeTimes').split(',').map((value) => Math.max(0, int(value)));
  const passPoints = new Map(get('TieBoguPassPoints').split('|').map((entry) => {
    const [difficulty, score] = entry.split(',').map((value) => int(value, -1));
    return [difficulty, score];
  }).filter(([difficulty, score]) => difficulty >= 1 && difficulty <= 4 && score > 0));
  const buyCosts = get('TieBoguBuyTimes').split(',').map((value) => Math.max(0, int(value)));
  return {
    freePlays: freeAndBuy[0] || 0,
    maxBuyTimes: GAME_HALL_DAILY_PURCHASE_ATTEMPT_CAP,
    passPoints,
    buyCosts,
  };
}

function normalizedConnectState(gameState = {}, now = Date.now()) {
  const source = gameState.connectGameBox && typeof gameState.connectGameBox === 'object'
    ? gameState.connectGameBox : {};
  const dayKey = localDayKey(now);
  const savedDaily = source.daily && typeof source.daily === 'object' ? source.daily : {};
  const daily = savedDaily.dayKey === dayKey
    ? {
      dayKey,
      attemptsUsed: Math.max(0, int(savedDaily.attemptsUsed)),
      buyCount: Math.max(0, int(savedDaily.buyCount)),
    }
    : { dayKey, attemptsUsed: 0, buyCount: 0 };
  const session = source.session && source.session.dayKey === dayKey
    ? source.session : null;
  return {
    totalScore: Math.max(0, int(source.totalScore)),
    receivedScores: [...new Set((Array.isArray(source.receivedScores) ? source.receivedScores : [])
      .map((value) => Math.max(0, int(value))).filter((value) => value > 0))],
    daily,
    session,
  };
}

function gameOpen(row, now = Date.now()) {
  return checkGameBoxOpen(row, now).ok;
}

function connectGameSnapshot(gameState = {}, gameRows = [], releaseConfig, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  const config = configValues(releaseConfig);
  const rows = Array.isArray(gameRows) ? gameRows : [];
  const generalDaily = gameState.gameBoxDaily && typeof gameState.gameBoxDaily === 'object'
    && gameState.gameBoxDaily.dayKey === localDayKey(now)
    ? gameState.gameBoxDaily : {};
  const generalUses = generalDaily.uses && typeof generalDaily.uses === 'object' ? generalDaily.uses : {};
  const gameInfo = {};
  const gameOpenMap = {};
  for (const row of rows) {
    const type = int(row && row.TemplateID, 0);
    if (type <= 0) continue;
    gameInfo[type] = Math.max(0, int(generalUses[type]));
    gameOpenMap[type] = gameOpen(row, now);
  }
  gameInfo[CONNECT_GAME_TYPE] = state.daily.attemptsUsed;
  return {
    gameInfo,
    gameOpen: gameOpenMap,
    gameScore: { [CONNECT_GAME_TYPE]: state.totalScore },
    gameReward: { [CONNECT_GAME_TYPE]: state.receivedScores.join(',') },
    buyCount: { [CONNECT_GAME_TYPE]: state.daily.buyCount },
    _state: state,
    _config: config,
  };
}

function startConnectGame(gameState = {}, difficulty, gameRows = [], releaseConfig, now = Date.now()) {
  const type = int(difficulty, 0);
  const row = (Array.isArray(gameRows) ? gameRows : []).find((entry) => int(entry && entry.TemplateID) === CONNECT_GAME_TYPE);
  const snapshot = connectGameSnapshot(gameState, gameRows, releaseConfig, now);
  if (!row || !snapshot._config.passPoints.has(type)) {
    return { ok: false, reason: 'invalid-difficulty', snapshot };
  }
  if (!snapshot.gameOpen[CONNECT_GAME_TYPE]) return { ok: false, reason: 'game-closed', snapshot };
  const state = snapshot._state;
  const allowance = snapshot._config.freePlays + state.daily.buyCount;
  if (!state.session && state.daily.attemptsUsed >= allowance) {
    return { ok: false, reason: 'no-plays-remaining', snapshot };
  }
  const resumed = Boolean(state.session);
  const nextConnect = {
    ...state,
    daily: {
      ...state.daily,
      attemptsUsed: state.daily.attemptsUsed + (resumed ? 0 : 1),
    },
    session: { dayKey: state.daily.dayKey, difficulty: type, startedAt: Math.max(0, int(now)) },
  };
  const nextGameState = { ...gameState, connectGameBox: nextConnect };
  return { ok: true, resumed, gameState: nextGameState,
    snapshot: connectGameSnapshot(nextGameState, gameRows, releaseConfig, now) };
}

function completeConnectGame(gameState = {}, request = {}, releaseConfig, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  const config = configValues(releaseConfig);
  const difficulty = int(request.difficulty, 0);
  const expectedScore = config.passPoints.get(difficulty);
  const isPass = request.isPass === true;
  if (!state.session) return { ok: false, reason: 'game-not-started', gameState };
  if (!expectedScore || difficulty !== int(state.session.difficulty)) {
    return { ok: false, reason: 'difficulty-mismatch', gameState };
  }
  if (int(request.score, -1) !== expectedScore) {
    return { ok: false, reason: 'score-mismatch', gameState };
  }
  const nextState = {
    ...state,
    totalScore: state.totalScore + (isPass ? expectedScore : 0),
    session: null,
  };
  return {
    ok: true,
    passed: isPass,
    scoreAdded: isPass ? expectedScore : 0,
    gameState: { ...gameState, connectGameBox: nextState },
  };
}

function connectRewardCondition(conditions = [], score) {
  const threshold = int(score, -1);
  return (Array.isArray(conditions) ? conditions : []).find((row) => (
    int(row && row.CondictionType, 0) === CONNECT_REWARD_CONDITION_TYPE
    && int(Array.isArray(row.Para1) ? row.Para1[0] : row.Para1, -2) === threshold
  )) || null;
}

function canClaimConnectReward(gameState = {}, conditions = [], score, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  const row = connectRewardCondition(conditions, score);
  if (!row) return { ok: false, reason: 'reward-not-configured' };
  const threshold = int(score, -1);
  if (state.totalScore < threshold) return { ok: false, reason: 'score-not-reached' };
  if (state.receivedScores.includes(threshold)) return { ok: false, reason: 'already-claimed' };
  return { ok: true, row, threshold, state };
}

function markConnectRewardClaimed(gameState = {}, score, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  const threshold = int(score, -1);
  return {
    ...gameState,
    connectGameBox: {
      ...state,
      receivedScores: [...new Set([...state.receivedScores, threshold])].sort((a, b) => a - b),
    },
  };
}

function connectBuyCost(gameState = {}, releaseConfig, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  const config = configValues(releaseConfig);
  if (state.daily.buyCount >= config.maxBuyTimes) return { ok: false, reason: 'buy-limit-reached' };
  const cost = config.buyCosts[Math.min(state.daily.buyCount, config.buyCosts.length - 1)];
  if (!Number.isSafeInteger(cost) || cost <= 0) return { ok: false, reason: 'buy-cost-unconfigured' };
  return { ok: true, cost, state };
}

function recordConnectGameBuy(gameState = {}, now = Date.now()) {
  const state = normalizedConnectState(gameState, now);
  return {
    ...gameState,
    connectGameBox: { ...state, daily: { ...state.daily, buyCount: state.daily.buyCount + 1 } },
  };
}

module.exports = {
  CONNECT_GAME_OP,
  CONNECT_GAME_TYPE,
  canClaimConnectReward,
  completeConnectGame,
  connectBuyCost,
  connectGameSnapshot,
  connectRewardCondition,
  markConnectRewardClaimed,
  recordConnectGameBuy,
  startConnectGame,
};
