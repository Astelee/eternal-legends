'use strict';

const FATE_OPEN_GRADE = 40;
const FATE_STONE_SON_TYPE = 307;
const FATE_STONE_TEMPLATE_ID = 208024;
const FATE_SKILL_BASES = Object.freeze({ 2000: 2000, 3000: 2100 });
const FATE_UI_MAX_GRADE = 40;

function nonNegativeInt(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function normalizeFateWheelState(gameState = {}) {
  const stored = gameState && gameState.fate && typeof gameState.fate === 'object'
    ? gameState.fate : {};
  const gp = stored.gp && typeof stored.gp === 'object' ? stored.gp : {};
  return {
    gp: {
      2000: nonNegativeInt(gp[2000]),
      3000: nonNegativeInt(gp[3000]),
    },
    hide: Number(stored.hide) ? 1 : 0,
  };
}

function fateMaximumGrade({ upgradeRows, skillTemplatesByTypeAndGrade } = {}) {
  const rows = (Array.isArray(upgradeRows) ? upgradeRows : [])
    .filter((row) => Number(row && row.Types) === 26
      && Number.isSafeInteger(Number(row && row.Grades))
      && Number(row.Grades) > 0
      && Number(row.Data) > 0)
    .sort((left, right) => Number(left.Grades) - Number(right.Grades));
  let maximum = Math.min(FATE_UI_MAX_GRADE, rows.length);
  for (const [type, base] of Object.entries(FATE_SKILL_BASES)) {
    let supported = 0;
    for (let grade = 1; grade <= FATE_UI_MAX_GRADE; grade += 1) {
      if (skillTemplatesByTypeAndGrade && skillTemplatesByTypeAndGrade.has(`${type}:${grade}`)
        && Number(skillTemplatesByTypeAndGrade.get(`${type}:${grade}`).TemplateId) === base + grade) {
        supported = grade;
      } else break;
    }
    maximum = Math.min(maximum, supported);
  }
  return Math.max(0, maximum);
}

function fateGradeForGp(totalGp, { upgradeRows, maxGrade } = {}) {
  const rows = new Map((Array.isArray(upgradeRows) ? upgradeRows : [])
    .filter((row) => Number(row && row.Types) === 26)
    .map((row) => [Number(row.Grades), nonNegativeInt(row.Data)]));
  const cap = Math.max(0, Math.floor(Number(maxGrade) || 0));
  let gp = nonNegativeInt(totalGp);
  let grade = 0;
  while (grade < cap) {
    const nextCost = rows.get(grade + 1);
    if (!nextCost || gp < nextCost) break;
    gp -= nextCost;
    grade += 1;
  }
  return grade;
}

function fateWheelPayload(gameState, options = {}) {
  const state = normalizeFateWheelState(gameState);
  const maximumGrade = fateMaximumGrade(options);
  const fateInfo = Object.entries(FATE_SKILL_BASES).map(([rawType, base]) => {
    const fateTypes = Number(rawType);
    const totalGp = Math.min(state.gp[fateTypes], fateTotalGpCap(options, maximumGrade));
    const grades = fateGradeForGp(totalGp, { ...options, maxGrade: maximumGrade });
    return {
      templateId: base + grades,
      fateTypes,
      totalGp,
      grades,
      property1: '',
      property2: '',
      hide: state.hide,
      turnCount: 0,
    };
  });
  return {
    fateInfo,
    fateSkills: `${fateInfo.map((entry) => entry.templateId).join(',')},`,
  };
}

function fateTotalGpCap(options = {}, maxGrade = fateMaximumGrade(options)) {
  const rows = new Map((Array.isArray(options.upgradeRows) ? options.upgradeRows : [])
    .filter((row) => Number(row && row.Types) === 26)
    .map((row) => [Number(row.Grades), nonNegativeInt(row.Data)]));
  let total = 0;
  for (let grade = 1; grade <= maxGrade; grade += 1) total += rows.get(grade) || 0;
  return total;
}

function countFateStones(inventory, itemTemplates) {
  return (Array.isArray(inventory) ? inventory : []).reduce((total, entry) => {
    const template = itemTemplates && itemTemplates.get(Number(entry && entry.templateId));
    if (Number(entry && entry.templateId) !== FATE_STONE_TEMPLATE_ID
      || !template || Number(template.SonType) !== FATE_STONE_SON_TYPE
      || Number(entry && (entry.bagType ?? 1)) !== 1
      || Number(entry && entry.objectId) !== 0) return total;
    return total + nonNegativeInt(entry.count);
  }, 0);
}

function consumeFateStones(inventory, itemTemplates, requestedCount) {
  let remaining = requestedCount;
  const next = [];
  for (const entry of Array.isArray(inventory) ? inventory : []) {
    const template = itemTemplates && itemTemplates.get(Number(entry && entry.templateId));
    const isFateStone = Number(entry && entry.templateId) === FATE_STONE_TEMPLATE_ID
      && template && Number(template.SonType) === FATE_STONE_SON_TYPE
      && Number(entry && (entry.bagType ?? 1)) === 1
      && Number(entry && entry.objectId) === 0;
    if (remaining > 0 && isFateStone) {
      const count = nonNegativeInt(entry.count);
      const take = Math.min(count, remaining);
      remaining -= take;
      if (count > take) next.push({ ...entry, count: count - take });
    } else next.push(entry);
  }
  return remaining === 0 ? next : null;
}

function trainFateSkill(gameState, request, options = {}) {
  const state = normalizeFateWheelState(gameState);
  const playerGrade = Math.max(0, Math.floor(Number(options.playerGrade) || 0));
  const skillSonType = Math.floor(Number(request && request.skillSonType) || 0);
  const requestedCount = Math.floor(Number(request && request.useItemCount));
  if (playerGrade < FATE_OPEN_GRADE) return { ok: false, reason: 'fate-locked', state };
  if (!Object.hasOwn(FATE_SKILL_BASES, skillSonType)) {
    return { ok: false, reason: 'invalid-fate-type', state };
  }
  if (!Number.isSafeInteger(requestedCount) || requestedCount <= 0 || requestedCount > 10000) {
    return { ok: false, reason: 'invalid-count', state };
  }
  const maximumGrade = fateMaximumGrade(options);
  const currentGp = Math.min(state.gp[skillSonType], fateTotalGpCap(options, maximumGrade));
  const remainingGp = Math.max(0, fateTotalGpCap(options, maximumGrade) - currentGp);
  if (remainingGp <= 0) return { ok: false, reason: 'fate-grade-cap', state };
  const inventory = Array.isArray(gameState && gameState.inventory) ? gameState.inventory : [];
  const available = countFateStones(inventory, options.itemTemplates);
  if (requestedCount > available) return { ok: false, reason: 'insufficient-fate-stones', state, available };
  const consumed = Math.min(requestedCount, remainingGp);
  const nextInventory = consumeFateStones(inventory, options.itemTemplates, consumed);
  if (!nextInventory) return { ok: false, reason: 'insufficient-fate-stones', state, available };

  const beforeGrade = fateGradeForGp(currentGp, { ...options, maxGrade: maximumGrade });
  const nextFate = {
    ...state,
    gp: { ...state.gp, [skillSonType]: currentGp + consumed },
  };
  const nextGameState = {
    ...(gameState || {}),
    inventory: nextInventory,
    fate: nextFate,
  };
  const afterGrade = fateGradeForGp(nextFate.gp[skillSonType], {
    ...options,
    maxGrade: maximumGrade,
  });
  return {
    ok: true,
    changed: true,
    gameState: nextGameState,
    state: nextFate,
    consumed,
    available: available - consumed,
    skillSonType,
    beforeGrade,
    afterGrade,
    response: fateWheelPayload(nextGameState, options),
  };
}

function fateStatBonuses(gameState, options = {}) {
  const payload = fateWheelPayload(gameState, options);
  const flatStats = {};
  const percentStats = {};
  for (const entry of payload.fateInfo) {
    const template = options.skillTemplatesByTypeAndGrade
      && options.skillTemplatesByTypeAndGrade.get(`${entry.fateTypes}:${entry.grades}`);
    if (!template) continue;
    for (const row of options.skillPropertyRowsByTemplate
      && options.skillPropertyRowsByTemplate.get(Number(template.TemplateId)) || []) {
      const target = Number(row.AddType) === 0 ? percentStats
        : Number(row.AddType) === 1 ? flatStats : null;
      if (!target) continue;
      for (const key of options.statKeys || []) {
        const value = Number(row[key]);
        if (Number.isFinite(value) && value !== 0) target[key] = (target[key] || 0) + value;
      }
    }
  }
  return { flatStats, percentStats };
}

module.exports = {
  FATE_OPEN_GRADE,
  FATE_SKILL_BASES,
  FATE_STONE_SON_TYPE,
  FATE_STONE_TEMPLATE_ID,
  FATE_UI_MAX_GRADE,
  countFateStones,
  fateGradeForGp,
  fateMaximumGrade,
  fateStatBonuses,
  fateTotalGpCap,
  fateWheelPayload,
  normalizeFateWheelState,
  trainFateSkill,
};
