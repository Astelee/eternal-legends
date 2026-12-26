'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createItemDeliveryMail,
  sendPlayerMail,
  mailInfoPayload,
  mailListPayload,
  claimMailAttachments,
  deleteMailMessages,
} = require('./local-mail');

const itemTemplates = new Map([[701, { TemplateId: 701, MaxCount: 10 }]]);

function createAccount() {
  return {
    userId: 12,
    userName: 'player12',
    nickName: 'Hero',
    gameState: {
      inventory: [{ id: 1, templateId: 701, count: 10, pos: 0, bagType: 1, objectId: 0 }],
    },
  };
}

test('item delivery mail serializes as a native system mail with a collectable attachment', () => {
  const account = createAccount();
  const created = createItemDeliveryMail(account, { itemId: 701, count: 4 }, itemTemplates.get(701), 0);
  assert.equal(created.ok, true);
  const payload = mailInfoPayload(created.mail);
  assert.equal(payload.mailType, 2);
  assert.equal(payload.receiveId, 12);
  assert.equal(payload.annex1, 1);
  assert.equal(payload.annex1Name, 701);
  assert.equal(payload.annex1Count, 4);
  assert.equal(payload.isAnnex1, false);
  assert.equal(mailListPayload(account).mailInfos.length, 1);
});

test('personal mail is persisted for its recipient and charges the normal Gold fee', () => {
  const sender = createAccount();
  sender.grade = 18;
  sender.gameState.gold = 250;
  const recipient = { userId: 34, userName: 'player34', nickName: 'Friend', grade: 12, gameState: {} };

  const result = sendPlayerMail(sender, recipient, {
    receiverUserId: [recipient.userId],
    title: 'Hello',
    contents: 'Test message',
    sendType: 1,
    payType: 0,
  }, 0);

  assert.equal(result.ok, true);
  assert.equal(result.costGold, 100);
  assert.equal(sender.gameState.gold, 150);
  assert.equal(recipient.gameState.mailbox.length, 1);
  assert.deepEqual(mailInfoPayload(result.mail), {
    id: 1,
    mailType: 1,
    sendId: 12,
    sendNickName: 'Hero',
    receiveId: 34,
    receiveNickName: 'Friend',
    sendDate: '1970-01-01 00:00:00',
    readDate: '2999-01-01 00:00:00',
    title: 'Hello',
    contents: 'Test message',
    removeDate: '1970-01-31 00:00:00',
    validityDate: 30,
    isExist: true,
    sendType: 1,
    sendPlayerGrades: 18,
    params: '',
  });
  assert.equal(mailListPayload(recipient).mailInfos.length, 1);
});

test('personal mail rejects empty, unsupported, or unaffordable sends without mutation', () => {
  const sender = createAccount();
  sender.gameState.gold = 99;
  const recipient = { userId: 34, nickName: 'Friend', gameState: {} };
  const beforeSender = structuredClone(sender.gameState);

  for (const request of [
    { title: '', contents: 'Message', sendType: 1, payType: 0 },
    { title: 'Hello', contents: 'Message', sendType: 2, payType: 0 },
    { title: 'Hello', contents: 'Message', sendType: 1, payType: 0 },
  ]) {
    const result = sendPlayerMail(sender, recipient, request, 0);
    assert.equal(result.ok, false);
  }
  assert.deepEqual(sender.gameState, beforeSender);
  assert.equal(recipient.gameState.mailbox, undefined);
});

test('sending mail to self preserves both the message and the Gold deduction', () => {
  const account = createAccount();
  account.gameState.gold = 100;
  const result = sendPlayerMail(account, account, {
    title: 'Reminder', contents: 'Self message', sendType: 1, payType: 0,
  }, 0);
  assert.equal(result.ok, true);
  assert.equal(account.gameState.gold, 0);
  assert.equal(account.gameState.mailbox[0].title, 'Reminder');
});

