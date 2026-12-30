'use strict';

// Elemental resistance / anti-resistance (Diego's Forest report,
// 2026-12-30, problem 6): ReduceResi and the elemental resistances were
// displayed numbers with no combat effect, and the client never showed
// the resist-shield animation because the server always sent
// resistValue 0 / resistType 0.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ELEMENT_CODES,
  elementFromName,
  elementFromPawnTemplate,
  elementFromSkillTemplate,
  reduceResiFraction,
  resistanceReductionFraction,
  applyElementalResistance,
} = require('./battle-resistance');

test('element codes match the client playDenfence switch (12 fire, 13 water, 14 electric, 15 wind, 16 dark, 17 light)', () => {
  assert.deepEqual(ELEMENT_CODES, {
    fire: 12, water: 13, electric: 14, wind: 15, dark: 16, light: 17,
  });
});

test('elementFromName reads the only element signal in the data (names)', () => {
  assert.equal(elementFromName('Water Elemental Dacia'), ELEMENT_CODES.water);
  assert.equal(elementFromName('Wind Elemental Prana'), ELEMENT_CODES.wind);
  assert.equal(elementFromName('Light Arrow'), ELEMENT_CODES.light);
  assert.equal(elementFromName('Delphic Sniper'), 0);
  assert.equal(elementFromName('Multi-Shot'), 0);
  assert.equal(elementFromName(''), 0);
  assert.equal(elementFromName(null), 0);
});

test('elementFromPawnTemplate uses the pawn English name', () => {
  assert.equal(elementFromPawnTemplate({ PawnName_en: 'Water Elemental Dacia' }), 13);
  assert.equal(elementFromPawnTemplate({ PawnName_en: 'Lancer' }), 0);
  assert.equal(elementFromPawnTemplate(null), 0);
});

test('elementFromSkillTemplate uses the skill English name', () => {
  assert.equal(elementFromSkillTemplate({ TemplateName_en: 'Light Arrow' }), 17);
  assert.equal(elementFromSkillTemplate({ TemplateName_en: 'Delphic Sniper' }), 0);
});

test('reduceResiFraction reproduces the displayed percentage (4445 -> ~98%)', () => {
  const fraction = reduceResiFraction(4445);
  assert.ok(fraction > 0.97 && fraction < 0.99, `4445 ReduceResi -> ${fraction} (expected ~0.978)`);
  assert.equal(reduceResiFraction(0), 0);
  assert.equal(reduceResiFraction(-5), 0);
});

test('resistanceReductionFraction: 1050 resi resists ~91%', () => {
  const fraction = resistanceReductionFraction(1050);
  assert.ok(fraction > 0.90 && fraction < 0.92, `1050 resi -> ${fraction} (expected ~0.913)`);
  assert.equal(resistanceReductionFraction(0), 0);
});

test('applyElementalResistance: water hit vs WaterResi 1050 is resisted and reported', () => {
  const result = applyElementalResistance(
    100000,
    { reduceResi: 0 },
    { waterResi: 1050 },
    ELEMENT_CODES.water,
  );
  assert.ok(result.resisted > 90000, `resisted ${result.resisted} (expected ~91,304)`);
  assert.ok(result.damage < 10000, `damage through ${result.damage} (expected ~8,696)`);
  assert.equal(result.resistType, ELEMENT_CODES.water);
  // The resisted share is over 30%, so the client plays the shield animation.
  assert.ok(result.resisted / (result.resisted + result.damage) > 0.3,
    'resisted share must exceed the client 30% threshold for the animation');
});

test('applyElementalResistance: attacker ReduceResi 4445 (98%) strips the defence', () => {
  const result = applyElementalResistance(
    100000,
    { reduceResi: 4445 },
    { waterResi: 1050 },
    ELEMENT_CODES.water,
  );
  // Effective resi is 1050 x 2% = 21 -> ~17% reduction instead of 91%.
  assert.ok(result.resisted > 10000 && result.resisted < 25000,
    `resisted ${result.resisted} (expected ~17,355 with 98% anti-resistance)`);
  assert.equal(result.resistType, ELEMENT_CODES.water);
});

test('applyElementalResistance: no element, no resi, or no damage -> nothing resisted', () => {
  assert.deepEqual(
    applyElementalResistance(100000, { reduceResi: 0 }, { waterResi: 1050 }, 0),
    { damage: 100000, resisted: 0, resistType: 0 });
  assert.deepEqual(
    applyElementalResistance(100000, { reduceResi: 0 }, { waterResi: 0 }, ELEMENT_CODES.water),
    { damage: 100000, resisted: 0, resistType: 0 });
  assert.deepEqual(
    applyElementalResistance(100000, { reduceResi: 0 }, { fireResi: 1050 }, ELEMENT_CODES.water),
    { damage: 100000, resisted: 0, resistType: 0 });
  assert.deepEqual(
    applyElementalResistance(0, { reduceResi: 0 }, { waterResi: 1050 }, ELEMENT_CODES.water),
    { damage: 0, resisted: 0, resistType: 0 });
});

test('applyElementalResistance: wrong element does not resist (fire resi vs water hit)', () => {
  const result = applyElementalResistance(
    50000,
    { reduceResi: 0 },
    { fireResi: 1050, waterResi: 0 },
    ELEMENT_CODES.water,
  );
  assert.equal(result.resisted, 0);
  assert.equal(result.damage, 50000);
  assert.equal(result.resistType, 0);
});
