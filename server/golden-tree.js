'use strict';

// Golden Tree local realm implementation. Reward weights are configurable
// relative test weights, not claimed to be official release probabilities.
const GOLDEN_TREE_ID = 'astelye-golden-tree';
const GOLDEN_WAND_ID = 208022;
const BALEN_COSTS = Object.freeze({ 1: 30, 2: 300, 3: 1500 });
const DRAW_COUNTS = Object.freeze({ 1: 1, 2: 10, 3: 50 });

const FASHION_SETS = Object.freeze([
  { name: 'Chuva Nebulosa (Moda B)', weight: 32, ids: [1098039, 1108039, 1118039, 1128039] },
  { name: 'Ordem Sombria (Moda B)', weight: 32, ids: [1098068, 1108068, 1118068, 1128068] },
  { name: 'Traje Espacial (Moda B)', weight: 32, ids: [1098070, 1108070, 1118070, 1128070] },
  { name: 'Gelo Nobre (Moda B)', weight: 32, ids: [1098071, 1108071, 1118071, 1128071] },
  { name: 'Sonhos da Primavera (Moda B)', weight: 32, ids: [1098108, 1108108, 1118108, 1128108] },
  { name: 'Canção de Guerra Exótica (Moda B)', weight: 32, ids: [1098119, 1108119, 1118119, 1128119] },
]);
const TOP_FASHION_SETS = Object.freeze([
  { name: 'Asas de Fadinha (Moda S)', weight: 1, ids: [1098105, 1108105, 1118105, 1128105] },
  { name: 'Romance Lunisolar (Moda S)', weight: 1, ids: [1098031, 1108031, 1118031, 1128031] },
  { name: 'Pirata Fantasma (Moda S)', weight: 1, ids: [1098124, 1108124, 1118124, 1128124] },
]);

// Each entry is one draw outcome. A fashion reward is always the full four-piece
// kit; the reward pool never substitutes a random-fashion bag or chest.
const REWARD_POOL = Object.freeze([
  ...FASHION_SETS.map((set) => ({ key: set.name, weight: set.weight, rewards: set.ids.map((itemId) => ({ itemId, count: 1 })) })),
  { key: 'Rosas', weight: 30, rewards: [{ itemId: 2170003, count: 99 }] },
  { key: 'Núcleo da Moda', weight: 30, rewards: [{ itemId: 208020, count: 1 }] },
  { key: 'Chicote de Treino de Montaria', weight: 30, rewards: [{ itemId: 208017, count: 10 }] },
  { key: 'Saco de Ouro', weight: 25, rewards: [{ itemId: 2030102, count: 1 }] },
  { key: 'Pacto de Silfo', weight: 8, rewards: [{ itemId: 2125042, count: 1 }] },
  { key: 'Cristal Potencial', weight: 8, rewards: [{ itemId: 208067, count: 1 }] },
  { key: 'Santo Graal', weight: 8, rewards: [{ itemId: 208055, count: 1 }] },
  { key: 'Conversão de Silfo', weight: 5, rewards: [{ itemId: 208059, count: 1 }] },
  { key: 'Equipamento de Silfo S', weight: 5, rewards: [{ itemId: 2131043, count: 1 }] },
  { key: 'Chave de Domínio', weight: 5, rewards: [{ itemId: 208079, count: 1 }] },
  { key: 'Pedra da Lua', weight: 5, rewards: [{ itemId: 2125124, count: 1 }] },
  { key: 'Moda S', weight: 1, rewards: TOP_FASHION_SETS[0].ids.map((itemId) => ({ itemId, count: 1 })) },
  { key: 'Moda S', weight: 1, rewards: TOP_FASHION_SETS[1].ids.map((itemId) => ({ itemId, count: 1 })) },
  { key: 'Moda S', weight: 1, rewards: TOP_FASHION_SETS[2].ids.map((itemId) => ({ itemId, count: 1 })) },
  { key: 'Baú Desfile Neo', weight: 1, rewards: [{ itemId: 2131168, count: 1 }] },
]);

