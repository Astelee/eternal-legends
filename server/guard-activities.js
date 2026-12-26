'use strict';

const { dayStartAtReset } = require('./daily-sign');
const { parseGuardExpeditionRewards } = require('./guard-expedition-drops');
const { parseGuardPatrolRewards } = require('./guard-patrol-drops');

const EXPEDITION_ORDER_ID = 208088;
const ARENA_TOKEN_ID = 208089;
const ARENA_BATTLE_LOAD_TIMEOUT_MS = 60_000;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function dayKey(now = Date.now()) {
  return new Date(dayStartAtReset(now)).toISOString().slice(0, 10);
}

function freshArea(areaId, nodes) {
  const areaNodes = nodes.filter((row) => int(row.AreaId) === areaId);
  return {
    areaId,
    maxNodeId: areaNodes.reduce((maximum, row) => Math.max(maximum, int(row.NodeId)), 0),
    finishNodeId: 0,
  };
}

function expeditionState(account, config, now = Date.now()) {
  const gameState = account.gameState || {};
  const areas = [...new Set(config.nodes.map((row) => int(row.AreaId)).filter((id) => id > 0))]
    .sort((left, right) => left - right);
  const saved = gameState.guardExpedition;
  if (!saved) {
    return {
      day: dayKey(now), rewardTimes: 0, buyTimes: 0, num: 0, payRewardTimes: 0,
      rewards: [], areas: [freshArea(areas[0] || 1, config.nodes)],
    };
  }

  const today = dayKey(now);
  const sameDay = saved.day === today;
  const savedBuyTimes = Math.max(0, int(saved.buyTimes));
  const unusedPurchased = Math.max(0, savedBuyTimes - Math.max(0, int(saved.payRewardTimes)));
  const maxTimes = Math.max(0, int(config.maxTimes, 45));
  const state = {
    ...saved,
    day: today,
    rewardTimes: sameDay ? Math.max(0, int(saved.rewardTimes)) : 0,
    // Bought orders represent stored paid attempts. Carry the unused balance
    // across reset; only the daily free attempts and paid uses reset.
    buyTimes: Math.min(maxTimes, sameDay ? savedBuyTimes : unusedPurchased),
    payRewardTimes: sameDay ? Math.max(0, int(saved.payRewardTimes)) : 0,
    num: int(saved.num),
    rewards: Array.isArray(saved.rewards) ? saved.rewards.map(String) : [],
    areas: Array.isArray(saved.areas) ? saved.areas.map((area) => ({
      areaId: int(area.areaId),
      maxNodeId: int(area.maxNodeId),
      finishNodeId: int(area.finishNodeId),
    })) : [],
  };
  if (!state.areas.length) state.areas = [freshArea(areas[0] || 1, config.nodes)];
  return state;
}

function expeditionPayload(account, config, now = Date.now()) {
  const state = expeditionState(account, config, now);
  return {
    userId: int(account.userId),
    rewardTimes: int(state.rewardTimes),
    buyTimes: int(state.buyTimes),
    num: int(state.num),
    payRewardTimes: int(state.payRewardTimes),
    rewards: state.rewards.join(','),
    areaInfo: state.areas.map((area) => ({
      areaId: int(area.areaId),
      maxNodeId: int(area.maxNodeId),
      finishNodeId: int(area.finishNodeId),
    })),
  };
}

function useExpeditionOrder(account, request, config, now = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || {};
  const requestedBagType = request && request.bagType != null ? int(request.bagType, -1) : 1;
  if (requestedBagType !== 1) return { ok: false, reason: 'unsupported-bag-type' };
  const inventory = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
    .map((item) => ({ ...item }));
  const item = inventory.find((entry) => int(entry.pos, -1) === int(request && request.pos, -2)
    && int(entry.bagType ?? 1) === 1);
  if (!item || int(item.templateId) !== EXPEDITION_ORDER_ID) {
    return { ok: false, reason: 'expedition-order-missing' };
  }
  const count = Math.max(1, int(request && request.count, 1));
  const available = Math.max(0, int(item.count));
  if (count > available) return { ok: false, reason: 'insufficient-count' };
  const state = expeditionState(account, config, now);
  const maxTimes = Math.max(0, int(config.maxTimes, 45));
  if (count > Math.max(0, maxTimes - int(state.buyTimes))) {
    return { ok: false, reason: 'expedition-attempt-cap' };
  }
  item.count = available - count;
  const nextInventory = inventory.filter((entry) => int(entry.count) > 0);
  state.buyTimes += count;
  account.gameState = {
    ...gameState,
    inventory: nextInventory,
    guardExpedition: state,
  };
  return {
    ok: true,
    changed: true,
    resource: 'guard-expedition-order',
    count,
    state,
  };
}

