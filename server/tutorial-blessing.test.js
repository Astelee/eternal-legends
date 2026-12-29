'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldGrantDinahBlessing } = require('./tutorial-blessing');

const eligible = {
  nodeId: 1000203,
  attackerType: 'enemy',
  completedNodeIds: [1000106],
  blessingGranted: false,
};

test('grants Dinah blessing on the first enemy attack in the next scene', () => {
  assert.equal(shouldGrantDinahBlessing(eligible), true);
});

test('grants Dinah blessing on the hero first attack too: the bears die before they act', () => {
  // The hero (28) plus two Lancers (64 each) kill both bears in three
  // hits, so the enemy never gets a turn. An enemy-only trigger never
  // fires and the area skill (30811) is never granted.
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'hero' }), true);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'troop' }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'guard' }), false);
});

test('does not grant the blessing at the opening Bear or when the next fight starts', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, nodeId: 1000106 }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'battle-start' }), false);
});

test('requires the rescued Dinah and grants the blessing only once', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, completedNodeIds: [] }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, blessingGranted: true }), false);
});
