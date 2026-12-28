'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  talentGradeUpgradeResult,
  talentInfoPayload,
  talentSkillUpgradeResult,
  switchTalent,
  unlockSecondTalent,
  sortTalentSkills,
  selectTalentBranch,
} = require('./talents');

function makeAccount(overrides = {}) {
  const account = {
    userId: 17,
    job: 1,
    grade: 50,
    ...overrides,
  };
  account.gameState = {
    gold: 100000, gp: 5000000, balens: 700, boundBalens: 250,
    ...(overrides.gameState || {}),
  };
  return account;
}

function makeSkillTemplates() {
  return new Map([
    [101001, { TemplateId: 101001, MasterType: 10, Index: 10, Grades: 1, NextTemplateId: 101002,
      PreTemplateId: '', NeedPlayerGrade: 0, SonType: 701 }],
    [101002, { TemplateId: 101002, MasterType: 10, Index: 10, Grades: 2, NextTemplateId: 0,
      PreTemplateId: '101001', NeedPlayerGrade: 1, SonType: 701 }],
    [102001, { TemplateId: 102001, MasterType: 10, Index: 11, Grades: 1, NextTemplateId: 0,
      PreTemplateId: '', NeedPlayerGrade: 0, SonType: 702 }],
    [201001, { TemplateId: 201001, MasterType: 20, Index: 10, Grades: 1, NextTemplateId: 0,
      PreTemplateId: '', NeedPlayerGrade: 0, SonType: 801 }],
    [301001, { TemplateId: 301001, MasterType: 100, Index: 20, Grades: 1, NextTemplateId: 301002,
      PreTemplateId: '', NeedPlayerGrade: 0, SonType: 1002 }],
    [301002, { TemplateId: 301002, MasterType: 100, Index: 20, Grades: 2, NextTemplateId: 0,
      PreTemplateId: '301001', NeedPlayerGrade: 1, SonType: 1002 }],
    [303001, { TemplateId: 303001, MasterType: 100, Index: 30, Grades: 1, NextTemplateId: 0,
      PreTemplateId: '', NeedPlayerGrade: 0, SonType: 1003 }],
  ]);
}

test('talent skill ranks enforce class, prerequisites, talent grade, and talent points', () => {
  const account = makeAccount({ gameState: { talentGrade: 2, talentPoint: 2 } });
  const templates = makeSkillTemplates();
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 101002 }, templates).reason,
    'talent-skill-rank-not-next');
  const first = talentSkillUpgradeResult(account, { skillTempId: 101001 }, templates);
  assert.equal(first.ok, true);
  assert.deepEqual(first.response, { templateId: 101001, index: 10, resetResult: false, type: 1 });
  assert.equal(account.gameState.talentPoint, 1);
  assert.equal(account.gameState.talentSkill, '101001');
  const second = talentSkillUpgradeResult(account, { skillTempId: 101002 }, templates);
  assert.equal(second.ok, true);
  assert.equal(account.gameState.talentSkill, '101002');
  assert.equal(account.gameState.talentPoint, 0);
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 102001 }, templates).reason,
    'no-talent-points');
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 201001 }, templates).reason,
    'talent-skill-not-in-character-class');
});

test('talent grade purchase spends cumulative release gold and GP and grants matching points', () => {
  const account = makeAccount({ grade: 60, gameState: { gold: 800, gp: 9000, talentGrade: 2, talentPoint: 3 } });
  const rows = new Map([
    [3, { Grades: 3, ActiveObject: 50, TemplateId: 300, Data: 3000 }],
    [4, { Grades: 4, ActiveObject: 60, TemplateId: 500, Data: 4000 }],
  ]);
  const result = talentGradeUpgradeResult(account, { upGrade: 2 }, rows);
  assert.equal(result.ok, true);
  assert.deepEqual([result.goldCost, result.gpCost, result.talentGrade, result.talentPoint], [800, 7000, 4, 5]);
  assert.deepEqual([account.gameState.gold, account.gameState.gp], [0, 2000]);
  assert.equal(talentGradeUpgradeResult(account, { upGrade: 1 }, rows).reason, 'talent-grade-cap-reached');
});

