'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  movePlayerBagItem,
  moveBatchPlayerBagItems,
  arrangeInventoryItems,
  usePlayerBagItem,
  sellPlayerBagItem,
  sellPlayerBagItems,
  buildBagUpdate,
} = require('./inventory');

globalThis.window = globalThis;
require('../libs/min/release/protobuf-library-022e3876bb.min.js');
require('../libs/min/release/protobuf-bundles-85ef1dfc9b.min.js');
const itemProto = globalThis.com.road.yishi.proto.item;

test('bag moves can swap, merge, and split stacks in the player bag', () => {
  const moved = movePlayerBagItem([
    { templateId: 1, count: 2, pos: 0 },
    { templateId: 2, count: 1, pos: 1 },
  ], { beginBagType: 1, endBagType: 1, beginPos: 0, endPos: 1 });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.inventory.map(({ templateId, pos }) => [templateId, pos]), [[1, 1], [2, 0]]);

  const merged = movePlayerBagItem([
    { templateId: 3, count: 4, pos: 0 },
    { templateId: 3, count: 2, pos: 1 },
  ], { beginBagType: 1, endBagType: 1, beginPos: 0, endPos: 1, count: 2 }, () => 5);
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.inventory.map((item) => item.count), [2, 4]);
});

test('single moves transfer items between the player bag and personal storage', () => {
  const original = [{ id: 5, templateId: 30, count: 4, pos: 2, bagType: 1, objectId: 0 }];
  const stored = movePlayerBagItem(original, {
    beginBagType: 1, beginObjId: 0, beginPos: 2,
    endBagType: 7, endObjId: 0, endPos: 11, count: 4,
  }, undefined, { playerBagCapacity: 100, storageCapacity: 200 });
  assert.equal(stored.ok, true);
  assert.deepEqual(stored.inventory, [{
    id: 5, templateId: 30, count: 4, pos: 11, bagType: 7, objectId: 0,
  }]);
  const storedUpdate = buildBagUpdate(stored.inventory, buildBagUpdate(original).snapshot);
  assert.equal(storedUpdate.snapshot[0].key, '11_0_7');
  assert.deepEqual(storedUpdate.payload.moved.map((entry) => entry.item
    ? [entry.item.bagType, entry.item.pos]
    : [entry.changeType, entry.changePos]), [[1, 2], [7, 11]]);

  const retrieved = movePlayerBagItem(stored.inventory, {
    beginBagType: 7, beginObjId: 0, beginPos: 11,
    endBagType: 1, endObjId: 0, endPos: 9, count: 4,
  }, undefined, { playerBagCapacity: 100, storageCapacity: 200 });
  assert.equal(retrieved.ok, true);
  assert.deepEqual(retrieved.inventory, [{
    id: 5, templateId: 30, count: 4, pos: 9, bagType: 1, objectId: 0,
  }]);

  const outOfRange = movePlayerBagItem(original, {
    beginBagType: 1, beginPos: 2, endBagType: 7, endPos: 200, count: 4,
  }, undefined, { storageCapacity: 200 });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.reason, 'destination-out-of-range');
});

