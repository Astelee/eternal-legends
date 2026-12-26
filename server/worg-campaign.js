'use strict';

// Worg Lair's public campaign ID, local map ID, and node IDs come from the
// shipped release tables. Run state is separate from tutorial campaign-node
// history because campaign encounters respawn on each entry.
const WORG_CAMPAIGN_ID = 1001;
const WORG_MAP_ID = 1021;
const WORG_ENTRY_MIN_GRADE = 5;
const WORG_ENTRY_STAMINA_COST = 20;
const WORG_ENTRY_NODE_ID = 102101;
const WORG_MOB_NODE_IDS = [102102, 102103, 102105, 102106];
const WORG_CHEST_NODE_IDS = [102104];
const WORG_BOSS_NODE_ID = 102109;

function worgCampaignState(gameState = {}) {
  const state = gameState && typeof gameState === 'object' ? gameState : {};
  const stored = state.worgLair && typeof state.worgLair === 'object' ? state.worgLair : {};
  const activeRun = stored.activeRun && typeof stored.activeRun === 'object'
    ? stored.activeRun
    : null;
  return {
    attempts: Math.max(0, Math.floor(Number(stored.attempts) || 0)),
    firstClear: Boolean(stored.firstClear),
    bossDefeated: Boolean(stored.bossDefeated),
    activeRun: activeRun ? {
      runId: String(activeRun.runId || ''),
      attempt: Math.max(1, Math.floor(Number(activeRun.attempt) || 1)),
      status: String(activeRun.status || 'active'),
      clearedNodeIds: [...new Set((Array.isArray(activeRun.clearedNodeIds)
        ? activeRun.clearedNodeIds : []).map(Number).filter(Number.isInteger))],
      chestClaimed: Boolean(activeRun.chestClaimed),
      pendingChestGold: Math.max(0, Math.floor(Number(activeRun.pendingChestGold) || 0)),
      enteredAt: Math.max(0, Number(activeRun.enteredAt) || 0),
    } : null,
  };
}

function startWorgRun(gameState, { grade, stamina, runId, now = Date.now() } = {}) {
  const current = worgCampaignState(gameState);
  if (Number(grade) < WORG_ENTRY_MIN_GRADE) {
    return { ok: false, reason: 'level-too-low', state: current };
  }
  // Campaign encounters are attempts, not saved checkpoints. Every entry
  // begins at the entrance with its nodes restored, including after refresh.
  const available = Math.max(0, Math.floor(Number(stamina) || 0));
  if (available < WORG_ENTRY_STAMINA_COST) {
    return { ok: false, reason: 'not-enough-stamina', state: current };
  }
  const attempt = current.attempts + 1;
  return {
    ok: true,
    resumed: false,
    staminaAfter: available - WORG_ENTRY_STAMINA_COST,
    state: {
      ...current,
      attempts: attempt,
      activeRun: {
        runId: String(runId || `worg-${attempt}-${now}`),
        attempt,
        status: 'active',
        clearedNodeIds: [],
        chestClaimed: false,
        pendingChestGold: 0,
        enteredAt: Math.max(0, Number(now) || 0),
      },
    },
  };
}

function abandonWorgRun(gameState) {
  const current = worgCampaignState(gameState);
  if (!current.activeRun || current.activeRun.status !== 'active') return current;
  return {
    ...current,
    activeRun: { ...current.activeRun, status: 'abandoned' },
  };
}

function worgVisibleNodeIds(gameState) {
  const state = worgCampaignState(gameState);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return [];
  const cleared = new Set(run.clearedNodeIds);
  const visible = [
    WORG_ENTRY_NODE_ID,
    ...WORG_MOB_NODE_IDS.filter((id) => !cleared.has(id)),
    ...WORG_CHEST_NODE_IDS.filter(() => !run.chestClaimed),
  ];
  const allMobsCleared = WORG_MOB_NODE_IDS.every((id) => cleared.has(id));
  // Once the first clear unlocks Wulfgar, the boss returns on every fresh
  // attempt. `bossDefeated` is account history; the cleared-node list is the
  // per-run state that decides whether this run's Wulfgar is still available.
  if (state.firstClear && allMobsCleared && !cleared.has(WORG_BOSS_NODE_ID)) {
    visible.push(WORG_BOSS_NODE_ID);
  }
  return visible;
}

