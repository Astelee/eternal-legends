'use strict';

function upgradeBuildingImmediately(
  buildings,
  request,
  buildingTemplates,
  playerGrade,
  gold,
  crystals = 0,
  constructionOrders = [],
  nowMs = Date.now(),
  activeBuildingOrders = [],
  technologyQueue = null,
  vipConstructionCooldownReduction = 0,
) {
  const currentBuildings = Array.isArray(buildings) ? buildings.map((building) => ({ ...building })) : [];
  const buildingId = Number(request && request.buildingId);
  if (!Number.isInteger(buildingId) || buildingId <= 0) {
    return { ok: false, reason: 'invalid-building-id', buildings: currentBuildings };
  }
  const index = currentBuildings.findIndex((building) => Number(building.buildingId) === buildingId);
  if (index < 0) return { ok: false, reason: 'building-not-found', buildings: currentBuildings };

  const templates = buildingTemplates instanceof Map
    ? buildingTemplates
    : new Map((Array.isArray(buildingTemplates) ? buildingTemplates : [])
      .map((template) => [Number(template.TemplateId), template]));
  const current = currentBuildings[index];
  const template = templates.get(Number(current.templateId));
  const nextTemplateId = Number(template && template.NextGradeTemplateId);
  const nextTemplate = templates.get(nextTemplateId);
  if (!nextTemplateId || !nextTemplate) {
    return { ok: false, reason: 'max-building-grade', buildings: currentBuildings };
  }
  if (Math.max(1, Number(playerGrade) || 1) < Math.max(1, Number(nextTemplate.PlayerGrades) || 1)) {
    return { ok: false, reason: 'player-grade-too-low', buildings: currentBuildings };
  }

  if (Number(nextTemplate.SonType) !== 901) {
    const townHall = currentBuildings.find((building) => {
      const buildingTemplate = templates.get(Number(building.templateId));
      return Number(building.sonType || (buildingTemplate && buildingTemplate.SonType)) === 901;
    });
    const townHallTemplate = townHall && templates.get(Number(townHall.templateId));
    const townHallGrade = Number(townHallTemplate && townHallTemplate.BuildingGrade) || 0;
    const targetGrade = Number(nextTemplate.BuildingGrade) || 0;
    if (!townHallGrade) {
      return { ok: false, reason: 'town-hall-required', buildings: currentBuildings };
    }
    if (targetGrade > townHallGrade) {
      return {
        ok: false,
        reason: 'town-hall-level-cap',
        townHallGrade,
        targetGrade,
        buildings: currentBuildings,
      };
    }
  }

  const prerequisiteTemplateId = Number(nextTemplate.PreTemplateId) || 0;
  if (prerequisiteTemplateId > 0) {
    const prerequisiteTemplate = templates.get(prerequisiteTemplateId);
    const hasPrerequisite = prerequisiteTemplate && currentBuildings.some((building) => {
      const currentTemplate = templates.get(Number(building.templateId));
      return Number(building.sonType || (currentTemplate && currentTemplate.SonType))
          === Number(prerequisiteTemplate.SonType)
        && Number(currentTemplate && currentTemplate.BuildingGrade)
          >= Number(prerequisiteTemplate.BuildingGrade);
    });
    if (!hasPrerequisite) {
      return { ok: false, reason: 'building-prerequisite-required', buildings: currentBuildings };
    }
  }

  if ((Array.isArray(activeBuildingOrders) ? activeBuildingOrders : []).some((order) => (
    Number(order.buildingId) === buildingId
  ))) {
    return { ok: false, reason: 'building-already-upgrading', buildings: currentBuildings };
  }

  const goldCost = Math.max(0, Math.floor(Number(nextTemplate.GoldConsume) || 0));
  const crystalCost = Math.max(0, Math.floor(Number(nextTemplate.CrystalsConsume) || 0));
  const availableGold = Math.max(0, Math.floor(Number(gold) || 0));
  const availableCrystals = Math.max(0, Math.floor(Number(crystals) || 0));
  if (availableGold < goldCost) return { ok: false, reason: 'not-enough-gold', buildings: currentBuildings };
  if (availableCrystals < crystalCost) return { ok: false, reason: 'not-enough-crystals', buildings: currentBuildings };

  const rawUpgradeTime = Math.max(0, Math.ceil(Number(nextTemplate.UpgradeTime) || 0));
  // VIP Construction Cooldown (prerogative type 29) shaves seconds off the
  // build time. VIP 9+ grants 999999s, making every upgrade instant.
  const vipReduction = Math.max(0, Math.floor(Number(vipConstructionCooldownReduction) || 0));
  const upgradeTime = Math.max(0, rawUpgradeTime - vipReduction);
  if (upgradeTime > 0) {
    const startedAt = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
    const isTechnology = [13, 14].includes(Number(nextTemplate.MasterType));
    if (isTechnology && (Array.isArray(activeBuildingOrders) ? activeBuildingOrders : []).some((order) => (
      Number(order.orderType) === 2 && Number(order.completeAt) > startedAt
    ))) {
      return { ok: false, reason: 'technology-queue-busy', buildings: currentBuildings };
    }
    const availableOrder = isTechnology
      ? technologyQueue
      : (Array.isArray(constructionOrders) ? constructionOrders : [])
        .find((order) => Number(order.remainTime) <= 0 && Number(order.orderId) > 0);
    if (!availableOrder) {
      return {
        ok: false,
        reason: isTechnology ? 'no-technology-queue' : 'no-free-construction-team',
        buildings: currentBuildings,
      };
    }
    const order = {
      orderId: Number(availableOrder.orderId),
      orderType: isTechnology ? 2 : 1,
      remainTime: upgradeTime,
      operation: 'upgrade',
      buildingId,
      sourceTemplateId: Number(current.templateId),
      targetTemplateId: nextTemplateId,
      startedAt,
      completeAt: startedAt + upgradeTime * 1000,
    };
    return {
      ok: true,
      queued: true,
      buildings: currentBuildings,
      building: current,
      template: nextTemplate,
      order,
      gold: availableGold - goldCost,
      crystals: availableCrystals - crystalCost,
      goldSpent: goldCost,
      crystalsSpent: crystalCost,
    };
  }

  currentBuildings[index] = {
    ...current,
    templateId: nextTemplateId,
    sonType: Number(nextTemplate.SonType) || Number(current.sonType) || 0,
  };
  return {
    ok: true,
    buildings: currentBuildings,
    building: currentBuildings[index],
    template: nextTemplate,
    gold: availableGold - goldCost,
    crystals: availableCrystals - crystalCost,
    goldSpent: goldCost,
    crystalsSpent: crystalCost,
  };
}

