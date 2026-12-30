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
  heroMaxRage,
  startingHeroRage,
  clampHeroRage,
  persistedGuardRage,
  clampGuardRage,
  startingGuardRage,
  persistedGuardAwaken,
  clampGuardAwaken,
  startingGuardAwaken,
  persistedSylphRage,
  clampSylphRage,
  startingSylphRage,
  isRageAccumulatingCampaignType,
  rageAccumulatesInBattle,
  rageCapBonusFromSkills,
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  rollTutorialBattleCrit,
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

test('rage persisted at battle end is clamped to the hero bar (base 100, or the raised cap)', () => {
  assert.equal(clampHeroRage(37), 37);
  assert.equal(clampHeroRage(0), 0);
  assert.equal(clampHeroRage(100), 100);
  assert.equal(clampHeroRage(250), 100);
  assert.equal(clampHeroRage(-20), 0);
  assert.equal(clampHeroRage(undefined), 0);
  assert.equal(persistedHeroRage({ heroRage: 63 }), 63);
  assert.equal(persistedHeroRage({}), 0);
  assert.equal(persistedHeroRage({ heroRage: 101 }), 100);
  // With the raised cap (maxed fashion, +110) the same helpers clamp to
  // 210 instead of the base 100.
  assert.equal(clampHeroRage(250, 210), 210);
  assert.equal(clampHeroRage(150, 210), 150);
  assert.equal(persistedHeroRage({ heroRage: 200 }, 210), 200);
  assert.equal(persistedHeroRage({ heroRage: 250 }, 210), 210);
});

test('guard rage carries across the fights of one multiplayer run (Diego Forest report 2026-12-30, problem 2)', () => {
  // The guard has no initial-rage source (no fashion), so without a
  // carried value it starts at 0 — but the run-persisted value (same
  // multiplayer run) and, in accumulating battles, the stored value must
  // seed the next fight instead of the bar zeroing every fight.
  assert.equal(startingGuardRage({}), 0, 'no carry-over: starts at 0');
  assert.equal(startingGuardRage({ runGuardRage: 35 }), 35,
    'the run-persisted rage seeds the next fight of the same run');
  assert.equal(startingGuardRage({ gameState: { guardRage: 40 }, accumulates: true }), 40,
    'in accumulating battles the stored rage seeds the next fight');
  assert.equal(startingGuardRage({ gameState: { guardRage: 40 }, accumulates: false }), 0,
    'outside accumulating battles the stored rage does NOT leak into the next fight');
  assert.equal(startingGuardRage({ runGuardRage: 20, gameState: { guardRage: 45 }, accumulates: true }), 45,
    'the bigger of the run and stored values wins');
  assert.equal(startingGuardRage({ runGuardRage: 150 }), 100, 'carry-over is capped at the 100 rage maximum');
  assert.equal(startingGuardRage({ runGuardRage: -5 }), 0, 'a negative run value reads as 0');
  assert.equal(clampGuardRage(37), 37);
  assert.equal(clampGuardRage(250), 100);
  assert.equal(clampGuardRage(-20), 0);
  assert.equal(persistedGuardRage({ guardRage: 63 }), 63);
  assert.equal(persistedGuardRage({}), 0);
  assert.equal(persistedGuardRage({ guardRage: 101 }), 100);
});

test('guard EX meter carries across the fights of one multiplayer run (Diego Forest report 2026-12-30, problem 2)', () => {
  // The EX (awakening) meter is NOT the guard's rage (sp): it is awaken,
  // 0–100, +10 per guard action, and the 7894a32 fix persisted only sp —
  // so the E button always started at 0/100 even when the guard had built
  // a full meter in the previous fight. The meter persists exactly like
  // the rage: run-persisted across one multiplayer run, stored in
  // accumulating battles.
  assert.equal(startingGuardAwaken({}), 0, 'no carry-over: EX starts at 0');
  assert.equal(startingGuardAwaken({ runGuardAwaken: 70 }), 70,
    'the run-persisted EX meter seeds the next fight of the same run');
  assert.equal(startingGuardAwaken({ gameState: { guardAwaken: 100 }, accumulates: true }), 100,
    'in accumulating battles the stored EX meter seeds the next fight');
  assert.equal(startingGuardAwaken({ gameState: { guardAwaken: 100 }, accumulates: false }), 0,
    'outside accumulating battles the stored EX meter does NOT leak into the next fight');
  assert.equal(startingGuardAwaken({ runGuardAwaken: 30, gameState: { guardAwaken: 80 }, accumulates: true }), 80,
    'the bigger of the run and stored values wins');
  assert.equal(startingGuardAwaken({ runGuardAwaken: 150 }), 100, 'carry-over is capped at the 100 EX maximum');
  assert.equal(startingGuardAwaken({ runGuardAwaken: -5 }), 0, 'a negative run value reads as 0');
  assert.equal(clampGuardAwaken(70), 70);
  assert.equal(clampGuardAwaken(250), 100);
  assert.equal(clampGuardAwaken(-20), 0);
  assert.equal(persistedGuardAwaken({ guardAwaken: 63 }), 63);
  assert.equal(persistedGuardAwaken({}), 0);
  assert.equal(persistedGuardAwaken({ guardAwaken: 101 }), 100);
});

