'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EVENT_ID,
  EVENT_TYPE,
  MAX_DAYS,
  sevenLoginActivity,
  sevenLoginActivityStatus,
  sevenLoginSnapshot,
  claimSevenLoginPackage,
} = require('./new-server-seven-day-login');

const rows = Array.from({ length: MAX_DAYS }, (_, index) => {
  const id = index + 1;
  const day = ((id - 1) % 7) + 1;
  const phase = Math.ceil(id / 7);
  return {
    Id: id, Day: day, Phase: phase, Item: `${10000 + id},2|-100,300000`,
  };
});
const launch = Date.UTC(2026, 0, 1, 5);

test('New Server SevenLogin activity uses the native Open Server contract and release rewards', () => {
  const active = sevenLoginActivity(rows, launch, launch + 60_000);
  assert.equal(active.activeId, EVENT_ID);
  assert.equal(active.activeType, EVENT_TYPE);
  assert.equal(active.packages.length, 14);
  assert.equal(active.packages[7].packageId, '8');
  assert.equal(active.packages[7].conditions[0].conditionValue, 1);
  assert.deepEqual(active.packages[0].items[0], {
    templateId: 10001, templateType: 1, count: 2, isbind: false, length: 0, job: 0,
  });
});

test('login phase and package status advance from phase 1 to phase 2 per character', () => {
  const account = { createdAt: launch, gameState: {} };
  const phaseOne = sevenLoginSnapshot(account, rows, launch + 6 * 86_400_000, launch);
  assert.deepEqual([phaseOne.loginDays, phaseOne.stage, phaseOne.phaseDay], [7, 1, 7]);
  assert.equal(sevenLoginActivityStatus(account, rows, launch + 6 * 86_400_000, launch).packdata[6].status, 1);
  const phaseTwo = sevenLoginSnapshot(account, rows, launch + 7 * 86_400_000, launch);
  assert.deepEqual([phaseTwo.loginDays, phaseTwo.stage, phaseTwo.phaseDay], [8, 2, 1]);
  const status = sevenLoginActivityStatus(account, rows, launch + 7 * 86_400_000, launch);
  assert.equal(status.packdata[0].status, 0);
  assert.equal(status.packdata[7].status, 1);
});

test('claims settle once, reject locked rows, and return the client awardRecord IDs', () => {
  const account = { createdAt: launch, gameState: {} };
  const grants = [];
  const grantReward = (_working, reward) => {
    grants.push(reward);
    return { ok: true, delivery: reward.itemId < 0 ? 'balance' : 'bag', reward };
  };
  const opts = { now: launch + 2 * 86_400_000, serverDayOneAtMs: launch, grantReward };
  assert.equal(claimSevenLoginPackage(account, '4', rows, opts).reason, 'login-day-locked');
  const claimed = claimSevenLoginPackage(account, '3', rows, opts);
  assert.equal(claimed.ok, true);
  assert.deepEqual(account.gameState.newServerSevenDayLogin.claimedIds, [3]);
  assert.equal(grants.length, 2);
  assert.equal(grants[1].itemId, -100);
  assert.equal(claimSevenLoginPackage(account, '3', rows, opts).reason, 'already-claimed');
  const info = sevenLoginSnapshot(account, rows, opts.now, launch);
  assert.deepEqual(info.response.awardRecord, [3]);
  assert.equal(sevenLoginActivityStatus(account, rows, opts.now, launch).packdata[2].status, 2);
});

test('event feed hides at the end of its fourteen-day realm window', () => {
  assert.equal(sevenLoginActivity(rows, launch, launch + 14 * 86_400_000), null);
});
