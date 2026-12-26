'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  allProfilesReady,
  skillEditSnapshot,
  updateSkillEdit,
} = require('./skill-edit');

const skillTemplates = new Map([
  [10711, { TemplateId: 10711, UseWay: 1, NeedPlayerGrade: 1, Index: 1, MasterType: 1 }],
  [10811, { TemplateId: 10811, UseWay: 1, NeedPlayerGrade: 1, Index: 2, MasterType: 1 }],
  [10111, { TemplateId: 10111, UseWay: 2, NeedPlayerGrade: 1, Index: 2, MasterType: 1 }],
  [10911, { TemplateId: 10911, UseWay: 1, NeedPlayerGrade: 18, Index: 10, MasterType: 1 }],
  [910001, { TemplateId: 910001, UseWay: 1, NeedPlayerGrade: 0, Index: 10, MasterType: 100 }],
]);

function account(overrides = {}) {
  return {
    userId: 7,
    grade: 30,
    job: 1,
    gameState: {},
    ...overrides,
  };
}

function operate(player, request, learnedSkillIds = [10711, 10811, 10911]) {
  return updateSkillEdit(player, request, { skillTemplates, learnedSkillIds });
}

test('skill edit read returns all three default profiles without mutating state', () => {
  const player = account();
  const result = operate(player, { op: 3 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.snapshot.skillInfo.map(({ job, percent, defaultSkill }) => (
    [job, percent, defaultSkill]
  )), [[1, 50, 107], [2, 50, 207], [3, 50, 307]]);
  assert.equal(result.snapshot.isOpen, false);
  assert.deepEqual(player.gameState, {});
});

test('skill edit saves valid active skills and rejects passive, unlearned, and out-of-range values', () => {
  const player = account();
  const saved = operate(player, {
    op: 1,
    job: 1,
    percent: 65,
    normalSkill: '1:10711,1:10811',
    specialSkill: '1:10911',
    petId: 0,
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.snapshot.skillInfo[0], {
    job: 1,
    percent: 65,
    defaultSkill: 107,
    petId: 0,
    normalSkill: '1:10711,1:10811',
    specialSkill: '1:10911',
  });

  for (const { request, learnedSkillIds } of [
    { request: { op: 1, job: 1, percent: 65, normalSkill: '1:10111', specialSkill: '1:10911' } },
    { request: { op: 1, job: 1, percent: 65, normalSkill: '1:10711', specialSkill: '1:10811' }, learnedSkillIds: [10711] },
    { request: { op: 1, job: 1, percent: 96, normalSkill: '1:10711', specialSkill: '1:10911' } },
    { request: { op: 1, job: 1, percent: 65, normalSkill: '2:12345', specialSkill: '1:10911' } },
    { request: { op: 1, job: 1, percent: 65, normalSkill: '1:10711', specialSkill: '1:10911', petId: 99 } },
  ]) {
    const before = JSON.stringify(player.gameState);
    const rejected = operate(player, request, learnedSkillIds);
    assert.equal(rejected.ok, false);
    assert.equal(JSON.stringify(player.gameState), before);
  }
});

test('skill edit opens only with complete profiles and resets one job at a time', () => {
  const player = account();
  assert.equal(operate(player, { op: 4, isOpen: true }).reason, 'profiles-incomplete');
  for (const job of [1, 2, 3]) {
    const result = operate(player, {
      op: 1,
      job,
      percent: 50,
      normalSkill: '1:10711',
      specialSkill: '1:10811',
      petId: 0,
    });
    assert.equal(result.ok, true);
  }
  assert.equal(allProfilesReady(skillEditSnapshot(player.gameState)), true);
  assert.equal(operate(player, { op: 4, isOpen: true }).snapshot.isOpen, true);
  const reset = operate(player, { op: 2, job: 2 });
  assert.equal(reset.ok, true);
  assert.equal(reset.snapshot.skillInfo[1].percent, 50);
  assert.equal(reset.snapshot.skillInfo[1].normalSkill, '');
  assert.equal(reset.snapshot.skillInfo[1].specialSkill, '');
  assert.equal(reset.snapshot.skillInfo[0].normalSkill, '1:10711');
  assert.equal(reset.snapshot.isOpen, false);
});

test('skill edit allows release-backed, level-eligible active talent skills', () => {
  const player = account();
  const result = operate(player, {
    op: 1,
    job: 1,
    percent: 50,
    normalSkill: '1:10711',
    specialSkill: '3:910001',
  });
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.skillInfo[0].specialSkill, '3:910001');
});