function useArenaChallengeOrder(account, request, config, now = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || {};
  const requestedBagType = request && request.bagType != null ? int(request.bagType, -1) : 1;
  if (requestedBagType !== 1) return { ok: false, reason: 'unsupported-bag-type' };

  const inventory = (Array.isArray(gameState.inventory) ? gameState.inventory : [])
    .map((item) => ({ ...item }));
  const item = inventory.find((entry) => int(entry.pos, -1) === int(request && request.pos, -2)
    && int(entry.bagType ?? 1) === 1);
  if (!item || int(item.templateId) !== ARENA_TOKEN_ID) {
    return { ok: false, reason: 'arena-order-missing' };
  }

  const count = Math.max(1, int(request && request.count, 1));
  const available = Math.max(0, int(item.count));
  if (count > available) return { ok: false, reason: 'insufficient-count' };

  // The client computes remaining challenges as the daily allowance minus
  // challengeTimes (used attempts), plus buyTimes (purchased attempts).
  // Spending an order therefore advances only buyTimes.
  const state = arenaState(account, config, now);
  const maxCount = 0x7fffffff;
  if (count > maxCount - Math.max(0, int(state.buyTimes))) {
    return { ok: false, reason: 'arena-attempt-cap' };
  }

  item.count = available - count;
  state.buyTimes = Math.max(0, int(state.buyTimes)) + count;
  account.gameState = {
    ...gameState,
    inventory: inventory.filter((entry) => int(entry.count) > 0),
    guardArena: state,
  };
  return {
    ok: true,
    changed: true,
    resource: 'guard-arena-order',
    count,
    state,
  };
}

function consumeExpeditionAttempts(state, amount, dailyTimes) {
  const freeRemaining = Math.max(0, dailyTimes - int(state.rewardTimes));
  const paidRemaining = Math.max(0, int(state.buyTimes) - int(state.payRewardTimes));
  if (amount < 1 || amount > freeRemaining + paidRemaining) return false;
  const freeUsed = Math.min(amount, freeRemaining);
  state.rewardTimes += freeUsed;
  state.payRewardTimes += amount - freeUsed;
  return true;
}

function performExpedition(account, request, config, grant, now = Date.now()) {
  const gameState = account.gameState || (account.gameState = {});
  const priorState = gameState.guardExpedition;
  const state = expeditionState(account, config, now);
  const op = int(request.op);
  const dailyTimes = Math.max(0, int(config.dailyTimes, 5));
  const maxTimes = Math.max(0, int(config.maxTimes, 45));
  const currentArea = state.areas[state.areas.length - 1];

  if (op === 1) {
    gameState.guardExpedition = state;
    return { ok: true, changed: JSON.stringify(priorState || null) !== JSON.stringify(state), state, action: 'info' };
  }

  if (op === 4) {
    if (state.buyTimes >= maxTimes) return { ok: false, reason: 'expedition-attempt-cap', state };
    const paid = grant(account, [], [{ itemId: EXPEDITION_ORDER_ID, count: 1 }]);
    if (!paid.ok) return { ...paid, state };
    state.buyTimes += 1;
    gameState.guardExpedition = state;
    return { ok: true, changed: true, state, rewards: [], action: 'buy-attempt' };
  }

  if (op === 5) {
    const milestone = config.milestones.find((row) => int(row.Num) === int(request.num));
    if (!milestone) return { ok: false, reason: 'expedition-milestone-not-found', state };
    if (state.num < int(milestone.Num)) return { ok: false, reason: 'expedition-milestone-locked', state };
    if (state.rewards.includes(String(milestone.Num))) {
      return { ok: false, reason: 'expedition-milestone-claimed', state };
    }
    const reward = grant(account, parseGuardExpeditionRewards(milestone.AccumulateRewards));
    if (!reward.ok) return { ...reward, state };
    state.rewards.push(String(milestone.Num));
    gameState.guardExpedition = state;
    return { ok: true, changed: true, state, rewards: reward.rewards || [], action: 'milestone' };
  }

  if (![2, 3, 6].includes(op)) return { ok: false, reason: 'unsupported-expedition-operation', state };

  let selectedNodes = [];
  if (op === 6) {
    // The client's one-click sweep carries no area/node fields. Sweep already
    // cleared nodes from oldest to newest, bounded by today's remaining tries.
    const used = int(state.rewardTimes) + int(state.payRewardTimes);
    const available = Math.max(0, dailyTimes + int(state.buyTimes) - used);
    for (const area of state.areas) {
      for (const node of config.nodes.filter((row) => int(row.AreaId) === int(area.areaId)
        && int(row.NodeId) <= int(area.finishNodeId)).sort((left, right) => int(left.NodeId) - int(right.NodeId))) {
        if (selectedNodes.length >= available) break;
        selectedNodes.push(node);
      }
      if (selectedNodes.length >= available) break;
    }
    if (!selectedNodes.length) {
      return { ok: false, reason: available > 0 ? 'expedition-node-not-cleared' : 'expedition-attempts-exhausted', state };
    }
  } else {
    const areaId = int(request.areaId, int(currentArea && currentArea.areaId));
    const nodeId = int(request.nodeId);
    const area = state.areas.find((entry) => int(entry.areaId) === areaId);
    if (!area) return { ok: false, reason: 'expedition-area-locked', state };
    const targetNodeId = nodeId || (op === 2 ? int(area.finishNodeId) + 1 : int(area.finishNodeId));
    const node = config.nodes.find((row) => int(row.AreaId) === areaId && int(row.NodeId) === targetNodeId);
    if (!node) return { ok: false, reason: 'expedition-node-not-found', state };
    if (op === 2 && (area !== currentArea || targetNodeId !== int(area.finishNodeId) + 1)) {
      return { ok: false, reason: 'expedition-node-locked', state };
    }
    if (op === 3 && targetNodeId > int(area.finishNodeId)) {
      return { ok: false, reason: 'expedition-node-not-cleared', state };
    }
    selectedNodes = [node];
  }

  const attemptCount = selectedNodes.length;
  if (!consumeExpeditionAttempts(state, attemptCount, dailyTimes)) {
    return { ok: false, reason: 'expedition-attempts-exhausted', state };
  }

  if (op === 2) {
    // Starting a challenge only reserves its attempt. The release reward and
    // progression are committed by completeExpeditionBattle after a win.
    gameState.guardExpedition = state;
    return {
      ok: true,
      changed: true,
      state,
      node: selectedNodes[0],
      rewards: [],
      action: 'challenge',
    };
  }

  const drops = [];
  for (const node of selectedNodes) drops.push(...parseGuardExpeditionRewards(node.SweepRewards));

  const reward = grant(account, drops);
  if (!reward.ok) return { ...reward, state };
  // Milestones track newly cleared nodes (60 nodes in the release table),
  // not repeat sweeps. Sweeping a passed node grants its configured loot but
  // must not advance the one-time exploration milestones again.
  gameState.guardExpedition = state;
  return {
    ok: true,
    changed: true,
    state,
    rewards: reward.rewards || [],
    action: op === 6 ? 'sweep-all' : 'sweep',
  };
}

