'use strict';

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

function ids(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map((entry) => int(entry)).filter((entry) => entry > 0))];
}

function stateFor(gameState = {}) {
  const saved = gameState.heroRoad && typeof gameState.heroRoad === 'object'
    ? gameState.heroRoad : {};
  return {
    heroScore: Math.max(0, int(saved.heroScore)),
    claimedTaskIds: ids(saved.claimedTaskIds),
    boughtTaskIds: ids(saved.boughtTaskIds),
    giftPackIds: ids(saved.giftPackIds),
  };
}

function parseItems(text) {
  const source = String(text || '').trim();
  if (!source) return [];
  const rewards = source.split('|').map((part) => {
    const [rawId, rawCount] = part.split(',');
    const itemId = int(rawId, NaN);
    const count = int(rawCount, NaN);
    if (!Number.isSafeInteger(itemId) || itemId === 0
      || !Number.isSafeInteger(count) || count <= 0) return null;
    return { itemId, count, isBind: true };
  });
  return rewards.every(Boolean) ? rewards : null;
}

function taskProgress(row, account, resolveProgress) {
  const type = Number(row.Type);
  // Type 101 is explicitly documented by the 4.2 client as Hero Level.
  if (type === 101) {
    return Math.max(0, int(account && account.grade));
  }
  // Type 401 is Soul Engraving. PlayerMsg.storeGrade is the local authoritative
  // value consumed by the native Soul Engraving panel.
  if (type === 401) {
    return Math.max(0, int(account && account.gameState && account.gameState.storeGrade));
  }
  if (typeof resolveProgress === 'function') {
    const resolved = resolveProgress(row, account);
    if (resolved !== null && resolved !== undefined) {
      const parsed = Number(resolved);
      return Number.isSafeInteger(parsed) ? Math.max(0, parsed) : null;
    }
  }
  // Other task types have separate progression owners. Until their counters
  // are mapped to authoritative local state, leave them unavailable rather
  // than guessing a value or allowing a claim.
  return null;
}

function snapshot(account, templates, options = {}) {
  const state = stateFor(account.gameState || {});
  const claimed = new Set(state.claimedTaskIds);
  const bought = new Set(state.boughtTaskIds);
  const packages = new Set(state.giftPackIds);
  const tasks = [];
  for (const row of templates) {
    const taskId = int(row.TaskTempId);
    const page = int(row.Page);
    if (taskId <= 0 || page < 1 || page > 5) continue;
    const prerequisite = int(row.PreTaskTempId);
    const prerequisiteDone = prerequisite <= 0
      || (page === 5 ? packages.has(prerequisite) : claimed.has(prerequisite));
    const progress = taskProgress(row, account, options.resolveProgress);
    const complete = progress !== null
      && progress >= Math.max(0, int(row.Param1));
    const taskState = page === 5
      ? (packages.has(taskId) ? 2 : 0)
      : (claimed.has(taskId) ? 2 : (complete && prerequisiteDone ? 1 : 0));
    // The client removes taskState=2 rows from its in-memory task dictionary
    // after an update. Do not re-add claimed rows on the next list snapshot.
    if (taskState === 2) continue;
    tasks.push({
      taskId,
      taskValue: progress === null ? 0 : progress,
      taskState,
      buyState: bought.has(taskId) ? 1 : 0,
    });
  }
  return { heroScore: state.heroScore, giftPack: state.giftPackIds, task: tasks };
}

function takeCurrency(gameState, payType, amount) {
  const mode = int(payType, -1);
  const cost = Math.max(0, int(amount));
  if (cost === 0) return { ok: true };
  if (![0, 1].includes(mode)) return { ok: false, reason: 'unsupported-payment-type' };

  const bound = Math.max(0, int(gameState.boundBalens, int(gameState.giftToken)));
  const regular = Math.max(0, int(gameState.balens, int(gameState.point)));
  const boundFirst = mode === 0;
  if ((boundFirst ? bound + regular : regular) < cost) {
    return { ok: false, reason: 'insufficient-balens' };
  }

  const boundSpent = boundFirst ? Math.min(bound, cost) : 0;
  const regularSpent = cost - boundSpent;
  if (gameState.boundBalens !== undefined || boundSpent) gameState.boundBalens = bound - boundSpent;
  if (gameState.giftToken !== undefined) gameState.giftToken = bound - boundSpent;
  if (gameState.balens !== undefined || regularSpent) gameState.balens = regular - regularSpent;
  if (gameState.point !== undefined) gameState.point = regular - regularSpent;
  return { ok: true };
}

function money(row) {
  const parts = String(row.BuyNeedMoney || '0,0').split(',');
  if (parts.length !== 2) return null;
  const configuredPayType = int(parts[0], NaN);
  const amount = int(parts[1], NaN);
  if (![0, 1].includes(configuredPayType) || !Number.isSafeInteger(amount) || amount < 0) return null;
  return { configuredPayType, amount };
}

function eligiblePackage(row, state) {
  const prerequisite = int(row.PreTaskTempId);
  const score = Math.max(0, int(row.BuyNeedScore));
  return (prerequisite <= 0 || state.giftPackIds.includes(prerequisite))
    && state.heroScore >= score;
}

