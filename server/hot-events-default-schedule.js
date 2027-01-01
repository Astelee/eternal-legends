'use strict';

// Default Hot Events calendar schedule.
//
// The Hot Events panel is server-fed: a release group or official event only
// appears in the game client when the Admin calendar holds a scheduled row
// for its source_active_id with an active occurrence window. The release
// catalog carries the package offers but no activation window, so a fresh
// realm ships with an empty Hot Events panel. These rows are the local
// default schedule: they are inserted on first startup (only when no row
// with that source_active_id exists, so an Admin edit or cancellation is
// never overwritten) and keep the implemented events visible.
//
// Window choice (documented, 2027-01-01): each event runs in 30-day
// occurrences that repeat every 30 days, 12 times — monthly cycles for a
// year. Claims and purchase limits are cycle-scoped (CalendarCycleKey), so
// every month is a fresh cycle. The 30-day occurrence matches the monthly
// cadence the server already uses for Daily Recharge (days 1-14) and the
// realm 30-day month. rewards_json is '[]': the events show their
// release/official packages only; no extra local reward is invented.
// The Admin calendar can edit, cancel, or replace any of these rows.
//
// Deliberately NOT seeded here:
// - Golden Tree / Solar Divine Tree: Diego decides the prizes first.
// - Angel's Blessing: no local payment entitlements, wish pools, or
//   settlement contract exist.
// - Arcane Feast: it has its own native route-142 panel, not a generic
//   Hot Events row.

const {
  OFFICIAL_EVENT_REFERENCES,
  OFFICIAL_HOT_EVENTS,
  OFFICIAL_HOT_EVENT_RULES,
  officialHotEventSourceId,
} = require('./official-hot-events');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_STARTS_AT = Date.UTC(2027, 0, 1);
const DEFAULT_DURATION_DAYS = 30;
const DEFAULT_REPEAT_EVERY_DAYS = 30;
const DEFAULT_REPEAT_COUNT = 12;

function defaultWindow() {
  const startsAt = DEFAULT_STARTS_AT;
  const endsAt = startsAt + DEFAULT_DURATION_DAYS * DAY_MS - 1;
  return {
    startsAt,
    endsAt,
    repeatEveryDays: DEFAULT_REPEAT_EVERY_DAYS,
    repeatCount: DEFAULT_REPEAT_COUNT,
  };
}

// Release package groups that the client feed can show (calendarManaged).
// Issue order follows the feed's numeric sort, so the cycle number matches
// the title the client displays. Issues 301-303 of Covenant Gifts have no
// package rows in t_s_activitygiftpackage and are not seeded.
const RELEASE_GROUPS = Object.freeze([
  { sourceActiveId: 'local-hot-wish-recruitment-1', name: 'Wish Recruitment Gifts · Cycle 1' },
  { sourceActiveId: 'local-hot-wish-recruitment-2', name: 'Wish Recruitment Gifts · Cycle 2' },
  { sourceActiveId: 'local-hot-wish-recruitment-3', name: 'Wish Recruitment Gifts · Cycle 3' },
  { sourceActiveId: 'local-hot-wish-recruitment-4', name: 'Wish Recruitment Gifts · Cycle 4' },
  { sourceActiveId: 'local-hot-covenant-gifts-1', name: 'Covenant Gifts · Cycle 1' },
  { sourceActiveId: 'local-hot-covenant-gifts-2', name: 'Covenant Gifts · Cycle 2' },
  { sourceActiveId: 'local-hot-covenant-gifts-3', name: 'Covenant Gifts · Cycle 3' },
  { sourceActiveId: 'local-hot-covenant-gifts-101', name: 'Covenant Gifts · Cycle 4' },
  { sourceActiveId: 'local-hot-covenant-gifts-102', name: 'Covenant Gifts · Cycle 5' },
  { sourceActiveId: 'local-hot-covenant-gifts-103', name: 'Covenant Gifts · Cycle 6' },
]);

const RELEASE_GROUP_DESCRIPTION = 'Default local schedule · release offers available during the window.';

function defaultHotEventCalendarRows() {
  const window = defaultWindow();
  const rows = RELEASE_GROUPS.map((group) => ({
    name: group.name,
    description: RELEASE_GROUP_DESCRIPTION,
    source_active_id: group.sourceActiveId,
    starts_at: window.startsAt,
    ends_at: window.endsAt,
    repeat_every_days: window.repeatEveryDays,
    repeat_count: window.repeatCount,
  }));
  const referenceDetail = new Map(OFFICIAL_EVENT_REFERENCES.map((entry) => [entry[0], entry[3]]));
  for (const reference of OFFICIAL_HOT_EVENTS) {
    const rules = OFFICIAL_HOT_EVENT_RULES[reference.id] || {};
    if (rules.nativePanelOnly) continue;
    if (!Array.isArray(rules.packages) || rules.packages.length === 0) continue;
    rows.push({
      name: reference.name,
      description: String(referenceDetail.get(reference.id) || reference.name).slice(0, 500),
      source_active_id: officialHotEventSourceId(reference.id),
      starts_at: window.startsAt,
      ends_at: window.endsAt,
      repeat_every_days: window.repeatEveryDays,
      repeat_count: window.repeatCount,
    });
  }
  return rows;
}

module.exports = {
  DEFAULT_STARTS_AT,
  DEFAULT_DURATION_DAYS,
  DEFAULT_REPEAT_EVERY_DAYS,
  DEFAULT_REPEAT_COUNT,
  defaultHotEventCalendarRows,
  defaultWindow,
};
