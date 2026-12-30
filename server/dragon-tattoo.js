'use strict';

const TATTOO_OPEN_GRADE = 55;
const TATTOO_HOLE_COUNT = 8;
const TATTOO_BASIC_ITEM = 208052;
const TATTOO_ADVANCED_ITEM = 208053;
const TATTOO_CURRENCY_COST = 75;
const TATTOO_CORE_MAX = 8;
const EMPTY_PROPERTY = -1;

const PROPERTY_STAT_KEYS = Object.freeze({
  1: 'Power',
  2: 'Agility',
  3: 'Intellect',
  4: 'Physique',
  5: 'Captain',
});

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

function nonNegativeInt(value) {
  return Math.max(0, int(value));
}

function propertyRecord(addProperty = EMPTY_PROPERTY, addingValue = 0,
  reduceProperty = EMPTY_PROPERTY, reduceValue = 0, stage = 1) {
  return {
    addProperty: int(addProperty, EMPTY_PROPERTY),
    addingValue: nonNegativeInt(addingValue),
    reduceProperty: int(reduceProperty, EMPTY_PROPERTY),
    reduceValue: Math.min(0, int(reduceValue)),
    stage: Math.max(1, int(stage, 1)),
  };
}

function emptyHole(hole) {
  return { hole, active: propertyRecord(), candidate: null };
}

function normalizeProperty(value, previous) {
  if (!value || typeof value !== 'object') return previous;
  return propertyRecord(
    value.addProperty ?? value.OldAddProperty ?? previous.addProperty,
    value.addingValue ?? value.OldAddingValue ?? previous.addingValue,
    value.reduceProperty ?? value.OldReduceProperty ?? previous.reduceProperty,
    value.reduceValue ?? value.OldReduceValue ?? previous.reduceValue,
    value.stage ?? value.OldStage ?? previous.stage,
  );
}

function normalizeTattooState(gameState = {}) {
  const stored = gameState && gameState.dragonTattoo && typeof gameState.dragonTattoo === 'object'
    ? gameState.dragonTattoo : {};
  const storedHoles = Array.isArray(stored.holes) ? stored.holes : [];
  const holes = Array.from({ length: TATTOO_HOLE_COUNT }, (_, index) => {
    const source = storedHoles.find((entry) => int(entry && (entry.hole ?? entry.index), -1) === index);
    if (!source) return emptyHole(index);
    const legacyActive = propertyRecord(
      source.OldAddProperty, source.OldAddingValue,
      source.OldReduceProperty, source.OldReduceValue, source.OldStage,
    );
    const active = normalizeProperty(source.active, legacyActive);
    let candidate = null;
    if (source.candidate && typeof source.candidate === 'object') {
      candidate = normalizeProperty(source.candidate, propertyRecord());
    } else if (Number(source.NewAddProperty) >= 0 || Number(source.NewReduceProperty) >= 0) {
      candidate = propertyRecord(
        source.NewAddProperty, source.NewAddingValue,
        source.NewReduceProperty, source.NewReduceValue, source.NewStage,
      );
    }
    return { hole: index, active, candidate };
  });
  return {
    coreStep: Math.min(TATTOO_CORE_MAX, Math.max(1, int(stored.coreStep, 1))),
    holes,
  };
}

function parseWeightedProperties(value, fallback) {
  const entries = String(value || '').split('|').map((part) => {
    const [rawId, rawWeight] = part.split(',');
    return { id: int(rawId, -1), weight: nonNegativeInt(rawWeight) };
  }).filter((entry) => entry.id >= 1 && entry.id <= 5 && entry.weight > 0);
  return entries.length ? entries : fallback;
}

function weightedProperty(value, fallback, rng = Math.random) {
  const entries = parseWeightedProperties(value, fallback);
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  let pick = Math.max(0, Math.min(0.999999999, Number(rng()) || 0)) * total;
  for (const entry of entries) {
    pick -= entry.weight;
    if (pick < 0) return entry.id;
  }
  return entries[entries.length - 1].id;
}

function tattooLimits(options = {}) {
  const values = String(options.config && options.config.get('Tattoo_Class_Proterty_Value_Max') || '')
    .split(',').map((value) => nonNegativeInt(value)).filter((value) => value > 0);
  return values.length ? values : [50, 120, 210, 320, 450, 600, 750, 900];
}

