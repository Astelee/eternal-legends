'use strict';

const { scheduleOccurrence } = require('./realm-day-clock');

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function formatLocalDateTime(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function parseAbsoluteTime(value) {
  const text = String(value || '').trim();
  if (!text) return 0;
  const parsed = Date.parse(text.includes('T') ? text : text.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseMonthlyDayTime(value) {
  const match = String(value || '').trim().match(/^(\d{1,2})\|(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  return { day: Number(match[1]), hour: Number(match[2]), minute: Number(match[3]), second: Number(match[4]) };
}

function monthlyTimeWindow(row, now) {
  const start = parseMonthlyDayTime(row.StartTime);
  const end = parseMonthlyDayTime(row.EndTime);
  if (!start || !end) return null;
  const startAt = new Date(now);
  startAt.setDate(1);
  startAt.setHours(start.hour, start.minute, start.second, 0);
  startAt.setDate(start.day);
  const endAt = new Date(now);
  endAt.setDate(1);
  endAt.setHours(end.hour, end.minute, end.second, 999);
  endAt.setDate(end.day);
  if (endAt.getTime() < startAt.getTime()) {
    endAt.setMonth(endAt.getMonth() + 1);
  }
  return { startAtMs: startAt.getTime(), endAtMs: endAt.getTime() };
}

function activityWindow(row, now) {
  const timeType = int(row.TimeType);
  if (timeType === 1) return monthlyTimeWindow(row, now);
  if (timeType === 4) {
    const startAtMs = parseAbsoluteTime(row.StartTime);
    const endAtMs = parseAbsoluteTime(row.EndTime);
    return startAtMs && endAtMs ? { startAtMs, endAtMs } : null;
  }
  return null;
}

function createSpecialEventsRoster(activityRows = []) {
  const rowsById = new Map((Array.isArray(activityRows) ? activityRows : [])
    .map((row) => [int(row.ActiveId), row])
    .filter(([activeId]) => activeId > 0));
  const eventIds = [...rowsById.keys()];

  function snapshot(now = Date.now(), overrides = new Map()) {
    const timestamp = Number(now) || Date.now();
    const infos = eventIds.map((activeId) => {
      const row = rowsById.get(activeId);
      const override = overrides instanceof Map ? overrides.get(activeId) : null;
      const occurrence = override
        ? scheduleOccurrence(override, timestamp)
        : activityWindow(row, timestamp);
      const window = override
        ? occurrence && { startAtMs: Number(occurrence.startsAt) || 0, endAtMs: Number(occurrence.endsAt) || 0 }
        : occurrence;
      const active = Boolean(window && !override?.disabled
        && timestamp >= window.startAtMs && timestamp <= window.endAtMs
        // An Admin override carries a scheduleOccurrence status ('active' /
        // 'upcoming' / 'ended'); a release window has no status field, so the
        // window itself is the authority — within it the event is active.
        // (Before this, the check read occurrence.status on the release
        // window too, which is undefined, so Daily Recharge and the Lord
        // Privilege Card could never be active and their claims/purchases
        // were always rejected.)
        && (!override || occurrence.status === 'active'));
      return {
        activeId,
        state: active ? 2 : 4,
        startTime: window ? formatLocalDateTime(window.startAtMs) : '',
        endTime: window ? formatLocalDateTime(window.endAtMs) : '',
        stage: 1,
      };
    });
    return {
      eventIds,
      activeEventIds: infos.filter((info) => info.state === 2).map((info) => info.activeId),
      infos,
    };
  }

  function isActive(activeId, now = Date.now(), overrides = new Map()) {
    return snapshot(now, overrides).activeEventIds.includes(int(activeId));
  }

  return { eventIds, isActive, snapshot };
}

module.exports = { createSpecialEventsRoster };