test('mail keeps its attachment when the bag is full and collects once space is available', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 4 }, itemTemplates.get(701), 1000);
  const request = { mailsIdArray: [1], reqType: 0 };
  const blocked = claimMailAttachments(account, request, itemTemplates, 1);
  assert.equal(blocked.isfull, true);
  assert.deepEqual(blocked.pickupResult, [{ mailId: 1, attachIndex: 1, result: false }]);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, false);

  account.gameState.inventory = [];
  const collected = claimMailAttachments(account, request, itemTemplates, 1);
  assert.equal(collected.isfull, false);
  assert.deepEqual(collected.pickupResult, [{ mailId: 1, attachIndex: 1, result: true }]);
  assert.equal(account.gameState.inventory[0].count, 4);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, true);

  const repeated = claimMailAttachments(account, request, itemTemplates, 1);
  assert.deepEqual(repeated.pickupResult, []);
});

test('opening a mail marks it read but does not claim its attachment', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 4 }, itemTemplates.get(701), 0);

  const read = claimMailAttachments(account, { mailsIdArray: [1], reqType: 1 }, itemTemplates, 10, 2000);
  assert.equal(read.changedMail, true);
  assert.equal(read.changedBag, false);
  assert.deepEqual(read.pickupResult, []);
  assert.equal(account.gameState.mailbox[0].readDate, '1970-01-01 00:00:02');
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, false);
  assert.equal(account.gameState.inventory[0].count, 10);
  assert.equal(read.updatedMails[0].isAnnex1, false);

  const claim = claimMailAttachments(account, { mailsIdArray: [1], reqType: 0 }, itemTemplates, 10);
  assert.deepEqual(claim.pickupResult, [{ mailId: 1, attachIndex: 1, result: true }]);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, true);
});

test('claim all treats mailsIdArray as mail types and only claims the active categories', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 0);
  createItemDeliveryMail(account, { itemId: 701, count: 2 }, itemTemplates.get(701), 1000);
  createItemDeliveryMail(account, { itemId: 701, count: 3 }, itemTemplates.get(701), 2000);
  account.gameState.mailbox[0].mailType = 1;
  account.gameState.mailbox[1].mailType = 2;
  account.gameState.mailbox[2].mailType = 5;

  const result = claimMailAttachments(account, { mailsIdArray: [2, 5], reqType: 3 }, itemTemplates, 10);
  assert.deepEqual(result.pickupResult, [
    { mailId: 2, attachIndex: 1, result: true },
    { mailId: 3, attachIndex: 1, result: true },
  ]);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, false);
  assert.equal(account.gameState.mailbox[1].attachments[0].claimed, true);
  assert.equal(account.gameState.mailbox[2].attachments[0].claimed, true);
});

test('unsupported mail operations cannot collect attachments', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 4 }, itemTemplates.get(701), 0);

  const result = claimMailAttachments(account, { mailsIdArray: [1], reqType: 2 }, itemTemplates, 10);
  assert.deepEqual(result.pickupResult, []);
  assert.equal(account.gameState.mailbox[0].attachments[0].claimed, false);
  assert.equal(account.gameState.inventory[0].count, 10);
});

test('delete selected mail removes requested messages even when they have unclaimed attachments', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 0);
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 1000);
  claimMailAttachments(account, { mailsIdArray: [1], reqType: 0 }, itemTemplates, 10);

  const result = deleteMailMessages(account, { reqType: 0, delList: [1, 2] });
  assert.deepEqual(result.deletedIds, [1, 2]);
  assert.deepEqual(account.gameState.mailbox, []);
});

test('delete read mail filters by category and removes read messages with attachments', () => {
  const account = createAccount();
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 0);
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 1000);
  createItemDeliveryMail(account, { itemId: 701, count: 1 }, itemTemplates.get(701), 2000);
  account.gameState.mailbox[0].mailType = 2;
  account.gameState.mailbox[1].mailType = 1;
  account.gameState.mailbox[2].mailType = 4;
  claimMailAttachments(account, { mailsIdArray: [1], reqType: 0 }, itemTemplates, 10);
  account.gameState.mailbox[0].readDate = '2026-10-28 10:00:00';
  account.gameState.mailbox[1].readDate = '2026-10-28 10:00:00';
  account.gameState.mailbox[1].readDate = '2026-10-28 10:00:00';
  account.gameState.mailbox[2].readDate = '2999-01-01 00:00:00';

  const result = deleteMailMessages(account, { reqType: 1, delList: [1, 2, 4, 5] });
  assert.deepEqual(result.deletedIds, [1, 2]);
  assert.deepEqual(account.gameState.mailbox.map((mail) => mail.id), [3]);
});

