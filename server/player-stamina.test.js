'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_STORED_STAMINA,
  NORMAL_STAMINA_CAP,
  STAMINA_REGEN_AMOUNT,
  STAMINA_REGEN_INTERVAL_MS,
  advancePlayerStamina,
} = require('./player-stamina');

test('normal recovery grants 20 stamina per full 30-minute interval, up to 120', () => {
  const startedAt = 1_000_000;
  const initial = advancePlayerStamina({ weary: 80, wearyRecoveryAt: startedAt }, startedAt);
  assert.equal(initial.stamina, 80);

  const beforeTick = advancePlayerStamina(
    initial.gameState,
    startedAt + STAMINA_REGEN_INTERVAL_MS - 1,
  );
  assert.equal(beforeTick.stamina, 80);

  const firstTick = advancePlayerStamina(
    beforeTick.gameState,
    startedAt + STAMINA_REGEN_INTERVAL_MS,
  );
  assert.equal(firstTick.stamina, 100);

  const capped = advancePlayerStamina(
    firstTick.gameState,
    startedAt + STAMINA_REGEN_INTERVAL_MS * 3,
  );
  assert.equal(capped.stamina, NORMAL_STAMINA_CAP);
  assert.equal(Object.hasOwn(capped.gameState, 'wearyRecoveryAt'), false);
});

test('recovery stays paused above 120 and starts a fresh interval after stamina drops below it', () => {
  const startedAt = 50_000;
  const paused = advancePlayerStamina(
    { weary: 5000, wearyRecoveryAt: startedAt },
    startedAt + STAMINA_REGEN_INTERVAL_MS * 10,
  );
  assert.equal(paused.stamina, MAX_STORED_STAMINA);
  assert.equal(Object.hasOwn(paused.gameState, 'wearyRecoveryAt'), false);

  const afterSpend = advancePlayerStamina({ ...paused.gameState, weary: 100 },
    startedAt + STAMINA_REGEN_INTERVAL_MS * 10);
  assert.equal(afterSpend.stamina, 100);
  assert.equal(afterSpend.gameState.wearyRecoveryAt,
    startedAt + STAMINA_REGEN_INTERVAL_MS * 10);
});

test('stamina is clamped to the 5,000 storage capacity without reducing valid overflow of 120', () => {
  const over = advancePlayerStamina({ weary: 9000 }, 1234);
  assert.equal(over.stamina, 5000);

  const legacy = advancePlayerStamina({ weary: 200 }, 1234);
  assert.equal(legacy.stamina, 200);
  assert.equal(Object.hasOwn(legacy.gameState, 'wearyRecoveryAt'), false);
});

test('missing stamina starts at the normal 120-point cap', () => {
  const now = 7_654_321;
  const result = advancePlayerStamina({}, now);
  assert.equal(result.stamina, 120);
  assert.equal(result.gameState.wearyRecoveryAt, undefined);
});
