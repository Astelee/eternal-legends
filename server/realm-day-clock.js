'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

function parseLaunchTime(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  const text = String(value || '').trim();
  if (!text) return 0;
  const parsed = Date.parse(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function realmDaySnapshot(launchAtValue, now = Date.now()) {
  const launchAtMs = parseLaunchTime(launchAtValue);
  const timestamp = Number.isSafeInteger(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const opened = launchAtMs > 0 && timestamp >= launchAtMs;
  const interval = opened ? Math.floor((timestamp - launchAtMs) / DAY_MS) : 0;
  const day = opened ? interval + 1 : 0;
  return {
    launchAtMs,
    serverDay: day,
    serverOpenTimeInterval: interval,
    dayStartedAtMs: opened ? launchAtMs + interval * DAY_MS : 0,
    nextDayAtMs: opened ? launchAtMs + (interval + 1) * DAY_MS : launchAtMs,
    elapsedMs: opened ? timestamp - launchAtMs : 0,
  };
}

function scheduleOccurrence(schedule = {}, now = Date.now()) {
  const startsAt = Number(schedule.starts_at ?? schedule.startsAt ?? schedule.startAtMs) || 0;
  const endsAt = Number(schedule.ends_at ?? schedule.endsAt ?? schedule.endAtMs) || 0;
  const timestamp = Number(now) || Date.now();
  if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) || startsAt <= 0 || endsAt <= startsAt) return null;
  const repeatDays = Math.max(0, Number(schedule.repeat_every_days ?? schedule.repeatEveryDays) || 0);
  const repeatCount = repeatDays > 0
    ? Math.max(1, Math.floor(Number(schedule.repeat_count ?? schedule.repeatCount) || 1)) : 1;
  let index = 0;
  if (repeatDays > 0 && timestamp >= startsAt) {
    index = Math.floor((timestamp - startsAt) / (repeatDays * DAY_MS));
  }
  if (index >= repeatCount) return { status: 'ended', index: repeatCount - 1, startsAt: startsAt + (repeatCount - 1) * repeatDays * DAY_MS, endsAt: endsAt + (repeatCount - 1) * repeatDays * DAY_MS };
  let occurrenceStart = startsAt + index * repeatDays * DAY_MS;
  let occurrenceEnd = endsAt + index * repeatDays * DAY_MS;
  if (timestamp < startsAt) return { status: 'upcoming', index: 0, startsAt, endsAt };
  if (timestamp > occurrenceEnd && index + 1 < repeatCount) {
    index += 1;
    occurrenceStart = startsAt + index * repeatDays * DAY_MS;
    occurrenceEnd = endsAt + index * repeatDays * DAY_MS;
    return { status: 'upcoming', index, startsAt: occurrenceStart, endsAt: occurrenceEnd };
  }
  return { status: timestamp <= occurrenceEnd ? 'active' : 'ended', index, startsAt: occurrenceStart, endsAt: occurrenceEnd };
}

module.exports = { DAY_MS, parseLaunchTime, realmDaySnapshot, scheduleOccurrence };
