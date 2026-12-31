'use strict';

// Brasília game time: the server runs in UTC (Railway EU West) and Diego
// plays in Brasília (America/Sao_Paulo, UTC-3). Every wall-clock the game
// shows or schedules by is Brasília time.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BRASILIA_TIMEZONE,
  brasiliaParts,
  brasiliaOffsetMinutes,
  brasiliaWallClockToUtcMs,
  brasiliaDayKey,
  brasiliaWeekKey,
  brasiliaWallClockString,
  dayStartAtResetBrasilia,
  weekStartAtResetBrasilia,
  brasiliaTimeTodayMs,
} = require('./game-time');

// 2026-12-31 00:00 Brasília == 2026-12-31T03:00:00Z (Thursday).
const THU_MIDNIGHT_BR = Date.UTC(2026, 11, 31, 3, 0, 0);
// 2026-12-28 00:00 Brasília == 2026-12-28T03:00:00Z (Monday).
const MON_MIDNIGHT_BR = Date.UTC(2026, 11, 28, 3, 0, 0);
// 2026-12-27 00:00 Brasília == 2026-12-27T03:00:00Z (Sunday).
const SUN_MIDNIGHT_BR = Date.UTC(2026, 11, 27, 3, 0, 0);

test('Brasília is America/Sao_Paulo, UTC-3 (no DST)', () => {
  assert.equal(BRASILIA_TIMEZONE, 'America/Sao_Paulo');
  assert.equal(brasiliaOffsetMinutes(THU_MIDNIGHT_BR), -180);
  assert.equal(brasiliaOffsetMinutes(Date.UTC(2026, 5, 15, 12, 0, 0)), -180);
});

test('brasiliaParts reads the Brasília wall-clock, not UTC', () => {
  const p = brasiliaParts(THU_MIDNIGHT_BR);
  assert.deepEqual(p, { year: 2026, month: 12, day: 31, hour: 0, minute: 0, second: 0, weekday: 4 });
  // 03:09 UTC == 00:09 Brasília (the server time Diego saw in the print).
  const p2 = brasiliaParts(Date.UTC(2026, 11, 31, 3, 9, 0));
  assert.equal(p2.hour, 0);
  assert.equal(p2.minute, 9);
  assert.equal(brasiliaWallClockString(Date.UTC(2026, 11, 31, 3, 9, 0)), '2026-12-31 00:09:00');
});

test('brasiliaDayKey is the Brasília calendar day', () => {
  assert.equal(brasiliaDayKey(THU_MIDNIGHT_BR), '2026-12-31');
  // 02:59 UTC on Dec 31 is still Dec 30 in Brasília.
  assert.equal(brasiliaDayKey(Date.UTC(2026, 11, 31, 2, 59, 59)), '2026-12-30');
});

test('brasiliaWeekKey is the Monday of the current week (Brasília)', () => {
  // Thursday Dec 31 -> Monday Dec 28.
  assert.equal(brasiliaWeekKey(THU_MIDNIGHT_BR), '2026-12-28');
  // Monday Dec 28 00:00 Brasília starts a new week.
  assert.equal(brasiliaWeekKey(MON_MIDNIGHT_BR), '2026-12-28');
  // Sunday Dec 27 00:00 Brasília still belongs to the week of Mon Dec 21.
  assert.equal(brasiliaWeekKey(SUN_MIDNIGHT_BR), '2026-12-21');
  // Sunday Dec 27 23:59 Brasília still belongs to the week of Mon Dec 21.
  assert.equal(brasiliaWeekKey(Date.UTC(2026, 11, 28, 2, 59, 59)), '2026-12-21');
});

test('brasiliaWallClockToUtcMs converts Brasília wall-clock to UTC', () => {
  // 11:30 Brasília == 14:30 UTC.
  assert.equal(brasiliaWallClockToUtcMs(2026, 12, 31, 11, 30), Date.UTC(2026, 11, 31, 14, 30, 0));
  // 00:00 Brasília Monday == 03:00 UTC.
  assert.equal(brasiliaWallClockToUtcMs(2026, 12, 28, 0, 0), Date.UTC(2026, 11, 28, 3, 0, 0));
});

test('dayStartAtResetBrasilia is 05:00 Brasília (08:00 UTC)', () => {
  // 04:59 Brasília Dec 31 -> reset was 05:00 Brasília Dec 30 (08:00 UTC).
  assert.equal(dayStartAtResetBrasilia(Date.UTC(2026, 11, 31, 7, 59, 59)),
    Date.UTC(2026, 11, 30, 8, 0, 0));
  // 05:00 Brasília Dec 31 -> reset is now.
  assert.equal(dayStartAtResetBrasilia(Date.UTC(2026, 11, 31, 8, 0, 0)),
    Date.UTC(2026, 11, 31, 8, 0, 0));
  // 09:00 Brasília Dec 31 -> reset was 05:00 Brasília today (08:00 UTC).
  assert.equal(dayStartAtResetBrasilia(Date.UTC(2026, 11, 31, 12, 0, 0)),
    Date.UTC(2026, 11, 31, 8, 0, 0));
});

test('weekStartAtResetBrasilia is Monday 00:00 Brasília', () => {
  // Thursday Dec 31 -> Monday Dec 28 00:00 Brasília (03:00 UTC).
  assert.equal(weekStartAtResetBrasilia(THU_MIDNIGHT_BR), Date.UTC(2026, 11, 28, 3, 0, 0));
  // Sunday Dec 27 -> Monday Dec 21 00:00 Brasília.
  assert.equal(weekStartAtResetBrasilia(SUN_MIDNIGHT_BR), Date.UTC(2026, 11, 21, 3, 0, 0));
  // Monday Dec 28 00:00 Brasília exactly -> reset is now.
  assert.equal(weekStartAtResetBrasilia(MON_MIDNIGHT_BR), Date.UTC(2026, 11, 28, 3, 0, 0));
});

test('brasiliaTimeTodayMs gives the Brasília wall-clock today', () => {
  // 09:00 Brasília Dec 31 -> 11:30 Brasília today is 14:30 UTC.
  assert.equal(brasiliaTimeTodayMs(11, 30, Date.UTC(2026, 11, 31, 12, 0, 0)),
    Date.UTC(2026, 11, 31, 14, 30, 0));
  // 21:00 Brasília today is 00:00 UTC next day.
  assert.equal(brasiliaTimeTodayMs(21, 0, Date.UTC(2026, 11, 31, 12, 0, 0)),
    Date.UTC(2027, 0, 1, 0, 0, 0));
});
