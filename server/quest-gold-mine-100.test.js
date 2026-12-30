'use strict';

// Quest 100 "Pilhar uma Cidade Hostil" became "Ocupe uma Mina de Ouro"
// (Diego's decision, 2026-12-30 ~00:41 -03). The city-attack condition
// (type 8) could never complete: the bot cities are sent with the Town
// templateId 101, so the client treats them as the player's own,
// uncontestable castle and never offers the attack. The quest now uses the
// shipped gold-mine occupation condition (type 7, Para1 2006), the same
// mechanism as quests 60 (1 mine) and 282 (2 mines): progress is recorded
// when a mine is occupied (recordWildsGoldMineQuestProgress) and the
// objective is also evaluated live from the occupied mines.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  evaluateQuestObjectives,
  recordWildsGoldMineQuestProgress,
} = require('./quest-system');
const {
  isWildsMineQuest,
  questMinimumGrade,
  isQuestLevelEligible,
  isQuestVisibleAtGrade,
} = require('./quest-gating');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const questTemplates = new Map(loadTable('t_s_questtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const questConditions = loadTable('t_s_questcondiction');

// The Wilds mine resolver the server passes: a gold-mine row carries
// ResourcesId -100 (every row of t_s_mapmine). Any other resource does not.
const goldMineTemplate = () => ({ ResourcesId: -100 });
const otherMineTemplate = () => ({ ResourcesId: -200 });

function accountWithQuest(questId, mineCount, mineTemplate = goldMineTemplate) {
  const occupations = [];
  for (let index = 0; index < mineCount; index += 1) {
    occupations.push({
      mapId: 5,
      positionId: 301 + index,
      nodeId: 30110 + index,
      sonNodeId: 1,
    });
  }
  return {
    grade: 160,
    gameState: {
      wildsMineOccupations: occupations,
      questProgress: { active: [{ templateId: questId, conditions: [0, 0, 0, 0] }], completed: [] },
      questCounters: {},
    },
    __mineTemplate: mineTemplate,
  };
}
function mineOptions(account) {
  return { wildsMineTemplate: account.__mineTemplate };
}

test('quest 100 condition is now "occupy 1 gold mine" (type 7, Para1 2006)', () => {
  const rows = questConditions.filter((row) => Number(row.TemplateId) === 100);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(Number(row.CondictionType), 7);
  assert.equal(String(row.Para1), '2006');
  assert.equal(Number(row.Para2), 1);
  assert.equal(row.CondictionTitle_pt, 'Ocupar 1 Mina de Ouro');
  assert.match(row.CondictionTitle_en, /gold\s+mines?/i);
  // No city-attack (type 8) condition is left on quest 100.
  assert.equal(rows.some((entry) => Number(entry.CondictionType) === 8), false);
});

test('quest 411 condition is now "occupy 2 gold mines" (type 7, Para1 2006)', () => {
  const rows = questConditions.filter((row) => Number(row.TemplateId) === 411);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(Number(row.CondictionType), 7);
  assert.equal(String(row.Para1), '2006');
  assert.equal(Number(row.Para2), 2);
  assert.equal(row.CondictionTitle_pt, 'Ocupar 2 Minas de Ouro');
  assert.match(row.CondictionTitle_en, /gold\s+mines?/i);
  assert.equal(rows.some((entry) => Number(entry.CondictionType) === 8), false);
});

test('quests 100/411 are renamed to gold-mine quests and nothing else in the rows changed', () => {
  const q100 = questTemplates.get(100);
  assert.equal(q100.Title_pt, 'Ocupe uma Mina de Ouro');
  assert.equal(q100.Title_en, 'Occupy a Gold Mine');
  assert.match(q100.Detail_pt, /mina de ouro/i);
  assert.doesNotMatch(q100.Detail_pt, /Ataque cidades|cidades próximas/i);
  assert.equal(Number(q100.NeedMinLevel), 1);
  assert.equal(Number(q100.RewardPlayGP), 5000);

  const q411 = questTemplates.get(411);
  assert.equal(q411.Title_pt, 'Ocupe Minas de Ouro II');
  assert.equal(q411.Title_en, 'Occupy Gold Mines II');
  assert.match(q411.Detail_pt, /minas de ouro/i);
  assert.doesNotMatch(q411.Detail_pt, /Ataque cidades|cidades próximas/i);
  assert.equal(Number(q411.NeedMinLevel), 17);
  assert.equal(Number(q411.RewardGold), 24000);
  assert.equal(Number(q411.RewardPlayGP), 10000);
});

test('occupying 1 gold mine completes quest 100', () => {
  const account = accountWithQuest(100, 1);
  // The objective is evaluated live from the occupied mines, so it is
  // already complete before the counter is even recorded.
  assert.equal(evaluateQuestObjectives(account, 100, questConditions, mineOptions(account)).complete, true);
  assert.deepEqual(
    evaluateQuestObjectives(account, 100, questConditions, mineOptions(account)).conditions,
    [1, 0, 0, 0],
  );
  assert.equal(
    recordWildsGoldMineQuestProgress(account, questConditions, mineOptions(account)),
    true,
  );
  assert.equal(account.gameState.questCounters['100:1'], 1);
});

test('occupying 2 gold mines completes quest 411, and 1 mine is not enough', () => {
  const oneMine = accountWithQuest(411, 1);
  assert.equal(
    recordWildsGoldMineQuestProgress(oneMine, questConditions, mineOptions(oneMine)),
    true,
  );
  assert.equal(oneMine.gameState.questCounters['411:1'], 1);
  assert.equal(
    evaluateQuestObjectives(oneMine, 411, questConditions, mineOptions(oneMine)).complete,
    false,
  );

  const twoMines = accountWithQuest(411, 2);
  assert.equal(
    recordWildsGoldMineQuestProgress(twoMines, questConditions, mineOptions(twoMines)),
    true,
  );
  assert.equal(twoMines.gameState.questCounters['411:1'], 2);
  assert.equal(
    evaluateQuestObjectives(twoMines, 411, questConditions, mineOptions(twoMines)).complete,
    true,
  );
});

test('no occupied mine means no progress on quests 100/411', () => {
  const account = accountWithQuest(100, 0);
  assert.equal(
    recordWildsGoldMineQuestProgress(account, questConditions, mineOptions(account)),
    false,
  );
  assert.equal(account.gameState.questCounters['100:1'], undefined);
  assert.equal(
    evaluateQuestObjectives(account, 100, questConditions, mineOptions(account)).complete,
    false,
  );
});

test('a non-gold mine occupation does not count toward quests 100/411', () => {
  const account = accountWithQuest(100, 1, otherMineTemplate);
  assert.equal(
    recordWildsGoldMineQuestProgress(account, questConditions, mineOptions(account)),
    false,
  );
  assert.equal(
    evaluateQuestObjectives(account, 100, questConditions, mineOptions(account)).complete,
    false,
  );
});

test('quests 100/411 are Wilds mine quests: hidden until the Wilds unlock at grade 15', () => {
  // Quest 100 ships NeedMinLevel 1, so the Wilds unlock (grade 15) is its
  // effective minimum. Quest 411 ships NeedMinLevel 17, which is higher
  // than the unlock, so its minimum stays 17.
  const q100 = questTemplates.get(100);
  assert.equal(isWildsMineQuest(100, questConditions), true);
  assert.equal(questMinimumGrade(q100, questConditions), 15);
  assert.equal(isQuestLevelEligible(q100, 14, questConditions), false);
  assert.equal(isQuestVisibleAtGrade(100, 14, questConditions), false);
  assert.equal(isQuestLevelEligible(q100, 15, questConditions), true);
  assert.equal(isQuestVisibleAtGrade(100, 15, questConditions), true);
  assert.equal(isQuestLevelEligible(q100, 160, questConditions), true);

  const q411 = questTemplates.get(411);
  assert.equal(isWildsMineQuest(411, questConditions), true);
  assert.equal(questMinimumGrade(q411, questConditions), 17);
  assert.equal(isQuestLevelEligible(q411, 14, questConditions), false);
  assert.equal(isQuestVisibleAtGrade(411, 14, questConditions), false);
  assert.equal(isQuestLevelEligible(q411, 16, questConditions), false);
  assert.equal(isQuestLevelEligible(q411, 17, questConditions), true);
  assert.equal(isQuestVisibleAtGrade(411, 17, questConditions), true);
  // Dex (grade 160) is eligible for both.
  assert.equal(isQuestLevelEligible(q411, 160, questConditions), true);
});
