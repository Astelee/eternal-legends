'use strict';

const MAX_PROTO_INT = 0x7fffffff;
const DAY_MS = 24 * 60 * 60 * 1000;
const RESET_HOUR = 5;
const DAILY_BOX_BIT_OFFSET = 1;
const WEEKLY_BOX_BIT_OFFSET = 16;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function shiftedDate(nowMs = Date.now()) {
  return new Date(Number(nowMs) - RESET_HOUR * 60 * 60 * 1000);
}

function activityDayKey(nowMs = Date.now()) {
  return shiftedDate(nowMs).toISOString().slice(0, 10);
}

function activityWeekKey(nowMs = Date.now()) {
  const date = shiftedDate(nowMs);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return date.toISOString().slice(0, 10);
}

function emptyState(nowMs = Date.now()) {
  return {
    dayKey: activityDayKey(nowMs),
    weekKey: activityWeekKey(nowMs),
    dailyCounts: {},
    weeklyCounts: {},
    dailyClaimed: 0,
    weeklyClaimed: 0,
  };
}

function normalizeCountMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const normalized = {};
  for (const [key, rawCount] of Object.entries(value)) {
    const templateId = int(key, -1);
    const count = Math.max(0, Math.min(MAX_PROTO_INT, int(rawCount)));
    if (templateId > 0 && count > 0) normalized[String(templateId)] = count;
  }
  return normalized;
}

function devotionState(gameState = {}, nowMs = Date.now()) {
  const saved = gameState && gameState.dailyDevotion;
  const dayKey = activityDayKey(nowMs);
  const weekKey = activityWeekKey(nowMs);
  const state = saved && typeof saved === 'object' && !Array.isArray(saved)
    ? saved : {};
  const sameDay = state.dayKey === dayKey;
  const sameWeek = state.weekKey === weekKey;
  return {
    dayKey,
    weekKey,
    dailyCounts: sameDay ? normalizeCountMap(state.dailyCounts) : {},
    weeklyCounts: sameWeek ? normalizeCountMap(state.weeklyCounts) : {},
    dailyClaimed: sameDay ? Math.max(0, int(state.dailyClaimed)) : 0,
    weeklyClaimed: sameWeek ? Math.max(0, int(state.weeklyClaimed)) : 0,
  };
}

function withDevotionState(gameState, state) {
  return { ...(gameState || {}), dailyDevotion: state };
}

function eligibleRows(rows, kind, grade) {
  const level = Math.max(0, int(grade));
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number(row.Kind) === Number(kind))
    .filter((row) => {
      const min = Math.max(0, int(row.LevelMin));
      const max = Math.max(min, int(row.LevelMax, MAX_PROTO_INT));
      return level >= min && level <= max;
    })
    .sort((a, b) => int(a.sort) - int(b.sort) || int(a.TemplateId) - int(b.TemplateId));
}

function activePoints(rows, countMap) {
  return Math.min(MAX_PROTO_INT, rows.reduce((total, row) => (
    total + (int(countMap[String(int(row.TemplateId))]) >= Math.max(1, int(row.PassCount))
      ? Math.max(0, int(row.Num)) : 0)
  ), 0));
}

function progressRecords(rows, countMap, userId, nowMs) {
  const date = new Date(Number(nowMs));
  const beginDate = `${activityDayKey(nowMs)} 05:00:00`;
  return rows.map((row) => {
    const currentCount = Math.max(0, Math.min(MAX_PROTO_INT,
      int(countMap[String(int(row.TemplateId))])));
    return {
      templateId: int(row.TemplateId),
      userId: Math.max(0, int(userId)),
      currentCount,
      beginDate,
      isComplete: currentCount >= Math.max(1, int(row.PassCount)),
    };
  });
}

function devotionSnapshot(account, taskRows, nowMs = Date.now(), opType = 1) {
  const state = devotionState(account && account.gameState || {}, nowMs);
  const dailyRows = eligibleRows(taskRows, 0, account && account.grade);
  const weeklyRows = eligibleRows(taskRows, 1, account && account.grade);
  return {
    state,
    response: {
      leed: [
        ...progressRecords(dailyRows, state.dailyCounts, account && account.userId, nowMs),
        ...progressRecords(weeklyRows, state.weeklyCounts, account && account.userId, nowMs),
      ],
      leedProcess: (state.dailyClaimed | state.weeklyClaimed) >>> 0,
      totalNum: activePoints(dailyRows, state.dailyCounts),
      weekActive: activePoints(weeklyRows, state.weeklyCounts),
      state: 0,
      opType: Math.max(0, int(opType)),
    },
  };
}

