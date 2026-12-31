'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BOSS_IMMUNE_RUNE_SON_TYPES, isBossEnemyTarget } = require('./battle-boss');

test('the four boss-immune rune families are Chaos, Amnesia, Blood and Mire', () => {
  assert.deepEqual([...BOSS_IMMUNE_RUNE_SON_TYPES].sort((a, b) => a - b),
    [9006, 9007, 9008, 9010]);
  for (const sonType of [9001, 9002, 9003, 9004, 9005, 9009]) {
    assert.equal(BOSS_IMMUNE_RUNE_SON_TYPES.has(sonType), false,
      `SonType ${sonType} is not boss-immune`);
  }
});

test('a hero-kind enemy is a boss, pawns and guards are not', () => {
  const battle = {
    campaignType: 'wilds',
    enemyLivingIds: [101, 102, 103],
    enemyTemplateKinds: ['hero', 'pawn', 'guard'],
  };
  assert.equal(isBossEnemyTarget(battle, 101), true, 'Wilds Chimera (kind hero)');
  assert.equal(isBossEnemyTarget(battle, 102), false, 'pawn');
  assert.equal(isBossEnemyTarget(battle, 103), false, 'guard');
  assert.equal(isBossEnemyTarget(battle, 999), false, 'unknown living id');
  assert.equal(isBossEnemyTarget(battle, 0), false);
  assert.equal(isBossEnemyTarget(null, 101), false);
  assert.equal(isBossEnemyTarget({}, 101), false);
});

test('a World Boss battle is boss-only by construction', () => {
  const battle = {
    campaignType: 'world-boss',
    enemyLivingIds: [201],
    enemyTemplateKinds: ['hero'],
  };
  assert.equal(isBossEnemyTarget(battle, 201), true);
});
