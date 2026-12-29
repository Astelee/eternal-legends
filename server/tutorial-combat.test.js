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
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
  TUTORIAL_BATTLE_CRIT_PITY_ATTACKS,
  resolveTutorialBattleCrit,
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

test('critical-hit chance rises with net ForceHit and stays inside 2%-35%', () => {
  const closeTo = (actual, expected) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${actual} to be close to ${expected}`);
  };
  // Base 5% with no net ForceHit.
  closeTo(tutorialBattleCritChance(0, 0), 0.05);
  closeTo(tutorialBattleCritChance(100, 100), 0.05);
  // +1% per 150 net ForceHit: 1500 net -> 15%.
  closeTo(tutorialBattleCritChance(1500, 0), 0.15);
  // A well-geared hero (3000 net) crits ~25%.
  closeTo(tutorialBattleCritChance(3000, 0), 0.25);
  // Tenacity reduces the net; a huge Tenacity gap floors at 2%, never 0.
  closeTo(tutorialBattleCritChance(100, 10000), 0.02);
  // A huge ForceHit advantage caps at 35%, never near-always.
  closeTo(tutorialBattleCritChance(100000, 0), 0.35);
  // Negative inputs are treated as 0.
  closeTo(tutorialBattleCritChance(-50, -50), 0.05);
});

test('critical-hit chance can be overridden by environment for tuning and tests', () => {
  const previous = process.env.WARTUNE_BATTLE_CRIT_CHANCE;
  try {
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '1';
    assert.equal(tutorialBattleCritChance(0, 0), 1);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '0';
    assert.equal(tutorialBattleCritChance(3000, 0), 0);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '0.5';
    assert.equal(tutorialBattleCritChance(0, 0), 0.5);
    // Out-of-range or non-numeric values fall back to the formula.
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '2';
    assert.equal(tutorialBattleCritChance(0, 0), 0.05);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = 'not-a-number';
    assert.equal(tutorialBattleCritChance(0, 0), 0.05);
  } finally {
    if (previous === undefined) delete process.env.WARTUNE_BATTLE_CRIT_CHANCE;
    else process.env.WARTUNE_BATTLE_CRIT_CHANCE = previous;
  }
});

test('critical-hit multiplier defaults to 1.5x and honours the environment override', () => {
  const previous = process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER;
  try {
    delete process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER;
    assert.equal(tutorialBattleCritMultiplier(), 1.5);
    process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER = '2';
    assert.equal(tutorialBattleCritMultiplier(), 2);
    process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER = '0';
    assert.equal(tutorialBattleCritMultiplier(), 1.5);
    process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER = 'not-a-number';
    assert.equal(tutorialBattleCritMultiplier(), 1.5);
  } finally {
    if (previous === undefined) delete process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER;
    else process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER = previous;
  }
});

test('critical-hit pity guarantees a crit after four straight non-crit hero attacks', () => {
  // A fresh hero (ForceHit 100 vs 0 Tenacity) sits at ~5.7%: with a roll
  // that always misses, the drought climbs one per attack and the fifth
  // attack is a guaranteed crit, so the player sees one within a few
  // short tutorial battles instead of never.
  assert.equal(TUTORIAL_BATTLE_CRIT_PITY_ATTACKS, 4);
  const neverCrits = () => 0.99;
  let state = resolveTutorialBattleCrit(100, 0, 0, neverCrits);
  assert.deepEqual(state, { isCrit: false, chance: 0.05666666666666667, drought: 1, pitied: false });
  state = resolveTutorialBattleCrit(100, 0, state.drought, neverCrits);
  assert.equal(state.drought, 2);
  state = resolveTutorialBattleCrit(100, 0, state.drought, neverCrits);
  assert.equal(state.drought, 3);
  state = resolveTutorialBattleCrit(100, 0, state.drought, neverCrits);
  assert.equal(state.drought, 4);
  // Fifth attack: pity fires even though the roll would miss.
  state = resolveTutorialBattleCrit(100, 0, state.drought, neverCrits);
  assert.deepEqual(state, { isCrit: true, chance: 1, drought: 0, pitied: true });
});

test('critical-hit pity resets on a natural crit and ignores bad drought values', () => {
  // A natural crit resets the drought to zero.
  assert.deepEqual(
    resolveTutorialBattleCrit(3000, 0, 3, () => 0.01),
    { isCrit: true, chance: 0.25, drought: 0, pitied: false },
  );
  // A natural miss below the pity threshold just climbs the drought.
  assert.deepEqual(
    resolveTutorialBattleCrit(100, 0, 1, () => 0.99).drought,
    2,
  );
  // Negative, missing or non-numeric drought reads as zero.
  assert.equal(resolveTutorialBattleCrit(100, 0, -5, () => 0.99).drought, 1);
  assert.equal(resolveTutorialBattleCrit(100, 0, undefined, () => 0.99).drought, 1);
  assert.equal(resolveTutorialBattleCrit(100, 0, 'junk', () => 0.99).drought, 1);
});

test('critical-hit pity does not override a forced environment chance', () => {
  const previous = process.env.WARTUNE_BATTLE_CRIT_CHANCE;
  try {
    // Forced 0 stays 0 even past the pity threshold (the wire tests rely
    // on this), and forced 1 still crits and resets the drought.
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '0';
    assert.deepEqual(
      resolveTutorialBattleCrit(100, 0, 99, () => 0.01),
      { isCrit: false, chance: 0, drought: 100, pitied: false },
    );
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '1';
    assert.deepEqual(
      resolveTutorialBattleCrit(100, 0, 99, () => 0.99),
      { isCrit: true, chance: 1, drought: 0, pitied: false },
    );
  } finally {
    if (previous === undefined) delete process.env.WARTUNE_BATTLE_CRIT_CHANCE;
    else process.env.WARTUNE_BATTLE_CRIT_CHANCE = previous;
  }
});

test('critical-hit rolls follow the computed chance over many attempts', () => {
  // Deterministic rolls: a fixed sequence of 0..0.99 in 0.01 steps.
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  let rollIndex = 0;
  const deterministicRandom = () => rolls[rollIndex++ % rolls.length];
  // 25% chance over 100 evenly-spaced rolls crits exactly 25 times.
  let crits = 0;
  for (let index = 0; index < 100; index += 1) {
    if (rollTutorialBattleCrit(3000, 0, deterministicRandom).isCrit) crits += 1;
  }
  assert.equal(crits, 25);
  // 5% base chance over the same rolls crits exactly 5 times.
  rollIndex = 0;
  crits = 0;
  for (let index = 0; index < 100; index += 1) {
    if (rollTutorialBattleCrit(0, 0, deterministicRandom).isCrit) crits += 1;
  }
  assert.equal(crits, 5);
  // The roll reports the chance it used.
  assert.deepEqual(rollTutorialBattleCrit(3000, 0, () => 0.99), { isCrit: false, chance: 0.25 });
  assert.deepEqual(rollTutorialBattleCrit(3000, 0, () => 0.01), { isCrit: true, chance: 0.25 });
});
