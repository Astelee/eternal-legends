'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  CASTLE_YIELD_UPDATE_CODE,
  CASTLE_UPDATE_REQUEST_CODE,
  TREASURY_GOLD_CAPACITY_MULTIPLIER,
  playerCurrencyFields,
  castleYieldFields,
} = require('./currencies');

test('uses the bundled client request and response command IDs for city resources', () => {
  const clientBundle = fs.readFileSync(path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'), 'utf8');
  assert.equal(CASTLE_YIELD_UPDATE_CODE, 109);
  assert.equal(CASTLE_UPDATE_REQUEST_CODE, 5015);
  assert.ok(clientBundle.includes(`U_C_CASTLE_UPDATE=${CASTLE_YIELD_UPDATE_CODE}`));
  assert.ok(clientBundle.includes(`U_C_CASTLE_UPDATE=${CASTLE_UPDATE_REQUEST_CODE}`));
});

test('maps saved Balens balances to the bundled PlayerMsg currency fields', () => {
  assert.deepEqual(playerCurrencyFields({ balens: 12, boundBalens: 34 }), {
    point: 12,
    giftToken: 34,
  });
  assert.deepEqual(playerCurrencyFields({ point: 7, giftToken: 9 }), {
    point: 7,
    giftToken: 9,
  });
  assert.deepEqual(playerCurrencyFields({ balens: -1, boundBalens: 'invalid' }), {
    point: 0,
    giftToken: 0,
  });
});

test('builds city Gold and capacity totals from saved resources and bundled buildings', () => {
  assert.equal(TREASURY_GOLD_CAPACITY_MULTIPLIER, 10);
  const payload = castleYieldFields({
    gameState: { gold: 10000, crystals: 3, curPopulation: 20 },
    buildings: [
      { templateId: 10101 },
      { templateId: 30101 },
      { templateId: 120101 },
    ],
    buildingTemplates: [
      { TemplateId: 10101, SonType: 101, Property1: 1000 },
      { TemplateId: 30101, SonType: 301, Property2: 1250000 },
      { TemplateId: 120101, SonType: 1201, Property2: 900 },
    ],
  });
  assert.equal(payload.goldTotalCount, 10000);
  assert.equal(payload.goldYield, 1000);
  assert.equal(payload.goldMax, 12500000,
    'Treasury capacity sent to the city is ten times the shipped base capacity');
  assert.equal(payload.curPopulation, 20);
  assert.equal(payload.maxPopulation, 900);
  assert.equal(payload.crystalsCount, 3);
});

test('capacity scrolls raise the population and Treasury caps while active', () => {
  const now = Date.now();
  const base = {
    gameState: { gold: 10000, crystals: 3, curPopulation: 20 },
    buildings: [
      { templateId: 10101 },
      { templateId: 30101 },
      { templateId: 120101 },
    ],
    buildingTemplates: [
      { TemplateId: 10101, SonType: 101, Property1: 1000 },
      { TemplateId: 30101, SonType: 301, Property2: 1250000 },
      { TemplateId: 120101, SonType: 1201, Property2: 900 },
    ],
  };
  const plain = castleYieldFields(base);
  assert.equal(plain.goldMax, 12500000);
  assert.equal(plain.maxPopulation, 900);

  const buffed = castleYieldFields({
    ...base,
    gameState: {
      ...base.gameState,
      itemBuffs: [
        { propertyType: 2005, grade: 25, startedAt: now, expiresAt: now + 1440 * 60_000 },
        { propertyType: 2008, grade: 25, startedAt: now, expiresAt: now + 1440 * 60_000 },
      ],
    },
  });
  assert.equal(buffed.maxPopulation, 1125, 'Population Expansion Scroll +25%');
  assert.equal(buffed.goldMax, 15625000, 'Gold Expansion Scroll +25%');

  // Expired buffs leave the caps alone.
  const expired = castleYieldFields({
    ...base,
    gameState: {
      ...base.gameState,
      itemBuffs: [
        { propertyType: 2005, grade: 25, startedAt: 0, expiresAt: 1 },
        { propertyType: 2008, grade: 25, startedAt: 0, expiresAt: 1 },
      ],
    },
  });
  assert.equal(expired.maxPopulation, 900);
  assert.equal(expired.goldMax, 12500000);
});
