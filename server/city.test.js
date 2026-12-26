'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  createBuildingImmediately,
  upgradeBuildingImmediately,
  completeDueBuildingOrders,
  shouldCompleteTownHallQuest,
} = require('./city');

const templates = [
  { TemplateId: 90101, SonType: 901, BuildingGrade: 1, NextGradeTemplateId: 90102 },
  { TemplateId: 90102, SonType: 901, BuildingGrade: 2, PlayerGrades: 2, GoldConsume: 200, CrystalsConsume: 0, UpgradeTime: 0, NextGradeTemplateId: 90103 },
  { TemplateId: 90103, SonType: 901, BuildingGrade: 3, PlayerGrades: 3, GoldConsume: 300, UpgradeTime: 10 },
];

test('town hall upgrade applies bundled grade, cost, and instant-time rules', () => {
  const result = upgradeBuildingImmediately(
    [{ buildingId: 1, templateId: 90101, sonType: 901, property1: 0, property2: 0 }],
    { buildingId: 1 }, templates, 5, 1000, 10,
  );
  assert.equal(result.ok, true);
  assert.equal(result.building.templateId, 90102);
  assert.equal(result.gold, 800);
  assert.equal(result.goldSpent, 200);
  assert.equal(result.crystals, 10);
});

test('building upgrade rejects invalid, locked, unaffordable, and unstaffed timed upgrades without mutation', () => {
  const buildings = [{ buildingId: 1, templateId: 90101, sonType: 901 }];
  const lowGold = upgradeBuildingImmediately(buildings, { buildingId: 1 }, templates, 5, 199);
  assert.equal(lowGold.ok, false);
  assert.equal(lowGold.reason, 'not-enough-gold');
  assert.equal(lowGold.buildings[0].templateId, 90101);

  const lowGrade = upgradeBuildingImmediately(buildings, { buildingId: 1 }, templates, 1, 1000);
  assert.equal(lowGrade.ok, false);
  assert.equal(lowGrade.reason, 'player-grade-too-low');

  const timed = upgradeBuildingImmediately(
    [{ buildingId: 1, templateId: 90102, sonType: 901 }],
    { buildingId: 1 }, templates, 5, 1000,
  );
  assert.equal(timed.ok, false);
  assert.equal(timed.reason, 'no-free-construction-team');

  const missing = upgradeBuildingImmediately(buildings, { buildingId: 99 }, templates, 5, 1000);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'building-not-found');
});

test('Town Hall grade caps every other building while allowing the Town Hall itself to upgrade', () => {
  const rows = [
    { TemplateId: 90101, SonType: 901, BuildingGrade: 1, NextGradeTemplateId: 90102 },
    { TemplateId: 90102, SonType: 901, BuildingGrade: 2, NextGradeTemplateId: 90103 },
    { TemplateId: 90103, SonType: 901, BuildingGrade: 3 },
    { TemplateId: 30101, SonType: 301, BuildingGrade: 1, NextGradeTemplateId: 30102 },
    { TemplateId: 30102, SonType: 301, BuildingGrade: 2, NextGradeTemplateId: 30103 },
    { TemplateId: 30103, SonType: 301, BuildingGrade: 3 },
  ];
  const buildings = [
    { buildingId: 1, templateId: 90102, sonType: 901 },
    { buildingId: 2, templateId: 30102, sonType: 301 },
  ];

  const overCap = upgradeBuildingImmediately(buildings, { buildingId: 2 }, rows, 10, 1000);
  assert.equal(overCap.ok, false);
  assert.equal(overCap.reason, 'town-hall-level-cap');
  assert.equal(overCap.townHallGrade, 2);
  assert.equal(overCap.targetGrade, 3);
  assert.equal(overCap.buildings[1].templateId, 30102);

  const hallUpgrade = upgradeBuildingImmediately(buildings, { buildingId: 1 }, rows, 10, 1000);
  assert.equal(hallUpgrade.ok, true);
  assert.equal(hallUpgrade.building.templateId, 90103);

  const missingHall = upgradeBuildingImmediately(
    [{ buildingId: 2, templateId: 30101, sonType: 301 }],
    { buildingId: 2 }, rows, 10, 1000,
  );
  assert.equal(missingHall.reason, 'town-hall-required');
});

test('timed Town Hall upgrades reserve a free construction team and charge at start', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_buildingtemplate;
  const grade20 = rows.find((row) => Number(row.SonType) === 901 && Number(row.BuildingGrade) === 20);
  const grade21 = rows.find((row) => Number(row.TemplateId) === Number(grade20.NextGradeTemplateId));
  const buildings = [{ buildingId: 1, templateId: Number(grade20.TemplateId), sonType: 901 }];
  const result = upgradeBuildingImmediately(
    buildings,
    { buildingId: 1 },
    rows,
    21,
    100000,
    50,
    [{ orderId: 7001, remainTime: 0 }],
    1000000,
  );

  assert.equal(Number(grade21.UpgradeTime), 300);
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(result.order.orderId, 7001);
  assert.equal(result.order.remainTime, 300);
  assert.equal(result.order.completeAt, 1300000);
  assert.equal(result.building.templateId, Number(grade20.TemplateId));
  assert.equal(result.gold, 100000 - Number(grade21.GoldConsume));
  assert.equal(result.buildings[0].templateId, Number(grade20.TemplateId));
});

