'use strict';

// Amnesia (AttackType 39, audit Fase 1): the first N non-default
// actives are disabled, where N is the status's disabledCount
// (AttackValue: 1 for runes 9701/9702, 3 for 9703-9705).

const test = require('node:test');
const assert = require('node:assert/strict');
const { amnesiaDisabledSkillIds } = require('./battle-amnesia');

test('amnesiaDisabledSkillIds: the first N non-default actives, in list order', () => {
  // Tower Warrior: default 10000, actives Slasher 10711 + Ultimate 10811.
  const warrior = { skillIds: [10000, 10711, 10811], defaultSkillId: 10000 };
  assert.deepEqual(amnesiaDisabledSkillIds({ ...warrior, disabledCount: 1 }), [10711]);
  assert.deepEqual(amnesiaDisabledSkillIds({ ...warrior, disabledCount: 3 }), [10711, 10811]);
  assert.deepEqual(amnesiaDisabledSkillIds({ ...warrior, disabledCount: 0 }), []);
  assert.deepEqual(amnesiaDisabledSkillIds({ ...warrior, disabledCount: undefined }), []);
});

test('amnesiaDisabledSkillIds: the default attack is never disabled', () => {
  // Even with a huge count, the default stays usable.
  assert.deepEqual(amnesiaDisabledSkillIds({
    skillIds: [10000, 10711, 10811], defaultSkillId: 10000, disabledCount: 99,
  }), [10711, 10811]);
  // A list holding only the default disables nothing.
  assert.deepEqual(amnesiaDisabledSkillIds({
    skillIds: [10000], defaultSkillId: 10000, disabledCount: 3,
  }), []);
});

test('amnesiaDisabledSkillIds: duplicates and stray ids are ignored', () => {
  assert.deepEqual(amnesiaDisabledSkillIds({
    skillIds: [10711, 10711, 0, -5, 10811, 10000], defaultSkillId: 10000, disabledCount: 3,
  }), [10711, 10811]);
  assert.deepEqual(amnesiaDisabledSkillIds({
    skillIds: null, defaultSkillId: 10000, disabledCount: 3,
  }), []);
  assert.deepEqual(amnesiaDisabledSkillIds({}), []);
});
