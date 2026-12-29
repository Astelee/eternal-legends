'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { campaignNodePayload } = require('./campaign-node-payload');

// The tutorial Gold Mountain Bear: the map used to label it in English
// ("Gold Mountain Bear", NodeName_en) while the battle shows the Portuguese
// pawn name ("Urso Dourado Montanhês", PawnName_pt). The map label must
// match the battle name.
test('campaign node name prefers the Portuguese label', () => {
  const payload = campaignNodePayload({
    Id: 1000203,
    NodeName_en: 'Gold Mountain Bear',
    NodeName_pt: 'Urso Dourado Montanhês',
    FixX: 100,
    FixY: 60,
  });
  assert.equal(payload.nodeName, 'Urso Dourado Montanhês');
});

test('campaign node name falls back to English when there is no Portuguese label', () => {
  const payload = campaignNodePayload({
    Id: 1,
    NodeName_en: 'Guild Invaders',
    FixX: 0,
    FixY: 0,
  });
  assert.equal(payload.nodeName, 'Guild Invaders');
});

test('campaign node name falls back to English when the Portuguese label is empty', () => {
  const payload = campaignNodePayload({
    Id: 2,
    NodeName_en: 'Prairie Worg',
    NodeName_pt: '',
    FixX: 0,
    FixY: 0,
  });
  assert.equal(payload.nodeName, 'Prairie Worg');
});

test('campaign node name is empty when the row has no name at all', () => {
  const payload = campaignNodePayload({ Id: 3, FixX: 0, FixY: 0 });
  assert.equal(payload.nodeName, '');
});

test('campaign node payload keeps position and state behaviour', () => {
  const payload = campaignNodePayload({
    Id: 4, NodeName_pt: 'Baú de Tesouro de Bronze', FixX: 45, FixY: 80, NodeState: 2,
  }, { stateOverride: 5 });
  assert.equal(payload.posX, 2);
  assert.equal(payload.posY, 4);
  assert.equal(payload.state, 5);
  assert.equal(payload.nodeId, 4);
});
