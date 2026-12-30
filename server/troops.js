'use strict';

const { itemBuffPopulationBonusPercent } = require('./item-buffs');

const MAX_REQUESTED_PAWNS = 10000;

function nonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.floor(number);
}

function emptyPawnProperties() {
  return Array.from({ length: 6 }, () => ({
    tempData: 0,
    effect_Per: 0,
    effect_Data: 0,
    bag_Per: 0,
    bag_Data: 0,
    star_Per: 0,
    star_Data: 0,
    powcard_Per: 0,
    powcard_Data: 0,
    skill_Per: 0,
    skill_Data: 0,
    base_Join: 0,
  }));
}

function templateMap(templates) {
  return templates instanceof Map
    ? templates
    : new Map((Array.isArray(templates) ? templates : [])
      .map((row) => [Number(row.TemplateId), row]));
}

function currentPawnTemplate(account, sonType, pawnTemplates) {
  const templates = templateMap(pawnTemplates);
  const matching = [...templates.values()]
    .filter((template) => Number(template.SonType) === Number(sonType));
  if (!matching.length) return null;

  const savedId = Number(account && account.gameState && account.gameState.troopLevels
    && account.gameState.troopLevels[String(Number(sonType))]);
  const saved = templates.get(savedId);
  if (saved && Number(saved.SonType) === Number(sonType)) return saved;

  const ownedIds = [
    ...availableTroopCounts(account).map((entry) => entry.templateId),
    ...assignedTroops(account).map((entry) => entry.templateId),
  ];
  const owned = ownedIds.map((id) => templates.get(id))
    .filter((template) => template && Number(template.SonType) === Number(sonType))
    .sort((left, right) => Number(right.Level) - Number(left.Level));
  if (owned.length) return owned[0];

  return matching.sort((left, right) => Number(left.Level) - Number(right.Level))[0];
}

function pawnInfo(account, pawnTemplate, count, site = 0, fightPos = 0) {
  const gameState = account && account.gameState || {};
  const pawnSpecialAbilities = gameState.pawnSpecialAbilities
    && typeof gameState.pawnSpecialAbilities === 'object'
    ? gameState.pawnSpecialAbilities
    : {};
  const savedSpecial = pawnSpecialAbilities[String(Number(pawnTemplate.SonType))] || {};
  const configuredSpecial = String(pawnTemplate.DefaultSpecialTemps || '')
    .split(',').map((value) => value.trim()).find((value) => /^\d+$/.test(value) && Number(value) > 0);
  return {
    id: Number(pawnTemplate.TemplateId),
    armyId: Number(account.userId),
    sites: site,
    sonType: Number(pawnTemplate.SonType) || 0,
    tempateId: Number(pawnTemplate.TemplateId),
    ownPawns: Math.max(0, Math.floor(Number(count) || 0)),
    pawnLive: emptyPawnProperties(),
    fightPos: Number(fightPos) || 0,
    specialTempIds: String(savedSpecial.specialAbility || configuredSpecial || ''),
    comprehednTempIds: String(savedSpecial.tempSpecial || ''),
    blessNum: nonNegativeInt(savedSpecial.blessNum),
  };
}

function availableTroopCounts(account) {
  const stored = Array.isArray(account && account.gameState && account.gameState.troopStock)
    ? account.gameState.troopStock
    : [];
  return stored
    .map((entry) => ({ templateId: Number(entry.templateId), count: nonNegativeInt(entry.count) }))
    .filter((entry) => entry.templateId > 0 && entry.count > 0);
}

function hasRequiredBuilding(buildings, requiredTemplateId, buildingTemplates) {
  if (!Number(requiredTemplateId)) return true;
  const templates = templateMap(buildingTemplates);
  if (templates.size === 0) {
    return (Array.isArray(buildings) ? buildings : [])
      .some((building) => Number(building && building.templateId) === Number(requiredTemplateId));
  }
  const required = templates.get(Number(requiredTemplateId));
  if (!required) return false;
  return (Array.isArray(buildings) ? buildings : []).some((building) => {
    const current = templates.get(Number(building && building.templateId));
    return current
      && Number(current.SonType) === Number(required.SonType)
      && Number(current.BuildingGrade) >= Number(required.BuildingGrade);
  });
}

