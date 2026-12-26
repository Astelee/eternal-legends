'use strict';

const SOCKET_COUNT = 4;

function boundedSocketCount(value, fallback = 0) {
  const parsed = Number(value);
  const count = Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
  return Math.max(0, Math.min(SOCKET_COUNT, count));
}

function baseLockedSocketCount(template) {
  return boundedSocketCount(template && template.Property1);
}

function lockedSocketCount(item, template) {
  const baseLocked = baseLockedSocketCount(template);
  if (item && item.socketCountModel === 'locked') {
    return boundedSocketCount(item.socketCount, baseLocked);
  }
  if (!item || item.socketCount == null) return baseLocked;

  // Older blacksmith code treated Property1 as an open count and increased
  // socketCount for each drill. The shipped client treats Property1 as the
  // number of leading locked holes, so translate that legacy value back into
  // the number of locks before using it.
  const legacyCount = boundedSocketCount(item.socketCount, baseLocked);
  const legacyDrills = Math.max(0, legacyCount - baseLocked);
  return boundedSocketCount(baseLocked - legacyDrills, baseLocked);
}

function socketValue(item, template, index) {
  if (!Number.isInteger(index) || index < 1 || index > SOCKET_COUNT) return -1;
  const key = `join_${index}`;
  if (item && item[key] != null) {
    const parsed = Number(item[key]);
    return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
  }
  return index <= lockedSocketCount(item, template) ? -1 : 0;
}

module.exports = {
  SOCKET_COUNT,
  baseLockedSocketCount,
  lockedSocketCount,
  socketValue,
};
