'use strict';

const { SAFE_CURRENCY_CAP } = require('./currencies');

const MAX_GUIDE_PROGRESS = 0x7fffffff;
const GIFT_BALENS_ITEM_ID = -500;
// Bound-Balens rewards stop at the safe currency cap (never over INT32_MAX
// — the client black-screens when a currency sits at the absolute max).
const MAX_BOUND_BALENS = SAFE_CURRENCY_CAP;

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function nonNegative(value) {
  return Math.max(0, int(value));
}

function rows(value) {
  return Array.isArray(value) ? value : [];
}

function groupState(gameState = {}) {
  const saved = gameState.beginnerGuide;
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
}

function taskKey(systemType, taskId) {
  return `${int(systemType)}:${int(taskId)}`;
}

function savedProgressForTask(gameState, task) {
  const guideState = groupState(gameState);
  const progress = guideState.taskProgress && typeof guideState.taskProgress === 'object'
    ? guideState.taskProgress : {};
  const type = int(task && task.SystemType);
  const id = int(task && task.Id);
  const keyed = progress[taskKey(type, id)];
  if (keyed !== undefined) return nonNegative(keyed);
  const nested = progress[String(type)] && progress[String(type)][String(id)];
  return nonNegative(nested);
}

function campaignStageProgress(gameState, task) {
  const limitIds = String(task && task.Limit || '').split(',')
    .map((value) => int(value.trim())).filter((value) => value > 0);
  const completed = new Set([
    ...rows(gameState && gameState.completedCampaignIds).map(Number),
    ...rows(gameState && gameState.completedCampaignNodes).map(Number),
  ]);
  return limitIds.some((id) => completed.has(id)) ? 1 : 0;
}

function starTemplateById(options = {}) {
  if (options.starTemplates instanceof Map) return options.starTemplates;
  return new Map(rows(options.starTemplates)
    .map((template) => [int(template && template.TemplateId), template])
    .filter(([templateId]) => templateId > 0));
}

