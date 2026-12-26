'use strict';

const { vipGradeForExperience } = require('./online-rewards');

const OFFICE_AFFAIRS_SON_TYPE = 901;
const CRYSTAL_FURNACE_SON_TYPE = 101;
const GOLD_IMPOSE_UNLOCK_GRADE = 14;
const STANDARD_GOLD_LEVIES_PER_DAY = 5;
const MAX_PROTO_INT = 0x7fffffff;

function nonNegativeInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(MAX_PROTO_INT, Math.floor(number)) : 0;
}

function parseCostList(value) {
  return String(value || '').split(',').map((part) => Number(part.trim()))
    .filter((amount) => Number.isSafeInteger(amount) && amount >= 0);
}

function serverDayKey(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return date.toISOString().slice(0, 10);
}

function templateForBuilding(building, templates) {
  return templates.find((row) => Number(row.TemplateId) === Number(building && building.templateId));
}

function buildingBySonType(buildings, templates, sonType) {
  return buildings.find((building) => Number(building.sonType || templateForBuilding(building, templates)?.SonType)
    === sonType);
}

function normalizeGoldLevyState(state = {}, buildingTemplates = [], now = new Date()) {
  const sourceState = state && typeof state === 'object' ? state : {};
  const buildings = Array.isArray(sourceState.buildings)
    ? sourceState.buildings.map((building) => ({ ...building })) : [];
  const office = buildingBySonType(buildings, buildingTemplates, OFFICE_AFFAIRS_SON_TYPE);
  const day = serverDayKey(now);
  const dayChanged = sourceState.goldLevyDay !== day;
  if (!office) {
    return {
      day,
      dayChanged,
      changed: false,
      buildings,
      office: null,
      gameState: { ...sourceState, buildings },
    };
  }

  const oldProperty1 = nonNegativeInt(office.property1);
  const oldProperty2 = nonNegativeInt(office.property2);
  const oldLevyNum = nonNegativeInt(office.levyNum);
  office.property1 = dayChanged ? 0 : Math.min(oldProperty1, STANDARD_GOLD_LEVIES_PER_DAY);
  office.property2 = STANDARD_GOLD_LEVIES_PER_DAY;
  office.levyNum = dayChanged ? 0 : oldLevyNum;
  const changed = dayChanged
    || oldProperty1 !== office.property1
    || oldProperty2 !== office.property2
    || oldLevyNum !== office.levyNum;
  return {
    day,
    dayChanged,
    changed,
    buildings,
    office,
    gameState: {
      ...sourceState,
      goldLevyDay: day,
      buildings,
    },
  };
}

function calculateGoldLevy({
  account,
  request,
  buildingTemplates = [],
  vipPrivilegeRows = [],
  vipGradeThresholds = [],
  innerLevyValue = '',
  vipInnerLevyValue = '',
  now = new Date(),
} = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'character-not-found' };
  const state = account.gameState;
  const normalized = normalizeGoldLevyState(state, buildingTemplates, now);
  const buildings = normalized.buildings;
  const office = normalized.office;
  if (!office) return { ok: false, reason: 'office-affairs-required' };

  const officeTemplate = templateForBuilding(office, buildingTemplates);
  const crystal = buildingBySonType(buildings, buildingTemplates, CRYSTAL_FURNACE_SON_TYPE);
  const crystalTemplate = crystal && templateForBuilding(crystal, buildingTemplates);
  const goldPerLevy = Math.max(0,
    6 * nonNegativeInt(officeTemplate && officeTemplate.Property1)
      + 3 * nonNegativeInt(crystalTemplate && crystalTemplate.Property1));
  const currentGold = nonNegativeInt(state.gold);
  if (goldPerLevy <= 0) return { ok: false, reason: 'levy-reward-not-configured' };
  if (Number(account.grade) < GOLD_IMPOSE_UNLOCK_GRADE) {
    return { ok: false, reason: 'grade-too-low', building: office };
  }

  const day = normalized.day;
  const dayChanged = normalized.dayChanged;
  const usedExtra = nonNegativeInt(office.levyNum);

  const op = Number(request && request.op);
  const result = {
    ok: false,
    reason: 'unsupported-operation',
    changed: dayChanged,
    buildings,
    building: office,
    gold: currentGold,
    balens: nonNegativeInt(state.balens),
    boundBalens: nonNegativeInt(state.boundBalens),
    goldAdded: 0,
    cost: 0,
    payType: Number(request && request.payType) || 0,
    leftImpose: nonNegativeInt(office.property1),
    maxImpose: nonNegativeInt(office.property2),
    payImpose: usedExtra,
    day,
  };

  if (op === 0) {
    const collected = nonNegativeInt(office.property1);
    const maximum = nonNegativeInt(office.property2);
    if (collected >= maximum) return { ...result, reason: 'no-standard-levy-ready' };
    office.property1 = collected + 1;
    result.ok = true;
    result.reason = null;
  } else if (op === 1) {
    const collected = nonNegativeInt(office.property1);
    const maximum = nonNegativeInt(office.property2);
    if (collected < maximum) return { ...result, reason: 'standard-levy-remains' };

    const innerCosts = parseCostList(innerLevyValue);
    const vipCosts = parseCostList(vipInnerLevyValue);
    const costs = [...innerCosts, ...vipCosts];
    const vipGp = nonNegativeInt(state.vipGp ?? state.vipExp);
    const vipGrade = vipGradeForExperience(vipGp, vipGradeThresholds);
    const vipExtraTries = vipPrivilegeRows
      .filter((row) => Number(row.type) === 36 && Number(row.grade) <= vipGrade)
      .reduce((maximumExtra, row) => Math.max(maximumExtra, nonNegativeInt(row.para1)), 0);
    const maxExtraTries = innerCosts.length + vipExtraTries;
    if (usedExtra >= maxExtraTries || usedExtra >= costs.length) {
      return { ...result, reason: 'daily-extra-levy-limit' };
    }

    const payType = Number(request && request.payType);
    if (payType !== 1 && payType !== 2) return { ...result, reason: 'invalid-pay-type' };
    const cost = costs[usedExtra];
    const wallet = payType === 1 ? 'boundBalens' : 'balens';
    const currentWallet = nonNegativeInt(state[wallet]);
    if (currentWallet < cost) return { ...result, reason: 'not-enough-balens' };
    result[wallet] = currentWallet - cost;
    result.cost = cost;
    office.levyNum = usedExtra + 1;
    result.ok = true;
    result.reason = null;
    result.payType = payType;
  } else {
    return result;
  }

  if (currentGold + goldPerLevy > MAX_PROTO_INT) return { ...result, ok: false, changed: dayChanged, reason: 'gold-limit' };
  result.gold = currentGold + goldPerLevy;
  result.goldAdded = goldPerLevy;
  result.leftImpose = nonNegativeInt(office.property1);
  result.maxImpose = nonNegativeInt(office.property2);
  result.payImpose = nonNegativeInt(office.levyNum);
  result.changed = true;
  result.gameState = {
    ...normalized.gameState,
    buildings,
    gold: result.gold,
    ...(result.payType === 1 ? { boundBalens: result.boundBalens } : {}),
    ...(result.payType === 2 ? { balens: result.balens } : {}),
  };
  return result;
}

module.exports = {
  CRYSTAL_FURNACE_SON_TYPE,
  GOLD_IMPOSE_UNLOCK_GRADE,
  OFFICE_AFFAIRS_SON_TYPE,
  STANDARD_GOLD_LEVIES_PER_DAY,
  calculateGoldLevy,
  normalizeGoldLevyState,
  serverDayKey,
};
