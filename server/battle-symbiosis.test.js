'use strict';

// Symbiosis / resurrection (P10 finding 2, skill 65998): "Revives
// teammates as long as they don't die in the same turn." No
// implementation existed; the revive is 50% of max HP (see
// server/battle-symbiosis.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SYMBIOSIS_SKILL_ID,
  SYMBIOSIS_REVIVE_HP_FRACTION,
  symbiosisCarriersFromRoles,
  resolveSymbiosisRevives,
  createSymbiosisRoundState,
  recordSymbiosisRoundDeaths,
  takeDueSymbiosisRoundDeaths,
} = require('./battle-symbiosis');

const TWIN_A = { livingId: 101, side: 2, maxHp: 3000000, skillId: [10000, 65998] };
const TWIN_B = { livingId: 102, side: 2, maxHp: 3000000, skillId: [10000, 65998] };
const HERO = { livingId: 1, side: 1, maxHp: 2000000, skillId: [10000] };

test('the symbiosis skill id is 65998 and the revive is half of max HP', () => {
  assert.equal(SYMBIOSIS_SKILL_ID, 65998);
  assert.equal(SYMBIOSIS_REVIVE_HP_FRACTION, 0.5);
});

test('carriers are the roles whose skill list includes 65998', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B, HERO]);
  assert.deepEqual([...carriers.keys()], [101, 102]);
  assert.equal(carriers.get(101).maxHp, 3000000);
  assert.equal(carriers.get(101).side, 2);
});

test('roles without the skill, without a livingId or without max HP are not carriers', () => {
  const carriers = symbiosisCarriersFromRoles([
    { livingId: 201, side: 2, maxHp: 1000, skillId: [10000] },
    { livingId: 0, side: 2, maxHp: 1000, skillId: [65998] },
    { livingId: 202, side: 2, maxHp: 0, skillId: [65998] },
  ]);
  assert.equal(carriers.size, 0);
});

test('one twin dying while the other lives revives at 50% of max HP', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101],
    isAlive: (id) => id === 102,
  });
  assert.deepEqual(revives, [{ livingId: 101, reviveHp: 1500000 }]);
});

test('both twins dying in the same attack revives nobody', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101, 102],
    isAlive: () => false,
  });
  assert.deepEqual(revives, []);
});

test('a lone carrier with no partner never revives', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101],
    isAlive: () => false,
  });
  assert.deepEqual(revives, []);
});

test('a non-carrier dying revives nothing even with a living carrier', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [999],
    isAlive: (id) => id === 101 || id === 102,
  });
  assert.deepEqual(revives, []);
});

test('a partner on the other side does not count', () => {
  const carriers = symbiosisCarriersFromRoles([
    TWIN_A,
    { livingId: 103, side: 1, maxHp: 3000000, skillId: [65998] },
  ]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101],
    isAlive: (id) => id === 103,
  });
  assert.deepEqual(revives, []);
});

test('two carriers dying with a third alive both revive', () => {
  const third = { livingId: 103, side: 2, maxHp: 5000000, skillId: [65998] };
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B, third]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101, 102],
    isAlive: (id) => id === 103,
  });
  assert.deepEqual(revives, [
    { livingId: 101, reviveHp: 1500000 },
    { livingId: 102, reviveHp: 1500000 },
  ]);
});

test('the same death twice revives only once', () => {
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: [101, 101],
    isAlive: (id) => id === 102,
  });
  assert.deepEqual(revives, [{ livingId: 101, reviveHp: 1500000 }]);
});

test('carriers given as a plain array work the same as a Map', () => {
  const revives = resolveSymbiosisRevives({
    carriers: [{ livingId: 101, side: 2, maxHp: 3000000 }, { livingId: 102, side: 2, maxHp: 3000000 }],
    deaths: [102],
    isAlive: (id) => id === 101,
  });
  assert.deepEqual(revives, [{ livingId: 102, reviveHp: 1500000 }]);
});

// Round-deferred resolution (Cylon freeze fix, 2026-12-30): "the same
// turn" is a round, not one attack. Deaths accumulate during the round
// and resolve at the start of the next round.

test('round deaths: nothing is due while the round is still being fought', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  assert.deepEqual(takeDueSymbiosisRoundDeaths(state, 3), []);
  assert.deepEqual(state.deaths, [101]);
});

test('round deaths: deaths of a previous round are due once, then consumed', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  assert.deepEqual(takeDueSymbiosisRoundDeaths(state, 4), [101]);
  assert.deepEqual(takeDueSymbiosisRoundDeaths(state, 4), []);
  assert.deepEqual(state.deaths, []);
});

test('round deaths: a new round resets the accumulator', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  recordSymbiosisRoundDeaths(state, 4, [102]);
  assert.deepEqual(state, { round: 4, deaths: [102] });
});

test('round deaths: the same death twice in a round is recorded once', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  recordSymbiosisRoundDeaths(state, 3, [101, 102]);
  assert.deepEqual(state.deaths, [101, 102]);
});

test('round deaths: both twins dying in the same round revive nobody (the freeze)', () => {
  // The exact live freeze: twin A dies to the hero, twin B dies to the
  // guard later in the SAME round — two attacks, one round. Resolving
  // the deaths together at the next round, neither partner is alive, so
  // nobody revives and the victory check fires. The old per-attack
  // resolve revived A in the hero's attack (B still lived then), so the
  // fight could never end.
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]); // hero kills A
  recordSymbiosisRoundDeaths(state, 3, [102]); // guard kills B, same round
  const due = takeDueSymbiosisRoundDeaths(state, 4);
  assert.deepEqual(due, [101, 102]);
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: due,
    isAlive: () => false,
  });
  assert.deepEqual(revives, []);
});

test('round deaths: one twin dying in a round revives when its partner lives at the next round', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  const due = takeDueSymbiosisRoundDeaths(state, 4);
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  const revives = resolveSymbiosisRevives({
    carriers,
    deaths: due,
    isAlive: (id) => id === 102,
  });
  assert.deepEqual(revives, [{ livingId: 101, reviveHp: 1500000 }]);
});

test('round deaths: a twin that dies, revives and dies again revives again in the next round', () => {
  const state = createSymbiosisRoundState();
  recordSymbiosisRoundDeaths(state, 3, [101]);
  let due = takeDueSymbiosisRoundDeaths(state, 4);
  const carriers = symbiosisCarriersFromRoles([TWIN_A, TWIN_B]);
  assert.deepEqual(resolveSymbiosisRevives({
    carriers, deaths: due, isAlive: (id) => id === 102,
  }), [{ livingId: 101, reviveHp: 1500000 }]);
  // It dies again in round 4; the accumulator holds only round 4.
  recordSymbiosisRoundDeaths(state, 4, [101]);
  due = takeDueSymbiosisRoundDeaths(state, 5);
  assert.deepEqual(resolveSymbiosisRevives({
    carriers, deaths: due, isAlive: (id) => id === 102,
  }), [{ livingId: 101, reviveHp: 1500000 }]);
});
