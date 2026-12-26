'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buyCompetitionSkill,
  coupleCompetitionSchedule,
  coupleTier,
  parseMateShop,
  registerCouple,
  registeredCouples,
  registrationFor,
} = require('./couple-competition');

function account(userId, gold = 0, nickName = `Player${userId}`) {
  return {
    userId,
    nickName,
    gameState: { gold, matelords: { altarScore: 0, skills: {}, events: {} } },
  };
}

test('Couple Competition uses the configured Friday open window and next event', () => {
  const beforeOpen = new Date(2026, 10, 13, 19, 59, 0, 0).getTime();
  const open = new Date(2026, 10, 13, 20, 10, 0, 0).getTime();
  const afterClose = new Date(2026, 10, 13, 21, 0, 0, 0).getTime();
  const before = coupleCompetitionSchedule(beforeOpen, 5, '20:00,21:00');
  const active = coupleCompetitionSchedule(open, 5, '20:00,21:00');
  const next = coupleCompetitionSchedule(afterClose, 5, '20:00,21:00');
  assert.equal(before.isOpen, false);
  assert.equal(before.openTime, 'Fri 20:00');
  assert.equal(active.isOpen, true);
  assert.equal(active.eventKey, '2026-11-13');
  assert.equal(active.leftTime, 50 * 60 * 1000);
  assert.equal(next.isOpen, false);
  assert.equal(next.eventKey, '2026-11-20');
});

test('Couple signup charges the captain once and persists one shared pair record', () => {
  const captain = account(41, 2_100_000, 'Ruby');
  const spouse = account(73, 0, 'Zergling');
  const result = registerCouple(captain, spouse, {
    eventKey: '2026-11-13', teamKey: '41:73', captainId: 41, fee: 2_000_000, signedAt: 500,
  });
  assert.equal(result.ok, true);
  assert.equal(captain.gameState.gold, 100_000);
  assert.equal(spouse.gameState.gold, 0);
  assert.equal(registrationFor(captain, '2026-11-13').teamKey, '41:73');
  assert.equal(registrationFor(spouse, '2026-11-13').teamKey, '41:73');
  assert.equal(registerCouple(captain, spouse, {
    eventKey: '2026-11-13', teamKey: '41:73', captainId: 41, fee: 2_000_000, signedAt: 600,
  }).reason, 'already-registered');
  assert.equal(captain.gameState.gold, 100_000);
});

test('Altar shop validates registration, balance, and per-skill purchase limits', () => {
  const captain = account(41);
  const spouse = account(73);
  const products = parseMateShop('41001000,30,2,2|41001005,30,9,2');
  assert.equal(products.length, 2);
  assert.equal(buyCompetitionSkill(captain, {
    eventKey: '2026-11-13', templateId: 41001000, shopRows: products,
  }).reason, 'not-registered');
  registerCouple(captain, spouse, {
    eventKey: '2026-11-13', teamKey: '41:73', captainId: 41, fee: 0, signedAt: 500,
  });
  captain.gameState.matelords.altarScore = 60;
  const first = buyCompetitionSkill(captain, {
    eventKey: '2026-11-13', templateId: 41001000, shopRows: products,
  });
  assert.deepEqual({ ok: first.ok, remaining: first.altarScore, used: first.leftCount },
    { ok: true, remaining: 30, used: 1 });
  const second = buyCompetitionSkill(captain, {
    eventKey: '2026-11-13', templateId: 41001000, shopRows: products,
  });
  assert.equal(second.ok, true);
  assert.equal(second.leftCount, 2);
  assert.equal(buyCompetitionSkill(captain, {
    eventKey: '2026-11-13', templateId: 41001000, shopRows: products,
  }).reason, 'purchase-limit');
  assert.equal(captain.gameState.matelords.altarScore, 0);
});

test('Couple rankings deduplicate partners and use the four configured tiers', () => {
  const captain = account(41);
  const spouse = account(73);
  const otherCaptain = account(90);
  registerCouple(captain, spouse, {
    eventKey: '2026-11-13', teamKey: '41:73', captainId: 41, fee: 0, signedAt: 500,
  });
  registerCouple(otherCaptain, account(91), {
    eventKey: '2026-11-13', teamKey: '90:91', captainId: 90, fee: 0, signedAt: 400,
  });
  assert.deepEqual(registeredCouples([captain, spouse, otherCaptain], '2026-11-13')
    .map((team) => team.record.teamKey), ['90:91', '41:73']);
  assert.equal(coupleTier(2_600, [2_600, 1_500, 800, 200]), 1);
  assert.equal(coupleTier(200, [2_600, 1_500, 800, 200]), 4);
  assert.equal(coupleTier(199, [2_600, 1_500, 800, 200]), 0);
});
