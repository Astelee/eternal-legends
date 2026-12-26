'use strict';

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function rowMap(rows) {
  return rows instanceof Map
    ? rows
    : new Map((Array.isArray(rows) ? rows : []).map((row) => [Number(row.TemplateId), row]));
}

function chooseWeighted(rows) {
  const weighted = rows.map((row) => ({ row, weight: positiveInt(row.TakeRandom) }))
    .filter((entry) => entry.weight > 0);
  const total = weighted.reduce((sum, entry) => sum + entry.weight, 0);
  if (!total) return null;
  let choice = Math.floor(Math.random() * total);
  for (const entry of weighted) {
    choice -= entry.weight;
    if (choice < 0) return entry.row;
  }
  return weighted[weighted.length - 1].row;
}

function chooseOne(rows) {
  if (!rows.length) return null;
  return rows[Math.floor(Math.random() * rows.length)];
}

function ensureSpecialState(account, pawnTemplate, specialTemplates) {
  const gameState = account.gameState || {};
  const states = gameState.pawnSpecialAbilities && typeof gameState.pawnSpecialAbilities === 'object'
    ? { ...gameState.pawnSpecialAbilities }
    : {};
  const key = String(Number(pawnTemplate.SonType));
  const current = states[key] && typeof states[key] === 'object' ? states[key] : {};
  const configuredDefault = String(pawnTemplate.DefaultSpecialTemps || '')
    .split(',').map((value) => positiveInt(value)).find((value) => value > 0) || 0;
  const defaultAbility = current.specialAbility || configuredDefault;
  const special = specialTemplates.get(Number(defaultAbility));
  const state = {
    specialAbility: Number(defaultAbility) || 0,
    tempSpecial: Number(current.tempSpecial) || 0,
    blessNum: positiveInt(current.blessNum),
  };
  if (special && Number(special.PawnMasterType) !== Number(pawnTemplate.MasterType)) {
    return { ok: false, reason: 'current-special-does-not-match-pawn-type' };
  }
  states[key] = state;
  account.gameState = { ...gameState, pawnSpecialAbilities: states };
  return { ok: true, states, key, state, special };
}

function persistState(account, states, key, state) {
  states[key] = {
    specialAbility: Number(state.specialAbility) || 0,
    tempSpecial: Number(state.tempSpecial) || 0,
    blessNum: positiveInt(state.blessNum),
  };
  account.gameState = { ...(account.gameState || {}), pawnSpecialAbilities: states };
}

function currentPawn(account, templateId, pawnTemplates) {
  const template = pawnTemplates.get(templateId);
  if (!template || Number(template.MasterType) < 1 || Number(template.MasterType) > 11
    || Number(template.Level) < 10) return null;
  const savedLevel = Number(account.gameState && account.gameState.troopLevels
    && account.gameState.troopLevels[String(Number(template.SonType))]);
  if (savedLevel && savedLevel !== templateId) return null;
  return template;
}

function ownedPawnCount(account, templateId) {
  const gameState = account.gameState || {};
  const stock = Array.isArray(gameState.troopStock) ? gameState.troopStock : [];
  const formations = Array.isArray(gameState.armyPawns) ? gameState.armyPawns : [];
  const countIn = (rows) => rows.reduce((total, entry) => {
    if (Number(entry && (entry.templateId ?? entry.tempateId)) !== templateId) return total;
    return total + positiveInt(entry.count ?? entry.ownPawns);
  }, 0);
  return countIn(stock) + countIn(formations);
}