test('talent grade purchases enforce level, currency, and available grade rows without partial spend', () => {
  const rows = new Map([[1, { Grades: 1, ActiveObject: 50, TemplateId: 10, Data: 20 }]]);
  const lowLevel = makeAccount({ grade: 49 });
  assert.equal(talentGradeUpgradeResult(lowLevel, { upGrade: 1 }, rows).reason, 'character-level-too-low');
  const noGold = makeAccount({ gameState: { gold: 9 } });
  assert.equal(talentGradeUpgradeResult(noGold, { upGrade: 1 }, rows).reason, 'not-enough-gold');
  assert.equal(noGold.gameState.gp, 5000000);
  const noGp = makeAccount({ gameState: { gp: 19 } });
  assert.equal(talentGradeUpgradeResult(noGp, { upGrade: 1 }, rows).reason, 'not-enough-gp');
  assert.equal(noGp.gameState.gold, 100000);
  const gradeGate = makeAccount({ gameState: { talentGrade: 2 } });
  const gatedRows = new Map([[3, { Grades: 3, ActiveObject: 60, TemplateId: 10, Data: 20 }]]);
  assert.equal(talentGradeUpgradeResult(gradeGate, { upGrade: 1 }, gatedRows).reason,
    'character-level-too-low-for-next-grade');
  assert.equal(gradeGate.gameState.talentGrade, 2);
});

test('second talent unlock spends bound currency first and is idempotent', () => {
  const account = makeAccount({ gameState: { balens: 400, boundBalens: 250 } });
  const result = unlockSecondTalent(account, { payType: 0 }, 600);
  assert.equal(result.ok, true);
  assert.deepEqual([result.boundSpent, result.balensSpent], [250, 350]);
  assert.deepEqual([account.gameState.boundBalens, account.gameState.balens], [0, 50]);
  assert.deepEqual(talentInfoPayload(account).isActiveSecond, true);
  assert.deepEqual(unlockSecondTalent(account, { payType: 0 }, 600), {
    ok: true, alreadyUnlocked: true, cost: 0,
  });
});

test('second talent switch requires unlock and preserves independent talent trees', () => {
  const account = makeAccount({ gameState: { talentSkill: '101001', talentPoint: 1 } });
  assert.equal(switchTalent(account, 1).reason, 'second-talent-locked');
  assert.equal(unlockSecondTalent(account, { payType: 1 }, 100).ok, true);
  account.gameState.talentTrees['1'].talentSkill = '102001';
  assert.equal(switchTalent(account, 1).ok, true);
  assert.equal(talentInfoPayload(account).talentSkill, '102001');
  assert.equal(switchTalent(account, 0).ok, true);
  assert.equal(talentInfoPayload(account).talentSkill, '101001');
});

test('talent order only accepts unique skills already learned on the selected tree', () => {
  const account = makeAccount({ gameState: { talentSkill: '101001,102001' } });
  const order = sortTalentSkills(account, { seal1: 702, seal2: 999, seal3: 701 }, makeSkillTemplates());
  assert.deepEqual(order.sealOrder, [702, 0, 701]);
  assert.deepEqual(talentInfoPayload(account).sealOrder, [702, 0, 701]);
});

test('talent branch selection only accepts branches present in release templates', () => {
  const account = makeAccount();
  const templates = new Map([
    [101001, { TemplateId: 101001, MasterType: 100, Index: 10, SonType: 1002 }],
    [101002, { TemplateId: 101002, MasterType: 100, Index: 10, SonType: 1003 }],
  ]);
  assert.equal(selectTalentBranch(account, 1002, templates).ok, true);
  assert.equal(talentInfoPayload(account).currentBranch, 1002);
  assert.equal(selectTalentBranch(account, 9999, templates).reason, 'invalid-talent-branch');
});

test('branch talent skills require the selected branch and retain their own rank chain', () => {
  const account = makeAccount({ gameState: { talentGrade: 2, talentPoint: 2 } });
  const templates = makeSkillTemplates();
  // With no branch selected yet, upgrading a branch root auto-selects its
  // branch instead of leaving the whole talent tree locked.
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 301001 }, templates).ok, true);
  assert.equal(account.gameState.currentBranch, 1002);
  // A different branch is still rejected while this branch is selected.
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 303001 }, templates).reason,
    'talent-branch-not-selected');
  assert.equal(talentSkillUpgradeResult(account, { skillTempId: 301002 }, templates).ok, true);
  assert.equal(account.gameState.talentSkill, '301002');
});

