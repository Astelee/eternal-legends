'use strict';

const INGREDIENTS = Object.freeze([2126781, 2126782, 2126783, 2126784, 2126785, 2126786]);
const MOLD_IDS = Object.freeze([2126784, 2126785, 2126786]);
const FLAVOR_IDS = Object.freeze([2126781, 2126782, 2126783]);
const PROCESS_REWARDS = Object.freeze([
  { process: 1, templateId: 2126781, templateCount: 1 },
  { process: 3, templateId: 2126783, templateCount: 1 },
  { process: 5, templateId: 2126783, templateCount: 1 },
  { process: 7, templateId: 2126782, templateCount: 1 },
  { process: 9, templateId: 2124045, templateCount: 1 },
]);

// The recipe board is the Cartesian product of three molds and three cooking
// ingredients. Four pairings are visible in supplied screenshots; the item
// icons/names confirm their IDs. Release food IDs 2126772-2126780 fill the
// board row-major, so enumerate all nine combinations instead of hand-wiring
// only the visible subset.
const RECIPE_ROWS = Object.freeze(MOLD_IDS.flatMap((moldId, moldIndex) => (
  FLAVOR_IDS.map((ingredientId, ingredientIndex) => {
    const id = moldIndex * FLAVOR_IDS.length + ingredientIndex + 1;
    return Object.freeze({
      id,
      ingredientsATempId: moldId,
      ingredientsACount: 1,
      ingredientsBTempId: ingredientId,
      ingredientsBCount: 1,
      templateId: 2126771 + id,
      templateCount: 1,
    });
  })
)));

const TASK_ROWS = Object.freeze([
  // Screenshots show these task families. The event template has no local
  // release table, so reward amounts are modest event-ingredient defaults.
  [1, 1, 1, 2126781], [2, 2, 200, 2126781],
  [3, 3, 1, 2126782], [4, 3, 2, 2126783],
  [5, 4, 1, 2126781], [6, 4, 2, 2126782],
  [7, 5, 1, 2126782], [8, 5, 2, 2126783],
  [9, 6, 50, 2126783], [10, 6, 100, 2126782],
].map(([id, taskType, target, templateId]) => Object.freeze({
  id, taskType, target, templateId, templateCount: 1,
})));

function normalizedState(account, cycleKey = '') {
  const gameState = account && account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const old = gameState.arcaneFeast && typeof gameState.arcaneFeast === 'object'
    ? gameState.arcaneFeast : {};
  const state = String(old.cycleKey || '') === String(cycleKey)
    ? { ...old }
    : { cycleKey: String(cycleKey), recipeIds: [], receiveProcess: 0, tasks: {}, taskProgress: {} };
  // The client stores recipeList entries as food template IDs and compares
  // those directly with each recipe's templateId. Migrate the older local
  // 1-9 recipe indexes in place so already-discovered recipes stay visible.
  state.recipeIds = [...new Set((Array.isArray(state.recipeIds) ? state.recipeIds : [])
    .map(Number)
    .map((id) => RECIPE_ROWS.find((recipe) => recipe.templateId === id
      || recipe.id === id)?.templateId || 0)
    .filter((id) => id > 0))];
  state.receiveProcess = Math.max(0, Math.floor(Number(state.receiveProcess) || 0));
  state.tasks = state.tasks && typeof state.tasks === 'object' ? state.tasks : {};
  state.taskProgress = state.taskProgress && typeof state.taskProgress === 'object' ? state.taskProgress : {};
  account.gameState = { ...gameState, arcaneFeast: state };
  return state;
}

function recipeByInputs(itemAId, itemBId) {
  const a = Math.floor(Number(itemAId) || 0);
  const b = Math.floor(Number(itemBId) || 0);
  return RECIPE_ROWS.find((row) => row.ingredientsATempId === a && row.ingredientsBTempId === b) || null;
}

function recipeTemplateRows() {
  return RECIPE_ROWS.map((row) => ({
    id: row.id,
    templateId: row.templateId,
    templateCount: row.templateCount,
    recipe: `${row.ingredientsATempId},${row.ingredientsACount}|${row.ingredientsBTempId},${row.ingredientsBCount}`,
  }));
}

function taskTemplateRows() {
  return TASK_ROWS.map((row) => ({
    id: row.id, templateId: row.templateId, templateCount: row.templateCount,
    taskType: row.taskType, target: row.target,
  }));
}

function taskProgressRows(state) {
  return TASK_ROWS.map((task) => {
    const process = Math.min(task.target, Math.max(0, Math.floor(Number(state.taskProgress[task.id]) || 0)));
    const claimed = Boolean(state.tasks[task.id]);
    return { taskId: task.id, process, state: claimed ? 2 : process >= task.target ? 1 : 0 };
  });
}

// The client derives the 0/9 chest track from playerInfo.recipeList.length.
// The event also treats completed quests as progress, so encode each completed
// task as a non-recipe sentinel in that list. The client only matches actual
// recipe IDs when marking recipe cards collected, so these extra IDs affect
// the chest counter without falsely marking a recipe as discovered.
function progressRecipeList(state) {
  const recipes = [...new Set((Array.isArray(state && state.recipeIds) ? state.recipeIds : [])
    .map(Number).filter((id) => RECIPE_ROWS.some((recipe) => recipe.templateId === id)))];
  const completedTasks = TASK_ROWS.filter((task) =>
    Math.max(0, Math.floor(Number(state && state.taskProgress && state.taskProgress[task.id]) || 0))
      >= task.target,
  ).map((task) => 1000 + task.id);
  return [...recipes, ...completedTasks].slice(0, 9);
}

function progressCount(state) {
  return progressRecipeList(state).length;
}

function addTaskProgress(state, taskId, amount = 1) {
  const task = TASK_ROWS.find((row) => row.id === Math.floor(Number(taskId) || 0));
  const delta = Math.max(0, Math.floor(Number(amount) || 0));
  if (!task || !delta || state.tasks[task.id]) return false;
  state.taskProgress[task.id] = Math.min(task.target,
    Math.max(0, Math.floor(Number(state.taskProgress[task.id]) || 0)) + delta);
  return true;
}

function exchangePayload(row) {
  return {
    exchangeId: String(row.exchange_id || ''),
    itemAId: Number(row.item_a_id) || 0,
    itemBId: Number(row.item_b_id) || 0,
    state: Number(row.state) || 0,
    shipperId: Number(row.shipper_id) || 0,
    shipperName: String(row.shipper_name || ''),
  };
}

module.exports = {
  FLAVOR_IDS,
  INGREDIENTS,
  MOLD_IDS,
  PROCESS_REWARDS,
  RECIPE_ROWS,
  TASK_ROWS,
  addTaskProgress,
  exchangePayload,
  normalizedState,
  progressCount,
  progressRecipeList,
  recipeByInputs,
  recipeTemplateRows,
  taskProgressRows,
  taskTemplateRows,
};
