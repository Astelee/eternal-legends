'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  soulCrystalProgress,
  soulEngravingEffectPercent,
  soulEngravingGemStatBonuses,
} = require('./soul-crystal');

const upgradeRows = [
  { Types: 15, Grades: 0, Data: 0 },
  { Types: 15, Grades: 1, Data: 10 },
  { Types: 15, Grades: 2, Data: 30 },
  { Types: 15, Grades: 3, Data: 52 },
  { Types: 14, Grades: 1, Data: 999 },
];
const itemTemplates = new Map([
  [208014, { TemplateId: 208014, SonType: 293 }],
  [208015, { TemplateId: 208015, SonType: 292 }],
]);

test('Soul Engraving follows the native gem-effect percent curve', () => {
  assert.equal(soulEngravingEffectPercent(0), 0);
  assert.equal(soulEngravingEffectPercent(1), 2);
  assert.equal(soulEngravingEffectPercent(50), 100);
  assert.equal(soulEngravingEffectPercent(51), 103);
  assert.equal(soulEngravingEffectPercent(70), 160);
  assert.equal(soulEngravingEffectPercent(71), 164);
  assert.equal(soulEngravingEffectPercent(80), 200);
  assert.equal(soulEngravingEffectPercent(81), 0);
});

test('Soul Engraving adds its floored bonus to each non-zero native gem property', () => {
  const gem = {
    Attack: 560,
    Defence: 0,
    MagicAttack: 0,
    MagicDefence: 0,
    ForceHit: 0,
    Live: 0,
    Captain: 0,
    Parry: 0,
    Power: 12,
  };
  assert.deepEqual(soulEngravingGemStatBonuses(gem, 0), {});
  assert.deepEqual(soulEngravingGemStatBonuses(gem, 1), { Power: 11, Attack: 11 });
  assert.deepEqual(soulEngravingGemStatBonuses(gem, 80), { Power: 1120, Attack: 1120 });
  assert.deepEqual(soulEngravingGemStatBonuses({ Power: 12 }, 80), {},
    'the client derives engraving from the gem template totalAttribute fields');
});

test('Soul Crystals cross configured grades and preserve remainder progress', () => {
  const result = soulCrystalProgress({
    gameState: { storeGrade: 0, storeGp: 0 },
    requestedCount: 12,
    inventory: [
      { templateId: 208014, count: 8, pos: 1, bagType: 1 },
      { templateId: 208014, count: 10, pos: 2, bagType: 1 },
    ],
    itemTemplates,
    upgradeRows,
  });
  assert.equal(result.ok, true);
  assert.equal(result.storeGrade, 1);
  assert.equal(result.storeGp, 2);
  assert.equal(result.consumed, 12);
  assert.deepEqual(result.inventory.map(({ count }) => count), [6]);
});

test('Soul Crystal use rejects malformed and insufficient requests without changes', () => {
  const options = {
    gameState: { storeGrade: 0, storeGp: 0 },
    inventory: [{ templateId: 208014, count: 4, pos: 1, bagType: 1 }],
    itemTemplates,
    upgradeRows,
  };
  assert.equal(soulCrystalProgress({ ...options, requestedCount: 0 }).reason, 'invalid-count');
  assert.equal(soulCrystalProgress({ ...options, requestedCount: 1.5 }).reason, 'invalid-count');
  assert.equal(soulCrystalProgress({ ...options, requestedCount: 5 }).reason, 'insufficient-soul-crystals');
  assert.equal(options.inventory[0].count, 4);
});

test('Soul Crystal use advances current progress without wasting excess crystals', () => {
  const result = soulCrystalProgress({
    gameState: { storeGrade: 2, storeGp: 25 },
    requestedCount: 10,
    inventory: [{ templateId: 208014, count: 10, pos: 1, bagType: 1 }],
    itemTemplates,
    upgradeRows,
  });
  assert.equal(result.ok, true);
  assert.equal(result.storeGrade, 2);
  assert.equal(result.storeGp, 35);
  assert.equal(result.consumed, 10);
  assert.deepEqual(result.inventory, []);
});

test('Soul Crystals in storage, equipment, and unrelated stacks are not spendable', () => {
  const result = soulCrystalProgress({
    gameState: { storeGrade: 0, storeGp: 0 },
    requestedCount: 1,
    inventory: [
      { templateId: 208014, count: 20, pos: 1, bagType: 7 },
      { templateId: 208014, count: 20, pos: 2, bagType: 4, objectId: 99 },
      { templateId: 208015, count: 20, pos: 3, bagType: 1 },
    ],
    itemTemplates,
    upgradeRows,
  });
  assert.equal(result.reason, 'insufficient-soul-crystals');
});
