'use strict';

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

module.exports = { startupEventEntries };