function applyOperation(account, request, templates, options = {}) {
  if (!account || !Array.isArray(templates)) return { ok: false, reason: 'account-unavailable' };
  const opType = int(request && request.opType, -1);
  const taskId = int(request && request.templateId, -1);
  if (opType === 1) return { ok: true, changed: false, snapshot: snapshot(account, templates) };
  if (![2, 3, 4].includes(opType)) return { ok: false, reason: 'invalid-operation' };

  const row = templates.find((entry) => int(entry.TaskTempId) === taskId);
  if (!row) return { ok: false, reason: 'unknown-task' };
  const page = int(row.Page);
  if ((opType === 4 && page !== 5) || (opType !== 4 && (page < 1 || page > 4))) {
    return { ok: false, reason: 'operation-page-mismatch' };
  }

  const gameState = { ...(account.gameState || {}) };
  const state = stateFor(gameState);
  const claimed = new Set(state.claimedTaskIds);
  const bought = new Set(state.boughtTaskIds);
  const packages = new Set(state.giftPackIds);
  const prerequisite = int(row.PreTaskTempId);
  const prerequisiteDone = prerequisite <= 0
    || (page === 5 ? packages.has(prerequisite) : claimed.has(prerequisite));
  const payType = int(request && request.payType, 0);
  let rewardRows = [];
  let paid = false;

  if (opType === 2) {
    if (claimed.has(taskId)) return { ok: false, reason: 'task-already-claimed' };
    if (!prerequisiteDone) return { ok: false, reason: 'task-prerequisite-incomplete' };
    const progress = taskProgress(row, account, options.resolveProgress);
    if (progress === null) return { ok: false, reason: 'task-progress-contract-unavailable' };
    if (progress < Math.max(0, int(row.Param1))) {
      return { ok: false, reason: 'task-progress-incomplete' };
    }
    const baseRewards = parseItems(row.TakeItems);
    const paidRewards = bought.has(taskId) ? parseItems(row.BuysItems) : [];
    if (!baseRewards || !paidRewards) return { ok: false, reason: 'invalid-reward-config' };
    rewardRows = [...baseRewards, ...paidRewards];
  } else if (opType === 3) {
    if (claimed.has(taskId)) return { ok: false, reason: 'task-already-claimed' };
    if (bought.has(taskId)) return { ok: false, reason: 'premium-reward-already-purchased' };
    // The official Hero Road lets players buy the premium reward before they
    // finish or claim this task (and before earlier tasks in the chain).
    // Keep prerequisite checks on free claims; purchase only records the paid
    // entitlement and never grants the reward by itself.
    if (taskProgress(row, account, options.resolveProgress) === null) {
      return { ok: false, reason: 'task-progress-contract-unavailable' };
    }
    const configured = money(row);
    if (!configured || configured.amount <= 0) return { ok: false, reason: 'premium-purchase-unavailable' };
    if (payType === 0 && configured.configuredPayType !== 0) {
      return { ok: false, reason: 'payment-mode-not-offered' };
    }
    const charge = takeCurrency(gameState, payType, configured.amount);
    if (!charge.ok) return charge;
    bought.add(taskId);
    paid = true;
  } else {
    if (packages.has(taskId)) return { ok: false, reason: 'package-already-claimed' };
    if (!eligiblePackage(row, state)) return { ok: false, reason: 'package-locked' };
    const configured = money(row);
    if (!configured) return { ok: false, reason: 'invalid-package-price' };
    if (configured.amount > 0) {
      if (payType === 0 && configured.configuredPayType !== 0) {
        return { ok: false, reason: 'payment-mode-not-offered' };
      }
      const charge = takeCurrency(gameState, payType, configured.amount);
      if (!charge.ok) return charge;
      paid = true;
    }
    rewardRows = parseItems(row.TakeItems);
    if (!rewardRows) return { ok: false, reason: 'invalid-reward-config' };
  }

  const working = { ...account, gameState };
  if (rewardRows.length) {
    if (typeof options.grantRewards !== 'function') return { ok: false, reason: 'reward-service-unavailable' };
    const granted = options.grantRewards(working, rewardRows);
    if (!granted || !granted.ok) return { ok: false, reason: granted && granted.reason || 'reward-grant-failed' };
  }

  if (opType === 2) {
    claimed.add(taskId);
    state.heroScore = Math.min(0x7fffffff, state.heroScore + Math.max(0, int(row.Score)));
  } else if (opType === 3) {
    state.boughtTaskIds = [...bought];
  } else {
    packages.add(taskId);
    state.heroScore = Math.min(0x7fffffff, state.heroScore + Math.max(0, int(row.Score)));
  }
  state.claimedTaskIds = [...claimed];
  state.boughtTaskIds = [...bought];
  state.giftPackIds = [...packages];
  working.gameState.heroRoad = state;
  account.gameState = working.gameState;
  const currentProgress = taskProgress(row, account, options.resolveProgress);
  const updateTask = {
    taskId,
    taskValue: currentProgress ?? 0,
    taskState: opType === 2 || opType === 4
      ? 2
      : (currentProgress !== null
        && currentProgress >= Math.max(0, int(row.Param1))
        && prerequisiteDone ? 1 : 0),
    buyState: bought.has(taskId) ? 1 : 0,
  };
  return {
    ok: true,
    changed: true,
    opType,
    taskId,
    paid,
    rewardRows,
    updateTask,
    snapshot: snapshot(account, templates, options),
  };
}

module.exports = { applyHeroRoadOperation: applyOperation, heroRoadSnapshot: snapshot };
