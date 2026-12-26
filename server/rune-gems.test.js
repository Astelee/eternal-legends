'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  drawRuneGems,
  equipRuneGem,
  normalizeRuneGemBag,
  resolveRuneGems,
  runeGemBagCapacity,
  runeGemStrengthen,
  unloadRuneGem,
  useRuneGemEnergy,
} = require('./rune-gems');

const itemTemplates = new Map([
  [4000000, { MasterType: 2, Property2: 15 }],
  [4111006, { MasterType: 2, NeedGrades: 1, SonType: 421, Property1: 6, Property2: 15, Refresh: 4000000, Profile: 1 }],
  [4122006, { MasterType: 2, NeedGrades: 40, SonType: 422, Property1: 6 }],
  [4133006, { MasterType: 2, NeedGrades: 1, SonType: 423, Property1: 6, Property2: 30, Refresh: 4000000, Profile: 3 }],
  [4133007, { MasterType: 2, NeedGrades: 1, SonType: 423, Property1: 7, Property2: 30, Refresh: 4000000, Profile: 3 }],
  [4144006, { MasterType: 2, NeedGrades: 1, SonType: 424, Property1: 6, Property2: 45, Refresh: 4000000, Profile: 4 }],
  [4020003, { MasterType: 2, NeedGrades: 1, SonType: 402, Property1: 50 }],
]);
const options = {
  openLevels: [35, 40],
  runeGemRows: [
    { Types: 421, RuneGemTypes: 6, Grades: 1 },
    { Types: 422, RuneGemTypes: 6, Grades: 1 },
    { Types: 423, RuneGemTypes: 6, Grades: 1 },
    { Types: 423, RuneGemTypes: 7, Grades: 1 },
    { Types: 424, RuneGemTypes: 6, Grades: 1 },
  ],
  itemTemplates,
  strengthenRows: [
    { Types: 200, TemplateId: 421, Grades: 1, Data: 75 },
    { Types: 200, TemplateId: 421, Grades: 2, Data: 100 },
  ],
};

test('normalizes valid Realm jewels from the regular bag into free Rune Gem bag slots', () => {
  const account = {
    grade: 35,
    gameState: {
      inventory: [
        { id: 1, templateId: 4111006, count: 1, bagType: 1, objectId: 0, pos: 8 },
        { id: 2, templateId: 4133006, count: 1, bagType: 1, objectId: 0, pos: 9 },
        { id: 3, templateId: 4020003, count: 3, bagType: 1, objectId: 0, pos: 10 },
        { id: 4, templateId: 4111006, count: 1, bagType: 25, objectId: 0, pos: 3 },
      ],
    },
  };
  const result = normalizeRuneGemBag(account, { ...options, baseBagCapacity: 5, maximumBagCapacity: 5 });
  assert.equal(result.changed, true);
  assert.deepEqual(result.moved.map((item) => item.id), [1, 2]);
  assert.deepEqual(account.gameState.inventory.map(({ id, bagType, pos }) => [id, bagType, pos]), [
    [1, 25, 0], [2, 25, 1], [3, 1, 10], [4, 25, 3],
  ]);
});

test('recovers hidden legacy Jewel Shard stacks into the Realm balance', () => {
  const account = {
    grade: 35,
    gameState: {
      runeNum: 490,
      inventory: [
        { id: 8, templateId: -1000, count: 2115300, bagType: 1, objectId: 0, pos: 353 },
        { id: 9, templateId: 2126219, count: 1, bagType: 1, objectId: 0, pos: 354 },
      ],
    },
  };
  const result = normalizeRuneGemBag(account, options);
  assert.equal(result.changed, true);
  assert.equal(result.recoveredShards, 2115300);
  assert.equal(account.gameState.runeNum, 2115790);
  assert.deepEqual(account.gameState.inventory.map((item) => item.id), [9],
    'the shard stack is removed while unrelated bag items remain');
});

