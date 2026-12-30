'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  arrangePlayerStars,
  composeStars,
  equippedStarDefaultSkills,
  moveStar,
  performBatchStarOperation,
  pickOrSellTemporaryStars,
  playerStarCapacity,
  starMoveSnapshot,
  sublimationSkillBonuses,
  thaneStarCapacity,
  toggleStarLock,
} = require('./star-system');

const templates = new Map([
  [1, { TemplateId: 1, MasterType: 100, Profile: 1, SellGold: 1200 }],
  [103, { TemplateId: 103, MasterType: 1, Profile: 3, SellGold: 6000, SellGp: 30 }],
  [104, { TemplateId: 104, MasterType: 1, Profile: 4, SellGp: 50 }],
  [105, { TemplateId: 105, MasterType: 1, Profile: 5, SellGp: 70 }],
  [109, { TemplateId: 109, MasterType: 2, Profile: 9, SellGp: 900 }],
  [205, { TemplateId: 205, MasterType: 2, Profile: 5, SellGp: 70 }],
  [206, { TemplateId: 206, MasterType: 2, Profile: 6, SellGp: 500 }],
  [202, { TemplateId: 202, MasterType: 2, Profile: 2, SellGp: 10 }],
  [204, { TemplateId: 204, MasterType: 2, Profile: 4, SellGp: 50 }],
  [303, { TemplateId: 303, MasterType: 3, Profile: 3, SellGp: 30 }],
  [203, { TemplateId: 203, MasterType: 2, Profile: 3, SellGp: 30 }],
  [4, { TemplateId: 4, MasterType: 100, Profile: 6, SellGp: 500 }],
]);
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
      starCount: 4,
      starItems: [
        { id: 11, templateId: 202, userId: 7001, bagType: 1, pos: 0, grade: 1, gp: 10 },
      ],
    },
  };
}

test('Star capacities follow the shipped client slot rules', () => {
  assert.equal(playerStarCapacity(0), 8);
  assert.equal(playerStarCapacity(12), 16);
  assert.equal(thaneStarCapacity(24), 0);
  assert.equal(thaneStarCapacity(25), 4);
  assert.equal(thaneStarCapacity(30), 5);
  assert.equal(thaneStarCapacity(60), 8);
});

test('batch quick sell consumes only selected unlocked base Stars and grants configured Gold', () => {
  const current = account();
  current.gameState.gold = 500;
  current.gameState.starItems.push(
    { id: 21, templateId: 1, userId: current.userId, bagType: 1, pos: 1, grade: 1, gp: 0 },
    { id: 22, templateId: 1, userId: current.userId, bagType: 1, pos: 2, grade: 1, gp: 0 },
  );
  const result = performBatchStarOperation(current, {
    way: 1,
    itemInfo: [{ pos: 1 }, { pos: 2 }],
  }, options);
  assert.equal(result.ok, true);
  assert.equal(result.goldAdded, 2400);
  assert.equal(current.gameState.gold, 2900);
  assert.deepEqual(result.move, [
    { changeType: 1, changePos: 1 }, { changeType: 1, changePos: 2 },
  ]);
  assert.deepEqual(current.gameState.starItems.map((star) => star.id), [11]);
});

test('batch composition uses only selected feed Stars and returns client move updates', () => {
  const current = account();
  current.gameState.starItems = [
    { id: 31, templateId: 104, userId: current.userId, bagType: 1, pos: 0, grade: 1, gp: 0 },
    { id: 32, templateId: 202, userId: current.userId, bagType: 0, pos: 1, grade: 1, gp: 0 },
    { id: 33, templateId: 204, userId: current.userId, bagType: 0, pos: 2, grade: 1, gp: 0, isLock: true },
  ];
  const result = performBatchStarOperation(current, {
    way: 2,
    mergePos: 0,
    beginType: 0,
    endType: 1,
    itemInfo: [{ pos: 1 }],
  }, options);
  assert.equal(result.ok, true);
  assert.equal(result.feedExp, 10);
  assert.deepEqual([result.target.grade, result.target.gp], [1, 10]);
  assert.deepEqual(result.move.map((entry) => [entry.changeType, entry.changePos,
    entry.star_Info && entry.star_Info.id]), [[0, 1, undefined], [1, 0, 31]]);
  assert.deepEqual(current.gameState.starItems.map((star) => star.id), [31, 33]);
});

