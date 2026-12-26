'use strict';

const MEMORY_CARD_GAME_TYPE = 1;
const MEMORY_CARD_OP = Object.freeze({ START: 1, FLIP: 2, AUTO: 3, SHOW: 4, CLOSE: 5 });
const MEMORY_CARD_COUNT = 24;
const MEMORY_CARD_PAIR_COUNT = MEMORY_CARD_COUNT / 2;
const MEMORY_CARD_PAIR_SCORE = 15;
const MEMORY_CARD_DURATION_SECONDS = 120;
const MEMORY_CARD_AUTO_CHANCES = 3;
const MEMORY_CARD_SHOW_CHANCES = 3;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function localDayKey(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isoWeekIsOdd(now = Date.now()) {
  const date = new Date(now);
  date.setUTCHours(0, 0, 0, 0);
  const day = date.getUTCDay();
  date.setUTCDate(date.getUTCDate() + (day === 0 ? -3 : 4 - day));
  const year = date.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  const firstDay = firstThursday.getUTCDay();
  firstThursday.setUTCDate(firstThursday.getUTCDate() + (firstDay === 0 ? -3 : 4 - firstDay));
  const daysSinceFirstThursday = (date.getTime() - firstThursday.getTime()) / 86400000;
  const week = Math.floor(daysSinceFirstThursday / 7) + 1;
  return week % 2 === 1;
}

function gameBoxUsage(gameState = {}, now = Date.now()) {
  const source = gameState.gameBoxDaily && typeof gameState.gameBoxDaily === 'object'
    ? gameState.gameBoxDaily : {};
  const today = localDayKey(now);
  const uses = source.dayKey === today && source.uses && typeof source.uses === 'object'
    ? source.uses : {};
  return { dayKey: today, uses: { ...uses } };
}

function gameBoxInfo(gameState = {}, gameRows = [], now = Date.now()) {
  const { uses } = gameBoxUsage(gameState, now);
  return Object.fromEntries((Array.isArray(gameRows) ? gameRows : [])
    .map((row) => [int(row && row.TemplateID), int(uses[int(row && row.TemplateID)])])
    .filter(([gameType]) => gameType > 0));
}

function checkGameBoxOpen(row, now = Date.now()) {
  if (!row) return { ok: false, reason: 'game-not-configured' };
  const type = int(row.Type, -1);
  const weekOpen = type === 1 || (type === 2 && isoWeekIsOdd(now))
    || (type === 3 && !isoWeekIsOdd(now));
  if (!weekOpen) return { ok: false, reason: 'game-week-closed' };
  const openDays = String(row.OpenTime || '').split(',')
    .map((part) => int(part, -1))
    .filter((day) => day >= 0 && day <= 6);
  if (!openDays.length) return { ok: false, reason: 'game-day-closed' };
  if (!openDays.includes(new Date(now).getDay())) {
    return { ok: false, reason: 'game-day-closed' };
  }
  return { ok: true };
}

function startGameBox(gameState = {}, gameType, gameRows = [], now = Date.now()) {
  const id = int(gameType, -1);
  const row = (Array.isArray(gameRows) ? gameRows : []).find((entry) => (
    int(entry && entry.TemplateID, -2) === id
  ));
  if (!row) return { ok: false, reason: 'game-not-configured', gameType: id };

  const schedule = checkGameBoxOpen(row, now);
  if (!schedule.ok) return { ...schedule, gameType: id };

  const usage = gameBoxUsage(gameState, now);
  const used = int(usage.uses[id]);
  const limit = Math.max(0, int(row.GameCount));
  if (used >= limit) {
    return { ok: false, reason: 'daily-game-limit', gameType: id, used, limit };
  }

  const nextUsage = { ...usage, uses: { ...usage.uses, [id]: used + 1 } };
  return {
    ok: true,
    gameType: id,
    used: used + 1,
    limit,
    gameState: { ...gameState, gameBoxDaily: nextUsage },
  };
}

function shuffle(values, randomInt = (max) => Math.floor(Math.random() * max)) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function newMemoryCardGame(now = Date.now(), randomInt) {
  const types = Array.from({ length: MEMORY_CARD_PAIR_COUNT }, (_, index) => index + 1);
  const shuffledTypes = shuffle([...types, ...types], randomInt);
  return {
    gameType: MEMORY_CARD_GAME_TYPE,
    startedAt: Math.max(0, int(now)),
    durationSeconds: MEMORY_CARD_DURATION_SECONDS,
    cards: shuffledTypes.map((type, index) => ({ index: index + 1, type })),
    matched: [],
    score: 0,
    curTurn: 0,
    leftAutoChance: MEMORY_CARD_AUTO_CHANCES,
    leftCheckChance: MEMORY_CARD_SHOW_CHANCES,
    rewardClaimed: false,
  };
}

function memoryCardTimeLeft(game, now = Date.now()) {
  const startedAt = Math.max(0, int(game && game.startedAt));
  const duration = Math.max(0, int(game && game.durationSeconds));
  return Math.max(0, duration - Math.floor((Math.max(0, int(now)) - startedAt) / 1000));
}

function memoryCardResponse(game, op, fields = {}, now = Date.now()) {
  return {
    op: int(op),
    curTurn: Math.max(0, int(game && game.curTurn)),
    score: Math.max(0, int(game && game.score)),
    leftAutoChance: Math.max(0, int(game && game.leftAutoChance)),
    leftCheckChance: Math.max(0, int(game && game.leftCheckChance)),
    duration: memoryCardTimeLeft(game, now),
    ...fields,
  };
}

function startMemoryCardGame(gameState = {}, now = Date.now(), randomInt) {
  const existing = gameState.gameBoxSession;
  if (existing && int(existing.gameType) === MEMORY_CARD_GAME_TYPE
    && memoryCardTimeLeft(existing, now) > 0 && !existing.finished) {
    return { ok: true, resumed: true, gameState, game: existing,
      response: memoryCardResponse(existing, MEMORY_CARD_OP.START, { cards: existing.cards }, now) };
  }
  const game = newMemoryCardGame(now, randomInt);
  return {
    ok: true,
    resumed: false,
    game,
    gameState: { ...gameState, gameBoxSession: game },
    response: memoryCardResponse(game, MEMORY_CARD_OP.START, { cards: game.cards }, now),
  };
}

function performMemoryCardOperation(gameState = {}, request = {}, now = Date.now(), randomInt) {
  const game = gameState.gameBoxSession;
  const op = int(request.op, 0);
  if (!game || int(game.gameType) !== MEMORY_CARD_GAME_TYPE || game.finished) {
    return { ok: false, reason: 'game-not-active', gameState,
      response: memoryCardResponse(game, op, { result: false }, now) };
  }
  if (memoryCardTimeLeft(game, now) <= 0) {
    const finished = { ...game, finished: true, pendingIndexes: [] };
    return { ok: false, reason: 'game-time-expired', gameState: { ...gameState, gameBoxSession: finished },
      response: memoryCardResponse(finished, op, { result: false, duration: 0 }, now) };
  }

  const matched = new Set((Array.isArray(game.matched) ? game.matched : []).map(Number));
  const cards = Array.isArray(game.cards) ? game.cards : [];
  const eligible = cards.filter((card) => !matched.has(int(card && card.index)));
  let next = { ...game };
  let responseFields = { result: false };
  let ok = true;

  if (op === MEMORY_CARD_OP.FLIP) {
    const first = int(request.cIndex1, -1);
    const second = int(request.cIndex2, -1);
    const a = cards.find((card) => int(card.index) === first);
    const b = cards.find((card) => int(card.index) === second);
    if (!a || !b || first === second || matched.has(first) || matched.has(second)) {
      ok = false;
      responseFields = { cIndex1: first, cIndex2: second };
    } else {
      const isMatch = int(a.type) === int(b.type);
      const addScore = isMatch ? MEMORY_CARD_PAIR_SCORE : 0;
      const updatedMatched = isMatch ? [...matched, first, second] : [...matched];
      next = {
        ...game,
        matched: updatedMatched,
        curTurn: Math.max(0, int(game.curTurn)) + 1,
        score: Math.max(0, int(game.score)) + addScore,
        finished: isMatch && updatedMatched.length >= MEMORY_CARD_COUNT,
      };
      responseFields = { cIndex1: first, cIndex2: second, result: isMatch,
        addScore, addScore2: 0 };
    }
  } else if (op === MEMORY_CARD_OP.AUTO) {
    if (int(game.leftAutoChance) <= 0) {
      ok = false;
    } else {
      const pairs = new Map();
      for (const card of eligible) {
        const type = int(card.type);
        if (!pairs.has(type)) pairs.set(type, []);
        pairs.get(type).push(card);
      }
      const pair = [...pairs.values()].find((entry) => entry.length === 2);
      if (!pair) ok = false;
      else {
        const indexes = pair.map((card) => int(card.index));
        const updatedMatched = [...matched, ...indexes];
        const addScore = MEMORY_CARD_PAIR_SCORE;
        next = { ...game, matched: updatedMatched,
          curTurn: Math.max(0, int(game.curTurn)) + 1,
          score: Math.max(0, int(game.score)) + addScore,
          leftAutoChance: Math.max(0, int(game.leftAutoChance) - 1),
          finished: updatedMatched.length >= MEMORY_CARD_COUNT };
        responseFields = { cIndex1: indexes[0], cIndex2: indexes[1], result: true,
          addScore, addScore2: 0 };
      }
    }
  } else if (op === MEMORY_CARD_OP.SHOW) {
    if (int(game.leftCheckChance) <= 0) ok = false;
    else {
      const shown = shuffle(eligible, randomInt).slice(0, 4);
      next = { ...game, leftCheckChance: Math.max(0, int(game.leftCheckChance) - 1) };
      responseFields = { result: shown.length === 4,
        cards: shown.map((card) => ({ index: int(card.index), type: int(card.type) })) };
      if (shown.length !== 4) ok = false;
    }
  } else if (op === MEMORY_CARD_OP.CLOSE) {
    next = { ...game, finished: true, pendingIndexes: [] };
  } else {
    ok = false;
  }

  const nextGameState = next === game ? gameState : { ...gameState, gameBoxSession: next };
  return { ok, reason: ok ? '' : 'invalid-game-operation', gameState: nextGameState, game: next,
    response: memoryCardResponse(next, op, responseFields, now) };
}

module.exports = {
  MEMORY_CARD_COUNT,
  MEMORY_CARD_DURATION_SECONDS,
  MEMORY_CARD_OP,
  MEMORY_CARD_PAIR_SCORE,
  MEMORY_CARD_GAME_TYPE,
  checkGameBoxOpen,
  gameBoxInfo,
  gameBoxUsage,
  isoWeekIsOdd,
  localDayKey,
  memoryCardResponse,
  newMemoryCardGame,
  performMemoryCardOperation,
  startMemoryCardGame,
  startGameBox,
};
