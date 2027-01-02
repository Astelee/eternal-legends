'use strict';

const { normalizeTempleStaminaState } = require('./temple-stamina');
const { grantVipPackItem, parsePackItems } = require('./vip-system');

const MAX_CURRENCY = 0x7fffffff;
const DAY_MS = 24 * 60 * 60 * 1000;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function validRefreshTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return { hours: 5, minutes: 0, seconds: 0 };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (hours > 23 || minutes > 59 || seconds > 59) return { hours: 5, minutes: 0, seconds: 0 };
  return { hours, minutes, seconds };
}

function dayBoundary(timestamp, refreshTime) {
  const boundary = new Date(timestamp);
  boundary.setHours(refreshTime.hours, refreshTime.minutes, refreshTime.seconds, 0);
  if (boundary.getTime() > timestamp) boundary.setDate(boundary.getDate() - 1);
  return boundary.getTime();
}

function normalizeState(account, now, options) {
  const gameState = account && account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const source = gameState.sevenTarget && typeof gameState.sevenTarget === 'object'
    ? gameState.sevenTarget : {};
  const grade = Math.max(0, int(account && account.grade));
  const unlocked = grade >= options.unlockGrade;
  let startTimeMs = Math.max(0, int(source.startTimeMs));
  if (unlocked && (!startTimeMs || startTimeMs > now)) startTimeMs = dayBoundary(now, options.refreshTime);
  const currentBoundary = dayBoundary(now, options.refreshTime);
  const startBoundary = startTimeMs ? dayBoundary(startTimeMs, options.refreshTime) : 0;
  const daysSinceStart = unlocked
    ? Math.max(0, Math.floor((currentBoundary - startBoundary) / DAY_MS)) : -1;
  const day = unlocked ? Math.min(options.maxDay, daysSinceStart + 1) : 0;
  const nextBoundary = currentBoundary + DAY_MS;
  const residualTime = unlocked ? Math.max(0, Math.ceil((nextBoundary - now) / 1000)) : 0;
  const knownIds = new Set(options.taskRows.map((row) => int(row.Id)).filter((id) => id > 0));
  const taskClaims = [...new Set((Array.isArray(source.taskClaims) ? source.taskClaims : [])
    .map((id) => int(id, -1)).filter((id) => knownIds.has(id)))];
  const progress = source.progress && typeof source.progress === 'object' && !Array.isArray(source.progress)
    ? Object.fromEntries(Object.entries(source.progress)
      .map(([id, value]) => [int(id, -1), Math.max(0, int(value))])
      .filter(([id]) => knownIds.has(id))) : {};
  return {
    state: {
      startTimeMs,
      rewardSite: Math.max(0, int(source.rewardSite)),
      giftSite: Math.max(0, int(source.giftSite)),
      taskClaims,
      progress,
    },
    day,
    daysSinceStart,
    residualTime,
    unlocked,
  };
}

// Whether the native client should show the Seven Target button on the
// main-screen toolbar. The client only adds the QO.SEVEN_GOALS button
// (and only requests the board, 8785) when the character is grade 15+ and
// PlayerMsg.isTargetOpen is true; the server never sent that field, so it
// defaulted to false and the event was invisible even though the handlers
// work. The window is the official 7-day per-character window from the
// grade-15 unlock (5:00 daily refresh), matching normalizeState above.
// The Seven Gift Bags (t_s_sevengiftbag day packs, 999-6,599 Balens) live
// inside this window's bag view, so they become visible with it.
function isSevenTargetOpen(account, taskRows = [], {
  unlockGrade = 15,
  maxDay = 7,
  refreshTime = '5:00:00',
  now = Date.now(),
} = {}) {
  if (!account || typeof account !== 'object') return false;
  const normalized = normalizeState(account, now, {
    taskRows: Array.isArray(taskRows) ? taskRows : [],
    unlockGrade: Math.max(1, int(unlockGrade, 15)),
    maxDay: Math.max(1, Math.min(7, int(maxDay, 7))),
    refreshTime: validRefreshTime(refreshTime),
  });
  return normalized.unlocked && normalized.daysSinceStart >= 0
    && normalized.daysSinceStart < Math.max(1, Math.min(7, int(maxDay, 7)));
}

function taskTarget(row) {
  const type = int(row && row.Type);
  if (type === 14) return 1;
  return Math.max(1, int(row && row.Para1, 1));
}