function currentStateProgress(account, task, options = {}) {
  const state = account && account.gameState || {};
  const key = `${int(task && task.SystemType)}:${int(task && task.Id)}`;
  switch (key) {
    case '6:11': {
      const templates = starTemplateById(options);
      return rows(state.starItems).some((star) => {
        const template = templates.get(int(star && star.templateId));
        return int(star && star.bagType) === 2 && int(template && template.Profile) >= 4;
      }) ? 1 : 0;
    }
    case '2:4': {
      const arena = state.soloArena || {};
      return rows(arena.challengeLog).length || nonNegative(arena.challengeCount);
    }
    case '2:5':
      return nonNegative(state.soloArena && state.soloArena.winCount);
    case '4:8':
      return campaignStageProgress(state, task);
    case '5:9': {
      const history = state.worldBossHistory && typeof state.worldBossHistory === 'object'
        ? Object.values(state.worldBossHistory) : [];
      return history.reduce((sum, entry) => sum + nonNegative(entry && entry.attempts), 0);
    }
    case '7:12':
      return rows(state.mountAvatars).filter((mount) => mount && mount.isExist !== false
        && int(mount.mountTempId) > 0).length;
    case '8:14':
      return Number(state.relationshipMarriage && state.relationshipMarriage.state) > 0 ? 1 : 0;
    case '9:15':
      return nonNegative(state.honorEquipLevel);
    case '9:16':
      return nonNegative(state.honorEquipLevel) > 0 ? 1 : 0;
    case '12:21':
      return rows(state.heroRunes).length;
    case '12:22': {
      const templates = options.heroRuneTemplates instanceof Map
        ? options.heroRuneTemplates
        : new Map(rows(options.heroRuneTemplates)
          .map((template) => [int(template && template.TemplateId), template])
          .filter(([runeId]) => runeId > 0));
      const rankByType = new Map();
      for (const rune of rows(state.heroRunes)) {
        const template = templates.get(int(rune && rune.runeId));
        const runeType = int(template && template.RuneType);
        const runeGrade = nonNegative(template && template.RuneGrade);
        if (runeType <= 0 || runeGrade <= 0) continue;
        rankByType.set(runeType, Math.max(rankByType.get(runeType) || 0, runeGrade));
      }
      return [...rankByType.values()].reduce((total, grade) =>
        Math.min(MAX_GUIDE_PROGRESS, total + grade), 0);
    }
    case '13:23':
      return nonNegative(state.storeGrade);
    case '14:24': {
      const holes = Array.isArray(state.runeHoles) ? state.runeHoles
        : state.runeHoles && typeof state.runeHoles === 'object'
          ? Object.values(state.runeHoles) : [];
      return holes.filter((hole) => nonNegative(hole && hole.grade) >= 3).length;
    }
    case '15:25':
      return rows(state.sylphs).length;
    case '15:28': {
      const pets = rows(state.sylphs);
      const potentialFields = [
        'atkpotential', 'matpotential', 'defpotential', 'mdfpotential', 'hppotential',
        'atkpotentialAtr', 'matpotentialAtr', 'defpotentialAtr', 'mdfpotentialAtr', 'hppotentialAtr',
      ];
      return pets.some((pet) => potentialFields.some((field) => nonNegative(pet && pet[field]) > 0))
        ? 1 : 0;
    }
    case '15:29': {
      const ownedPetIds = new Set(rows(state.sylphs).map((pet) => int(pet && pet.petId)));
      return rows(state.inventory).some((item) => int(item && item.bagType) === 28
        && ownedPetIds.has(int(item && item.objectId)) && nonNegative(item && item.count) > 0) ? 1 : 0;
    }
    case '17:31':
      return nonNegative(state.talentGrade);
    case '20:35':
      return Math.max(0, ...rows(state.combatGuardians)
        .map((guardian) => nonNegative(guardian && guardian.level)));
    case '21:36':
      return nonNegative(state.advancedTalentGrade);
    case '24:41': {
      const dig = state.stargazing && state.stargazing.dig;
      if (!dig || typeof dig !== 'object') return 0;
      return Math.floor(nonNegative(dig.totalCount ?? dig.count ?? dig.times ?? dig.usedCount) / 10) * 10;
    }
    default:
      return 0;
  }
}

function guideTaskProgress(account, task, options = {}) {
  const saved = savedProgressForTask(account && account.gameState, task);
  const live = currentStateProgress(account, task, options);
  return Math.min(MAX_GUIDE_PROGRESS, Math.max(saved, nonNegative(live)));
}

function normalizedTask(account, task, options = {}) {
  const target = Math.max(1, nonNegative(task && task.TaskCount));
  const value = Math.min(target, guideTaskProgress(account, task, options));
  return {
    id: int(task && task.Id),
    value,
    status: value >= target ? 1 : 0,
  };
}

function claimedSystemIds(gameState) {
  return new Set(rows(groupState(gameState).claimedSystemIds)
    .map(Number).filter((id) => Number.isInteger(id) && id > 0));
}

function guideSystemSnapshot(account, systemId, taskRows = [], options = {}) {
  const id = int(systemId);
  const tasks = rows(taskRows).filter((task) => int(task && task.SystemType) === id)
    .sort((left, right) => int(left.Id) - int(right.Id))
    .map((task) => normalizedTask(account, task, options));
  const complete = tasks.length > 0 && tasks.every((task) => task.status === 1);
  const claimed = claimedSystemIds(account && account.gameState).has(id);
  return {
    id,
    status: claimed ? 2 : complete ? 1 : 0,
    guideTask: tasks,
    complete,
    claimed,
  };
}

function guideRedPointPayload(account, introduceRows = [], taskRows = [], options = {}) {
  return {
    redPoint: rows(introduceRows).map((row) => {
      const id = int(row && row.Id);
      const snapshot = guideSystemSnapshot(account, id, taskRows, options);
      return { systemId: id, redPoint: snapshot.complete && !snapshot.claimed ? 1 : 0 };
    }),
  };
}

