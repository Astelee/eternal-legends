'use strict';

const STAMINA_CYCLE_RESET_HOUR = 5;
const DEFAULT_SLOT_STATUS = '1';
const CLAIMABLE_SLOT_STATUSES = new Set(['2', '5']);

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function staminaCycleStart(now = new Date()) {
  const start = new Date(now);
  start.setHours(STAMINA_CYCLE_RESET_HOUR, 0, 0, 0);
  if (now < start) start.setDate(start.getDate() - 1);
  return start;
}

function staminaCycleKey(now = new Date()) {
  return localDateKey(staminaCycleStart(now));
}

function parseTempleWindows(configValue) {
  if (typeof configValue !== 'string') return [];
  return configValue.split('|').map((segment, index) => {
    const [period, amountText] = segment.split(',');
    const [startText, endText] = String(period || '').split('-');
    const parseMinute = (value) => {
      const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
      if (!match) return null;
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      return hour <= 23 && minute <= 59 ? hour * 60 + minute : null;
    };
    const startMinute = parseMinute(startText);
    const endMinute = parseMinute(endText);
    const stamina = Number(amountText);
    if (startMinute === null || endMinute === null || endMinute <= startMinute
      || !Number.isFinite(stamina) || stamina <= 0) return null;
    return { pos: index + 1, startMinute, endMinute, stamina: Math.floor(stamina) };
  }).filter(Boolean);
}

function normalizeTempleStaminaState(state, now = new Date()) {
  const dayKey = staminaCycleKey(now);
  const sameDay = state && state.dayKey === dayKey;
  const claimedSlots = sameDay && Array.isArray(state.claimedSlots)
    ? [...new Set(state.claimedSlots.map(Number).filter((pos) => Number.isInteger(pos) && pos > 0))]
    : [];
  return { dayKey, claimedSlots };
}

function windowTimestamps(cycleStart, window) {
  const start = new Date(cycleStart);
  start.setHours(Math.floor(window.startMinute / 60), window.startMinute % 60, 0, 0);
  const end = new Date(cycleStart);
  end.setHours(Math.floor(window.endMinute / 60), window.endMinute % 60, 0, 0);
  return { start, end };
}

function templeStaminaSnapshot(state, configValue, now = new Date()) {
  const normalized = normalizeTempleStaminaState(state, now);
  const current = now instanceof Date ? now : new Date(now);
  const cycleStart = staminaCycleStart(current);
  const claimed = new Set(normalized.claimedSlots);
  const status = parseTempleWindows(configValue).map((window) => {
    if (claimed.has(window.pos)) return '3';
    const { start, end } = windowTimestamps(cycleStart, window);
    if (current >= start && current < end) return '2';
    if (current >= end) return '5';
    return DEFAULT_SLOT_STATUS;
  }).join(',');
  return { state: normalized, status };
}

function claimTempleStamina({ state, configValue, pos, currentStamina, maxStamina, now = new Date() } = {}) {
  const snapshot = templeStaminaSnapshot(state, configValue, now);
  const windows = parseTempleWindows(configValue);
  const slot = windows.find((window) => window.pos === Number(pos));
  if (!slot) return { ok: false, reason: 'invalid-slot', ...snapshot };
  const slotStatus = snapshot.status.split(',')[slot.pos - 1];
  if (!CLAIMABLE_SLOT_STATUSES.has(slotStatus)) {
    return { ok: false, reason: slotStatus === '3' ? 'already-claimed' : 'not-available', ...snapshot };
  }
  const capacity = Math.max(0, Math.floor(Number(maxStamina) || 0));
  const stamina = Math.min(capacity, Math.max(0, Math.floor(Number(currentStamina) || 0)));
  const staminaAdded = Math.min(slot.stamina, capacity - stamina);
  const nextState = {
    ...snapshot.state,
    claimedSlots: [...snapshot.state.claimedSlots, slot.pos],
  };
  const nextSnapshot = templeStaminaSnapshot(nextState, configValue, now);
  return {
    ok: true,
    reason: null,
    state: nextSnapshot.state,
    status: nextSnapshot.status,
    slot,
    staminaBefore: stamina,
    staminaAfter: stamina + staminaAdded,
    staminaAdded,
  };
}

module.exports = {
  CLAIMABLE_SLOT_STATUSES,
  STAMINA_CYCLE_RESET_HOUR,
  claimTempleStamina,
  normalizeTempleStaminaState,
  parseTempleWindows,
  staminaCycleKey,
  templeStaminaSnapshot,
};
