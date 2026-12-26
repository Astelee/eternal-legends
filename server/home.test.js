'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyHouseOperation,
  applyBonfireOperation,
  acceptBonfireInvitation,
  currentBonfirePayload,
  houseInfoPayload,
  houseFriendStatePayload,
  recordBonfireInvitation,
} = require('./home');

const configDir = path.join(__dirname, '..', 'res', 'release', 'config');
function readTable(name) {
  const file = fs.readdirSync(configDir).find((entry) => entry.startsWith(`${name}-`));
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}
const furnitureTemplates = new Map(readTable('t_s_furniture').map((row) => [Number(row.TemplateId), row]));
const houseUpgradeRows = new Map(readTable('t_s_upgradetemplate')
  .filter((row) => Number(row.Types) === 50).map((row) => [Number(row.Grades), row]));

function account(userId) {
  return {
    userId,
    userName: `home-${userId}`,
    nickName: `Home${userId}`,
    gameState: {
      inventory: [{ templateId: 208095, count: 500, pos: 1, bagType: 1, objectId: 0 }],
    },
  };
}

test('house purchases consume tickets, award configured home XP, and save furniture layout', () => {
  const owner = account(10);
  const options = { furnitureTemplates, houseUpgradeRows, now: Date.UTC(2026, 9, 28) };
  const purchased = applyHouseOperation(owner, { op: 6, buyId: 101011 }, options);
  assert.equal(purchased.ok, true);
  assert.equal(purchased.cost.count, 500);
  assert.equal(owner.gameState.inventory.length, 0);
  assert.ok(purchased.payload.houseLevel > 1);
  const furniture = purchased.payload.furnitureList.find((item) => item.templateId === 101011);
  assert.ok(furniture);

  const saved = applyHouseOperation(owner, {
    op: 2,
    furniture: [{ ...furniture, posX: 12, posY: -3, rotation: 90 }],
  }, options);
  assert.equal(saved.ok, true);
  const home = houseInfoPayload(owner);
  assert.equal(home.furniture.length, 1);
  assert.equal(home.furniture[0].posX, 12);
  assert.equal(home.furnitureList.length, 2,
    'the unplaced starter wall and floor remain owned after saving one placed item');
});

test('house admiration updates the owner and enforces the configured daily limit', () => {
  const visitor = account(20);
  const owner = account(21);
  const otherOwner = account(22);
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  const first = applyHouseOperation(visitor, { op: 4, friendId: owner.userId }, {
    targetAccount: owner, furnitureLikeExp: 1, likeLimit: 1, houseUpgradeRows, now,
  });
  assert.equal(first.ok, true);
  assert.equal(first.payload.totalLike, 1);
  assert.equal(houseInfoPayload(owner).totalLike, 1);
  assert.equal(houseFriendStatePayload(visitor, [owner.userId], now).friendIds[String(owner.userId)], 1);

  const second = applyHouseOperation(visitor, { op: 4, friendId: otherOwner.userId }, {
    targetAccount: otherOwner, furnitureLikeExp: 1, likeLimit: 1, houseUpgradeRows, now,
  });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'daily-house-like-limit');
  assert.equal(houseInfoPayload(otherOwner).totalLike, 0);
});

test('bonfire invitations are persistent, join the active event, and return only exits a visitor', () => {
  const owner = account(10);
  const visitor = account(11);
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  const started = applyBonfireOperation(owner, { op: 2 }, {
    now, readyDurationMs: 60_000, durationMs: 600_000,
  });
  assert.equal(started.ok, true);
  assert.equal(started.payload.state, 1, 'the client displays its preparation stage as state 1');
  assert.equal(started.payload.startTime, now, 'the millisecond epoch is preserved for the client countdown');

  const invitation = applyBonfireOperation(owner, { op: 3, friendId: visitor.userId }, { now });
  assert.equal(invitation.ok, true);
  assert.deepEqual(applyBonfireOperation(owner, { op: 6, friendIds: [visitor.userId, 999] }, { now }).payload.friendsState,
    { [visitor.userId]: 1, 999: 0 }, 'the friend invite status disables repeat invites for pending or joined friends');
  assert.equal(recordBonfireInvitation(visitor, owner, now), true);
  assert.equal(acceptBonfireInvitation(visitor, owner, now + 1), true);
  assert.equal(currentBonfirePayload(visitor, now + 1).isHold, 1);
  assert.equal(currentBonfirePayload(owner, now + 60_001).state, 2,
    'the server transitions the client from preparation to action after 60 seconds');

  const returned = applyBonfireOperation(visitor, { op: 7 }, { now: now + 60_002 });
  assert.equal(returned.ok, true);
  assert.equal(returned.payload.state, 0);
  assert.equal(currentBonfirePayload(owner, now + 60_002).state, 2,
    'a visitor leaving does not cancel the owner’s bonfire');

  const expired = currentBonfirePayload(owner, now + 660_001);
  assert.equal(expired.state, 0);
});

test('bonfire tracks attendance separately from daily reward claims and resets daily reward count', () => {
  const owner = account(30);
  const firstVisitor = account(31);
  const secondVisitor = account(32);
  const now = Date.UTC(2026, 9, 28, 8, 0, 0);
  applyBonfireOperation(owner, { op: 2 }, { now });

  applyBonfireOperation(owner, { op: 3, friendId: firstVisitor.userId }, { now });
  recordBonfireInvitation(firstVisitor, owner, now);
  assert.equal(acceptBonfireInvitation(firstVisitor, owner, now + 1), true);
  assert.deepEqual(owner.gameState.home.bonfire.joinedUserIds, [firstVisitor.userId]);
  assert.equal(currentBonfirePayload(owner, now + 1).todayJoinTimes, 0,
    'joining is not counted as a reward claim');

  applyBonfireOperation(owner, { op: 3, friendId: secondVisitor.userId }, { now: now + 2 });
  recordBonfireInvitation(secondVisitor, owner, now + 2);
  assert.equal(acceptBonfireInvitation(secondVisitor, owner, now + 3), true,
    'the daily reward limit does not block party attendance');

  recordBonfireInvitation(firstVisitor, owner, now + 4);
  assert.equal(acceptBonfireInvitation(firstVisitor, owner, now + 5), true,
    'retrying an already accepted invite is idempotent');
  assert.deepEqual(owner.gameState.home.bonfire.joinedUserIds, [firstVisitor.userId, secondVisitor.userId]);
  assert.equal(currentBonfirePayload(owner, now + 5).todayJoinTimes, 0);

  owner.gameState.home.bonfire.todayJoinTimes = 2;
  const restarted = applyBonfireOperation(owner, { op: 2 }, { now: now + 660_001 });
  assert.equal(restarted.ok, true);
  assert.deepEqual(owner.gameState.home.bonfire.joinedUserIds, [],
    'a new bonfire session gets a fresh attendance list');
  const tomorrow = currentBonfirePayload(owner, now + 24 * 60 * 60_000);
  assert.equal(tomorrow.todayJoinTimes, 0);
  assert.equal(owner.gameState.home.bonfire.dateKey, '2026-10-29');
});