function readPawnSpecialState(account, pawnTemplate, specialTemplates) {
  const gameState = account.gameState || {};
  const states = gameState.pawnSpecialAbilities && typeof gameState.pawnSpecialAbilities === 'object'
    ? gameState.pawnSpecialAbilities
    : {};
  const key = String(Number(pawnTemplate.SonType));
  const current = states[key] && typeof states[key] === 'object' ? states[key] : {};
  const configuredDefault = String(pawnTemplate.DefaultSpecialTemps || '')
    .split(',').map((value) => positiveInt(value)).find((value) => value > 0) || 0;
  const specialAbility = positiveInt(current.specialAbility) || configuredDefault;
  const special = specialTemplates.get(specialAbility);
  if (!special) return { ok: false, reason: 'pawn-special-template-missing' };
  if (Number(special.PawnMasterType) !== Number(pawnTemplate.MasterType)) {
    return { ok: false, reason: 'current-special-does-not-match-pawn-type' };
  }
  return {
    ok: true,
    key,
    special,
    state: {
      specialAbility,
      tempSpecial: positiveInt(current.tempSpecial),
      blessNum: positiveInt(current.blessNum),
    },
  };
}

function setCurrencyBalance(state, canonicalField, aliasField, balance) {
  state[canonicalField] = balance;
  if (state[aliasField] !== undefined) state[aliasField] = balance;
}

function applyPawnSpecialConversion(account, request, {
  pawnTemplates,
  specialTemplates,
  pointCost,
  goldCost,
  buildResponse,
}) {
  const sourceTemplateId = positiveInt(request && request.curPawnTempId);
  const targetTemplateId = positiveInt(request && request.tarPawnTempId);
  if (!sourceTemplateId || !targetTemplateId || sourceTemplateId === targetTemplateId) {
    return { ok: false, reason: 'invalid-pawn-conversion-pair' };
  }

  const sourcePawn = currentPawn(account, sourceTemplateId, pawnTemplates);
  const targetPawn = currentPawn(account, targetTemplateId, pawnTemplates);
  if (!sourcePawn || !targetPawn) return { ok: false, reason: 'conversion-requires-current-level-10-pawns' };
  if (Number(sourcePawn.SonType) === Number(targetPawn.SonType)) {
    return { ok: false, reason: 'conversion-requires-different-troop-types' };
  }
  if (!ownedPawnCount(account, sourceTemplateId) || !ownedPawnCount(account, targetTemplateId)) {
    return { ok: false, reason: 'conversion-requires-owned-pawns' };
  }

  const source = readPawnSpecialState(account, sourcePawn, specialTemplates);
  const target = readPawnSpecialState(account, targetPawn, specialTemplates);
  if (!source.ok) return { ...source, side: 'source' };
  if (!target.ok) return { ...target, side: 'target' };

  const sourceGrade = positiveInt(source.special.Grades);
  const targetGrade = positiveInt(target.special.Grades);
  if (!sourceGrade || !targetGrade || sourceGrade <= targetGrade) {
    return { ok: false, reason: 'source-special-level-must-be-higher' };
  }

  const convertedSpecial = [...specialTemplates.values()].find((row) =>
    Number(row.PawnMasterType) === Number(targetPawn.MasterType)
      && Number(row.MasterType) === Number(target.special.MasterType)
      && Number(row.Grades) === sourceGrade);
  if (!convertedSpecial) return { ok: false, reason: 'matching-destination-special-level-missing' };

  const payType = Math.floor(Number(request && request.payType) || 0);
  const costInPoints = positiveInt(pointCost);
  const costInGold = positiveInt(goldCost);
  const gameState = { ...(account.gameState || {}) };
  let currency = '';
  let spent = 0;

  if (payType === 1) {
    if (!costInPoints) return { ok: false, reason: 'pawn-conversion-point-cost-missing' };
    const balens = positiveInt(gameState.balens ?? gameState.point);
    if (balens < costInPoints) return { ok: false, reason: 'not-enough-balens' };
    setCurrencyBalance(gameState, 'balens', 'point', balens - costInPoints);
    currency = 'balens';
    spent = costInPoints;
  } else if (payType === 2) {
    if (!costInGold) return { ok: false, reason: 'pawn-conversion-gold-cost-missing' };
    const gold = positiveInt(gameState.gold);
    if (gold < costInGold) return { ok: false, reason: 'not-enough-gold' };
    gameState.gold = gold - costInGold;
    currency = 'gold';
    spent = costInGold;
  } else if (payType === 3) {
    if (!costInPoints) return { ok: false, reason: 'pawn-conversion-point-cost-missing' };
    let balens = positiveInt(gameState.balens ?? gameState.point);
    let boundBalens = positiveInt(gameState.boundBalens ?? gameState.giftToken);
    if (balens + boundBalens < costInPoints) return { ok: false, reason: 'not-enough-balens' };
    const boundSpent = Math.min(boundBalens, costInPoints);
    boundBalens -= boundSpent;
    balens -= costInPoints - boundSpent;
    setCurrencyBalance(gameState, 'boundBalens', 'giftToken', boundBalens);
    setCurrencyBalance(gameState, 'balens', 'point', balens);
    currency = 'bound-balens-first';
    spent = costInPoints;
  } else {
    return { ok: false, reason: 'unsupported-pawn-conversion-pay-type' };
  }

  const states = account.gameState && account.gameState.pawnSpecialAbilities
    && typeof account.gameState.pawnSpecialAbilities === 'object'
    ? { ...account.gameState.pawnSpecialAbilities }
    : {};
  states[target.key] = {
    ...target.state,
    specialAbility: Number(convertedSpecial.TemplateId),
    // The blessing counter advances the next grade of the old ability. A
    // successful grade conversion starts the new grade's counter at zero.
    blessNum: 0,
  };
  account.gameState = { ...gameState, pawnSpecialAbilities: states };

  return {
    ok: true,
    sourceTemplateId,
    targetTemplateId,
    sourceSonType: Number(sourcePawn.SonType),
    targetSonType: Number(targetPawn.SonType),
    sourceSpecialTemplateId: Number(source.special.TemplateId),
    targetSpecialTemplateId: Number(target.special.TemplateId),
    convertedSpecialTemplateId: Number(convertedSpecial.TemplateId),
    sourceGrade,
    previousTargetGrade: targetGrade,
    convertedGrade: Number(convertedSpecial.Grades),
    currency,
    spent,
    response: buildResponse(account, targetPawn),
  };
}

