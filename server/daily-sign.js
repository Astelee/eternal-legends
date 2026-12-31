'use strict';

const { grantVipPackItem } = require('./vip-system');
const {
  brasiliaParts,
  brasiliaWallClockToUtcMs,
  dayStartAtResetBrasilia,
} = require('./game-time');

const DAY_MS = 86_400_000;
const SIGN_RESET_HOUR = 5;

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

// The daily reset (05:00) is in Brasília time, not UTC. Diego, 2026-12-31:
// the server time is Brasília (America/Sao_Paulo, UTC-3). The reset hour
// is unchanged (05:00) — only the timezone moved, so it is now 08:00 UTC.
function dayStartAtReset(timestamp) {
  return dayStartAtResetBrasilia(timestamp);
}

function localCalendarDayDifference(startTimestamp, endTimestamp) {
  const start = new Date(startTimestamp);
  const end = new Date(endTimestamp);
  const startDay = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const endDay = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return Math.round((endDay - startDay) / DAY_MS);
}

function normalizeStartAtReset(timestamp) {
  // The 05:00 reset on the Brasília calendar day of the timestamp.
  const p = brasiliaParts(timestamp);
  return brasiliaWallClockToUtcMs(p.year, p.month, p.day, SIGN_RESET_HOUR);
}

function signDayRows(conditionRows = []) {
  return (Array.isArray(conditionRows) ? conditionRows : [])
    .filter((row) => Number(row && row.CondictionType) === 17
      && Array.isArray(row.Para1) && Number.isInteger(Number(row.Para1[0]))
      && Number(row.Para1[0]) > 0)
    .sort((left, right) => Number(left.Para1[0]) - Number(right.Para1[0]));
}

function signMilestoneRows(conditionRows = []) {
  return (Array.isArray(conditionRows) ? conditionRows : [])
    .filter((row) => Number(row && row.CondictionType) === 63
      && Array.isArray(row.Para1) && Number.isInteger(Number(row.Para1[0]))
      && Number(row.Para1[0]) > 0)
    .sort((left, right) => Number(left.Para1[0]) - Number(right.Para1[0]));
}

function normalizeRewardState(value, milestoneCount) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  return Array.from({ length: milestoneCount }, (_, index) => (
    Number(raw[index]) === 1 ? 1 : 0
  )).join(',');
}

function popcount(value) {
  let bits = value >>> 0;
  let count = 0;
  while (bits) {
    bits &= bits - 1;
    count += 1;
  }
  return count;
}

