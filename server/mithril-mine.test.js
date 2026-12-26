'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createMithrilMineService } = require('./mithril-mine');

function makeService() {
  const db = new DatabaseSync(':memory:');
  const service = createMithrilMineService({
    db,
    realms: [
      { id: 'ragezone' },
      { id: 'ragezone1' },
    ],
    groups: [{ id: 'local-pair', realmIds: ['ragezone', 'ragezone1'] }],
    configDir: path.join(__dirname, '..', 'res', 'release', 'config'),
  });
  return { db, service };
}

function member(realm, userId, fightPower) {
  return {
    site: realm,
    username: `user-${userId}`,
    nickName: `User ${userId}`,
    userKeys: `${realm}-${userId}`,
    grades: 80,
    fightPower,
  };
}

function run(service, { realm, userId, op, mineId = 0, requestKey, now, memberData, wallet, itemId, itemCount }) {
  return service.run({
    groupId: 'local-pair',
    userId,
    op,
    mineId,
    requestKey,
    now,
    member: memberData,
    wallet,
    itemId,
    itemCount,
  }, { id: realm });
}

test('Mithril Mine shares release-backed room ownership and idempotent purchases across realms', (t) => {
  const { db, service } = makeService();
  t.after(() => db.close());

  const baseTime = Date.UTC(2026, 11, 2, 12);
  const firstView = run(service, {
    realm: 'ragezone', userId: 31, op: 0, requestKey: 'entry-31', now: baseTime,
    memberData: member('ragezone', 31, 1000),
  });
  assert.equal(firstView.ok, true);
  assert.equal(firstView.room.roomId, 1);
  assert.equal(firstView.room.mineList.length, 60);
  assert.deepEqual(new Set(firstView.room.mineList.map((mine) => Number(mine.configId))),
    new Set([1, 2, 3]), 'the 60 room slots use the release mine quality rotation');
  assert.equal(firstView.room.todayOccupyTimes, 0);

  const firstOccupation = run(service, {
    realm: 'ragezone', userId: 31, op: 2, mineId: 1,
    requestKey: 'occupy-31-1', now: baseTime + 1,
    memberData: member('ragezone', 31, 1000),
  });
  assert.deepEqual(firstOccupation.outcome, { won: true });
  assert.equal(firstOccupation.room.todayOccupyTimes, 1);
  assert.equal(firstOccupation.room.selfData.mineId, 1);

  const secondView = run(service, {
    realm: 'ragezone1', userId: 41, op: 0, requestKey: 'entry-41', now: baseTime + 2,
    memberData: member('ragezone1', 41, 2000),
  });
  assert.equal(secondView.room.roomId, firstOccupation.room.roomId,
    'characters in a configured realm group are assigned to the shared room');
  assert.equal(secondView.room.mineList[0].occupied.nickName, 'User 31');

  const contestedOccupation = run(service, {
    realm: 'ragezone1', userId: 41, op: 2, mineId: 1,
    requestKey: 'occupy-41-1', now: baseTime + 3,
    memberData: member('ragezone1', 41, 2000),
  });
  assert.deepEqual(contestedOccupation.outcome, { won: true });
  assert.equal(contestedOccupation.room.todayOccupyTimes, 1);
  assert.equal(contestedOccupation.room.mineList[0].occupied.nickName, 'User 41');

  const replayedOccupation = run(service, {
    realm: 'ragezone1', userId: 41, op: 2, mineId: 1,
    requestKey: 'occupy-41-1', now: baseTime + 4,
    memberData: member('ragezone1', 41, 2000),
  });
  assert.equal(JSON.stringify(replayedOccupation), JSON.stringify(contestedOccupation),
    'replaying the same coordinator request returns the saved result without another attempt');

  const purchasedAttempt = run(service, {
    realm: 'ragezone1', userId: 41, op: 7, requestKey: 'buy-occupy-41',
    now: baseTime + 5, memberData: member('ragezone1', 41, 2000),
    wallet: { boundBalens: 200, balens: 0 },
  });
  assert.deepEqual(purchasedAttempt.purchase, {
    price: 150, fromBound: 150, fromBalens: 0, boundBalens: 50, balens: 0,
  });
  assert.equal(purchasedAttempt.room.buyOccupyTimes, 1);
  const replayedPurchase = run(service, {
    realm: 'ragezone1', userId: 41, op: 7, requestKey: 'buy-occupy-41',
    now: baseTime + 6, memberData: member('ragezone1', 41, 2000),
    wallet: { boundBalens: 200, balens: 0 },
  });
  assert.equal(JSON.stringify(replayedPurchase), JSON.stringify(purchasedAttempt),
    'request-key replay cannot buy a second attempt or spend a second balance');
});

test('Mithril Mine protects occupied sites and rejects attempts outside the configured group', (t) => {
  const { db, service } = makeService();
  t.after(() => db.close());

  const now = Date.UTC(2026, 11, 2, 12);
  const entered = run(service, {
    realm: 'ragezone', userId: 50, op: 0, requestKey: 'entry-50', now,
    memberData: member('ragezone', 50, 5000),
  });
  const occupied = run(service, {
    realm: 'ragezone', userId: 50, op: 2, mineId: 1,
    requestKey: 'occupy-50', now: now + 1, memberData: member('ragezone', 50, 5000),
  });
  assert.equal(occupied.room.selfData.mineId, 1);

  const protectedMine = run(service, {
    realm: 'ragezone', userId: 50, op: 8, mineId: 1,
    requestKey: 'protect-50', now: now + 2,
    memberData: member('ragezone', 50, 5000), itemId: 208201, itemCount: 1,
  });
  assert.equal(protectedMine.room.mineList[0].protectSecond, 3600);
  assert.equal(protectedMine.room.mineList[0].mineId, 1);
  assert.equal(entered.room.roomId, protectedMine.room.roomId);

  assert.throws(() => run(service, {
    realm: 'outside-realm', userId: 60, op: 0, requestKey: 'entry-60', now,
    memberData: member('outside-realm', 60, 1000),
  }), /not assigned to the requested Mithril Mine group/i);
});
