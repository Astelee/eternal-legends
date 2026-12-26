'use strict';

const MAX_BOATS = 5;
const NAVIGATION_PORTS = [1, 2, 3];
const MAX_INT = 0x7fffffff;
const SHOP_BUY_STATE_VERSION = 2;

const OP = Object.freeze({
  BOAT_ACTIVATE: 0,
  BOAT_IDLE: 1,
  BOAT_STOPPING: 2,
  BOAT_UPGRADE: 3,
  BOAT_UPGRADE_INVITE_SPEEDUP: 4,
  BOAT_UPGRADE_ASSIST_SPEEDUP: 5,
  BOAT_UPGRADE_SPEEDUP: 6,
  BOAT_UPGRADE_FINISHED: 7,
  STREANTH_BUY: 8,
  PORT_REFRESH_TASK: 9,
  PORT_ABORT_TASK: 10,
  PORT_ACCEPT_TASK: 11,
  PORT_NEW_TASK: 12,
  SHOP_MAIN: 13,
  SHOP_BUY_DATA: 14,
  SHOP_REFRESH: 15,
  FISHING_START: 16,
  FISHING_STOP: 17,
  FISHING_REWARD: 18,
  PORT_UPGRADE: 19,
  PAY_BUSINESS: 20,
  ADD_CURRENCY: 21,
  PAY_SHOPBUY_NUM: 22,
});

function integer(value, fallback = 0, max = MAX_INT) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(max, Math.floor(number))) : fallback;
}