test('pet (Sylph) rage carries across the fights of one multiplayer run (Diego report 2026-12-30 ~17:49)', () => {
  // The pet had NO persistence at all: the payload never carried an sp
  // for it and nothing ever saved it, so sylphActor.sp was 0 at the start
  // of every fight. It persists exactly like the guard's rage: the
  // run-persisted value (same multiplayer run) and, in accumulating
  // battles, the stored value seed the next fight.
  assert.equal(startingSylphRage({}), 0, 'no carry-over: starts at 0');
  assert.equal(startingSylphRage({ runSylphRage: 60 }), 60,
    'the run-persisted rage seeds the next fight of the same run');
  assert.equal(startingSylphRage({ gameState: { sylphRage: 45 }, accumulates: true }), 45,
    'in accumulating battles the stored rage seeds the next fight');
  assert.equal(startingSylphRage({ gameState: { sylphRage: 45 }, accumulates: false }), 0,
    'outside accumulating battles the stored rage does NOT leak into the next fight');
  assert.equal(startingSylphRage({ runSylphRage: 20, gameState: { sylphRage: 45 }, accumulates: true }), 45,
    'the bigger of the run and stored values wins');
  assert.equal(startingSylphRage({ runSylphRage: 150 }), 100, 'carry-over is capped at the 100 rage maximum');
  assert.equal(startingSylphRage({ runSylphRage: -5 }), 0, 'a negative run value reads as 0');
  assert.equal(clampSylphRage(37), 37);
  assert.equal(clampSylphRage(250), 100);
  assert.equal(clampSylphRage(-20), 0);
  assert.equal(persistedSylphRage({ sylphRage: 63 }), 63);
  assert.equal(persistedSylphRage({}), 0);
  assert.equal(persistedSylphRage({ sylphRage: 101 }), 100);
});

test('max rage is the base 100 plus the initial-rage bonus (Diego rule 2026-12-30, corrected)', () => {
  assert.equal(heroMaxRage(0), 100, 'no bonus: base cap');
  assert.equal(heroMaxRage(undefined), 100);
  assert.equal(heroMaxRage(-5), 100);
  assert.equal(heroMaxRage(30), 130, 'a +30 initial rage raises the cap to 130');
  assert.equal(heroMaxRage(110), 210, 'maxed fashion (+110): cap 210');
  // A bigger initial rage from another source raises the cap the same way.
  assert.equal(heroMaxRage(150), 250);
});

test('rageCapBonusFromSkills: AttackType 71 (Max Rage) sums from UseWay-2 skills only', () => {
  const bufferFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skillbuffertemplate-') && filename.endsWith('.json'));
  assert.ok(bufferFile, 'bundled skill buffer template table is present');
  const bufferRows = JSON.parse(fs.readFileSync(path.join(configDir, bufferFile), 'utf8')).t_s_skillbuffertemplate;
  const bufferById = new Map(bufferRows.map((row) => [Number(row.Id), row]));
  const lookup = {
    skillFor: (skillId) => skillById.get(Number(skillId)) || null,
    bufferFor: (bufferId) => bufferById.get(Number(bufferId)) || null,
  };
  // Suite skills 242-246 carry AT71 +10..+30 (Max Rage); 212 (AT6) and
  // 1112 (AT11) carry no AT71 and contribute nothing.
  assert.equal(rageCapBonusFromSkills([242], lookup), 10);
  assert.equal(rageCapBonusFromSkills([246], lookup), 30);
  assert.equal(rageCapBonusFromSkills([242, 246], lookup), 40);
  assert.equal(rageCapBonusFromSkills([212, 1112], lookup), 0);
  // UseWay-1 skills never contribute, even if they carried an AT71
  // buffer (none do); unknown ids and empty lists are 0.
  assert.equal(rageCapBonusFromSkills([10711], lookup), 0);
  assert.equal(rageCapBonusFromSkills([999999], lookup), 0);
  assert.equal(rageCapBonusFromSkills([], lookup), 0);
  assert.equal(rageCapBonusFromSkills(null, lookup), 0);
});

