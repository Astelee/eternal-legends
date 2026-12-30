'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyTattooRequest,
  dragonTattooStatBonuses,
} = require('./dragon-tattoo');

// Empty config: default step caps [50, 120, 210, 320, 450, 600, 750, 900]
// and default cost of 10 material per use.
const config = new Map();
const rng = () => 0.5;

function gameStateFor(holes, basic = 20, advanced = 20) {
  return {
    inventory: [
      { id: 1, templateId: 208052, count: basic, bagType: 1, objectId: 0, pos: 0 },
      { id: 2, templateId: 208053, count: advanced, bagType: 1, objectId: 0, pos: 1 },
    ],
    dragonTattoo: {
      coreStep: 1,
      holes: Array.from({ length: 8 }, (_, hole) => ({
        hole,
        active: holes[hole] || {
          addProperty: -1, addingValue: 0, reduceProperty: -1, reduceValue: 0, stage: 1,
        },
        candidate: null,
      })),
    },
  };
}

function countOf(gameState, templateId) {
  const entry = gameState.inventory.find((item) => item.templateId === templateId);
  return entry ? entry.count : 0;
}

test('advanced improvement adds +10 and raises the tattoo stat bonuses', () => {
  const before = gameStateFor({
    1: { addProperty: 2, addingValue: 40, reduceProperty: 5, reduceValue: -40, stage: 1 },
  });
  const beforeBonuses = dragonTattooStatBonuses(before);
  const result = applyTattooRequest(before, { opType: 6, param2: 1 },
    { playerGrade: 160, config, rng });
  assert.equal(result.ok, true);
  assert.equal(result.consumedItemId, 208053);
  assert.equal(result.consumedCount, 10);
  assert.equal(countOf(result.gameState, 208053), 10);
  const hole = result.state.holes[1].active;
  assert.equal(hole.addingValue, 50);
  assert.equal(hole.reduceValue, -50);
  const afterBonuses = dragonTattooStatBonuses(result.gameState);
  assert.equal(afterBonuses.Agility - beforeBonuses.Agility, 10);
  assert.equal(afterBonuses.Captain - beforeBonuses.Captain, -10);
  // The response the client receives must match the saved hole.
  const shown = result.response.holeInfo[1];
  assert.equal(shown.NewAddingValue, 50);
  assert.equal(shown.NewReduceValue, -50);
  assert.equal(shown.OldAddingValue, 40);
  assert.equal(shown.OldReduceValue, -40);
});

test('basic improvement still works', () => {
  const before = gameStateFor({
    1: { addProperty: 2, addingValue: 40, reduceProperty: 5, reduceValue: -40, stage: 1 },
  });
  const result = applyTattooRequest(before, { opType: 2, param2: 1 },
    { playerGrade: 160, config, rng });
  assert.equal(result.ok, true);
  assert.equal(result.consumedItemId, 208052);
  assert.equal(result.consumedCount, 10);
  // rng 0.5 with 20% of the 10 remaining points: +2 on each side.
  assert.equal(result.state.holes[1].active.addingValue, 42);
  assert.equal(result.state.holes[1].active.reduceValue, -42);
});

test('advanced improvement on a hole already at the step cap is rejected without consuming', () => {
  const before = gameStateFor({
    1: { addProperty: 2, addingValue: 50, reduceProperty: 5, reduceValue: -30, stage: 1 },
  });
  const beforeBonuses = dragonTattooStatBonuses(before);
  const result = applyTattooRequest(before, { opType: 6, param2: 1 },
    { playerGrade: 160, config, rng });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'tattoo-attribute-max');
  assert.equal(result.consumedItemId, undefined);
  // Nothing was consumed and nothing changed: without this block the use
  // would eat 10 Pure Dragon Glass, add +0 and push the penalty -10 further,
  // making the character weaker.
  assert.equal(countOf(result.gameState || before, 208053), 20);
  assert.deepEqual(result.state.holes[1].active, before.dragonTattoo.holes[1].active);
  assert.deepEqual(dragonTattooStatBonuses(result.gameState || before), beforeBonuses);
});

test('advanced improvement on a hole fully capped on both sides is rejected', () => {
  const before = gameStateFor({
    1: { addProperty: 2, addingValue: 50, reduceProperty: 5, reduceValue: -50, stage: 1 },
  });
  const result = applyTattooRequest(before, { opType: 6, param2: 1 },
    { playerGrade: 160, config, rng });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'tattoo-attribute-max');
  assert.equal(countOf(result.gameState || before, 208053), 20);
});

test('basic improvement on a hole already at the step cap stays rejected', () => {
  const before = gameStateFor({
    1: { addProperty: 2, addingValue: 50, reduceProperty: 5, reduceValue: -30, stage: 1 },
  });
  const result = applyTattooRequest(before, { opType: 2, param2: 1 },
    { playerGrade: 160, config, rng });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'tattoo-attribute-max');
  assert.equal(countOf(result.gameState || before, 208052), 20);
});