function accountWithGem({ count = 1, grade = 35, positions = [-1, -1, -1, -1, -1] } = {}) {
  return {
    grade,
    gameState: {
      runeHoles: [{ id: 1, holeId: 1, exp: 0, grade: 0, skill: 0, pos: positions }],
      inventory: [{ id: 100, templateId: 4111006, count, bagType: 25, objectId: 0, pos: 0 }],
    },
  };
}

test('rune gems can be equipped into an open hole and stack counts remain correct', () => {
  const account = accountWithGem({ count: 3 });
  const result = equipRuneGem(account, {
    runeId: 1, runeIndex: 2, runeStoneId: 4111006, beginPos: 0,
  }, options);
  assert.equal(result.ok, true);
  assert.equal(account.gameState.inventory.find((item) => item.id === 100).count, 2);
  assert.equal(result.item.count, 1);
  assert.equal(result.item.bagType, 26);
  assert.equal(result.item.pos, 1);
  assert.deepEqual(account.gameState.runeHoles[0].pos.split(',').map(Number), [-1, result.item.id, -1, -1, -1]);
});

test('rune gem equip replaces occupied slots and rejects duplicate types elsewhere in that Realm', () => {
  const locked = accountWithGem({ positions: [0, -1, -1, -1, -1] });
  assert.equal(equipRuneGem(locked, {
    runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, options).reason, 'rune-position-locked');

  const replacing = accountWithGem({ positions: [777, -1, -1, -1, -1] });
  replacing.gameState.inventory.push({
    id: 777, templateId: 4133007, count: 1, bagType: 26, objectId: 0, pos: 0,
  });
  const replaced = equipRuneGem(replacing, {
    runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, options);
  assert.equal(replaced.ok, true);
  assert.equal(replaced.operation, 'replace');
  assert.equal(replaced.item.id, 100);
  assert.equal(replaced.replacedItem.id, 777);
  assert.equal(replaced.replacedItem.bagType, 25);
  assert.deepEqual(replacing.gameState.runeHoles[0].pos.split(',').map(Number), [100, -1, -1, -1, -1]);

  const fullRuneBag = accountWithGem({ count: 2, positions: [777, -1, -1, -1, -1] });
  fullRuneBag.gameState.inventory.push(
    { id: 777, templateId: 4133006, count: 1, bagType: 26, objectId: 0, pos: 0 },
    { id: 778, templateId: 4010001, count: 10, bagType: 1, objectId: 0, pos: 0 },
  );
  const fullRuneBagResult = equipRuneGem(fullRuneBag, {
    runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, { ...options, baseBagCapacity: 1, maximumBagCapacity: 1, playerBagCapacity: 2 });
  assert.equal(fullRuneBagResult.ok, true,
    'replace still succeeds when the dedicated Rune Gem bag is full');
  assert.equal(fullRuneBagResult.replacedItem.bagType, 1);
  assert.equal(fullRuneBagResult.replacedItem.pos, 1,
    'the replaced jewel uses a free regular bag slot when the Rune Gem bag has no space');
  assert.equal(fullRuneBag.gameState.inventory.find((item) => item.id === 100).count, 1);

  const fullBag = accountWithGem({ count: 2, positions: [777, -1, -1, -1, -1] });
  fullBag.gameState.inventory.push({
    id: 777, templateId: 4133006, count: 1, bagType: 26, objectId: 0, pos: 0,
  });
  fullBag.gameState.inventory.push({
    id: 778, templateId: 4010001, count: 1, bagType: 1, objectId: 0, pos: 0,
  });
  const beforeFullBag = structuredClone(fullBag.gameState);
  assert.equal(equipRuneGem(fullBag, {
    runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, { ...options, baseBagCapacity: 1, maximumBagCapacity: 1, playerBagCapacity: 1 }).reason,
  'rune-gem-bag-full');
  assert.deepEqual(fullBag.gameState, beforeFullBag,
    'a replacement fails atomically only when both the Rune Gem bag and regular bag are full');

  const duplicate = accountWithGem({ positions: [777, -1, -1, -1, -1] });
  duplicate.gameState.inventory.push({
    id: 777, templateId: 4133006, count: 1, bagType: 26, objectId: 0, pos: 0,
  });
  const beforeDuplicate = structuredClone(duplicate.gameState);
  assert.equal(equipRuneGem(duplicate, {
    runeId: 1, runeIndex: 2, runeStoneId: 4111006, beginPos: 0,
  }, options).reason, 'duplicate-rune-gem-type');
  assert.deepEqual(duplicate.gameState, beforeDuplicate);

  const otherRealm = accountWithGem({ grade: 40, positions: [777, -1, -1, -1, -1] });
  otherRealm.gameState.runeHoles.push({
    id: 2, holeId: 2, exp: 0, grade: 0, skill: 0, pos: [-1, -1, -1, -1, -1],
  });
  otherRealm.gameState.inventory.push({
    id: 777, templateId: 4111006, count: 1, bagType: 26, objectId: 0, pos: 0,
  });
  assert.equal(equipRuneGem(otherRealm, {
    runeId: 2, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, options).ok, true, 'each Realm enforces its own five jewel types');

  const lowLevel = accountWithGem({ grade: 34 });
  assert.equal(equipRuneGem(lowLevel, {
    runeId: 1, runeIndex: 1, runeStoneId: 4111006, beginPos: 0,
  }, options).reason, 'rune-hole-locked');
  assert.equal(lowLevel.gameState.inventory[0].bagType, 25);

  const restrictedGem = accountWithGem();
  assert.equal(equipRuneGem(restrictedGem, {
    runeId: 1, runeIndex: 1, runeStoneId: 4122006, beginPos: 0,
  }, options).reason, 'rune-gem-not-found');
  restrictedGem.gameState.inventory[0].templateId = 4122006;
  assert.equal(equipRuneGem(restrictedGem, {
    runeId: 1, runeIndex: 1, runeStoneId: 4122006, beginPos: 0,
  }, options).reason, 'rune-gem-level-restricted');
});

test('unloading a rune gem returns it to the Rune Gem bag and frees the hole', () => {
  const account = {
    grade: 35,
    gameState: {
      runeGemBagCount: 0,
      runeHoles: [{ id: 1, holeId: 1, pos: [101, -1, -1, -1, -1] }],
      inventory: [{ id: 101, templateId: 4111006, count: 1, bagType: 26, objectId: 0, pos: 0 }],
    },
  };
  const result = unloadRuneGem(account, { runeId: 1, index: 1 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.item.bagType, 25);
  assert.equal(result.item.pos, 0);
  assert.equal(account.gameState.runeHoles[0].pos, '-1,-1,-1,-1,-1');
});

test('unloading still works when the Rune Gem bag is full by using a regular bag slot', () => {
  const account = {
    grade: 35,
    gameState: {
      runeHoles: [{ id: 1, holeId: 1, pos: [101, -1, -1, -1, -1] }],
      inventory: [
        { id: 101, templateId: 4111006, count: 1, bagType: 26, objectId: 0, pos: 0 },
        { id: 102, templateId: 4010001, count: 1, bagType: 1, objectId: 0, pos: 0 },
        ...Array.from({ length: 80 }, (_, pos) => ({
          id: pos + 201, templateId: 4111006, count: 1, bagType: 25, objectId: 0, pos,
        })),
      ],
    },
  };
  const result = unloadRuneGem(account, { runeId: 1, index: 1 }, {
    ...options, playerBagCapacity: 2,
  });
  assert.equal(result.ok, true);
  assert.equal(result.item.bagType, 1);
  assert.equal(result.item.pos, 1);
  assert.equal(account.gameState.runeHoles[0].pos, '-1,-1,-1,-1,-1');
});

test('unloading validates the slot and available Rune Gem bag capacity', () => {
  const account = {
    grade: 35,
    gameState: {
      runeHoles: [{ id: 1, holeId: 1, pos: [101, -1, -1, -1, -1] }],
      inventory: [
        { id: 101, templateId: 4111006, count: 1, bagType: 26, objectId: 0, pos: 0 },
        { id: 102, templateId: 4010001, count: 1, bagType: 1, objectId: 0, pos: 0 },
        ...Array.from({ length: 80 }, (_, pos) => ({
          id: pos + 201, templateId: 4111006, count: 1, bagType: 25, objectId: 0, pos,
        })),
      ],
    },
  };
  assert.equal(unloadRuneGem(account, { runeId: 1, index: 1 }, {
    ...options, playerBagCapacity: 1,
  }).reason, 'rune-gem-bag-full');
  assert.equal(unloadRuneGem(account, { runeId: 1, index: 6 }, options).reason, 'invalid-rune-position');
  assert.equal(runeGemBagCapacity({ runeGemBagCount: 1000 }), 160);
});

test('Rune Gem energy items consume only the requested stack and add the shipped energy amount', () => {
  const nowMs = Date.parse('2026-10-29T12:00:00.000Z');
  const account = {
    grade: 35,
    gameState: {
      runePowerPoint: 195,
      runePowerPointAt: nowMs - 60_000,
      inventory: [{ id: 200, templateId: 4020003, count: 2, bagType: 1, pos: 3, objectId: 0 }],
    },
  };
  const result = useRuneGemEnergy(account, { bagType: 1, pos: 3, count: 1 }, {
    TemplateId: 4020003, Property1: 50,
  }, { ...options, naturalCap: 200, nowMs });
  assert.equal(result.ok, true);
  assert.equal(result.amountAdded, 50);
  assert.equal(result.powerPointNum, 295,
    'the status total includes stored energy and the remaining bag energy item');
  assert.equal(account.gameState.inventory[0].count, 1);

  const lowLevel = { grade: 34, gameState: structuredClone(account.gameState) };
  const before = structuredClone(lowLevel.gameState);
  assert.equal(useRuneGemEnergy(lowLevel, { bagType: 1, pos: 3, count: 1 }, {
    TemplateId: 4020003, Property1: 50,
  }, options).reason, 'rune-gem-feature-locked');
  assert.deepEqual(lowLevel.gameState, before);
});

test('Rune Gem lottery spends configured energy, updates pity progress, and guarantees a high-profile gem', () => {
  const account = {
    userId: 1,
    grade: 35,
    gameState: {
      runePowerPoint: 20,
      runePowerPointAt: Date.parse('2026-10-29T12:00:00.000Z'),
      runePointNum: 980,
      runeNum: 12,
      inventory: [],
    },
  };
  const result = drawRuneGems(account, { op: 2 }, {
    ...options,
    dropRows: [
      { DropId: 300000, ItemId: 4111006, Random: 350, Data: 1, IsBind: 1 },
      { DropId: 300000, ItemId: 4144006, Random: 20, Data: 1, IsBind: 1 },
    ],
    energyCost: 10,
    progressPerDraw: 20,
    progressCap: 1000,
    random: () => 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.energyCost, 10);
  assert.equal(result.powerPointNum, 10);
  assert.equal(result.runeChipNum, 12);
  assert.equal(result.runePointNum, 0);
  assert.equal(result.rewards[0].templateId, 4144006);
  assert.equal(result.rewards[0].bagType, 25);
});

test('Rune Gem strengthening consumes only shards used and decomposition follows the client refund formula', () => {
  const account = {
    userId: 1,
    grade: 35,
    gameState: {
      runeNum: 200,
      inventory: [{ id: 500, templateId: 4111006, count: 1, bagType: 25, objectId: 0, pos: 0 }],
    },
  };
  const upgraded = runeGemStrengthen(account, {
    pos: 0, id: 500, runeNum: 75, bagType: 25, runeId: 1,
  }, options);
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.grade, 1);
  assert.equal(upgraded.exp, 0);
  assert.equal(account.gameState.runeNum, 125);
  assert.equal(account.gameState.inventory[0].strengthenGrade, 1);

  const result = resolveRuneGems(account, { pos: '0' }, options);
  assert.equal(result.ok, true);
  assert.equal(result.shardReward, 76);
  assert.equal(result.runeNum, 201);
  assert.equal(account.gameState.inventory.length, 0);
});
