'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyPassiveSkillStatBonuses,
  passiveSkillStatBonuses,
  skillDamageTargetIndexes,
} = require('./skill-combat');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function configRows(prefix, tableName) {
  const filename = fs.readdirSync(configDir)
    .find((name) => name.startsWith(prefix) && name.endsWith('.json'));
  assert.ok(filename, `${prefix} release table exists`);
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[tableName];
}

const skillRows = configRows('t_s_skilltemplate-', 't_s_skilltemplate');
const skillTemplates = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));
const skillPropertyRows = configRows('t_s_skillpropertytemplate-', 't_s_skillpropertytemplate');

test('learned passive release stats are applied to hero combat stats and rating inputs', () => {
  const bonuses = passiveSkillStatBonuses([10711, 10111, 10411], skillTemplates, skillPropertyRows);
  assert.deepEqual(bonuses, {
    percentStats: { Attack: 6, Defence: 6, Live: 6 },
  });
  assert.deepEqual(applyPassiveSkillStatBonuses({ Attack: 100, Defence: 200, Live: 1000 }, bonuses), {
    Attack: 6,
    Defence: 12,
    Live: 60,
  });
  const rankedPassive = passiveSkillStatBonuses([10121], skillTemplates, skillPropertyRows);
  assert.deepEqual(rankedPassive, { percentStats: { Attack: 12 } },
    'the upgraded passive rank uses its configured 12% value');
  assert.deepEqual(applyPassiveSkillStatBonuses({ Attack: 100 }, rankedPassive), { Attack: 12 });
  assert.deepEqual(passiveSkillStatBonuses([30111], skillTemplates, skillPropertyRows), {
    percentStats: { MagicAttack: 6 },
  });
  assert.deepEqual(passiveSkillStatBonuses([10711], skillTemplates, skillPropertyRows), {},
    'active skills do not create passive attribute bonuses');
  assert.deepEqual(passiveSkillStatBonuses([999999], skillTemplates, skillPropertyRows), {},
    'unknown or non-release skills do not add stats');
  assert.deepEqual(applyPassiveSkillStatBonuses({ Attack: 100 }, {
    flatStats: { Attack: 7 },
  }), { Attack: 7 }, 'AddType=1 rows are applied as flat stats');
});

test('all-enemy class attacks target every living configured enemy group', () => {
  const hp = [100, 0, 300, 400, 500];
  const maxHp = [100, 200, 300, 400, 500];
  for (const skillId of [10911, 20611, 30811, 31111, 31511, 11611, 21711]) {
    const skill = skillTemplates.get(skillId);
    assert.ok(skill, `release skill ${skillId} exists`);
    assert.deepEqual(skillDamageTargetIndexes(skill, hp, maxHp), [0, 2, 3, 4],
      `${skill.TemplateName_en} targets the whole opposing group`);
  }
  assert.deepEqual(skillDamageTargetIndexes({
    AcceptObject: 3,
    Description_en: 'Deals DMG equal to 5% of Max HP to all enemies.',
  }, hp, maxHp), [0, 2, 3, 4],
  'generic DMG wording still applies the release-configured all-enemy target');
});

test('release class skills described as damaging all enemies never collapse to one target', () => {
  const hp = [100, 200, 300, 400, 500, 600];
  const damagingGroupSkills = skillRows.filter((skill) => Number(skill.UseWay) === 1
    && [1, 2, 3].includes(Number(skill.MasterType))
    && Number(skill.AcceptObject) === 3
    && /\ball enemies\b|\ball enemy targets\b/i.test(skill.Description_en || '')
    && /\b(?:deal|deals|inflict|inflicts)\b/i.test(skill.Description_en || '')
    && /\b(?:dmg|damage)\b/i.test(skill.Description_en || ''));
  assert.ok(damagingGroupSkills.length > 0, 'release data contains class AoE damage skills');
  for (const skill of damagingGroupSkills) {
    assert.deepEqual(skillDamageTargetIndexes(skill, hp), [0, 1, 2, 3, 4, 5],
      `${skill.TemplateName_en} rank ${skill.Grades} damages each living enemy group`);
  }
});

test('front-row, low-health, repeated-hit, and multi-target skills honor release targeting', () => {
  const hp = [100, 40, 80, 10, 50, 60];
  const maxHp = [100, 100, 100, 100, 100, 100];
  const positions = [2, 3, 5, 6, 8, 9];
  // "Front row" is the depth axis: the front column (1/4/7) is empty here,
  // so the front-most occupied column is the middle one (2/5/8) — indexes
  // 0, 2, 4 — and the back column is 3/6/9 — indexes 1, 3, 5.
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(31011), hp, maxHp, positions), [0, 2, 4],
    'Thunder Frenzy damages all living front-column groups');
  const slasherSeen = new Set();
  for (let roll = 0; roll < 200; roll += 1) {
    const targets = skillDamageTargetIndexes(skillTemplates.get(10711), hp, maxHp, positions);
    assert.equal(targets.length, 1, 'Slasher hits exactly one enemy');
    assert.ok([0, 2, 4].includes(targets[0]), 'Slasher hits a living front-column enemy');
    slasherSeen.add(targets[0]);
  }
  assert.ok(slasherSeen.size > 1, `Slasher must vary its front-column target (saw only ${[...slasherSeen]})`);
  const piercerSeen = new Set();
  for (let roll = 0; roll < 200; roll += 1) {
    const targets = skillDamageTargetIndexes(skillTemplates.get(21511), hp, maxHp, positions);
    assert.equal(targets.length, 1, 'Armor Piercer hits exactly one enemy');
    assert.ok([1, 3, 5].includes(targets[0]), 'Armor Piercer hits a living back-column enemy');
    piercerSeen.add(targets[0]);
  }
  assert.ok(piercerSeen.size > 1, `Armor Piercer must vary its back-column target (saw only ${[...piercerSeen]})`);
  assert.ok([1, 3, 5].includes(
    skillDamageTargetIndexes(skillTemplates.get(21211), hp, maxHp, positions)[0]),
    'Deep Freeze treats a rear enemy as a back-column target');
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(10811), hp, maxHp, positions), [3],
    'Ultimate Slasher selects the lowest-health-percentage enemy');
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(21111), hp, maxHp, positions), [0, 1],
    'Delphic Death Star resolves its two enemy hits');
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(20811), hp, maxHp, positions), [0, 1],
    'Multi-shot resolves both strikes');
});

