'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBattleEndActions } = require('./battle-end-actions');

test('battle victory leaves dead Heroes for the client revive-and-dance fan-out', () => {
  const actions = buildBattleEndActions({
    playerHeroActorPresent: true,
    heroHp: 0,
    heroSp: 42,
    sylphActor: { livingId: 2, hp: 0, sp: 11 },
    guardActors: [{ livingId: 4, hp: 0, sp: 17 }],
    allyLivingIds: [3, 4, 5],
    allyHp: [0, 0, 0],
  }, 3);

  assert.deepEqual(actions, [
    { calcType: 3, livingId: 2, sp: 11 },
    { calcType: 3, livingId: 3, sp: 0 },
    { calcType: 3, livingId: 5, sp: 0 },
  ]);
  assert.ok(!actions.some((entry) => [1, 4].includes(entry.livingId)),
    'dead character and Guard IDs stay out so the client native Hero fan-out can revive and animate them');
  assert.ok(actions.some((entry) => entry.livingId === 2),
    'the separate Pet role receives an explicit Victory action even if defeated');
});

test('Sylph Arena combat Heroes use the native dead-Hero Victory fan-out', () => {
  const actions = buildBattleEndActions({
    playerHeroActorPresent: false,
    sylphArenaAllyActors: [
      { livingId: 10, hp: 0, sp: 20 },
      { livingId: 11, hp: 50, sp: 30 },
    ],
    allyLivingIds: [10, 11],
    allyHp: [0, 50],
  }, 3);

  assert.deepEqual(actions, [{ calcType: 3, livingId: 11, sp: 30 }]);
});

test('a simultaneous wipe still sends a victory cue for the client Hero fan-out', () => {
  const actions = buildBattleEndActions({
    playerHeroActorPresent: true,
    heroHp: 0,
    guardActors: [{ livingId: 4, hp: 0 }],
    allyLivingIds: [4],
    allyHp: [0],
  }, 3);

  assert.deepEqual(actions, [{ calcType: 3, livingId: 1, sp: 0 }]);
});

test('battle defeat sends failed actions even when every friendly HP is zero', () => {
  const actions = buildBattleEndActions({
    playerHeroActorPresent: true,
    heroHp: 0,
    sylphActor: { livingId: 2, hp: 0 },
    guardActor: { livingId: 4, hp: 0 },
    allyLivingIds: [3],
    allyHp: [0],
  }, 4);

  assert.deepEqual(actions.map(({ calcType, livingId }) => ({ calcType, livingId })), [
    { calcType: 4, livingId: 1 },
    { calcType: 4, livingId: 2 },
    { calcType: 4, livingId: 4 },
    { calcType: 4, livingId: 3 },
  ]);
});

test('hidden owner-only roles are excluded while visible Guard participants remain', () => {
  const actions = buildBattleEndActions({
    playerHeroActorPresent: false,
    heroHp: 0,
    guardActors: [{ livingId: 7, hp: 0 }],
    allyLivingIds: [7, 8],
  }, 4);

  assert.deepEqual(actions, [
    { calcType: 4, livingId: 7, sp: 0 },
    { calcType: 4, livingId: 8, sp: 0 },
  ]);
});