test('batch storage moves merge compatible stacks and persist only complete batches', () => {
  const inventory = [
    { id: 1, templateId: 40, count: 4, pos: 0, bagType: 1, objectId: 0, bind: false },
    { id: 2, templateId: 40, count: 3, pos: 1, bagType: 1, objectId: 0, bind: false },
    { id: 3, templateId: 40, count: 8, pos: 4, bagType: 7, objectId: 0, bind: false },
  ];
  const moved = moveBatchPlayerBagItems(inventory, {
    beginBagType: 1,
    endBagType: 7,
    moveItemInfos: [{ pos: 0, count: 4 }, { pos: 1, count: 3 }],
  }, () => 10, { playerBagCapacity: 100, storageCapacity: 200 });
  assert.equal(moved.ok, true);
  assert.equal(moved.movedCount, 7);
  assert.equal(moved.movedItems, 2);
  assert.deepEqual(moved.inventory
    .filter((item) => item.bagType === 7)
    .map(({ pos, count }) => [pos, count]), [[4, 10], [0, 5]]);
  assert.equal(moved.inventory.some((item) => item.bagType === 1), false);

  const retrieved = moveBatchPlayerBagItems(moved.inventory, {
    beginBagType: 7,
    endBagType: 1,
    moveItemInfos: [{ pos: 4, count: 10 }, { pos: 0, count: 5 }],
  }, () => 10, { playerBagCapacity: 100, storageCapacity: 200 });
  assert.equal(retrieved.ok, true);
  assert.deepEqual(retrieved.inventory
    .filter((item) => item.bagType === 1)
    .map(({ pos, count }) => [pos, count]), [[0, 10], [1, 5]]);
  assert.equal(retrieved.inventory.some((item) => item.bagType === 7), false);

  const fullStorage = [
    { id: 10, templateId: 50, count: 1, pos: 0, bagType: 1, objectId: 0 },
    { id: 11, templateId: 51, count: 1, pos: 0, bagType: 7, objectId: 0 },
  ];
  const rejected = moveBatchPlayerBagItems(fullStorage, {
    beginBagType: 1,
    endBagType: 7,
    moveItemInfos: [{ pos: 0, count: 1 }],
  }, () => 99, { playerBagCapacity: 100, storageCapacity: 1 });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'destination-full');
  assert.deepEqual(rejected.inventory, fullStorage);
});

test('stamina items consume only the requested count and respect the cap', () => {
  const template = { TemplateId: 2030501, MasterType: 2, SonType: 203, Property1: 5, Property2: 10 };
  const used = usePlayerBagItem([{ templateId: 2030501, count: 3, pos: 4 }], {
    bagType: 1, pos: 4, count: 2,
  }, template, { stamina: 175, maxStamina: 200 });
  assert.equal(used.ok, true);
  assert.equal(used.stamina, 195);
  assert.equal(used.staminaAdded, 20);
  assert.equal(used.inventory[0].count, 1);

  const overCap = usePlayerBagItem([{ templateId: 2030501, count: 3, pos: 4 }], {
    bagType: 1, pos: 4, count: 3,
  }, template, { stamina: 175, maxStamina: 200 });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.reason, 'stamina-limit');
  assert.equal(overCap.maxUsableCount, 2);
  assert.equal(overCap.staminaLimit, 200);
  assert.equal(overCap.inventory[0].count, 3);

  const full = usePlayerBagItem([{ templateId: 2030501, count: 1, pos: 0 }], {
    bagType: 1, pos: 0, count: 1,
  }, template, { stamina: 200, maxStamina: 200 });
  assert.equal(full.ok, false);
  assert.equal(full.reason, 'stamina-limit');
  assert.equal(full.maxUsableCount, 0);
  assert.equal(full.inventory[0].count, 1);
});

test('unsupported item uses and missing items do not consume inventory', () => {
  const inventory = [{ templateId: 1011002, count: 1, pos: 0 }];
  const unsupported = usePlayerBagItem(inventory, { bagType: 1, pos: 0, count: 1 }, {
    TemplateId: 1011002, MasterType: 1, SonType: 101,
  });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.reason, 'unsupported-item-effect');
  assert.equal(unsupported.inventory[0].count, 1);

  const missing = sellPlayerBagItem(inventory, { beginPos: 9 }, () => 5);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'item-not-found');
});

test('unimplemented guild contribution effects do not get treated as stamina or consumed', () => {
  const inventory = [{ templateId: 2030801, count: 2, pos: 0 }];
  const unsupported = usePlayerBagItem(inventory, { bagType: 1, pos: 0, count: 1 }, {
    TemplateId: 2030801, MasterType: 2, SonType: 203, Property1: 8, Property2: 500,
  }, { stamina: 100, maxStamina: 200 });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.reason, 'unsupported-item-effect');
  assert.equal(unsupported.inventory[0].count, 2);
});

