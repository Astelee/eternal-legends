'use strict';

// Physical / magical damage immunity (P10 finding 1): AttackType 69
// (physical) / 70 (magical) with ValuePercent -100 (skills 65999/66000,
// 2801448/2801458). The executor dropped these buffers entirely, so an
// immune target took full damage of that type.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PHYSICAL_IMMUNITY_ATTACK_TYPE,
  MAGICAL_IMMUNITY_ATTACK_TYPE,
  targetHasDamageImmunity,
} = require('./battle-immunities');

const TARGET = 5001;

function battleWith(statuses, round = 0) {
  return { round, activeSkillBuffers: statuses };
}

function immunityStatus(attackType, valuePercent, overrides = {}) {
  return {
    templateId: attackType === 69 ? 65999 : 66000,
    sourceId: TARGET,
    targetId: TARGET,
    attackType,
    valuePercent,
    expiresRound: Number.MAX_SAFE_INTEGER,
    ...overrides,
  };
}

test('immunity attack types are 69 physical and 70 magical', () => {
  assert.equal(PHYSICAL_IMMUNITY_ATTACK_TYPE, 69);
  assert.equal(MAGICAL_IMMUNITY_ATTACK_TYPE, 70);
});

test('a physical immunity status blocks physical hits only', () => {
  const battle = battleWith([immunityStatus(69, -100)]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), true);
  assert.equal(targetHasDamageImmunity(battle, TARGET, true), false);
});

test('a magical immunity status blocks magical hits only', () => {
  const battle = battleWith([immunityStatus(70, -100)]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, true), true);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), false);
});

test('both immunities together block both types (Cylon twins)', () => {
  const battle = battleWith([immunityStatus(69, -100), immunityStatus(70, -100)]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), true);
  assert.equal(targetHasDamageImmunity(battle, TARGET, true), true);
});

test('a partial value is not immunity: -50% alone blocks nothing', () => {
  const battle = battleWith([immunityStatus(69, -50)]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), false);
});

test('two partial immunities stack to full immunity at -100', () => {
  const battle = battleWith([immunityStatus(69, -50), immunityStatus(69, -50)]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), true);
});

test('immunity on another target does not apply', () => {
  const battle = battleWith([immunityStatus(69, -100, { targetId: TARGET + 1 })]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), false);
  assert.equal(targetHasDamageImmunity(battle, TARGET + 1, false), true);
});

test('an expired immunity status does not apply', () => {
  const battle = battleWith(
    [immunityStatus(69, -100, { expiresRound: 1 })],
    2,
  );
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), false);
});

test('an immunity status with no triggers left does not apply', () => {
  const battle = battleWith([immunityStatus(69, -100, { remainingTriggers: 0 })]);
  assert.equal(targetHasDamageImmunity(battle, TARGET, false), false);
});

test('no statuses means no immunity', () => {
  assert.equal(targetHasDamageImmunity(battleWith([]), TARGET, false), false);
  assert.equal(targetHasDamageImmunity(battleWith([]), TARGET, true), false);
  assert.equal(targetHasDamageImmunity(null, TARGET, false), false);
});
