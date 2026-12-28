'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { talentNodesForAdmin } = require('./talents');

function loadSkillTemplates() {
  const data = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'release-config', 't_s_skilltemplate.json'),
    'utf8',
  ));
  const rows = data['t_s_skilltemplate'];
  return new Map(rows.map((row) => [Number(row.TemplateId), row]));
}

function makeAccount(overrides = {}) {
  return {
    userId: 23,
    job: 2,
    gameState: {
      talentGrade: 481,
      talentPoint: 481,
      talentIndex: 0,
      isActiveSecond: true,
      talentTrees: {
        0: { talentSkill: '910001,920001,921001', sealOrder: [], currentBranch: 1002 },
        1: { talentSkill: '', sealOrder: [], currentBranch: 0 },
      },
      ...(overrides.gameState || {}),
    },
    ...(overrides.account || {}),
  };
}

test('talentNodesForAdmin lists the 24 Archer nodes with current grades', () => {
  const templates = loadSkillTemplates();
  const account = makeAccount();
  const result = talentNodesForAdmin(account, templates);
  assert.equal(result.talentPoint, 481);
  assert.equal(result.talentGrade, 481);
  assert.equal(result.currentBranch, 1002);
  assert.equal(result.nodes.length, 24);
  const byKey = new Map(result.nodes.map((node) => [node.key, node]));
  // Branch roots learned: Vigor grade 1, Perseverança grade 1.
  assert.equal(byKey.get('100:10').currentGrade, 1);
  assert.equal(byKey.get('100:20').currentGrade, 1);
  assert.equal(byKey.get('100:30').currentGrade, 0);
  // Base DEF learned at grade 1, next rank is 921002.
  assert.equal(byKey.get('9:21').currentGrade, 1);
  assert.equal(byKey.get('9:21').nextTemplateId, 921002);
  assert.equal(byKey.get('9:21').label, 'DEF');
  assert.equal(byKey.get('9:21').branch, 1002);
  // Unlearned node: grade 0, next is the first rank.
  assert.equal(byKey.get('9:22').currentGrade, 0);
  assert.equal(byKey.get('9:22').nextTemplateId, 922001);
  // Percentage node needs base at grade 5.
  assert.equal(byKey.get('9:23').label, 'DEF %');
  assert.equal(byKey.get('9:23').nextTemplateId, 923001);
  // Max grade is 10 for branch roots and MasterType 20 nodes, 100 for base nodes.
  assert.equal(byKey.get('100:10').maxGrade, 10);
  assert.equal(byKey.get('9:21').maxGrade, 100);
  assert.equal(byKey.get('20:15').maxGrade, 10);
});

test('talentNodesForAdmin handles an account with no learned talents', () => {
  const templates = loadSkillTemplates();
  const account = makeAccount({ gameState: { talentGrade: 0, talentPoint: 0, talentIndex: 0, talentTrees: {} } });
  const result = talentNodesForAdmin(account, templates);
  assert.equal(result.nodes.length, 24);
  assert.ok(result.nodes.every((node) => node.currentGrade === 0));
  assert.ok(result.nodes.every((node) => node.nextTemplateId > 0));
});
