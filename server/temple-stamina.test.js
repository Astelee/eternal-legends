'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  claimTempleStamina,
  parseTempleWindows,
  staminaCycleKey,
  templeStaminaSnapshot,
} = require('./temple-stamina');

const SCHEDULE = '12:00-14:00,40|17:00-19:00,40|21:00-23:00,40';
const localDate = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute, 0, 0);

test('parses the three stamina windows from the shipped Ultra release config', () => {
  assert.deepEqual(parseTempleWindows(SCHEDULE), [
    { pos: 1, startMinute: 720, endMinute: 840, stamina: 40 },
    { pos: 2, startMinute: 1020, endMinute: 1140, stamina: 40 },
    { pos: 3, startMinute: 1260, endMinute: 1380, stamina: 40 },
  ]);
  assert.deepEqual(parseTempleWindows('not-a-window'), []);
});

test('exposes a slot during its window, awards configured stamina, and persists one claim', () => {
  const now = localDate(26, 13);
  const initial = templeStaminaSnapshot(null, SCHEDULE, now);
  assert.equal(initial.status, '2,1,1');

  const claim = claimTempleStamina({
    state: initial.state,
    configValue: SCHEDULE,
    pos: 1,
    currentStamina: 100,
    maxStamina: 200,
    now,
  });
  assert.equal(claim.ok, true);
  assert.equal(claim.staminaAdded, 40);
  assert.equal(claim.staminaAfter, 140);
  assert.deepEqual(claim.state.claimedSlots, [1]);
  assert.equal(claim.status, '3,1,1');

  const duplicate = claimTempleStamina({
    state: claim.state,
    configValue: SCHEDULE,
    pos: 1,
    currentStamina: 140,
    maxStamina: 200,
    now,
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.reason, 'already-claimed');
});

test('missed windows remain claimable until the 05:00 local reset', () => {
  const now = localDate(26, 18);
  const snapshot = templeStaminaSnapshot(null, SCHEDULE, now);
  assert.equal(snapshot.status, '5,2,1');
  assert.equal(staminaCycleKey(localDate(27, 4, 59)), '2026-10-26');
  assert.equal(staminaCycleKey(localDate(27, 5)), '2026-10-27');

  const beforeReset = templeStaminaSnapshot({ dayKey: '2026-10-26', claimedSlots: [1] }, SCHEDULE,
    localDate(27, 2));
  assert.equal(beforeReset.status, '3,5,5');
  const afterReset = templeStaminaSnapshot(beforeReset.state, SCHEDULE, localDate(27, 5));
  assert.equal(afterReset.status, '1,1,1');
  assert.deepEqual(afterReset.state.claimedSlots, []);
});

test('consumes the window at full stamina without exceeding the cap', () => {
  const now = localDate(26, 13);
  const full = claimTempleStamina({
    state: null,
    configValue: SCHEDULE,
    pos: 1,
    currentStamina: 200,
    maxStamina: 200,
    now,
  });
  assert.equal(full.ok, true);
  assert.equal(full.staminaAdded, 0);
  assert.equal(full.staminaAfter, 200);
  assert.deepEqual(full.state.claimedSlots, [1]);
  assert.equal(full.status, '3,1,1');
});

test('rejects malformed positions without consuming a window', () => {
  const now = localDate(26, 13);
  const invalid = claimTempleStamina({
    state: null,
    configValue: SCHEDULE,
    pos: 4,
    currentStamina: 0,
    maxStamina: 200,
    now,
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid-slot');
});