function completeExpeditionBattle(account, areaId, nodeId, config, grant, now = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || (account.gameState = {});
  const priorState = gameState.guardExpedition;
  const state = expeditionState(account, config, now);
  const area = state.areas[state.areas.length - 1];
  const targetAreaId = int(areaId);
  const targetNodeId = int(nodeId);
  if (!area || int(area.areaId) !== targetAreaId
    || targetNodeId !== int(area.finishNodeId) + 1) {
    return { ok: false, reason: 'expedition-node-locked', state };
  }
  const node = config.nodes.find((row) => int(row.AreaId) === targetAreaId
    && int(row.NodeId) === targetNodeId);
  if (!node) return { ok: false, reason: 'expedition-node-not-found', state };
  const drops = parseGuardExpeditionRewards(node.FirstRewards);
  if (!drops.length) return { ok: false, reason: 'expedition-reward-not-configured', state };
  const reward = grant(account, drops);
  if (!reward.ok) return { ...reward, state };

  area.finishNodeId = targetNodeId;
  const areaIds = [...new Set(config.nodes.map((row) => int(row.AreaId)).filter((id) => id > 0))]
    .sort((left, right) => left - right);
  if (targetNodeId >= int(area.maxNodeId)) {
    const nextAreaId = areaIds.find((id) => id > targetAreaId);
    if (nextAreaId && !state.areas.some((entry) => int(entry.areaId) === nextAreaId)) {
      state.areas.push(freshArea(nextAreaId, config.nodes));
    }
  }
  state.num = Math.min(config.nodes.length, Math.max(0, int(state.num)) + 1);
  gameState.guardExpedition = state;
  return {
    ok: true,
    changed: JSON.stringify(priorState || null) !== JSON.stringify(state),
    state,
    node,
    rewards: reward.rewards || [],
    action: 'clear',
  };
}

function selectedGuardIds(account) {
  const gameState = account.gameState || {};
  const selected = String(gameState.guardChallengePos || '').split(',')
    .map((value) => int(value, -1)).filter((id) => id > 0);
  if (selected.length) return [...new Set(selected)];
  return (Array.isArray(gameState.guardMasteryGuards) ? gameState.guardMasteryGuards : [])
    .filter((guard) => guard.isFight).map((guard) => int(guard.guardId)).filter((id) => id > 0);
}

