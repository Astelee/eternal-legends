'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  isWildsMineQuest,
  questMinimumGrade,
  isQuestLevelEligible,
  isQuestVisibleAtGrade,
  filterVisibleQuestEntries,
} = require('./quest-gating');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const questTemplates = new Map(loadTable('t_s_questtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const questConditions = loadTable('t_s_questcondiction');

test('the shipped Gold Mine quest is unavailable and hidden until Wilds unlocks at grade 15', () => {
  const quest = questTemplates.get(60);
  assert.equal(isWildsMineQuest(60, questConditions), true);
  assert.equal(questMinimumGrade(quest, questConditions), 15);
  assert.equal(isQuestLevelEligible(quest, 14, questConditions), false);
  assert.equal(isQuestVisibleAtGrade(60, 14, questConditions), false);
  assert.equal(isQuestLevelEligible(quest, 15, questConditions), true);
  assert.equal(isQuestVisibleAtGrade(60, 15, questConditions), true);
});

test('active Wilds quests reappear at unlock without changing their saved progress', () => {
  const active = [{ templateId: 60, conditions: [0, 0, 0, 0] }];
  const hidden = filterVisibleQuestEntries(active, [], 6, questConditions);
  const visible = filterVisibleQuestEntries(active, [], 15, questConditions);
  assert.deepEqual(hidden, []);
  assert.deepEqual(visible, active);
  assert.deepEqual(active[0].conditions, [0, 0, 0, 0]);
});

test('quest response filtering omits completed entries and retains non-Wilds city tasks', () => {
  const active = [
    { templateId: 52, conditions: [0, 0, 0, 0] },
    { templateId: 60, conditions: [0, 0, 0, 0] },
  ];
  assert.deepEqual(filterVisibleQuestEntries(active, [52], 6, questConditions), []);
  assert.deepEqual(filterVisibleQuestEntries(active, [], 6, questConditions), [active[0]]);
});

test('non-Wilds city progression quests keep their shipped level gates', () => {
  const townHall = questTemplates.get(51);
  const lancers = questTemplates.get(52);
  assert.equal(isWildsMineQuest(51, questConditions), false);
  assert.equal(isWildsMineQuest(52, questConditions), false);
  assert.equal(questMinimumGrade(townHall, questConditions), 5);
  assert.equal(questMinimumGrade(lancers, questConditions), 5);
  assert.equal(isQuestVisibleAtGrade(52, 6, questConditions), true);
});
