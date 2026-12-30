'use strict';

// Stun (AttackType 19, audit Fase 1): consuming one lost turn of a
// "Stunned" status. The engine seeds remainingTurns from the buffer's
// ValidCount (Thunder Shock 50032: 2 turns; skill 617005 "Stun": 3).

const test = require('node:test');
const assert = require('node:assert/strict');
const { consumeStunTurn } = require('./battle-stun');

test('consumeStunTurn: decrements and reports expiry only at zero', () => {
  const twoTurns = { templateId: 50032, attackType: 19, remainingTurns: 2 };
  assert.equal(consumeStunTurn(twoTurns), false);
  assert.equal(twoTurns.remainingTurns, 1);
  assert.equal(consumeStunTurn(twoTurns), true);
  assert.equal(twoTurns.remainingTurns, 0);
  // Consuming an already-expired status stays expired and never goes negative.
  assert.equal(consumeStunTurn(twoTurns), true);
  assert.equal(twoTurns.remainingTurns, 0);
});

test('consumeStunTurn: a 3-turn stun (skill 617005) skips exactly three turns', () => {
  const threeTurns = { templateId: 617005, attackType: 19, remainingTurns: 3 };
  assert.equal(consumeStunTurn(threeTurns), false);
  assert.equal(consumeStunTurn(threeTurns), false);
  assert.equal(consumeStunTurn(threeTurns), true);
  assert.equal(threeTurns.remainingTurns, 0);
});

test('consumeStunTurn: malformed statuses never stun forever', () => {
  assert.equal(consumeStunTurn(null), false);
  assert.equal(consumeStunTurn(undefined), false);
  assert.equal(consumeStunTurn({ templateId: 50032, attackType: 19 }), true);
  assert.equal(consumeStunTurn({ templateId: 50032, attackType: 19, remainingTurns: -5 }), true);
});