test('timed building deadlines remain deterministic when the order starts at epoch zero', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_buildingtemplate;
  const grade20 = rows.find((row) => Number(row.SonType) === 901 && Number(row.BuildingGrade) === 20);
  const result = upgradeBuildingImmediately(
    [{ buildingId: 1, templateId: Number(grade20.TemplateId), sonType: 901 }],
    { buildingId: 1 },
    rows,
    21,
    100000,
    50,
    [{ orderId: 7001, remainTime: 0 }],
    0,
  );

  assert.equal(result.ok, true);
  assert.equal(result.order.startedAt, 0);
  assert.equal(result.order.completeAt, 300000);
});

test('a completed building order applies its target grade exactly once at its deadline', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const buildingTemplates = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))
    .t_s_buildingtemplate;
  const account = {
    userId: 7,
    gameState: {
      buildings: [{ buildingId: 1, templateId: 90120, sonType: 901 }],
      buildingOrders: [{
        orderId: 7001,
        orderType: 1,
        operation: 'upgrade',
        buildingId: 1,
        sourceTemplateId: 90120,
        targetTemplateId: 90121,
        completeAt: 5000,
      }],
    },
  };

  const early = completeDueBuildingOrders(account, buildingTemplates, 4999);
  assert.equal(early.changed, false);
  assert.equal(account.gameState.buildings[0].templateId, 90120);

  const completed = completeDueBuildingOrders(account, buildingTemplates, 5000);
  assert.equal(completed.changed, true);
  assert.equal(completed.completed.length, 1);
  assert.equal(account.gameState.buildings[0].templateId, 90121);
  assert.deepEqual(account.gameState.buildingOrders, []);
  assert.equal(completeDueBuildingOrders(account, buildingTemplates, 7000).changed, false);
});

test('a queued upgrade cannot complete above the current Town Hall level', () => {
  const rows = [
    { TemplateId: 90101, SonType: 901, BuildingGrade: 1 },
    { TemplateId: 30101, SonType: 301, BuildingGrade: 1 },
    { TemplateId: 30102, SonType: 301, BuildingGrade: 2 },
  ];
  const order = {
    orderId: 7,
    orderType: 1,
    operation: 'upgrade',
    buildingId: 2,
    sourceTemplateId: 30101,
    targetTemplateId: 30102,
    completeAt: 5000,
  };
  const account = {
    gameState: {
      buildings: [
        { buildingId: 1, templateId: 90101, sonType: 901 },
        { buildingId: 2, templateId: 30101, sonType: 301 },
      ],
      buildingOrders: [order],
    },
  };
  const result = completeDueBuildingOrders(account, rows, 5000);
  assert.equal(result.changed, false);
  assert.equal(account.gameState.buildings[1].templateId, 30101);
  assert.deepEqual(account.gameState.buildingOrders, [order]);
});

test('Town Hall quest 51 completes at its bundled target grade, not grade 2', () => {
  const conditions = [{ TemplateId: 51, CondictionType: 2, Para1: '901', Para2: 5 }];
  assert.equal(shouldCompleteTownHallQuest({ SonType: 901, BuildingGrade: 2 }, [51], conditions), false);
  assert.equal(shouldCompleteTownHallQuest({ SonType: 901, BuildingGrade: 4 }, [51], conditions), false);
  assert.equal(shouldCompleteTownHallQuest({ SonType: 901, BuildingGrade: 5 }, [51], conditions), true);
  assert.equal(shouldCompleteTownHallQuest({ SonType: 402, BuildingGrade: 5 }, [51], conditions), false);
  assert.equal(shouldCompleteTownHallQuest({ SonType: 901, BuildingGrade: 5 }, [52], conditions), false);
  assert.equal(shouldCompleteTownHallQuest({ SonType: 901, BuildingGrade: 5 }, [51], []), false);
});

test('Town Hall quest completion threshold matches the shipped condition table', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_questcondiction-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_questcondiction;
  const townHallCondition = rows.find((row) => Number(row.TemplateId) === 51
    && Number(row.CondictionType) === 2
    && Number(row.Para1) === 901);
  assert.ok(townHallCondition);
  assert.equal(Number(townHallCondition.Para2), 5);
  assert.equal(shouldCompleteTownHallQuest(
    { SonType: 901, BuildingGrade: Number(townHallCondition.Para2) },
    [51],
    rows,
  ), true);
});

test('the shipped grade-1 Town Hall can upgrade using its real bundled template row', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_buildingtemplate;
  const gradeOne = rows.find((row) => Number(row.SonType) === 901 && Number(row.BuildingGrade) === 1);
  const expected = rows.find((row) => Number(row.TemplateId) === Number(gradeOne.NextGradeTemplateId));
  const result = upgradeBuildingImmediately(
    [{ buildingId: 1, templateId: Number(gradeOne.TemplateId), sonType: 901 }],
    { buildingId: 1 }, rows, 5, 10000,
  );
  assert.equal(result.ok, true);
  assert.equal(result.building.templateId, Number(expected.TemplateId));
  assert.equal(result.goldSpent, Number(expected.GoldConsume));
});