function applyPawnSpecialRequest(account, operation, request, {
  pawnTemplates,
  specialTemplates,
  blessingRows,
  comprehendGoldCost,
  buildResponse,
}) {
  const templateId = positiveInt(request && request.templateId);
  const pawnTemplate = currentPawn(account, templateId, pawnTemplates);
  if (!pawnTemplate) return { ok: false, reason: 'pawn-special-requires-current-level-10-pawn' };

  const resolved = ensureSpecialState(account, pawnTemplate, specialTemplates);
  if (!resolved.ok) return resolved;
  const { states, key } = resolved;
  let state = { ...resolved.state };
  const current = specialTemplates.get(state.specialAbility);
  if (!current) return { ok: false, reason: 'current-special-template-missing' };

  if (operation === 'save') {
    const candidate = specialTemplates.get(state.tempSpecial);
    if (!candidate) return { ok: false, reason: 'no-pending-special-to-save' };
    if (Number(candidate.PawnMasterType) !== Number(pawnTemplate.MasterType)) {
      return { ok: false, reason: 'pending-special-does-not-match-pawn-type' };
    }
    state.specialAbility = Number(candidate.TemplateId);
    state.tempSpecial = 0;
    state.blessNum = 0;
    persistState(account, states, key, state);
    return { ok: true, operation, templateId, sonType: Number(pawnTemplate.SonType), response: buildResponse(account, pawnTemplate) };
  }

  if (operation !== 'comprehend') return { ok: false, reason: 'unknown-pawn-special-operation' };
  const grade = Number(current.Grades);
  const pending = specialTemplates.get(state.tempSpecial);
  if (pending && Number(pending.Grades) > grade) {
    return { ok: false, reason: 'better-pending-special-must-be-saved-first' };
  }

  let attempts = request.quick ? 10 : 1;
  let threshold = 0;
  if (grade < 10) {
    const thresholdRow = blessingRows.get(grade);
    threshold = positiveInt(thresholdRow && thresholdRow.Data);
    if (!threshold) return { ok: false, reason: 'pawn-special-blessing-threshold-missing' };
    if (request.quick) {
      // PawnSpecialAbilityFrame displays the quick-roll price for
      // min(10, threshold - blessNum + 1) attempts. The extra attempt is the
      // roll after the configured number of accumulated failures.
      attempts = Math.min(10, Math.max(1, threshold - state.blessNum + 1));
    }
  }
  const costPerAttempt = positiveInt(comprehendGoldCost);
  const goldCost = costPerAttempt * attempts;
  const gameState = account.gameState || {};
  const availableGold = positiveInt(gameState.gold);
  if (!costPerAttempt) return { ok: false, reason: 'pawn-special-cost-config-missing' };
  if (availableGold < goldCost) return { ok: false, reason: 'not-enough-gold' };

  if (grade >= 10) {
    // Max grade ends the grade-up/pity progression, but the client still lets
    // players use Enlighten to roll a different level-10 specialty. The
    // release assigns no TakeRandom weight to grade-10 rows, so select from
    // the troop's level-10 specialties directly and keep the existing pity
    // count unchanged.
    const maxGradeRows = [...specialTemplates.values()].filter((row) =>
      Number(row.PawnMasterType) === Number(pawnTemplate.MasterType)
        && Number(row.Grades) === 10
        && Number(row.TemplateId) !== Number(current.TemplateId));
    if (!maxGradeRows.length) return { ok: false, reason: 'pawn-special-max-grade-reroll-pool-empty' };

    const rerollRows = maxGradeRows.filter((row) => Number(row.TemplateId) !== state.tempSpecial);
    const selectableRows = rerollRows.length ? rerollRows : maxGradeRows;
    let candidate = null;
    for (let index = 0; index < attempts; index += 1) {
      candidate = chooseOne(selectableRows);
      if (!candidate) return { ok: false, reason: 'pawn-special-max-grade-reroll-failed' };
    }

    state.tempSpecial = Number(candidate.TemplateId);
    account.gameState = { ...gameState, gold: availableGold - goldCost };
    persistState(account, states, key, state);
    return {
      ok: true,
      operation,
      templateId,
      sonType: Number(pawnTemplate.SonType),
      candidateTemplateId: state.tempSpecial,
      candidateGrade: 10,
      attempts,
      goldSpent: goldCost,
      blessNum: state.blessNum,
      response: buildResponse(account, pawnTemplate),
    };
  }

  const rollPool = [...specialTemplates.values()].filter((row) =>
    Number(row.PawnMasterType) === Number(pawnTemplate.MasterType)
      && positiveInt(row.TakeRandom) > 0);
  if (!rollPool.length) return { ok: false, reason: 'pawn-special-roll-table-empty' };

  let candidate = null;
  let blessNum = state.blessNum;
  for (let index = 0; index < attempts; index += 1) {
    blessNum += 1;
    if (blessNum > threshold) {
      const nextGradeRows = [...specialTemplates.values()].filter((row) =>
        Number(row.PawnMasterType) === Number(pawnTemplate.MasterType)
          && Number(row.Grades) === grade + 1);
      candidate = chooseOne(nextGradeRows);
      if (!candidate) return { ok: false, reason: 'pawn-special-pity-grade-missing' };
      blessNum = 0;
    } else {
      candidate = chooseWeighted(rollPool);
      if (!candidate) return { ok: false, reason: 'pawn-special-roll-selection-failed' };
    }
    if (!state.tempSpecial
      || Number(candidate.Grades) > Number(specialTemplates.get(state.tempSpecial)?.Grades || 0)) {
      state.tempSpecial = Number(candidate.TemplateId);
    }
  }

  state.blessNum = blessNum;
  account.gameState = { ...gameState, gold: availableGold - goldCost };
  persistState(account, states, key, state);
  return {
    ok: true,
    operation,
    templateId,
    sonType: Number(pawnTemplate.SonType),
    candidateTemplateId: state.tempSpecial,
    candidateGrade: Number(specialTemplates.get(state.tempSpecial)?.Grades || 0),
    attempts,
    goldSpent: goldCost,
    blessNum,
    response: buildResponse(account, pawnTemplate),
  };
}

module.exports = { applyPawnSpecialConversion, applyPawnSpecialRequest };