function guardPower(account, config = {}) {
  const guards = Array.isArray(account.gameState && account.gameState.guardMasteryGuards)
    ? account.gameState.guardMasteryGuards : [];
  const selected = new Set(selectedGuardIds(account));
  const calculated = new Map((Array.isArray(config.guardInfo) ? config.guardInfo : [])
    .map((guard) => [int(guard.guardId), Math.max(0, int(guard.fighting))]));
  return guards.filter((guard) => selected.has(int(guard.guardId)))
    .reduce((sum, guard) => sum + Math.max(0,
      int(calculated.get(int(guard.guardId)), int(guard.fighting))), 0);
}

function defaultArenaOpponents(config, playerFight = 0) {
  const names = ['Iron Sentinel', 'Dawn Watch', 'Crystal Guard', 'Storm Ward', 'Night Keeper'];
  const templates = config.guardTemplates || config.templates || [];
  const fightRatios = [0.72, 0.88, 1, 1.14, 1.3];
  return names.map((name, index) => ({
    opponentId: 910001 + index,
    score: Math.max(0, 500 - index * 50),
    rank: 100 + index,
    fight: Math.max(1, Math.floor(Math.max(1, int(playerFight, 10000)) * fightRatios[index])),
    opponentName: name,
    guards: templates.slice(0, 3).map((row, guardIndex) => ({
      guardId: int(row.TemplateId), stage: Math.min(4, guardIndex + 1),
      fight: Math.floor((Math.max(1, int(playerFight, 10000)) * fightRatios[index]) / Math.max(1, Math.min(3, templates.length))),
    })),
  }));
}

function arenaState(account, config, now = Date.now()) {
  const gameState = account.gameState || {};
  const saved = gameState.guardArena;
  const today = dayKey(now);
  const dailyChallengeCount = Math.max(0, int(config.challengeCount, 10));
  let arena;
  if (saved && saved.day === today) {
    const buyTimes = Math.max(0, int(saved.buyTimes));
    const oldCounter = Math.max(0, int(saved.challengeTimes));
    // Earlier local builds stored challengeTimes as remaining attempts and
    // also incremented it when an order was used. Convert that representation
    // once to the client's native used-attempt counter.
    const challengeTimes = int(saved.counterVersion) >= 2
      ? oldCounter
      : Math.max(0, dailyChallengeCount + buyTimes - oldCounter);
    arena = {
      ...saved,
      day: today,
      challengeTimes,
      buyTimes,
      counterVersion: 2,
      pendingChallenge: saved.pendingChallenge && typeof saved.pendingChallenge === 'object'
        ? { ...saved.pendingChallenge } : null,
      opponents: Array.isArray(saved.opponents) ? saved.opponents.map((opponent) => ({
        ...opponent,
        guards: Array.isArray(opponent.guards) ? opponent.guards.map((guard) => ({ ...guard })) : [],
      })) : [],
      reports: Array.isArray(saved.reports) ? saved.reports.map((report) => ({ ...report })) : [],
    };
  } else {
    arena = {
      day: today, score: 0, challengeTimes: 0, buyTimes: 0, counterVersion: 2,
      freeTimes: int(config.freeRefreshCount, 3),
      nextFreeTime: Math.floor(now / 1000) + int(config.freeRefreshSeconds, 1800),
      opponents: defaultArenaOpponents(config, guardPower(account, config)), reports: [],
    };
  }
  if (!arena.opponents.length) arena.opponents = defaultArenaOpponents(config, guardPower(account, config));
  return arena;
}

function arenaInfo(account, config, now = Date.now()) {
  const arena = arenaState(account, config, now);
  return {
    freeTimes: int(arena.freeTimes),
    nextFreeTime: int(arena.nextFreeTime),
    rank: Math.max(1, 1000 - Math.floor(int(arena.score) / 10)),
    score: int(arena.score),
    fight: guardPower(account, config),
    challengeTimes: int(arena.challengeTimes),
    opponent: arena.opponents,
    buyTimes: int(arena.buyTimes),
  };
}

function arenaRankers(arena) {
  return arena.opponents.map((opponent) => ({
    rank: int(opponent.rank), score: int(opponent.score), nickName: String(opponent.opponentName || 'Guard Challenger'),
    guards: (opponent.guards || []).map((guard) => ({
      userId: int(opponent.opponentId), guardId: int(guard.guardId), phyAtk: 0, phyDefense: 0,
      magAtk: 0, magDefense: 0, hp: 0, skills: '', fight: int(guard.fight), stage: int(guard.stage), lv: 1,
    })),
  })).sort((left, right) => left.rank - right.rank);
}