function assignedTroops(account) {
  const stored = Array.isArray(account && account.gameState && account.gameState.armyPawns)
    ? account.gameState.armyPawns
    : [];
  return stored
    .map((entry) => ({ site: Number(entry.site) || 0, templateId: Number(entry.templateId), count: nonNegativeInt(entry.count) }))
    .filter((entry) => entry.templateId > 0 && entry.count > 0);
}

function troopStockPayload(account, pawnTemplates, includeTemplateIds = []) {
  const templates = templateMap(pawnTemplates);
  const included = new Set((Array.isArray(includeTemplateIds) ? includeTemplateIds : [])
    .map(Number).filter((id) => Number.isInteger(id) && id > 0));
  const stock = new Map(availableTroopCounts(account)
    .map(({ templateId, count }) => [templateId, count]));
  const tombstones = [...included].filter((templateId) => !stock.has(templateId))
    .map((templateId) => [templateId, 0]);
  return [...tombstones, ...stock].flatMap(([templateId, count]) => {
    const template = templates.get(templateId);
    return template && (count > 0 || included.has(templateId))
      ? [pawnInfo(account, template, count)]
      : [];
  });
}

function unlockedRecruitTemplateIds(account, pawnTemplates, buildingTemplates) {
  const templates = templateMap(pawnTemplates);
  const buildings = Array.isArray(account && account.gameState && account.gameState.buildings)
    ? account.gameState.buildings
    : [];
  const troopTypes = new Set([...templates.values()]
    .filter((template) => Number(template.MasterType) >= 1
      && Number(template.MasterType) <= 11)
    .map((template) => Number(template.SonType)));

  return [...troopTypes].flatMap((sonType) => {
    const current = currentPawnTemplate(account, sonType, templates);
    return current && hasRequiredBuilding(buildings, current.NeedBuilding, buildingTemplates)
      ? [Number(current.TemplateId)]
      : [];
  }).sort((left, right) => left - right);
}

function armyTroopPayload(account, pawnTemplates, allowRecruitSlot = true, buildingTemplates = []) {
  const templates = templateMap(pawnTemplates);
  const formation = account && account.gameState && account.gameState.armyFightPositions || {};
  const pawnFightPos = Number(formation.pawnPos) || 0;
  const assigned = assignedTroops(account).flatMap(({ site, templateId, count }, index) => {
    const template = templates.get(templateId);
    return template ? [pawnInfo(account, template, count, site, index === 0 ? pawnFightPos : 0)] : [];
  });
  if (assigned.length) return assigned;
  if (!allowRecruitSlot) return [];

  // The bundled ArmyInfoControl only unlocks the Barracks "recruitable"
  // state after it reads an armyPawn row. Include the empty starter slot so
  // a new player can choose Lancers before owning any troops.
  const buildings = Array.isArray(account && account.gameState && account.gameState.buildings)
    ? account.gameState.buildings
    : [];
  const recruitable = [...templates.values()]
    .filter((template) => Number(template.MasterType) === 1
      && Number(template.TemplateId) === Number(currentPawnTemplate(
        account, template.SonType, templates,
      )?.TemplateId)
      && hasRequiredBuilding(buildings, template.NeedBuilding, buildingTemplates))
    .sort((left, right) => Number(left.TemplateId) - Number(right.TemplateId))[0];
  return recruitable ? [pawnInfo(account, recruitable, 0, 0)] : [];
}

// Housing capacity from the SonType 1201 buildings, raised by an active
// Population Expansion Scroll (item buff 2005, grade = percent, 24 h).
// The third argument is the account's gameState; without it the plain
// building total is returned, as before.
function maximumPopulation(buildings, buildingTemplates, gameState = null) {
  const templates = templateMap(buildingTemplates);
  const base = (Array.isArray(buildings) ? buildings : []).reduce((total, building) => {
    const template = templates.get(Number(building && building.templateId));
    if (Number(template && template.SonType) !== 1201) return total;
    return total + nonNegativeInt(template.Property2);
  }, 0);
  if (!base) return 0;
  const bonus = itemBuffPopulationBonusPercent(gameState || {});
  return bonus > 0 ? Math.floor(base * (100 + bonus) / 100) : base;
}