const COUNT_MILESTONES = Object.freeze([
  { param: 10, rewards: [{ itemId: 208020, count: 1 }] },
  { param: 50, rewards: [{ itemId: 208017, count: 10 }] },
  { param: 100, rewards: [{ itemId: 208055, count: 1 }] },
  { param: 300, rewards: [{ itemId: 2125042, count: 1 }] },
  { param: 500, rewards: [{ itemId: 2131043, count: 1 }] },
]);
const FLOOR_MILESTONES = Object.freeze([
  { param: 5, rewards: [{ itemId: 208020, count: 1 }] },
  { param: 10, rewards: [{ itemId: 208017, count: 10 }] },
  { param: 20, rewards: [{ itemId: 208055, count: 1 }] },
  { param: 30, rewards: [{ itemId: 208059, count: 1 }] },
  { param: 50, rewards: [{ itemId: 2131043, count: 1 }] },
]);

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}
function normalizeGoldenTreeState(state = {}) {
  const saved = state.goldenTree && typeof state.goldenTree === 'object' ? state.goldenTree : {};
  return {
    count: Math.max(0, int(saved.count)),
    floor: Math.max(0, int(saved.floor)),
    pending: saved.pending && typeof saved.pending === 'object' ? saved.pending : null,
    claimedCount: Array.isArray(saved.claimedCount) ? saved.claimedCount.map(Number).filter(Number.isFinite) : [],
    claimedFloor: Array.isArray(saved.claimedFloor) ? saved.claimedFloor.map(Number).filter(Number.isFinite) : [],
    history: Array.isArray(saved.history) ? saved.history.slice(-100) : [],
  };
}
function weightedPick(entries, random = Math.random) {
  const valid = entries.filter((entry) => Number(entry.weight) > 0);
  const total = valid.reduce((sum, entry) => sum + Number(entry.weight), 0);
  if (!valid.length || total <= 0) return null;
  let roll = Math.max(0, Math.min(0.999999999999, Number(random()) || 0)) * total;
  for (const entry of valid) {
    roll -= Number(entry.weight);
    if (roll < 0) return entry;
  }
  return valid[valid.length - 1];
}
function selectRewards(count, random = Math.random) {
  const rewards = [];
  const labels = [];
  for (let index = 0; index < count; index += 1) {
    const selected = weightedPick(REWARD_POOL, random);
    if (!selected) throw new Error('Golden Tree reward pool is empty.');
    rewards.push(...selected.rewards.map((reward) => ({ ...reward, isBind: true })));
    labels.push(selected.key);
  }
  return { rewards, labels };
}
function bottleItem(reward, special = false, weight = 1) {
  return {
    tempId: Number(reward.itemId),
    count: Number(reward.count) || 1,
    isShow: true,
    isNewItems: false,
    rate: Math.max(1, Math.round(weight)),
    isSpecial: Boolean(special),
    clientRate: Math.max(1, Math.round(weight)),
  };
}
function milestonePayload(rows) {
  return rows.map((row) => ({
    param: row.param,
    item: row.rewards.map((reward) => bottleItem(reward)),
  }));
}
function goldenTreeDropList(now = Date.now(), state = {}) {
  const normalized = normalizeGoldenTreeState(state);
  const displayed = [];
  for (const entry of REWARD_POOL) {
    for (const reward of entry.rewards) displayed.push(bottleItem(
      reward, entry.weight <= 1, entry.weight,
    ));
  }
  return {
    dropItem: displayed,
    score: milestonePayload(COUNT_MILESTONES),
    storey: milestonePayload(FLOOR_MILESTONES),
    open: true,
    startTime: Math.floor(now / 1000) - 60,
    endTime: Math.floor(now / 1000) + 365 * 24 * 60 * 60,
    activeUuid: GOLDEN_TREE_ID,
    atMostCount: 500,
    normalized,
  };
}
function goldenTreeScorePayload(state = {}, alterBottle = false) {
  const normalized = normalizeGoldenTreeState(state);
  return {
    personRecord: normalized.claimedCount.join(','),
    count: normalized.count,
    openView: false,
    alterBottle: Boolean(alterBottle),
    serverRecord: normalized.claimedFloor.join(','),
    curCount: normalized.count,
  };
}
function consumeWands(inventory, amount) {
  const rows = Array.isArray(inventory) ? inventory.map((item) => ({ ...item })) : [];
  const available = rows.filter((item) => Number(item.templateId) === GOLDEN_WAND_ID
    && Number(item.bagType ?? 1) === 1 && Number(item.objectId) === 0)
    .reduce((sum, item) => sum + Math.max(0, int(item.count)), 0);
  if (available < amount) return { ok: false, reason: 'not-enough-golden-wands' };
  let remaining = amount;
  for (const item of rows) {
    if (remaining <= 0) break;
    if (Number(item.templateId) !== GOLDEN_WAND_ID || Number(item.bagType ?? 1) !== 1
      || Number(item.objectId) !== 0) continue;
    const used = Math.min(remaining, Math.max(0, int(item.count)));
    item.count = int(item.count) - used;
    remaining -= used;
  }
  return { ok: true, inventory: rows.filter((item) => int(item.count) > 0) };
}
function prepareDraw(account, request, random = Math.random) {
  const state = account.gameState || {};
  const tree = normalizeGoldenTreeState(state);
  const drawType = int(request.alterType);
  const count = DRAW_COUNTS[drawType];
  if (!count) return { ok: false, reason: 'invalid-draw-count' };
  if (tree.count + count > 500) return { ok: false, reason: 'golden-tree-draw-limit-reached' };
  if (tree.pending && !tree.pending.claimed) return { ok: false, reason: 'pending-draw-not-finalized' };
  const useWands = int(request.stickFirst) === 0;
  let nextState = { ...state };
  if (useWands) {
    const consumed = consumeWands(state.inventory, count);
    if (!consumed.ok) return consumed;
    nextState.inventory = consumed.inventory;
  } else {
    const cost = BALEN_COSTS[drawType];
    const balance = Math.max(0, int(state.balens ?? state.point));
    if (balance < cost) return { ok: false, reason: 'not-enough-balens' };
    nextState.balens = balance - cost;
    if (Object.prototype.hasOwnProperty.call(state, 'point')) nextState.point = Math.max(0, int(state.point) - cost);
  }
  const selected = selectRewards(count, random);
  const nextTree = {
    ...tree,
    count: tree.count + count,
    floor: Math.max(tree.floor, Math.floor((tree.count + count) / 10)),
    pending: {
      id: (int(tree.pending && tree.pending.id) || 0) + 1,
      count,
      rewards: selected.rewards,
      labels: selected.labels,
      claimed: false,
    },
  };
  nextState.goldenTree = nextTree;
  return { ok: true, state: nextState, count, rewards: selected.rewards, pending: nextTree.pending };
}
function claimPendingDraw(account) {
  const state = account.gameState || {};
  const tree = normalizeGoldenTreeState(state);
  if (!tree.pending) return { ok: false, reason: 'no-pending-draw' };
  if (tree.pending.claimed) return { ok: true, state, rewards: [], alreadyClaimed: true };
  const nextTree = {
    ...tree,
    pending: { ...tree.pending, claimed: true },
    history: [...tree.history, { count: tree.pending.count, labels: tree.pending.labels, at: Date.now() }].slice(-100),
  };
  return {
    ok: true,
    state: { ...state, goldenTree: nextTree },
    rewards: tree.pending.rewards.map((reward) => ({ ...reward })),
    alreadyClaimed: false,
  };
}
function claimMilestone(account, request) {
  const state = account.gameState || {};
  const tree = normalizeGoldenTreeState(state);
  const floor = int(request.opType) === 6 || (int(request.opType) === 5 && int(request.processType) === 1);
  const table = floor ? FLOOR_MILESTONES : COUNT_MILESTONES;
  const claimedKey = floor ? 'claimedFloor' : 'claimedCount';
  const param = int(request.alterType);
  const milestone = table.find((entry) => entry.param === param);
  if (!milestone) return { ok: false, reason: 'unknown-milestone' };
  if ((floor ? tree.floor : tree.count) < param) return { ok: false, reason: 'milestone-not-reached' };
  if (tree[claimedKey].includes(param)) return { ok: false, reason: 'milestone-already-claimed' };
  const nextTree = { ...tree, [claimedKey]: [...tree[claimedKey], param] };
  return { ok: true, state: { ...state, goldenTree: nextTree }, rewards: milestone.rewards.map((reward) => ({ ...reward })) };
}
module.exports = {
  BALEN_COSTS, COUNT_MILESTONES, DRAW_COUNTS, FLOOR_MILESTONES, GOLDEN_TREE_ID,
  claimMilestone, claimPendingDraw, goldenTreeDropList, goldenTreeScorePayload,
  normalizeGoldenTreeState, prepareDraw,
};
