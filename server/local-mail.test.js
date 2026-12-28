'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  createItemDeliveryMail,
  sendPlayerMail,
  mailInfoPayload,
  mailListPayload,
  mailListPages,
  claimMailAttachments,
  deleteMailMessages,
  deleteClaimedLocalDeliveryMails,
} = require('./local-mail');
const { MAX_GAME_PACKET_BODY_BYTES } = require('./protocol-frame');

globalThis.window = globalThis;
require(path.join(__dirname, '..', 'libs/min/release/protobuf-library-022e3876bb.min.js'));
require(path.join(__dirname, '..', 'libs/min/release/protobuf-bundles-85ef1dfc9b.min.js'));
const gameProto = globalThis.com.road.yishi.proto;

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


test('mail list is split into pages that fit the 64 KiB game frame', () => {
  const account = createAccount();
  account.gameState.mailbox = [];
  // 255 mails like a full mailbox: mostly 5-attachment system mails.
  for (let id = 1; id <= 255; id++) {
    account.gameState.mailbox.push({
      id,
      mailType: 2,
      sendId: 0,
      sendNickName: 'Local Realm',
      receiveId: 12,
      receiveNickName: 'Hero',
      sendDate: '2026-12-28 06:49:08',
      readDate: '2999-01-01 00:00:00',
      title: 'Todas as modas',
      contents: 'Todas as 1.153 modas do catálogo para ativar na coleção. Use cada uma para desbloquear.',
      removeDate: '2027-01-27 06:49:08',
      validityDate: 30,
      attachments: [1, 2, 3, 4, 5].map((n) => ({
        templateId: 1129000 + id * 10 + n,
        count: 1,
        grade: 0,
        claimed: false,
        bind: false,
      })),
    });
  }
  const pages = mailListPages(account);
  assert.equal(pages.length, 6);
  assert.deepEqual(pages.map((page) => page.mailInfos.length), [50, 50, 50, 50, 50, 5]);
  assert.deepEqual(pages.map((page) => page.curPage), [1, 2, 3, 4, 5, 6]);
  assert.ok(pages.every((page) => page.maxPage === 6));
  const ids = pages.flatMap((page) => page.mailInfos.map((mail) => mail.id));
  assert.deepEqual(ids, Array.from({ length: 255 }, (_, i) => i + 1));
  for (const page of pages) {
    const body = gameProto.mail.MailListRspMsg.encode(page).finish();
    assert.ok(body.length <= MAX_GAME_PACKET_BODY_BYTES,
      `mail list page is ${body.length} bytes, over the ${MAX_GAME_PACKET_BODY_BYTES}-byte frame body limit`);
  }
  // The unpaged payload overflows the frame, which is why the client saw an
  // empty mailbox: sendGamePacket drops the whole list.
  const whole = mailListPayload(account);
  const wholeBody = gameProto.mail.MailListRspMsg.encode(whole).finish();
  assert.ok(wholeBody.length > MAX_GAME_PACKET_BODY_BYTES);
});

test('mail list pages cover an empty mailbox with a single empty page', () => {
  const account = createAccount();
  account.gameState.mailbox = [];
  const pages = mailListPages(account);
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0].mailInfos, []);
  assert.equal(pages[0].curPage, 1);
  assert.equal(pages[0].maxPage, 1);
});

test('delete claimed local delivery mails removes only fully-collected matching mails', () => {
  const account = createAccount();
  const title = 'Todas as modas';
  const contents = 'Todas as 1.153 modas do catálogo para ativar na coleção. Use cada uma para desbloquear.';
  const base = {
    mailType: 2,
    sendId: 0,
    sendNickName: 'Local Realm',
    receiveId: 12,
    receiveNickName: 'Hero',
    sendDate: '2026-12-28 06:49:08',
    readDate: '2026-12-28 07:00:00',
  };
  const claimed = (templateId) => ({ templateId, count: 1, grade: 0, claimed: true, bind: false });
  const unclaimed = (templateId) => ({ templateId, count: 1, grade: 0, claimed: false, bind: false });
  account.gameState.mailbox = [
    { ...base, id: 1, title, contents, attachments: [claimed(701)] },
    { ...base, id: 2, title, contents, attachments: [unclaimed(701)] },
    { ...base, id: 3, title: 'Outro assunto', contents, attachments: [claimed(701)] },
    { ...base, id: 4, title, contents: 'Outro texto', attachments: [claimed(701)] },
    { ...base, id: 5, title, contents, mailType: 1, attachments: [claimed(701)] },
    { ...base, id: 6, title, contents, sendId: 9, attachments: [claimed(701)] },
    { ...base, id: 7, title, contents, attachments: [] },
    { ...base, id: 8, title, contents, attachments: [claimed(701), unclaimed(701)] },
  ];

  const result = deleteClaimedLocalDeliveryMails(account, {
    mailIds: [1, 2, 3, 4, 5, 6, 7, 8, 99], title, contents,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.deletedIds, [1]);
  assert.deepEqual(result.skippedIds, [2, 3, 4, 5, 6, 7, 8, 99]);
  assert.deepEqual(account.gameState.mailbox.map((mail) => mail.id), [2, 3, 4, 5, 6, 7, 8]);
});

test('delete claimed local delivery mails rejects an empty request', () => {
  const account = createAccount();
  account.gameState.mailbox = [];
  const result = deleteClaimedLocalDeliveryMails(account, { mailIds: [], title: 'T', contents: 'C' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'invalid-mail-ids');
  const missing = deleteClaimedLocalDeliveryMails(account, { mailIds: [1], title: '', contents: '' });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'missing-mail-identity');
});