function completeDueBuildingOrders(account, buildingTemplates, nowMs = Date.now()) {
  if (!account) return { changed: false, completed: [] };
  const gameState = account.gameState || {};
  const orders = Array.isArray(gameState.buildingOrders) ? gameState.buildingOrders : [];
  if (!orders.length) return { changed: false, completed: [] };
  const templates = buildingTemplates instanceof Map
    ? buildingTemplates
    : new Map((Array.isArray(buildingTemplates) ? buildingTemplates : [])
      .map((template) => [Number(template.TemplateId), template]));
  const buildings = Array.isArray(gameState.buildings)
    ? gameState.buildings.map((building) => ({ ...building }))
    : [];
  const remainingOrders = [];
  const completed = [];
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();

  for (const order of orders) {
    const completeAt = Number(order && order.completeAt) || 0;
    if (completeAt <= 0 || completeAt > now || order.operation !== 'upgrade') {
      remainingOrders.push(order);
      continue;
    }
    const buildingIndex = buildings.findIndex((building) => (
      Number(building.buildingId) === Number(order.buildingId)
    ));
    const template = templates.get(Number(order.targetTemplateId));
    if (buildingIndex < 0 || !template) {
      remainingOrders.push(order);
      continue;
    }
    const before = buildings[buildingIndex];
    if (Number(before.templateId) !== Number(order.sourceTemplateId)) {
      remainingOrders.push(order);
      continue;
    }
    const sourceTemplate = templates.get(Number(before.templateId));
    const isTownHall = Number(before.sonType || (sourceTemplate && sourceTemplate.SonType)) === 901;
    if (!isTownHall) {
      const townHall = buildings.find((building) => {
        const buildingTemplate = templates.get(Number(building.templateId));
        return Number(building.sonType || (buildingTemplate && buildingTemplate.SonType)) === 901;
      });
      const townHallTemplate = townHall && templates.get(Number(townHall.templateId));
      const townHallGrade = Number(townHallTemplate && townHallTemplate.BuildingGrade) || 0;
      if (Number(template.BuildingGrade) > townHallGrade) {
        remainingOrders.push(order);
        continue;
      }
    }
    const prerequisiteTemplateId = Number(template.PreTemplateId) || 0;
    if (prerequisiteTemplateId > 0) {
      const prerequisiteTemplate = templates.get(prerequisiteTemplateId);
      const hasPrerequisite = prerequisiteTemplate && buildings.some((building) => {
        const currentTemplate = templates.get(Number(building.templateId));
        return Number(building.sonType || (currentTemplate && currentTemplate.SonType))
            === Number(prerequisiteTemplate.SonType)
          && Number(currentTemplate && currentTemplate.BuildingGrade)
            >= Number(prerequisiteTemplate.BuildingGrade);
      });
      if (!hasPrerequisite) {
        remainingOrders.push(order);
        continue;
      }
    }
    buildings[buildingIndex] = {
      ...before,
      templateId: Number(template.TemplateId),
      sonType: Number(template.SonType) || Number(before.sonType) || 0,
    };
    completed.push({ order, building: buildings[buildingIndex], template });
  }

  if (!completed.length) return { changed: false, completed: [] };
  account.gameState = {
    ...gameState,
    buildings,
    buildingOrders: remainingOrders,
  };
  return { changed: true, completed };
}

