'use strict';

const {
  itemBuffPopulationBonusPercent,
  itemBuffGoldStorageBonusPercent,
} = require('./item-buffs');

const MAX_PROTO_INT = 0x7fffffff;
// The release client reads the wallet (gold / Balens / bound Balens) as
// signed 32-bit ints and breaks (black screen on login) when a currency sits
// exactly at INT32_MAX: both of Diego's wife's accounts (Ivoneide, Neide)
// black-screened with all three currencies at 2,147,483,647, while Dex —
// whose three currencies are all BELOW the max — logs in fine. The client
// also adds the two Balens fields together in several places
// (`giftToken + point`), so a value at the absolute max leaves no headroom
// for any client-side addition. Keep a 100,000 margin below the absolute
// max: 2,147,383,647. That margin is small enough not to touch Dex
// (his highest currency, Balens, is 2,147,306,831 — 76,816 below this cap),
// and large enough to cover any small client-side addition (quest rewards,
// mine income, World Boss gold). All currency gains and all account loads
// clamp to this cap, never to the absolute max.
const SAFE_CURRENCY_CAP = MAX_PROTO_INT - 100000;

// Clamp a wallet currency to the safe cap. Use this (not MAX_PROTO_INT)
// whenever a currency is gained, loaded, or saved, so no account can ever
// sit at the absolute INT32_MAX the client cannot handle.
function clampCurrency(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(SAFE_CURRENCY_CAP, Math.floor(number));
}

// Clamp every wallet field of a gameState in place (gold, Balens,
// bound Balens, plus the legacy `point` / `giftToken` aliases). Returns true
// when at least one field was reduced. This repairs accounts that are
// already at/over the absolute max (Neide's gold was 5,000 over it) the
// next time the account is loaded or saved.
function clampGameStateCurrencies(gameState = {}) {
  let changed = false;
  for (const field of ['gold', 'balens', 'boundBalens', 'point', 'giftToken']) {
    if (gameState[field] === undefined || gameState[field] === null) continue;
    const clamped = clampCurrency(gameState[field]);
    if (clamped !== gameState[field]) {
      gameState[field] = clamped;
      changed = true;
    }
  }
  return changed;
}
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
    // Clamp to the safe cap (not the absolute max): the client black-screens
    // when a currency sits exactly at INT32_MAX.
    point: clampCurrency(gameState.balens ?? gameState.point),
    giftToken: clampCurrency(gameState.boundBalens ?? gameState.giftToken),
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
    // Clamp the displayed gold total to the safe cap (not the absolute max):
    // the client black-screens when a currency sits exactly at INT32_MAX.
    goldTotalCount: clampCurrency(gameState.gold),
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
  MAX_PROTO_INT,
  SAFE_CURRENCY_CAP,
  nonNegativeInt,
  clampCurrency,
  clampGameStateCurrencies,
  playerCurrencyFields,
  castleYieldFields,
};
