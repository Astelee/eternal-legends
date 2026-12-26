'use strict';

const DEFAULT_CONSTRUCTION_TEAMS = 1;
const MAX_CONSTRUCTION_TEAMS = 2;

function constructionTeamOrders(gameState = {}, userId = 0, nowMs = Date.now()) {
  const count = Math.max(DEFAULT_CONSTRUCTION_TEAMS, Math.min(
    MAX_CONSTRUCTION_TEAMS,
    Number.isInteger(Number(gameState.constructionTeamCount))
      ? Number(gameState.constructionTeamCount)
      : DEFAULT_CONSTRUCTION_TEAMS,
  ));
  const baseId = Math.max(1, Math.floor(Number(userId) || 1)) * 1000;
  const storedIds = Array.isArray(gameState.constructionTeamIds)
    ? gameState.constructionTeamIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const buildingOrders = Array.isArray(gameState.buildingOrders) ? gameState.buildingOrders : [];
  const ids = [...new Set(storedIds)];
  for (let index = 1; ids.length < count && index <= MAX_CONSTRUCTION_TEAMS; index += 1) {
    const id = baseId + index;
    if (!ids.includes(id)) ids.push(id);
  }
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  return ids.slice(0, count).map((orderId) => {
    const active = buildingOrders.find((order) => Number(order.orderId) === orderId);
    return {
      orderId,
      orderType: 1,
      remainTime: active
        ? Math.max(0, Math.ceil((Number(active.completeAt) - now) / 1000))
        : 0,
    };
  });
}

function ensureConstructionTeams(account) {
  const gameState = { ...(account.gameState || {}) };
  const orders = constructionTeamOrders(gameState, account.userId);
  const orderIds = orders.map((order) => order.orderId);
  const hasExpectedState = Number(gameState.constructionTeamCount) === orders.length
    && Array.isArray(gameState.constructionTeamIds)
    && JSON.stringify(gameState.constructionTeamIds) === JSON.stringify(orderIds);
  if (!hasExpectedState) {
    account.gameState = {
      ...gameState,
      constructionTeamCount: orders.length,
      constructionTeamIds: orderIds,
    };
  }
  return { orders, changed: !hasExpectedState };
}

function purchaseConstructionTeam(account, request, cost = 150) {
  const { orders } = ensureConstructionTeams(account);
  if (orders.length >= MAX_CONSTRUCTION_TEAMS) {
    return { ok: false, reason: 'team-limit-reached', orders };
  }

  const price = Math.max(0, Math.floor(Number(cost) || 0));
  const gameState = { ...(account.gameState || {}) };
  let balens = Math.max(0, Math.floor(Number(gameState.balens ?? gameState.point) || 0));
  let boundBalens = Math.max(0, Math.floor(Number(gameState.boundBalens ?? gameState.giftToken) || 0));
  const payType = Number(request && request.payType);
  if (payType === 0) {
    // The client's bound-currency confirmation uses payType 0; consume bound
    // Balens first and use regular Balens for any remaining amount.
    const fromBound = Math.min(boundBalens, price);
    const fromBalens = price - fromBound;
    if (balens < fromBalens) return { ok: false, reason: 'insufficient-balens', orders };
    boundBalens -= fromBound;
    balens -= fromBalens;
  } else if (payType === 1) {
    if (balens < price) return { ok: false, reason: 'insufficient-balens', orders };
    balens -= price;
  } else {
    return { ok: false, reason: 'invalid-pay-type', orders };
  }

  const baseId = Math.max(1, Math.floor(Number(account.userId) || 1)) * 1000;
  const usedIds = new Set(orders.map((order) => order.orderId));
  let orderId = baseId + 1;
  while (usedIds.has(orderId)) orderId += 1;
  const order = { orderId, orderType: 1, remainTime: 0 };
  account.gameState = {
    ...gameState,
    balens,
    boundBalens,
    constructionTeamCount: orders.length + 1,
    constructionTeamIds: [...orders.map((entry) => entry.orderId), orderId],
  };
  return { ok: true, order, orders: [...orders, order], cost: price };
}

module.exports = {
  DEFAULT_CONSTRUCTION_TEAMS,
  MAX_CONSTRUCTION_TEAMS,
  constructionTeamOrders,
  ensureConstructionTeams,
  purchaseConstructionTeam,
};