function beginArenaChallenge(account, request, config, now = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || (account.gameState = {});
  const arena = arenaState(account, config, now);
  const remainingChallenges = Math.max(0,
    int(config.challengeCount, 10) - int(arena.challengeTimes) + int(arena.buyTimes));
  if (remainingChallenges <= 0) return { ok: false, reason: 'arena-challenges-exhausted', arena };
  if (arena.pendingChallenge) return { ok: false, reason: 'arena-battle-pending', arena };
  const opponent = arena.opponents.find((entry) => int(entry.opponentId) === int(request.opponentId));
  if (!opponent) return { ok: false, reason: 'arena-opponent-not-found', arena };

  // The bundled Guard Challenge op=3 starts a native battle. Its attempt is
  // reserved here, while score and reports are settled only after the battle
  // result arrives. The caller keeps the attempt marked as pending until the
  // client confirms that battle assets loaded with U_B_USER_LOADOVER.
  arena.challengeTimes += 1;
  arena.pendingChallenge = {
    opponentId: int(opponent.opponentId),
    battleId: '',
    reservedAt: now,
  };
  gameState.guardArena = arena;
  return {
    ok: true,
    changed: true,
    arena,
    action: 'challenge-started',
    playerFight: guardPower(account, config),
    opponent: {
      ...opponent,
      guards: (opponent.guards || []).map((guard) => ({ ...guard })),
    },
  };
}

function setArenaChallengeBattleId(account, battleId) {
  const pending = account && account.gameState && account.gameState.guardArena
    && account.gameState.guardArena.pendingChallenge;
  if (!pending || !String(battleId || '').trim()) return false;
  pending.battleId = String(battleId);
  return true;
}

function finishArenaChallengeLoading(account, battleId) {
  const state = account && account.gameState && account.gameState.guardArena;
  const pending = state && state.pendingChallenge;
  if (!pending || String(pending.battleId || '') !== String(battleId || '')) return false;
  state.pendingChallenge = null;
  return true;
}

function refundArenaChallenge(account, battleId, now = Date.now()) {
  const state = account && account.gameState && account.gameState.guardArena;
  const pending = state && state.pendingChallenge;
  if (!pending || String(pending.battleId || '') !== String(battleId || '')) return false;
  if (state.day === dayKey(now)) state.challengeTimes = Math.max(0, int(state.challengeTimes) - 1);
  state.pendingChallenge = null;
  return true;
}

function recoverExpiredArenaChallenge(account, now = Date.now()) {
  const state = account && account.gameState && account.gameState.guardArena;
  const pending = state && state.pendingChallenge;
  if (!pending || state.day !== dayKey(now)
    || now - int(pending.reservedAt) < ARENA_BATTLE_LOAD_TIMEOUT_MS) return null;
  const battleId = String(pending.battleId || '');
  state.challengeTimes = Math.max(0, int(state.challengeTimes) - 1);
  state.pendingChallenge = null;
  return { battleId, challengeTimes: state.challengeTimes };
}

function arenaChallengeScoreDelta(won, playerFight, opponentFight, config = {}) {
  if (!won) return -Math.max(1, int(config.loseReward, 15));
  const base = Math.max(1, int(config.winReward, 50));
  const difference = Math.abs(int(playerFight) - int(opponentFight));
  const section = (Array.isArray(config.guardPvpIntegralRows) ? config.guardPvpIntegralRows : [])
    .filter((row) => int(row.Section) <= difference)
    .sort((left, right) => int(right.Section) - int(left.Section))[0];
  const rate = playerFight > opponentFight
    ? int(section && section.LowVictory) : int(section && section.HighVictory);
  const adjustment = Math.floor(base * Math.max(0, rate) / 10000);
  return playerFight > opponentFight
    ? Math.max(1, base - adjustment)
    : base + adjustment;
}

function settleArenaChallenge(account, context, won, config, now = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || (account.gameState = {});
  const arena = arenaState(account, config, now);
  const opponent = context && context.opponent && typeof context.opponent === 'object'
    ? context.opponent : null;
  if (!opponent || int(opponent.opponentId) <= 0) {
    return { ok: false, reason: 'arena-opponent-not-found', arena };
  }

  const scoreDelta = arenaChallengeScoreDelta(
    Boolean(won), int(context.playerFight), int(opponent.fight), config,
  );
  arena.score = Math.max(0, int(arena.score) + scoreDelta);
  const report = {
    userId: int(account.userId),
    tarUserId: int(opponent.opponentId),
    tarNickName: String(opponent.opponentName || 'Guard Challenger'),
    result: won ? 1 : 0,
    isAttack: true,
    score: scoreDelta,
    logDate: new Date(now).toISOString().replace('T', ' ').slice(0, 19),
  };
  arena.reports.unshift(report);
  arena.reports = arena.reports.slice(0, 50);
  gameState.guardArena = arena;
  return { ok: true, changed: true, arena, report, scoreDelta, won: Boolean(won), rewards: [] };
}