test('selling validates template value and returns exact partial-stack rewards', () => {
  const inventory = [{ templateId: 1011002, count: 3, pos: 0 }];
  const sold = sellPlayerBagItem(inventory, { beginPos: 0, count: 2 }, (id) => id === 1011002 ? 150 : 0);
  assert.equal(sold.ok, true);
  assert.equal(sold.goldAdded, 300);
  assert.equal(sold.inventory[0].count, 1);
  assert.deepEqual(sold.sold, { templateId: 1011002, count: 2 });

  const noValue = sellPlayerBagItem(inventory, { beginPos: 0 }, () => 0);
  assert.equal(noValue.ok, true);
  assert.equal(noValue.goldAdded, 3, 'items with no configured sell value default to 1 Gold each');
  assert.equal(noValue.inventory.length, 0);
});

test('single and batch selling never treat Blacksmith staging slot zero as a player bag slot', () => {
  const inventory = [
    { templateId: 1011002, count: 4, pos: 0, bagType: 0, objectId: 0 },
    { templateId: 1011003, count: 2, pos: 0, bagType: 1, objectId: 0 },
  ];
  const price = (templateId) => (templateId === 1011002 ? 500 : 20);

  const single = sellPlayerBagItem(inventory, { beginPos: 0, count: 1 }, price);
  assert.equal(single.ok, true);
  assert.deepEqual(single.sold, { templateId: 1011003, count: 1 });
  assert.equal(single.goldAdded, 20);
  assert.equal(single.inventory.find((item) => item.bagType === 0).count, 4);

  const batch = sellPlayerBagItems(inventory, {
    selledItemInfos: [{ pos: 0, count: 1 }],
  }, price);
  assert.equal(batch.ok, true);
  assert.equal(batch.sold[0].templateId, 1011003);
  assert.equal(batch.goldAdded, 20);
  assert.equal(batch.inventory.find((item) => item.bagType === 0).count, 4);
});

test('batch selling validates every selected player-bag stack atomically', () => {
  const inventory = [
    { templateId: 1011002, count: 3, pos: 0, bagType: 1 },
    { templateId: 1011003, count: 2, pos: 1, bagType: 1 },
    { templateId: 1011002, count: 1, pos: 0, bagType: 7 },
  ];
  const price = (templateId) => (templateId === 1011002 ? 150 : 20);
  const sold = sellPlayerBagItems(inventory, {
    selledItemInfos: [{ pos: 0, count: 2 }, { pos: 1, count: 1 }],
  }, price, 500);
  assert.equal(sold.ok, true);
  assert.equal(sold.goldAdded, 320);
  assert.deepEqual(sold.sold, [
    { pos: 0, bagType: 1, templateId: 1011002, count: 2, unitPrice: 150 },
    { pos: 1, bagType: 1, templateId: 1011003, count: 1, unitPrice: 20 },
  ]);
  assert.deepEqual(sold.inventory.map(({ templateId, count, pos, bagType }) => [
    templateId, count, pos, bagType,
  ]), [
    [1011002, 1, 0, 1],
    [1011003, 1, 1, 1],
    [1011002, 1, 0, 7],
  ]);

  const rejected = sellPlayerBagItems(inventory, {
    selledItemInfos: [{ pos: 0, count: 1 }, { pos: 99, count: 1 }],
  }, price, 500);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'item-not-found');
  assert.deepEqual(rejected.inventory.map(({ count }) => count), [3, 2, 1],
    'a later invalid selection cannot partially sell earlier stacks');

  const samePositionSelectsPlayerStack = sellPlayerBagItems(inventory, {
    selledItemInfos: [{ pos: 0, count: 1 }],
  }, price, 500);
  assert.equal(samePositionSelectsPlayerStack.ok, true);
  assert.equal(samePositionSelectsPlayerStack.sold[0].bagType, 1,
    'selection resolves the player bag slot rather than the same storage position');
  assert.equal(samePositionSelectsPlayerStack.inventory.find((item) => item.bagType === 7).count, 1,
    'storage contents are never sold by the player-bag sale request');
});

