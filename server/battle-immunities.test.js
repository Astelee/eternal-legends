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
  rerouteImmuneSingleTarget,
} = require('./battle-immunities');

const TARGET = 5001;
const TWIN_PHYS = 5001; // Physical Immune (4131)
const TWIN_MAGIC = 5002; // Magic Immune (4132)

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

// Smart single-target routing (Cylon Twins): a hit whose picked target
// is immune to its type moves to the nearest living enemy that is not
// immune, so a physical attacker can reach the Magic Immune twin while
// the Physical Immune twin still lives (and vice versa).
function twinsBattle() {
  return {
    round: 0,
    enemyHp: [5000000, 5000000],
    enemyLivingIds: [TWIN_PHYS, TWIN_MAGIC],
    activeSkillBuffers: [
      immunityStatus(69, -100, { targetId: TWIN_PHYS }),
      immunityStatus(70, -100, { targetId: TWIN_MAGIC }),
    ],
  };
}

test('routing: a physical hit on the Physical Immune twin moves to the Magic Immune twin', () => {
  const battle = twinsBattle();
  const routed = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_PHYS, index: 0, isEnemy: true }], false);
  assert.equal(routed.length, 1);
  assert.equal(routed[0].livingId, TWIN_MAGIC);
  assert.equal(routed[0].index, 1);
});

test('routing: a magical hit on the Magic Immune twin moves to the Physical Immune twin', () => {
  const battle = twinsBattle();
  const routed = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_MAGIC, index: 1, isEnemy: true }], true);
  assert.equal(routed.length, 1);
  assert.equal(routed[0].livingId, TWIN_PHYS);
  assert.equal(routed[0].index, 0);
});

test('routing: a hit on the vulnerable twin stays put', () => {
  const battle = twinsBattle();
  const physical = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_MAGIC, index: 1, isEnemy: true }], false);
  assert.equal(physical[0].livingId, TWIN_MAGIC);
  const magical = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_PHYS, index: 0, isEnemy: true }], true);
  assert.equal(magical[0].livingId, TWIN_PHYS);
});

test('routing: when every living enemy is immune to the type, the pick is unchanged', () => {
  const battle = twinsBattle();
  battle.enemyHp = [5000000, 0]; // only the Physical Immune twin lives
  const routed = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_PHYS, index: 0, isEnemy: true }], false);
  assert.equal(routed[0].livingId, TWIN_PHYS);
});

test('routing: a dead non-immune twin is never picked', () => {
  const battle = twinsBattle();
  battle.enemyHp = [5000000, 0];
  const routed = rerouteImmuneSingleTarget(battle,
    [{ livingId: TWIN_PHYS, index: 0, isEnemy: true }], false);
  assert.equal(routed[0].livingId, TWIN_PHYS);
  assert.equal(routed[0].index, 0);
});

test('routing: multi-target skills, non-enemy targets and no-immunity fights are untouched', () => {
  const battle = twinsBattle();
  const multi = [
    { livingId: TWIN_PHYS, index: 0, isEnemy: true },
    { livingId: TWIN_MAGIC, index: 1, isEnemy: true },
  ];
  assert.equal(rerouteImmuneSingleTarget(battle, multi, false), multi);
  const ally = [{ livingId: 1, index: -1, isEnemy: false }];
  assert.equal(rerouteImmuneSingleTarget(battle, ally, false), ally);
  const plain = battleWith([]);
  plain.enemyHp = [100, 100];
  plain.enemyLivingIds = [TWIN_PHYS, TWIN_MAGIC];
  const single = [{ livingId: TWIN_PHYS, index: 0, isEnemy: true }];
  assert.equal(rerouteImmuneSingleTarget(plain, single, false), single);
  assert.equal(rerouteImmuneSingleTarget(null, single, false), single);
});
