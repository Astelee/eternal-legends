'use strict';

// Game time — every wall-clock the game shows or schedules by is Brasília
// (America/Sao_Paulo, UTC-3). The server runs on Railway (EU West) in UTC
// and Diego plays in Brasília; the in-game "Tempo de Servidor" used to show
// 3 hours ahead of his clock. Diego, 2026-12-31 ~00:13 -03: adjust the
// server time to Brasília. This module is the single source of Brasília
// time for: the server-time display (L_SYNC_TIME), the World Boss schedule
// (11:30 / 21:00 Brasília), the daily reset and the weekly reset
// (Monday 00:00 Brasília).
//
// America/Sao_Paulo has had no daylight saving since 2019, so it is a
// fixed UTC-3. The offset is still derived from Intl (not hardcoded) so a
// future DST reintroduction would be picked up instead of silently
// drifting; the tests pin the current -180 minutes.

const BRASILIA_TIMEZONE = 'America/Sao_Paulo';
const DAY_MS = 86_400_000;

// Daily reset hour (Brasília wall-clock). The sign-in day starts at 05:00,
// same hour as before — now 05:00 Brasília instead of 05:00 UTC.
const DAILY_RESET_HOUR_BRASILIA = 5;

const brasiliaFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BRASILIA_TIMEZONE,
  hour12: false,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
});

const WEEKDAY_NUMBERS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function pad2(value) {
  return String(value).padStart(2, '0');
}

// Brasília wall-clock parts for an instant. weekday: Mon=1 .. Sun=7.
function brasiliaParts(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const parts = {};
  for (const part of brasiliaFormatter.formatToParts(new Date(timestamp))) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    // Some runtimes report midnight as hour "24" with hour12:false.
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_NUMBERS[parts.weekday] || 0,
  };
}

// UTC offset of Brasília at an instant, in minutes (currently -180).
// Standard Intl technique: format the instant in the zone and in UTC and
// compare the two wall-clocks.
function brasiliaOffsetMinutes(nowMs = Date.now()) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const parts = brasiliaParts(timestamp);
  const asUTC = Date.UTC(parts.year, parts.month - 1, parts.day,
    parts.hour, parts.minute, parts.second);
  // asUTC is the Brasília wall-clock read as if it were UTC; the difference
  // to the real instant is the offset (negative = behind UTC).
  return Math.round((asUTC - timestamp) / 60000);
}

// Convert a Brasília wall-clock to a UTC timestamp (ms).
function brasiliaWallClockToUtcMs(year, month, day, hour = 0, minute = 0, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  // Brasília wall-clock = UTC + offset, so UTC = wall-clock - offset.
  return guess - brasiliaOffsetMinutes(guess) * 60000;
}

// 'YYYY-MM-DD' in Brasília.
function brasiliaDayKey(nowMs = Date.now()) {
  const p = brasiliaParts(nowMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

// 'YYYY-MM-DD' of the Monday starting the current week in Brasília.
// Weekly cycle: Monday 00:00 -> Sunday 24:00 (Brasília); the reset is
// Monday 00:00 (midnight Sunday turning to Monday). Diego, 2026-12-31.
function brasiliaWeekKey(nowMs = Date.now()) {
  const p = brasiliaParts(nowMs);
  const monday = new Date(Date.UTC(p.year, p.month - 1, p.day));
  monday.setUTCDate(monday.getUTCDate() - (p.weekday - 1));
  return monday.toISOString().slice(0, 10);
}

// 'YYYY-MM-DD HH:mm:ss' in Brasília (sv-SE format, as the client expects
// for sysCurtime).
function brasiliaWallClockString(nowMs = Date.now()) {
  const p = brasiliaParts(nowMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

// UTC timestamp (ms) of the most recent daily reset (05:00 Brasília).
// Same shape as daily-sign.dayStartAtReset, but in Brasília instead of UTC.
function dayStartAtResetBrasilia(timestamp = Date.now()) {
  const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now();
  const p = brasiliaParts(ts);
  let start = brasiliaWallClockToUtcMs(p.year, p.month, p.day, DAILY_RESET_HOUR_BRASILIA);
  if (start > ts) start -= DAY_MS;
  return start;
}

// UTC timestamp (ms) of the most recent weekly reset (Monday 00:00 Brasília).
function weekStartAtResetBrasilia(timestamp = Date.now()) {
  const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now();
  const weekKey = brasiliaWeekKey(ts);
  const [year, month, day] = weekKey.split('-').map(Number);
  return brasiliaWallClockToUtcMs(year, month, day, 0, 0, 0);
}

// UTC timestamp (ms) of a Brasília wall-clock time today (e.g. the World
// Boss opening at 11:30 Brasília). If that time already passed today, the
// caller decides whether to use it or roll to tomorrow.
function brasiliaTimeTodayMs(hours, minutes, nowMs = Date.now()) {
  const p = brasiliaParts(nowMs);
  return brasiliaWallClockToUtcMs(p.year, p.month, p.day, hours, minutes, 0);
}

module.exports = {
  BRASILIA_TIMEZONE,
  DAILY_RESET_HOUR_BRASILIA,
  brasiliaParts,
  brasiliaOffsetMinutes,
  brasiliaWallClockToUtcMs,
  brasiliaDayKey,
  brasiliaWeekKey,
  brasiliaWallClockString,
  dayStartAtResetBrasilia,
  weekStartAtResetBrasilia,
  brasiliaTimeTodayMs,
};
