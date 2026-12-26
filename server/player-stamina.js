'use strict';

const MAX_STORED_STAMINA = 5000;
const NORMAL_STAMINA_CAP = 120;
const STAMINA_REGEN_AMOUNT = 20;
const STAMINA_REGEN_INTERVAL_MS = 30 * 60 * 1000;

function advancePlayerStamina(gameState, nowMs = Date.now()) {
  const next = { ...(gameState || {}) };
  const now = Number.isFinite(Number(nowMs)) ? Math.max(0, Math.floor(Number(nowMs))) : Date.now();
  const raw = Number(next.weary);
  let stamina = next.weary === null || next.weary === undefined || !Number.isFinite(raw)
    ? NORMAL_STAMINA_CAP
    : Math.max(0, Math.min(MAX_STORED_STAMINA, Math.floor(raw)));
  const previousStamina = next.weary;
  let recoveryAt = Number(next.wearyRecoveryAt);

  if (stamina >= NORMAL_STAMINA_CAP) {
    // Extra stamina pauses natural recovery. Clearing the anchor prevents
    // time spent above the normal cap from turning into a free catch-up tick.
    if (next.wearyRecoveryAt !== undefined) delete next.wearyRecoveryAt;
  } else if (!Number.isFinite(recoveryAt) || recoveryAt < 0 || recoveryAt > now) {
    // Missing timestamps start a fresh interval; they never grant retroactive
    // stamina after a restart or a spend that crossed below the normal cap.
    next.wearyRecoveryAt = now;
  } else {
    const intervals = Math.floor((now - recoveryAt) / STAMINA_REGEN_INTERVAL_MS);
    if (intervals > 0) {
      const recovered = Math.min(
        NORMAL_STAMINA_CAP - stamina,
        intervals * STAMINA_REGEN_AMOUNT,
      );
      stamina += recovered;
      if (stamina >= NORMAL_STAMINA_CAP) {
        delete next.wearyRecoveryAt;
      } else {
        next.wearyRecoveryAt = recoveryAt + intervals * STAMINA_REGEN_INTERVAL_MS;
      }
    }
  }

  next.weary = stamina;
  return {
    gameState: next,
    stamina,
    changed: previousStamina !== stamina
      || previousStamina === null
      || previousStamina === undefined
      || next.wearyRecoveryAt !== gameState?.wearyRecoveryAt,
  };
}

module.exports = {
  MAX_STORED_STAMINA,
  NORMAL_STAMINA_CAP,
  STAMINA_REGEN_AMOUNT,
  STAMINA_REGEN_INTERVAL_MS,
  advancePlayerStamina,
};
