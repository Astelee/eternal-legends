'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shouldGrantDinahBlessing,
  shouldGrantDinahBlessingAtBattleStart,
} = require('./tutorial-blessing');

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

test('grants the blessing on the first attack of the last phase-1 monster too', () => {
  // The bundled client already prompts for skill 2 (Chuva de Fogo) in the
  // phase-1 Bear fight (1000106). The blessing must fire there — hero or
  // enemy first attack — so the tap works instead of falling back to a
  // basic attack while the skill is still ungranted.
  assert.equal(shouldGrantDinahBlessing({
    nodeId: 1000106, attackerType: 'hero', completedNodeIds: [1000103, 1000104], blessingGranted: false,
  }), true);
  assert.equal(shouldGrantDinahBlessing({
    nodeId: 1000106, attackerType: 'enemy', completedNodeIds: [], blessingGranted: false,
  }), true);
  assert.equal(shouldGrantDinahBlessing({
    nodeId: 1000106, attackerType: 'troop', completedNodeIds: [], blessingGranted: false,
  }), false);
});

test('does not grant the blessing on a battle-start pseudo-attack or on other nodes', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, attackerType: 'battle-start' }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, nodeId: 1000103 }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, nodeId: 1000205 }), false);
});

test('requires the rescued Dinah and grants the blessing only once', () => {
  assert.equal(shouldGrantDinahBlessing({ ...eligible, completedNodeIds: [] }), false);
  assert.equal(shouldGrantDinahBlessing({ ...eligible, blessingGranted: true }), false);
});

test('battle-start grant covers the phase-1 Bear (and the phase-2 Bear as fallback)', () => {
  assert.equal(shouldGrantDinahBlessingAtBattleStart({
    nodeId: 1000106, completedNodeIds: [], blessingGranted: false,
  }), true);
  assert.equal(shouldGrantDinahBlessingAtBattleStart({
    nodeId: 1000203, completedNodeIds: [1000106], blessingGranted: false,
  }), true);
  assert.equal(shouldGrantDinahBlessingAtBattleStart({
    nodeId: 1000203, completedNodeIds: [], blessingGranted: false,
  }), false);
  assert.equal(shouldGrantDinahBlessingAtBattleStart({
    nodeId: 1000104, completedNodeIds: [], blessingGranted: false,
  }), false);
  assert.equal(shouldGrantDinahBlessingAtBattleStart({
    nodeId: 1000106, completedNodeIds: [], blessingGranted: true,
  }), false);
});