test('rage accumulates only in World Boss, Battlefield, Labyrinth and the tutorial (Diego rule 2026-12-30)', () => {
  // The three accumulating modes, plus the tutorial (whose scripted
  // fights bank rage for the area skill — see tutorial-combat.js).
  for (const campaignType of ['world-boss', 'warfield', 'tutorial']) {
    assert.equal(isRageAccumulatingCampaignType(campaignType), true, `${campaignType} accumulates`);
    assert.equal(rageAccumulatesInBattle(campaignType, 0), true, `${campaignType} accumulates without a campaign id`);
  }
  // Labyrinth: a release campaign whose id is a maze variant (8001
  // Forgotten Catacombs, 8101 Tormented Necropolis, 8301 Purgatory
  // Crypt). The campaign id may arrive as a string from the node row.
  for (const campaignId of [8001, 8101, 8301, '8001']) {
    assert.equal(rageAccumulatesInBattle('release-campaign', campaignId), true,
      `labyrinth ${campaignId} accumulates`);
  }
  // Everything else starts at 0: ordinary campaigns, Wilds, Sylph
  // Arena/expedition, dungeons, guild battles and the subpanel modes.
  for (const [campaignType, campaignId] of [
    ['release-campaign', 1106],
    ['release-campaign', 0],
    ['campaign', 0],
    ['wilds', 5],
    ['sylph-arena', 0],
    ['sylph-expedition', 0],
    ['spire-dungeon', 0],
    ['worg', 0],
    ['baylon', 0],
    ['temple', 0],
    ['inner-temple', 0],
    ['orc-plains', 0],
    ['guild-battle-pvp', 0],
    ['guard-war', 0],
    ['guard-expedition', 0],
    ['guard-arena', 0],
    ['confused-tower', 0],
    ['domain', 0],
    ['ui-play', 0],
    [undefined, 0],
    ['', 0],
  ]) {
    assert.equal(rageAccumulatesInBattle(campaignType, campaignId), false,
      `${campaignType || '(none)'}/${campaignId} must start at 0`);
  }
  // Dex's exact case: a full stored bar plus the grade-200 fashion
  // "Initial Rage +110". With the base cap the helpers still clamp to
  // 100 (backward compatible default); with the raised cap (210) the
  // accumulating battle starts at the higher of the initial rage and the
  // stored rage, and a non-accumulating battle starts at the initial
  // rage 110 — never at 0, never at the stored rage (that part is the
  // payload builder's job, pinned by the protocol test).
  assert.equal(startingHeroRage({ heroRage: 100 }, 110), 100,
    'accumulating battle still starts full for Dex at the base cap');
  assert.equal(startingHeroRage({ heroRage: 100 }, 110, 210), 110,
    'with the raised cap the initial rage wins over a lower stored bar');
  assert.equal(startingHeroRage({ heroRage: 200 }, 110, 210), 200,
    'with the raised cap a higher stored bar wins in an accumulating battle');
  assert.equal(startingHeroRage({ heroRage: 250 }, 110, 210), 210,
    'with the raised cap the start clamps to 210');
  assert.equal(rageAccumulatesInBattle('release-campaign', 1106), false,
    'the same Dex starts a campaign battle at the initial rage, not the stored rage');
});

test('critical-hit chance rises with net ForceHit and stays inside 2%-75%', () => {
  const closeTo = (actual, expected) => {
    assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${actual} to be close to ${expected}`);
  };
  // Chances are in percent now (5 = 5%). Base 5% with no net ForceHit.
  closeTo(tutorialBattleCritChance(0, 0), 5);
  closeTo(tutorialBattleCritChance(100, 100), 5);
  // +1% per 150 net ForceHit (ForceHit - CriticalResistance): 1500 net -> 15%.
  closeTo(tutorialBattleCritChance(1500, 0), 15);
  // A well-geared hero (3000 net) crits ~25%.
  closeTo(tutorialBattleCritChance(3000, 0), 25);
  // CriticalResistance reduces the net; a huge resistance gap floors at
  // 2%, never 0.
  closeTo(tutorialBattleCritChance(100, 10000), 2);
  // A huge ForceHit advantage caps at 75%, never near-always.
  closeTo(tutorialBattleCritChance(100000, 0), 75);
  // Negative inputs are treated as 0.
  closeTo(tutorialBattleCritChance(-50, -50), 5);
});

test('critical-hit chance can be overridden by environment for tuning and tests', () => {
  const previous = process.env.WARTUNE_BATTLE_CRIT_CHANCE;
  try {
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '1';
    assert.equal(tutorialBattleCritChance(0, 0), 100);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '0';
    assert.equal(tutorialBattleCritChance(3000, 0), 0);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '0.5';
    assert.equal(tutorialBattleCritChance(0, 0), 50);
    // Out-of-range or non-numeric values fall back to the formula.
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = '2';
    assert.equal(tutorialBattleCritChance(0, 0), 5);
    process.env.WARTUNE_BATTLE_CRIT_CHANCE = 'not-a-number';
    assert.equal(tutorialBattleCritChance(0, 0), 5);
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

test('no crit pity timer exists anymore: four straight misses do not force a crit', () => {
  // The pity timer (commit 16008c4) was artificial and is removed: crit
  // depends only on ForceHit vs CriticalResistance. A fresh hero
  // (ForceHit 100 vs 0 CriticalResistance) sits at ~5.67%, so a roll that
  // always misses never crits, however many attacks pass.
  const neverCrits = () => 0.99;
  for (let index = 0; index < 10; index += 1) {
    assert.equal(rollTutorialBattleCrit(100, 0, neverCrits).isCrit, false);
  }
  assert.equal(rollTutorialBattleCrit(100, 0, neverCrits).chance, 5 + 100 / 150);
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
  // The roll reports the chance it used (in percent).
  assert.deepEqual(rollTutorialBattleCrit(3000, 0, () => 0.99), { isCrit: false, chance: 25 });
  assert.deepEqual(rollTutorialBattleCrit(3000, 0, () => 0.01), { isCrit: true, chance: 25 });
});
