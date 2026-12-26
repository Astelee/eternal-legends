'use strict';

const MAX_CURRENCY = 0x7fffffff;
const VIP_FREE_BUILDING_QUICK_TYPE = 9;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function remainingOrderSeconds(order, nowMs) {
  return Math.max(0, Math.ceil(((Number(order && order.completeAt) || 0) - nowMs) / 1000));
}

function orderQuickSnapshot(orders, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  return (Array.isArray(orders) ? orders : []).map((order) => ({
    orderId: int(order && order.orderId),
    orderType: int(order && order.orderType),
    remainTime: remainingOrderSeconds(order, now),
  }));
}

function hasVipFreeBuildingQuick(vipGrade, vipPrivilegeRows) {
  const grade = Math.max(0, int(vipGrade));
  return grade > 0 && (Array.isArray(vipPrivilegeRows) ? vipPrivilegeRows : []).some((row) => (
    int(row && row.type) === VIP_FREE_BUILDING_QUICK_TYPE
      && int(row && row.grade) > 0
      && int(row && row.grade) <= grade
      && int(row && row.para1) !== 0
  ));
}

function quickBuildingOrders(account, request, {
  pricePerTenMinutes = 2,
  vipGrade = 0,
  vipPrivilegeRows = [],
  nowMs = Date.now(),
} = {}) {
  const gameState = account && account.gameState && typeof account.gameState === 'object'
    ? account.gameState : {};
  const sourceOrders = Array.isArray(gameState.buildingOrders) ? gameState.buildingOrders : [];
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  const orderId = int(request && request.orderId, -1);
  const paymentIndex = int(request && request.index, -1);
  const current = orderQuickSnapshot(sourceOrders, now);
  const requestedOrderInfo = orderId === 0
    ? sourceOrders.filter((order) => int(order && order.orderType) === 1
      && Number(order && order.completeAt) > now)
    : sourceOrders.filter((order) => int(order && order.orderId) === orderId
      && Number(order && order.completeAt) > now);
  const orderInfo = orderQuickSnapshot(requestedOrderInfo, now);

  const reject = (reason, extra = {}) => ({
    ok: false,
    reason,
    orderInfo,
    ...extra,
  });

  if (!account || !Number.isInteger(orderId) || orderId < 0) return reject('invalid-order-id');
  if (![0, 1, 2].includes(paymentIndex)) return reject('invalid-payment-index');
  const activeOrders = sourceOrders.filter((order) => (
    Number(order && order.completeAt) > now
      && order.operation === 'upgrade'
      && [1, 2].includes(int(order && order.orderType))
  ));
  const targets = orderId === 0
    ? activeOrders.filter((order) => int(order.orderType) === 1)
    : activeOrders.filter((order) => int(order.orderId) === orderId);
  if (!targets.length) return reject('no-active-order', { orderInfo: orderId === 0 ? [] : orderInfo });

  const configuredPrice = int(pricePerTenMinutes, -1);
  if (configuredPrice < 0) return reject('invalid-quick-price');
  const billableUnits = targets.reduce((total, order) => (
    total + Math.ceil(remainingOrderSeconds(order, now) / 600)
  ), 0);
  const costUnits = paymentIndex === 0 ? 0 : billableUnits;
  const cost = costUnits * configuredPrice;
  if (!Number.isSafeInteger(cost) || cost > MAX_CURRENCY) return reject('quick-price-out-of-range');

  if (paymentIndex === 0 && !hasVipFreeBuildingQuick(vipGrade, vipPrivilegeRows)) {
    return reject('vip-free-quick-locked');
  }

  let balens = Math.max(0, Math.min(MAX_CURRENCY, int(gameState.balens ?? gameState.point)));
  let boundBalens = Math.max(0, Math.min(MAX_CURRENCY, int(gameState.boundBalens ?? gameState.giftToken)));
  if (paymentIndex === 1) {
    if (balens < cost) return reject('insufficient-balens', { cost });
    balens -= cost;
  } else if (paymentIndex === 2) {
    const fromBound = Math.min(boundBalens, cost);
    const fromBalens = cost - fromBound;
    if (balens < fromBalens) return reject('insufficient-balens', { cost });
    boundBalens -= fromBound;
    balens -= fromBalens;
  }

  const targetIds = new Set(targets.map((order) => int(order.orderId)));
  const buildingOrders = sourceOrders.map((order) => targetIds.has(int(order && order.orderId))
    ? { ...order, completeAt: now }
    : order);
  return {
    ok: true,
    orderIds: [...targetIds],
    cost,
    costUnits,
    paymentIndex,
    orderInfo: targets.map((order) => ({
      orderId: int(order.orderId),
      orderType: int(order.orderType),
      remainTime: 0,
    })),
    gameState: {
      ...gameState,
      balens,
      boundBalens,
      buildingOrders,
    },
    previous: {
      balens: Math.max(0, int(gameState.balens ?? gameState.point)),
      boundBalens: Math.max(0, int(gameState.boundBalens ?? gameState.giftToken)),
    },
  };
}

module.exports = {
  VIP_FREE_BUILDING_QUICK_TYPE,
  hasVipFreeBuildingQuick,
  orderQuickSnapshot,
  quickBuildingOrders,
};
