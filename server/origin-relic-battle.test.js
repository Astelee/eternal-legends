'use strict';

// Audit Fase 6, §9: the 4-piece Origin Relic suit skills stack on act
// and fire their payoff at 3 stacks — Saintbone discounts the next
// skill's rage cost and cooldown by 40%, Thornblood heals 5% max HP
// and dispels 2 debuffs.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyRelicOnActStacks,
  liveRelicSaintboneDiscount,
} = require('./origin-relic-battle');

function battle(round = 1) {
  return { round, relicStacks: {}, relicSaintboneDiscount: null };
}

test('Saintbone stacks 1-2, then fires the -40% discount at 3 and resets', () => {
  const state = battle(1);
  let result = applyRelicOnActStacks(state, [660002]);
  assert.equal(result.payoffs.length, 0);
  assert.equal(state.relicStacks[660002], 1);
  assert.equal(result.clientBuffers[0].templateId, 6600022);
  assert.equal(result.clientBuffers[0].pressedNum, 1);
  assert.equal(liveRelicSaintboneDiscount(state), null);

  result = applyRelicOnActStacks(state, [660002]);
  assert.equal(state.relicStacks[660002], 2);
  assert.equal(result.clientBuffers[0].pressedNum, 2);

  result = applyRelicOnActStacks(state, [660002]);
  assert.equal(state.relicStacks[660002], 0, 'the stacks reset on the payoff');
  assert.deepEqual(
    result.clientBuffers.map((entry) => entry.templateId),
    [6600023, 6600024],
    'the payoff buffers ride the 3rd action\'s order');
  assert.equal(result.clientBuffers[0].curTurn, 2, 'the payoff lasts 2 rounds');
  const discount = liveRelicSaintboneDiscount(state);
  assert.ok(discount, 'the discount is live after the payoff');
  assert.equal(discount.ragePercent, -40);
  assert.equal(discount.cooldownPercent, -40);
  assert.equal(discount.expiresRound, 2, 'granted in round 1, valid through round 2');
});

test('Saintbone discount expires after its 2-round window', () => {
  const state = battle(1);
  applyRelicOnActStacks(state, [660002]);
  applyRelicOnActStacks(state, [660002]);
  applyRelicOnActStacks(state, [660002]);
  assert.ok(liveRelicSaintboneDiscount(state), 'live in round 1');
  state.round = 2;
  assert.ok(liveRelicSaintboneDiscount(state), 'live in round 2 (the next skill)');
  state.round = 3;
  assert.equal(liveRelicSaintboneDiscount(state), null, 'expired in round 3');
  assert.equal(state.relicSaintboneDiscount, null, 'the expired discount is cleared');
});

test('Thornblood stacks 1-2, then returns the heal+dispel payoff at 3', () => {
  const state = battle(5);
  let result = applyRelicOnActStacks(state, [660012]);
  assert.equal(state.relicStacks[660012], 1);
  assert.equal(result.clientBuffers[0].templateId, 6600122);
  assert.equal(result.clientBuffers[0].pressedNum, 1);
  result = applyRelicOnActStacks(state, [660012]);
  assert.equal(state.relicStacks[660012], 2);
  result = applyRelicOnActStacks(state, [660012]);
  assert.equal(state.relicStacks[660012], 0, 'the stacks reset on the payoff');
  assert.deepEqual(result.payoffs, [{ kind: 'thornblood', skillId: 660012 }]);
  assert.equal(result.clientBuffers[0].templateId, 6600122);
  assert.equal(result.clientBuffers[0].pressedNum, 3, 'the marker shows 3 stacks on the payoff');
});

test('both suits stack independently on the same action', () => {
  const state = battle(1);
  const result = applyRelicOnActStacks(state, [660002, 660012]);
  assert.equal(state.relicStacks[660002], 1);
  assert.equal(state.relicStacks[660012], 1);
  assert.equal(result.clientBuffers.length, 2);
  assert.equal(result.payoffs.length, 0);
});

test('unknown skills and a missing battle are no-ops', () => {
  const state = battle(1);
  const result = applyRelicOnActStacks(state, [12345, 660002]);
  assert.equal(result.clientBuffers.length, 1, 'only the Saintbone marker rides');
  assert.deepEqual(applyRelicOnActStacks(null, [660002]), { clientBuffers: [], payoffs: [] });
  assert.equal(liveRelicSaintboneDiscount(null), null);
});
