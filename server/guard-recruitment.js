'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { consumeCosts, parsePairs, weightedPick } = require('./rare-weapons');

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function normalizeGuardDrawInfo(gameState, controls = [], nowMs = Date.now()) {
  const saved = Array.isArray(gameState && gameState.guardDrawInfo)
    ? gameState.guardDrawInfo : [];
  const byTemplate = new Map(saved.filter((entry) => entry && int(entry.templateId) > 0)
    .map((entry) => [int(entry.templateId), entry]));
  const now = new Date(Number(nowMs) || Date.now());
  return controls.filter((control) => int(control && control.Open) === 1)
    .map((control) => {
      const templateId = int(control.TemplateId);
      const entry = byTemplate.get(templateId) || {};
      const lastFreeDraw = Math.max(0, int(entry.freeTime));
      const lastFreeDate = lastFreeDraw ? new Date(lastFreeDraw * 1000) : null;
      const freeTime = int(control.FreeReset) === 1 && lastFreeDate
        && lastFreeDate.getFullYear() === now.getFullYear()
        && lastFreeDate.getMonth() === now.getMonth()
        && lastFreeDate.getDate() === now.getDate()
        ? lastFreeDraw : 0;
      return {
        templateId,
        hadDrawTimes: Math.max(0, int(entry.hadDrawTimes)),
        freeTime,
      };
    });
}

function guardRecruitmentSnapshot(gameState, controls = []) {
  return normalizeGuardDrawInfo(gameState, controls);
}

function parseGuarantees(control) {
  const guarantees = new Map(parsePairs(control && control.Assurance)
    .map(({ first, second }) => [first, second]));
  for (const { first, second } of parsePairs(control && control.PityCounter)) {
    guarantees.set(first, Math.min(guarantees.get(first) || second, second));
  }
  return [...guarantees].map(([poolId, threshold]) => ({ poolId, threshold }))
    .sort((left, right) => right.poolId - left.poolId);
}

function fail(reason, info, inventory = []) {
  return { ok: false, reason, info, inventory };
}

function performGuardRecruitmentOperation(account, request, config = {}) {
  const gameState = account && account.gameState || {};
  const controls = (config.controls || []).filter((row) => int(row && row.Type) === 1);
  const info = normalizeGuardDrawInfo(gameState, controls, config.now);
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory.map((entry) => ({ ...entry })) : [];
  if (!account || int(account.grade) < 70) return fail('level-locked', info, inventory);

  const templateId = int(request && request.templateId);
  const control = controls.find((row) => int(row.TemplateId) === templateId && int(row.Open) === 1);
  if (!control) return fail('draw-unavailable', info, inventory);
  const operation = int(request && request.op);
  if (operation !== 1) return fail('unsupported-operation', info, inventory);

  const requestedTimes = int(request && request.drawTimes);
  const drawTimes = requestedTimes === 10 ? 10 : (requestedTimes === 0 || requestedTimes === 1 ? 1 : 0);
  if (!drawTimes) return fail('unsupported-draw-count', info, inventory);
  if (templateId === 1 && !(gameState.questProgress && Array.isArray(gameState.questProgress.completed)
    && gameState.questProgress.completed.includes(963))) {
    return fail('quest-unlock-incomplete', info, inventory);
  }

  const existingInfo = info.find((entry) => entry.templateId === templateId);
  const oldCount = existingInfo ? existingInfo.hadDrawTimes : 0;
  const useFreeDraw = drawTimes === 1 && int(control.FreeReset) === 1
    && !(existingInfo && existingInfo.freeTime);
  const costs = useFreeDraw ? [] : parsePairs(control.Cost).map(({ first, second }) => ({
    itemId: first,
    count: second * drawTimes,
  }));
  const consumed = consumeCosts(inventory, costs);
  if (!consumed.ok) return fail(consumed.reason, info, inventory);

  const rewardRows = new Map((config.gachaSets || []).map((row) => [int(row.TemplateId), row]));
  const rewardWeights = parsePairs(control.GachaBox)
    .map(({ first, second }) => ({ templateId: first, weight: second }));
  const poolWeights = parsePairs(control.PoolRandom)
    .map(({ first, second }) => ({ poolId: first, weight: second }));
  const guarantees = parseGuarantees(control);
  const savedCounters = gameState.guardDrawPityCounters
    && gameState.guardDrawPityCounters[String(templateId)] || {};
  const pityCounters = { ...savedCounters };
  const random = typeof config.random === 'function' ? config.random : Math.random;
  const working = { ...account, gameState: { ...gameState, inventory: consumed.inventory } };
  const drops = [];
  const records = [];
  const awards = new Map();
  const nowMs = Number(config.now) || Date.now();
  const drawTime = Math.floor(nowMs / 1000);

  for (let index = 0; index < drawTimes; index += 1) {
    const dueGuarantee = guarantees.find(({ poolId, threshold }) => (
      int(pityCounters[String(poolId)]) + 1 >= threshold
    ));
    const selectedPool = dueGuarantee
      ? { poolId: dueGuarantee.poolId }
      : weightedPick(poolWeights, random);
    if (!selectedPool) return fail('draw-reward-config-invalid', info, inventory);
    const choice = weightedPick(rewardWeights.filter((entry) => (
      int(rewardRows.get(entry.templateId)?.PoolId) === int(selectedPool.poolId)
    )), random);
    const reward = choice && rewardRows.get(choice.templateId);
    if (!reward || int(reward.ItemId) <= 0 || int(reward.Data) <= 0
      || !config.itemTemplates || !config.itemTemplates.has(int(reward.ItemId))) {
      return fail('draw-reward-config-invalid', info, inventory);
    }

    const drop = { itemId: int(reward.ItemId), count: int(reward.Data) };
    const granted = grantCampaignDrop(
      working,
      drop,
      config.itemTemplates,
      config.bagCapacity,
    );
    if (!granted.ok) return fail(granted.reason, info, inventory);
    drops.push(drop);
    awards.set(drop.itemId, (awards.get(drop.itemId) || 0) + drop.count);
    records.push({
      templateId: drop.itemId,
      count: drop.count,
      drawTime,
      groupId: int(reward.PoolId),
    });

    for (const { poolId } of guarantees) {
      const key = String(poolId);
      pityCounters[key] = int(pityCounters[key]) + 1;
    }
    const selectedKey = String(int(reward.PoolId));
    if (Object.prototype.hasOwnProperty.call(pityCounters, selectedKey)) pityCounters[selectedKey] = 0;
  }

  const nextInfo = info.map((entry) => entry.templateId === templateId
    ? {
      ...entry,
      hadDrawTimes: oldCount + drawTimes,
      ...(useFreeDraw ? { freeTime: drawTime } : {}),
    }
    : entry);
  const history = [
    ...(Array.isArray(gameState.guardDrawRecords) ? gameState.guardDrawRecords : []),
    ...records,
  ].slice(-100);
  const countersByBanner = {
    ...(gameState.guardDrawPityCounters || {}),
    [String(templateId)]: pityCounters,
  };

  return {
    ok: true,
    action: 'draw',
    drawTimes,
    info: nextInfo,
    records: history,
    awards: [...awards].map(([itemId, count]) => ({ templateId: itemId, count })),
    drops,
    inventory: working.gameState.inventory,
    pityCounters: countersByBanner,
  };
}

module.exports = {
  normalizeGuardDrawInfo,
  guardRecruitmentSnapshot,
  performGuardRecruitmentOperation,
};