test('bag updates tell the client when a moved or consumed item leaves its old slot', () => {
  const initial = buildBagUpdate([
    { templateId: 11, count: 1, pos: 2, objectId: 101 },
    { templateId: 12, count: 3, pos: 5, objectId: 102 },
  ]);
  assert.equal(initial.payload.moved.length, 2);

  const afterMove = buildBagUpdate([
    { templateId: 11, count: 1, pos: 7, objectId: 101 },
    { templateId: 12, count: 3, pos: 5, objectId: 102 },
  ], initial.snapshot);
  assert.deepEqual(afterMove.payload.moved[0], {
    changeType: 1, changeObjId: 101, changePos: 2,
  });
  assert.deepEqual(
    Object.fromEntries(['id', 'templateId', 'pos', 'exist', 'objectId', 'bagType', 'bind', 'used',
      'validDate', 'beginDate', 'count', 'isNew'].map((key) => [key, afterMove.payload.moved[1].item[key]])),
    {
      id: 11, templateId: 11, pos: 7, exist: true, objectId: 101, bagType: 1,
      bind: false, used: false, validDate: 0, beginDate: '', count: 1, isNew: false,
    },
  );

  const afterConsume = buildBagUpdate([
    { templateId: 12, count: 3, pos: 5, objectId: 102 },
  ], afterMove.snapshot);
  assert.deepEqual(afterConsume.payload.moved[0], {
    changeType: 1, changeObjId: 101, changePos: 7,
  });
});

test('Rune Gem bag and equipped Rune Gem bag entries are included in live bag updates', () => {
  const update = buildBagUpdate([
    { id: 21, templateId: 4111006, count: 1, pos: 4, bagType: 25, objectId: 0, strengthenGrade: 2, gp: 7 },
    { id: 22, templateId: 4122006, count: 1, pos: 0, bagType: 26, objectId: 0, strengthenGrade: 1 },
  ]);
  assert.deepEqual(update.payload.moved.map((entry) => [entry.changeType, entry.changePos]), [[25, 4], [26, 0]]);
  assert.equal(update.payload.moved[0].item.strengthenGrade, 2);
  assert.equal(update.payload.moved[0].item.gp, 7);

  const removed = buildBagUpdate([], update.snapshot);
  assert.deepEqual(removed.payload.moved, [
    { changeType: 25, changeObjId: 0, changePos: 4 },
    { changeType: 26, changeObjId: 0, changePos: 0 },
  ]);
});

test('Blacksmith staging bag type 0 moves items and preserves forge properties in bag updates', () => {
  const moved = movePlayerBagItem([
    { id: 70, templateId: 1011103, count: 1, pos: 3, bagType: 1, objectId: 0, strengthenGrade: 2 },
  ], {
    beginBagType: 1, beginObjId: 0, beginPos: 3,
    endBagType: 0, endObjId: 0, endPos: 0, count: 1,
  }, undefined, { blacksmithCapacity: 16 });
  assert.equal(moved.ok, true);
  assert.equal(moved.inventory[0].bagType, 0);
  const update = buildBagUpdate(moved.inventory, [], {
    templateFor: (id) => id === 1011103 ? { MasterType: 1, Attack: 126, Property1: 2 } : null,
  });
  assert.equal(update.snapshot[0].key, '0_0_0');
  assert.equal(update.payload.moved[0].changeType, 0);
  assert.equal(update.payload.moved[0].item.strengthenGrade, 2);
  assert.equal(update.payload.moved[0].item.attack, 126);
  assert.equal(update.payload.moved[0].item.join_1, -1);
  assert.equal(update.payload.moved[0].item.join_2, -1);
  assert.equal(update.payload.moved[0].item.join_3, 0);
  assert.equal(update.payload.moved[0].item.join_4, 0);

  const returned = movePlayerBagItem(moved.inventory, {
    beginBagType: 0, beginObjId: 0, beginPos: 0,
    endBagType: 1, endObjId: 0, endPos: 8, count: 1,
  });
  assert.equal(returned.ok, true);
  assert.equal(returned.inventory[0].bagType, 1);
});

