'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STAR_ADMIN_MAX_POINTS,
  adminGrantStarItems,
  adminGrantStarPoints,
  adminMaxAllStars,
  adminSetStarGrade,
  adminStarSummary,
} = require('./admin-stars');

const templates = new Map([
  [1, { TemplateId: 1, MasterType: 100, Profile: 1, SellGold: 1200, TemplateName_en: 'Misfortune' }],
  [4, { TemplateId: 4, MasterType: 100, Profile: 6, SellGold: 500, SellGp: 500, TemplateName_en: 'Energine' }],
  [6, { TemplateId: 6, MasterType: 100, Profile: 6, SellGold: 50000, SellGp: 50000, StarPoint: 100000, TemplateName_en: 'Astral energy' }],
  [202, { TemplateId: 202, MasterType: 2, Profile: 2, SellGp: 10, TemplateName_en: 'Cruelty' }],
  [203, { TemplateId: 203, MasterType: 2, Profile: 3, SellGp: 30, TemplateName_en: 'Guard' }],
  [204, { TemplateId: 204, MasterType: 2, Profile: 4, SellGp: 50, TemplateName_en: 'Blessing' }],
  [205, { TemplateId: 205, MasterType: 2, Profile: 5, SellGp: 70, TemplateName_en: 'Wrath' }],
  [206, { TemplateId: 206, MasterType: 2, Profile: 6, SellGp: 500, TemplateName_en: 'Advantage' }],
]);
// Small upgrade tables (same shape as the shipped ones, fewer grades).
const upgradeRows = new Map([
  [9, [1, 2, 3].map((Grades) => ({ Grades, Data: [0, 50, 200][Grades - 1] }))],
  [10, [1, 2, 3, 4].map((Grades) => ({ Grades, Data: [0, 70, 500, 1400][Grades - 1] }))],
  [11, [1, 2, 3].map((Grades) => ({ Grades, Data: [0, 100, 600][Grades - 1] }))],
  [12, [1, 2, 3].map((Grades) => ({ Grades, Data: [0, 150, 1000][Grades - 1] }))],
  [13, [1, 2, 3].map((Grades) => ({ Grades, Data: [0, 150, 1000][Grades - 1] }))],
]);
const options = {
  grade: 30,
  starBagBonus: 4,
  templateFor: (id) => templates.get(Number(id)),
  upgradeRowsForType: (type) => upgradeRows.get(Number(type)) || [],
};

function account() {
  return {
    userId: 7001,
    grade: 30,
    gameState: {
      starpoint: 1000,
      starItems: [
        { id: 11, templateId: 202, userId: 7001, bagType: 1, pos: 0, grade: 1, gp: 10 },
        { id: 12, templateId: 206, userId: 7001, bagType: 2, pos: 0, grade: 2, gp: 5 },
      ],
    },
  };
}

test('admin star summary lists stars with max grades, points and free slots', () => {
  const summary = adminStarSummary(account(), options);
  assert.equal(summary.starpoint, 1000);
  assert.equal(summary.capacities.player, 12);
  assert.equal(summary.capacities.thane, 5);
  assert.equal(summary.freePlayerSlots, 11);
  assert.equal(summary.stars.length, 2);
  assert.equal(summary.stars[0].name, 'Cruelty');
  assert.equal(summary.stars[0].maxGrade, 3);
  assert.equal(summary.stars[0].expValue, 20); // gp 10 + SellGp 10 + grade-1 row 0
  assert.equal(summary.stars[1].maxGrade, 3);
  assert.equal(summary.stars[1].isMaterial, false);
});

test('admin star summary reads the legacy starPoint spelling', () => {
  const current = account();
  current.gameState = { starPoint: 42, starItems: [] };
  assert.equal(adminStarSummary(current, options).starpoint, 42);
});

