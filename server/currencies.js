'use strict';

const {
  itemBuffPopulationBonusPercent,
  itemBuffGoldStorageBonusPercent,
} = require('./item-buffs');

const MAX_PROTO_INT = 0x7fffffff;
const CASTLE_YIELD_UPDATE_CODE = 109;
const CASTLE_UPDATE_REQUEST_CODE = 5015;
const TREASURY_GOLD_CAPACITY_MULTIPLIER = 10;

function nonNegativeInt(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(MAX_PROTO_INT, Math.floor(number));
}

function playerCurrencyFields(gameState = {}) {
  return {
    // PlayerMsg.point and giftToken are the bundled client's Balens and
    // bound-Balens fields respectively. Accept the protocol field names as
    // aliases so existing saves made by either UI keep their balances.
    point: nonNegativeInt(gameState.balens ?? gameState.point),
    giftToken: nonNegativeInt(gameState.boundBalens ?? gameState.giftToken),
  };
}

function researchGoldYield(template) {
  const activity = String(template && template.Activity_en || '');
  const match = activity.match(/([0-9][0-9,]*)\s*\/\s*h/i);
  return match ? nonNegativeInt(Number(match[1].replace(/,/g, ''))) : 0;
}

function castleYieldFields({ gameState = {}, buildings = [], buildingTemplates = [],
  guildGoldProductionPercent = 0, wildYield = [] } = {}) {
  const templates = buildingTemplates instanceof Map
    ? buildingTemplates
    : new Map((Array.isArray(buildingTemplates) ? buildingTemplates : [])
      .map((row) => [Number(row.TemplateId), row]));
  let goldYield = 0;
  let goldTechnology = 0;
  let goldMax = 0;
  let maxPopulation = 0;

  for (const building of Array.isArray(buildings) ? buildings : []) {
    const template = templates.get(Number(building.templateId));
    if (!template) continue;
    const sonType = Number(template.SonType ?? building.sonType);
    if (sonType === 101) goldYield += nonNegativeInt(template.Property1);
    if (sonType === 1304 || sonType === 2304) goldTechnology += researchGoldYield(template);
    if (sonType === 301) {
      goldMax += nonNegativeInt(template.Property2) * TREASURY_GOLD_CAPACITY_MULTIPLIER;
    }
    if (sonType === 1201) maxPopulation += nonNegativeInt(template.Property2);
  }

  const guildGoldBonus = Math.max(0, Number(guildGoldProductionPercent) || 0);
  if (goldYield > 0 && guildGoldBonus > 0) {
    goldYield = Math.floor(goldYield * (100 + guildGoldBonus) / 100);
  }

  // Temporary capacity scrolls (SonType 201): the Population Expansion
  // Scroll (2005) raises the housing cap the troop-recruitment check
  // enforces, and the Gold Expansion Scroll (2008) raises the Treasury
  // cap the client sees. Both last 24 h (grade = percent).
  const populationBonus = itemBuffPopulationBonusPercent(gameState);
  if (maxPopulation > 0 && populationBonus > 0) {
    maxPopulation = Math.floor(maxPopulation * (100 + populationBonus) / 100);
  }
  if (goldMax > 0) {
    const goldStorageBonus = itemBuffGoldStorageBonusPercent(gameState);
    if (goldStorageBonus > 0) {
      goldMax = Math.floor(goldMax * (100 + goldStorageBonus) / 100);
    }
  }

  const occupiedWildYields = Array.isArray(wildYield) ? wildYield : [];
  const goldWildLandYield = occupiedWildYields.reduce((total, field) =>
    total + nonNegativeInt(field && field.wildYield), 0);

  return {
    goldYield: nonNegativeInt(goldYield),
    goldWildLandYield: nonNegativeInt(goldWildLandYield),
    goldTechnology: nonNegativeInt(goldTechnology),
    goldWonder: 0,
    goldDower: 0,
    goldTotalCount: nonNegativeInt(gameState.gold),
    goldMax: nonNegativeInt(goldMax),
    curPopulation: nonNegativeInt(gameState.curPopulation ?? gameState.population),
    maxPopulation: nonNegativeInt(maxPopulation),
    wildYield: occupiedWildYields,
    crystalsCount: nonNegativeInt(gameState.crystals),
    treasureMineYield: [],
  };
}

module.exports = {
  CASTLE_YIELD_UPDATE_CODE,
  CASTLE_UPDATE_REQUEST_CODE,
  TREASURY_GOLD_CAPACITY_MULTIPLIER,
  nonNegativeInt,
  playerCurrencyFields,
  castleYieldFields,
};