test('a temporary staging slot return clears and returns the whole stack in one click', () => {
  const staged = [{ id: 23, templateId: 208005, count: 25, pos: 0, bagType: 0, objectId: 0 }];
  const returned = movePlayerBagItem(staged, {
    beginBagType: 0, beginObjId: 0, beginPos: 0,
    endBagType: 1, endObjId: 0, endPos: 0, count: 1,
  });
  assert.equal(returned.ok, true);
  assert.deepEqual(returned.inventory.map(({ bagType, pos, count }) => [bagType, pos, count]), [[1, 0, 25]]);

  const occupiedSlotReturn = movePlayerBagItem([
    { id: 31, templateId: 208005, count: 25, pos: 0, bagType: 0, objectId: 0 },
    { id: 32, templateId: 2040101, count: 1, pos: 0, bagType: 1, objectId: 0 },
  ], {
    beginBagType: 0, beginObjId: 0, beginPos: 0,
    endBagType: 1, endObjId: 0, endPos: 0, count: 1,
  });
  assert.equal(occupiedSlotReturn.ok, true);
  assert.equal(occupiedSlotReturn.inventory.some((item) => Number(item.bagType) === 0), false);
  assert.deepEqual(occupiedSlotReturn.inventory
    .filter((item) => Number(item.templateId) === 208005)
    .map(({ bagType, pos, count }) => [bagType, pos, count]), [[1, 1, 25]]);
});

test('batch moves can stage several Blacksmith materials and return them without mixing hidden slots into the player bag', () => {
  const staged = moveBatchPlayerBagItems([
    { id: 1, templateId: 208004, count: 6, pos: 4, bagType: 1, objectId: 0 },
    { id: 2, templateId: 2040101, count: 2, pos: 9, bagType: 1, objectId: 0 },
  ], {
    beginBagType: 1,
    endBagType: 0,
    moveItemInfos: [{ pos: 4, count: 6 }, { pos: 9, count: 2 }],
  }, () => 999, { playerBagCapacity: 100, blacksmithCapacity: 16 });
  assert.equal(staged.ok, true);
  assert.deepEqual(staged.inventory.filter((item) => item.bagType === 0)
    .map(({ templateId, count, pos }) => [templateId, count, pos]), [[208004, 6, 0], [2040101, 2, 1]]);

  const returned = moveBatchPlayerBagItems(staged.inventory, {
    beginBagType: 0,
    endBagType: 1,
    moveItemInfos: [{ pos: 0, count: 6 }, { pos: 1, count: 2 }],
  }, () => 999, { playerBagCapacity: 100, blacksmithCapacity: 16 });
  assert.equal(returned.ok, true);
  assert.equal(returned.inventory.some((item) => item.bagType === 0), false);
  assert.deepEqual(returned.inventory.filter((item) => item.bagType === 1)
    .map(({ templateId, count }) => [templateId, count]), [[208004, 6], [2040101, 2]]);
});