function tattooUpgradeGrades(options = {}) {
  const values = String(options.config && options.config.get('Tattoo_Upgrade_Grade') || '')
    .split(',').map((value) => nonNegativeInt(value)).filter((value) => value > 0);
  return values.length ? values : [55, 55, 60, 65, 70, 75, 80];
}

function tattooMaxForStep(step, options = {}) {
  const limits = tattooLimits(options);
  return limits[Math.min(limits.length - 1, Math.max(0, int(step, 1) - 1))] || 0;
}

function tattooFullHoleCount(state, options = {}) {
  const maximum = tattooMaxForStep(state.coreStep, options);
  return state.holes.filter((hole) => hole.active.addingValue >= maximum).length;
}

function tattooResponse(state, opType = 1, previousState = null) {
  return {
    opType: int(opType),
    param1: state.coreStep,
    holeInfo: state.holes.map((hole, index) => {
      const active = hole.active || propertyRecord();
      const previous = previousState && previousState.holes[index]
        ? previousState.holes[index].active : active;
      const transition = Number(opType) === 2 || Number(opType) === 6;
      const shownNew = transition ? active : (hole.candidate || propertyRecord());
      const old = transition ? previous : active;
      return {
        hole: index,
        OldAddProperty: old.addProperty,
        OldAddingValue: old.addingValue,
        OldReduceProperty: old.reduceProperty,
        OldReduceValue: old.reduceValue,
        OldStage: old.stage,
        NewAddProperty: shownNew.addProperty,
        NewAddingValue: shownNew.addingValue,
        NewReduceProperty: shownNew.reduceProperty,
        NewReduceValue: shownNew.reduceValue,
        NewStage: shownNew.stage,
      };
    }),
  };
}

function countTattooMaterial(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : []).reduce((total, entry) => {
    if (Number(entry && entry.templateId) !== templateId
      || Number(entry && (entry.bagType ?? 1)) !== 1
      || Number(entry && entry.objectId) !== 0) return total;
    return total + nonNegativeInt(entry.count);
  }, 0);
}

function consumeTattooMaterial(inventory, templateId, count) {
  let remaining = count;
  const next = [];
  for (const entry of Array.isArray(inventory) ? inventory : []) {
    const isMaterial = Number(entry && entry.templateId) === templateId
      && Number(entry && (entry.bagType ?? 1)) === 1
      && Number(entry && entry.objectId) === 0;
    if (isMaterial && remaining > 0) {
      const available = nonNegativeInt(entry.count);
      const consumed = Math.min(available, remaining);
      remaining -= consumed;
      if (available > consumed) next.push({ ...entry, count: available - consumed });
    } else next.push(entry);
  }
  return remaining === 0 ? next : null;
}

function randomIncrease(maximum, rng = Math.random) {
  const cap = Math.max(1, int(maximum, 1));
  const raw = Number(rng());
  const unit = Number.isFinite(raw) ? Math.max(0, Math.min(0.999999999, raw)) : 0;
  return 1 + Math.floor(unit * cap);
}

function nextAttribute(current, maxValue, options = {}, rng = Math.random, mode = 'upgrade', stage = current.stage) {
  const config = options.config || new Map();
  const configuredBasis = Number(config.get('Tattoo_Hight_MultiplicativeBasis'));
  const increaseRatio = Number.isFinite(configuredBasis) && configuredBasis > 0
    ? Math.min(1, configuredBasis / 100) : 0.2;
  const positiveWeights = config.get('Tattoo_Property_Random');
  const negativeWeights = config.get('Tattoo_Reduce_Property_Random');
  const refining = mode === 'refine';
  const addProperty = refining || current.addProperty < 1
    ? weightedProperty(positiveWeights, [1, 2, 3, 4, 5].map((id) => ({ id, weight: 1 })), rng)
    : current.addProperty;
  const reduceProperty = refining || current.reduceProperty < 1
    ? weightedProperty(negativeWeights, [1, 2, 3, 5].map((id) => ({ id, weight: 1 })), rng)
    : current.reduceProperty;
  if (refining) {
    return propertyRecord(addProperty, current.addingValue, reduceProperty, current.reduceValue, stage);
  }
  const maxPositiveIncrease = Math.max(1, Math.ceil((maxValue - current.addingValue) * increaseRatio));
  const maxNegativeIncrease = Math.max(1, Math.ceil((maxValue - Math.abs(current.reduceValue)) * increaseRatio));
  const positiveIncrease = mode === 'advanced' ? 10 : randomIncrease(maxPositiveIncrease, rng);
  const negativeIncrease = mode === 'advanced' ? 10 : randomIncrease(maxNegativeIncrease, rng);
  const addingValue = Math.min(maxValue, current.addingValue + positiveIncrease);
  const reduceValue = -Math.min(maxValue, Math.abs(current.reduceValue) + negativeIncrease);
  return propertyRecord(
    addProperty,
    addingValue,
    reduceProperty,
    reduceValue,
    stage,
  );
}

