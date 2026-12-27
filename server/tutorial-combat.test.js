'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  updateTutorialRage,
  LOCAL_BATTLE_PLAYER_HERO_ID,
  isLocalBattlePlayerHeroOrder,
  queueTutorialHeroSkill,
  takeQueuedTutorialHeroSkill,
  persistedHeroRage,
  startingHeroRage,
  clampHeroRage,
} = require('./tutorial-combat');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const skillFile = fs.readdirSync(configDir)
  .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
assert.ok(skillFile, 'bundled skill template table is present');
const skillRows = JSON.parse(fs.readFileSync(path.join(configDir, skillFile), 'utf8')).t_s_skilltemplate;
const skillById = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));

test('battle skill orders use the local hero ID rather than the SQL account ID', () => {
  const kerrigan = { userId: 2 };
  const battle = { playerHeroId: LOCAL_BATTLE_PLAYER_HERO_ID };
  const clientOrder = { heroId: 1, skillId: 10711 };

  assert.equal(kerrigan.userId, 2);
  assert.equal(isLocalBattlePlayerHeroOrder(battle, clientOrder), true);
  assert.equal(isLocalBattlePlayerHeroOrder(battle, { ...clientOrder, heroId: 2 }), false);
});

test('class follow-up skills consume their bundled rage costs', () => {
  for (const [skillId, currentRage, expectedCost] of [
    [10811, 20, -10], // Knight: Ultimate Slasher
    [20811, 20, -10], // Archer: Multi-shot
    [30811, 20, -16], // Mage: Rain of Fire
  ]) {
    const skill = skillById.get(skillId);
    assert.ok(skill, `bundled skill ${skillId} exists`);
    assert.equal(Number(skill.Cost), expectedCost);

    const result = updateTutorialRage(currentRage, skill);
    assert.equal(result.canUse, true);
    assert.equal(result.rage, currentRage + expectedCost);
    assert.equal(result.spAdded, expectedCost);
  }
});

test('class follow-up skills cannot be used without enough rage', () => {
  for (const skillId of [10811, 20811, 30811]) {
    const skill = skillById.get(skillId);
    assert.ok(skill, `bundled skill ${skillId} exists`);
    assert.equal(updateTutorialRage(Math.abs(Number(skill.Cost)) - 1, skill).canUse, false);
  }
});

test('hero skill clicks queue during an automatic turn and are consumed on the next hero turn', () => {
  const battle = { queuedHeroSkillId: 0, queuedBlessingSkillId: 0, awaitingBlessingSkillInput: false };
  assert.equal(queueTutorialHeroSkill(battle, 10811), true);
  assert.equal(takeQueuedTutorialHeroSkill(battle), 10811);
  assert.equal(battle.queuedHeroSkillId, 0);
  assert.equal(battle.queuedBlessingSkillId, 0);
});

test('using the queued blessing skill clears its one-time battle prompt', () => {
  const battle = { queuedHeroSkillId: 0, queuedBlessingSkillId: 0, awaitingBlessingSkillInput: true };
  assert.equal(queueTutorialHeroSkill(battle, 10811), true);
  assert.equal(battle.queuedBlessingSkillId, 10811);
  assert.equal(takeQueuedTutorialHeroSkill(battle), 10811);
  assert.equal(battle.awaitingBlessingSkillInput, false);
  assert.equal(battle.queuedBlessingSkillId, 0);
});

test('rage left over from the previous battle carries into the next one', () => {
  // A new character with no fashion starts at 0 and keeps what it earned.
  assert.equal(startingHeroRage({}, 0), 0);
  assert.equal(startingHeroRage({ heroRage: 40 }, 0), 40);
  assert.equal(startingHeroRage({ heroRage: 40 }, 25), 40, 'carry-over beats a lower fashion bonus');
  assert.equal(startingHeroRage({ heroRage: 10 }, 25), 25, 'a higher fashion bonus still applies');
  assert.equal(startingHeroRage({ heroRage: 100 }, 0), 100, 'a full bar carries over');
  assert.equal(startingHeroRage({ heroRage: 150 }, 0), 100, 'carry-over is capped at the 100 rage maximum');
  assert.equal(startingHeroRage({ heroRage: -5 }, 0), 0, 'a negative stored value reads as 0');
  assert.equal(startingHeroRage(null, 0), 0, 'a missing gameState reads as 0');
  assert.equal(startingHeroRage({ heroRage: 'not a number' }, 0), 0);
});

test('rage persisted at battle end is clamped to the 0-100 bar', () => {
  assert.equal(clampHeroRage(37), 37);
  assert.equal(clampHeroRage(0), 0);
  assert.equal(clampHeroRage(100), 100);
  assert.equal(clampHeroRage(250), 100);
  assert.equal(clampHeroRage(-20), 0);
  assert.equal(clampHeroRage(undefined), 0);
  assert.equal(persistedHeroRage({ heroRage: 63 }), 63);
  assert.equal(persistedHeroRage({}), 0);
  assert.equal(persistedHeroRage({ heroRage: 101 }), 100);
});
