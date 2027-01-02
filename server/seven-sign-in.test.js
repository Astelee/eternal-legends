'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { claimSevenSignIn, isSevenSignInOpen, normalizeSignInState, sevenSignInInfo } = require('./seven-sign-in');

const start = Date.UTC(2026, 9, 26, 12);
const rows = [
  { Day: 1, Item: '1113401,1' },
  { Day: 2, Item: '-500,200' },
];
const itemTemplates = new Map([[1113401, { TemplateId: 1113401 }]]);

test('seven-day sign-in uses UTC calendar days and the character creation date', () => {
  assert.equal(normalizeSignInState({}, start, start).days, 1);
  assert.equal(normalizeSignInState({}, start, start + 86_400_000).days, 2);
  assert.equal(normalizeSignInState({}, start, start + 20 * 86_400_000).days, 7);
  const info = sevenSignInInfo({ createdAt: start, gameState: {} }, rows, start + 86_400_000);
  assert.equal(info.response.startTime, Math.floor(start / 1000));
  assert.equal(info.response.days, 2);
  assert.deepEqual(info.response.rewardInfo, [
    { days: 1, item: '1113401,1' }, { days: 2, item: '-500,200' },
  ]);
});

test('Day 1 server launch starts sign-in for preserved pre-launch accounts', () => {
  const launchAt = Date.UTC(2026, 10, 23, 8, 59, 24);
  const createdAt = launchAt - 45 * 86_400_000;
  const account = { createdAt, gameState: {} };
  const info = sevenSignInInfo(account, rows, launchAt + 60_000, launchAt);
  assert.equal(info.response.startTime, Math.floor(launchAt / 1000));
  assert.equal(info.response.days, 1);

  const claim = claimSevenSignIn(account, 1, rows, {
    itemTemplates, now: launchAt + 60_000, serverDayOneAtMs: launchAt,
  });
  assert.equal(claim.ok, true);
  assert.equal(account.gameState.sevenSignIn.startTimeMs, launchAt);
  assert.equal(account.gameState.sevenSignIn.rewardSite, 2);
});

test('Day 1 sign-in preserves a later character start and any saved claim state', () => {
  const launchAt = Date.UTC(2026, 10, 23, 8, 59, 24);
  const laterCharacterAt = launchAt + 2 * 86_400_000;
  const later = sevenSignInInfo({ createdAt: laterCharacterAt, gameState: {} }, rows,
    laterCharacterAt + 60_000, launchAt);
  assert.equal(later.response.startTime, Math.floor(laterCharacterAt / 1000));
  assert.equal(later.response.days, 1);

  const savedStart = launchAt - 10 * 86_400_000;
  const saved = sevenSignInInfo({ createdAt: savedStart - 20 * 86_400_000,
    gameState: { sevenSignIn: { startTimeMs: savedStart, rewardSite: 2 } } }, rows,
  launchAt + 60_000, launchAt);
  assert.equal(saved.response.startTime, Math.floor(savedStart / 1000));
  assert.equal(saved.response.rewardSite, 2);
});

test('sign-in claim awards configured items and bound Balens once per day', () => {
  const account = { userId: 7, createdAt: start, gameState: { inventory: [], boundBalens: 5 } };
  const first = claimSevenSignIn(account, 1, rows, { itemTemplates, now: start });
  assert.equal(first.ok, true);
  assert.equal(account.gameState.inventory[0].templateId, 1113401);
  assert.equal(account.gameState.sevenSignIn.rewardSite, 2);
  assert.equal(claimSevenSignIn(account, 1, rows, { itemTemplates, now: start }).reason,
    'already-claimed');

  const second = claimSevenSignIn(account, 2, rows, { itemTemplates, now: start + 86_400_000 });
  assert.equal(second.ok, true);
  assert.equal(account.gameState.boundBalens, 205);
  assert.equal(account.gameState.sevenSignIn.rewardSite, 6);
});

test('sign-in claims reject locked days and do not consume claim state on delivery failure', () => {
  const account = { userId: 8, createdAt: start, gameState: { inventory: [], boundBalens: 0 } };
  assert.equal(claimSevenSignIn(account, 2, rows, { itemTemplates, now: start }).reason, 'day-locked');
  const invalid = claimSevenSignIn(account, 1, [{ Day: 1, Item: '99999999,1' }], {
    itemTemplates, now: start,
  });
  assert.equal(invalid.ok, false);
  assert.equal(account.gameState.sevenSignIn, undefined);
});

test('isSevenSignInOpen drives the PlayerMsg flag the Welfare tab reads', () => {
  // The native client only adds the seven-day sign-in tab to the Welfare
  // window (and only requests the board, 8790) when PlayerMsg.isSignOpen
  // is true. The board is open on days 1-7 of the per-character window.
  const account = { createdAt: start, gameState: {} };
  assert.equal(isSevenSignInOpen(account, rows, start), true);
  assert.equal(isSevenSignInOpen(account, rows, start + 6 * 86_400_000), true);
  assert.equal(isSevenSignInOpen(account, rows, start + 7 * 86_400_000), false);
  assert.equal(isSevenSignInOpen(account, rows, start + 20 * 86_400_000), false);
  assert.equal(isSevenSignInOpen(null, rows, start), false);
  assert.equal(isSevenSignInOpen({}, rows, start), true);
});

test('full bag sends sign-in equipment to mail and still records the claim', () => {
  const inventory = Array.from({ length: 100 }, (_, pos) => ({
    id: pos + 1, templateId: 999000 + pos, count: 1, bagType: 1, objectId: 0, pos,
  }));
  const account = { userId: 9, createdAt: start, nickName: 'SignIn', gameState: { inventory } };
  const result = claimSevenSignIn(account, 1, rows, { itemTemplates, bagCapacity: 100, now: start });
  assert.equal(result.ok, true);
  assert.equal(result.deliveries[0].delivery, 'mail');
  assert.equal(account.gameState.mailbox.length, 1);
  assert.equal(account.gameState.mailbox[0].attachments[0].templateId, 1113401);
  assert.equal(account.gameState.sevenSignIn.rewardSite, 2);
});
