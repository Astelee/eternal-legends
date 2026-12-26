'use strict';

const MAX_PROTO_INT = 0x7fffffff;
const ZODIAC_COUNT = 12;
const STAR_WISH_CONDITION_TYPE = 132;
const STAR_WISH_ITEM_ID = 2125149;
const STARGAZING_DAILY_CONDITION_TYPE = 132;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function nonNegative(value) {
  return Math.max(0, Math.min(MAX_PROTO_INT, int(value)));
}

function defaultSign(index) {
  return {
    index,
    mapRank: 1,
    mapStarGrade: 0,
    mapFragments: 0,
    formationPoints: 0,
    formationRank: 1,
    formationStarGrade: 0,
    formationLuck: 0,
  };
}

function normalizeSign(value, index) {
  const sign = value && typeof value === 'object' ? value : {};
  return {
    index,
    mapRank: Math.max(1, int(sign.mapRank, 1)),
    mapStarGrade: Math.max(0, int(sign.mapStarGrade)),
    mapFragments: Math.max(0, int(sign.mapFragments)),
    formationPoints: Math.max(0, int(sign.formationPoints)),
    formationRank: Math.max(1, int(sign.formationRank, 1)),
    formationStarGrade: Math.max(0, int(sign.formationStarGrade)),
    formationLuck: Math.max(0, int(sign.formationLuck)),
  };
}

function stargazingSigns(gameState = {}) {
  const saved = gameState && gameState.stargazing && gameState.stargazing.zodiacSigns;
  const byIndex = new Map((Array.isArray(saved) ? saved : [])
    .map((entry) => [int(entry && entry.index), entry]));
  return Array.from({ length: ZODIAC_COUNT }, (_, offset) => (
    normalizeSign(byIndex.get(offset + 1) || defaultSign(offset + 1), offset + 1)
  ));
}

function templateAt(rows, type, rank, starGrade, cell) {
  return (Array.isArray(rows) ? rows : []).find((row) => (
    Number(row.Type) === Number(type)
    && Number(row.Rank) === Number(rank)
    && Number(row.StarGrade) === Number(starGrade)
    && Number(row.Cell) === Number(cell)
  )) || null;
}

function templateById(rows, id, type) {
  return (Array.isArray(rows) ? rows : []).find((row) => (
    Number(row.Id) === Number(id) && Number(row.Type) === Number(type)
  )) || null;
}

function attributeValues(template) {
  const result = { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 };
  const target = new Map([[6, 'attack'], [7, 'defence'], [8, 'magicattack'], [9, 'magicdefence'], [10, 'live']]);
  for (const pair of String(template && template.AttributeValue || '').split('|')) {
    const [idText, valueText] = pair.split(',');
    const key = target.get(Number(idText));
    const value = Number(valueText);
    if (key && Number.isFinite(value)) result[key] = Math.max(0, Math.floor(value));
  }
  return result;
}

function signProperties(sign, mapRows, formationRows) {
  const map = templateAt(mapRows, sign.index, sign.mapRank, sign.mapStarGrade, sign.mapFragments);
  const formation = templateAt(formationRows, sign.index, sign.formationRank,
    sign.formationStarGrade, sign.formationPoints);
  return {
    map: attributeValues(map),
    formation: attributeValues(formation),
  };
}

function propertyPayload(values) {
  return {
    attack: nonNegative(values.attack),
    defence: nonNegative(values.defence),
    magicattack: nonNegative(values.magicattack),
    magicdefence: nonNegative(values.magicdefence),
    live: nonNegative(values.live),
  };
}

