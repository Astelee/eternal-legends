'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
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
  battleFormationRow,
  isBattleFormationPosition,
  GUARD_BESIDE_HERO_POSITIONS,
  guardPositionBesideHero,
  isGuardPositionBesideHero,
} = require('./battle-formation');

test('battle formation uses the six actual 3x2 slots', () => {
  assert.deepEqual(BATTLE_BACK_ROW, [2, 3]);
  assert.deepEqual(BATTLE_MIDDLE_ROW, [5, 6]);
  assert.deepEqual(BATTLE_FRONT_ROW, [8, 9]);
  assert.deepEqual(BATTLE_FORMATION_POSITIONS, [2, 3, 5, 6, 8, 9]);
  assert.deepEqual([1, 4, 7].map(isBattleFormationPosition), [false, false, false]);
  assert.deepEqual([2, 5, 8].map(battleFormationRow), ['back', 'middle', 'front']);
});

test('formation columns are the middle and back columns of the client board', () => {
  // Client rolePointByPos: front column 1/4/7, middle column 2/5/8, back
  // column 3/6/9. The player's side only uses the middle and back ones.
  assert.deepEqual(FORMATION_FRONT_COLUMN, [2, 5, 8]);
  assert.deepEqual(FORMATION_BACK_COLUMN, [3, 6, 9]);
  assert.deepEqual([...FORMATION_FRONT_COLUMN, ...FORMATION_BACK_COLUMN].sort((a, b) => a - b),
    BATTLE_FORMATION_POSITIONS);
});

test('Frontal puts both troops in front of the hero', () => {
  // Panel Frontal: hero=3/pawn=2. Troops take the front column's outer
  // slots (top 2, bottom 8); the hero takes the back column middle (6).
  const positions = formationBattlePositions({ heroPos: 3, pawnPos: 2 });
  assert.equal(positions.saved, true);
  assert.equal(positions.troopsFront, true);
  assert.deepEqual(positions.troopOrder, FORMATION_FRONT_TROOP_ORDER);
  assert.deepEqual([...positions.troopOrder].sort((a, b) => a - b), [2, 5, 8]);
  assert.deepEqual(positions.troopOrder.slice(0, 2), [2, 8]);
  assert.deepEqual(positions.heroOrder, FORMATION_BACK_HERO_ORDER);
  assert.equal(positions.heroOrder[0], 6);
});

test('Traseira puts both troops behind the hero', () => {
  // Panel Traseira: hero=2/pawn=3. Troops take the back column's outer
  // slots (top 3, bottom 9); the hero takes the front column middle (5).
  // This is the official Endless Path layout (troops 3/9, hero 5).
  const positions = formationBattlePositions({ heroPos: 2, pawnPos: 3 });
  assert.equal(positions.saved, true);
  assert.equal(positions.troopsFront, false);
  assert.deepEqual(positions.troopOrder, FORMATION_BACK_TROOP_ORDER);
  assert.deepEqual(positions.troopOrder.slice(0, 2), [3, 9]);
  assert.deepEqual(positions.heroOrder, FORMATION_FRONT_HERO_ORDER);
  assert.equal(positions.heroOrder[0], 5);
});

test('no saved formation defaults to Traseira like the panel', () => {
  for (const formation of [undefined, null, {}, { heroPos: 0, pawnPos: 0 },
    { heroPos: 2, pawnPos: 2 }, { heroPos: 5, pawnPos: 3 }]) {
    const positions = formationBattlePositions(formation);
    assert.equal(positions.saved, false, JSON.stringify(formation));
    assert.equal(positions.troopsFront, false, JSON.stringify(formation));
    assert.deepEqual(positions.troopOrder, FORMATION_BACK_TROOP_ORDER);
    assert.equal(positions.heroOrder[0], 5, JSON.stringify(formation));
  }
});

test('formation orders only use legal formation positions', () => {
  for (const order of [FORMATION_FRONT_TROOP_ORDER, FORMATION_BACK_TROOP_ORDER,
    FORMATION_FRONT_HERO_ORDER, FORMATION_BACK_HERO_ORDER]) {
    assert.equal(order.length, 3);
    assert.equal(new Set(order).size, 3);
    assert.ok(order.every((position) => isBattleFormationPosition(position)));
  }
});

test('multiplayer guard stands only directly in front of or behind the hero (C3)', () => {
  // Same row, adjacent column: the hero's column is the middle (2/5/8)
  // or the back (3/6/9), so "in front" for a back-column hero is the
  // middle column, and "behind" for a middle-column hero is the back
  // column. The true front column (1/4/7) is never a player cell.
  assert.deepEqual(GUARD_BESIDE_HERO_POSITIONS, {
    2: 3, 3: 2, 5: 6, 6: 5, 8: 9, 9: 8,
  });
  assert.equal(guardPositionBesideHero(5), 6);
  assert.equal(guardPositionBesideHero(6), 5);
  assert.equal(guardPositionBesideHero(2), 3);
  assert.equal(guardPositionBesideHero(3), 2);
  assert.equal(guardPositionBesideHero(8), 9);
  assert.equal(guardPositionBesideHero(9), 8);
  // No beside slot outside the six formation cells.
  assert.equal(guardPositionBesideHero(1), 0);
  assert.equal(guardPositionBesideHero(4), 0);
  assert.equal(guardPositionBesideHero(7), 0);
  assert.equal(guardPositionBesideHero(0), 0);
  assert.equal(guardPositionBesideHero(undefined), 0);
});

test('beside-hero check accepts only the paired slot', () => {
  assert.equal(isGuardPositionBesideHero(5, 6), true);
  assert.equal(isGuardPositionBesideHero(6, 5), true);
  assert.equal(isGuardPositionBesideHero(2, 3), true);
  assert.equal(isGuardPositionBesideHero(3, 2), true);
  // Same column, top/bottom edge, or the hero's own cell: not beside.
  assert.equal(isGuardPositionBesideHero(5, 2), false);
  assert.equal(isGuardPositionBesideHero(5, 8), false);
  assert.equal(isGuardPositionBesideHero(5, 3), false);
  assert.equal(isGuardPositionBesideHero(5, 5), false);
  assert.equal(isGuardPositionBesideHero(6, 9), false);
  assert.equal(isGuardPositionBesideHero(6, 3), false);
});
