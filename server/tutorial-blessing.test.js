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

test('does not grant the blessing at the opening Bear or when the next fight starts', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, nodeId: 1000106 }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'battle-start' }), false);
});

test('requires the rescued Dinah and grants the blessing only once', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, completedNodeIds: [] }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, blessingGranted: true }), false);
});