function applyTattooRequest(gameState, request, options = {}) {
  const state = normalizeTattooState(gameState);
  const opType = int(request && request.opType, 0);
  const holeIndex = int(request && request.param2, -1);
  const playerGrade = nonNegativeInt(options.playerGrade);
  const inventory = Array.isArray(gameState && gameState.inventory) ? gameState.inventory : [];
  const fail = (reason, extra = {}) => ({ ok: false, reason, state, ...extra });
  if (opType === 1) {
    return { ok: true, changed: false, state, response: tattooResponse(state, opType) };
  }
  if (opType === 2 || opType === 6) {
    if (playerGrade < TATTOO_OPEN_GRADE) return fail('tattoo-locked');
    if (holeIndex < 0 || holeIndex >= TATTOO_HOLE_COUNT) return fail('invalid-hole');
    const itemId = opType === 2 ? TATTOO_BASIC_ITEM : TATTOO_ADVANCED_ITEM;
    const consume = String(options.config && options.config.get('Tattoo_consume') || '208052,10');
    const configuredCount = consume.split(',')[1];
    const cost = Math.max(1, nonNegativeInt(configuredCount));
    const available = countTattooMaterial(inventory, itemId);
    if (available < cost) return fail('insufficient-tattoo-material', { available, required: cost });
    const currentHole = state.holes[holeIndex];
    const currentMax = tattooMaxForStep(state.coreStep, options);
    if ((opType === 2 || opType === 6) && currentHole.active.addingValue >= currentMax) {
      return fail('tattoo-attribute-max', { maximum: currentMax });
    }
    const nextInventory = consumeTattooMaterial(inventory, itemId, cost);
    const next = { ...state, holes: state.holes.map((hole) => ({
      ...hole, active: hole.hole === holeIndex
        ? nextAttribute(hole.active, currentMax, options, options.rng,
          opType === 6 ? 'advanced' : 'upgrade', state.coreStep)
        : hole.active,
      candidate: hole.hole === holeIndex ? null : hole.candidate,
    })) };
    const nextGameState = { ...(gameState || {}), inventory: nextInventory, dragonTattoo: next };
    return {
      ok: true, changed: true, inventoryChanged: true, state: next,
      gameState: nextGameState, consumedItemId: itemId, consumedCount: cost,
      response: tattooResponse(next, opType, state),
    };
  }
  if (opType === 7) {
    if (playerGrade < TATTOO_OPEN_GRADE) return fail('tattoo-locked');
    if (holeIndex < 0 || holeIndex >= TATTOO_HOLE_COUNT) return fail('invalid-hole');
    const stateBalances = gameState || {};
    const price = nonNegativeInt(options.config && options.config.get('Tattoo_refresh_price'))
      || TATTOO_CURRENCY_COST;
    const payType = int(request && request.materialPayType);
    const bound = nonNegativeInt(stateBalances.boundBalens ?? stateBalances.giftToken);
    const balens = nonNegativeInt(stateBalances.balens ?? stateBalances.point);
    let nextBalances = { ...stateBalances };
    let boundSpent = 0;
    let balensSpent = 0;
    if (payType === 2) {
      boundSpent = Math.min(bound, price);
      balensSpent = price - boundSpent;
      if (balens < balensSpent) return fail('insufficient-balens', { required: price });
      if (stateBalances.boundBalens !== undefined) nextBalances.boundBalens = bound - boundSpent;
      if (stateBalances.giftToken !== undefined) nextBalances.giftToken = bound - boundSpent;
    } else {
      balensSpent = price;
      if (balens < price) return fail('insufficient-balens', { required: price });
    }
    if (stateBalances.balens !== undefined || balensSpent) nextBalances.balens = balens - balensSpent;
    if (stateBalances.point !== undefined && balensSpent) nextBalances.point = balens - balensSpent;
    const next = { ...state, holes: state.holes.map((hole) => ({
      ...hole,
      candidate: hole.hole === holeIndex
        ? nextAttribute(hole.active, tattooMaxForStep(state.coreStep, options), options, options.rng,
          'refine', hole.active.stage)
        : hole.candidate,
    })) };
    const nextGameState = { ...nextBalances, dragonTattoo: next };
    return {
      ok: true, changed: true, currencyChanged: Boolean(balensSpent || boundSpent),
      balensSpent, boundSpent, state: next, gameState: nextGameState,
      response: tattooResponse(next, opType),
    };
  }
  if (opType === 3 || opType === 5) {
    if (holeIndex < 0 || holeIndex >= TATTOO_HOLE_COUNT) return fail('invalid-hole');
    const next = { ...state, holes: state.holes.map((hole) => {
      if (hole.hole !== holeIndex) return hole;
      if (opType === 3 && !hole.candidate) return hole;
      return {
        ...hole,
        active: opType === 3 ? hole.candidate : hole.active,
        candidate: null,
      };
    }) };
    const nextGameState = { ...(gameState || {}), dragonTattoo: next };
    return {
      ok: true, changed: true, state: next, gameState: nextGameState,
      response: tattooResponse(next, opType),
    };
  }
  if (opType === 4) {
    const grades = tattooUpgradeGrades(options);
    const requiredGrade = grades[state.coreStep - 1];
    if (state.coreStep >= tattooLimits(options).length || state.coreStep >= TATTOO_CORE_MAX
      || !requiredGrade) return fail('tattoo-core-max');
    if (playerGrade < requiredGrade) return fail('tattoo-core-grade-required', { requiredGrade });
    const requiredHoles = Math.max(3, Math.ceil((requiredGrade - TATTOO_OPEN_GRADE) / 5) + 3);
    const fullHoles = tattooFullHoleCount(state, options);
    if (fullHoles < requiredHoles) return fail('tattoo-core-holes-required', { requiredHoles, fullHoles });
    const nextCoreStep = state.coreStep + 1;
    const next = {
      ...state,
      coreStep: nextCoreStep,
      holes: state.holes.map((hole) => ({
        ...hole,
        active: { ...hole.active, stage: nextCoreStep },
      })),
    };
    const nextGameState = { ...(gameState || {}), dragonTattoo: next };
    return { ok: true, changed: true, state: next, gameState: nextGameState,
      response: tattooResponse(next, opType) };
  }
  return fail('unsupported-tattoo-operation');
}

function dragonTattooStatBonuses(gameState) {
  const state = normalizeTattooState(gameState);
  const flatStats = {};
  for (const hole of state.holes) {
    const active = hole.active;
    const addKey = PROPERTY_STAT_KEYS[active.addProperty];
    const reduceKey = PROPERTY_STAT_KEYS[active.reduceProperty];
    if (addKey) flatStats[addKey] = (flatStats[addKey] || 0) + active.addingValue;
    if (reduceKey) flatStats[reduceKey] = (flatStats[reduceKey] || 0) + active.reduceValue;
  }
  return flatStats;
}

module.exports = {
  EMPTY_PROPERTY,
  PROPERTY_STAT_KEYS,
  TATTOO_ADVANCED_ITEM,
  TATTOO_BASIC_ITEM,
  TATTOO_CURRENCY_COST,
  TATTOO_HOLE_COUNT,
  TATTOO_OPEN_GRADE,
  applyTattooRequest,
  countTattooMaterial,
  dragonTattooStatBonuses,
  normalizeTattooState,
  tattooMaxForStep,
  tattooResponse,
};
