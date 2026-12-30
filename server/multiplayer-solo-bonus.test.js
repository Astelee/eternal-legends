'use strict';

// C1/C2 — solo multiplayer bonus (+50% attack/HP, battle-scoped) and the
// multiplayer definition (official t_s_campaign Capacity > 1).
// Run: node --test server/multiplayer-solo-bonus.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SOLO_MULTIPLAYER_BONUS_PERCENT,
  SOLO_MULTIPLAYER_BONUS_MULTIPLIER,
  isMultiplayerCampaignCapacity,
  isSoloMultiplayerRoom,
  soloMultiplayerBonusApplies,
  applySoloMultiplayerBonusToHero,
} = require('./multiplayer-solo-bonus');

test('the solo bonus is the +50% Diego set, nothing invented', () => {
  assert.equal(SOLO_MULTIPLAYER_BONUS_PERCENT, 50);
  assert.equal(SOLO_MULTIPLAYER_BONUS_MULTIPLIER, 1.5);
});

test('multiplayer means official Capacity > 1', () => {
  // Hall of Heroes, Infernal Forest and every other Capacity-3 release
  // campaign need more than 1 player; Capacity 1 is solo by design.
  assert.equal(isMultiplayerCampaignCapacity(3), true);
  assert.equal(isMultiplayerCampaignCapacity(2), true);
  assert.equal(isMultiplayerCampaignCapacity(10000), true);
  assert.equal(isMultiplayerCampaignCapacity(1), false);
  assert.equal(isMultiplayerCampaignCapacity(0), false);
  assert.equal(isMultiplayerCampaignCapacity(undefined), false);
  assert.equal(isMultiplayerCampaignCapacity('3'), true);
});

test('solo means nobody else in the room', () => {
  assert.equal(isSoloMultiplayerRoom(1), true);
  assert.equal(isSoloMultiplayerRoom(0), true);
  assert.equal(isSoloMultiplayerRoom(2), false);
  assert.equal(isSoloMultiplayerRoom(3), false);
});

test('the bonus applies only to a solo entry into a multiplayer', () => {
  assert.equal(soloMultiplayerBonusApplies({ campaignCapacity: 3, roomPlayerCount: 1 }), true);
  assert.equal(soloMultiplayerBonusApplies({ campaignCapacity: 3, roomPlayerCount: 2 }), false);
  assert.equal(soloMultiplayerBonusApplies({ campaignCapacity: 3, roomPlayerCount: 3 }), false);
  assert.equal(soloMultiplayerBonusApplies({ campaignCapacity: 1, roomPlayerCount: 1 }), false);
  assert.equal(soloMultiplayerBonusApplies({ campaignCapacity: 1, roomPlayerCount: 2 }), false);
  assert.equal(soloMultiplayerBonusApplies({}), false);
});

test('the bonus scales attack and HP by 1.5x, and nothing else', () => {
  const hero = {
    maxHp: 4000000, initHp: 4000000, hp: 4000000,
    phyAttack: 100000, magAttack: 80000,
    phyDefence: 50000, magDefence: 40000,
    sp: 110, spMax: 210, fightCapacity: 13748924,
    forceHit: 1000, parry: 500,
  };
  applySoloMultiplayerBonusToHero(hero);
  assert.equal(hero.maxHp, 6000000);
  assert.equal(hero.initHp, 6000000);
  assert.equal(hero.hp, 6000000);
  assert.equal(hero.phyAttack, 150000);
  assert.equal(hero.magAttack, 120000);
  // Defence, rage and the VISIBLE power never move: the account gains
  // no visible power from the bonus, so it cannot inflate rank.
  assert.equal(hero.phyDefence, 50000);
  assert.equal(hero.magDefence, 40000);
  assert.equal(hero.sp, 110);
  assert.equal(hero.spMax, 210);
  assert.equal(hero.fightCapacity, 13748924);
  assert.equal(hero.forceHit, 1000);
  assert.equal(hero.parry, 500);
});

test('the bonus floors and caps at INT32_MAX', () => {
  const hero = { maxHp: 100, initHp: 101, hp: 99, phyAttack: 3, magAttack: 1 };
  applySoloMultiplayerBonusToHero(hero);
  assert.equal(hero.maxHp, 150);
  assert.equal(hero.initHp, 151);
  assert.equal(hero.hp, 148);
  assert.equal(hero.phyAttack, 4);
  assert.equal(hero.magAttack, 1);
  const huge = { maxHp: 2147483647, hp: 2147483647, phyAttack: 2000000000, magAttack: 0 };
  applySoloMultiplayerBonusToHero(huge);
  assert.equal(huge.maxHp, 2147483647);
  assert.equal(huge.hp, 2147483647);
  assert.equal(huge.phyAttack, 2147483647);
  assert.equal(huge.magAttack, 0);
});

test('the bonus tolerates a missing or partial hero role', () => {
  assert.equal(applySoloMultiplayerBonusToHero(null), null);
  assert.equal(applySoloMultiplayerBonusToHero(undefined), undefined);
  const partial = applySoloMultiplayerBonusToHero({ phyAttack: 10 });
  assert.equal(partial.phyAttack, 15);
  assert.equal(partial.maxHp, 1);
});