function performArena(account, request, config, grant, now = Date.now()) {
  const gameState = account.gameState || (account.gameState = {});
  const prior = gameState.guardArena;
  const arena = arenaState(account, config, now);
  const op = int(request.op);
  if (op === 0) {
    gameState.guardArena = arena;
    return { ok: true, changed: JSON.stringify(prior || null) !== JSON.stringify(arena), arena, action: 'info' };
  }
  if (op === 1) {
    if (arena.freeTimes <= 0) return { ok: false, reason: 'arena-refresh-exhausted', arena };
    arena.freeTimes -= 1;
    arena.nextFreeTime = Math.floor(now / 1000) + int(config.freeRefreshSeconds, 1800);
    const nonce = (Number(account.userId) * 997 + int(arena.score) * 13 + Math.floor(now / 1000)) % 100000;
    arena.opponents = defaultArenaOpponents(config, guardPower(account, config)).map((opponent, index) => ({
      ...opponent, opponentId: 920000 + nonce * 5 + index,
    }));
    gameState.guardArena = arena;
    return { ok: true, changed: true, arena, action: 'refresh' };
  }
  if (op === 2) return { ok: true, changed: false, arena, rankers: arenaRankers(arena), action: 'rank' };
  if (op === 4) return { ok: true, changed: false, arena, reports: arena.reports, action: 'records' };
  if (op !== 3) return { ok: false, reason: 'unsupported-arena-operation', arena };
  return beginArenaChallenge(account, request, config, now);
}

function deterministicTasks(config, count, seed = 1) {
  const tasks = [...config.tasks].sort((left, right) => int(left.Id) - int(right.Id));
  if (!tasks.length) return Array.from({ length: count }, (_, index) => ({
    id: index + 1, taskId: 0, finishTime: 0, state: 0, guardIds: '',
  }));
  const start = Math.abs(int(seed)) % tasks.length;
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1, taskId: int(tasks[(start + index) % tasks.length].Id),
    finishTime: 0, state: 0, guardIds: '',
  }));
}

function patrolState(account, config, now = Date.now()) {
  const gameState = account.gameState || {};
  const saved = gameState.guardPatrol;
  if (!saved) {
    return {
      day: dayKey(now), level: 1, totalCount: 0, freeCount: int(config.freeRefreshTimes, 3),
      refreshCount: 0, dayPatrolCount: 0, finishTime: 0,
      tasks: deterministicTasks(config, int(config.taskCount, 5), int(account.userId)),
    };
  }
  if (saved.day !== dayKey(now)) {
    return {
      ...saved,
      day: dayKey(now),
      level: Math.max(1, int(saved.level, 1)),
      totalCount: Math.max(0, int(saved.totalCount)),
      freeCount: int(config.freeRefreshTimes, 3),
      refreshCount: 0,
      dayPatrolCount: 0,
      tasks: deterministicTasks(config, int(config.taskCount, 5), int(account.userId) + Math.floor(now / 86400000)),
    };
  }
  return {
    ...saved,
    level: Math.max(1, int(saved.level, 1)),
    totalCount: Math.max(0, int(saved.totalCount)),
    freeCount: Math.max(0, int(saved.freeCount)),
    refreshCount: Math.max(0, int(saved.refreshCount)),
    dayPatrolCount: Math.max(0, int(saved.dayPatrolCount)),
    finishTime: Math.max(0, int(saved.finishTime)),
    tasks: Array.isArray(saved.tasks) ? saved.tasks.map((task) => ({ ...task })) : [],
  };
}

function patrolPayload(account, config, now = Date.now()) {
  const patrol = patrolState(account, config, now);
  return {
    finishTime: int(patrol.finishTime) * 1000,
    level: int(patrol.level, 1),
    totalCount: int(patrol.totalCount),
    freeCount: int(patrol.freeCount),
    totalInfo: {
      dayPatrolCount: int(patrol.dayPatrolCount),
      task: patrol.tasks.map((task) => ({
        id: int(task.id),
        taskId: int(task.taskId),
        finishTime: int(task.finishTime) * 1000,
        state: int(task.state),
        guardIds: String(task.guardIds || ''),
      })),
    },
  };
}

function guardSkillLevel(guard, skillRows) {
  const learned = String(guard.skills || '').split(',').map((value) => int(value)).filter((id) => id > 0);
  const rowById = new Map((skillRows || []).map((row) => [int(row.SkillId), row]));
  return learned.reduce((sum, id) => sum + Math.max(1, int(rowById.get(id) && rowById.get(id).TemplateId, 1)), 0);
}

