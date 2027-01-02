'use strict';

const { realmDaySnapshot } = require('./realm-day-clock');

const SEVEN_LOGIN_ROSTER_ELIGIBILITY = 'Native Open Server event type 131; re-anchored 2027-01-02 (Diego) to run 14 days from 2027-01-02 00:00 UTC (server Days 40-53) instead of realm Day 1, whose window ended 2026-12-07; each character progresses through two seven-day phases from its eligible login start.';

const STARTUP_DEFINITIONS = [
  {
    id: 'seven-day-sign-in',
    releaseTables: 't_s_sevensignin',
    coverage: 'Per-character login streak, daily claim state, and reward delivery.',
    timing: (event) => `Available from server Day ${event.startDay}; prelaunch characters without a saved cycle start at Day 1, and later characters start at creation.`,
  },
  {
    id: 'new-server-seven-day-login',
    releaseTables: 't_s_sevendaylogin',
    coverage: 'Native Open Server SevenLogin uses SUMACTIVE type 131, status/data replies, per-character claimed package IDs, and exact release package rewards across two phases.',
    timing: (event) => `Available from server Day ${event.startDay} for ${event.durationDays} days; each character progresses through two seven-day phases from its eligible login start.`,
  },
  {
    id: 'seven-day-targets',
    releaseTables: 't_s_seventarget / t_s_seventreasure',
    coverage: 'Level-gated daily tasks, progress, star milestones, and claim state.',
    timing: (event) => `Available from server Day ${event.startDay}; opens for each character at level 15, then runs its personal seven-day cycle.`,
  },
  {
    id: 'seven-day-gifts',
    releaseTables: 't_s_sevengiftbag',
    coverage: 'Level-gated daily gift packages with per-character purchase and claim state.',
    timing: (event) => `Available from server Day ${event.startDay}; opens for each character at level 15, then runs with that character's seven-day target cycle.`,
  },
];

function startupEventEntries(roster = {}, rowCounts = {}, serverDay = 0) {
  const events = Array.isArray(roster.startupEvents) ? roster.startupEvents : [];
  const byId = new Map(events.map((event) => [String(event && event.id || ''), event]));
  return STARTUP_DEFINITIONS.flatMap((definition) => {
    const event = byId.get(definition.id);
    if (!event) return [];
    const startDay = Math.max(1, Math.floor(Number(event.startDay) || 1));
    const durationDays = Math.max(1, Math.floor(Number(event.durationDays) || 7));
    const rows = Math.max(0, Math.floor(Number(rowCounts[definition.id]) || 0));
    const starts = Number(serverDay) >= startDay
      ? `Server Day ${startDay} startup · currently Day ${Math.max(0, Math.floor(Number(serverDay) || 0))}`
      : `Scheduled for server Day ${startDay}`;
    const timing = definition.timing({ ...event, startDay, durationDays });
    return [{
      id: definition.id,
      name: String(event.name || definition.id),
      startDay,
      durationDays,
      rows,
      rowLabel: 'release rows',
      coverage: definition.coverage,
      schedule: `Server Day ${startDay} · ${durationDays}-day new-server progression`,
      timing,
      availability: `${starts} · ${timing}`,
      statePolicy: String(event.statePolicy || 'Existing character progress and claim state are retained.'),
      source: definition.releaseTables,
      editable: false,
    }];
  });
}

module.exports = { startupEventEntries, applySevenLoginRosterStartDay, SEVEN_LOGIN_ROSTER_ELIGIBILITY };

// The SevenLogin window was re-anchored to 2027-01-02 (Diego); see
// server/new-server-seven-day-login.js (SEVEN_LOGIN_START_AT_MS). The Admin
// catalog derives its text from the roster file, but on Railway that file
// lives under the persistent /app/server/data volume: the entrypoint only
// copies seed files that are MISSING from the volume, so the volume's older
// copy (startDay 1) shadows the image's updated file (startDay 40) on every
// deploy. Call this after loading the roster so the catalog always reflects
// the live window, whatever the volume holds. The roster file itself is
// still updated, for local/dev and for the record. Returns the derived
// startDay (1 when the inputs are unusable).
function applySevenLoginRosterStartDay(roster, serverDayOneAt, sevenLoginStartAtMs) {
  const startDay = Math.max(1, Math.floor(Number(
    realmDaySnapshot(serverDayOneAt, sevenLoginStartAtMs).serverDay) || 1));
  const events = roster && Array.isArray(roster.startupEvents) ? roster.startupEvents : [];
  const entry = events.find((event) => event && event.id === 'new-server-seven-day-login');
  if (entry) {
    entry.startDay = startDay;
    entry.eligibility = SEVEN_LOGIN_ROSTER_ELIGIBILITY;
  }
  return startDay;
}