test('random single-target skills (AcceptObject 1) pick a random living enemy', () => {
  const hp = [100, 40, 80, 10, 50, 60];
  const maxHp = [100, 100, 100, 100, 100, 100];
  const positions = [2, 3, 5, 6, 8, 9];
  // Delphic Sniper 21051: "Deals 476% PDMG to a random enemy". Over many
  // rolls it must hit more than one living enemy (it used to always hit
  // the first one) and never a defeated one.
  const seen = new Set();
  for (let roll = 0; roll < 200; roll += 1) {
    const targets = skillDamageTargetIndexes(skillTemplates.get(21051), hp, maxHp, positions);
    assert.equal(targets.length, 1, 'Delphic Sniper hits exactly one enemy');
    assert.ok(Number.isInteger(targets[0]) && targets[0] >= 0 && targets[0] < hp.length
      && hp[targets[0]] > 0, 'Delphic Sniper hits a living enemy');
    seen.add(targets[0]);
  }
  assert.ok(seen.size > 1, `Delphic Sniper must vary its random target (saw only ${[...seen]})`);
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(21051), [0, 0, 25], [100, 100, 100]),
    [2], 'a lone living enemy is the only random target');
});

test('row-limited attacks advance to the next occupied column after their preferred column falls', () => {
  const positions = [2, 5, 8, 3, 6, 9];
  const maxHp = [100, 100, 100, 100, 100, 100];
  const frontGroup = skillTemplates.get(31011);
  const frontSingle = skillTemplates.get(10711);
  const backSingle = skillTemplates.get(21511);
  // Positions: middle column 2/5/8 (indexes 0, 1, 2), back column 3/6/9
  // (indexes 3, 4, 5). The front column 1/4/7 is never occupied here.
  assert.deepEqual(skillDamageTargetIndexes(frontGroup, [100, 100, 0, 100, 100, 0], maxHp, positions),
    [0, 1], 'front-column area attacks reach the living middle-column groups');
  const frontSingleSeen = new Set();
  for (let roll = 0; roll < 100; roll += 1) {
    frontSingleSeen.add(
      skillDamageTargetIndexes(frontSingle, [100, 100, 0, 100, 100, 0], maxHp, positions)[0]);
  }
  assert.deepEqual([...frontSingleSeen].sort(), [0, 1],
    'single front-column attacks vary across the living middle-column groups');
  assert.deepEqual(skillDamageTargetIndexes(frontGroup, [100, 0, 0, 100, 0, 0], maxHp, positions),
    [0], 'front-column area attacks fall to the only living middle-column group');
  const backSingleSeen = new Set();
  for (let roll = 0; roll < 100; roll += 1) {
    backSingleSeen.add(
      skillDamageTargetIndexes(backSingle, [0, 100, 100, 0, 100, 100], maxHp, positions)[0]);
  }
  assert.deepEqual([...backSingleSeen].sort(), [4, 5],
    'back-column attacks vary across the living back-column groups');
});

test('target selection never includes defeated groups', () => {
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(30811), [0, 0, 25]), [2]);
  assert.deepEqual(skillDamageTargetIndexes(skillTemplates.get(30811), [0, 0, 0]), []);
});
// Audit Fase 6, §14 — Tenacity and ParryResistance must survive the
// passive fold: originRelicSuitBonuses() can emit both keys, but the
// apply step used to iterate only PASSIVE_STAT_KEYS and drop them.
// The official t_s_skillpropertytemplate has neither column (verified
// in 4.2 and 4.2.1.0), and the live relic rows (660001/660011) carry
// neither — so this is future-proofing, pinned here so a future row
// that does carry them is not silently dropped.
test('Tenacity and ParryResistance survive the passive-stat fold (audit Fase 6, §14)', () => {
  assert.equal(skillPropertyRows.some((row) => 'Tenacity' in row || 'ParryResistance' in row), false,
    'no official skill-property row carries Tenacity/ParryResistance today');
  const applied = applyPassiveSkillStatBonuses(
    { Tenacity: 1000, ParryResistance: 200 },
    {
      flatStats: { Tenacity: 50, ParryResistance: 10 },
      percentStats: { Tenacity: 10, ParryResistance: 5 },
    },
  );
  assert.deepEqual(applied, { Tenacity: 150, ParryResistance: 20 },
    'flat + percent-of-base for both keys');
});