function meetsPatrolMission(account, taskRow, guardIds, config) {
  const stored = Array.isArray(account.gameState && account.gameState.guardMasteryGuards)
    ? account.gameState.guardMasteryGuards : [];
  const resolved = Array.isArray(config.guardInfo) ? config.guardInfo : [];
  const infoById = new Map(resolved.map((guard) => [int(guard.guardId), guard]));
  const selected = guardIds.map((id) => stored.find((guard) => int(guard.guardId) === id)).filter(Boolean);
  if (selected.length !== guardIds.length || !selected.length) return false;

  const target = String(taskRow.TargetValue || '').split(',').map((value) => int(value));
  const required = Math.max(0, target[0] || 0);
  const mission = int(taskRow.MissionType);
  if (mission === 1) return selected.reduce((sum, guard) => sum + int(guard.guardStar), 0) >= required;
  if (mission === 2) return selected.reduce((sum, guard) => sum + int(guard.guardStage), 0) >= required;
  if (mission === 3) return selected.reduce((sum, guard) => sum + int(guard.talentLv), 0) >= required;
  if (mission === 5) return selected.reduce((sum, guard) => {
    const details = infoById.get(int(guard.guardId));
    return sum + Math.max(0, int(details && details.fighting, int(guard.fighting)));
  }, 0) >= required;
  if (mission === 6) return selected.reduce((sum, guard) => sum + guardSkillLevel(guard, config.skillRows), 0) >= required;
  if (mission === 4) {
    const propertyId = required;
    const minimum = Math.max(1, target[1] || 1);
    const templates = new Map((config.guardTemplates || []).map((row) => [int(row.TemplateId), row]));
    const matches = selected.filter((guard) => String((templates.get(int(guard.guardId)) || {}).ResiAttackProperty || '')
      .split(/[|,]/).some((value) => int(value) === propertyId)).length;
    return matches >= minimum;
  }
  return false;
}

function spendPatrolCurrency(account, cost, payType) {
  const gameState = account.gameState || (account.gameState = {});
  const field = int(payType) === 0 ? 'boundBalens' : 'balens';
  const alias = field === 'boundBalens' ? 'giftToken' : 'point';
  const amount = Math.max(0, int(cost));
  const balance = Math.max(0, int(gameState[field], int(gameState[alias])));
  if (balance < amount) return false;
  gameState[field] = balance - amount;
  if (gameState[alias] !== undefined) gameState[alias] = gameState[field];
  return true;
}

function updateBaseCamp(patrol, config, now) {
  const levels = [...(config.baseCampRows || [])].sort((left, right) => int(left.Level) - int(right.Level));
  const current = levels.find((row) => int(row.Level) === int(patrol.level));
  if (patrol.finishTime > 0) {
    if (patrol.finishTime <= Math.floor(now / 1000)) {
      patrol.level = Math.min(int(patrol.level) + 1, levels.at(-1) ? int(levels.at(-1).Level) : int(patrol.level));
      patrol.finishTime = 0;
      return true;
    }
    return false;
  }
  if (!current || patrol.level >= (levels.at(-1) ? int(levels.at(-1).Level) : int(patrol.level))) return false;
  if (patrol.totalCount < int(current.NeedFrequency)) return false;
  patrol.finishTime = Math.floor(now / 1000) + Math.max(1, int(current.NeedTime, 30)) * 60;
  return true;
}

