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
    { damage: 100000, resisted: 0, added: 0, resistType: 0, resistPercent: 0 });
  assert.deepEqual(
    applyElementalResistance(100000, { reduceResi: 0 }, { waterResi: 0 }, ELEMENT_CODES.water),
    { damage: 100000, resisted: 0, added: 0, resistType: 0, resistPercent: 0 });
  assert.deepEqual(
    applyElementalResistance(100000, { reduceResi: 0 }, { fireResi: 1050 }, ELEMENT_CODES.water),
    { damage: 100000, resisted: 0, added: 0, resistType: 0, resistPercent: 0 });
  assert.deepEqual(
    applyElementalResistance(0, { reduceResi: 0 }, { waterResi: 1050 }, ELEMENT_CODES.water),
    { damage: 0, resisted: 0, added: 0, resistType: 0, resistPercent: 0 });
});

// Diego's video (2026-12-30): the Chimera's Fire RES -100% passive (and
// any resistance-down debuff) must AMPLIFY the hit instead of reducing
// it, and the signed percent must be reported so the client renders the
// floating "RES Adapt -X%" text (DamageNum.Resist). The curve is the
// symmetric twin of the reduction curve.
test('applyElementalResistance: negative resistance amplifies the hit and reports a negative resistPercent', () => {
  const result = applyElementalResistance(
    100000,
    { reduceResi: 0 },
    { fireResi: -1000 },
    ELEMENT_CODES.fire,
  );
  // |resi| 1000 -> bonus 1000/1100 = ~91% of the hit added.
  assert.ok(result.added > 90000, `added ${result.added} (expected ~90,909)`);
  assert.ok(result.damage > 190000, `damage ${result.damage} (expected ~190,909)`);
  assert.equal(result.resisted, 0);
  assert.equal(result.resistType, ELEMENT_CODES.fire);
  assert.ok(result.resistPercent < -85 && result.resistPercent > -95,
    `resistPercent ${result.resistPercent} (expected ~-91)`);
});

// The positive side reports the same signed percent the client
// accumulates into "RES Adapt +X%": 1050 resi resists ~91% of the hit.
test('applyElementalResistance: positive resistance reports a positive resistPercent (RES Adapt)', () => {
  const result = applyElementalResistance(
    100000,
    { reduceResi: 0 },
    { waterResi: 1050 },
    ELEMENT_CODES.water,
  );
  assert.ok(result.resistPercent > 85 && result.resistPercent < 95,
    `resistPercent ${result.resistPercent} (expected ~91)`);
  assert.equal(result.added, 0);
});

// ReduceResi strips the vulnerability too: with 98% anti-resistance the
// -1000 fire resi is worth only -20, so the bonus nearly vanishes.
test('applyElementalResistance: ReduceResi strips negative resistance as well', () => {
  const result = applyElementalResistance(
    100000,
    { reduceResi: 4445 },
    { fireResi: -1000 },
    ELEMENT_CODES.fire,
  );
  // Effective resi is -1000 x 2% = -22 -> bonus 22/122 = ~18% instead of ~91%.
  assert.ok(result.added > 15000 && result.added < 21000,
    `added ${result.added} (expected ~18,032 with 98% anti-resistance)`);
  assert.ok(result.resistPercent < 0 && result.resistPercent > -25,
    `resistPercent ${result.resistPercent} (expected ~-18)`);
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

test('Thunderstorm (7034001, Thor sylph skill) is ELECTRIC, not wind — P6/P7 coupled decision', () => {
  // The boss-resistance passives are authoritative as BUFFERS (P6 probe:
  // 4/4 bosses, buffer AttackType and icon agree, only the description
  // text disagrees — e.g. Scarlett buffers Fire +100%/Water -100% vs
  // description Electro +100%/Wind -100%). Thunderstorm's element must
  // be decided in the same commit, because it flips ~4.5x if the
  // buffers were ever realigned to the descriptions: as wind it would
  // be resisted 0% (Toby: Wind -100%) vs 88% electric; as electric it
  // is resisted like every other electric skill (Toby Electro +100%,
  // Borboleta Electro -100%). Thor is the thunder god; "thunder" heads
  // the compound and the electric rule already claims thunder/lightning.
  assert.equal(elementFromSkillTemplate({ TemplateName_en: 'Thunderstorm' }), 14);
  assert.equal(elementFromName('Thunderstorm'), 14);
  // Pure wind names are unaffected by the reorder.
  assert.equal(elementFromName('Wind Elemental Prana'), 15);
  assert.equal(elementFromName('Stormwind'), 15);
  assert.equal(elementFromName('Thunder Bolt'), 14);
});
