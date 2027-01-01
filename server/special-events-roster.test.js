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

test('release windows are active without an Admin override', () => {
  // TimeType 1 (monthly, days 1-14): the Daily Recharge release window.
  const monthly = createSpecialEventsRoster([{
    ActiveId: 1,
    TimeType: 1,
    StartTime: '1|00:00:00',
    EndTime: '14|23:59:59',
  }]);
  assert.equal(monthly.isActive(1, Date.UTC(2027, 0, 5, 12, 0, 0)), true);
  assert.equal(monthly.isActive(1, Date.UTC(2027, 0, 20, 12, 0, 0)), false);
  assert.equal(monthly.isActive(1, Date.UTC(2026, 11, 31, 12, 0, 0)), false);
  assert.deepEqual(monthly.snapshot(Date.UTC(2027, 0, 5, 12, 0, 0)).activeEventIds, [1]);

  // TimeType 4 (absolute window): the Lord Privilege Card release window.
  const absolute = createSpecialEventsRoster([{
    ActiveId: 10001,
    TimeType: 4,
    StartTime: '2026-06-01 00:00:00',
    EndTime: '2036-06-30 23:59:59',
  }]);
  assert.equal(absolute.isActive(10001, Date.UTC(2027, 0, 1, 6, 23, 24)), true);
  assert.equal(absolute.isActive(10001, Date.UTC(2026, 4, 31, 12, 0, 0)), false);
  assert.equal(absolute.isActive(10001, Date.UTC(2036, 6, 1, 0, 0, 0)), false);
});