function stargazingResponse(gameState = {}, op, mapRows, formationRows, dropItemIds = []) {
  const signs = stargazingSigns(gameState);
  const total = { attack: 0, defence: 0, magicattack: 0, magicdefence: 0, live: 0 };
  const zodiacSign = signs.map((sign) => {
    const properties = signProperties(sign, mapRows, formationRows);
    for (const key of Object.keys(total)) {
      total[key] += properties.map[key] + properties.formation[key];
    }
    return {
      ...sign,
      mapProerty: propertyPayload(properties.map),
      formationProperty: propertyPayload(properties.formation),
    };
  });
  return {
    op: int(op),
    dropItemIds: Array.isArray(dropItemIds) ? dropItemIds.map((id) => int(id)).filter((id) => id > 0) : [],
    infoMsg: { totalProperty: propertyPayload(total), zodiacSign },
  };
}

function parseItemCosts(serialized) {
  const text = String(serialized == null ? '' : serialized).trim();
  if (!text) return [];
  const costs = [];
  for (const part of text.split('|')) {
    const [itemText, countText, ...extra] = part.split(',');
    const itemId = Number(itemText);
    const count = Number(countText);
    if (extra.length || !Number.isSafeInteger(itemId) || itemId <= 0
      || !Number.isSafeInteger(count) || count < 0) return null;
    if (count > 0) costs.push({ itemId, count });
  }
  return costs;
}

function combineCosts(costs) {
  const combined = new Map();
  for (const cost of costs) {
    const itemId = int(cost && cost.itemId, -1);
    const count = int(cost && cost.count, -1);
    if (itemId <= 0 || count < 0) return null;
    if (count) combined.set(itemId, (combined.get(itemId) || 0) + count);
  }
  return [...combined].map(([itemId, count]) => ({ itemId, count }));
}

function consumeCosts(gameState, itemCosts, goldCost) {
  const gold = nonNegative(gameState && gameState.gold);
  const costGold = int(goldCost, -1);
  const costs = combineCosts(itemCosts);
  if (costGold < 0 || !costs) return { ok: false, reason: 'invalid-cost' };
  if (gold < costGold) return { ok: false, reason: 'insufficient-gold', itemId: -100 };

  const inventory = Array.isArray(gameState && gameState.inventory)
    ? gameState.inventory.map((item) => ({ ...item })) : [];
  for (const cost of costs) {
    const available = inventory.filter((item) => Number(item.bagType ?? 1) === 1
      && (Number(item.objectId) || 0) === 0 && Number(item.templateId) === cost.itemId)
      .reduce((sum, item) => sum + nonNegative(item.count), 0);
    if (available < cost.count) return { ok: false, reason: 'insufficient-item', itemId: cost.itemId };
  }
  for (const cost of costs) {
    let remaining = cost.count;
    for (let index = 0; index < inventory.length && remaining > 0; index += 1) {
      const item = inventory[index];
      if (Number(item.bagType ?? 1) !== 1 || (Number(item.objectId) || 0) !== 0
        || Number(item.templateId) !== cost.itemId) continue;
      const take = Math.min(nonNegative(item.count), remaining);
      item.count = nonNegative(item.count) - take;
      remaining -= take;
    }
  }
  const remainingInventory = inventory.filter((item) => nonNegative(item.count) > 0);
  return {
    ok: true,
    gameState: {
      ...(gameState || {}),
      gold: gold - costGold,
      inventory: remainingInventory,
    },
  };
}

function nextTemplate(rows, current, type) {
  if (!current) return null;
  return templateById(rows, Number(current.Id) + 1, type);
}

function chooseWeightedDrop(rows, random = Math.random) {
  const options = (Array.isArray(rows) ? rows : []).filter((row) => (
    Number(row.Id) > 0 && Number(row.ItemId) > 0 && Number(row.Data) > 0 && Number(row.Random) > 0
  ));
  const total = options.reduce((sum, row) => sum + Number(row.Random), 0);
  if (!options.length || !Number.isFinite(total) || total <= 0) return null;
  const sample = Number(random());
  const roll = Math.min(0.999999999999, Math.max(0, Number.isFinite(sample) ? sample : 0)) * total;
  let cumulative = 0;
  return options.find((row) => {
    cumulative += Number(row.Random);
    return roll < cumulative;
  }) || options[options.length - 1];
}

