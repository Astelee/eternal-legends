'use strict';

const ACADEMY_BUILDING_TYPE = 501;
const ACADEMY_OPEN_GRADE = 19;
const ADVANCED_RESEARCH_OPEN_GRADE = 50;

// These track groups mirror SeminaryWnd.isPrimary()/advanced() in the pinned
// client bundle. Their grade-0 templates are the native "not researched yet"
// rows; the client upgrades those rows with the same C_BUILDING_UPGRADE packet
// used by other city buildings.
const PRIMARY_RESEARCH_TYPES = [
  1304,
  1420, 1421, 1422, 1423, 1424,
  1441, 1442, 1443, 1444, 1445, 1446,
];
const ADVANCED_RESEARCH_TYPES = [
  2304,
  2420, 2421, 2422, 2423, 2424,
  2441, 2442, 2443, 2444, 2445, 2446,
];

function templateMap(buildingTemplates) {
  return new Map((Array.isArray(buildingTemplates) ? buildingTemplates : [])
    .map((template) => [Number(template.TemplateId), template]));
}

function ensureAcademyResearchBuildings(buildings, playerGrade, buildingTemplates) {
  const current = Array.isArray(buildings) ? buildings.map((building) => ({ ...building })) : [];
  if (Math.max(1, Number(playerGrade) || 1) < ACADEMY_OPEN_GRADE) {
    return { buildings: current, added: [] };
  }

  const templates = templateMap(buildingTemplates);
  const academy = current.find((building) => (
    Number(building.sonType) === ACADEMY_BUILDING_TYPE
  ));
  const academyTemplate = academy && templates.get(Number(academy.templateId));
  const academyGrade = Number(academyTemplate && academyTemplate.BuildingGrade) || 0;
  if (!academyGrade) return { buildings: current, added: [] };

  const tracks = [...PRIMARY_RESEARCH_TYPES];
  if (Math.max(1, Number(playerGrade) || 1) >= ADVANCED_RESEARCH_OPEN_GRADE
    && academyGrade >= ADVANCED_RESEARCH_OPEN_GRADE) {
    tracks.push(...ADVANCED_RESEARCH_TYPES);
  }

  const added = [];
  let nextBuildingId = current.reduce((max, building) => (
    Math.max(max, Number(building.buildingId) || 0)
  ), 0) + 1;
  for (const sonType of tracks) {
    if (current.some((building) => Number(building.sonType) === sonType)) continue;
    const template = (Array.isArray(buildingTemplates) ? buildingTemplates : []).find((row) => (
      Number(row.SonType) === sonType && Number(row.BuildingGrade) === 0
    ));
    if (!template || ![13, 14].includes(Number(template.MasterType))) continue;
    const building = {
      buildingId: nextBuildingId,
      templateId: Number(template.TemplateId),
      sonType,
      property1: 0,
      property2: 0,
      levyNum: 0,
    };
    nextBuildingId += 1;
    current.push(building);
    added.push(building);
  }
  return { buildings: current, added };
}

function academyResearchOrder(gameState = {}, userId = 0, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  const orders = Array.isArray(gameState.buildingOrders) ? gameState.buildingOrders : [];
  const active = orders.find((order) => Number(order.orderType) === 2);
  const orderId = Math.max(1, Math.floor(Number(userId) || 1)) * 1000 + 900;
  if (!active) return { orderId, orderType: 2, remainTime: 0 };

  return {
    orderId: Number(active.orderId) || orderId,
    orderType: 2,
    remainTime: Math.max(0, Math.ceil((Number(active.completeAt) - now) / 1000)),
  };
}

module.exports = {
  ACADEMY_OPEN_GRADE,
  ADVANCED_RESEARCH_OPEN_GRADE,
  PRIMARY_RESEARCH_TYPES,
  ADVANCED_RESEARCH_TYPES,
  ensureAcademyResearchBuildings,
  academyResearchOrder,
};