test('the shipped Treasury can upgrade up to but not beyond its Town Hall grade', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_buildingtemplate;
  const townHallFive = rows.find((row) => Number(row.SonType) === 901 && Number(row.BuildingGrade) === 5);
  const treasuryFive = rows.find((row) => Number(row.SonType) === 301 && Number(row.BuildingGrade) === 5);
  const treasurySix = rows.find((row) => Number(row.TemplateId) === Number(treasuryFive.NextGradeTemplateId));
  assert.ok(townHallFive && treasuryFive && treasurySix);

  const allowed = upgradeBuildingImmediately([
    { buildingId: 1, templateId: Number(townHallFive.TemplateId), sonType: 901 },
    { buildingId: 2, templateId: Number(rows.find((row) => Number(row.SonType) === 301 && Number(row.BuildingGrade) === 1).TemplateId), sonType: 301 },
  ], { buildingId: 2 }, rows, 20, 1000000, 1000000);
  assert.equal(allowed.ok, true);
  assert.equal(Number(allowed.template.BuildingGrade), 2);

  const blocked = upgradeBuildingImmediately([
    { buildingId: 1, templateId: Number(townHallFive.TemplateId), sonType: 901 },
    { buildingId: 2, templateId: Number(treasuryFive.TemplateId), sonType: 301 },
  ], { buildingId: 2 }, rows, 20, 1000000, 1000000);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'town-hall-level-cap');
  assert.equal(blocked.targetGrade, 6);
  assert.equal(blocked.buildings[1].templateId, Number(treasuryFive.TemplateId));
});

test('instant city building creation applies the shipped template and cost', () => {
  const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(configDir).find((entry) => entry.startsWith('t_s_buildingtemplate-'));
  const rows = JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8')).t_s_buildingtemplate;
  const market = rows.find((row) => Number(row.SonType) === 1506 && Number(row.BuildingGrade) === 1);
  assert.ok(market);
  const result = createBuildingImmediately(
    [
      { buildingId: 1, templateId: 90101, sonType: 901 },
      { buildingId: 2, templateId: 10101, sonType: 101 },
    ],
    { sonType: 1506 }, rows, 5, 1000, 10,
  );
  assert.equal(result.ok, true);
  assert.equal(result.building.buildingId, 3);
  assert.equal(result.building.templateId, Number(market.TemplateId));
  assert.equal(result.building.sonType, 1506);
  assert.equal(result.gold, 1000);
  assert.equal(result.crystals, 10);
});

test('building creation enforces prerequisites, class-level gates, cost, duplicates, and timer support', () => {
  const rows = [
    { TemplateId: 90101, SonType: 901, BuildingGrade: 1, PlayerGrades: 1, UpgradeTime: 0 },
    { TemplateId: 50101, SonType: 501, BuildingGrade: 1, PlayerGrades: 1, UpgradeTime: 0 },
    { TemplateId: 130401, SonType: 1304, BuildingGrade: 1, PlayerGrades: 1, PreTemplateId: '50101', GoldConsume: 500, UpgradeTime: 0 },
    { TemplateId: 150601, SonType: 1506, BuildingGrade: 1, PlayerGrades: 6, UpgradeTime: 0 },
    { TemplateId: 150701, SonType: 1507, BuildingGrade: 1, PlayerGrades: 1, UpgradeTime: 300 },
  ];
  const townHall = [{ buildingId: 1, templateId: 90101, sonType: 901 }];
  const noAcademy = createBuildingImmediately(townHall, { sonType: 1304 }, rows, 5, 1000);
  assert.equal(noAcademy.ok, false);
  assert.equal(noAcademy.reason, 'building-prerequisite-required');
  assert.equal(townHall.length, 1);

  const withAcademy = createBuildingImmediately(
    [...townHall, { buildingId: 2, templateId: 50101, sonType: 501 }],
    { sonType: 1304 }, rows, 5, 1000,
  );
  assert.equal(withAcademy.ok, true);
  assert.equal(withAcademy.gold, 500);

  const poor = createBuildingImmediately(
    [...townHall, { buildingId: 2, templateId: 50101, sonType: 501 }],
    { sonType: 1304 }, rows, 5, 499,
  );
  assert.equal(poor.reason, 'not-enough-gold');

  const lowGrade = createBuildingImmediately(townHall, { sonType: 1506 }, rows, 5, 1000);
  assert.equal(lowGrade.reason, 'player-grade-too-low');
  const timed = createBuildingImmediately(townHall, { sonType: 1507 }, rows, 5, 1000);
  assert.equal(timed.reason, 'timed-building-creation-not-supported');
  const duplicate = createBuildingImmediately(
    [...townHall, { buildingId: 2, templateId: 150601, sonType: 1506 }],
    { sonType: 1506 }, rows, 5, 1000,
  );
  assert.equal(duplicate.reason, 'building-already-exists');
});