test('only equipped gear can be staged for Blacksmith enchant and closing the forge re-equips it', () => {
  const template = { MasterType: 1, SonType: 101, Job: [1], NeedGrades: 1 };
  const options = { heroId: 77, job: 1, grade: 10, templateFor: () => template };
  const equipped = [{ id: 8, templateId: 1011002, count: 1, bagType: 4, objectId: 77, pos: 0 }];
  const staged = movePlayerBagItem(equipped, {
    beginBagType: 4, beginObjId: 77, beginPos: 0,
    endBagType: 0, endObjId: 0, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(staged.ok, true);
  assert.equal(staged.equipmentChanged, true);
  assert.equal(staged.inventory[0].forgeOriginBagType, 4);
  assert.equal(staged.inventory[0].forgeOriginPos, 0);

  const returned = movePlayerBagItem(staged.inventory, {
    beginBagType: 0, beginObjId: 0, beginPos: 0,
    endBagType: 1, endObjId: 0, endPos: 12, count: 1,
  }, undefined, options);
  assert.equal(returned.ok, true);
  assert.equal(returned.inventory[0].bagType, 4);
  assert.equal(returned.inventory[0].objectId, 77);
  assert.equal(returned.inventory[0].pos, 0);
  assert.equal(returned.inventory[0].forgeOriginBagType, undefined);

  const inBag = movePlayerBagItem([{ id: 9, templateId: 1011002, count: 1, bagType: 1, objectId: 0, pos: 0 }], {
    beginBagType: 1, beginObjId: 0, beginPos: 0,
    endBagType: 0, endObjId: 0, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(inBag.ok, true);
  assert.equal(inBag.inventory[0].forgeOriginBagType, undefined);

  const batchStage = moveBatchPlayerBagItems(equipped, {
    beginBagType: 4, endBagType: 0, moveItemInfos: [{ pos: 0, count: 1 }],
  }, () => 99, options);
  assert.equal(batchStage.ok, true);
  assert.equal(batchStage.equipmentChanged, true);
  const batchReturn = moveBatchPlayerBagItems(batchStage.inventory, {
    beginBagType: 0, endBagType: 1, moveItemInfos: [{ pos: 0, count: 1 }],
  }, () => 99, options);
  assert.equal(batchReturn.ok, true);
  assert.equal(batchReturn.inventory[0].bagType, 4);
  assert.equal(batchReturn.inventory[0].pos, 0);
});

test('equipment moves use the client equipment bag, fixed slots, and hero ownership', () => {
  const items = [
    { templateId: 1011002, count: 1, pos: 0, bagType: 1, objectId: 0 },
    { templateId: 1030002, count: 1, pos: 1, bagType: 1, objectId: 0 },
  ];
  const templates = new Map([
    [1011002, { MasterType: 1, SonType: 101, Job: [1], NeedGrades: 1 }],
    [1030002, { MasterType: 1, SonType: 103, Job: [0], NeedGrades: 1 }],
  ]);
  const options = { heroId: 77, job: 1, grade: 1, templateFor: (id) => templates.get(id) };
  const equipped = movePlayerBagItem(items, {
    beginBagType: 1, beginObjId: 0, beginPos: 0,
    endBagType: 4, endObjId: 77, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(equipped.ok, true);
  assert.deepEqual(equipped.inventory.map(({ templateId, bagType, objectId, pos }) => [
    templateId, bagType, objectId, pos,
  ]), [[1011002, 4, 77, 0], [1030002, 1, 0, 1]]);

  const updates = buildBagUpdate(equipped.inventory);
  assert.deepEqual(updates.snapshot.map(({ key }) => key), ['0_77_4', '1_0_1']);
  assert.equal(updates.payload.moved[0].item.bagType, 4);

  const unequipped = movePlayerBagItem(equipped.inventory, {
    beginBagType: 4, beginObjId: 77, beginPos: 0,
    endBagType: 1, endObjId: 0, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(unequipped.ok, true);
  assert.equal(unequipped.inventory.find((item) => item.templateId === 1011002).bagType, 1);

  const wrongOwner = movePlayerBagItem(items, {
    beginBagType: 1, beginObjId: 0, beginPos: 0,
    endBagType: 4, endObjId: 78, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(wrongOwner.ok, false);
  assert.equal(wrongOwner.reason, 'invalid-hero');
});

test('equipment swaps and class restrictions preserve bag state on rejection', () => {
  const items = [
    { templateId: 1011002, count: 1, pos: 0, bagType: 1, objectId: 0 },
    { templateId: 1011002, count: 1, pos: 0, bagType: 4, objectId: 77 },
  ];
  const templates = new Map([[1011002, { MasterType: 1, SonType: 101, Job: [1], NeedGrades: 1 }]]);
  const options = { heroId: 77, job: 1, grade: 1, templateFor: (id) => templates.get(id) };
  const swapped = movePlayerBagItem(items, {
    beginBagType: 1, beginObjId: 0, beginPos: 0,
    endBagType: 4, endObjId: 77, endPos: 0, count: 1,
  }, undefined, options);
  assert.equal(swapped.ok, true);
  assert.deepEqual(swapped.inventory.map(({ bagType, objectId, pos }) => [bagType, objectId, pos]), [
    [4, 77, 0], [1, 0, 0],
  ]);

  const wrongClass = movePlayerBagItem([
    { templateId: 500, count: 1, pos: 0, bagType: 1, objectId: 0 },
  ], {
    beginBagType: 1, beginObjId: 0, beginPos: 0,
    endBagType: 4, endObjId: 77, endPos: 0, count: 1,
  }, undefined, {
    ...options,
    templateFor: () => ({ MasterType: 1, SonType: 101, Job: [2], NeedGrades: 1 }),
  });
  assert.equal(wrongClass.ok, false);
  assert.equal(wrongClass.reason, 'equipment-requirements-not-met');
});

test('native bag arrange reorders player items and preserves other bag scopes', () => {
  const inventory = [
    { id: 10, templateId: 300, count: 4, pos: 5, bagType: 1, objectId: 0 },
    { id: 11, templateId: 100, count: 1, pos: 1, bagType: 1, objectId: 0 },
    { id: 12, templateId: 500, count: 1, pos: 0, bagType: 4, objectId: 77 },
    { id: 13, templateId: 200, count: 2, pos: 9, bagType: 7, objectId: 0 },
  ];
  const previousSnapshot = buildBagUpdate(inventory).snapshot;
  const request = itemProto.ArrangeReq.decode(itemProto.ArrangeReq.encode({
    isStackItem: true,
    bagType: 1,
    arrangeInfo: [
      { oldplace: 5, newplace: 0 },
      { oldplace: 1, newplace: 1 },
    ],
  }).finish());
  const result = arrangeInventoryItems(inventory, request, {
    playerBagCapacity: 100,
    storageCapacity: 200,
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.inventory.map(({ id, bagType, objectId, pos }) => [
    id, bagType, objectId, pos,
  ]), [
    [10, 1, 0, 0],
    [11, 1, 0, 1],
    [12, 4, 77, 0],
    [13, 7, 0, 9],
  ]);
  const update = buildBagUpdate(result.inventory, previousSnapshot);
  assert.ok(update.payload.moved.some((entry) => (
    !entry.item && entry.changeType === 1 && entry.changeObjId === 0 && entry.changePos === 5
  )));
  assert.ok(update.payload.moved.some((entry) => (
    entry.item && entry.item.id === 10 && entry.item.pos === 0
  )));
});

test('native storage arrange rejects duplicate destinations and accepts partial slot updates', () => {
  const inventory = [
    { id: 1, templateId: 50, count: 2, pos: 4, bagType: 7, objectId: 0 },
    { id: 2, templateId: 60, count: 1, pos: 8, bagType: 7, objectId: 0 },
  ];
  const storage = arrangeInventoryItems(inventory, {
    bagType: 7,
    arrangeInfo: [
      { oldplace: 8, newplace: 0 },
      { oldplace: 4, newplace: 1 },
    ],
  }, { storageCapacity: 200 });
  assert.equal(storage.ok, true);
  assert.deepEqual(storage.inventory.map(({ pos }) => pos), [1, 0]);

  const invalid = arrangeInventoryItems(inventory, {
    bagType: 7,
    arrangeInfo: [
      { oldplace: 4, newplace: 0 },
      { oldplace: 8, newplace: 0 },
    ],
  }, { storageCapacity: 200 });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid-arrange-position');
  assert.deepEqual(invalid.inventory, inventory);

  const incomplete = arrangeInventoryItems(inventory, {
    bagType: 7,
    arrangeInfo: [{ oldplace: 4, newplace: 0 }],
  }, { storageCapacity: 200 });
  assert.equal(incomplete.ok, true);
  assert.deepEqual(incomplete.inventory.map(({ id, pos }) => [id, pos]), [[1, 0], [2, 8]]);
});