function readConfig(config, key, fallback = 0) {
  const value = config && typeof config.get === 'function' ? config.get(key) : undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function dateKey(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function dateTimeText(value) {
  if (!value) return '';
  const date = new Date(value);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function byId(rows) {
  return new Map((rows || []).map((row) => [Number(row.TemplateId ?? row.ShopId ?? row.Id), row]));
}

function weightedPick(rows, random = Math.random) {
  const entries = (rows || []).filter((row) => Number(row.Random) > 0);
  const total = entries.reduce((sum, row) => sum + Number(row.Random), 0);
  if (!entries.length || total <= 0) return null;
  let choice = random() * total;
  for (const row of entries) {
    choice -= Number(row.Random);
    if (choice < 0) return row;
  }
  return entries[entries.length - 1];
}

function chooseShop(shopRows, count = 6, random = Math.random) {
  const remaining = [...(shopRows || [])];
  const selected = [];
  while (remaining.length && selected.length < count) {
    const picked = weightedPick(remaining, random);
    if (!picked) break;
    selected.push(picked);
    remaining.splice(remaining.indexOf(picked), 1);
  }
  while (selected.length < count && shopRows && shopRows.length) {
    selected.push(shopRows[Math.floor(random() * shopRows.length)]);
  }
  // The client treats `buy: true` as the purchased stamp. Fresh offers must
  // start false so they remain selectable in NavigationShopGoodsItem.
  return selected.map((row, index) => ({ index: index + 1, shopId: integer(row.ShopId), buy: false }));
}

function chooseTasks(taskRows, portId, count = 4, random = Math.random) {
  const rows = (taskRows || []).filter((row) => Number(row.RefreshPort) === portId);
  const selected = [];
  while (rows.length && selected.length < count) {
    const index = Math.floor(random() * rows.length);
    const [row] = rows.splice(index, 1);
    selected.push({ taskId: integer(row.TemplateId), taskNum: 1, selectedTask: false });
  }
  return selected;
}

function normalizePort(port, portId, index, taskRows, random) {
  const value = port && typeof port === 'object' ? port : {};
  const tasks = Array.isArray(value.tasks) ? value.tasks : [];
  const normalizedTasks = tasks.map((task) => ({
    taskId: integer(task && task.taskId),
    taskNum: Math.max(1, integer(task && task.taskNum, 1, 100)),
    selectedTask: Boolean(task && task.selectedTask),
  })).filter((task) => task.taskId);
  return {
    portId: String(portId),
    index,
    grades: Math.max(1, integer(value.grades, 2, 10)),
    taskCd: integer(value.taskCd, 0, 8.64e15),
    shippingBoatId: String(value.shippingBoatId || ''),
    tasks: normalizedTasks.length ? normalizedTasks : chooseTasks(taskRows, portId, 4, random),
    payBusinessNum: integer(value.payBusinessNum),
    shipment: Array.isArray(value.shipment) ? value.shipment.map((entry) => ({
      taskId: integer(entry && entry.taskId),
      taskNum: Math.max(1, integer(entry && entry.taskNum, 1, 100)),
    })).filter((entry) => entry.taskId) : [],
  };
}

function settleExpiredBoatUpgrades(state, now, boatUpgradeRows) {
  const upgrades = byId(boatUpgradeRows);
  let changed = false;
  for (const boat of state.boats) {
    if (Number(boat.state) !== 3 || !Number(boat.upgradeCd) || Number(boat.upgradeCd) > now) continue;
    boat.grades = Math.min(9, Number(boat.grades) + 1);
    boat.state = 0;
    boat.upgradeCd = 0;
    changed = true;
  }
  return changed;
}

function portTaskTemplate(port, taskRows) {
  const tasks = byId(taskRows);
  return (port.shipment || []).map((entry) => ({
    entry,
    task: tasks.get(Number(entry.taskId)),
  })).filter(({ task }) => task);
}

function settleExpiredPorts(state, now, taskRows, random) {
  const templateMap = byId(taskRows);
  let changed = false;
  for (const port of state.ports) {
    if (!port.shippingBoatId || !port.taskCd || port.taskCd > now) continue;
    const currency = portTaskTemplate(port, taskRows).reduce((sum, { entry, task }) =>
      sum + integer(task.ObtainedCurrency) * integer(entry.taskNum, 1, 100), 0);
    state.currency = Math.min(MAX_INT, state.currency + currency);
    port.payBusinessNum += 1;
    const boat = state.boats.find((entry) => entry.boatId === port.shippingBoatId);
    if (boat) boat.state = 0;
    port.shippingBoatId = '';
    port.taskCd = 0;
    port.shipment = [];
    port.tasks = chooseTasks([...templateMap.values()], Number(port.portId), 4, random);
    changed = true;
  }
  return changed;
}

function ensureNavigationState(account, {
  config = null,
  taskRows = [],
  shopRows = [],
  boatUpgradeRows = [],
  now = Date.now(),
  random = Math.random,
} = {}) {
  if (!account) return { state: null, changed: false };
  const gameState = account.gameState && typeof account.gameState === 'object' ? account.gameState : {};
  const current = gameState.navigation && typeof gameState.navigation === 'object'
    ? gameState.navigation : {};
  const currentDate = dateKey(now);
  const daily = String(current.dateKey || '') !== currentDate;
  const state = {
    strength: Math.min(readConfig(config, 'navigation_strength_default', 100),
      integer(current.strength, readConfig(config, 'navigation_strength_default', 100))),
    currency: integer(current.currency),
    dayBuyShopNum: daily ? 0 : integer(current.dayBuyShopNum),
    dayPayShopBuyNum: daily ? 0 : integer(current.dayPayShopBuyNum),
    dayBuyStrengthNum: daily ? 0 : integer(current.dayBuyStrengthNum),
    shopRefreshCD: integer(current.shopRefreshCD, 0, 8.64e15),
    shopBuyStateVersion: SHOP_BUY_STATE_VERSION,
    inviteNum: daily ? 0 : integer(current.inviteNum),
    assistNum: daily ? 0 : integer(current.assistNum),
    fishingStartTime: String(current.fishingStartTime || ''),
    fishRewardCountToday: daily ? 0 : integer(current.fishRewardCountToday),
    dateKey: currentDate,
    boats: (Array.isArray(current.boats) ? current.boats : []).map((boat) => ({
      boatId: String(boat && boat.boatId || ''),
      grades: Math.max(1, integer(boat && boat.grades, 1, 9)),
      state: integer(boat && boat.state, 0, 4),
      upgradeCd: integer(boat && boat.upgradeCd, 0, 8.64e15),
    })).filter((boat) => boat.boatId).slice(0, MAX_BOATS),
    ports: NAVIGATION_PORTS.map((portId, index) => normalizePort(
      (Array.isArray(current.ports) ? current.ports : []).find((entry) => Number(entry && entry.portId) === portId),
      portId,
      index + 1,
      taskRows,
      random,
    )),
    buyData: Array.isArray(current.buyData) && current.buyData.length
      ? current.buyData.map((entry, index) => ({
        index: integer(entry && entry.index, index + 1),
        shopId: integer(entry && entry.shopId),
        // Older local state used the inverse meaning: true meant available,
        // but the client renders true as Purchased. Flip it exactly once.
        buy: Number(current.shopBuyStateVersion) >= SHOP_BUY_STATE_VERSION
          ? Boolean(entry && entry.buy) : !Boolean(entry && entry.buy),
      })).filter((entry) => entry.shopId)
      : chooseShop(shopRows, 6, random),
    fishingTipsList: Array.isArray(current.fishingTipsList)
      ? current.fishingTipsList.map(String).slice(-100) : [],
    pendingInvites: Array.isArray(current.pendingInvites) ? current.pendingInvites
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => ({
        inviterId: integer(entry.inviterId),
        inviterName: String(entry.inviterName || ''),
        boatId: String(entry.boatId || ''),
        token: String(entry.token || ''),
      })).filter((entry) => entry.inviterId && entry.boatId && entry.token) : [],
  };
  let changed = JSON.stringify(current) !== JSON.stringify(state);
  if (settleExpiredBoatUpgrades(state, now, boatUpgradeRows)) changed = true;
  if (settleExpiredPorts(state, now, taskRows, random)) changed = true;
  if (changed) account.gameState = { ...gameState, navigation: state };
  return { state, changed };
}

function navigationPayload(account, options = {}) {
  const { state } = ensureNavigationState(account, options);
  if (!state) return null;
  return {
    info: {
      strength: state.strength,
      currency: state.currency,
      dayBuyShopNum: state.dayBuyShopNum,
      dayBuyStrengthNum: state.dayBuyStrengthNum,
      dayPayShopBuyNum: state.dayPayShopBuyNum,
      shopRefreshCD: state.shopRefreshCD,
      inviteNum: state.inviteNum,
      assistNum: state.assistNum,
      fishingStartTime: state.fishingStartTime,
    },
    port: state.ports.map((port) => ({
      portId: port.portId,
      taskCd: port.taskCd,
      shippingBoatId: port.shippingBoatId,
      tasks: port.tasks.map((task) => ({ ...task })),
      payBusinessNum: port.payBusinessNum,
      grades: port.grades,
      index: port.index,
    })),
    boat: state.boats.map((boat) => ({
      boatId: boat.boatId,
      grades: boat.grades,
      state: boat.state,
      upgradeCd: boat.upgradeCd,
    })),
    buyData: state.buyData.map((entry) => ({ ...entry })),
    fishingTipsList: state.fishingTipsList.slice(-20),
  };
}

function consumePoints(account, amount, payType = 1) {
  const gameState = account.gameState || {};
  const state = { ...gameState };
  const requested = integer(amount);
  const balens = integer(state.balens ?? state.point);
  const bound = integer(state.boundBalens ?? state.giftToken);
  if (Number(payType) === 0) {
    if (balens < requested) return false;
    state.balens = balens - requested;
  } else {
    if (balens + bound < requested) return false;
    const usedBound = Math.min(bound, requested);
    state.boundBalens = bound - usedBound;
    state.balens = balens - (requested - usedBound);
  }
  account.gameState = { ...gameState, ...state };
  return true;
}

function requirementsForSelectedTasks(port, indexes, quantities, taskRows) {
  const taskMap = byId(taskRows);
  const requirements = new Map();
  const shipment = [];
  for (let position = 0; position < indexes.length; position += 1) {
    const taskIndex = integer(indexes[position], -1, 100) - 1;
    const task = port.tasks[taskIndex];
    if (!task) return null;
    const qty = Math.max(1, integer(quantities[position], 1, Math.max(1, task.taskNum)));
    const template = taskMap.get(Number(task.taskId));
    if (!template) return null;
    const [rawItemId, rawCount] = String(template.ConsumedItems || '').split(',').map(Number);
    const itemId = Math.floor(rawItemId);
    const count = Math.floor(rawCount) * qty;
    if (!Number.isSafeInteger(itemId) || !Number.isSafeInteger(count) || count < 0) return null;
    if (count > 0) requirements.set(itemId, (requirements.get(itemId) || 0) + count);
    shipment.push({ taskId: task.taskId, taskNum: qty });
  }
  return { requirements, shipment };
}

function inventoryCount(account, templateId) {
  return (Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : []).reduce((sum, item) => {
    if (Number(item.templateId) !== templateId || Number(item.bagType ?? 1) !== 1
      || Number(item.objectId) > 0) return sum;
    return sum + integer(item.count);
  }, 0);
}

function consumeNavigationRequirements(account, requirements) {
  const gold = integer(account.gameState && account.gameState.gold);
  if ((requirements.get(-100) || 0) > gold) return false;
  for (const [itemId, count] of requirements) {
    if (itemId > 0 && inventoryCount(account, itemId) < count) return false;
  }
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory.map((item) => ({ ...item })) : [];
  for (const [itemId, count] of requirements) {
    if (itemId <= 0) continue;
    let remaining = count;
    for (let index = inventory.length - 1; index >= 0 && remaining > 0; index -= 1) {
      const item = inventory[index];
      if (Number(item.templateId) !== itemId || Number(item.bagType ?? 1) !== 1
        || Number(item.objectId) > 0) continue;
      const used = Math.min(integer(item.count), remaining);
      remaining -= used;
      if (used === Number(item.count)) inventory.splice(index, 1);
      else item.count = integer(item.count) - used;
    }
  }
  const goldCost = requirements.get(-100) || 0;
  account.gameState = {
    ...(account.gameState || {}),
    gold: gold - goldCost,
    inventory,
  };
  return true;
}

function rewardCountForPort(port, taskRows) {
  return portTaskTemplate(port, taskRows).reduce((sum, { entry, task }) =>
    sum + integer(task.ObtainedCurrency) * integer(entry.taskNum, 1, 100), 0);
}

function completePortBusiness(state, port, taskRows, taskRandom = Math.random) {
  const reward = rewardCountForPort(port, taskRows);
  state.currency = Math.min(MAX_INT, state.currency + reward);
  port.payBusinessNum += 1;
  const boat = state.boats.find((entry) => entry.boatId === port.shippingBoatId);
  if (boat) boat.state = 0;
  port.shippingBoatId = '';
  port.taskCd = 0;
  port.shipment = [];
  port.tasks = chooseTasks(taskRows, Number(port.portId), 4, taskRandom);
  return reward;
}

function nextUpgradeRow(rows, grade) {
  return (rows || []).find((row) => Number(row.Grades) === grade + 1) || null;
}

function applyNavigationOperation(account, request, {
  config = null,
  taskRows = [],
  shopRows = [],
  dropRows = [],
  boatUpgradeRows = [],
  portUpgradeRows = [],
  now = Date.now(),
  random = Math.random,
  userLookup = null,
  vipShopBuyBonus = 0,
} = {}) {
  if (!account || !request) return { ok: false, changed: false, reason: 'missing-account-or-request' };
  const normalized = ensureNavigationState(account, {
    config, taskRows, shopRows, boatUpgradeRows, now, random,
  });
  const state = normalized.state;
  const before = JSON.stringify(state);
  const inventoryBefore = JSON.stringify(account.gameState && account.gameState.inventory || []);
  const fundsBefore = JSON.stringify({
    gold: account.gameState && account.gameState.gold,
    balens: account.gameState && account.gameState.balens,
    boundBalens: account.gameState && account.gameState.boundBalens,
  });
  const op = integer(request.op, 0, 1000);
  const param1 = String(request.param1 || '');
  const param2 = String(request.param2 || '');
  const param3 = integer(request.param3);
  const param4 = integer(request.param4);
  const param5 = Array.isArray(request.param5) ? request.param5 : [];
  const param6 = Array.isArray(request.param6) ? request.param6 : [];
  const result = { ok: true, changed: normalized.changed, reason: '', rewards: [], invites: [], updatedAccounts: [] };
  const port = state.ports.find((entry) => entry.portId === param1);
  const boat = state.boats.find((entry) => entry.boatId === param1);
  const fail = (reason) => { result.ok = false; result.reason = reason; };
  const maxStrength = Math.max(1, integer(readConfig(config, 'navigation_strength_default', 100), 100));

  switch (op) {
    case OP.BOAT_ACTIVATE: {
      if (state.boats.length >= MAX_BOATS) return failResult('boat-limit-reached', normalized.changed);
      const cost = Math.max(0, readConfig(config, 'navigation_boat_activate_point', 750));
      if (!consumePoints(account, cost, param3)) return failResult('not-enough-points', normalized.changed);
      const nextId = Array.from({ length: MAX_BOATS }, (_, index) => String(index + 1))
        .find((id) => !state.boats.some((entry) => entry.boatId === id));
      state.boats.push({ boatId: nextId, grades: 1, state: 0, upgradeCd: 0 });
      break;
    }
    case OP.BOAT_IDLE:
    case OP.BOAT_STOPPING:
      if (!boat) return failResult('boat-not-found', normalized.changed);
      if ([1, 2, 4].includes(boat.state)) {
        const wasFishing = boat.state === 4;
        const portTask = state.ports.find((entry) => entry.shippingBoatId === boat.boatId);
        if (portTask) {
          portTask.shippingBoatId = '';
          portTask.taskCd = 0;
          portTask.shipment = [];
        }
        boat.state = 0;
        if (wasFishing) state.fishingStartTime = '';
      }
      break;
    case OP.BOAT_UPGRADE: {
      if (!boat || boat.state !== 0) return failResult('boat-not-idle', normalized.changed);
      const row = nextUpgradeRow(boatUpgradeRows, boat.grades);
      if (!row) return failResult('boat-grade-maxed', normalized.changed);
      const currencyCost = integer(row.Data);
      if (state.currency < currencyCost) return failResult('not-enough-navigation-currency', normalized.changed);
      state.currency -= currencyCost;
      boat.state = 3;
      boat.upgradeCd = now + Math.max(0, readConfig(config, 'navigation_boat_upgrade_cd', 600)) * 1000;
      break;
    }
    case OP.BOAT_UPGRADE_INVITE_SPEEDUP: {
      if (!boat || boat.state !== 3) return failResult('boat-not-upgrading', normalized.changed);
      const dailyLimit = Math.max(0, integer(readConfig(config, 'navigation_boat_upgrade_invite_num', 3)));
      if (state.inviteNum >= dailyLimit) return failResult('daily-invite-limit', normalized.changed);
      const ids = [...new Set(param5.map((id) => integer(id)).filter((id) => id > 0 && id !== Number(account.userId)))];
      if (!ids.length) return failResult('no-invitee-selected', normalized.changed);
      for (const inviteeId of ids.slice(0, dailyLimit - state.inviteNum)) {
        const invitee = typeof userLookup === 'function' ? userLookup(inviteeId) : null;
        if (!invitee || invitee.hasCharacter === false) continue;
        const token = `${account.userId}:${boat.boatId}:${now}:${Math.floor(random() * 1e9)}`;
        const inviteeState = ensureNavigationState(invitee, {
          config, taskRows, shopRows, boatUpgradeRows, now, random,
        }).state;
        inviteeState.pendingInvites = inviteeState.pendingInvites
          .filter((entry) => !(entry.inviterId === Number(account.userId) && entry.boatId === boat.boatId));
        inviteeState.pendingInvites.push({
          inviterId: integer(account.userId),
          inviterName: String(account.nickName || account.userName || ''),
          boatId: boat.boatId,
          token,
        });
        invitee.gameState = { ...(invitee.gameState || {}), navigation: inviteeState };
        result.invites.push({ account: invitee, payload: {
          playerId: integer(account.userId),
          playerName: String(account.nickName || account.userName || ''),
          boatId: boat.boatId,
          token,
        } });
        result.updatedAccounts.push(invitee);
        state.inviteNum += 1;
        if (state.inviteNum >= dailyLimit) break;
      }
      if (!result.invites.length) return failResult('no-invitees-available', normalized.changed);
      break;
    }
    case OP.BOAT_UPGRADE_ASSIST_SPEEDUP: {
      const inviterId = integer(param3);
      const inviter = typeof userLookup === 'function' ? userLookup(inviterId) : null;
      const invite = state.pendingInvites.find((entry) => entry.inviterId === inviterId
        && entry.boatId === param1 && entry.token === param2);
      const inviterState = inviter && ensureNavigationState(inviter, {
        config, taskRows, shopRows, boatUpgradeRows, now, random,
      }).state;
      const ownerBoat = inviterState && inviterState.boats.find((entry) => entry.boatId === param1);
      if (!invite || !ownerBoat || ownerBoat.state !== 3) return failResult('upgrade-invite-expired', normalized.changed);
      const dailyLimit = Math.max(0, integer(readConfig(config, 'navigation_boat_upgrade_assist_num', 5)));
      const strengthCost = Math.max(0, integer(readConfig(config, 'navigation_strength_assist_speedup', 20)));
      if (state.assistNum >= dailyLimit) return failResult('daily-assist-limit', normalized.changed);
      if (state.strength < strengthCost) return failResult('not-enough-strength', normalized.changed);
      state.strength -= strengthCost;
      state.assistNum += 1;
      ownerBoat.upgradeCd = Math.max(now, ownerBoat.upgradeCd
        - Math.max(1, integer(readConfig(config, 'navigation_boat_upgrade_speedup_cd', 10))) * 60000);
      state.pendingInvites = state.pendingInvites.filter((entry) => entry.token !== param2);
      inviter.gameState = { ...(inviter.gameState || {}), navigation: inviterState };
      result.updatedAccounts.push(inviter);
      break;
    }
    case OP.BOAT_UPGRADE_SPEEDUP:
      if (!boat || boat.state !== 3) return failResult('boat-not-upgrading', normalized.changed);
      boat.upgradeCd = Math.max(now, boat.upgradeCd
        - Math.max(1, integer(readConfig(config, 'navigation_boat_upgrade_speedup_cd', 10))) * 60000);
      break;
    case OP.BOAT_UPGRADE_FINISHED:
      if (!boat || boat.state !== 3 || boat.upgradeCd > now) return failResult('boat-upgrade-not-ready', normalized.changed);
      settleExpiredBoatUpgrades(state, now, boatUpgradeRows);
      break;
    case OP.STREANTH_BUY: {
      const dailyLimit = Math.max(0, integer(readConfig(config, 'navigation_strength_buy_num', 2)));
      if (state.dayBuyStrengthNum >= dailyLimit) return failResult('daily-strength-buy-limit', normalized.changed);
      if (state.strength >= maxStrength) return failResult('strength-is-full', normalized.changed);
      const cost = Math.max(0, readConfig(config, 'navigation_strength_buy_point', 150));
      if (!consumePoints(account, cost, param3)) return failResult('not-enough-points', normalized.changed);
      state.strength = Math.min(maxStrength, state.strength
        + Math.max(1, integer(readConfig(config, 'navigation_strength_default', 100))));
      state.dayBuyStrengthNum += 1;
      break;
    }
    case OP.PORT_REFRESH_TASK: {
      if (!port || port.shippingBoatId) return failResult('port-unavailable', normalized.changed);
      const cost = Math.max(0, integer(readConfig(config, 'navigation_port_task_refresh_point', 15)));
      if (!consumePoints(account, cost, param3)) return failResult('not-enough-points', normalized.changed);
      port.tasks = chooseTasks(taskRows, Number(port.portId), 4, random);
      break;
    }
    case OP.PORT_ABORT_TASK:
      if (!port || !port.shippingBoatId) return failResult('port-has-no-shipment', normalized.changed);
      {
        const assignedBoat = state.boats.find((entry) => entry.boatId === port.shippingBoatId);
        if (assignedBoat) assignedBoat.state = 0;
        port.shippingBoatId = '';
        port.taskCd = 0;
        port.shipment = [];
        port.tasks = chooseTasks(taskRows, Number(port.portId), 4, random);
      }
      break;
    case OP.PORT_ACCEPT_TASK: {
      const selectedIndexes = [...new Set(param5.map((value) => integer(value, -1, 100)))];
      if (!port || port.shippingBoatId || !selectedIndexes.length) return failResult('port-or-selection-unavailable', normalized.changed);
      const assignedBoat = state.boats.find((entry) => entry.boatId === param2 && entry.state === 0);
      if (!assignedBoat) return failResult('boat-not-idle', normalized.changed);
      if (state.strength < Math.max(0, integer(readConfig(config, 'navigation_strength_shipping', 20)))) {
        return failResult('not-enough-strength', normalized.changed);
      }
      const taskInfo = requirementsForSelectedTasks(port, selectedIndexes, param6, taskRows);
      if (!taskInfo || !consumeNavigationRequirements(account, taskInfo.requirements)) {
        return failResult('not-enough-shipment-items', normalized.changed);
      }
      state.strength -= Math.max(0, integer(readConfig(config, 'navigation_strength_shipping', 20)));
      port.shippingBoatId = assignedBoat.boatId;
      port.shipment = taskInfo.shipment;
      port.taskCd = now + Math.max(0, readConfig(config, 'navigation_boat_shipping_cd', 60)) * 60000;
      port.tasks = port.tasks.map((task, index) => ({
        ...task,
        selectedTask: selectedIndexes.includes(index + 1),
      }));
      assignedBoat.state = 1;
      break;
    }
    case OP.PORT_NEW_TASK:
      if (!port || port.shippingBoatId) return failResult('port-unavailable', normalized.changed);
      port.tasks = chooseTasks(taskRows, Number(port.portId), 4, random);
      break;
    case OP.SHOP_MAIN:
      break;
    case OP.SHOP_BUY_DATA: {
      const shopEntry = state.buyData.find((entry) => entry.index === param3 && !entry.buy);
      const product = shopEntry && (shopRows || []).find((row) => Number(row.ShopId) === shopEntry.shopId);
      const maxBuys = Math.max(0, integer(readConfig(config, 'navigation_shop_buy_num', 6)))
        + Math.max(0, integer(vipShopBuyBonus)) + state.dayPayShopBuyNum;
      if (!product || state.dayBuyShopNum >= maxBuys) return failResult('shop-stock-unavailable', normalized.changed);
      if (state.currency < integer(product.Currency)) return failResult('not-enough-navigation-currency', normalized.changed);
      if (!consumePoints(account, integer(product.Diamond), param4)) return failResult('not-enough-points', normalized.changed);
      state.currency -= integer(product.Currency);
      result.rewards.push({ itemId: Number(product.ItemId), count: integer(product.Count), isBind: false });
      shopEntry.buy = true;
      state.dayBuyShopNum += 1;
      break;
    }
    case OP.SHOP_REFRESH: {
      const limited = param3 === 1;
      if (!limited && state.shopRefreshCD > now) return failResult('shop-refresh-cooldown', normalized.changed);
      if (limited) {
        const cost = Math.max(0, integer(readConfig(config, 'navigation_shop_refresh_point', 15)));
        if (!consumePoints(account, cost, param4)) return failResult('not-enough-points', normalized.changed);
      } else {
        const cost = Math.max(0, integer(readConfig(config, 'navigation_shop_refresh_point', 15)));
        if (state.currency < cost) return failResult('not-enough-navigation-currency', normalized.changed);
        state.currency -= cost;
        state.shopRefreshCD = now + Math.max(1, integer(readConfig(config, 'navigation_port_task_refresh_cd', 30))) * 60000;
      }
      state.buyData = chooseShop(shopRows, 6, random);
      break;
    }
    case OP.FISHING_START: {
      const boatIds = [...new Set(param2.split(',').map((id) => id.trim()).filter(Boolean))];
      const selectedBoats = boatIds.map((id) => state.boats.find((entry) => entry.boatId === id));
      if (!selectedBoats.length || selectedBoats.some((entry) => !entry || entry.state !== 0)) {
        return failResult('fishing-boats-unavailable', normalized.changed);
      }
      const costs = String(readConfig(config, 'navigation_ship_consumption', '0,0,0,0,0'))
        .split(',').map((value) => integer(value));
      const strengthCost = selectedBoats.reduce((sum, entry) => sum + (costs[entry.grades - 1] || 0), 0);
      if (state.strength < strengthCost) return failResult('not-enough-strength', normalized.changed);
      state.strength -= strengthCost;
      selectedBoats.forEach((entry) => { entry.state = 4; });
      state.fishingStartTime = dateTimeText(now);
      break;
    }
    case OP.FISHING_STOP:
    case OP.FISHING_REWARD: {
      const startTime = Date.parse(state.fishingStartTime.replace(' ', 'T'));
      if (!Number.isFinite(startTime) || !startTime) return failResult('fishing-not-active', normalized.changed);
      const elapsedSeconds = Math.max(0, Math.floor((now - startTime) / 1000));
      const intervalSeconds = Math.max(1, integer(readConfig(config, 'navigation_fishing_reward_interval', 1440)));
      const maxRewards = Math.max(0, integer(readConfig(config, 'navigation_fishing_reward_max', 30)));
      const count = Math.min(maxRewards - state.fishRewardCountToday,
        Math.floor(elapsedSeconds / intervalSeconds));
      for (let index = 0; index < count; index += 1) {
        const drop = weightedPick(dropRows, random);
        if (drop) result.rewards.push({ itemId: Number(drop.ItemId), count: integer(drop.Data), isBind: false });
      }
      state.fishRewardCountToday += result.rewards.length;
      state.fishingTipsList.push(result.rewards.length
        ? `Navigation fishing returned ${result.rewards.length} reward${result.rewards.length === 1 ? '' : 's'}.`
        : 'Navigation fishing ended. No reward interval had elapsed.');
      state.fishingTipsList = state.fishingTipsList.slice(-100);
      state.fishingStartTime = '';
      state.boats.forEach((entry) => { if (entry.state === 4) entry.state = 0; });
      break;
    }
    case OP.PORT_UPGRADE: {
      if (!port || port.shippingBoatId) return failResult('port-unavailable', normalized.changed);
      const row = nextUpgradeRow(portUpgradeRows, port.grades);
      if (!row) return failResult('port-grade-maxed', normalized.changed);
      const [currencyCost, pointCost] = String(row.TemplateName || '').split(',').map(Number);
      const currency = integer(currencyCost);
      const points = integer(pointCost);
      if (state.currency < currency) return failResult('not-enough-navigation-currency', normalized.changed);
      if (!consumePoints(account, points, 1)) return failResult('not-enough-points', normalized.changed);
      state.currency -= currency;
      port.grades = Number(row.Grades);
      port.payBusinessNum = 0;
      break;
    }
    case OP.PAY_BUSINESS: {
      if (!port || !port.shippingBoatId) return failResult('port-has-no-shipment', normalized.changed);
      const expediteCost = Math.max(0, integer(readConfig(config, 'navigation_refresh_consumption', 0)));
      if (port.taskCd > now && state.currency < expediteCost) {
        return failResult('shipment-not-ready', normalized.changed);
      }
      if (port.taskCd > now && expediteCost > 0) state.currency -= expediteCost;
      result.businessCurrency = completePortBusiness(state, port, taskRows, random);
      break;
    }
    case OP.ADD_CURRENCY:
      // The client never requests this debug/test operation. Do not mint currency.
      return failResult('unsupported-navigation-operation', normalized.changed);
    case OP.PAY_SHOPBUY_NUM: {
      const prices = String(readConfig(config, 'navigation_addprice', '150,150'))
        .split(',').map((value) => integer(value));
      const price = prices[Math.min(state.dayPayShopBuyNum, prices.length - 1)] || 0;
      if (!price || !consumePoints(account, price, param4)) return failResult('not-enough-points', normalized.changed);
      state.dayPayShopBuyNum += 1;
      break;
    }
    default:
      return failResult('unsupported-navigation-operation', normalized.changed);
  }

  account.gameState = { ...(account.gameState || {}), navigation: state };
  result.changed = normalized.changed || before !== JSON.stringify(state)
    || inventoryBefore !== JSON.stringify(account.gameState.inventory || [])
    || fundsBefore !== JSON.stringify({
      gold: account.gameState.gold,
      balens: account.gameState.balens,
      boundBalens: account.gameState.boundBalens,
    });
  result.state = state;
  result.op = op;
  return result;
}

function failResult(reason, changed = false) {
  return { ok: false, changed, reason, rewards: [], invites: [], updatedAccounts: [] };
}

module.exports = {
  MAX_BOATS,
  NAVIGATION_PORTS,
  OP,
  ensureNavigationState,
  navigationPayload,
  applyNavigationOperation,
};
