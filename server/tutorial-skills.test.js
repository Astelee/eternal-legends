'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hasPersistedTutorialSkillUnlock, tutorialHeroSkillIds, tutorialSecondSkill } = require('./tutorial-skills');

const hero = { SkillScript: [10711, 10811, 10911] };
const skills = new Map([
  [10711, { PreTemplateId: '' }],
  [10811, { PreTemplateId: 10711, Index: 7 }],
  [10911, { PreTemplateId: 10811 }],
]);

test('keeps the next class skill locked before Dinah blesses and unlocks it afterward', () => {
  assert.deepEqual(tutorialHeroSkillIds(hero, new Set([1000104]), skills), [10711]);
  assert.deepEqual(tutorialHeroSkillIds(hero, new Set([1000104, 1000106]), skills), [10711]);
  assert.deepEqual(tutorialHeroSkillIds(hero, new Set([1000104, 1000106]), skills, true), [10711, 10811]);
  assert.deepEqual(tutorialHeroSkillIds(hero, new Set([1000104]), skills, true), [10711, 10811]);
});

test('keeps Dinah’s second skill available in battles after the first Gold Mountain Bear', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const heroFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_herotemplate-') && filename.endsWith('.json'));
  const skillFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
  assert.ok(heroFile, 'bundled hero templates are present');
  assert.ok(skillFile, 'bundled skill templates are present');
  const heroes = JSON.parse(fs.readFileSync(path.join(configDir, heroFile), 'utf8')).t_s_herotemplate;
  const templates = JSON.parse(fs.readFileSync(path.join(configDir, skillFile), 'utf8')).t_s_skilltemplate;
  const knight = heroes.find((row) => Number(row.Job) === 1
    && Number(row.Sexs) === 1 && Number(row.Grades) === 1);
  assert.ok(knight, 'bundled male Knight starter template is present');
  const bundledSkills = new Map(templates.map((row) => [Number(row.TemplateId), row]));
  const completedAfterBear = new Set([1000103, 1000104, 1000106, 1000203]);

  assert.deepEqual(
    tutorialHeroSkillIds(knight, completedAfterBear, bundledSkills, true),
    [10711, 10811],
  );
  assert.deepEqual(
    tutorialHeroSkillIds(knight, new Set([1000203, 1000205]), bundledSkills, true),
    [10711, 10811],
    'the blessing remains learned after the campaign advances beyond the opening Bear',
  );
});

test('keeps the intro second skill learned for Knight, Archer, and Mage', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const heroFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_herotemplate-') && filename.endsWith('.json'));
  const skillFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
  const heroes = JSON.parse(fs.readFileSync(path.join(configDir, heroFile), 'utf8')).t_s_herotemplate;
  const templates = JSON.parse(fs.readFileSync(path.join(configDir, skillFile), 'utf8')).t_s_skilltemplate;
  const bundledSkills = new Map(templates.map((row) => [Number(row.TemplateId), row]));

  for (const job of [1, 2, 3]) {
    const hero = heroes.find((row) => Number(row.Job) === job && Number(row.Grades) === 1);
    assert.ok(hero, `class ${job} starter template is present`);
    const learned = tutorialHeroSkillIds(hero, new Set([1000106, 1000205]), bundledSkills, true);
    const configured = hero.SkillScript.map(Number);
    const firstSkill = configured.find((id) => !String(bundledSkills.get(id)?.PreTemplateId || '').trim());
    const secondSkill = configured.find((id) => Number(bundledSkills.get(id)?.PreTemplateId) === firstSkill);
    assert.ok(firstSkill && learned.includes(firstSkill), `class ${job} keeps its first skill`);
    assert.ok(secondSkill && learned.includes(secondSkill), `class ${job} keeps its intro second skill`);
  }
});

test('restores the intro skill for completed older characters unless they reset skills', () => {
  assert.equal(hasPersistedTutorialSkillUnlock({ gameState: {} }), false);
  assert.equal(hasPersistedTutorialSkillUnlock({
    gameState: { tutorialBlessingGranted: true },
  }), true);
  assert.equal(hasPersistedTutorialSkillUnlock({
    gameState: { tutorialCompletedAt: 1795791305179 },
  }), true);
  assert.equal(hasPersistedTutorialSkillUnlock({
    gameState: { tutorialBlessingGranted: true, tutorialCompletedAt: 1795791305179, skillResetApplied: true },
  }), false);
});

test('second tutorial skill resolves to the rank-1 area skill at panel index 7 for every class', () => {
  const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
  const heroFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_herotemplate-') && filename.endsWith('.json'));
  const skillFile = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith('t_s_skilltemplate-') && filename.endsWith('.json'));
  const heroes = JSON.parse(fs.readFileSync(path.join(configDir, heroFile), 'utf8')).t_s_herotemplate;
  const templates = JSON.parse(fs.readFileSync(path.join(configDir, skillFile), 'utf8')).t_s_skilltemplate;
  const bundledSkills = new Map(templates.map((row) => [Number(row.TemplateId), row]));
  const expected = { 1: 10811, 2: 20811, 3: 30811 };
  for (const job of [1, 2, 3]) {
    const hero = heroes.find((row) => Number(row.Job) === job && Number(row.Grades) === 1);
    assert.ok(hero, `class ${job} starter template is present`);
    // No blessing yet: no second skill to sync to the panel.
    assert.equal(tutorialSecondSkill(hero, bundledSkills, false), null);
    // Blessed: the panel sync is the rank-1 second skill at index 7.
    assert.deepEqual(tutorialSecondSkill(hero, bundledSkills, true), {
      templateId: expected[job], index: 7,
    });
    // A full reset removed it: nothing to sync.
    assert.equal(tutorialSecondSkill(hero, bundledSkills, true, true), null);
  }
  // The synthetic Knight fixture from the top of this file.
  assert.deepEqual(tutorialSecondSkill(hero, skills, true), { templateId: 10811, index: 7 });
  assert.equal(tutorialSecondSkill(hero, skills, false), null);
});
