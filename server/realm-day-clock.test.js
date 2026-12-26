'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS, realmDaySnapshot, scheduleOccurrence } = require('./realm-day-clock');

test('realm day clock starts on Day 1 and advances in elapsed 24-hour intervals', () => {
  const launchAt = Date.UTC(2026, 10, 23, 9, 0, 0);
  assert.deepEqual(realmDaySnapshot(launchAt, launchAt), {
    launchAtMs: launchAt,
    serverDay: 1,
    serverOpenTimeInterval: 0,
    dayStartedAtMs: launchAt,
    nextDayAtMs: launchAt + DAY_MS,
    elapsedMs: 0,
  });
  const dayTwo = realmDaySnapshot(launchAt, launchAt + DAY_MS + 1);
  assert.equal(dayTwo.serverDay, 2);
  assert.equal(dayTwo.serverOpenTimeInterval, 1);
});

test('realm day clock does not report a new server before its configured launch time', () => {
  const launchAt = Date.UTC(2026, 10, 23, 9, 0, 0);
  const snapshot = realmDaySnapshot(launchAt, launchAt - 1);
  assert.equal(snapshot.serverDay, 0);
  assert.equal(snapshot.serverOpenTimeInterval, 0);
  assert.equal(snapshot.nextDayAtMs, launchAt);
});

test('server-day event schedules return the current and next annual occurrences', () => {
  const launchAt = Date.UTC(2026, 10, 23, 9, 0, 0);
  const schedule = {
    starts_at: launchAt,
    ends_at: launchAt + 7 * DAY_MS - 1,
    repeat_every_days: 91,
    repeat_count: 4,
  };
  assert.deepEqual(scheduleOccurrence(schedule, launchAt), {
    status: 'active', index: 0, startsAt: launchAt, endsAt: launchAt + 7 * DAY_MS - 1,
  });
  assert.deepEqual(scheduleOccurrence(schedule, launchAt + 8 * DAY_MS), {
    status: 'upcoming', index: 1,
    startsAt: launchAt + 91 * DAY_MS,
    endsAt: launchAt + 98 * DAY_MS - 1,
  });
  assert.equal(scheduleOccurrence(schedule, launchAt + 365 * DAY_MS).status, 'ended');
});