function normalizeDailySignState(gameState = {}, conditionRows = [], now = Date.now()) {
  const rows = signDayRows(conditionRows);
  const milestones = signMilestoneRows(conditionRows);
  const maxDays = rows.length;
  const nowMs = Number.isSafeInteger(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const todayStart = dayStartAtReset(nowMs);
  const source = gameState.dailySign && typeof gameState.dailySign === 'object'
    ? gameState.dailySign : {};
  let startTimeMs = int(source.startTimeMs, 0);
  let signSite = Math.max(0, int(source.signSite, 0));
  const reissueNum = Math.max(0, int(source.reissueNum, 0));
  let rewardState = normalizeRewardState(source.rewardState, milestones.length);
  // Keep legacy cycle starts on the UTC 05:00 server reset boundary.
  if (startTimeMs) startTimeMs = normalizeStartAtReset(startTimeMs);
  if (!startTimeMs || startTimeMs > todayStart || !maxDays
    || localCalendarDayDifference(startTimeMs, todayStart) >= maxDays) {
    startTimeMs = todayStart;
    signSite = 0;
    rewardState = normalizeRewardState('', milestones.length);
  }
  const elapsedDays = Math.max(0, localCalendarDayDifference(startTimeMs, todayStart));
  const currentDayIndex = Math.min(Math.max(0, elapsedDays), Math.max(0, maxDays - 1));
  const validMask = maxDays >= 31 ? 0x7fffffff : (maxDays ? (1 << maxDays) - 1 : 0);
  signSite &= validMask;
  return {
    state: { startTimeMs, signSite, signTimes: popcount(signSite), reissueNum, rewardState },
    rows,
    currentDayIndex,
    maxDays,
    milestones,
  };
}

function signDateString(timestamp) {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day} 05:00:00`;
}

function dailySignInfo(account, conditionRows = [], now = Date.now()) {
  if (!account || typeof account !== 'object') return null;
  const normalized = normalizeDailySignState(account.gameState || {}, conditionRows, now);
  return {
    state: normalized.state,
    rows: normalized.rows,
    milestones: normalized.milestones,
    currentDayIndex: normalized.currentDayIndex,
    maxDays: normalized.maxDays,
    response: {
      signDate: signDateString(normalized.state.startTimeMs),
      signTimes: normalized.state.signTimes,
      signSite: normalized.state.signSite,
      reissueNum: normalized.state.reissueNum,
      rewardState: normalized.state.rewardState,
    },
  };
}

function claimDailySign(account, request, conditionRows = [], dropRows = [], {
  itemTemplates = new Map(),
  bagCapacity = 100,
  makeUpCost = 50,
  now = Date.now(),
} = {}) {
  if (!account || !request || typeof request !== 'object') return { ok: false, reason: 'invalid-request' };
  const info = dailySignInfo(account, conditionRows, now);
  if (!info || !info.maxDays) {
    return { ok: false, reason: 'sign-config-unavailable' };
  }
  const operation = int(request.optType, 0);
  if (operation !== 2 && operation !== 3) {
    return { ok: false, reason: 'unsupported-sign-operation', info };
  }
  const index = int(request.index, 0);
  const prizeSite = int(request.prizeSite, 0);
  if (index < 0 || prizeSite < 0) {
    return { ok: false, reason: 'invalid-sign-day', info };
  }
  // The cumulative sign-in panel sends the milestone threshold in prizeSite
  // and leaves index at its protobuf default (zero). Keep it out of the daily
  // calendar path, where the same field can otherwise look like a day index.
  if (operation === 2 && prizeSite > 0 && index === 0) {
    if (int(request.payType, 0) !== 0) return { ok: false, reason: 'unsupported-sign-payment', info };
    const milestoneIndex = info.milestones.findIndex((row) => Number(row.Para1[0]) === prizeSite);
    if (milestoneIndex < 0) return { ok: false, reason: 'sign-milestone-not-configured', info };
    if (info.state.signTimes < prizeSite) return { ok: false, reason: 'sign-milestone-not-reached', info };
    const claimed = info.state.rewardState.split(',').map(Number);
    if (claimed[milestoneIndex] === 1) return { ok: false, reason: 'sign-milestone-already-claimed', info };
    const condition = info.milestones[milestoneIndex];
    const drops = (Array.isArray(dropRows) ? dropRows : [])
      .filter((row) => Number(row && row.DropId) === Number(condition.DropId));
    if (drops.length !== 1) return { ok: false, reason: 'sign-reward-not-unambiguous', info };
    const drop = drops[0];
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
    const delivery = grantVipPackItem(working, {
      itemId: Number(drop.ItemId),
      count: Number(drop.Data),
      isBind: Number(drop.IsBind) === 1,
    }, itemTemplates, bagCapacity, now);
    if (!delivery.ok) return { ...delivery, info };
    claimed[milestoneIndex] = 1;
    working.gameState.dailySign = { ...info.state, rewardState: claimed.join(',') };
    account.gameState = working.gameState;
    return {
      ok: true,
      milestone: prizeSite,
      operation,
      payType: 0,
      cost: 0,
      delivery,
      info: dailySignInfo(account, conditionRows, now),
    };
  }
  if (index > 0 && prizeSite > 0) {
    return { ok: false, reason: 'invalid-sign-day', info };
  }
  // Both calendar clients send a one-based day: one uses `index`, the other
  // uses `prizeSite`. Zero is the protobuf default and means the current day
  // for check-in. For a no-argument make-up, choose the first missed day.
  const explicitDay = index || prizeSite;
  const today = info.currentDayIndex + 1;
  let day = explicitDay || today;
  if (operation === 2) {
    if (int(request.payType, 0) !== 0) return { ok: false, reason: 'unsupported-sign-payment', info };
    if (day !== today) return { ok: false, reason: 'sign-day-not-current', info };
  } else {
    const payType = int(request.payType, 0);
    if (payType !== 1 && payType !== 2) {
      // The client only sends payType 1/2 after the user confirms a paid
      // make-up. Free VIP attempts are unavailable unless the server has
      // explicitly provisioned a remaining reissue count.
      const freeAttempts = Math.max(0, int(info.state.reissueNum, 0));
      if (payType !== 0 || freeAttempts < 1) {
        return { ok: false, reason: 'unsupported-sign-payment', info };
      }
    }
    if (!explicitDay) {
      day = 0;
      for (let candidate = 1; candidate < today; candidate += 1) {
        const candidateBit = 1 << (info.rows.length - candidate);
        if (!(info.state.signSite & candidateBit)) {
          day = candidate;
          break;
        }
      }
      if (!day) return { ok: false, reason: 'no-missed-sign-day', info };
    }
    if (day >= today) return { ok: false, reason: 'make-up-only-missed-days', info };
  }
  if (day < 1 || day > info.maxDays) return { ok: false, reason: 'invalid-sign-day', info };
  const signBit = 1 << (info.rows.length - day);
  if (info.state.signSite & signBit) return { ok: false, reason: 'already-signed', info };
  const condition = info.rows.find((row) => Number(row.Para1[0]) === day);
  if (!condition) return { ok: false, reason: 'sign-reward-not-configured', info };
  const drops = (Array.isArray(dropRows) ? dropRows : [])
    .filter((row) => Number(row && row.DropId) === Number(condition.DropId));
  if (drops.length !== 1) return { ok: false, reason: 'sign-reward-not-unambiguous', info };
  const drop = drops[0];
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
  let cost = 0;
  const payType = int(request.payType, 0);
  if (operation === 3 && payType !== 0) {
    cost = Math.max(0, Math.floor(Number(makeUpCost) || 0));
    const state = working.gameState;
    const balens = Math.max(0, Math.floor(Number(state.balens ?? state.point) || 0));
    const boundBalens = Math.max(0, Math.floor(Number(state.boundBalens ?? state.giftToken) || 0));
    if (payType === 1 && balens < cost) return { ok: false, reason: 'insufficient-balens', info };
    if (payType === 2 && balens + boundBalens < cost) {
      return { ok: false, reason: 'insufficient-balens', info };
    }
    const fromBound = payType === 2 ? Math.min(boundBalens, cost) : 0;
    const fromBalens = cost - fromBound;
    if (state.boundBalens !== undefined) state.boundBalens = boundBalens - fromBound;
    if (state.giftToken !== undefined) state.giftToken = boundBalens - fromBound;
    if (state.balens !== undefined) state.balens = balens - fromBalens;
    if (state.point !== undefined) state.point = balens - fromBalens;
  }
  const delivery = grantVipPackItem(working, {
    itemId: Number(drop.ItemId),
    count: Number(drop.Data),
    isBind: Number(drop.IsBind) === 1,
  }, itemTemplates, bagCapacity, now);
  if (!delivery.ok) return { ...delivery, info };
  working.gameState.dailySign = {
    ...info.state,
    signSite: info.state.signSite | signBit,
    signTimes: info.state.signTimes + 1,
    ...(operation === 3 && payType === 0
      ? { reissueNum: Math.max(0, int(info.state.reissueNum, 0) - 1) } : {}),
  };
  account.gameState = working.gameState;
  const updatedInfo = dailySignInfo(account, conditionRows, now);
  return {
    ok: true,
    day,
    operation,
    payType,
    cost,
    delivery,
    info: updatedInfo,
  };
}

module.exports = {
  DAY_MS,
  SIGN_RESET_HOUR,
  dayStartAtReset,
  signDayRows,
  signMilestoneRows,
  normalizeDailySignState,
  dailySignInfo,
  claimDailySign,
};
