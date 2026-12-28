'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  advancedTalentInfoPayload,
  performAdvancedTalentOperation,
  storedAdvancedTalentSkillIds,
} = require('./advanced-talents');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(name) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${name}`);
  return JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'))[name];
}

const gradeRows = new Map(releaseRows('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 38)
  .map((row) => [Number(row.Grades), row]));
const skillTemplates = new Map(releaseRows('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));

function account(overrides = {}) {
  return {
    userId: 1,
    job: 1,
    grade: 81,
    gameState: {
      gold: 100000000,
      gp: 100000000,
      advancedTalentGrade: 0,
      advancedTalentPoint: 0,
      advancedTalentSkill: '',
      ...(overrides.gameState || {}),
    },
    ...overrides,
  };
}

test('advanced-talent grade purchase applies release costs and the level gate atomically', () => {
  const row = gradeRows.get(1);
  const player = account();
  const result = performAdvancedTalentOperation(player, { op: 0, upGrade: 1 }, {
    gradeRows,
    skillTemplates,
  });

  assert.equal(result.ok, true);
  assert.deepEqual([result.talentGrade, result.talentPoint], [1, 1]);
  assert.deepEqual([player.gameState.gold, player.gameState.gp], [
    100000000 - Number(row.TemplateId),
    100000000 - Number(row.Data),
  ]);

  const underLevel = account({ grade: 80 });
  const before = structuredClone(underLevel.gameState);
  const rejected = performAdvancedTalentOperation(underLevel, { op: 0, upGrade: 1 }, {
    gradeRows,
    skillTemplates,
  });
  assert.equal(rejected.reason, 'character-level-too-low');
  assert.deepEqual(underLevel.gameState, before);

  const shortOnGold = account({ gameState: { gold: Number(row.TemplateId) - 1 } });
  const shortOnGoldBefore = structuredClone(shortOnGold.gameState);
  const insufficient = performAdvancedTalentOperation(shortOnGold, { op: 0, upGrade: 1 }, {
    gradeRows,
    skillTemplates,
  });
  assert.equal(insufficient.reason, 'not-enough-gold');
  assert.deepEqual(shortOnGold.gameState, shortOnGoldBefore);
});

test('advanced-talent skill ranks enforce class, rank sequence, and available points', () => {
  const player = account({ gameState: {
    advancedTalentGrade: 1,
    advancedTalentPoint: 1,
  } });
  const learned = performAdvancedTalentOperation(player, { op: 2, skillTempId: 3100101 }, {
    gradeRows,
    skillTemplates,
  });
  assert.equal(learned.ok, true);
  assert.deepEqual([player.gameState.advancedTalentPoint, player.gameState.advancedTalentSkill], [0, '3100101']);
  assert.deepEqual(storedAdvancedTalentSkillIds(player, skillTemplates), [3100101]);
  assert.deepEqual(advancedTalentInfoPayload(player), {
    talentGrade: 1,
    talentPoint: 0,
    talentSkill: '3100101',
  });

  const wrongClass = performAdvancedTalentOperation(player, { op: 2, skillTempId: 3200101 }, {
    gradeRows,
    skillTemplates,
  });
  assert.equal(wrongClass.reason, 'advanced-talent-skill-not-in-character-class');

  const wrongRankAccount = account({ gameState: {
    advancedTalentGrade: 3,
    advancedTalentPoint: 1,
    advancedTalentSkill: '3100101',
  } });
  const wrongRank = performAdvancedTalentOperation(wrongRankAccount, {
    op: 2,
    skillTempId: 3100103,
  }, { gradeRows, skillTemplates });
  assert.equal(wrongRank.reason, 'advanced-talent-skill-rank-not-next');
  assert.equal(wrongRankAccount.gameState.advancedTalentSkill, '3100101');

  const noPoint = performAdvancedTalentOperation(player, { op: 2, skillTempId: 3100102 }, {
    gradeRows,
    skillTemplates,
  });
  assert.equal(noPoint.reason, 'no-advanced-talent-points');
  assert.equal(player.gameState.advancedTalentSkill, '3100101');

  const specialization = account({ gameState: {
    advancedTalentGrade: 19,
    advancedTalentPoint: 1,
  } });
  const levelLocked = performAdvancedTalentOperation(specialization, {
    op: 2,
    skillTempId: 3010101,
  }, { gradeRows, skillTemplates });
  assert.equal(levelLocked.reason, 'advanced-talent-grade-too-low');
  specialization.gameState.advancedTalentGrade = 20;
  const advanced = performAdvancedTalentOperation(specialization, {
    op: 2,
    skillTempId: 3010101,
  }, { gradeRows, skillTemplates });
  assert.equal(advanced.ok, true);
  assert.deepEqual(storedAdvancedTalentSkillIds(specialization, skillTemplates), [3010101]);
});

test('advanced-talent reset charges configured gold and refunds every advanced point', () => {
  const player = account({ gameState: {
    gold: 100000,
    advancedTalentGrade: 3,
    advancedTalentPoint: 1,
    advancedTalentSkill: '3100101,3100201',
  } });
  const result = performAdvancedTalentOperation(player, { op: 1 }, {
    gradeRows,
    skillTemplates,
    resetGoldPerGrade: 5000,
  });

  assert.equal(result.ok, true);
  assert.equal(result.goldCost, 15000);
  assert.deepEqual([player.gameState.gold, player.gameState.advancedTalentPoint,
    player.gameState.advancedTalentSkill], [85000, 3, '']);
});
