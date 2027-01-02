'use strict';

const { grantVipPackItem, parsePackItems } = require('./vip-system');

const MAX_SIGN_IN_DAYS = 7;

function validTimestamp(value) {
  const timestamp = Number(value);
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : 0;
}

function utcDateStart(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function normalizeSignInState(gameState = {}, accountCreatedAt = 0, now = Date.now(), serverDayOneAtMs = 0) {
  const source = gameState.sevenSignIn && typeof gameState.sevenSignIn === 'object'
    ? gameState.sevenSignIn : {};
  const nowMs = validTimestamp(now) || Date.now();
  const savedStart = validTimestamp(source.startTimeMs);
  const createdAt = validTimestamp(accountCreatedAt);
  const serverDayOneAt = validTimestamp(serverDayOneAtMs);
  const firstEligibleAt = Math.max(createdAt, serverDayOneAt);
  const startTimeMs = savedStart || (firstEligibleAt && firstEligibleAt <= nowMs ? firstEligibleAt : nowMs);
  const claimedDays = Math.max(0, Math.floor(Number(source.rewardSite) || 0)) & 0xfe;
  const elapsedDays = Math.floor((utcDateStart(nowMs) - utcDateStart(startTimeMs)) / 86_400_000);
  const days = Math.max(1, Math.min(MAX_SIGN_IN_DAYS, elapsedDays + 1));
  return {
    state: { startTimeMs, rewardSite: claimedDays },
    days,
    // Days since the sign-in window opened (UTC dates). The board is open
    // on days 1-7 (elapsedDays 0-6); on elapsedDays 7 the 7-day window is
    // over. Exposed so PlayerMsg can carry isSignOpen (see below).
    elapsedDays,
  };
}

// Whether the native client should show the seven-day sign-in board.
// The client only adds the "SevenLogin" tab to the Welfare window (and
// only requests the board, 8790) when PlayerMsg.isSignOpen is true; the
// server never sent that field, so it defaulted to false and the board was
// invisible even though the claim handler works. The window is the official
// 7-day per-character window from account creation (or the realm Day 1,
// whichever is later), matching normalizeSignInState above.
function isSevenSignInOpen(account, rewardRows = [], now = Date.now(), serverDayOneAtMs = 0) {
  if (!account || typeof account !== 'object') return false;
  const normalized = normalizeSignInState(account.gameState || {}, account.createdAt, now, serverDayOneAtMs);
  return normalized.elapsedDays >= 0 && normalized.elapsedDays < MAX_SIGN_IN_DAYS;
}

function sevenSignInInfo(account, rewardRows = [], now = Date.now(), serverDayOneAtMs = 0) {
  if (!account || typeof account !== 'object') return null;
  const normalized = normalizeSignInState(account.gameState || {}, account.createdAt, now, serverDayOneAtMs);
  const rows = (Array.isArray(rewardRows) ? rewardRows : [])
    .filter((row) => Number.isInteger(Number(row && row.Day))
      && Number(row.Day) >= 1 && Number(row.Day) <= MAX_SIGN_IN_DAYS
      && parsePackItems(row.Item))
    .sort((left, right) => Number(left.Day) - Number(right.Day));
  return {
    state: normalized.state,
    response: {
      startTime: Math.floor(normalized.state.startTimeMs / 1000),
      days: normalized.days,
      rewardSite: normalized.state.rewardSite,
      rewardInfo: rows.map((row) => ({ days: Number(row.Day), item: String(row.Item) })),
    },
  };
}

function claimSevenSignIn(account, dayValue, rewardRows = [], {
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  serverDayOneAtMs = 0,
} = {}) {
  const day = Number(dayValue);
  if (!account || !Number.isInteger(day) || day < 1 || day > MAX_SIGN_IN_DAYS) {
    return { ok: false, reason: 'invalid-day' };
  }
  const normalized = normalizeSignInState(account.gameState || {}, account.createdAt, now, serverDayOneAtMs);
  if (day > normalized.days) return { ok: false, reason: 'day-locked', days: normalized.days };
  const bit = 1 << day;
  if (normalized.state.rewardSite & bit) return { ok: false, reason: 'already-claimed' };

  const row = (Array.isArray(rewardRows) ? rewardRows : []).find((entry) => Number(entry.Day) === day);
  const rewards = row && parsePackItems(row.Item);
  if (!rewards) return { ok: false, reason: 'reward-not-configured' };

  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((item) => ({ ...item })) : [],
      mailbox: Array.isArray(account.gameState && account.gameState.mailbox)
        ? account.gameState.mailbox.map((mail) => ({
          ...mail,
          attachments: Array.isArray(mail.attachments)
            ? mail.attachments.map((attachment) => ({ ...attachment })) : [],
        })) : [],
    },
  };
  const deliveries = [];
  for (const reward of rewards) {
    const delivery = grantVipPackItem(working, reward, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return { ...delivery, reason: delivery.reason || 'reward-delivery-failed' };
    deliveries.push(delivery);
  }

  // Item delivery can replace gameState. Re-read it before committing the
  // claim bit so inventory, currency, and mailbox changes stay together.
  working.gameState.sevenSignIn = {
    ...normalized.state,
    rewardSite: normalized.state.rewardSite | bit,
  };
  account.gameState = working.gameState;
  return {
    ok: true,
    day,
    days: normalized.days,
    rewardSite: working.gameState.sevenSignIn.rewardSite,
    deliveries,
  };
}

module.exports = {
  MAX_SIGN_IN_DAYS,
  isSevenSignInOpen,
  normalizeSignInState,
  sevenSignInInfo,
  claimSevenSignIn,
};
