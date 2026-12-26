'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { enemyDefenderRoster, enemySkillTargets } = require('./battle-targets');

const allEnemies = {
  AcceptObject: 3,
  Description_en: 'Deals magic damage to all enemies.',
};

test('ordinary enemy skills can target troops, the deployed Guard, and the character', () => {
  const battle = {
    campaignType: 'campaign',
    allyLivingIds: [2, 3],
    allyHp: [100, 0],
    allyMaxHp: [100, 100],
    allyPositions: [7, 8],
    sylphActor: { livingId: 0x10000005, hp: 80, maxHp: 100, pos: 0 },
    guardActor: { livingId: 0x20000005, hp: 80, maxHp: 100, pos: 1 },
    heroHp: 70,
    heroMaxHp: 100,
  };
  const roster = enemyDefenderRoster(battle);
  assert.deepEqual(roster.map((entry) => entry.livingId), [2, 0x10000005, 0x20000005, 1]);
  assert.deepEqual(enemySkillTargets(allEnemies, battle, roster)
    .map((entry) => entry.livingId), [2, 0x10000005, 0x20000005, 1]);
  assert.deepEqual(enemySkillTargets({ AcceptObject: 5,
    Description_en: 'Deals damage to the enemy with the lowest percentage of HP.' }, battle)
    .map((entry) => entry.livingId), [1]);
  assert.deepEqual(enemySkillTargets({ AcceptObject: 17,
    Description_en: 'Deals physical damage to random one target (player first).' }, battle)
    .map((entry) => entry.livingId), [1],
  'a release skill with player-first targeting bypasses surviving troops and the Guard');
});

test('Guard Expedition keeps the character out and does not duplicate Guards', () => {
  const battle = {
    campaignType: 'guard-expedition',
    allyLivingIds: [0x20000005, 0x20000006],
    allyHp: [80, 50],
    allyMaxHp: [100, 100],
    allyPositions: [1, 2],
    guardActor: { livingId: 0x20000005, hp: 80, maxHp: 100, pos: 1 },
    heroHp: 0,
    heroMaxHp: 100,
  };
  assert.deepEqual(enemySkillTargets(allEnemies, battle)
    .map((entry) => entry.livingId), [0x20000005, 0x20000006]);
});

test('a defeated ordinary Guard is removed while the living character remains targetable', () => {
  const battle = {
    campaignType: 'campaign',
    allyLivingIds: [],
    allyHp: [],
    allyMaxHp: [],
    allyPositions: [],
    guardActor: { livingId: 0x20000005, hp: 0, maxHp: 100, pos: 1 },
    heroHp: 70,
    heroMaxHp: 100,
  };
  assert.deepEqual(enemySkillTargets(allEnemies, battle)
    .map((entry) => entry.livingId), [1]);
});

test('a defeated Sylph is removed without removing a living character', () => {
  const battle = {
    campaignType: 'release-campaign',
    allyLivingIds: [],
    allyHp: [],
    allyMaxHp: [],
    allyPositions: [],
    sylphActor: { livingId: 0x10000005, hp: 0, maxHp: 100, pos: 0 },
    heroHp: 70,
    heroMaxHp: 100,
  };
  assert.deepEqual(enemySkillTargets(allEnemies, battle)
    .map((entry) => entry.livingId), [1]);
});