function recordBeginnerGuideProgress(account, systemType, taskId, amount = 1) {
  if (!account || !account.gameState) return 0;
  const type = int(systemType);
  const id = int(taskId);
  const increment = nonNegative(amount);
  if (type <= 0 || id <= 0 || increment <= 0) return 0;
  const current = groupState(account.gameState);
  const taskProgress = current.taskProgress && typeof current.taskProgress === 'object'
    ? { ...current.taskProgress } : {};
  const key = taskKey(type, id);
  const nextValue = Math.min(MAX_GUIDE_PROGRESS, savedProgressForTask(account.gameState, {
    SystemType: type, Id: id,
  }) + increment);
  taskProgress[key] = nextValue;
  account.gameState.beginnerGuide = {
    ...current,
    taskProgress,
    claimedSystemIds: [...claimedSystemIds(account.gameState)],
  };
  return nextValue;
}

function setBeginnerGuideProgress(account, systemType, taskId, value) {
  if (!account || !account.gameState) return 0;
  const type = int(systemType);
  const id = int(taskId);
  const nextValue = nonNegative(value);
  if (type <= 0 || id <= 0) return 0;
  const current = groupState(account.gameState);
  const taskProgress = current.taskProgress && typeof current.taskProgress === 'object'
    ? { ...current.taskProgress } : {};
  const key = taskKey(type, id);
  taskProgress[key] = Math.max(savedProgressForTask(account.gameState, {
    SystemType: type, Id: id,
  }), nextValue);
  account.gameState.beginnerGuide = {
    ...current,
    taskProgress,
    claimedSystemIds: [...claimedSystemIds(account.gameState)],
  };
  return taskProgress[key];
}

function parseGuideAward(awardValue) {
  const source = String(awardValue || '').trim();
  if (!source) return null;
  const entries = source.split('|').map((part) => {
    const [itemText, countText, ...extra] = part.split(',').map((value) => value.trim());
    const itemId = Number(itemText);
    const count = Number(countText);
    if (extra.length || !Number.isSafeInteger(itemId) || !Number.isSafeInteger(count) || count <= 0) {
      return null;
    }
    return { itemId, count };
  });
  return entries.length && entries.every(Boolean) ? entries : null;
}

function claimBeginnerGuideReward(account, systemId, introduceRows = [], taskRows = [], options = {}) {
  const id = int(systemId);
  const intro = rows(introduceRows).find((row) => int(row && row.Id) === id);
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  if (!intro || id <= 0) return { ok: false, reason: 'guide-system-not-found' };
  const snapshot = guideSystemSnapshot(account, id, taskRows, options);
  if (snapshot.claimed) return { ok: false, reason: 'already-claimed', snapshot };
  if (!snapshot.complete) return { ok: false, reason: 'guide-tasks-incomplete', snapshot };

  const awards = parseGuideAward(intro.Award);
  if (!awards || awards.some((award) => award.itemId !== GIFT_BALENS_ITEM_ID)) {
    return { ok: false, reason: 'unsupported-guide-award', snapshot };
  }
  const rewardAmount = awards.reduce((total, award) => total + award.count, 0);
  const current = nonNegative(account.gameState.boundBalens ?? account.gameState.giftToken);
  if (current + rewardAmount > MAX_BOUND_BALENS) {
    return { ok: false, reason: 'bound-balens-overflow', snapshot, rewardAmount };
  }

  account.gameState.boundBalens = current + rewardAmount;
  const guide = groupState(account.gameState);
  account.gameState.beginnerGuide = {
    ...guide,
    taskProgress: guide.taskProgress && typeof guide.taskProgress === 'object'
      ? { ...guide.taskProgress } : {},
    claimedSystemIds: [...new Set([...claimedSystemIds(account.gameState), id])],
  };
  return { ok: true, snapshot: guideSystemSnapshot(account, id, taskRows, options), rewardAmount };
}

module.exports = {
  claimBeginnerGuideReward,
  currentStateProgress,
  guideRedPointPayload,
  guideSystemSnapshot,
  guideTaskProgress,
  parseGuideAward,
  recordBeginnerGuideProgress,
  setBeginnerGuideProgress,
};
