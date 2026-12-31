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
    enemyTemplateIds: [16371, 1001, 2001],
  };
  // No template lookup: the old kind-only answer (boss) is kept.
  assert.equal(isBossEnemyTarget(battle, 101), true, 'Wilds Chimera (kind hero)');
  assert.equal(isBossEnemyTarget(battle, 102), false, 'pawn');
  assert.equal(isBossEnemyTarget(battle, 103), false, 'guard');
  assert.equal(isBossEnemyTarget(battle, 999), false, 'unknown living id');
  assert.equal(isBossEnemyTarget(battle, 0), false);
  assert.equal(isBossEnemyTarget(null, 101), false);
  assert.equal(isBossEnemyTarget({}, 101), false);
});

test('with a template lookup, a playable-class shell is not a boss (Fase 7)', () => {
  // t_s_herotemplate: HeroType 1 is exactly the 9 playable class rows
  // (Jobs 1/2/3); HeroType 3 is the 1,511 NPC rows (Job 10). The King
  // Tower defender trio fights on the base class templates, so the
  // Amnesia rune must land on them; the Wilds Chimera (16371) stays a
  // boss. An unresolvable template fails closed (boss).
  const templateFor = (templateId) => ({
    16371: { TemplateId: 16371, HeroType: 3 },
    7: { TemplateId: 7, HeroType: 1 },
    8: { TemplateId: 8, HeroType: 1 },
    9: { TemplateId: 9, HeroType: 1 },
  }[Number(templateId)] || null);
  const battle = {
    campaignType: 'release-campaign',
    enemyLivingIds: [2, 3, 4, 5],
    enemyTemplateKinds: ['hero', 'hero', 'hero', 'hero'],
    enemyTemplateIds: [7, 8, 9, 999999],
  };
  assert.equal(isBossEnemyTarget(battle, 2, templateFor), false, 'Warrior bot (class template 7)');
  assert.equal(isBossEnemyTarget(battle, 3, templateFor), false, 'Archer bot (class template 8)');
  assert.equal(isBossEnemyTarget(battle, 4, templateFor), false, 'Mage bot (class template 9)');
  assert.equal(isBossEnemyTarget(battle, 5, templateFor), true, 'unknown template fails closed');
  const chimeraBattle = {
    campaignType: 'wilds',
    enemyLivingIds: [101],
    enemyTemplateKinds: ['hero'],
    enemyTemplateIds: [16371],
  };
  assert.equal(isBossEnemyTarget(chimeraBattle, 101, templateFor), true, 'Wilds Chimera stays a boss');
});

test('a World Boss battle is boss-only by construction', () => {
  const battle = {
    campaignType: 'world-boss',
    enemyLivingIds: [201],
    enemyTemplateKinds: ['hero'],
  };
  assert.equal(isBossEnemyTarget(battle, 201), true);
});