function performPatrol(account, request, config, grant, now = Date.now()) {
  const gameState = account.gameState || (account.gameState = {});
  const prior = gameState.guardPatrol;
  const patrol = patrolState(account, config, now);
  const op = int(request.op);
  const task = patrol.tasks.find((entry) => int(entry.id) === int(request.id));
  const nowSeconds = Math.floor(now / 1000);

  if (op === 1) {
    let changed = JSON.stringify(prior || null) !== JSON.stringify(patrol);
    for (const entry of patrol.tasks) {
      if (int(entry.state) === 1 && int(entry.finishTime) <= nowSeconds) {
        entry.state = 2;
        changed = true;
      }
    }
    changed = updateBaseCamp(patrol, config, now) || changed;
    gameState.guardPatrol = patrol;
    return { ok: true, changed, patrol, action: 'info' };
  }

  if (op === 5) {
    if (patrol.freeCount > 0) patrol.freeCount -= 1;
    else if (!spendPatrolCurrency(account, config.refreshDiamondCost, request.payType)) {
      return { ok: false, reason: 'patrol-refresh-currency', patrol };
    }
    patrol.refreshCount += 1;
    const rerollable = patrol.tasks.filter((entry) => ![1, 2].includes(int(entry.state)));
    const assigned = deterministicTasks(config, rerollable.length,
      int(account.userId) + patrol.refreshCount * 37 + Math.floor(now / 86400000));
    let index = 0;
    patrol.tasks = patrol.tasks.map((entry) => [1, 2].includes(int(entry.state))
      ? entry
      : { ...assigned[index++], id: int(entry.id) });
    gameState.guardPatrol = patrol;
    return { ok: true, changed: true, patrol, action: 'refresh' };
  }

  if (!task) return { ok: false, reason: 'patrol-task-not-found', patrol };
  if (op === 2) {
    if (int(task.state) !== 0) return { ok: false, reason: 'patrol-task-unavailable', patrol };
    if (patrol.dayPatrolCount >= int(config.dayLimit, 10)) return { ok: false, reason: 'patrol-day-limit', patrol };
    const baseCamp = (config.baseCampRows || []).find((row) => int(row.Level) === int(patrol.level));
    const currentCount = patrol.tasks.filter((entry) => [1, 2].includes(int(entry.state))).length;
    if (currentCount >= Math.max(1, int(baseCamp && baseCamp.Quantity, 1))) {
      return { ok: false, reason: 'patrol-queue-full', patrol };
    }
    const guardIds = [...new Set(String(request.guardId || '').split(',')
      .map((value) => int(value)).filter((id) => id > 0))];
    const occupied = new Set(patrol.tasks.filter((entry) => [1, 2].includes(int(entry.state))
      && int(entry.id) !== int(task.id)).flatMap((entry) => String(entry.guardIds || '')
      .split(',').map((value) => int(value)).filter((id) => id > 0)));
    if (!guardIds.length || guardIds.some((id) => occupied.has(id))) {
      return { ok: false, reason: 'patrol-guard-in-use', patrol };
    }
    const taskRow = config.tasks.find((row) => int(row.Id) === int(task.taskId));
    if (!taskRow || !meetsPatrolMission(account, taskRow, guardIds, config)) {
      return { ok: false, reason: 'patrol-condition-not-met', patrol };
    }
    task.guardIds = guardIds.join(',');
    task.finishTime = nowSeconds + Math.max(1, int(taskRow.NeedTime, 600));
    task.state = 1;
    patrol.dayPatrolCount += 1;
    gameState.guardPatrol = patrol;
    return { ok: true, changed: true, patrol, action: 'start' };
  }

  if (op === 3) {
    if (int(task.state) === 1 && int(task.finishTime) <= nowSeconds) task.state = 2;
    if (int(task.state) !== 1) return { ok: false, reason: 'patrol-task-not-running', patrol };
    const remaining = Math.max(0, int(task.finishTime) - nowSeconds);
    const minutesPerStep = Math.max(1, int(String(config.boost || '5,2').split(',')[0], 5));
    const costPerStep = Math.max(0, int(String(config.boost || '5,2').split(',')[1], 2));
    const cost = Math.ceil(remaining / (minutesPerStep * 60)) * costPerStep;
    if (cost > 0 && !spendPatrolCurrency(account, cost, request.payType)) {
      return { ok: false, reason: 'patrol-speed-currency', patrol, cost };
    }
    task.finishTime = nowSeconds;
    task.state = 2;
    gameState.guardPatrol = patrol;
    return { ok: true, changed: true, patrol, action: 'speed', cost };
  }

  if (op === 4) {
    if (int(task.state) === 1 && int(task.finishTime) <= nowSeconds) task.state = 2;
    if (int(task.state) !== 2) return { ok: false, reason: 'patrol-task-not-finished', patrol };
    const row = config.tasks.find((candidate) => int(candidate.Id) === int(task.taskId));
    const reward = grant(account, parseGuardPatrolRewards(row && row.Reward));
    if (!reward.ok) return { ...reward, patrol };
    task.state = 3;
    task.guardIds = '';
    patrol.totalCount += 1;
    updateBaseCamp(patrol, config, now);
    gameState.guardPatrol = patrol;
    return { ok: true, changed: true, patrol, rewards: reward.rewards || [], action: 'claim' };
  }
  return { ok: false, reason: 'unsupported-patrol-operation', patrol };
}

module.exports = {
  ARENA_TOKEN_ID,
  EXPEDITION_ORDER_ID,
  arenaChallengeScoreDelta,
  arenaInfo,
  arenaRankers,
  arenaState,
  beginArenaChallenge,
  completeExpeditionBattle,
  dayKey,
  expeditionPayload,
  performArena,
  performExpedition,
  performPatrol,
  patrolPayload,
  settleArenaChallenge,
  finishArenaChallengeLoading,
  recoverExpiredArenaChallenge,
  refundArenaChallenge,
  setArenaChallengeBattleId,
  useArenaChallengeOrder,
  useExpeditionOrder,
};