function resultWithState(account, op, options, dropItemIds = []) {
  return {
    ok: true,
    response: stargazingResponse(account.gameState, op, options.mapRows, options.formationRows, dropItemIds),
  };
}

function normalizeStargazingCoordinates(value) {
  const pairs = Array.isArray(value) ? value : String(value || '').split('|');
  const seen = new Set();
  return pairs.map((pair) => {
    const [x, y] = pair && typeof pair === 'object' && !Array.isArray(pair)
      ? [Number(pair.x), Number(pair.y)]
      : String(pair || '').split(',').map(Number);
    if (!Number.isSafeInteger(x) || x < 0 || !Number.isSafeInteger(y) || y < 0) return null;
    const key = `${x},${y}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return { x, y };
  }).filter(Boolean);
}

function shuffledCoordinates(coordinates, randomInt) {
  const result = normalizeStargazingCoordinates(coordinates);
  for (let index = result.length - 1; index > 0; index -= 1) {
    const sample = typeof randomInt === 'function' ? int(randomInt(index + 1), -1) : -1;
    const swapWith = sample >= 0 && sample <= index ? sample : Math.floor(Math.random() * (index + 1));
    [result[index], result[swapWith]] = [result[swapWith], result[index]];
  }
  return result;
}

function stargazingDigSnapshot(digState, dailyMaximum) {
  const nodes = Array.isArray(digState && digState.nodes) ? digState.nodes : [];
  const usedCount = nonNegative(digState && digState.usedCount);
  return {
    count: Math.max(0, nonNegative(dailyMaximum) - usedCount),
    node: nodes.map((entry) => ({
      id: nonNegative(entry && entry.id),
      x: nonNegative(entry && entry.x),
      y: nonNegative(entry && entry.y),
    })).filter((entry) => entry.id > 0),
  };
}

function ensureStargazingDig(account, options = {}, timestamp = Date.now()) {
  const gameState = account && account.gameState || {};
  const saved = gameState.stargazing && gameState.stargazing.dig
    && typeof gameState.stargazing.dig === 'object' ? gameState.stargazing.dig : {};
  const dayKey = typeof options.dayKey === 'function'
    ? String(options.dayKey(timestamp)) : new Date(timestamp).toISOString().slice(0, 10);
  const dailyMaximum = Math.max(0, int(options.dailyMaximum, 30));
  const dailyCost = Math.max(1, int(options.dailyCost, 10));
  const maxNodes = Math.max(0, int(options.maxNodes, 5));
  const coordinates = normalizeStargazingCoordinates(options.coordinates);
  const newDay = saved.dayKey !== dayKey;
  const dig = newDay ? {
    dayKey,
    usedCount: 0,
    nextNodeId: Math.max(1, int(saved.nextNodeId, 1)),
    nodes: [],
    remainingCoordinates: shuffledCoordinates(coordinates, options.randomInt),
  } : {
    dayKey,
    usedCount: Math.min(dailyMaximum, nonNegative(saved.usedCount)),
    nextNodeId: Math.max(1, int(saved.nextNodeId, 1)),
    nodes: (Array.isArray(saved.nodes) ? saved.nodes : []).map((entry) => ({
      id: int(entry && entry.id, 0),
      x: int(entry && entry.x, -1),
      y: int(entry && entry.y, -1),
    })).filter((entry) => entry.id > 0 && entry.x >= 0 && entry.y >= 0),
    remainingCoordinates: normalizeStargazingCoordinates(saved.remainingCoordinates),
  };
  if (newDay && !coordinates.length) dig.remainingCoordinates = [];
  while (dig.nodes.length < maxNodes && dig.remainingCoordinates.length
    && dig.usedCount + dailyCost <= dailyMaximum) {
    const location = dig.remainingCoordinates.shift();
    let id = dig.nextNodeId;
    if (id > MAX_PROTO_INT) id = 1;
    const usedIds = new Set(dig.nodes.map((entry) => entry.id));
    const firstId = id;
    while (usedIds.has(id)) {
      id = id >= MAX_PROTO_INT ? 1 : id + 1;
      if (id === firstId) break;
    }
    if (usedIds.has(id)) break;
    dig.nodes.push({ id, x: location.x, y: location.y });
    dig.nextNodeId = id >= MAX_PROTO_INT ? 1 : id + 1;
  }
  const nextGameState = {
    ...gameState,
    stargazing: {
      ...(gameState.stargazing || {}),
      dig,
    },
  };
  const changed = JSON.stringify(gameState.stargazing && gameState.stargazing.dig || null)
    !== JSON.stringify(dig);
  account.gameState = nextGameState;
  return {
    changed,
    dig,
    dailyMaximum,
    dailyCost,
    response: stargazingDigSnapshot(dig, dailyMaximum),
  };
}

function performStargazingDig(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-missing' };
  const op = int(request && request.op, -1);
  if (op !== 4 && op !== 5) return { ok: false, reason: 'unsupported-dig-operation' };
  const ensured = ensureStargazingDig(account, options, options.now || Date.now());
  if (op === 4) return { ok: true, changed: ensured.changed, response: ensured.response };

  const nodeId = int(request && request.nodeID, 0);
  const node = ensured.dig.nodes.find((entry) => entry.id === nodeId);
  if (!node) return { ok: false, reason: 'stargazing-node-missing', changed: ensured.changed, response: ensured.response };
  if (ensured.response.count < ensured.dailyCost) {
    return { ok: false, reason: 'stargazing-daily-limit', changed: ensured.changed, response: ensured.response };
  }

  const condition = (options.dropConditions || []).find((row) => (
    Number(row.CondictionType) === STARGAZING_DAILY_CONDITION_TYPE
    && Array.isArray(row.Para1) && Number(row.Para1[0]) === 1
  ));
  const rewards = (options.dropRows || []).filter((row) => Number(row.DropId) === Number(condition && condition.DropId));
  const reward = chooseWeightedDrop(rewards, options.random || Math.random);
  if (!condition || !reward) {
    return { ok: false, reason: 'stargazing-dig-reward-missing', changed: ensured.changed, response: ensured.response };
  }

  const working = { gameState: { ...account.gameState } };
  const granted = require('./campaign-drops').grantCampaignDrops(
    working,
    [{ itemId: Number(reward.ItemId), count: Number(reward.Data), isBind: Boolean(Number(reward.IsBind)) }],
    options.itemTemplates,
    options.bagCapacity,
  );
  if (!granted.ok) {
    return { ok: false, reason: granted.reason, changed: ensured.changed, response: ensured.response };
  }

  const nextDig = {
    ...ensured.dig,
    usedCount: Math.min(ensured.dailyMaximum, ensured.dig.usedCount + ensured.dailyCost),
    nodes: ensured.dig.nodes.filter((entry) => entry.id !== nodeId),
  };
  const interimAccount = { gameState: {
    ...working.gameState,
    stargazing: { ...((working.gameState && working.gameState.stargazing) || {}), dig: nextDig },
  } };
  const next = ensureStargazingDig(interimAccount, options, options.now || Date.now());
  account.gameState = interimAccount.gameState;
  return {
    ok: true,
    changed: true,
    response: next.response,
    reward: { itemId: Number(reward.ItemId), count: Number(reward.Data), dropId: Number(reward.Id) },
    attemptsSpent: ensured.dailyCost,
  };
}

function performStargazingOperation(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-missing' };
  const op = int(request && request.op, -1);
  const state = account.gameState || {};
  const signs = stargazingSigns(state);
  const itemTemplates = options.itemTemplates;
  const mapRows = options.mapRows || [];
  const formationRows = options.formationRows || [];
  const random = typeof options.random === 'function' ? options.random : Math.random;

  if (op === 0) {
    const normalizedState = {
      ...state,
      stargazing: { ...(state.stargazing || {}), zodiacSigns: signs },
    };
    account.gameState = normalizedState;
    return {
      ...resultWithState(account, op, options),
      changed: JSON.stringify(state.stargazing || null) !== JSON.stringify(normalizedState.stargazing),
    };
  }

  if (op === 1) {
    const count = int(request && request.count, 0);
    if (count < 1 || count > 10) return { ok: false, reason: 'invalid-wish-count', response: { op, dropItemIds: [] } };
    const usePoint = Boolean(request && request.usePoint);
    const unitBalensCost = int(options.starWishBalensCost, -1);
    const balensCost = unitBalensCost < 0 ? -1 : unitBalensCost * count;
    const balance = nonNegative(state.balens ?? state.point);
    if (usePoint && balensCost < 0) {
      return { ok: false, reason: 'balens-wish-mode-unavailable', response: { op, dropItemIds: [] } };
    }
    if (usePoint && balance < balensCost) {
      return { ok: false, reason: 'insufficient-balens', response: { op, dropItemIds: [] } };
    }
    const wishConfig = options.wishCost || { itemId: STAR_WISH_ITEM_ID, count: 1 };
    const wishCost = int(wishConfig.count, 1) * count;
    const condition = (options.dropConditions || []).find((row) => (
      Number(row.CondictionType) === STAR_WISH_CONDITION_TYPE
      && Array.isArray(row.Para1) && Number(row.Para1[0]) === 2
    ));
    const rewards = (options.dropRows || []).filter((row) => Number(row.DropId) === Number(condition && condition.DropId));
    const chosen = [];
    for (let index = 0; index < count; index += 1) {
      const row = chooseWeightedDrop(rewards, random);
      if (!row) return { ok: false, reason: 'wish-drop-table-missing', response: { op, dropItemIds: [] } };
      chosen.push(row);
    }
    const working = { gameState: { ...state } };
    const grants = require('./campaign-drops').grantCampaignDrops(
      working,
      chosen.map((row) => ({ itemId: Number(row.ItemId), count: Number(row.Data), isBind: Boolean(Number(row.IsBind)) })),
      itemTemplates,
      options.bagCapacity,
      usePoint ? [] : [{ itemId: Number(wishConfig.itemId) || STAR_WISH_ITEM_ID, count: wishCost }],
    );
    if (!grants.ok) return { ok: false, reason: grants.reason, response: { op, dropItemIds: [] } };
    if (usePoint) {
      const balanceKey = state.balens == null && state.point != null ? 'point' : 'balens';
      working.gameState[balanceKey] = balance - balensCost;
    }
    account.gameState = working.gameState;
    return {
      ok: true,
      changed: true,
      wishCount: count,
      balensSpent: usePoint ? balensCost : 0,
      response: { op, dropItemIds: chosen.map((row) => Number(row.Id)) },
    };
  }

  if (op !== 2 && op !== 3) {
    return { ok: false, reason: 'unsupported-stargazing-operation', response: { op: Math.max(0, op), dropItemIds: [] } };
  }
  if (request && request.usePoint) {
    return { ok: false, reason: 'balens-upgrade-mode-unavailable', response: resultWithState({ gameState: state }, op, options).response };
  }
  const index = int(request && request.index, 0);
  if (index < 1 || index > ZODIAC_COUNT) {
    return { ok: false, reason: 'invalid-zodiac-index', response: resultWithState({ gameState: state }, op, options).response };
  }
  const sign = signs[index - 1];
  const isMap = op === 3;
  const rows = isMap ? mapRows : formationRows;
  const rank = isMap ? sign.mapRank : sign.formationRank;
  const grade = isMap ? sign.mapStarGrade : sign.formationStarGrade;
  const cell = isMap ? sign.mapFragments : sign.formationPoints;
  const current = templateAt(rows, index, rank, grade, cell);
  const next = nextTemplate(rows, current, index);
  if (!current || !next) {
    return { ok: false, reason: 'stargazing-stage-max-or-missing', response: resultWithState({ gameState: state }, op, options).response };
  }

  let costs = parseItemCosts(current.Expend);
  if (!costs) return { ok: false, reason: 'invalid-release-cost', response: resultWithState({ gameState: state }, op, options).response };
  if (isMap) {
    const [requiredRank, requiredGrade] = String(current.Expend2 || '0,0').split(',').map(Number);
    if (sign.formationRank < (requiredRank || 0) || sign.formationStarGrade < (requiredGrade || 0)) {
      return { ok: false, reason: 'formation-requirement-not-met', response: resultWithState({ gameState: state }, op, options).response };
    }
    const generalItemId = int(options.starGeneralItemId, 0);
    const generalCount = costs.reduce((sum, cost) => sum + cost.count, 0);
    if (generalItemId <= 0 || generalCount <= 0) {
      return { ok: false, reason: 'invalid-release-cost', response: resultWithState({ gameState: state }, op, options).response };
    }
    costs = [...costs, { itemId: generalItemId, count: generalCount }];
  }

  const paid = consumeCosts(state, costs, Number(current.Consume) || 0);
  if (!paid.ok) return { ...paid, response: resultWithState({ gameState: state }, op, options).response };
  const probability = Math.max(0, Math.min(100, Number(current.Probably) || 0));
  const priorLuck = Math.max(0, Math.min(100, nonNegative(sign.formationLuck)));
  const succeeded = isMap || Number(random()) * 100 < Math.min(100, probability + priorLuck);
  let nextSign;
  if (isMap) {
    nextSign = {
      ...sign,
      mapRank: Number(next.Rank),
      mapStarGrade: Number(next.StarGrade),
      mapFragments: Number(next.Cell),
    };
  } else if (succeeded) {
    nextSign = {
      ...sign,
      formationRank: Number(next.Rank),
      formationStarGrade: Number(next.StarGrade),
      formationPoints: Number(next.Cell),
      formationLuck: 0,
    };
  } else {
    // The client displays this as a 0-100 luck bar. Failed attempts consume
    // the listed materials but do not advance the star; the accumulated luck
    // is also added to the next attempt's success chance, capped at 100%.
    nextSign = {
      ...sign,
      formationLuck: Math.min(100, priorLuck + Math.max(1, 100 - probability)),
    };
  }
  const nextSigns = signs.map((entry) => (entry.index === index ? nextSign : entry));
  paid.gameState.stargazing = {
    ...(paid.gameState.stargazing || {}),
    zodiacSigns: nextSigns,
  };
  account.gameState = paid.gameState;
  return {
    ok: true,
    changed: true,
    succeeded,
    response: resultWithState(account, op, options).response,
    goldSpent: Math.max(0, Number(current.Consume) || 0),
    itemCosts: costs,
  };
}

function stargazingStatBonuses(gameState, mapRows, formationRows) {
  const total = { Attack: 0, Defence: 0, MagicAttack: 0, MagicDefence: 0, Live: 0 };
  for (const sign of stargazingSigns(gameState || {})) {
    const properties = signProperties(sign, mapRows, formationRows);
    total.Attack += properties.map.attack + properties.formation.attack;
    total.Defence += properties.map.defence + properties.formation.defence;
    total.MagicAttack += properties.map.magicattack + properties.formation.magicattack;
    total.MagicDefence += properties.map.magicdefence + properties.formation.magicdefence;
    total.Live += properties.map.live + properties.formation.live;
  }
  return total;
}

module.exports = {
  STAR_WISH_ITEM_ID,
  STAR_WISH_CONDITION_TYPE,
  STARGAZING_DAILY_CONDITION_TYPE,
  ZODIAC_COUNT,
  stargazingSigns,
  stargazingResponse,
  stargazingStatBonuses,
  performStargazingOperation,
  ensureStargazingDig,
  performStargazingDig,
  stargazingDigSnapshot,
  chooseWeightedDrop,
};