test('batch sublimation consumes the release cost and updates the unequipped Star in place', () => {
  const current = account();
  current.gameState.gold = 150000;
  current.gameState.inventory = [
    { templateId: 2100036, bagType: 1, pos: 0, count: 10 },
    { templateId: 2100036, bagType: 1, pos: 1, count: 15 },
  ];
  current.gameState.starItems = [
    { id: 41, templateId: 205, userId: current.userId, bagType: 1, pos: 3, grade: 2, gp: 40 },
  ];
  const result = performBatchStarOperation(current, {
    way: 3,
    mergePos: 3,
    beginType: 1,
    endType: 0,
    itemInfo: [],
  }, {
    ...options,
    sublimationFor: (templateId) => Number(templateId) === 205
      ? { Material: 205, Product: 206, NeedGold: 100000, NeedItem: '2100036,20' }
      : null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.goldSpent, 100000);
  assert.equal(current.gameState.gold, 50000);
  assert.deepEqual([result.target.templateId, result.target.grade, result.target.gp], [206, 2, 40]);
  assert.deepEqual(current.gameState.inventory, [{ templateId: 2100036, bagType: 1, pos: 1, count: 5 }]);
});

test('Star snapshot uses the client move-update shape', () => {
  const current = account();
  assert.deepEqual(starMoveSnapshot(current), {
    move: [{
      changeType: 1,
      changePos: 0,
      star_Info: {
        id: 11,
        templateId: 202,
        userId: 7001,
        objectId: 0,
        pos: 0,
        exist: true,
        bagType: 1,
        grade: 1,
        gp: 10,
        isLock: false,
      },
    }],
  });
});

test('Star move equips and swaps stars atomically', () => {
  const current = account();
  const equipped = moveStar(current, {
    beginStarType: 1, beginPos: 0, endStarType: 2, endPos: 0, count: 1,
  }, options);
  assert.equal(equipped.ok, true);
  assert.equal(equipped.equippedChanged, true);
  assert.deepEqual(equipped.move.map((entry) => [entry.changeType, entry.changePos,
    entry.star_Info && entry.star_Info.bagType, entry.star_Info && entry.star_Info.pos]), [
    [1, 0, undefined, undefined], [2, 0, 2, 0],
  ]);

  current.gameState.starItems.push({
    id: 12, templateId: 303, userId: 7001, bagType: 1, pos: 1, grade: 1, gp: 0,
  });
  const swapped = moveStar(current, {
    beginStarType: 1, beginPos: 1, endStarType: 2, endPos: 0, count: 1,
  }, options);
  assert.equal(swapped.ok, true);
  assert.deepEqual(swapped.move.map((entry) => [entry.changeType, entry.changePos,
    entry.star_Info && entry.star_Info.id]), [
    [1, 1, undefined], [2, 0, undefined], [2, 0, 12], [1, 1, 11],
  ]);
  assert.deepEqual(current.gameState.starItems.map((star) => [star.id, star.bagType, star.pos]), [
    [12, 2, 0], [11, 1, 1],
  ]);
});

test('Star move rejects out-of-range slots and unsupported composition without mutation', () => {
  const current = account();
  const before = JSON.stringify(current.gameState.starItems);
  const locked = moveStar(current, {
    beginStarType: 1, beginPos: 0, endStarType: 2, endPos: 7, count: 1,
  }, options);
  assert.equal(locked.reason, 'star-slot-locked');
  const composed = moveStar(current, {
    beginStarType: 1, beginPos: 0, endStarType: 1, endPos: 1, count: 1, eat: true,
  }, options);
  assert.equal(composed.reason, 'star-composition-requires-release-rule');
  assert.equal(JSON.stringify(current.gameState.starItems), before);
});

test('Star equip rejects generic Profile 6 Stars and duplicate MasterTypes', () => {
  const generic = account();
  generic.gameState.starItems[0].templateId = 4;
  const genericBefore = JSON.stringify(generic.gameState.starItems);
  const genericResult = moveStar(generic, {
    beginStarType: 1, beginPos: 0, endStarType: 2, endPos: 0, count: 1,
  }, options);
  assert.equal(genericResult.reason, 'star-not-equipable');
  assert.equal(JSON.stringify(generic.gameState.starItems), genericBefore);

  const duplicate = account();
  duplicate.gameState.starItems.push({
    id: 12, templateId: 203, userId: 7001, bagType: 1, pos: 1, grade: 1, gp: 0,
  });
  assert.equal(moveStar(duplicate, {
    beginStarType: 1, beginPos: 0, endStarType: 2, endPos: 0, count: 1,
  }, options).ok, true);
  const beforeSecondEquip = JSON.stringify(duplicate.gameState.starItems);
  const duplicateResult = moveStar(duplicate, {
    beginStarType: 1, beginPos: 1, endStarType: 2, endPos: 1, count: 1,
  }, options);
  assert.equal(duplicateResult.reason, 'duplicate-star-master-type');
  assert.equal(JSON.stringify(duplicate.gameState.starItems), beforeSecondEquip);
});

test('Star lock toggles and persists on the selected bag item', () => {
  const current = account();
  const first = toggleStarLock(current, { starType: 1, pos: 0 }, options);
  assert.equal(first.ok, true);
  assert.equal(first.star.isLock, true);
  const second = toggleStarLock(current, { starType: 1, pos: 0 }, options);
  assert.equal(second.ok, true);
  assert.equal(second.star.isLock, false);
});

test('one-key composition follows release EXP thresholds and preserves ineligible temp Stars', () => {
  const current = account();
  current.gameState.starItems = [
    { id: 31, templateId: 303, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0 },
    { id: 32, templateId: 202, userId: 7001, bagType: 0, pos: 1, grade: 1, gp: 0 },
    { id: 33, templateId: 4, userId: 7001, bagType: 0, pos: 2, grade: 1, gp: 0 },
    { id: 34, templateId: 202, userId: 7001, bagType: 0, pos: 3, grade: 1, gp: 0, isLock: true },
    { id: 35, templateId: 1, userId: 7001, bagType: 0, pos: 4, grade: 1, gp: 0 },
  ];
  const result = composeStars(current, { bagType: 0, pos: 0 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.feedExp, 510);
  assert.deepEqual([result.target.grade, result.target.gp], [2, 440]);
  assert.deepEqual(result.consumed.map((star) => star.id), [32, 33]);
  assert.deepEqual(result.tempStarRand.map(({ dropSite, starInfo }) => [dropSite, starInfo.id]), [
    [0, 31], [3, 34], [4, 35],
  ]);
  assert.deepEqual(result.stars.map((star) => star.id), [31, 34, 35]);
});

test('player-bag composition consumes confirmed high-quality temp Stars and preserves excluded temp Stars', () => {
  const current = account();
  current.gameState.starItems = [
    { id: 41, templateId: 303, userId: 7001, bagType: 1, pos: 0, grade: 1, gp: 0 },
    { id: 42, templateId: 202, userId: 7001, bagType: 1, pos: 1, grade: 1, gp: 0 },
    { id: 43, templateId: 204, userId: 7001, bagType: 1, pos: 2, grade: 1, gp: 0, isLock: true },
    { id: 44, templateId: 105, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0 },
    { id: 45, templateId: 104, userId: 7001, bagType: 0, pos: 1, grade: 1, gp: 0 },
    { id: 46, templateId: 109, userId: 7001, bagType: 0, pos: 2, grade: 1, gp: 0 },
    { id: 47, templateId: 105, userId: 7001, bagType: 0, pos: 3, grade: 1, gp: 0, isLock: true },
  ];
  const result = composeStars(current, { bagType: 1, pos: 0 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.feedExp, 10);
  assert.deepEqual([result.target.grade, result.target.gp], [1, 10]);
  assert.deepEqual(result.consumed.map((star) => star.id), [42, 44]);
  assert.deepEqual(result.playerMove.map((entry) => [entry.changePos, entry.star_Info && entry.star_Info.id]), [
    [0, undefined], [1, undefined], [0, 41],
  ]);
  assert.deepEqual(result.tempStarRand.map(({ dropSite, starInfo }) => [dropSite, starInfo.id]), [
    [1, 45], [2, 46], [3, 47],
  ]);
  assert.deepEqual(result.stars.map((star) => star.id), [45, 46, 47, 41, 43]);
});

test('one-key composition accepts a selected target and rejects stale positions without mutation', () => {
  const current = account();
  current.gameState.starItems = [
    { id: 51, templateId: 202, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0 },
    { id: 52, templateId: 303, userId: 7001, bagType: 0, pos: 1, grade: 1, gp: 0 },
  ];
  const composition = composeStars(current, { bagType: 0, pos: 0 }, options);
  assert.equal(composition.ok, true,
    'the selected target may be upgraded using a higher-profile eligible feed Star');
  assert.equal(composition.target.id, 51);
  const beforeInvalid = JSON.stringify(current.gameState);
  assert.equal(composeStars(current, { bagType: 0, pos: 9 }, options).reason, 'star-not-found');
  assert.equal(JSON.stringify(current.gameState), beforeInvalid);
});

test('Star bag arrange compacts player stars in their existing order', () => {
  const current = account();
  current.gameState.starItems.push({
    id: 13, templateId: 303, userId: 7001, bagType: 1, pos: 5, grade: 1, gp: 0,
  });
  const result = arrangePlayerStars(current, options);
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.stars.filter((star) => star.bagType === 1)
    .map((star) => [star.id, star.pos]), [[11, 0], [13, 1]]);
  assert.deepEqual(result.move.slice(0, 2).map((entry) => [entry.changeType, entry.changePos,
    Object.hasOwn(entry, 'star_Info')]), [[1, 0, false], [1, 5, false]]);
  assert.deepEqual(result.move.slice(2).map((entry) => [entry.star_Info.id, entry.changePos]), [
    [11, 0], [13, 1],
  ]);
});

test('Star bag arrange leaves equipped Stars unchanged and is idempotent', () => {
  const current = account();
  current.gameState.starItems[0].bagType = 2;
  current.gameState.starItems[0].pos = 0;
  current.gameState.starItems.push({
    id: 13, templateId: 303, userId: 7001, bagType: 1, pos: 0, grade: 1, gp: 0,
  });
  const first = arrangePlayerStars(current, options);
  assert.equal(first.ok, true);
  assert.equal(first.changed, false);
  assert.deepEqual(first.stars.map((star) => [star.id, star.bagType, star.pos]), [
    [13, 1, 0], [11, 2, 0],
  ]);
});

test('quick Star pickup moves only eligible temporary Stars into free player slots', () => {
  const current = account();
  current.gameState.starItems.push(
    { id: 21, templateId: 1, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0 },
    { id: 22, templateId: 202, userId: 7001, bagType: 0, pos: 1, grade: 1, gp: 0 },
    { id: 23, templateId: 303, userId: 7001, bagType: 0, pos: 2, grade: 2, gp: 10 },
  );
  const result = pickOrSellTemporaryStars(current, { dropsite: -2, way: 0 }, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.picked.map(({ star, dropSite }) => [star.id, dropSite, star.pos]), [
    [22, 1, 1], [23, 2, 2],
  ]);
  assert.deepEqual(result.stars.filter((star) => star.bagType === 0).map((star) => star.id), [21]);
  assert.deepEqual(result.stars.filter((star) => star.bagType === 1).map((star) => [star.id, star.pos]), [
    [11, 0], [22, 1], [23, 2],
  ]);
});

test('quick Star sale follows the selected profile threshold and release SellGold', () => {
  const current = account();
  current.gameState.gold = 2500;
  current.gameState.starItems.push(
    { id: 21, templateId: 1, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0 },
    { id: 22, templateId: 202, userId: 7001, bagType: 0, pos: 1, grade: 2, gp: 0 },
    { id: 23, templateId: 103, userId: 7001, bagType: 0, pos: 2, grade: 1, gp: 0 },
    { id: 24, templateId: 202, userId: 7001, bagType: 0, pos: 3, grade: 1, gp: 5 },
    { id: 25, templateId: 202, userId: 7001, bagType: 0, pos: 4, grade: 1, gp: 0, isLock: true },
  );
  const result = pickOrSellTemporaryStars(current, { dropsite: -1, way: 3 }, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.sold.map(({ star, dropSite }) => [star.id, dropSite]), [[21, 0], [23, 2]]);
  assert.equal(result.goldAdded, 7200);
  assert.equal(current.gameState.gold, 9700);
  assert.deepEqual(result.stars.filter((star) => star.bagType === 0).map((star) => star.id), [22, 24, 25]);
});

test('selected Star pickup and sale reject locked, composed, missing, and capacity-invalid actions safely', () => {
  const current = account();
  current.gameState.starItems.push(
    { id: 21, templateId: 202, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0, isLock: true },
    { id: 22, templateId: 202, userId: 7001, bagType: 0, pos: 1, grade: 2, gp: 0 },
  );
  const before = JSON.stringify(current.gameState);
  assert.equal(pickOrSellTemporaryStars(current, { dropsite: 0, way: 1 }, options).reason, 'star-locked');
  assert.equal(pickOrSellTemporaryStars(current, { dropsite: 1, way: 2 }, options).reason, 'star-not-sellable');
  assert.equal(pickOrSellTemporaryStars(current, { dropsite: 8, way: 1 }, options).reason,
    'temporary-star-not-found');
  assert.equal(JSON.stringify(current.gameState), before);

  const full = account();
  full.gameState.starItems = Array.from({ length: 12 }, (_, index) => ({
    id: 100 + index, templateId: 202, userId: 7001, bagType: 1, pos: index, grade: 1, gp: 0,
  }));
  full.gameState.starItems.push({
    id: 200, templateId: 202, userId: 7001, bagType: 0, pos: 0, grade: 1, gp: 0,
  });
  const fullBefore = JSON.stringify(full.gameState.starItems);
  assert.equal(pickOrSellTemporaryStars(full, { dropsite: 0, way: 1 }, options).reason, 'star-bag-full');
  assert.equal(JSON.stringify(full.gameState.starItems), fullBefore);
});

// ── Cosmos fixes (Dec 29): sublimation cliff, DefaultSkill battle effects,
// sublimation move update ──────────────────────────────────────────────────

// Property rows modeled on the shipped t_s_skillpropertytemplate: levels
// 1-10 flat (AddType 1), levels 11-20 percent-only (AddType 0).
function sublimationPropertyRows() {
  const rows = new Map();
  const add = (skillId, addType, stats) => rows.set(skillId,
    [{ TemplateId: skillId, AddType: addType, ...stats }]);
  // Crueldade family (ATQ): 54/level flat, then +1% PV per level from 11.
  // The real percent progression for levels 11-20 is 1,1,1,2,2,3,3,4,4,5.
  const percentAt = (level) => Math.floor((level - 9) / 2);
  for (let level = 1; level <= 10; level += 1) {
    add(40100100 + level, 1, { Attack: 54 * level, MagicAttack: 54 * level });
  }
  for (let level = 11; level <= 20; level += 1) {
    add(40100100 + level, 0, { Live: percentAt(level) });
  }
  // PV family (Live): 500/level flat, then +1% DEF/MDEF per level from 11.
  for (let level = 1; level <= 10; level += 1) {
    add(40300100 + level, 1, { Live: 500 * level });
  }
  for (let level = 11; level <= 20; level += 1) {
    add(40300100 + level, 0, { Defence: percentAt(level), MagicDefence: percentAt(level) });
  }
  // DEF family: 54/level flat, then +1% ATQ/MAG per level from 11.
  for (let level = 1; level <= 10; level += 1) {
    add(40500100 + level, 1, { Defence: 54 * level, MagicDefence: 54 * level });
  }
  for (let level = 11; level <= 20; level += 1) {
    add(40500100 + level, 0, { Attack: percentAt(level), MagicAttack: percentAt(level) });
  }
  return rows;
}

function sublimationTemplate(family) {
  return {
    TemplateId: 9000 + family,
    SublimationSkill: Array.from({ length: 20 }, (_, index) => family * 100000 + 101 + index),
  };
}

test('sublimation skill keeps its flat bonus at grades 1-10 (ATQ family)', () => {
  const rows = sublimationPropertyRows();
  const template = sublimationTemplate(401);
  assert.deepEqual(sublimationSkillBonuses(template, 1, rows), {
    flatStats: { Attack: 54, MagicAttack: 54 }, percentStats: {},
  });
  assert.deepEqual(sublimationSkillBonuses(template, 10, rows), {
    flatStats: { Attack: 540, MagicAttack: 540 }, percentStats: {},
  });
});

test('sublimation skill does not lose its flat bonus at grades 11-20', () => {
  const rows = sublimationPropertyRows();
  const template = sublimationTemplate(401);
  // The skill descriptions promise the cumulative total: grade 11 "ATQ
  // +594 e +1% PV", grade 20 "ATQ +1080 e +5% PV". Before the fix the flat
  // part vanished entirely at grade 11 (540 -> 0).
  assert.deepEqual(sublimationSkillBonuses(template, 11, rows), {
    flatStats: { Attack: 594, MagicAttack: 594 }, percentStats: { Live: 1 },
  });
  assert.deepEqual(sublimationSkillBonuses(template, 15, rows), {
    flatStats: { Attack: 810, MagicAttack: 810 }, percentStats: { Live: 3 },
  });
  assert.deepEqual(sublimationSkillBonuses(template, 20, rows), {
    flatStats: { Attack: 1080, MagicAttack: 1080 }, percentStats: { Live: 5 },
  });
});

test('sublimation skill flat restoration covers the PV and DEF families', () => {
  const rows = sublimationPropertyRows();
  assert.deepEqual(sublimationSkillBonuses(sublimationTemplate(403), 11, rows), {
    flatStats: { Live: 5500 }, percentStats: { Defence: 1, MagicDefence: 1 },
  });
  assert.deepEqual(sublimationSkillBonuses(sublimationTemplate(403), 20, rows), {
    flatStats: { Live: 10000 }, percentStats: { Defence: 5, MagicDefence: 5 },
  });
  assert.deepEqual(sublimationSkillBonuses(sublimationTemplate(405), 20, rows), {
    flatStats: { Defence: 1080, MagicDefence: 1080 },
    percentStats: { Attack: 5, MagicAttack: 5 },
  });
  assert.deepEqual(sublimationSkillBonuses(sublimationTemplate(401), 0, rows), {
    flatStats: {}, percentStats: {},
  });
});

test('sublimation skill does not double the flat bonus when the grade row already carries it', () => {
  // The real data (official 4.2, all 10 sublimation families): grades
  // 11-20 carry BOTH the correctly-scaled flat value (grade 11: 594 =
  // 540 x 11/10; grade 20: 1080 = 540 x 20/10) and the percent row. The
  // 5bce35e restoration assumed 11-20 were percent-only, so at grade 20
  // it added the level-10 flat scaled by 2 on top of the row's own flat
  // (ATQ 2160 instead of the panel's 1080, PV 20000 instead of 10000).
  // The restoration must only fire when the current grade's rows have no
  // flat row at all (the fixture above models that shape).
  const rows = new Map();
  const add = (skillId, addType, stats) => {
    rows.set(skillId, [{ TemplateId: skillId, AddType: addType, ...stats }]);
  };
  // ATQ family, real-data shape: flat 54/level at 1-10, flat scaled +
  // percent at 11-20 (two rows under the same skill id).
  for (let level = 1; level <= 10; level += 1) {
    add(40100100 + level, 1, { Attack: 54 * level, MagicAttack: 54 * level });
  }
  for (let level = 11; level <= 20; level += 1) {
    rows.set(40100100 + level, [
      { TemplateId: 40100100 + level, AddType: 1, Attack: 54 * level, MagicAttack: 54 * level },
      { TemplateId: 40100100 + level, AddType: 0, Live: Math.floor((level - 9) / 2) },
    ]);
  }
  const template = sublimationTemplate(401);
  assert.deepEqual(sublimationSkillBonuses(template, 11, rows), {
    flatStats: { Attack: 594, MagicAttack: 594 }, percentStats: { Live: 1 },
  });
  assert.deepEqual(sublimationSkillBonuses(template, 20, rows), {
    flatStats: { Attack: 1080, MagicAttack: 1080 }, percentStats: { Live: 5 },
  });
});

test('equipped Cosmos DefaultSkills are listed with grade-capped levels', () => {
  const starTemplates = new Map([
    [1001, { TemplateId: 1001, MasterType: 101, Profile: 6, DefaultSkill: 80701, DefaultSkillLimit: 10 }],
    [1002, { TemplateId: 1002, MasterType: 9, Profile: 6, DefaultSkill: 80501, DefaultSkillLimit: 10 }],
    [1003, { TemplateId: 1003, MasterType: 10, Profile: 6, DefaultSkill: 80601, DefaultSkillLimit: 10 }],
    [1004, { TemplateId: 1004, MasterType: 13, Profile: 6, DefaultSkill: 81201, DefaultSkillLimit: 10 }],
    [1005, { TemplateId: 1005, MasterType: 12, Profile: 6, DefaultSkill: 81001, DefaultSkillLimit: 10 }],
    [1006, { TemplateId: 1006, MasterType: 100, Profile: 6, DefaultSkill: 80000, DefaultSkillLimit: 10 }],
    [1007, { TemplateId: 1007, MasterType: 8, Profile: 6, DefaultSkill: 0, DefaultSkillLimit: 10 }],
  ]);
  const bufferRows = new Map([
    [80701, { AttackType: 16, AttackValue: 1 }],
    [80501, { AttackType: 32, ValuePercent: 3 }],
    [80601, { AttackType: 33, ValuePercent: 1, Random: 10, BufferCd: 5 }],
    [81201, { AttackType: 33, ValuePercent: 1, Random: 15, BufferCd: 3 }],
    [81001, { AttackType: 31, AttackValue: -4, Random: 10, ValidCount: 2 }],
    [80000, { AttackType: 80000 }],
  ]);
  const current = account();
  current.gameState.starItems = [
    { id: 1, templateId: 1001, userId: 7001, bagType: 2, pos: 0, grade: 3, gp: 0 },
    { id: 2, templateId: 1002, userId: 7001, bagType: 2, pos: 1, grade: 15, gp: 0 },
    { id: 3, templateId: 1003, userId: 7001, bagType: 2, pos: 2, grade: 10, gp: 0 },
    { id: 4, templateId: 1004, userId: 7001, bagType: 2, pos: 3, grade: 10, gp: 0 },
    { id: 5, templateId: 1005, userId: 7001, bagType: 2, pos: 4, grade: 10, gp: 0 },
    // Energine (EXP on consume, not combat) and the skill-less star are out.
    { id: 6, templateId: 1006, userId: 7001, bagType: 2, pos: 5, grade: 10, gp: 0 },
    { id: 7, templateId: 1007, userId: 7001, bagType: 2, pos: 6, grade: 10, gp: 0 },
    // Unequipped stars never fight, even with a combat DefaultSkill.
    { id: 8, templateId: 1001, userId: 7001, bagType: 1, pos: 0, grade: 10, gp: 0 },
  ];
  assert.deepEqual(equippedStarDefaultSkills(current, {
    templateFor: (id) => starTemplates.get(Number(id)),
    skillBufferRowsById: bufferRows,
  }), [
    { skillId: 80701, level: 3, trigger: null },
    { skillId: 80501, level: 10, trigger: null },
    { skillId: 80601, level: 10, trigger: 'afterAttack' },
    { skillId: 81201, level: 10, trigger: 'onBlock' },
    { skillId: 81001, level: 10, trigger: 'onAttacked' },
  ]);
});

test('batch sublimation returns the updated Star as a move so the client re-renders the slot', () => {
  const current = account();
  current.gameState.gold = 150000;
  current.gameState.inventory = [
    { templateId: 2100036, bagType: 1, pos: 0, count: 25 },
  ];
  current.gameState.starItems = [
    { id: 41, templateId: 205, userId: current.userId, bagType: 1, pos: 3, grade: 2, gp: 40 },
  ];
  const result = performBatchStarOperation(current, {
    way: 3,
    mergePos: 3,
    beginType: 1,
    endType: 0,
    itemInfo: [],
  }, {
    ...options,
    sublimationFor: (templateId) => Number(templateId) === 205
      ? { Material: 205, Product: 206, NeedGold: 100000, NeedItem: '2100036,20' }
      : null,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.move, [
    { changeType: 1, changePos: 3, star_Info: result.target },
  ]);
  assert.equal(result.target.templateId, 206);
});
