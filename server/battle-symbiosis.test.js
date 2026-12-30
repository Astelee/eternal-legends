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
