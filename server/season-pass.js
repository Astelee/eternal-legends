'use strict';

const MAX_COUNT = 0x7fffffff;
const DAILY_TIME_ZONE = 'Europe/Bucharest';

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function dailyResetKey(now = Date.now()) {
  const date = new Date(Number(now) || Date.now());
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DAILY_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const resetDate = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  if (Number(values.hour) < 5) resetDate.setUTCDate(resetDate.getUTCDate() - 1);
  return resetDate.toISOString().slice(0, 10);
}

function taskIdOf(row) {
  return int(row && row.TemplateId);
}

function taskRowsForLink(rows, linkId) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => int(row && row.LinkId) === int(linkId)
      && taskIdOf(row) > 0 && int(row.TaskNum) > 0)
    .sort((a, b) => taskIdOf(a) - taskIdOf(b));
}

function normalizedTask(raw, row, resetDaily) {
  if (resetDaily && int(row.Area) === 1) return { progress: 0, status: 0 };
  const target = Math.max(1, int(row.TaskNum, 1));
  const progress = Math.max(0, Math.min(target, int(raw && raw.progress)));
  const rawStatus = int(raw && raw.status, -1);
  const status = [0, 1, 2].includes(rawStatus)
    ? rawStatus : (progress >= target ? 1 : 0);
  return { progress, status: status === 0 && progress >= target ? 1 : status };
}

function ensureSeasonPass(gameState = {}, linkId, rows, now = Date.now()) {
  const source = object(gameState);
  const passKey = String(Math.max(0, int(linkId)));
  const allPasses = object(source.seasonPasses);
  const stored = object(allPasses[passKey]);
  const currentDay = dailyResetKey(now);
  const resetDaily = String(stored.taskDayKey || '') !== currentDay;
  const configuredRows = taskRowsForLink(rows, linkId);
  const storedTasks = object(stored.tasks);
  const tasks = {};
  for (const row of configuredRows) {
    const id = taskIdOf(row);
    tasks[String(id)] = normalizedTask(storedTasks[String(id)], row, resetDaily);
  }
  const state = {
    passLevel: Math.max(0, int(stored.passLevel)),
    passExp: Math.max(0, int(stored.passExp)),
    status: int(stored.status) === 1 ? 1 : 0,
    freeProgress: Math.max(0, int(stored.freeProgress)),
    payProgress: Math.max(0, int(stored.payProgress)),
    taskDayKey: currentDay,
    tasks,
  };
  const changed = JSON.stringify(state) !== JSON.stringify(stored);
  const nextGameState = changed
    ? { ...source, seasonPasses: { ...allPasses, [passKey]: state } }
    : source;
  return {
    gameState: nextGameState,
    state,
    taskRows: configuredRows,
    taskInfo: configuredRows.map((row) => ({
      taskId: taskIdOf(row),
      status: tasks[String(taskIdOf(row))].status,
      progress: tasks[String(taskIdOf(row))].progress,
    })),
    changed,
  };
}

function updateTaskProgress(gameState = {}, linkId, rows, taskType, amount, now = Date.now()) {
  const normalized = ensureSeasonPass(gameState, linkId, rows, now);
  const increment = Math.max(0, int(amount));
  if (increment <= 0) return { ...normalized, changedTasks: [] };
  const state = { ...normalized.state, tasks: { ...normalized.state.tasks } };
  const changedTasks = [];
  for (const row of normalized.taskRows) {
    if (int(row.TaskType) !== int(taskType)) continue;
    const id = taskIdOf(row);
    const previous = state.tasks[String(id)] || { progress: 0, status: 0 };
    const target = Math.max(1, int(row.TaskNum, 1));
    const progress = Math.min(target, previous.progress + increment);
    const status = previous.status === 2 ? 2 : progress >= target ? 1 : previous.status;
    if (progress === previous.progress && status === previous.status) continue;
    state.tasks[String(id)] = { progress, status };
    changedTasks.push({ taskId: id, progress, status });
  }
  if (!changedTasks.length) return { ...normalized, changedTasks: [] };
  const passKey = String(Math.max(0, int(linkId)));
  const source = object(gameState);
  const allPasses = object(source.seasonPasses);
  const nextGameState = { ...source, seasonPasses: { ...allPasses, [passKey]: state } };
  return {
    ...normalized,
    gameState: nextGameState,
    state,
    taskInfo: normalized.taskRows.map((row) => ({
      taskId: taskIdOf(row),
      status: state.tasks[String(taskIdOf(row))].status,
      progress: state.tasks[String(taskIdOf(row))].progress,
    })),
    changed: true,
    changedTasks,
  };
}

function addPassExperience(state, experience, expPerLevel, maxLevel) {
  const perLevel = Math.max(1, int(expPerLevel, 400));
  const cap = Math.max(0, int(maxLevel, 35));
  const currentLevel = Math.min(cap, Math.max(0, int(state && state.passLevel)));
  const currentExp = Math.max(0, Math.min(perLevel - 1, int(state && state.passExp)));
  const total = Math.min(cap * perLevel, currentLevel * perLevel + currentExp
    + Math.max(0, int(experience)));
  const passLevel = Math.min(cap, Math.floor(total / perLevel));
  const passExp = passLevel >= cap ? 0 : total - passLevel * perLevel;
  return { ...object(state), passLevel, passExp };
}

function claimTasks(gameState = {}, linkId, rows, taskId, expPerLevel, maxLevel, now = Date.now()) {
  const normalized = ensureSeasonPass(gameState, linkId, rows, now);
  const requestedId = int(taskId);
  const claimedTasks = [];
  let experience = 0;
  const state = { ...normalized.state, tasks: { ...normalized.state.tasks } };
  for (const row of normalized.taskRows) {
    const id = taskIdOf(row);
    const task = state.tasks[String(id)];
    if (!task || task.status !== 1 || (requestedId > 0 && requestedId !== id)) continue;
    task.status = 2;
    experience += Math.max(0, int(row.Experience));
    claimedTasks.push({ taskId: id, progress: task.progress, status: 2 });
  }
  if (!claimedTasks.length) return { ...normalized, claimedTasks, experience: 0 };
  const updated = addPassExperience(state, experience, expPerLevel, maxLevel);
  const passKey = String(Math.max(0, int(linkId)));
  const source = object(gameState);
  const allPasses = object(source.seasonPasses);
  const nextGameState = { ...source, seasonPasses: { ...allPasses, [passKey]: updated } };
  return {
    ...normalized,
    gameState: nextGameState,
    state: updated,
    claimedTasks,
    experience,
    changed: true,
    taskInfo: normalized.taskRows.map((row) => ({
      taskId: taskIdOf(row),
      status: updated.tasks[String(taskIdOf(row))].status,
      progress: updated.tasks[String(taskIdOf(row))].progress,
    })),
  };
}

module.exports = {
  addPassExperience,
  claimTasks,
  ensureSeasonPass,
  taskRowsForLink,
  updateTaskProgress,
};
