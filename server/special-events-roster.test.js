'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSpecialEventsRoster } = require('./special-events-roster');

test('server calendar overrides the vanilla New Active window and can disable it', () => {
  const roster = createSpecialEventsRoster([{
    ActiveId: 1,
    TimeType: 4,
    StartTime: '2026-01-01 00:00:00',
    EndTime: '2026-12-31 23:59:59',
  }]);
  const startAtMs = Date.UTC(2026, 10, 23, 9, 0, 0);
  const endAtMs = startAtMs + 7 * 24 * 60 * 60 * 1000 - 1;
  const overrides = new Map([[1, { startAtMs, endAtMs }]]);
  assert.equal(roster.isActive(1, startAtMs - 1, overrides), false);
  assert.equal(roster.isActive(1, startAtMs, overrides), true);
  assert.equal(roster.isActive(1, endAtMs + 1, overrides), false);

  const canceled = new Map([[1, { startAtMs, endAtMs, disabled: true }]]);
  assert.equal(roster.isActive(1, startAtMs, canceled), false);
});

test('New Active overrides follow repeated server-day windows', () => {
  const roster = createSpecialEventsRoster([{ ActiveId: 10001, TimeType: 4 }]);
  const startAtMs = Date.UTC(2026, 10, 23, 9, 0, 0);
  const overrides = new Map([[10001, {
    starts_at: startAtMs,
    ends_at: startAtMs + 7 * 24 * 60 * 60 * 1000 - 1,
    repeat_every_days: 91,
    repeat_count: 4,
  }]]);
  assert.equal(roster.isActive(10001, startAtMs + 7 * 24 * 60 * 60 * 1000, overrides), false);
  assert.equal(roster.isActive(10001, startAtMs + 91 * 24 * 60 * 60 * 1000, overrides), true);
});