function updateRecruitQuestProgress(account, pawnTemplate, count, questConditions) {
  const gameState = account.gameState || {};
  const progress = gameState.questProgress || {};
  const active = Array.isArray(progress.active) ? progress.active.map((entry) => ({
    ...entry,
    conditions: Array.isArray(entry.conditions) ? [...entry.conditions] : [0, 0, 0, 0],
  })) : [];
  let changed = false;
  for (const entry of active) {
    const id = Number(entry.templateId);
    const rows = (Array.isArray(questConditions) ? questConditions : [])
      .filter((row) => Number(row.TemplateId) === id && Number(row.CondictionType) === 3);
    for (const condition of rows) {
      if (Number(condition.Para1) !== Number(pawnTemplate.MasterType)) continue;
      const index = Math.max(0, Number(condition.CondictionID) - 1);
      const needed = nonNegativeInt(condition.Para2);
      if (index > 3 || !needed) continue;
      const previous = nonNegativeInt(entry.conditions[index]);
      const next = Math.min(needed, previous + count);
      if (next !== previous) {
        entry.conditions[index] = next;
        changed = true;
      }
    }
  }
  if (changed) account.gameState = { ...gameState, questProgress: { ...progress, active } };
  return changed;
}

function recruitPawn(account, request, pawnTemplates, buildingTemplates, questConditions = []) {
  const templates = templateMap(pawnTemplates);
  const buildingsByTemplate = templateMap(buildingTemplates);
  const templateId = Number(request && request.tempateId);
  const count = Number(request && request.ownPawns);
  const template = templates.get(templateId);
  if (!template || !Number.isInteger(count) || count < 1 || count > MAX_REQUESTED_PAWNS) {
    return { ok: false, reason: 'invalid-recruit-request' };
  }
  const currentTemplate = currentPawnTemplate(account, template.SonType, templates);
  if (!currentTemplate || Number(currentTemplate.TemplateId) !== templateId) {
    return { ok: false, reason: 'pawn-level-not-unlocked' };
  }
  if (Number(template.NeedTime) > 0) return { ok: false, reason: 'recruitment-queue-not-supported' };

  const gameState = account.gameState || {};
  const buildings = Array.isArray(gameState.buildings) ? gameState.buildings : [];
  const requiredBuildingId = Number(template.NeedBuilding) || 0;
  if (!hasRequiredBuilding(buildings, requiredBuildingId, buildingsByTemplate)) {
    return { ok: false, reason: 'required-building-missing' };
  }

  const requiredPopulation = nonNegativeInt(template.NeedPopulation) * count;
  const currentPopulation = nonNegativeInt(gameState.curPopulation ?? gameState.population);
  const populationCap = maximumPopulation(buildings, buildingsByTemplate, gameState);
  if (requiredPopulation && (!populationCap || currentPopulation + requiredPopulation > populationCap)) {
    return { ok: false, reason: 'not-enough-population-capacity' };
  }

  const goldCost = nonNegativeInt(template.GoldConsume) * count;
  const crystalsCost = nonNegativeInt(template.CrystalsConsume) * count;
  const gold = nonNegativeInt(gameState.gold);
  const crystals = nonNegativeInt(gameState.crystals);
  if (gold < goldCost) return { ok: false, reason: 'not-enough-gold' };
  if (crystals < crystalsCost) return { ok: false, reason: 'not-enough-crystals' };

  const stock = new Map(availableTroopCounts(account).map((entry) => [entry.templateId, entry.count]));
  stock.set(templateId, (stock.get(templateId) || 0) + count);
  const troopStock = [...stock].filter(([, amount]) => amount > 0)
    .map(([id, amount]) => ({ templateId: id, count: amount }));
  const totals = { ...(gameState.troopRecruitmentTotals || {}) };
  totals[templateId] = nonNegativeInt(totals[templateId]) + count;
  account.gameState = {
    ...gameState,
    troopStock,
    troopRecruitmentTotals: totals,
    gold: gold - goldCost,
    crystals: crystals - crystalsCost,
    curPopulation: currentPopulation + requiredPopulation,
  };
  const questProgressed = updateRecruitQuestProgress(account, template, count, questConditions);
  return {
    ok: true,
    templateId,
    count,
    goldSpent: goldCost,
    crystalsSpent: crystalsCost,
    populationAdded: requiredPopulation,
    questProgressed,
  };
}

