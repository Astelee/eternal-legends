'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  arrangePlayerStars,
  composeStars,
  moveStar,
  performBatchStarOperation,
  pickOrSellTemporaryStars,
  playerStarCapacity,
  starMoveSnapshot,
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
