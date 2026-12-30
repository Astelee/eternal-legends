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

// The board the client renders (bundle 4.2.1.0, rolePointByPos) is a 3x3
// grid whose columns are the depth axis: the front column (closest to the
// enemy) is 1/4/7, the middle column is 2/5/8 and the back column
// (farthest from the enemy) is 3/6/9. The player's side only ever uses
// the middle and back columns, so the formation panel's two rows map onto
// them: the panel's front side is the middle column and its back side is
// the back column. (The BATTLE_*_ROW constants above group the six legal
// positions by horizontal row — top/middle/bottom — and are kept as-is
// because skill targeting reads them; they are NOT the front/back axis.)
// Within a column the troops take the outer slots (top, bottom) and the
// hero takes the middle slot — exactly how the panel draws them, and
// exactly the official Endless Path layout (troops at 3 and 9, hero at 5).
const FORMATION_FRONT_COLUMN = [2, 5, 8];
const FORMATION_BACK_COLUMN = [3, 6, 9];
const FORMATION_FRONT_TROOP_ORDER = [2, 8, 5];
const FORMATION_BACK_TROOP_ORDER = [3, 9, 6];
const FORMATION_FRONT_HERO_ORDER = [5, 2, 8];
const FORMATION_BACK_HERO_ORDER = [6, 3, 9];

// Translates the saved panel choice (gameState.armyFightPositions, written
// by C_ARMYPOS_EDIT) into battle-board positions. The Barracks stores
// complementary codes: Frontal is hero=3/pawn=2, Traseira is hero=2/pawn=3.
// A missing or invalid formation defaults to Traseira — the panel's own
// fallback selection and the official default layout (hero 5, troops 3/9).
function formationBattlePositions(armyFightPositions) {
  const heroPos = Number(armyFightPositions && armyFightPositions.heroPos);
  const pawnPos = Number(armyFightPositions && armyFightPositions.pawnPos);
  const saved = [2, 3].includes(heroPos) && [2, 3].includes(pawnPos) && heroPos !== pawnPos;
  const troopsFront = saved ? pawnPos === 2 : false;
  return {
    saved,
    troopsFront,
    troopOrder: troopsFront ? FORMATION_FRONT_TROOP_ORDER : FORMATION_BACK_TROOP_ORDER,
    heroOrder: saved
      ? (heroPos === 2 ? FORMATION_FRONT_HERO_ORDER : FORMATION_BACK_HERO_ORDER)
      : FORMATION_FRONT_HERO_ORDER,
  };
}

function isBattleFormationPosition(position) {
  return BATTLE_FORMATION_POSITIONS.includes(Number(position));
}

// Multiplayer guard formation (Diego, 2026-12-30): in a multiplayer
// fight the guard stands only directly in front of or directly behind
// the hero — same row, adjacent column. The player's side uses only the
// middle column (2/5/8) and the back column (3/6/9), so the paired slot
// is the other column's cell in the same row: hero 5 <-> guard 6
// (behind), hero 6 <-> guard 5 (in front), hero 2 <-> guard 3, hero 3
// <-> guard 2, hero 8 <-> guard 9, hero 9 <-> guard 8. The true front
// column (1/4/7) is never a player cell, so "in front" for a hero
// already in the middle column is the back column behind him, and vice
// versa. A hero outside the six formation cells has no beside slot.
const GUARD_BESIDE_HERO_POSITIONS = Object.freeze({
  2: 3, 3: 2, 5: 6, 6: 5, 8: 9, 9: 8,
});

function guardPositionBesideHero(heroPosition) {
  return GUARD_BESIDE_HERO_POSITIONS[Number(heroPosition)] || 0;
}

function isGuardPositionBesideHero(heroPosition, guardPosition) {
  return guardPositionBesideHero(heroPosition) === Number(guardPosition)
    && Number(guardPosition) > 0;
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
  FORMATION_FRONT_COLUMN,
  FORMATION_BACK_COLUMN,
  FORMATION_FRONT_TROOP_ORDER,
  FORMATION_BACK_TROOP_ORDER,
  FORMATION_FRONT_HERO_ORDER,
  FORMATION_BACK_HERO_ORDER,
  formationBattlePositions,
  isBattleFormationPosition,
  battleFormationRow,
  GUARD_BESIDE_HERO_POSITIONS,
  guardPositionBesideHero,
  isGuardPositionBesideHero,
};