function upgradePawn(account, request, pawnTemplates, upgradeCostTemplates, buildingTemplates) {
  const templates = templateMap(pawnTemplates);
  const upgradeCosts = templateMap(upgradeCostTemplates);
  const buildingsByTemplate = templateMap(buildingTemplates);
  const templateId = Number(request && request.tempateId);
  const current = templates.get(templateId);
  if (!current || !Number.isInteger(templateId)) {
    return { ok: false, reason: 'invalid-pawn-upgrade-request' };
  }

  const active = currentPawnTemplate(account, current.SonType, templates);
  if (!active || Number(active.TemplateId) !== templateId) {
    return { ok: false, reason: 'stale-pawn-level' };
  }
  const nextId = Number(current.NextLevelTemplateId) || 0;
  const next = templates.get(nextId);
  if (!next || Number(next.SonType) !== Number(current.SonType)
    || Number(next.Level) <= Number(current.Level)) {
    return { ok: false, reason: 'max-pawn-level' };
  }

  const costRow = upgradeCosts.get(nextId);
  if (!costRow || Number(costRow.Types) !== 1) {
    return { ok: false, reason: 'pawn-upgrade-cost-missing' };
  }
  const goldCost = nonNegativeInt(costRow.Data);
  const gameState = account.gameState || {};
  const availableGold = nonNegativeInt(gameState.gold);
  if (availableGold < goldCost) return { ok: false, reason: 'not-enough-gold' };

  // PawnLevelUpWnd compares the next pawn level against the current Barracks
  // grade. If that building is present, enforce the same gate on the server.
  const requiredBuildingId = Number(next.NeedBuilding) || Number(current.NeedBuilding) || 0;
  const requiredBuilding = buildingsByTemplate.get(requiredBuildingId);
  const currentBuildings = Array.isArray(gameState.buildings) ? gameState.buildings : [];
  const barracks = requiredBuilding && currentBuildings
    .map((building) => ({ building, template: buildingsByTemplate.get(Number(building.templateId)) }))
    .find(({ template }) => Number(template && template.SonType) === Number(requiredBuilding.SonType));
  if (barracks && Number(next.Level) > Number(barracks.template.BuildingGrade)) {
    return { ok: false, reason: 'barracks-level-too-low' };
  }

  const sonType = Number(current.SonType);
  let reserveCount = 0;
  const troopStock = [];
  for (const entry of availableTroopCounts(account)) {
    const ownedTemplate = templates.get(entry.templateId);
    if (Number(ownedTemplate && ownedTemplate.SonType) === sonType) reserveCount += entry.count;
    else troopStock.push(entry);
  }
  if (reserveCount > 0) troopStock.push({ templateId: nextId, count: reserveCount });

  const armyPawns = assignedTroops(account).map((entry) => {
    const ownedTemplate = templates.get(entry.templateId);
    if (Number(ownedTemplate && ownedTemplate.SonType) !== sonType) return entry;
    return { ...entry, templateId: nextId };
  });
  const troopLevels = {
    ...(gameState.troopLevels && typeof gameState.troopLevels === 'object'
      ? gameState.troopLevels
      : {}),
    [String(sonType)]: nextId,
  };
  account.gameState = {
    ...gameState,
    gold: availableGold - goldCost,
    troopLevels,
    troopStock,
    armyPawns,
  };
  const response = pawnInfo(account, next, reserveCount);
  return {
    ok: true,
    templateId: nextId,
    previousTemplateId: templateId,
    sonType,
    level: Number(next.Level),
    goldSpent: goldCost,
    reserveCount,
    formationChanged: armyPawns.some((entry) => Number(entry.templateId) === nextId),
    response,
    armyPawn: armyTroopPayload(account, templates, false, buildingsByTemplate),
    stock: troopStockPayload(account, templates, [templateId]),
  };
}

