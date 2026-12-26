'use strict';

// The player's battle formation is 3x2: three rows with two positions each.
const BATTLE_BACK_ROW = [2, 3];
const BATTLE_MIDDLE_ROW = [5, 6];
const BATTLE_FRONT_ROW = [8, 9];
const BATTLE_FORMATION_POSITIONS = [
  ...BATTLE_BACK_ROW,
  ...BATTLE_MIDDLE_ROW,
  ...BATTLE_FRONT_ROW,
];

function isBattleFormationPosition(position) {
  return BATTLE_FORMATION_POSITIONS.includes(Number(position));
}

function battleFormationRow(position) {
  const value = Number(position);
  if (BATTLE_BACK_ROW.includes(value)) return 'back';
  if (BATTLE_MIDDLE_ROW.includes(value)) return 'middle';
  if (BATTLE_FRONT_ROW.includes(value)) return 'front';
  return '';
}

module.exports = {
  BATTLE_BACK_ROW,
  BATTLE_MIDDLE_ROW,
  BATTLE_FRONT_ROW,
  BATTLE_FORMATION_POSITIONS,
  isBattleFormationPosition,
  battleFormationRow,
};