test('admin grant points credits the balance and enforces the INT32 ceiling', () => {
  const current = account();
  const result = adminGrantStarPoints(current, { points: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.added, 500);
  assert.equal(result.starpoint, 1500);
  assert.equal(current.gameState.starpoint, 1500);

  assert.equal(adminGrantStarPoints(current, { points: 0 }).reason, 'invalid-star-point-quantity');
  assert.equal(adminGrantStarPoints(current, { points: -5 }).reason, 'invalid-star-point-quantity');
  current.gameState.starpoint = STAR_ADMIN_MAX_POINTS - 10;
  assert.equal(adminGrantStarPoints(current, { points: 20 }).reason, 'star-point-limit');
  assert.equal(current.gameState.starpoint, STAR_ADMIN_MAX_POINTS - 10);
});

test('admin grant items creates grade-1 star records in free player slots', () => {
  const current = account();
  const result = adminGrantStarItems(current, { templateId: 6, count: 3 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.granted.length, 3);
  assert.deepEqual(result.granted.map((star) => star.pos), [1, 2, 3]);
  assert.ok(result.granted.every((star) => star.templateId === 6 && star.grade === 1 && star.gp === 0
    && star.bagType === 1 && star.name === 'Astral energy'));
  assert.equal(new Set(result.granted.map((star) => star.id)).size, 3);
  assert.ok(result.granted.every((star) => star.id > 12));
  assert.equal(current.gameState.starItems.length, 5);
});

test('admin grant items rejects unknown templates and a full star bag', () => {
  const current = account();
  assert.equal(adminGrantStarItems(current, { templateId: 999, count: 1 }, options).reason,
    'unknown-star-template');
  assert.equal(adminGrantStarItems(current, { templateId: 6, count: 0 }, options).reason,
    'invalid-star-quantity');
  const full = adminGrantStarItems(current, { templateId: 6, count: 12 }, options);
  assert.equal(full.ok, false);
  assert.equal(full.reason, 'star-bag-full');
  assert.equal(full.freePlayerSlots, 11);
  assert.equal(current.gameState.starItems.length, 2);
});

test('admin set grade raises one Cosmos and resets its progress', () => {
  const current = account();
  const result = adminSetStarGrade(current, { starId: 11, grade: 3 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.gradeBefore, 1);
  assert.equal(result.star.grade, 3);
  assert.equal(result.star.gp, 0);
  const raw = current.gameState.starItems.find((star) => star.id === 11);
  assert.deepEqual([raw.grade, raw.gp], [3, 0]);
  // The equipped star is untouched.
  assert.equal(current.gameState.starItems.find((star) => star.id === 12).grade, 2);
});

test('admin set grade rejects materials, unupgradeable stars and out-of-range grades', () => {
  const current = account();
  current.gameState.starItems.push(
    { id: 21, templateId: 6, userId: 7001, bagType: 1, pos: 1, grade: 1, gp: 0 },
    { id: 22, templateId: 1, userId: 7001, bagType: 1, pos: 2, grade: 1, gp: 0 },
  );
  assert.equal(adminSetStarGrade(current, { starId: 21, grade: 2 }, options).reason, 'star-material');
  assert.equal(adminSetStarGrade(current, { starId: 22, grade: 2 }, options).reason, 'star-material');
  assert.equal(adminSetStarGrade(current, { starId: 99, grade: 2 }, options).reason, 'star-not-found');
  assert.equal(adminSetStarGrade(current, { starId: 11, grade: 4 }, options).reason, 'invalid-star-grade');
  assert.equal(adminSetStarGrade(current, { starId: 11, grade: 0 }, options).reason, 'invalid-star-grade');
  assert.equal(current.gameState.starItems.find((star) => star.id === 11).grade, 1);
});

test('admin max all raises every real Cosmos and skips materials', () => {
  const current = account();
  current.gameState.starItems.push(
    { id: 21, templateId: 6, userId: 7001, bagType: 1, pos: 1, grade: 1, gp: 0 },
    { id: 22, templateId: 1, userId: 7001, bagType: 1, pos: 2, grade: 1, gp: 0 },
    { id: 23, templateId: 203, userId: 7001, bagType: 1, pos: 3, grade: 4, gp: 0 },
    { id: 24, templateId: 204, userId: 7001, bagType: 1, pos: 4, grade: 3, gp: 40 },
  );
  const result = adminMaxAllStars(current, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.maxed.map((star) => [star.id, star.gradeBefore, star.gradeAfter]),
    [[11, 1, 3], [12, 2, 3]]);
  assert.deepEqual(result.alreadyMax.map((star) => star.id), [23, 24]);
  assert.deepEqual(result.skipped.map((star) => [star.id, star.reason]),
    [[21, 'star-material'], [22, 'star-material']]);
  const raw = new Map(current.gameState.starItems.map((star) => [star.id, star]));
  assert.deepEqual([raw.get(11).grade, raw.get(11).gp], [3, 0]);
  assert.deepEqual([raw.get(12).grade, raw.get(12).gp], [3, 0]);
  // An already-maxed star with leftover progress is normalized to gp 0.
  assert.deepEqual([raw.get(24).grade, raw.get(24).gp], [3, 0]);
  assert.equal(raw.get(21).grade, 1);
});
