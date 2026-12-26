'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BATTLE_BACK_ROW,
  BATTLE_MIDDLE_ROW,
  BATTLE_FRONT_ROW,
  BATTLE_FORMATION_POSITIONS,
  battleFormationRow,
  isBattleFormationPosition,
} = require('./battle-formation');

test('battle formation uses the six actual 3x2 slots', () => {
  assert.deepEqual(BATTLE_BACK_ROW, [2, 3]);
  assert.deepEqual(BATTLE_MIDDLE_ROW, [5, 6]);
  assert.deepEqual(BATTLE_FRONT_ROW, [8, 9]);
  assert.deepEqual(BATTLE_FORMATION_POSITIONS, [2, 3, 5, 6, 8, 9]);
  assert.deepEqual([1, 4, 7].map(isBattleFormationPosition), [false, false, false]);
  assert.deepEqual([2, 5, 8].map(battleFormationRow), ['back', 'middle', 'front']);
});
