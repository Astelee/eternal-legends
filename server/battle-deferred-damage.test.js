'use strict';

// [Blood Embrace] (AT504) + [Blood Sacrifice] (AT505) — audit Fase 1,
// Commit 6. Pure-logic tests for server/battle-deferred-damage.js;
// the in-engine behaviour (deferral in the damage loop, settlement at
// the next attack start) is covered by the damage-sharing integration
// test.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bloodEmbraceStatus,
  bloodSacrificeStacks,
  settlementForStatus,
  settleExpiredDeferredDamage,
  splitDeferredDamage,
} = require('./battle-deferred-damage');

function makeBattle(statuses, round = 0) {
  return {
    round,
    heroHp: 1000,
    heroMaxHp: 1000,
    allyHp: [],
    allyMaxHp: [],
    enemyHp: [1000],
    enemyMaxHp: [1000],
    heroLivingIds: [1],
    allyLivingIds: [],
    enemyLivingIds: [4],
    activeSkillBuffers: statuses,
  };
}

// battleRoleHp resolves livingId 1 to the hero and 4 to enemy[0] in
// this fixture (see battle-proc-passives.js battleRoleHp).

test('Blood Embrace defers (100 - VP)% and the immediate share is VP%', () => {
  const status = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 2, remainingTurns: 3, deferredDamage: 0,
  };
  const split = splitDeferredDamage(status, 1000);
  assert.equal(split.immediate, 600, '60% of 1000 applies now');
  assert.equal(split.deferred, 400, '40% of 1000 is deferred');
  assert.equal(status.deferredDamage, 400, 'the deferred share accumulates on the status');
  const split2 = splitDeferredDamage(status, 500);
  assert.equal(split2.immediate, 300);
  assert.equal(split2.deferred, 200);
  assert.equal(status.deferredDamage, 600, 'a second hit accumulates');
});

test('Blood Embrace at VP 42 (10050610) defers 58%', () => {
  const status = {
    templateId: 10050610, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 42, expiresRound: 2, remainingTurns: 3, deferredDamage: 0,
  };
  const split = splitDeferredDamage(status, 1000);
  assert.equal(split.immediate, 420);
  assert.equal(split.deferred, 580);
});

test('each [Blood Sacrifice] stack cuts the settlement by 25%', () => {
  const embrace = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 0, remainingTurns: 0, deferredDamage: 1000,
  };
  const sacrifice = (id) => ({
    templateId: 10050821, sourceId: 1, targetId: 1, attackType: 505,
    valuePercent: 25, expiresRound: 5, remainingTurns: 5,
  });
  const battle0 = makeBattle([embrace], 3);
  assert.equal(settlementForStatus(battle0, embrace), 1000, 'no stacks: full settlement');
  const battle1 = makeBattle([embrace, sacrifice(1)], 3);
  assert.equal(settlementForStatus(battle1, embrace), 750, '1 stack: -25%');
  const battle2 = makeBattle([embrace, sacrifice(1), sacrifice(2)], 3);
  assert.equal(settlementForStatus(battle2, embrace), 500, '2 stacks: -50%');
  const battle4 = makeBattle([embrace, sacrifice(1), sacrifice(2), sacrifice(3), sacrifice(4)], 3);
  assert.equal(settlementForStatus(battle4, embrace), 0, '4 stacks: -100%, nothing settles');
  assert.equal(bloodSacrificeStacks(battle2, 1), 2, 'stacks are counted per live status');
  assert.equal(bloodSacrificeStacks(battle2, 4), 0, 'stacks are per-bearer');
});

test('settlement fires only for expired statuses and zeroes the deferred total', () => {
  const expired = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 2, remainingTurns: 0, deferredDamage: 400,
  };
  const live = {
    templateId: 10050601, sourceId: 1, targetId: 4, attackType: 504,
    valuePercent: 60, expiresRound: 5, remainingTurns: 3, deferredDamage: 400,
  };
  const battle = makeBattle([expired, live], 3);
  const damageResults = [];
  const symbiosisDeaths = [];
  const settlements = settleExpiredDeferredDamage(battle, { damageResults, symbiosisDeaths });
  assert.deepEqual(settlements, [{ livingId: 1, settled: 400 }], 'only the expired status settles');
  assert.equal(battle.heroHp, 600, 'the hero takes the 400 settlement');
  assert.equal(expired.deferredDamage, 0, 'settled once, never twice');
  assert.equal(live.deferredDamage, 400, 'the live status is untouched');
  assert.equal(damageResults.length, 1, 'one damage result for the settlement');
  assert.equal(damageResults[0].damageValue, 400);
  assert.deepEqual(symbiosisDeaths, [], 'no death at 600 HP');
  // A second call settles nothing (the deferred total is zeroed).
  const again = settleExpiredDeferredDamage(battle, { damageResults, symbiosisDeaths });
  assert.deepEqual(again, []);
});

test('a lethal settlement pushes the bearer to symbiosisDeaths', () => {
  const expired = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 2, remainingTurns: 0, deferredDamage: 1000,
  };
  const battle = makeBattle([expired], 3);
  const damageResults = [];
  const symbiosisDeaths = [];
  settleExpiredDeferredDamage(battle, { damageResults, symbiosisDeaths });
  assert.equal(battle.heroHp, 0, 'the settlement kills the bearer');
  assert.deepEqual(symbiosisDeaths, [1], 'the death is recorded for Symbiosis');
});

test('bloodEmbraceStatus finds only the live status on the target', () => {
  const live = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 2, remainingTurns: 3,
  };
  const expired = {
    templateId: 10050601, sourceId: 1, targetId: 1, attackType: 504,
    valuePercent: 60, expiresRound: 0, remainingTurns: 0,
  };
  const other = {
    templateId: 10050601, sourceId: 1, targetId: 4, attackType: 504,
    valuePercent: 60, expiresRound: 2, remainingTurns: 3,
  };
  const battle = makeBattle([expired, other, live], 1);
  assert.equal(bloodEmbraceStatus(battle, 1), live, 'the live status on the target');
  assert.equal(bloodEmbraceStatus(battle, 4), other, 'the other target resolves separately');
  assert.equal(bloodEmbraceStatus(battle, 2), null, 'no status, no embrace');
});
