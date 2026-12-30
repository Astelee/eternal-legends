'use strict';

// Bleed family (audit Fase 1, §2): the percent/duration parsing the cast
// path, the tick loop and the "Bleed Lv." infliction all share.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BLEED_ATTACK_TYPES,
  isBleedAttackType,
  bleedPercentForTemplate,
  bleedDurationForTemplate,
} = require('./battle-bleed');

test('BLEED_ATTACK_TYPES covers 300-309 and 400-409 only', () => {
  assert.equal(BLEED_ATTACK_TYPES.size, 20);
  for (const type of [300, 301, 305, 309, 400, 405, 409]) {
    assert.ok(isBleedAttackType(type), `${type} is a bleed type`);
  }
  for (const type of [19, 38, 39, 299, 310, 399, 410, 501, 506]) {
    assert.ok(!isBleedAttackType(type), `${type} is not a bleed type`);
  }
});

test('bleedPercentForTemplate: the name percent wins (Bleed Lv. infliction rows, VP 0)', () => {
  // Buffer 300/305/309: "When dealing DMG, inflicts Bleed on the targets,
  // causing them to take 5/25/45% DMG when taking action for 5 turns."
  assert.equal(bleedPercentForTemplate({
    AttackType: 300, ValuePercent: 0,
    BufferName_en: 'When dealing DMG, inflicts Bleed on the targets, causing them to take 5% DMG when taking action for 5 turns. Stacks up to 20 times',
  }), 5);
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 0,
    BufferName_en: 'When dealing DMG, inflicts Bleed on the targets, causing them to take 25% DMG when taking action for 5 turns. Stacks up to 20 times',
  }), 25);
  assert.equal(bleedPercentForTemplate({
    AttackType: 409, ValuePercent: 0,
    BufferName_en: 'When dealing DMG, inflicts Bleed on the targets, causing them to take 45% DMG when taking action for 5 turns. Stacks up to 20 times',
  }), 45);
});

test('bleedPercentForTemplate: ValuePercent for the cast-path rows (bleed language, no name percent)', () => {
  // Buffer 10011 (Whirlwind, VP 40), 744102 (VP 140), 390-393 (VP 5-20).
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 40,
    BufferName_en: 'Receives {damage} DMG when taking action',
  }), 40);
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 140,
    BufferName_en: 'Receives {damage} DMG when taking action',
  }), 140);
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 20,
    BufferName_en: 'Loses HP by {ValuePercent}% of Skill DMG per turn',
  }), 20);
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 60,
    BufferName_en: '【Bleeding】Take {damage} PDMG when taking action. Lasts for 3 rounds and can stack up to 5 times.',
  }), 60);
});

test('bleedPercentForTemplate: non-bleed family rows return 0, whatever ValuePercent says', () => {
  // 40401001/41001005 (AT306, VP 200): resistance buffs, not bleeds.
  assert.equal(bleedPercentForTemplate({
    AttackType: 306, ValuePercent: 200,
    BufferName_en: 'All resistances increase 200%, lasts 3 turns',
  }), 0);
  assert.equal(bleedPercentForTemplate({
    AttackType: 306, ValuePercent: 200,
    BufferName_en: 'All RES increase by 200%',
  }), 0);
  // 23040401 (AT306, VP 100): Guard War resistance, not a bleed.
  assert.equal(bleedPercentForTemplate({
    AttackType: 306, ValuePercent: 100,
    BufferName_en: 'Boss Resistance Reduction increase 100% in Guard War',
  }), 0);
  // 40502301 (AT303, VP 50): "Controlled", a boss mechanic (Fase 5).
  assert.equal(bleedPercentForTemplate({
    AttackType: 303, ValuePercent: 50,
    BufferName_en: 'Controlled (Removed when HP below {ValuePercent}%)',
  }), 0);
  // 40502202 (AT304, VP 0): "Engulf Minions", a boss mechanic (Fase 5).
  assert.equal(bleedPercentForTemplate({
    AttackType: 304, ValuePercent: 0,
    BufferName_en: 'Engulf Minions',
  }), 0);
  // 6501831 (AT305, VP 50): "Take 0 DMG each action" — ticks 0, not 50%.
  assert.equal(bleedPercentForTemplate({
    AttackType: 305, ValuePercent: 50,
    BufferName_en: 'Take 0 DMG each action',
  }), 0);
  // Null / empty templates are not bleeds.
  assert.equal(bleedPercentForTemplate(null), 0);
  assert.equal(bleedPercentForTemplate({}), 0);
});

test('bleedDurationForTemplate: the infliction name gives 5 turns; a real ValidCount wins', () => {
  assert.equal(bleedDurationForTemplate({
    AttackType: 305, ValidCount: -1,
    BufferName_en: 'When dealing DMG, inflicts Bleed on the targets, causing them to take 25% DMG when taking action for 5 turns. Stacks up to 20 times',
  }), 5);
  assert.equal(bleedDurationForTemplate({
    AttackType: 305, ValidCount: 3,
    BufferName_en: 'Receives {damage} DMG when taking action',
  }), 3);
  assert.equal(bleedDurationForTemplate(null), 5);
});