function buildingProgress(row, account, buildingTemplates) {
  const title = String(row && row.Title_en || '');
  const buildingRows = Array.isArray(buildingTemplates) ? buildingTemplates : [];
  const requestedName = title.match(/(?:upgrade|reach).*?\s(?:to|at)\s+(.+?)\s+to\s+lv\.?\s*\d+/i)?.[1]
    || title.match(/^upgrade\s+(.+?)\s+to\s+lv\.?\s*\d+/i)?.[1]
    || '';
  const normalizedName = requestedName.toLowerCase().trim();
  if (!normalizedName) return 0;
  const candidateSonTypes = new Set(buildingRows
    .filter((template) => String(template.BuildingName_en || '').toLowerCase().includes(normalizedName))
    .map((template) => int(template.SonType))
    .filter((sonType) => sonType > 0));
  let highest = 0;
  for (const building of account && account.gameState && account.gameState.buildings || []) {
    if (!candidateSonTypes.has(int(building.sonType))) continue;
    const template = buildingRows.find((entry) => int(entry.TemplateId) === int(building.templateId));
    highest = Math.max(highest, int(template && template.BuildingGrade));
  }
  return highest;
}

function measuredProgress(row, account, buildingTemplates = []) {
  const gameState = account && account.gameState || {};
  const type = int(row && row.Type);
  switch (type) {
    case 1:
      return Math.max(0, int(account && account.grade));
    case 3:
      return buildingProgress(row, account, buildingTemplates);
    case 12:
      return (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
        .filter((mount) => mount && mount.isExist !== false).length;
    case 14: {
      const targetId = int(row && row.Para1);
      const ids = [
        ...(Array.isArray(gameState.completedCampaignIds) ? gameState.completedCampaignIds : []),
        ...(Array.isArray(gameState.completedCampaignNodes) ? gameState.completedCampaignNodes : []),
      ].map((id) => int(id));
      return ids.includes(targetId) ? 1 : 0;
    }
    case 39:
      return Object.values(gameState.troopRecruitmentTotals || {})
        .reduce((sum, count) => sum + Math.max(0, int(count)), 0);
    case 40:
      return Object.values(gameState.skillTree || {}).reduce((highest, skillId) => {
        // Client skill template IDs end in the current skill level.
        const encoded = Math.max(0, int(skillId));
        return Math.max(highest, encoded % 10);
      }, 0);
    case 69:
      return Math.max(0, int(gameState.farm && gameState.farm.landGrade));
    case 73:
      return Math.max(0, int(gameState.fashionGrade));
    case 83:
      return (Array.isArray(gameState.buildings) ? gameState.buildings : [])
        .reduce((sum, building) => sum + Math.max(0, int(building && building.levyNum)), 0);
    default:
      return Math.max(0, int(gameState.sevenTarget && gameState.sevenTarget.progress
        && gameState.sevenTarget.progress[int(row && row.Id)]));
  }
}

function claimedStars(state, taskRows) {
  const claimed = new Set(state.taskClaims);
  return taskRows.reduce((sum, row) => claimed.has(int(row.Id)) ? sum + Math.max(0, int(row.Num)) : sum, 0);
}

function taskStatus(row, normalized, account, buildingTemplates = []) {
  const taskId = int(row && row.Id);
  const day = int(row && row.Day);
  const target = taskTarget(row);
  const finishNum = Math.min(target, measuredProgress(row, account, buildingTemplates));
  const status = normalized.state.taskClaims.includes(taskId)
    ? 2 : normalized.unlocked && day > 0 && day <= normalized.day && finishNum >= target ? 1 : 0;
  return {
    taskId,
    taskType: Math.max(0, int(row && row.MainType)),
    status,
    finishNum,
  };
}

function sevenTargetInfo(account, taskRows = [], treasureRows = [], giftRows = [], {
  unlockGrade = 15,
  maxDay = 7,
  refreshTime = '5:00:00',
  buildingTemplates = [],
  now = Date.now(),
} = {}) {
  if (!account || typeof account !== 'object') return null;
  const rows = (Array.isArray(taskRows) ? taskRows : [])
    .filter((row) => int(row && row.Id) > 0 && int(row && row.Day) >= 1 && int(row && row.Day) <= maxDay)
    .slice().sort((a, b) => int(a.Day) - int(b.Day) || int(a.Sort) - int(b.Sort));
  const options = {
    taskRows: rows,
    unlockGrade: Math.max(1, int(unlockGrade, 15)),
    maxDay: Math.max(1, Math.min(7, int(maxDay, 7))),
    refreshTime: validRefreshTime(refreshTime),
  };
  // One-time credit for actions the player already did before the tracking
  // hooks existed (Diego, 2027-01-02): the altar claim and the Catacombs
  // floor clears were never recorded, but the server state proves them.
  // Seeds exactly 1 each, only while the recorded progress is still 0, and
  // only from proof already in gameState — never invented. Idempotent: once
  // seeded (or once a live hook records), the progress is non-zero and the
  // seed never fires again. The board sender persists the seeded state when
  // it differs, so the credit lands on the next board open.
  seedSevenTargetBackfill(account, rows, { unlockGrade: options.unlockGrade, now });
  const normalized = normalizeState(account, now, options);
  const state = normalized.state;
  const starNum = claimedStars(state, rows);
  return {
    state,
    response: {
      startTime: normalized.unlocked ? Math.floor(state.startTimeMs / 1000) : 0,
      rewardSite: state.rewardSite,
      sevenTask: normalized.unlocked ? rows.map((row) => taskStatus(row, normalized, account, buildingTemplates)) : [],
      giftSite: state.giftSite,
      starNum,
      day: normalized.day,
      residualTime: normalized.residualTime,
    },
  };
}

function cloneAccountForRewards(account) {
  const gameState = account.gameState || {};
  return {
    ...account,
    gameState: {
      ...gameState,
      inventory: Array.isArray(gameState.inventory) ? gameState.inventory.map((item) => ({ ...item })) : [],
      mailbox: Array.isArray(gameState.mailbox) ? gameState.mailbox.map((mail) => ({
        ...mail,
        attachments: Array.isArray(mail.attachments) ? mail.attachments.map((attachment) => ({ ...attachment })) : [],
      })) : [],
    },
  };
}

function grantPack(working, packString, options) {
  const rewards = parsePackItems(packString);
  if (!rewards) return { ok: false, reason: 'invalid-reward-data' };
  const deliveries = [];
  for (const reward of rewards) {
    const delivery = grantVipPackItem(working, reward, options.itemTemplates, options.bagCapacity, options.now);
    if (!delivery.ok) return { ...delivery, reason: delivery.reason || 'reward-delivery-failed' };
    deliveries.push(delivery);
  }
  return { ok: true, deliveries };
}

function claimSevenTargetTask(account, taskIdValue, taskRows = [], treasureRows = [], giftRows = [], options = {}) {
  const taskId = int(taskIdValue, -1);
  const snapshot = sevenTargetInfo(account, taskRows, treasureRows, giftRows, options);
  if (!snapshot || !snapshot.response.day) return { ok: false, reason: 'feature-locked', snapshot };
  const row = taskRows.find((entry) => int(entry && entry.Id) === taskId);
  if (!row) return { ok: false, reason: 'unknown-task', snapshot };
  const task = taskStatus(row, {
    state: snapshot.state,
    unlocked: true,
    day: snapshot.response.day,
  }, account, options.buildingTemplates || []);
  if (task.status === 2) return { ok: false, reason: 'already-claimed', snapshot, task };
  if (task.status !== 1) return {
    ok: false,
    reason: int(row.Day) > snapshot.response.day ? 'task-locked' : 'task-incomplete',
    snapshot,
    task,
  };

  const working = cloneAccountForRewards(account);
  const delivery = grantPack(working, row.Item, options);
  if (!delivery.ok) return { ...delivery, snapshot, task };
  const normalized = normalizeState(account, options.now ?? Date.now(), {
    taskRows,
    unlockGrade: options.unlockGrade ?? 15,
    maxDay: options.maxDay ?? 7,
    refreshTime: validRefreshTime(options.refreshTime),
  });
  normalized.state.taskClaims = [...new Set([...normalized.state.taskClaims, taskId])];
  working.gameState.sevenTarget = normalized.state;
  account.gameState = working.gameState;
  const next = sevenTargetInfo(account, taskRows, treasureRows, giftRows, options);
  const status = next.response.sevenTask.find((entry) => entry.taskId === taskId) || { ...task, status: 2 };
  return { ok: true, task: status, starNum: next.response.starNum, deliveries: delivery.deliveries, snapshot: next };
}

function claimSevenTargetGift(account, request = {}, taskRows = [], treasureRows = [], giftRows = [], options = {}) {
  const op = int(request.op, -1);
  const site = int(request.site, -1);
  const snapshot = sevenTargetInfo(account, taskRows, treasureRows, giftRows, options);
  if (!snapshot || !snapshot.response.day) return { ok: false, reason: 'feature-locked', snapshot };
  if (op !== 1 && op !== 2) return { ok: false, reason: 'invalid-operation', snapshot };
  const working = cloneAccountForRewards(account);
  const state = normalizeState(working, options.now ?? Date.now(), {
    taskRows,
    unlockGrade: options.unlockGrade ?? 15,
    maxDay: options.maxDay ?? 7,
    refreshTime: validRefreshTime(options.refreshTime),
  }).state;
  let delivery;
  if (op === 1) {
    const row = treasureRows.find((entry) => int(entry && entry.Id) === site);
    if (!row) return { ok: false, reason: 'unknown-treasure', snapshot };
    const bit = 1 << site;
    if (state.rewardSite & bit) return { ok: false, reason: 'already-claimed', snapshot };
    if (claimedStars(state, taskRows) < int(row.Integral, Number.MAX_SAFE_INTEGER)) {
      return { ok: false, reason: 'insufficient-stars', snapshot };
    }
    delivery = grantPack(working, row.Item, options);
    if (!delivery.ok) return { ...delivery, snapshot };
    state.rewardSite |= bit;
  } else {
    const row = giftRows.find((entry) => int(entry && (entry.Day ?? entry.Id)) === site);
    if (!row || site < 1 || site > snapshot.response.day) return { ok: false, reason: 'gift-day-locked', snapshot };
    const bit = 1 << site;
    if (state.giftSite & bit) return { ok: false, reason: 'already-claimed', snapshot };
    const price = Math.max(0, int(row.Currency, MAX_CURRENCY + 1));
    const balance = Math.max(0, int(working.gameState.balens ?? working.gameState.point));
    if (price > MAX_CURRENCY || balance < price) return { ok: false, reason: 'insufficient-balens', required: price, balance, snapshot };
    delivery = grantPack(working, row.Item, options);
    if (!delivery.ok) return { ...delivery, snapshot };
    working.gameState.balens = balance - price;
    state.giftSite |= bit;
  }
  working.gameState.sevenTarget = state;
  account.gameState = working.gameState;
  const next = sevenTargetInfo(account, taskRows, treasureRows, giftRows, options);
  return {
    ok: true,
    op,
    site,
    rewardSite: next.response.rewardSite,
    giftSite: next.response.giftSite,
    deliveries: delivery.deliveries,
    currencyChanged: op === 2 || delivery.deliveries.some((entry) => entry.reward
      && [-100, -500].includes(entry.reward.itemId)),
    vipExpChanged: delivery.deliveries.some((entry) => entry.reward && entry.reward.itemId === -5500),
    snapshot: next,
  };
}

function recordSevenTargetProgress(account, taskTypeValue, amountValue, taskRows = [], { unlockGrade = 15 } = {}) {
  if (!account || !account.gameState || int(account.grade) < int(unlockGrade, 15)) return false;
  const type = int(taskTypeValue, -1);
  const amount = int(amountValue);
  if (type < 0 || amount <= 0) return false;
  const matching = taskRows.filter((row) => int(row && row.Type) === type);
  if (!matching.length) return false;
  const source = account.gameState.sevenTarget && typeof account.gameState.sevenTarget === 'object'
    ? account.gameState.sevenTarget : {};
  const progress = { ...(source.progress || {}) };
  for (const row of matching) {
    const taskId = int(row.Id);
    const current = Math.max(0, int(progress[taskId]));
    progress[taskId] = Math.min(taskTarget(row), current + amount);
  }
  account.gameState = {
    ...account.gameState,
    sevenTarget: { ...source, progress },
  };
  return true;
}

function seedSevenTargetBackfill(account, taskRows = [], { unlockGrade = 15, now = Date.now() } = {}) {
  if (!account || !account.gameState || int(account.grade) < int(unlockGrade, 15)) return false;
  const rows = Array.isArray(taskRows) ? taskRows : [];
  const gameState = account.gameState;
  const source = gameState.sevenTarget && typeof gameState.sevenTarget === 'object'
    ? gameState.sevenTarget : {};
  const progress = source.progress || {};
  let seeded = false;
  // Altar of Ennoblement (type 72, task 1108): a claim in the current
  // stamina cycle (05:00 reset) proves the player already collected it.
  const altarRows = rows.filter((row) => int(row && row.Type) === 72);
  if (altarRows.length && altarRows.every((row) => Math.max(0, int(progress[int(row.Id)])) <= 0)) {
    const claimed = normalizeTempleStaminaState(gameState.templeStamina, new Date(now)).claimedSlots;
    if (claimed.length > 0 && recordSevenTargetProgress(account, 72, 1, rows, { unlockGrade })) seeded = true;
  }
  // Forgotten Catacombs (type 38): maze 0 is campaign 8001, and maxIndex is
  // the highest floor cleared, so maxIndex >= 1 proves a floor was cleared.
  const catacombRows = rows.filter((row) => int(row && row.Type) === 38);
  if (catacombRows.length && catacombRows.every((row) => Math.max(0, int(progress[int(row.Id)])) <= 0)) {
    const maze = gameState.mazeProgress && gameState.mazeProgress['0'];
    if (Math.max(0, int(maze && maze.maxIndex)) >= 1
      && recordSevenTargetProgress(account, 38, 1, rows, { unlockGrade })) seeded = true;
  }
  return seeded;
}

module.exports = {
  claimSevenTargetGift,
  claimSevenTargetTask,
  isSevenTargetOpen,
  measuredProgress,
  normalizeState,
  recordSevenTargetProgress,
  seedSevenTargetBackfill,
  sevenTargetInfo,
};
