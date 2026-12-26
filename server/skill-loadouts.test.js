'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SECOND_SKILL_UNLOCK_MIN_LEVEL,
  skillLoadoutState,
  unlockSecondSkill,
  switchSkillLoadout,
} = require('./skill-loadouts');

function account(grade = SECOND_SKILL_UNLOCK_MIN_LEVEL, gameState = {}) {
  return { grade, gameState: { balens: 900, boundBalens: 300, ...gameState } };
}

test('second-skill unlock uses the native bound-first or unbound-only payment choice', () => {
  const boundFirst = account();
  assert.deepEqual(unlockSecondSkill(boundFirst, { payType: 0 }, 600), {
    ok: true, cost: 600, boundSpent: 300, balensSpent: 300,
  });
  assert.equal(boundFirst.gameState.boundBalens, 0);
  assert.equal(boundFirst.gameState.balens, 600);
  assert.equal(skillLoadoutState(boundFirst).secondUnlocked, true);

  const unboundOnly = account(SECOND_SKILL_UNLOCK_MIN_LEVEL, { boundBalens: 900 });
  assert.deepEqual(unlockSecondSkill(unboundOnly, { payType: 1 }, 600), {
    ok: true, cost: 600, boundSpent: 0, balensSpent: 600,
  });
  assert.equal(unboundOnly.gameState.boundBalens, 900);
  assert.equal(unboundOnly.gameState.balens, 300);
});

test('second skill unlock rejects low-level, invalid, and insufficient-funds requests without partial charging', () => {
  const lowLevel = account(SECOND_SKILL_UNLOCK_MIN_LEVEL - 1);
  const lowLevelBefore = structuredClone(lowLevel.gameState);
  assert.deepEqual(unlockSecondSkill(lowLevel, { payType: 0 }, 600), {
    ok: false, reason: 'character-level-too-low',
  });
  assert.deepEqual(lowLevel.gameState, lowLevelBefore);

  const invalid = account();
  const invalidBefore = structuredClone(invalid.gameState);
  assert.deepEqual(unlockSecondSkill(invalid, { payType: 2 }, 600), {
    ok: false, reason: 'invalid-payment-type',
  });
  assert.deepEqual(invalid.gameState, invalidBefore);

  const poor = account(SECOND_SKILL_UNLOCK_MIN_LEVEL, { balens: 250, boundBalens: 100 });
  const poorBefore = structuredClone(poor.gameState);
  assert.deepEqual(unlockSecondSkill(poor, { payType: 0 }, 600), {
    ok: false, reason: 'not-enough-balens', cost: 600,
  });
  assert.deepEqual(poor.gameState, poorBefore);
});

test('skill loadout switching is validated and persisted independently from talent unlock state', () => {
  const player = account(SECOND_SKILL_UNLOCK_MIN_LEVEL, {
    isActiveSecond: true,
    talentIndex: 1,
  });
  assert.deepEqual(switchSkillLoadout(player, 1), {
    ok: false, reason: 'second-skill-locked',
  });
  assert.equal(player.gameState.skillIndex, undefined);

  unlockSecondSkill(player, { payType: 0 }, 0);
  assert.deepEqual(switchSkillLoadout(player, 1), { ok: true, index: 1 });
  assert.equal(player.gameState.skillIndex, 1);
  assert.equal(player.gameState.isActiveSecond, true);
  assert.equal(player.gameState.talentIndex, 1);
  assert.deepEqual(switchSkillLoadout(player, 7), {
    ok: false, reason: 'invalid-skill-index',
  });

  const lowLevel = account(SECOND_SKILL_UNLOCK_MIN_LEVEL - 1, { doubleSkillUnlocked: true });
  assert.deepEqual(switchSkillLoadout(lowLevel, 1), {
    ok: false, reason: 'character-level-too-low',
  });
});

test('repeated second-skill activation is idempotent and does not charge again', () => {
  const player = account();
  const first = unlockSecondSkill(player, { payType: 0 }, 600);
  const afterFirst = structuredClone(player.gameState);
  assert.deepEqual(unlockSecondSkill(player, { payType: 0 }, 600), {
    ok: true, alreadyUnlocked: true, cost: 0,
  });
  assert.deepEqual(player.gameState, afterFirst);
  assert.equal(first.ok, true);
});