function prepareWorgChest(gameState, nodeId, rewardGold) {
  const state = worgCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!WORG_CHEST_NODE_IDS.includes(id)) return { ok: false, reason: 'unknown-chest', state };
  if (run.chestClaimed) return { ok: false, reason: 'chest-already-claimed', state };
  if (!worgVisibleNodeIds(gameState).includes(id)) return { ok: false, reason: 'chest-unavailable', state };
  const pendingChestGold = run.pendingChestGold || Math.max(0, Math.floor(Number(rewardGold) || 0));
  if (pendingChestGold <= 0) return { ok: false, reason: 'invalid-chest-reward', state };
  return {
    ok: true,
    rewardGold: pendingChestGold,
    state: {
      ...state,
      activeRun: { ...run, pendingChestGold },
    },
  };
}

function claimWorgChest(gameState, nodeId) {
  const state = worgCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (!WORG_CHEST_NODE_IDS.includes(id)) return { ok: false, reason: 'unknown-chest', state };
  if (run.chestClaimed) return { ok: false, reason: 'chest-already-claimed', state };
  if (run.pendingChestGold <= 0) return { ok: false, reason: 'chest-not-opened', state };
  return {
    ok: true,
    rewardGold: run.pendingChestGold,
    state: {
      ...state,
      activeRun: { ...run, chestClaimed: true, pendingChestGold: 0 },
    },
  };
}

function nextWorgTargetNodeId(gameState) {
  const state = worgCampaignState(gameState);
  const run = state.activeRun;
  if (!run || run.status !== 'active') return null;
  const cleared = new Set(run.clearedNodeIds);
  const nextMob = WORG_MOB_NODE_IDS.find((id) => !cleared.has(id));
  if (nextMob) return nextMob;
  return state.firstClear && !cleared.has(WORG_BOSS_NODE_ID) ? WORG_BOSS_NODE_ID : null;
}

function completeWorgNode(gameState, nodeId) {
  const state = worgCampaignState(gameState);
  const run = state.activeRun;
  const id = Number(nodeId);
  if (!run || run.status !== 'active') return { ok: false, reason: 'no-active-run', state };
  if (WORG_MOB_NODE_IDS.includes(id)) {
    if (run.clearedNodeIds.includes(id)) {
      return { ok: false, reason: 'node-already-cleared', state };
    }
    const clearedNodeIds = [...new Set([...run.clearedNodeIds, id])];
    const allMobsCleared = WORG_MOB_NODE_IDS.every((mobId) => clearedNodeIds.includes(mobId));
    const firstRunFinished = allMobsCleared && !state.firstClear;
    const bossUnlocked = allMobsCleared && state.firstClear;
    return {
      ok: true,
      kind: 'mob',
      firstRunFinished,
      bossUnlocked,
      runFinished: firstRunFinished,
      state: {
        ...state,
        firstClear: state.firstClear || firstRunFinished,
        activeRun: {
          ...run,
          clearedNodeIds,
          status: firstRunFinished ? 'first-clear' : 'active',
        },
      },
    };
  }
  if (id === WORG_BOSS_NODE_ID) {
    const allMobsCleared = WORG_MOB_NODE_IDS.every((mobId) => run.clearedNodeIds.includes(mobId));
    if (!state.firstClear || !allMobsCleared || run.clearedNodeIds.includes(id)) {
      return { ok: false, reason: 'boss-locked', state };
    }
    return {
      ok: true,
      kind: 'boss',
      firstRunFinished: false,
      bossUnlocked: false,
      runFinished: true,
      state: {
        ...state,
        bossDefeated: true,
        activeRun: { ...run, clearedNodeIds: [...run.clearedNodeIds, id], status: 'boss-defeated' },
      },
    };
  }
  return { ok: false, reason: 'unknown-node', state };
}

function canFightWorgNode(gameState, nodeId) {
  return worgVisibleNodeIds(gameState).includes(Number(nodeId))
    && (WORG_MOB_NODE_IDS.includes(Number(nodeId)) || Number(nodeId) === WORG_BOSS_NODE_ID);
}

module.exports = {
  WORG_CAMPAIGN_ID,
  WORG_MAP_ID,
  WORG_ENTRY_MIN_GRADE,
  WORG_ENTRY_STAMINA_COST,
  WORG_ENTRY_NODE_ID,
  WORG_MOB_NODE_IDS,
  WORG_CHEST_NODE_IDS,
  WORG_BOSS_NODE_ID,
  worgCampaignState,
  startWorgRun,
  abandonWorgRun,
  worgVisibleNodeIds,
  nextWorgTargetNodeId,
  completeWorgNode,
  prepareWorgChest,
  claimWorgChest,
  canFightWorgNode,
};