function createBuildingImmediately(buildings, request, buildingTemplates, playerGrade, gold, crystals = 0) {
  const currentBuildings = Array.isArray(buildings) ? buildings.map((building) => ({ ...building })) : [];
  const sonType = Number(request && request.sonType);
  if (!Number.isInteger(sonType) || sonType <= 0) {
    return { ok: false, reason: 'invalid-building-type', buildings: currentBuildings };
  }

  const rows = Array.isArray(buildingTemplates) ? buildingTemplates : [];
  const templates = new Map(rows.map((template) => [Number(template.TemplateId), template]));
  const template = rows.find((row) => Number(row.SonType) === sonType && Number(row.BuildingGrade) === 1);
  if (!template) return { ok: false, reason: 'building-template-not-found', buildings: currentBuildings };

  if (sonType !== 901) {
    const townHall = currentBuildings.find((building) => {
      const currentTemplate = templates.get(Number(building.templateId));
      return Number(building.sonType || (currentTemplate && currentTemplate.SonType)) === 901;
    });
    const townHallTemplate = townHall && templates.get(Number(townHall.templateId));
    const townHallGrade = Number(townHallTemplate && townHallTemplate.BuildingGrade) || 0;
    const targetGrade = Number(template.BuildingGrade) || 0;
    if (!townHallGrade) {
      return { ok: false, reason: 'town-hall-required', buildings: currentBuildings };
    }
    if (targetGrade > townHallGrade) {
      return {
        ok: false,
        reason: 'town-hall-level-cap',
        townHallGrade,
        targetGrade,
        buildings: currentBuildings,
      };
    }
  }

  const alreadyBuilt = currentBuildings.some((building) => {
    const currentTemplate = templates.get(Number(building.templateId));
    return Number(building.sonType || (currentTemplate && currentTemplate.SonType)) === sonType;
  });
  if (alreadyBuilt) return { ok: false, reason: 'building-already-exists', buildings: currentBuildings };

  const requiredPlayerGrade = Math.max(1, Number(template.PlayerGrades) || 1);
  if (Math.max(1, Number(playerGrade) || 1) < requiredPlayerGrade) {
    return { ok: false, reason: 'player-grade-too-low', buildings: currentBuildings };
  }

  const prerequisiteTemplateId = Number(template.PreTemplateId) || 0;
  if (prerequisiteTemplateId > 0) {
    const prerequisiteTemplate = templates.get(prerequisiteTemplateId);
    if (!prerequisiteTemplate) {
      return { ok: false, reason: 'invalid-building-prerequisite', buildings: currentBuildings };
    }
    const hasPrerequisite = currentBuildings.some((building) => {
      const currentTemplate = templates.get(Number(building.templateId));
      const currentSonType = Number(building.sonType || (currentTemplate && currentTemplate.SonType));
      return currentSonType === Number(prerequisiteTemplate.SonType)
        && Number(currentTemplate && currentTemplate.BuildingGrade) >= Number(prerequisiteTemplate.BuildingGrade);
    });
    if (!hasPrerequisite) {
      return { ok: false, reason: 'building-prerequisite-required', buildings: currentBuildings };
    }
  }

  if (Number(template.UpgradeTime) > 0) {
    return { ok: false, reason: 'timed-building-creation-not-supported', buildings: currentBuildings };
  }

  const goldCost = Math.max(0, Math.floor(Number(template.GoldConsume) || 0));
  const crystalCost = Math.max(0, Math.floor(Number(template.CrystalsConsume) || 0));
  const availableGold = Math.max(0, Math.floor(Number(gold) || 0));
  const availableCrystals = Math.max(0, Math.floor(Number(crystals) || 0));
  if (availableGold < goldCost) return { ok: false, reason: 'not-enough-gold', buildings: currentBuildings };
  if (availableCrystals < crystalCost) {
    return { ok: false, reason: 'not-enough-crystals', buildings: currentBuildings };
  }

  const building = {
    buildingId: currentBuildings.reduce((max, entry) => Math.max(max, Number(entry.buildingId) || 0), 0) + 1,
    templateId: Number(template.TemplateId),
    sonType,
    property1: 0,
    property2: 0,
    levyNum: 0,
  };
  const nextBuildings = [...currentBuildings, building];
  return {
    ok: true,
    buildings: nextBuildings,
    building,
    template,
    gold: availableGold - goldCost,
    crystals: availableCrystals - crystalCost,
    goldSpent: goldCost,
    crystalsSpent: crystalCost,
  };
}

function shouldCompleteTownHallQuest(buildingTemplate, activeQuestIds, questConditionTemplates) {
  const sonType = Number(buildingTemplate && buildingTemplate.SonType);
  const condition = (Array.isArray(questConditionTemplates) ? questConditionTemplates : []).find((row) => (
    Number(row.TemplateId) === 51
    && Number(row.CondictionType) === 2
    && Number(row.Para1) === sonType
  ));
  const targetGrade = Number(condition && condition.Para2);
  return sonType === 901
    && targetGrade > 0
    && Number(buildingTemplate && buildingTemplate.BuildingGrade) >= targetGrade
    && Array.isArray(activeQuestIds)
    && activeQuestIds.map(Number).includes(51);
}

module.exports = {
  createBuildingImmediately,
  upgradeBuildingImmediately,
  completeDueBuildingOrders,
  shouldCompleteTownHallQuest,
};
