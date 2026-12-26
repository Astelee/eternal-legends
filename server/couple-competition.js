'use strict';

function nonNegativeInt(value) {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function parseMateShop(value) {
  return String(value || '').split('|').map((entry) => {
    const [templateId, price, maxCount, type] = entry.split(',').map((part) => Math.floor(Number(part)));
    if (![templateId, price, maxCount, type].every(Number.isSafeInteger)
      || templateId <= 0 || price < 0 || maxCount < 0) return null;
    return { templateId, price, maxCount, type };
  }).filter(Boolean);
}

function localDayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function parseClock(value, fallback) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fallback;
  return { hour, minute, text: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

function coupleCompetitionSchedule(now = Date.now(), dayConfig = 5, timeConfig = '20:00,21:00') {
  const day = Math.max(1, Math.min(7, Math.floor(Number(dayConfig) || 5)));
  const [startValue, endValue] = String(timeConfig || '').split(',');
  const startClock = parseClock(startValue, { hour: 20, minute: 0, text: '20:00' });
  const endClock = parseClock(endValue, { hour: 21, minute: 0, text: '21:00' });
  const current = new Date(Number(now) || Date.now());
  const currentWeekday = current.getDay() || 7;
  const daysUntilEvent = (day - currentWeekday + 7) % 7;
  const startAt = new Date(current.getFullYear(), current.getMonth(), current.getDate() + daysUntilEvent,
    startClock.hour, startClock.minute, 0, 0);
  const endAt = new Date(startAt.getFullYear(), startAt.getMonth(), startAt.getDate(),
    endClock.hour, endClock.minute, 0, 0);
  if (endAt <= startAt) endAt.setDate(endAt.getDate() + 1);
  if (Number(now) >= endAt.getTime()) {
    startAt.setDate(startAt.getDate() + 7);
    endAt.setDate(endAt.getDate() + 7);
  }
  const timestamp = Number(now) || Date.now();
  const isOpen = timestamp >= startAt.getTime() && timestamp < endAt.getTime();
  const eventDate = localDayKey(startAt);
  const eventId = Number(eventDate.replace(/-/g, '')) || 0;
  const openTime = `${startAt.toLocaleDateString('en-US', { weekday: 'short' })} ${startClock.text}`;
  return {
    eventId,
    eventKey: eventDate,
    startAt: startAt.getTime(),
    endAt: endAt.getTime(),
    openTime,
    isOpen,
    isOver: false,
    leftTime: Math.max(0, (isOpen ? endAt.getTime() : startAt.getTime()) - timestamp),
  };
}

function competitionStateFor(account) {
  const source = account && account.gameState && account.gameState.matelords;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { altarScore: 0, inspirLevel: 0, skills: {}, events: {} };
  }
  return {
    ...source,
    altarScore: nonNegativeInt(source.altarScore),
    inspirLevel: nonNegativeInt(source.inspirLevel),
    skills: source.skills && typeof source.skills === 'object' && !Array.isArray(source.skills)
      ? { ...source.skills } : {},
    events: source.events && typeof source.events === 'object' && !Array.isArray(source.events)
      ? { ...source.events } : {},
  };
}

function eventRecordFor(account, eventKey) {
  return competitionStateFor(account).events[String(eventKey || '')] || null;
}

function registrationFor(account, eventKey) {
  const record = eventRecordFor(account, eventKey);
  return record && record.teamKey ? record : null;
}

function registerCouple(first, second, { eventKey, teamKey, captainId, fee, signedAt = Date.now() } = {}) {
  if (!first || !second || Number(first.userId) === Number(second.userId)) {
    return { ok: false, reason: 'invalid-couple' };
  }
  const key = String(eventKey || '');
  const stableTeamKey = String(teamKey || '');
  if (!key || !stableTeamKey) return { ok: false, reason: 'invalid-event' };
  const currentFirst = competitionStateFor(first);
  const currentSecond = competitionStateFor(second);
  const existingFirst = currentFirst.events[key];
  const existingSecond = currentSecond.events[key];
  if (existingFirst || existingSecond) {
    return {
      ok: false,
      reason: existingFirst && existingSecond
        && String(existingFirst.teamKey) === stableTeamKey
        && String(existingSecond.teamKey) === stableTeamKey
        ? 'already-registered' : 'couple-already-registered',
    };
  }

  const cost = nonNegativeInt(fee);
  const payer = Number(first.userId) === Number(captainId) ? first : second;
  const balance = nonNegativeInt(payer.gameState && payer.gameState.gold);
  if (balance < cost) return { ok: false, reason: 'insufficient-gold', cost, balance };
  const record = {
    eventKey: key,
    teamKey: stableTeamKey,
    captainId: Number(captainId) || 0,
    spouseId: Number(payer.userId) === Number(first.userId) ? Number(second.userId) : Number(first.userId),
    signedAt: nonNegativeInt(signedAt),
    teamName: `${String(first.nickName || '').trim()} & ${String(second.nickName || '').trim()}`.slice(0, 80),
    totalScore: 0,
    totalWinCount: 0,
    turnCount: 0,
    currentTurn: 0,
    warIndex: 0,
    result: 0,
    addScore: 0,
    maxTurnCount: 0,
  };
  payer.gameState = { ...(payer.gameState || {}), gold: balance - cost };
  first.gameState = {
    ...(first.gameState || {}),
    matelords: { ...currentFirst, events: { ...currentFirst.events, [key]: { ...record } } },
  };
  second.gameState = {
    ...(second.gameState || {}),
    matelords: { ...currentSecond, events: { ...currentSecond.events, [key]: { ...record } } },
  };
  return { ok: true, record, payer, cost };
}

function registeredCouples(accounts, eventKey) {
  const byTeam = new Map();
  for (const account of accounts || []) {
    const record = registrationFor(account, eventKey);
    if (!record || !record.teamKey) continue;
    const key = String(record.teamKey);
    const current = byTeam.get(key);
    if (!current || Number(account.userId) === Number(record.captainId)) {
      byTeam.set(key, { account, record });
    }
  }
  return [...byTeam.values()].sort((a, b) => (
    nonNegativeInt(b.record.totalScore) - nonNegativeInt(a.record.totalScore)
      || nonNegativeInt(a.record.signedAt) - nonNegativeInt(b.record.signedAt)
      || Number(a.account.userId) - Number(b.account.userId)
  ));
}

function coupleTier(score, thresholds) {
  const rows = (Array.isArray(thresholds) ? thresholds : []).map(nonNegativeInt);
  for (let index = 0; index < rows.length; index += 1) {
    if (nonNegativeInt(score) >= rows[index]) return index + 1;
  }
  return 0;
}

function buyCompetitionSkill(account, { eventKey, templateId, shopRows } = {}) {
  const id = Math.floor(Number(templateId) || 0);
  const row = (shopRows || []).find((entry) => Number(entry.templateId) === id);
  if (!row) return { ok: false, reason: 'skill-not-for-sale' };
  if (!registrationFor(account, eventKey)) return { ok: false, reason: 'not-registered' };
  const state = competitionStateFor(account);
  const purchased = nonNegativeInt(state.skills[id]);
  if (purchased >= nonNegativeInt(row.maxCount)) {
    return { ok: false, reason: 'purchase-limit', leftCount: 0 };
  }
  if (state.altarScore < nonNegativeInt(row.price)) {
    return { ok: false, reason: 'insufficient-points', cost: nonNegativeInt(row.price), balance: state.altarScore };
  }
  state.altarScore -= nonNegativeInt(row.price);
  state.skills[id] = purchased + 1;
  account.gameState = { ...(account.gameState || {}), matelords: state };
  return {
    ok: true,
    templateId: id,
    price: nonNegativeInt(row.price),
    altarScore: state.altarScore,
    purchasedCount: purchased + 1,
    // The client renders this field as the number already bought and checks
    // maxCount - leftCount before enabling another purchase.
    leftCount: purchased + 1,
    maxCount: nonNegativeInt(row.maxCount),
  };
}

module.exports = {
  buyCompetitionSkill,
  coupleCompetitionSchedule,
  coupleTier,
  competitionStateFor,
  eventRecordFor,
  parseMateShop,
  registerCouple,
  registeredCouples,
  registrationFor,
};
