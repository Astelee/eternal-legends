'use strict';

// Unit: resurrection planning (AttackType 37, audit Fase 1, §3).
// The planner is pure — it picks at most one dead ally and computes the
// restored HP; the HP write, the wire announcement and the AO 27/28
// companion buffers are integration-tested in
// resurrect.integration.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  RESURRECT_ATTACK_TYPE,
  resurrectRowForSkill,
  reviveHpForRow,
  casterSideRoster,
  pickDeadAlly,
  planResurrect,
} = require('./battle-resurrect');

// Official AT37 rows (4.2 t_s_skillbuffertemplate): Redenção ranks 1 and
// 10 (VP 20 and 29, VC 1, AW 4, AO 28) and generic Revive 103 (VP 100).
const REDENCAO_R1 = { Id: 10040601, AttackType: 37, ValuePercent: 20, ValidCount: 1, AttackWay: 4, AcceptObject: 28 };
const REDENCAO_R10 = { Id: 10040610, AttackType: 37, ValuePercent: 29, ValidCount: 1, AttackWay: 4, AcceptObject: 28 };
const REVIVE_103 = { Id: 103, AttackType: 37, ValuePercent: 100, AttackValue: 50, ValidCount: 1, AttackWay: 4, AcceptObject: 0 };
const EXHAUSTED_11 = { Id: 10040611, AttackType: 1, ValuePercent: -25, ValidCount: 50, AcceptObject: 27 };
const HEAL_41 = { Id: 10040641, AttackType: 501, ValuePercent: -97, ValidCount: 1, AcceptObject: 27 };

const rowsById = new Map([
  [10040601, REDENCAO_R1], [10040610, REDENCAO_R10], [103, REVIVE_103],
  [10040611, EXHAUSTED_11], [10040641, HEAL_41],
]);

// Skill 10040601: BufferIds 10040601,10040611,10040621,10040631,10040641,
// Cost 0, AO 3, CD 45000. The first row is the resurrect; the rest are
// its companions (Exhausted debuffs, heal half).
const REDENCAO_SKILL = { Id: 10040601, BufferIds: '10040601,10040611,10040621,10040631,10040641' };

test('AT37 is 37 and the resurrect row is found in BufferIds order', () => {
  assert.equal(RESURRECT_ATTACK_TYPE, 37);
  assert.equal(resurrectRowForSkill(REDENCAO_SKILL, rowsById), REDENCAO_R1);
  assert.equal(resurrectRowForSkill({ BufferIds: '10040641,103' }, rowsById), REVIVE_103);
  // No AT37 row → null (a plain damage skill never resurrects).
  assert.equal(resurrectRowForSkill({ BufferIds: '10040641' }, rowsById), null);
  assert.equal(resurrectRowForSkill({ BufferIds: '' }, rowsById), null);
  assert.equal(resurrectRowForSkill(null, rowsById), null);
});

test('revive HP is ValuePercent% of max HP, min 1; VP <= 0 restores nothing', () => {
  // Redenção rank 1: 20% — a troop with 100,000 max HP revives at 20,000.
  assert.equal(reviveHpForRow(REDENCAO_R1, 100000), 20000);
  // Rank 10: 29%.
  assert.equal(reviveHpForRow(REDENCAO_R10, 100000), 29000);
  // Generic Revive: 100%.
  assert.equal(reviveHpForRow(REVIVE_103, 435000), 435000);
  // Floor: 1% of a 50-HP ally is 1, not 0 (Math.floor(0.5) would be 0).
  assert.equal(reviveHpForRow({ ValuePercent: 1 }, 50), 1);
  // A row with no restorative percent resurrects no one.
  assert.equal(reviveHpForRow({ ValuePercent: 0 }, 100000), 0);
  assert.equal(reviveHpForRow({ ValuePercent: -25 }, 100000), 0);
  assert.equal(reviveHpForRow(REDENCAO_R1, 0), 0);
});

test('pickDeadAlly takes the first dead ally in roster order, only dead ones', () => {
  const roster = [
    { livingId: 1, hp: 100, maxHp: 100 },
    { livingId: 2, hp: 0, maxHp: 50000 },
    { livingId: 3, hp: 0, maxHp: 40000 },
  ];
  assert.equal(pickDeadAlly(roster).livingId, 2);
  // A living ally is never picked, however low its HP.
  assert.equal(pickDeadAlly([{ livingId: 1, hp: 1, maxHp: 100 }]), null);
  // A 0-max-HP slot (no role) is never picked.
  assert.equal(pickDeadAlly([{ livingId: 2, hp: 0, maxHp: 0 }]), null);
  assert.equal(pickDeadAlly([]), null);
});

test('casterSideRoster is hero, troops, guard, Sylph in order (player side)', () => {
  const battle = {
    heroHp: 435000, heroMaxHp: 435000,
    allyLivingIds: [2, 3], allyHp: [0, 40000], allyMaxHp: [50000, 40000],
    guardActor: { livingId: 5, hp: 1000, maxHp: 3000000 },
    sylphActor: { livingId: 6, hp: 2000, maxHp: 80000 },
  };
  assert.deepEqual(casterSideRoster(battle, 1).map((entry) => entry.livingId), [1, 2, 3, 5, 6]);
  assert.deepEqual(casterSideRoster(battle, 5).map((entry) => entry.livingId), [1, 2, 3, 5, 6]);
  // Enemy casters see only the enemy roster, in order.
  const enemyBattle = {
    heroHp: 435000, heroMaxHp: 435000,
    enemyLivingIds: [11, 12], enemyHp: [0, 5000], enemyMaxHp: [90000, 90000],
  };
  assert.deepEqual(casterSideRoster(enemyBattle, 11).map((entry) => entry.livingId), [11, 12]);
});

test('planResurrect: one dead ally, VP% of max HP, and the no-op cases', () => {
  const battle = {
    heroHp: 435000, heroMaxHp: 435000,
    allyLivingIds: [2, 3], allyHp: [0, 0], allyMaxHp: [50000, 40000],
  };
  // Two dead troops: exactly one is picked — the first in roster order.
  assert.deepEqual(
    planResurrect({ battle, sourceId: 1, skill: REDENCAO_SKILL, bufferRowsById: rowsById }),
    { livingId: 2, reviveHp: 10000, maxHp: 50000, templateId: 10040601 },
  );
  // No dead ally: no-op, never an error.
  const aliveBattle = {
    heroHp: 435000, heroMaxHp: 435000,
    allyLivingIds: [2], allyHp: [50000], allyMaxHp: [50000],
  };
  assert.equal(
    planResurrect({ battle: aliveBattle, sourceId: 1, skill: REDENCAO_SKILL, bufferRowsById: rowsById }),
    null,
  );
  // Skill without an AT37 row: no-op.
  assert.equal(
    planResurrect({ battle, sourceId: 1, skill: { BufferIds: '10040641' }, bufferRowsById: rowsById }),
    null,
  );
  // A dead hero is resurrectable by the guard (first in roster order).
  const heroDeadBattle = {
    heroHp: 0, heroMaxHp: 435000,
    allyLivingIds: [2], allyHp: [50000], allyMaxHp: [50000],
    guardActor: { livingId: 5, hp: 1000, maxHp: 3000000 },
  };
  assert.deepEqual(
    planResurrect({ battle: heroDeadBattle, sourceId: 5, skill: REDENCAO_SKILL, bufferRowsById: rowsById }),
    { livingId: 1, reviveHp: 87000, maxHp: 435000, templateId: 10040601 },
  );
});
