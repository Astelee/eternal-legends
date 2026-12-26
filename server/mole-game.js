'use strict';

const crypto = require('node:crypto');
const MOLE_GAME_DAILY_FREE_ATTEMPTS = 2;

function positive(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function gameState(account) {
  if (!account.gameState || typeof account.gameState !== 'object') account.gameState = {};
  return account.gameState;
}

function moleState(account, options = {}) {
  const state = gameState(account);
  const current = state.moleGame && typeof state.moleGame === 'object' ? state.moleGame : {};
  const now = options.now instanceof Date ? options.now : new Date();
  const today = localDay(now);
  const sameDay = current.purchaseDate === today;
  const next = {
    score: sameDay ? positive(current.score) : 0,
    attempts: sameDay ? positive(current.attempts)
      : positive(options.dailyFreeAttempts, MOLE_GAME_DAILY_FREE_ATTEMPTS),
    purchaseDate: today,
    purchasesToday: sameDay ? positive(current.purchasesToday) : 0,
    claimed: sameDay && Array.isArray(current.claimed)
      ? current.claimed.map((value) => positive(value)).filter(Boolean) : [],
    lastRecord: Array.isArray(current.lastRecord) ? current.lastRecord.map((value) => positive(value)) : [],
    active: sameDay && current.active && typeof current.active === 'object' ? current.active : null,
  };
  state.moleGame = next;
  return next;
}

function moleInfo(account, options = {}) {
  const state = moleState(account, options);
  return {
    score: state.score,
    laveTimes: state.attempts,
    record: state.claimed.join(','),
    lastRecord: state.lastRecord,
  };
}

function openToday(options = {}) {
  const days = (Array.isArray(options.openDays) ? options.openDays : [])
    .map((value) => positive(value, -1)).map((day) => day === 7 ? 0 : day);
  const now = options.now instanceof Date ? options.now : new Date();
  return days.includes(now.getDay());
}

function parseNpcWeights(value) {
  return String(value || '').split('|').map((entry) => {
    const [monster, weight] = entry.split(',').map(Number);
    return { monster, weight };
  }).filter((entry) => Number.isInteger(entry.monster) && entry.monster >= 1 && entry.monster <= 4
    && Number.isInteger(entry.weight) && entry.weight > 0);
}

function formatDateTime(date) {
  return `${localDay(date)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

function buildRounds(options = {}, start = new Date()) {
  const rows = (Array.isArray(options.stageRows) ? options.stageRows : [])
    .slice().sort((left, right) => Number(left.Stage) - Number(right.Stage));
  let elapsed = 0;
  const rounds = rows.map((row) => {
    const duration = Math.max(1000, positive(row.Interval, 15000));
    const weights = parseNpcWeights(row.Npc);
    if (!weights.length) return null;
    const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0);
    const cells = [];
    const positions = crypto.randomInt(0, 1 << 24);
    for (let cell = 0; cell < 9; cell += 1) {
      let pick = ((positions + cell * 104729) % (1 << 24)) / (1 << 24) * totalWeight;
      let monster = weights[weights.length - 1].monster;
      for (const item of weights) {
        pick -= item.weight;
        if (pick < 0) {
          monster = item.monster;
          break;
        }
      }
      cells.push({ x: cell % 3, y: Math.floor(cell / 3), monster });
    }
    const roundStart = new Date(start.getTime() + elapsed);
    elapsed += duration;
    return {
      round: positive(row.Stage),
      startTime: formatDateTime(roundStart),
      endTime: formatDateTime(new Date(start.getTime() + elapsed)),
      grids: cells,
      duration,
      used: [],
    };
  });
  if (rounds.some((round) => !round)) return null;
  // The release UI starts at round 1 but stops as soon as currRound reaches
  // numRound. Supply an empty exclusive-bound round so all three configured
  // stages play before that stop condition becomes true.
  const endTime = formatDateTime(new Date(start.getTime() + elapsed));
  rounds.push({
    round: Math.max(0, ...rounds.map((round) => round.round)) + 1,
    startTime: endTime,
    endTime,
    grids: [],
    duration: 0,
    used: [],
  });
  return { rounds, duration: elapsed };
}

function startMoleGame(account, options = {}) {
  const state = gameState(account);
  const current = moleState(account, options);
  if (!openToday(options)) return { ok: false, reason: 'mole-game-closed' };
  if (current.active) return { ok: false, reason: 'mole-game-already-active' };
  if (current.attempts < 1) return { ok: false, reason: 'mole-game-no-attempts' };
  const now = options.now instanceof Date ? options.now : new Date();
  const start = new Date(now.getTime());
  const built = buildRounds(options, start);
  if (!built || !built.rounds.length) return { ok: false, reason: 'mole-game-stage-config-missing' };
  current.attempts -= 1;
  current.lastRecord = [];
  current.active = {
    score: 0,
    startedAt: start.getTime(),
    endsAt: start.getTime() + built.duration,
    rounds: built.rounds,
  };
  state.moleGame = current;
  return {
    ok: true,
    info: moleInfo(account, options),
    startInfo: {
      total: 0,
      startTime: formatDateTime(start),
      endTime: formatDateTime(new Date(start.getTime() + built.duration)),
      allRound: built.rounds.map(({ duration, used, ...round }) => round),
    },
  };
}

function clickMoleGrid(account, request = {}, options = {}) {
  const current = moleState(account, options);
  const active = current.active;
  const roundNumber = positive(request.round, -1);
  const x = Number(request.x);
  const y = Number(request.y);
  if (!active || !Number.isInteger(roundNumber) || !Number.isInteger(x) || !Number.isInteger(y)
    || x < 0 || x > 2 || y < 0 || y > 2) {
    return { ok: false, reason: 'mole-game-click-out-of-range' };
  }
  if (Date.now() > active.endsAt + 1500) return { ok: false, reason: 'mole-game-round-expired' };
  const round = active.rounds.find((entry) => entry.round === roundNumber);
  const cell = round && round.grids.find((entry) => entry.x === x && entry.y === y);
  const key = `${x},${y}`;
  if (!round || !cell || round.used.includes(key)) return { ok: false, reason: 'mole-game-cell-already-used' };
  round.used.push(key);
  active.score += cell.monster === 4 ? -2 : cell.monster;
  current.lastRecord.push(cell.monster);
  if (current.lastRecord.length > 100) current.lastRecord.splice(0, current.lastRecord.length - 100);
  return {
    ok: true,
    message: {
      total: active.score,
      gridInfo: {
        round: round.round,
        startTime: round.startTime,
        endTime: round.endTime,
        grids: round.grids,
      },
    },
  };
}

function stopMoleGame(account, options = {}) {
  const current = moleState(account, options);
  if (!current.active) return { ok: false, reason: 'mole-game-not-active' };
  const parsedRoundScore = Number(current.active.score);
  const roundScore = Number.isSafeInteger(parsedRoundScore) ? parsedRoundScore : 0;
  const rewardRow = (Array.isArray(options.pointRows) ? options.pointRows : [])
    .filter((row) => positive(row.Type) === 1 && positive(row.Goal) <= roundScore)
    .sort((left, right) => positive(right.Goal) - positive(left.Goal))[0];
  const rewardItems = String(rewardRow && rewardRow.Item || '').split('|')
    .map((entry) => entry.split(',').map(Number))
    .filter((entry) => Number.isInteger(entry[0]) && entry[0] > 0
      && Number.isInteger(entry[1]) && entry[1] > 0)
    .map(([templateId, count]) => ({ templateId, count }));
  if (rewardItems.length) {
    let inventory = Array.isArray(gameState(account).inventory)
      ? gameState(account).inventory.map((entry) => ({ ...entry })) : [];
    for (const item of rewardItems) {
      inventory = options.addItems && options.addItems(inventory, item.templateId, item.count);
      if (!inventory) return { ok: false, reason: 'mole-game-bag-full' };
    }
    gameState(account).inventory = inventory;
  }
  current.score = Math.max(0, current.score + roundScore);
  current.lastRecord = current.lastRecord.slice(-100);
  current.active = null;
  return { ok: true, info: moleInfo(account, options), items: rewardItems,
    inventoryChanged: rewardItems.length > 0, roundScore };
}

function buyMoleAttempts(account, request = {}, options = {}) {
  const state = gameState(account);
  const current = moleState(account, options);
  const count = Math.max(1, positive(request.count, 1));
  const cap = positive(options.maxAttempts, 9);
  const dailyCap = positive(options.dailyPurchaseCap, 10);
  const price = positive(options.price, 300) * count;
  const flag = Number(request.flag);
  if (!openToday(options)) return { ok: false, reason: 'mole-game-closed' };
  if (![0, 1].includes(flag)) return { ok: false, reason: 'mole-game-payment-mode-invalid' };
  if (current.attempts + count > cap || current.purchasesToday + count > dailyCap) {
    return { ok: false, reason: 'mole-game-purchase-limit' };
  }
  const boundField = state.boundBalens == null && state.giftToken != null ? 'giftToken' : 'boundBalens';
  let bound = positive(state[boundField]);
  let balens = positive(state.balens);
  let remaining = price;
  if (flag === 0) {
    const spent = Math.min(bound, remaining);
    bound -= spent;
    remaining -= spent;
  }
  if (balens < remaining) return { ok: false, reason: 'mole-game-balens-required' };
  balens -= remaining;
  state.balens = balens;
  state[boundField] = bound;
  current.attempts += count;
  current.purchasesToday += count;
  return { ok: true, info: moleInfo(account, options), currencyChanged: true };
}

function claimMoleReward(account, request = {}, options = {}) {
  const current = moleState(account, options);
  const rewardId = positive(request.awardId);
  const row = (Array.isArray(options.pointRows) ? options.pointRows : [])
    .find((entry) => positive(entry.Id) === rewardId && positive(entry.Type) === 2);
  if (!row || current.score < positive(row.Goal) || current.claimed.includes(rewardId)) {
    return { ok: false, reason: 'mole-game-reward-unavailable' };
  }
  const rewardItems = String(row.Item || '').split('|').map((entry) => entry.split(',').map(Number))
    .filter((entry) => Number.isInteger(entry[0]) && entry[0] > 0
      && Number.isInteger(entry[1]) && entry[1] > 0);
  if (!rewardItems.length) return { ok: false, reason: 'mole-game-reward-config-missing' };
  let inventory = Array.isArray(gameState(account).inventory)
    ? gameState(account).inventory.map((entry) => ({ ...entry })) : [];
  for (const [templateId, count] of rewardItems) {
    inventory = options.addItems(inventory, templateId, count);
    if (!inventory) return { ok: false, reason: 'mole-game-bag-full' };
  }
  gameState(account).inventory = inventory;
  current.claimed.push(rewardId);
  return { ok: true, info: moleInfo(account, options), rewardItems, inventoryChanged: true };
}

module.exports = {
  MOLE_GAME_DAILY_FREE_ATTEMPTS,
  moleInfo,
  startMoleGame,
  clickMoleGrid,
  stopMoleGame,
  buyMoleAttempts,
  claimMoleReward,
};