function recordDevotionProgress(account, taskRows, type, amount = 1, nowMs = Date.now()) {
  if (!account || !Array.isArray(taskRows)) return { changed: false, state: null };
  const taskType = int(type, -1);
  const increment = Math.max(0, Math.min(MAX_PROTO_INT, int(amount)));
  if (taskType < 0 || increment <= 0) return { changed: false, state: devotionState(account.gameState || {}, nowMs) };
  const state = devotionState(account.gameState || {}, nowMs);
  let changed = false;
  for (const row of taskRows) {
    if (int(row.Type, -1) !== taskType) continue;
    const level = Math.max(0, int(account.grade));
    const min = Math.max(0, int(row.LevelMin));
    const max = Math.max(min, int(row.LevelMax, MAX_PROTO_INT));
    if (level < min || level > max) continue;
    const kind = int(row.Kind);
    const map = kind === 0 ? state.dailyCounts : kind === 1 ? state.weeklyCounts : null;
    if (!map) continue;
    const templateId = String(int(row.TemplateId));
    const oldCount = Math.max(0, int(map[templateId]));
    const passCount = Math.max(1, int(row.PassCount));
    const nextCount = Math.min(passCount, oldCount + increment);
    if (nextCount > oldCount) {
      map[templateId] = nextCount;
      changed = true;
    }
  }
  if (changed) account.gameState = withDevotionState(account.gameState, state);
  return { changed, state };
}

function recordDailyLogin(account, taskRows, nowMs = Date.now()) {
  const state = devotionState(account && account.gameState || {}, nowMs);
  if (state.dailyCounts['10'] >= 1) return { changed: false, state };
  return recordDevotionProgress(account, taskRows, 1, 1, nowMs);
}

function devotionChestConditions(conditionRows, kind) {
  return (Array.isArray(conditionRows) ? conditionRows : [])
    .filter((row) => Number(row.CondictionType) === 13
      && int(Array.isArray(row.Para2) ? row.Para2[0] : row.Para2, -1) === Number(kind))
    .map((row) => ({
      threshold: Math.max(0, int(Array.isArray(row.Para1) ? row.Para1[0] : row.Para1)),
      dropId: int(row.DropId),
    }))
    .filter((row) => row.threshold > 0 && row.dropId > 0)
    .sort((a, b) => a.threshold - b.threshold || a.dropId - b.dropId);
}

function claimDevotionChest(account, request, taskRows, conditionRows, itemRows, itemTemplates, nowMs = Date.now()) {
  const kind = int(request && request.kind, -1);
  const site = int(request && request.site, -1);
  const state = devotionState(account && account.gameState || {}, nowMs);
  const rows = eligibleRows(taskRows, kind, account && account.grade);
  const points = kind === 0 ? activePoints(rows, state.dailyCounts)
    : kind === 1 ? activePoints(rows, state.weeklyCounts) : 0;
  const boxes = (kind === 0 || kind === 1) ? devotionChestConditions(conditionRows, kind) : [];
  const box = site > 0 ? boxes[site - 1] : null;
  const claimed = kind === 0 ? state.dailyClaimed : state.weeklyClaimed;
  const bitPosition = (kind === 0 ? DAILY_BOX_BIT_OFFSET : WEEKLY_BOX_BIT_OFFSET) + site - 1;
  const alreadyClaimed = bitPosition >= 0 && bitPosition < 31 && Boolean(claimed & (1 << bitPosition));
  if (!account || !box || alreadyClaimed || points < box.threshold || bitPosition >= 31) {
    return { ok: false, kind, site, state, points, reason: !box ? 'invalid-chest' : alreadyClaimed ? 'already-claimed' : 'not-enough-points' };
  }

  const drops = (Array.isArray(itemRows) ? itemRows : [])
    .filter((row) => int(row.DropId) === box.dropId && int(row.Random) > 0 && int(row.Data) > 0)
    .map((row) => ({ itemId: int(row.ItemId), count: int(row.Data), isBind: Boolean(int(row.IsBind)) }))
    .filter((row) => row.count > 0 && (row.itemId < 0 || itemTemplates.has(row.itemId)));
  if (!drops.length) return { ok: false, kind, site, state, points, reason: 'reward-config-empty' };

  state[kind === 0 ? 'dailyClaimed' : 'weeklyClaimed'] |= (1 << bitPosition);
  return { ok: true, kind, site, state, points, dropId: box.dropId, drops };
}

module.exports = {
  activityDayKey,
  activityWeekKey,
  devotionState,
  devotionSnapshot,
  recordDevotionProgress,
  recordDailyLogin,
  claimDevotionChest,
};
