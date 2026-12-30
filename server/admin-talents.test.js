'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  adminTalentSummary,
  adminMaxAllTalents,
  talentNodeTargets,
  advancedNodeTargets,
} = require('./admin-talents');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

function configMap() {
  const filename = fs.readdirSync(DATA_DIR)
    .find((entry) => entry.startsWith('release-config-map-') && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
}

function table(name) {
  const map = configMap();
  const mapped = map[`res/release/config/${name}.json`];
  const filename = mapped ? path.basename(mapped)
    : fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const skillTemplates = new Map(table('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const options = { skillTemplates };

const USER_ID = 7003;

// Dex-like Archer: grade 587, 83 points, branch 1001 fully maxed,
// branch 1002 partly, branch 1003 barely started — 504 ranks learned.
function dexLikeAccount() {
  const rows = (key) => {
    const [masterType, index] = key.split(':').map(Number);
    return [...skillTemplates.values()]
      .filter((row) => Number(row.MasterType) === masterType && Number(row.Index) === index)
      .sort((a, b) => Number(a.Grades) - Number(b.Grades));
  };
  const atGrade = (key, grade) => {
    if (grade <= 0) return null;
    return Number(rows(key).find((row) => Number(row.Grades) === grade).TemplateId);
  };
  const learned = [
    atGrade('100:10', 10), atGrade('9:11', 100), atGrade('9:12', 100),
    atGrade('9:13', 20), atGrade('9:14', 20), atGrade('20:15', 10),
    atGrade('20:16', 10), atGrade('20:17', 10), atGrade('100:20', 10),
    atGrade('9:21', 100), atGrade('9:22', 85), atGrade('9:23', 8),
    atGrade('9:24', 7), atGrade('100:30', 10), atGrade('9:31', 2),
    atGrade('9:32', 2),
  ].filter(Boolean);
  const advanced = [
    atGrade('302:5', 3), atGrade('302:6', 3), atGrade('302:7', 3), atGrade('302:8', 3),
    atGrade('320:1', 18), atGrade('320:2', 15), atGrade('320:3', 20), atGrade('320:4', 20),
  ].filter(Boolean);
  return {
    userId: USER_ID,
    grade: 160,
    job: 2,
    gameState: {
      gold: 2000000000,
      gp: 500000000,
      talentGrade: 587,
      talentPoint: 83,
      talentIndex: 0,
      isActiveSecond: true,
      talentSkill: learned.join(','),
      talentTrees: {
        0: { talentSkill: learned.join(','), sealOrder: [1001, 1002, 1003], currentBranch: 1002 },
        1: { talentSkill: '', sealOrder: [], currentBranch: 0 },
      },
      sealOrder: [1001, 1002, 1003],
      currentBranch: 1002,
      advancedTalentGrade: 82,
      advancedTalentPoint: 0,
      advancedTalentSkill: advanced.join(','),
    },
  };
}

test('the Archer tree has 24 nodes and 840 ranks; advanced has 8 nodes and 100 ranks', () => {
  const regular = talentNodeTargets(skillTemplates, 2);
  assert.equal(regular.length, 24);
  assert.equal(regular.reduce((total, node) => total + node.maxGrade, 0), 840);
  for (const node of regular) {
    assert.ok(node.maxTemplateId > 0, `${node.key} has a max-rank template`);
    assert.equal(node.rows.length, node.maxGrade, `${node.key} chain is contiguous`);
  }
  const advanced = advancedNodeTargets(skillTemplates, 2);
  assert.equal(advanced.length, 8);
  assert.equal(advanced.reduce((total, node) => total + node.maxGrade, 0), 100);
  for (const node of advanced) {
    assert.ok(node.maxTemplateId > 0, `${node.key} has a max-rank template`);
    assert.equal(node.rows.length, node.maxGrade, `${node.key} chain is contiguous`);
  }
});

test('summary reports Dex-like state: 504/840 regular, 85/100 advanced', () => {
  const dex = dexLikeAccount();
  const summary = adminTalentSummary(dex, options);
  assert.equal(summary.regular.talentGrade, 587);
  assert.equal(summary.regular.talentPoint, 83);
  assert.equal(summary.regular.totalRanks, 840);
  assert.equal(summary.regular.learnedRanks, 504);
  assert.equal(summary.regular.nodes.length, 24);
  assert.equal(summary.advanced.talentGrade, 82);
  assert.equal(summary.advanced.talentPoint, 0);
  assert.equal(summary.advanced.totalRanks, 100);
  assert.equal(summary.advanced.learnedRanks, 85);
  assert.equal(summary.advanced.nodes.length, 8);
  assert.equal(summary.secondTree.learnedRanks, 0);
});

test('max-all maxes every regular and advanced node, grade 800/100, point 0', () => {
  const dex = dexLikeAccount();
  const result = adminMaxAllTalents(dex, options);
  assert.equal(result.ok, true);
  assert.equal(result.regular.talentGradeBefore, 587);
  assert.equal(result.regular.talentGradeAfter, 800);
  assert.equal(result.regular.talentPointBefore, 83);
  assert.equal(result.regular.talentPointAfter, 0);
  assert.equal(result.regular.learnedBefore, 504);
  assert.equal(result.regular.learnedAfter, 840);
  assert.equal(result.regular.totalRanks, 840);
  // The 40 ranks beyond the 800-point economy are granted, and reported.
  assert.equal(result.regular.ranksBeyondPointEconomy, 40);
  assert.equal(result.regular.maxed.length, 13);
  assert.equal(result.regular.alreadyMax.length, 11);
  assert.equal(result.advanced.talentGradeBefore, 82);
  assert.equal(result.advanced.talentGradeAfter, 100);
  assert.equal(result.advanced.talentPointBefore, 0);
  assert.equal(result.advanced.talentPointAfter, 0);
  assert.equal(result.advanced.learnedBefore, 85);
  assert.equal(result.advanced.learnedAfter, 100);
  assert.equal(result.advanced.maxed.length, 6);
  assert.equal(result.advanced.alreadyMax.length, 2);
  // Nothing consumed, second tree untouched, branch and seals kept.
  assert.equal(dex.gameState.gold, 2000000000);
  assert.equal(dex.gameState.gp, 500000000);
  assert.equal(dex.gameState.talentTrees['1'].talentSkill, '');
  assert.equal(dex.gameState.currentBranch, 1002);
  assert.deepEqual(dex.gameState.sealOrder, [1001, 1002, 1003]);
  const after = adminTalentSummary(dex, options);
  assert.equal(after.regular.learnedRanks, 840);
  assert.ok(after.regular.nodes.every((node) => node.currentGrade === node.maxGrade));
  assert.ok(after.advanced.nodes.every((node) => node.currentGrade === node.maxGrade));
});

test('max-all is idempotent', () => {
  const dex = dexLikeAccount();
  const first = adminMaxAllTalents(dex, options);
  assert.equal(first.ok, true);
  const stateAfterFirst = JSON.stringify(dex.gameState);
  const second = adminMaxAllTalents(dex, options);
  assert.equal(second.ok, true);
  assert.equal(second.regular.maxed.length, 0);
  assert.equal(second.regular.alreadyMax.length, 24);
  assert.equal(second.advanced.maxed.length, 0);
  assert.equal(second.advanced.alreadyMax.length, 8);
  assert.equal(JSON.stringify(dex.gameState), stateAfterFirst);
});

test('missing skill data fails without changing anything', () => {
  const dex = dexLikeAccount();
  const before = JSON.stringify(dex.gameState);
  const result = adminMaxAllTalents(dex, { skillTemplates: new Map() });
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(dex.gameState), before);
});
