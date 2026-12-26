'use strict';

const MAX_HONOR_DAILY_DISPLAY = 0x7fffffff;
const DEFAULT_HONOR_DAILY_LIMIT = MAX_HONOR_DAILY_DISPLAY;
const DEFAULT_HONOR_UPPER_LIMITS = '34,1000000000|39,1000000000|44,1000000000|49,1000000000|54,1000000000|59,1000000000|64,1000000000|69,1000000000|200,1000000000';

function nonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(0x7fffffff, Math.floor(number));
}

function honorDayKey(nowMs = Date.now()) {
  const time = Number(nowMs);
  return new Date(Number.isFinite(time) ? time : Date.now()).toISOString().slice(0, 10);
}

function parseHonorUpperLimits(value = DEFAULT_HONOR_UPPER_LIMITS) {
  return String(value || '')
    .split('|')
    .map((entry) => entry.split(',').map((part) => Number(part)))
    .filter(([grade, limit]) => Number.isInteger(grade) && grade >= 0
      && Number.isInteger(limit) && limit > 0)
    .sort(([gradeA], [gradeB]) => gradeA - gradeB);
}

function honorUpperLimitForGrade(gradeValue, value = DEFAULT_HONOR_UPPER_LIMITS) {
  const rows = parseHonorUpperLimits(value);
  if (rows.length === 0) return 0x7fffffff;
  const grade = Math.max(0, Math.floor(Number(gradeValue) || 0));
  // The bundled config defines its first total-honor cap at grade 34. Until
  // then, the first configured cap is the applicable ceiling.
  let limit = rows[0][1];
  for (const [minimumGrade, maximumHonor] of rows) {
    if (grade < minimumGrade) break;
    limit = maximumHonor;
  }
  return limit;
}

function honorEarnedToday(gameState = {}, nowMs = Date.now()) {
  return String(gameState.gesteDayKey || '') === honorDayKey(nowMs)
    ? nonNegativeInt(gameState.gesteDay)
    : 0;
}

function honorDailyUpdate(gameState = {}, nowMs = Date.now(), dailyLimit = DEFAULT_HONOR_DAILY_LIMIT) {
  return {
    param1: honorEarnedToday(gameState, nowMs),
    param2: nonNegativeInt(dailyLimit),
  };
}

module.exports = {
  MAX_HONOR_DAILY_DISPLAY,
  DEFAULT_HONOR_DAILY_LIMIT,
  DEFAULT_HONOR_UPPER_LIMITS,
  honorDayKey,
  parseHonorUpperLimits,
  honorUpperLimitForGrade,
  honorEarnedToday,
  honorDailyUpdate,
};
