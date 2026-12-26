'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateGoldLevy } = require('./gold-impose');

const BUILDING_TEMPLATES = [
  { TemplateId: 90114, SonType: 901, BuildingGrade: 14, Property1: 1000 },
  { TemplateId: 10114, SonType: 101, BuildingGrade: 14, Property1: 500 },
];
const VIP_THRESHOLDS = [{ Types: 4, Data: 0, Grades: 3 }];
const VIP_PRIVILEGES = [
  { type: 36, grade: 1, para1: 0 },
  { type: 36, grade: 2, para1: 1 },
  { type: 36, grade: 3, para1: 2 },
];
const now = new Date('2026-10-28T10:00:00.000Z');
const options = {
  buildingTemplates: BUILDING_TEMPLATES,
  vipPrivilegeRows: VIP_PRIVILEGES,
  vipGradeThresholds: VIP_THRESHOLDS,
  innerLevyValue: '10,20',
  vipInnerLevyValue: '100,200',
  now,
};

function account(overrides = {}) {
  return {
    userId: 7,
    grade: 14,
    gameState: {
      gold: 100,
      balens: 500,
      boundBalens: 500,
      vipGp: 0,
      buildings: [
        { buildingId: 1, templateId: 90114, sonType: 901, property1: 0, property2: 0, levyNum: 0 },
        { buildingId: 2, templateId: 10114, sonType: 101, property1: 0, property2: 0, levyNum: 0 },
      ],
      ...overrides,
    },
  };
}

function afterStandardLevies(overrides = {}) {
  const value = account(overrides);
  const office = value.gameState.buildings.find((building) => Number(building.sonType) === 901);
  office.property1 = 5;
  office.property2 = 5;
  return value;
}

test('extra Gold Levy follows shipped payout, cost, daily counter, and live resource state', () => {
  const result = calculateGoldLevy({
    ...options,
    account: afterStandardLevies({ goldLevyDay: '2026-10-28', vipGp: 0 }),
    request: { op: 1, payType: 1 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.goldAdded, 7500, '6x Town Hall output plus 3x Crystal Furnace output');
  assert.equal(result.cost, 10);
  assert.equal(result.boundBalens, 490);
  assert.equal(result.balens, 500);
  assert.equal(result.payImpose, 1);
  assert.equal(result.gameState.gold, 7600);
  assert.equal(result.gameState.goldLevyDay, '2026-10-28');
  assert.equal(result.gameState.buildings[0].levyNum, 1);
});

test('standard Gold Levy collects only a saved pending use without charging currency', () => {
  const source = account({
    goldLevyDay: '2026-10-28',
    buildings: [
      { buildingId: 1, templateId: 90114, sonType: 901, property1: 1, property2: 2, levyNum: 0 },
      { buildingId: 2, templateId: 10114, sonType: 101, property1: 0, property2: 0, levyNum: 0 },
    ],
  });
  const result = calculateGoldLevy({ ...options, account: source, request: { op: 0, payType: 1 } });
  assert.equal(result.ok, true);
  assert.equal(result.leftImpose, 2);
  assert.equal(result.maxImpose, 5);
  assert.equal(result.payImpose, 0);
  assert.equal(result.gold, 7600);
  assert.equal(result.gameState.boundBalens, 500);
});

test('VIP Gold Levy attempts increase the daily extra-use limit and use the shipped VIP cost schedule', () => {
  const result = calculateGoldLevy({
    ...options,
    account: afterStandardLevies({ goldLevyDay: '2026-10-28', vipGp: 1_000 }),
    request: { op: 1, payType: 2 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.cost, 10);
  assert.equal(result.balens, 490);
  assert.equal(result.boundBalens, 500);
  const afterBaseUses = calculateGoldLevy({
    ...options,
    account: account({
      goldLevyDay: '2026-10-28',
      vipGp: 1_000,
      buildings: [
        { buildingId: 1, templateId: 90114, sonType: 901, property1: 5, property2: 5, levyNum: 2 },
        { buildingId: 2, templateId: 10114, sonType: 101, property1: 0, property2: 0, levyNum: 0 },
      ],
    }),
    request: { op: 1, payType: 1 },
  });
  assert.equal(afterBaseUses.ok, true);
  assert.equal(afterBaseUses.cost, 100, 'the extra attempt uses the appended VIP cost row');
});

test('Gold Levy rejects unavailable, invalid, underfunded, and capped requests without grants', () => {
  const base = { ...options, account: afterStandardLevies({ goldLevyDay: '2026-10-28' }) };
  assert.equal(calculateGoldLevy({ ...base, request: { op: 0, payType: 1 } }).reason,
    'no-standard-levy-ready');
  assert.equal(calculateGoldLevy({ ...base, request: { op: 1, payType: 0 } }).reason,
    'invalid-pay-type');
  assert.equal(calculateGoldLevy({
    ...options,
    account: afterStandardLevies({ goldLevyDay: '2026-10-28', boundBalens: 0 }),
    request: { op: 1, payType: 1 },
  }).reason, 'not-enough-balens');
  assert.equal(calculateGoldLevy({
    ...options,
    account: { ...afterStandardLevies(), grade: 13 },
    request: { op: 1, payType: 1 },
  }).reason, 'grade-too-low');
  assert.equal(calculateGoldLevy({
    ...options,
    account: afterStandardLevies({ goldLevyDay: '2026-10-28', gold: 0x7fffffff }),
    request: { op: 1, payType: 1 },
  }).reason, 'gold-limit');
});

test('Gold Levy rollover resets the daily extra counter before pricing the next claim', () => {
  let state = account({
    goldLevyDay: '2026-10-27',
    buildings: [
      { buildingId: 1, templateId: 90114, sonType: 901, property1: 0, property2: 0, levyNum: 4 },
      { buildingId: 2, templateId: 10114, sonType: 101, property1: 0, property2: 0, levyNum: 0 },
    ],
  });
  for (let use = 0; use < 5; use += 1) {
    const standard = calculateGoldLevy({ ...options, account: state, request: { op: 0 } });
    assert.equal(standard.ok, true);
    state = { ...state, gameState: standard.gameState };
  }
  const result = calculateGoldLevy({ ...options, account: state, request: { op: 1, payType: 1 } });
  assert.equal(result.ok, true);
  assert.equal(result.cost, 10);
  assert.equal(result.payImpose, 1);
  assert.equal(result.gameState.goldLevyDay, '2026-10-28');
});