function editArmyPawn(account, request, pawnTemplates, buildingTemplates = []) {
  const templates = templateMap(pawnTemplates);
  const site = Number(request && request.sites);
  const templateId = Number(request && request.tempateId);
  const count = Number(request && request.ownPawns);
  if (site !== 0 || !Number.isInteger(count) || count < 0 || count > MAX_REQUESTED_PAWNS) {
    return { ok: false, reason: 'invalid-army-edit' };
  }
  if (count > 0 && !templates.has(templateId)) return { ok: false, reason: 'unknown-pawn-template' };

  const gameState = account.gameState || {};
  const oldArmy = assignedTroops(account);
  const old = oldArmy.find((entry) => entry.site === site);
  const stock = new Map(availableTroopCounts(account).map((entry) => [entry.templateId, entry.count]));
  if (old) stock.set(old.templateId, (stock.get(old.templateId) || 0) + old.count);
  if (count > 0 && (stock.get(templateId) || 0) < count) {
    return { ok: false, reason: 'not-enough-recruited-pawns' };
  }
  if (count > 0) stock.set(templateId, stock.get(templateId) - count);
  const armyPawns = oldArmy.filter((entry) => entry.site !== site);
  if (count > 0) armyPawns.push({ site, templateId, count });
  account.gameState = {
    ...gameState,
    troopStock: [...stock].filter(([, amount]) => amount > 0)
      .map(([id, amount]) => ({ templateId: id, count: amount })),
    armyPawns,
  };
  return {
    ok: true,
    armyPawn: armyTroopPayload(account, templates, true, buildingTemplates),
    stock: troopStockPayload(account, templates),
  };
}

function dismissPawn(account, request, pawnTemplates) {
  const templates = templateMap(pawnTemplates);
  const templateId = Number(request && request.tempateId);
  const count = Number(request && request.ownPawns);
  const template = templates.get(templateId);
  if (!template || !Number.isInteger(count) || count < 1 || count > MAX_REQUESTED_PAWNS) {
    return { ok: false, reason: 'invalid-dismiss-request' };
  }

  const gameState = account.gameState || {};
  const stock = new Map(availableTroopCounts(account).map((entry) => [entry.templateId, entry.count]));
  const formations = assignedTroops(account);
  const available = (stock.get(templateId) || 0)
    + formations.filter((entry) => entry.templateId === templateId)
      .reduce((total, entry) => total + entry.count, 0);
  if (count > available) return { ok: false, reason: 'not-enough-owned-pawns' };

  // The native dismissal request names a troop type, not a site. Dismiss
  // unassigned reserves first, then remove any remainder from the formation.
  let remaining = count;
  const reserveCount = stock.get(templateId) || 0;
  const reserveDismissed = Math.min(reserveCount, remaining);
  if (reserveDismissed) {
    const nextReserve = reserveCount - reserveDismissed;
    if (nextReserve > 0) stock.set(templateId, nextReserve);
    else stock.delete(templateId);
    remaining -= reserveDismissed;
  }

  let formationDismissed = 0;
  const nextFormations = formations.map((entry) => {
    if (entry.templateId !== templateId || remaining <= 0) return entry;
    const removed = Math.min(entry.count, remaining);
    formationDismissed += removed;
    remaining -= removed;
    return { ...entry, count: entry.count - removed };
  }).filter((entry) => entry.count > 0);

  const populationRemoved = nonNegativeInt(template.NeedPopulation) * count;
  const population = nonNegativeInt(gameState.curPopulation ?? gameState.population);
  account.gameState = {
    ...gameState,
    troopStock: [...stock].map(([id, amount]) => ({ templateId: id, count: amount })),
    armyPawns: nextFormations,
    curPopulation: Math.max(0, population - populationRemoved),
  };
  return {
    ok: true,
    templateId,
    count,
    reserveDismissed,
    formationDismissed,
    formationChanged: formationDismissed > 0,
    populationRemoved,
    armyPawn: armyTroopPayload(account, templates, false),
    stock: troopStockPayload(account, templates, [templateId]),
  };
}

function recruitQuestComplete(account, questId, questConditions) {
  const entry = (account.gameState && account.gameState.questProgress && account.gameState.questProgress.active || [])
    .find((candidate) => Number(candidate.templateId) === Number(questId));
  if (!entry) return false;
  const rows = (Array.isArray(questConditions) ? questConditions : [])
    .filter((row) => Number(row.TemplateId) === Number(questId) && Number(row.CondictionType) === 3);
  return rows.length > 0 && rows.every((row) => {
    const index = Number(row.CondictionID) - 1;
    return index >= 0 && nonNegativeInt(entry.conditions && entry.conditions[index]) >= nonNegativeInt(row.Para2);
  });
}

module.exports = {
  armyTroopPayload,
  dismissPawn,
  editArmyPawn,
  maximumPopulation,
  pawnInfo,
  recruitPawn,
  recruitQuestComplete,
  troopStockPayload,
  unlockedRecruitTemplateIds,
  upgradePawn,
};
