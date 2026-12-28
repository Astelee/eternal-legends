'use strict';

const { grantCampaignDrops } = require('./campaign-drops');

const LOCAL_MAIL_VALIDITY_DAYS = 30;
const PLAYER_MAIL_COST_GOLD = 100;
// The bundled client displays its mailbox-full warning at 300 stored mails.
// Keep server-side delivery within that same limit so new mail does not enter
// a state the client considers full.
const PLAYER_MAIL_MAX_MESSAGES = 300;
const PLAYER_MAIL_MAX_TITLE_LENGTH = 50;
const PLAYER_MAIL_MAX_CONTENT_LENGTH = 1000;

function dateText(value) {
  return new Date(value).toISOString().slice(0, 19).replace('T', ' ');
}

function createItemDeliveryMail(account, item, itemTemplate, now = Date.now(), options = {}) {
  if (!account || !item || !itemTemplate) return { ok: false, reason: 'invalid-mail-item' };
  const state = { ...(account.gameState || {}) };
  const mailbox = Array.isArray(state.mailbox) ? state.mailbox.map((entry) => ({
    ...entry,
    attachments: Array.isArray(entry.attachments)
      ? entry.attachments.map((attachment) => ({ ...attachment })) : [],
  })) : [];
  if (mailbox.length >= PLAYER_MAIL_MAX_MESSAGES) {
    return { ok: false, reason: 'mailbox-full' };
  }
  const mailId = mailbox.reduce((highest, entry) => Math.max(highest, Number(entry.id) || 0), 0) + 1;
  const mail = {
    id: mailId,
    mailType: 2,
    sendId: 0,
    sendNickName: 'Local Realm',
    receiveId: Number(account.userId) || 0,
    receiveNickName: String(account.nickName || account.userName || ''),
    sendDate: dateText(now),
    readDate: '2999-01-01 00:00:00',
    title: String(options.title || 'Item delivery'),
    contents: String(options.contents
      || 'Your bag was full, so this item was sent here. Make room in your bag and collect the attachment.'),
    removeDate: dateText(now + LOCAL_MAIL_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
    validityDate: LOCAL_MAIL_VALIDITY_DAYS,
    attachments: [{
      templateId: Number(item.itemId),
      count: Math.floor(Number(item.count)),
      grade: 0,
      claimed: false,
      bind: Boolean(item.isBind),
      ...(Math.floor(Number(item.validDate)) > 0 ? {
        validDate: Math.floor(Number(item.validDate)),
        beginDate: String(item.beginDate || ''),
      } : {}),
    }],
  };
  mailbox.push(mail);
  state.mailbox = mailbox;
  account.gameState = state;
  return { ok: true, mail };
}

function createItemDeliveryMailBatch(account, items, itemTemplates, now = Date.now(), options = {}) {
  if (!account || !Array.isArray(items) || !items.length || !itemTemplates) {
    return { ok: false, reason: 'invalid-mail-items' };
  }
  const normalized = [];
  for (const item of items) {
    const itemId = Math.floor(Number(item && item.itemId));
    const count = Math.floor(Number(item && item.count));
    // These three negative IDs are release-backed wallet/material rewards.
    // In particular, CS Guild Battle mail uses Gold (-100), Bound Balens
    // (-500), and Fang of Fear (-1400). The recipient claims them through the
    // normal configured-drop path, which applies wallet resources correctly.
    const supportedReleaseReward = [-100, -500, -1400].includes(itemId);
    if (!Number.isSafeInteger(itemId) || (itemId <= 0 && !supportedReleaseReward)
      || !Number.isSafeInteger(count) || count <= 0 || !itemTemplates.has(itemId)) {
      return { ok: false, reason: 'invalid-mail-item', itemId };
    }
    normalized.push({
      templateId: itemId,
      count,
      grade: 0,
      claimed: false,
      bind: Boolean(item.isBind),
    });
  }

  const state = { ...(account.gameState || {}) };
  const mailbox = Array.isArray(state.mailbox) ? state.mailbox.map((entry) => ({
    ...entry,
    attachments: Array.isArray(entry.attachments)
      ? entry.attachments.map((attachment) => ({ ...attachment })) : [],
  })) : [];
  const mailCount = Math.ceil(normalized.length / 5);
  if (mailbox.length + mailCount > PLAYER_MAIL_MAX_MESSAGES) {
    return { ok: false, reason: 'mailbox-full' };
  }
  let nextId = mailbox.reduce((highest, entry) => Math.max(highest, Number(entry.id) || 0), 0) + 1;
  const mails = [];
  for (let offset = 0; offset < normalized.length; offset += 5) {
    const mail = {
      id: nextId++,
      mailType: 2,
      sendId: 0,
      sendNickName: 'Local Realm',
      receiveId: Number(account.userId) || 0,
      receiveNickName: String(account.nickName || account.userName || ''),
      sendDate: dateText(now),
      readDate: '2999-01-01 00:00:00',
      title: String(options.title || 'Item delivery'),
      contents: String(options.contents || 'The local realm sent you these items. Collect the attachments from this mail.'),
      removeDate: dateText(now + LOCAL_MAIL_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
      validityDate: LOCAL_MAIL_VALIDITY_DAYS,
      attachments: normalized.slice(offset, offset + 5),
    };
    mailbox.push(mail);
    mails.push(mail);
  }
  state.mailbox = mailbox;
  account.gameState = state;
  return { ok: true, mails, itemCount: normalized.length };
}

function createNoticeMail(account, now = Date.now(), options = {}) {
  if (!account) return { ok: false, reason: 'invalid-mail-recipient' };
  const title = String(options.title || 'Notice');
  const contents = String(options.contents || '');
  if (!title || !contents || title.length > PLAYER_MAIL_MAX_TITLE_LENGTH
    || contents.length > PLAYER_MAIL_MAX_CONTENT_LENGTH) {
    return { ok: false, reason: 'invalid-mail-content' };
  }
  const state = { ...(account.gameState || {}) };
  const mailbox = Array.isArray(state.mailbox) ? [...state.mailbox] : [];
  if (mailbox.length >= PLAYER_MAIL_MAX_MESSAGES) return { ok: false, reason: 'mailbox-full' };
  const mail = {
    id: mailbox.reduce((highest, entry) => Math.max(highest, Number(entry.id) || 0), 0) + 1,
    mailType: 2,
    sendId: 0,
    sendNickName: 'Local Realm',
    receiveId: Number(account.userId) || 0,
    receiveNickName: String(account.nickName || account.userName || ''),
    sendDate: dateText(now),
    readDate: '2999-01-01 00:00:00',
    title,
    contents,
    removeDate: dateText(now + LOCAL_MAIL_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
    validityDate: LOCAL_MAIL_VALIDITY_DAYS,
    attachments: [],
  };
  mailbox.push(mail);
  state.mailbox = mailbox;
  account.gameState = state;
  return { ok: true, mails: [mail], itemCount: 0 };
}

function sendPlayerMail(sender, recipient, request, now = Date.now()) {
  if (!sender || !recipient || !request || !sender.gameState || !recipient.gameState) {
    return { ok: false, reason: 'account-not-found' };
  }
  if (Number(request.sendType) !== 1) return { ok: false, reason: 'unsupported-send-type' };
  if (Number(request.payType) !== 0) return { ok: false, reason: 'unsupported-pay-type' };
  const title = String(request.title || '').trim();
  const contents = String(request.contents || '').trim();
  if (!title || !contents) return { ok: false, reason: 'empty-message' };
  if (title.length > PLAYER_MAIL_MAX_TITLE_LENGTH
    || contents.length > PLAYER_MAIL_MAX_CONTENT_LENGTH) {
    return { ok: false, reason: 'message-too-long' };
  }

  const senderState = sender.gameState;
  const senderGold = Math.max(0, Math.floor(Number(senderState.gold) || 0));
  if (senderGold < PLAYER_MAIL_COST_GOLD) {
    return { ok: false, reason: 'insufficient-gold', requiredGold: PLAYER_MAIL_COST_GOLD };
  }

  const recipientState = recipient.gameState;
  const mailbox = Array.isArray(recipientState.mailbox)
    ? recipientState.mailbox.map((entry) => ({
      ...entry,
      attachments: Array.isArray(entry.attachments)
        ? entry.attachments.map((attachment) => ({ ...attachment })) : [],
    }))
    : [];
  if (mailbox.length >= PLAYER_MAIL_MAX_MESSAGES) return { ok: false, reason: 'mailbox-full' };

  const mailId = mailbox.reduce((highest, entry) => Math.max(highest, Number(entry.id) || 0), 0) + 1;
  const mail = {
    id: mailId,
    mailType: 1,
    sendId: Number(sender.userId) || 0,
    sendNickName: String(sender.nickName || sender.userName || ''),
    receiveId: Number(recipient.userId) || 0,
    receiveNickName: String(recipient.nickName || recipient.userName || ''),
    sendDate: dateText(now),
    readDate: '2999-01-01 00:00:00',
    title,
    contents,
    removeDate: dateText(now + LOCAL_MAIL_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
    validityDate: LOCAL_MAIL_VALIDITY_DAYS,
    sendType: 1,
    sendPlayerGrades: Math.max(0, Math.floor(Number(sender.grade) || 0)),
    attachments: [],
  };
  mailbox.push(mail);
  if (Number(sender.userId) === Number(recipient.userId)) {
    sender.gameState = {
      ...senderState,
      mailbox,
      gold: senderGold - PLAYER_MAIL_COST_GOLD,
    };
  } else {
    recipient.gameState = { ...recipientState, mailbox };
    sender.gameState = { ...senderState, gold: senderGold - PLAYER_MAIL_COST_GOLD };
  }
  return {
    ok: true,
    mail,
    costGold: PLAYER_MAIL_COST_GOLD,
    senderGold: sender.gameState.gold,
  };
}

function sendGuildMail(sender, recipients, request, cost = 50, now = Date.now()) {
  if (!sender || !Array.isArray(recipients) || !recipients.length || !request
    || !sender.gameState || recipients.some((recipient) => !recipient || !recipient.gameState)) {
    return { ok: false, reason: 'account-not-found' };
  }
  if (Number(request.sendType) !== 2) return { ok: false, reason: 'unsupported-send-type' };
  const payType = Number(request.payType);
  if (payType !== 0 && payType !== 1) return { ok: false, reason: 'unsupported-pay-type' };
  const title = String(request.title || '').trim();
  const contents = String(request.contents || '').trim();
  if (!title || !contents) return { ok: false, reason: 'empty-message' };
  if (title.length > PLAYER_MAIL_MAX_TITLE_LENGTH
    || contents.length > PLAYER_MAIL_MAX_CONTENT_LENGTH) {
    return { ok: false, reason: 'message-too-long' };
  }

  const mailCost = Math.max(0, Math.floor(Number(cost) || 0));
  const senderId = Number(sender.userId) || 0;
  const states = new Map();
  const mailResults = [];
  for (const recipient of recipients) {
    const recipientId = Number(recipient.userId) || 0;
    const currentState = states.get(recipientId) || recipient.gameState;
    const mailbox = Array.isArray(currentState.mailbox)
      ? currentState.mailbox.map((entry) => ({
        ...entry,
        attachments: Array.isArray(entry.attachments)
          ? entry.attachments.map((attachment) => ({ ...attachment })) : [],
      })) : [];
    if (mailbox.length >= PLAYER_MAIL_MAX_MESSAGES) {
      return { ok: false, reason: 'mailbox-full', receiverId: recipientId };
    }
    const mailId = mailbox.reduce((highest, entry) => Math.max(highest, Number(entry.id) || 0), 0) + 1;
    const mail = {
      id: mailId,
      mailType: 1,
      sendId: senderId,
      sendNickName: String(sender.nickName || sender.userName || ''),
      receiveId: recipientId,
      receiveNickName: String(recipient.nickName || recipient.userName || ''),
      sendDate: dateText(now),
      readDate: '2999-01-01 00:00:00',
      title,
      contents,
      removeDate: dateText(now + LOCAL_MAIL_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
      validityDate: LOCAL_MAIL_VALIDITY_DAYS,
      sendType: 2,
      sendPlayerGrades: Math.max(0, Math.floor(Number(sender.grade) || 0)),
      attachments: [],
    };
    mailbox.push(mail);
    states.set(recipientId, { ...currentState, mailbox });
    mailResults.push({ recipient, mail });
  }

  const senderState = states.get(senderId) || sender.gameState;
  const bound = Math.max(0, Math.floor(Number(senderState.boundBalens ?? senderState.giftToken) || 0));
  const balens = Math.max(0, Math.floor(Number(senderState.balens ?? senderState.point) || 0));
  const useBoundFirst = payType === 0;
  if ((useBoundFirst ? bound + balens : balens) < mailCost) {
    return { ok: false, reason: 'insufficient-balens', requiredBalens: mailCost };
  }
  const fromBound = useBoundFirst ? Math.min(bound, mailCost) : 0;
  const nextSenderState = { ...senderState };
  if (senderState.boundBalens !== undefined) nextSenderState.boundBalens = bound - fromBound;
  if (senderState.giftToken !== undefined) nextSenderState.giftToken = bound - fromBound;
  if (senderState.balens !== undefined) nextSenderState.balens = balens - (mailCost - fromBound);
  if (senderState.point !== undefined) nextSenderState.point = balens - (mailCost - fromBound);
  states.set(senderId, nextSenderState);

  for (const account of [sender, ...recipients]) {
    const state = states.get(Number(account.userId));
    if (state) account.gameState = state;
  }
  return {
    ok: true,
    mails: mailResults,
    costBalens: mailCost,
    senderBoundBalens: Math.max(0, Math.floor(Number(nextSenderState.boundBalens ?? nextSenderState.giftToken) || 0)),
    senderBalens: Math.max(0, Math.floor(Number(nextSenderState.balens ?? nextSenderState.point) || 0)),
  };
}

function mailInfoPayload(mail) {
  const info = {
    id: Number(mail.id) || 0,
    mailType: Number(mail.mailType) || 2,
    sendId: Number(mail.sendId) || 0,
    sendNickName: String(mail.sendNickName || 'Local Realm'),
    receiveId: Number(mail.receiveId) || 0,
    receiveNickName: String(mail.receiveNickName || ''),
    sendDate: String(mail.sendDate || ''),
    readDate: String(mail.readDate || ''),
    title: String(mail.title || ''),
    contents: String(mail.contents || ''),
    removeDate: String(mail.removeDate || ''),
    validityDate: Number(mail.validityDate) || 0,
    isExist: true,
    sendType: Number(mail.sendType) || 0,
    sendPlayerGrades: Math.max(0, Math.floor(Number(mail.sendPlayerGrades) || 0)),
    params: '',
  };
  const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
  attachments.slice(0, 5).forEach((attachment, index) => {
    const slot = index + 1;
    info[`annex${slot}`] = 1;
    info[`annex${slot}Name`] = Number(attachment.templateId) || 0;
    info[`annex${slot}Count`] = Math.max(0, Math.floor(Number(attachment.count) || 0));
    info[`annex${slot}Grade`] = Math.max(0, Math.floor(Number(attachment.grade) || 0));
    info[`isAnnex${slot}`] = Boolean(attachment.claimed);
  });
  return info;
}

function mailListPayload(account) {
  const mails = Array.isArray(account && account.gameState && account.gameState.mailbox)
    ? account.gameState.mailbox : [];
  const mailInfos = mails.map(mailInfoPayload);
  const pageCount = mailInfos.length ? 1 : 0;
  return {
    mailInfos,
    curPage: pageCount,
    maxPage: pageCount,
  };
}

// The game frame caps a single packet at 64 KiB (MAX_GAME_PACKET_LENGTH).
// A mailbox with a few hundred mails encodes to more than that, so the whole
// list is dropped by sendGamePacket and the client shows an empty mailbox.
// Split the list into pages that always fit in one frame; the caller sends
// one MailListRspMsg per page and the client accumulates them (its 4131
// handler adds each page's mails to the mailbox model).
const MAIL_LIST_PAGE_SIZE = 50;

function mailListPages(account, pageSize = MAIL_LIST_PAGE_SIZE) {
  const mails = Array.isArray(account && account.gameState && account.gameState.mailbox)
    ? account.gameState.mailbox : [];
  const size = Math.max(1, Math.floor(pageSize) || MAIL_LIST_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(mails.length / size));
  const pages = [];
  for (let page = 0; page < totalPages; page++) {
    pages.push({
      mailInfos: mails.slice(page * size, (page + 1) * size).map(mailInfoPayload),
      curPage: page + 1,
      maxPage: totalPages,
    });
  }
  return pages;
}

function maxClaimableAttachmentCount(account, attachment, itemTemplates, bagCapacity) {
  const templateId = Math.floor(Number(attachment && attachment.templateId));
  const count = Math.floor(Number(attachment && attachment.count));
  const template = itemTemplates && itemTemplates.get(templateId);
  if (!templateId || templateId < 1 || count < 1 || !template) return 0;

  const maxStack = Math.max(1, Math.floor(Number(template.MaxCount) || 99));
  const capacity = Math.max(1, Math.floor(Number(bagCapacity) || 100));
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const playerItems = inventory.filter((item) => Number((item && item.bagType) ?? 1) === 1
    && (Number(item && item.objectId) || 0) === 0);
  const matchingStacks = playerItems.filter((item) => Number(item && item.templateId) === templateId
    && Boolean(item && item.bind) === Boolean(attachment.bind));
  const stackRoom = matchingStacks.reduce((total, item) => total
    + Math.max(0, maxStack - Math.max(0, Math.floor(Number(item && item.count) || 0))), 0);
  const occupiedPositions = new Set(playerItems.map((item) => Math.floor(Number(item && item.pos)))
    .filter((position) => Number.isInteger(position) && position >= 0 && position < capacity));
  const freeSlots = Math.max(0, capacity - occupiedPositions.size);
  return Math.min(count, stackRoom + freeSlots * maxStack);
}

function claimMailAttachments(account, request, itemTemplates, bagCapacity = 100, now = Date.now()) {
  if (!account || !request || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const mailbox = Array.isArray(account.gameState.mailbox) ? account.gameState.mailbox : [];
  const requestedIds = Array.isArray(request.mailsIdArray)
    ? request.mailsIdArray.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const reqType = Number(request.reqType) || 0;
  const uniqueRequestedIds = [...new Set(requestedIds)];
  const requestedMailId = Number(request.mailId);
  const explicitMailIds = uniqueRequestedIds.length
    ? uniqueRequestedIds
    : [requestedMailId].filter((id) => Number.isInteger(id) && id > 0);
  // The bundled client uses reqType=1 when a player opens a message. It is a
  // read-state update, never an attachment collection request.
  if (reqType === 1) {
    const updatedIds = new Set();
    const readMailIds = [];
    for (const mail of mailbox) {
      if (!explicitMailIds.includes(Number(mail.id))) continue;
      readMailIds.push(Number(mail.id));
      if (String(mail.readDate || '').startsWith('2999-')) {
        mail.readDate = dateText(now);
        updatedIds.add(Number(mail.id));
      }
    }
    if (updatedIds.size) account.gameState = { ...(account.gameState || {}), mailbox };
    return {
      ok: true,
      pickupResult: [],
      isfull: false,
      changedBag: false,
      changedMail: updatedIds.size > 0,
      readMailIds,
      readDate: updatedIds.size ? dateText(now)
        : String(mailbox.find((mail) => readMailIds.includes(Number(mail.id)))?.readDate || ''),
      validityDate: Number(mailbox.find((mail) => readMailIds.includes(Number(mail.id)))?.validityDate) || 0,
      updatedMails: mailbox.filter((mail) => updatedIds.has(Number(mail.id))).map(mailInfoPayload),
    };
  }

  // reqType=3 is the client's “claim all in this mailbox category” action;
  // mailsIdArray contains mailType values (for example [2, 4, 5]), not mail IDs.
  let mailIds = explicitMailIds;
  if (reqType === 3) {
    const requestedTypes = new Set(uniqueRequestedIds);
    mailIds = mailbox
      .filter((mail) => requestedTypes.size === 0 || requestedTypes.has(Number(mail.mailType) || 2))
      .map((mail) => Number(mail.id))
      .filter((id) => Number.isInteger(id) && id > 0);
  } else if (reqType !== 0) {
    // Unknown mail operations must not accidentally collect attachments.
    return {
      ok: true,
      pickupResult: [],
      isfull: false,
      changedBag: false,
      changedMail: false,
      updatedMails: [],
    };
  }
  const positions = Array.isArray(request.position)
    ? new Set(request.position.map(Number).filter((position) => Number.isInteger(position) && position > 0))
    : new Set();
  const pickupResult = [];
  const updatedMails = new Set();
  const readMailIds = [];
  let isfull = false;
  let changedBag = false;

  for (const mailId of mailIds) {
    const mail = mailbox.find((entry) => Number(entry.id) === mailId);
    if (!mail) continue;
    // Claim All also dismisses unread mail in the selected categories. Mark
    // each selected message read even when it has no attachment (or its
    // attachment cannot fit in the bag), then include the new state in the
    // same ReceiveMailMsg update as any successful claims.
    if (reqType === 3) {
      readMailIds.push(mailId);
      if (String(mail.readDate || '').startsWith('2999-')) {
        mail.readDate = dateText(now);
        updatedMails.add(mailId);
      }
    }
    const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
    for (let index = 0; index < Math.min(5, attachments.length); index += 1) {
      const attachment = attachments[index];
      if (attachment.claimed || (positions.size && !positions.has(index + 1))) continue;
      const priorItemIds = new Set((account.gameState.inventory || []).map((entry) => Number(entry.id) || 0));
      const attachmentCount = Math.max(0, Math.floor(Number(attachment.count) || 0));
      const drop = {
        itemId: Number(attachment.templateId),
        count: attachmentCount,
        isBind: Boolean(attachment.bind),
      };
      let granted = grantCampaignDrops(account, [drop], itemTemplates, bagCapacity);
      let claimedCount = granted.ok ? attachmentCount : 0;
      let partial = false;
      if (!granted.ok && granted.reason === 'bag-full') {
        claimedCount = maxClaimableAttachmentCount(account, attachment, itemTemplates, bagCapacity);
        if (claimedCount > 0 && claimedCount < attachmentCount) {
          granted = grantCampaignDrops(account, [{ ...drop, count: claimedCount }], itemTemplates, bagCapacity);
          partial = Boolean(granted.ok);
          if (!granted.ok) claimedCount = 0;
        } else {
          claimedCount = 0;
        }
      }
      const success = Boolean(granted.ok) && !partial;
      pickupResult.push({ mailId, attachIndex: index + 1, result: success });
      if (granted.ok && claimedCount > 0) {
        if (Math.floor(Number(attachment.validDate)) > 0 && attachment.beginDate) {
          const inventory = Array.isArray(account.gameState.inventory) ? account.gameState.inventory : [];
          const delivered = inventory.find((entry) => Number(entry.templateId) === Number(attachment.templateId)
            && Number(entry.bagType ?? 1) === 1 && Number(entry.objectId || 0) === 0
            && !priorItemIds.has(Number(entry.id) || 0));
          if (delivered) {
            account.gameState = {
              ...(account.gameState || {}),
              inventory: inventory.map((entry) => (entry === delivered
                ? { ...entry, beginDate: String(attachment.beginDate), validDate: Math.floor(Number(attachment.validDate)) }
                : entry)),
            };
          }
        }
        if (partial) {
          attachment.count = attachmentCount - claimedCount;
          isfull = true;
        } else {
          attachment.claimed = true;
        }
        changedBag = true;
        updatedMails.add(mailId);
      } else if (granted.reason === 'bag-full') {
        isfull = true;
      }
    }
  }

  if (updatedMails.size) {
    account.gameState = { ...(account.gameState || {}), mailbox };
  }
  return {
    ok: true,
    pickupResult,
    isfull,
    changedBag,
    changedMail: updatedMails.size > 0,
    readMailIds,
    updatedMails: mailbox.filter((mail) => updatedMails.has(Number(mail.id))).map(mailInfoPayload),
  };
}

function deleteMailMessages(account, request) {
  if (!account || !request || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const mailbox = Array.isArray(account.gameState.mailbox) ? account.gameState.mailbox : [];
  const reqType = Number(request.reqType) || 0;
  const requested = Array.isArray(request.delList)
    ? [...new Set(request.delList.map(Number).filter((value) => Number.isInteger(value) && value > 0))]
    : [];
  if (reqType !== 0 && reqType !== 1) return { ok: true, changedMail: false, deletedIds: [] };

  const eligible = mailbox.filter((mail) => {
    const id = Number(mail.id);
    if (reqType === 0) return requested.includes(id);
    const mailType = Number(mail.mailType) || 2;
    const isRead = String(mail.readDate || '').length > 0 && !String(mail.readDate).startsWith('2999-');
    return requested.includes(mailType) && isRead;
  });
  const deletedIds = eligible.map((mail) => Number(mail.id)).filter((id) => id > 0);
  if (deletedIds.length) {
    const deleted = new Set(deletedIds);
    account.gameState = {
      ...(account.gameState || {}),
      mailbox: mailbox.filter((mail) => !deleted.has(Number(mail.id))),
    };
  }
  return { ok: true, changedMail: deletedIds.length > 0, deletedIds };
}

function deleteUnclaimedLocalDeliveryMails(account, request) {
  if (!account || !request || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const mailbox = Array.isArray(account.gameState.mailbox) ? account.gameState.mailbox : [];
  const requested = Array.isArray(request.mailIds)
    ? [...new Set(request.mailIds.map(Number).filter((value) => Number.isInteger(value) && value > 0))]
    : [];
  if (!requested.length) return { ok: false, reason: 'invalid-mail-ids', deletedIds: [] };
  const expectedTitle = String(request.title || '');
  const expectedContents = String(request.contents || '');
  if (!expectedTitle || !expectedContents) return { ok: false, reason: 'missing-mail-identity', deletedIds: [] };

  const eligible = mailbox.filter((mail) => requested.includes(Number(mail.id))
    && Number(mail.mailType) === 2
    && Number(mail.sendId) === 0
    && String(mail.title || '') === expectedTitle
    && String(mail.contents || '') === expectedContents
    && (Array.isArray(mail.attachments) ? mail.attachments : []).length > 0
    && (Array.isArray(mail.attachments) ? mail.attachments : [])
      .every((attachment) => Number(attachment.templateId) > 0 && !attachment.claimed));
  const deletedIds = eligible.map((mail) => Number(mail.id));
  if (deletedIds.length) {
    const deleted = new Set(deletedIds);
    account.gameState = {
      ...(account.gameState || {}),
      mailbox: mailbox.filter((mail) => !deleted.has(Number(mail.id))),
    };
  }
  return { ok: true, changedMail: deletedIds.length > 0, deletedIds };
}

function deleteClaimedLocalDeliveryMails(account, request) {
  if (!account || !request || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const mailbox = Array.isArray(account.gameState.mailbox) ? account.gameState.mailbox : [];
  const requested = Array.isArray(request.mailIds)
    ? [...new Set(request.mailIds.map(Number).filter((value) => Number.isInteger(value) && value > 0))]
    : [];
  if (!requested.length) return { ok: false, reason: 'invalid-mail-ids', deletedIds: [], skippedIds: [] };
  const expectedTitle = String(request.title || '');
  const expectedContents = String(request.contents || '');
  if (!expectedTitle || !expectedContents) return { ok: false, reason: 'missing-mail-identity', deletedIds: [], skippedIds: [] };

  // Only a fully-collected local delivery mail may be removed this way:
  // system mail (mailType 2) from the local realm (sendId 0), with the exact
  // title and contents, at least one attachment, and every attachment
  // already claimed. Anything else is skipped, never deleted, so an
  // unclaimed delivery can never be lost through this path.
  const eligible = mailbox.filter((mail) => requested.includes(Number(mail.id))
    && Number(mail.mailType) === 2
    && Number(mail.sendId) === 0
    && String(mail.title || '') === expectedTitle
    && String(mail.contents || '') === expectedContents
    && (Array.isArray(mail.attachments) ? mail.attachments : []).length > 0
    && (Array.isArray(mail.attachments) ? mail.attachments : [])
      .every((attachment) => Number(attachment.templateId) > 0 && attachment.claimed === true));
  const deletedIds = eligible.map((mail) => Number(mail.id));
  const deleted = new Set(deletedIds);
  const skippedIds = requested.filter((id) => !deleted.has(id));
  if (deletedIds.length) {
    account.gameState = {
      ...(account.gameState || {}),
      mailbox: mailbox.filter((mail) => !deleted.has(Number(mail.id))),
    };
  }
  return { ok: true, changedMail: deletedIds.length > 0, deletedIds, skippedIds };
}

module.exports = {
  LOCAL_MAIL_VALIDITY_DAYS,
  PLAYER_MAIL_COST_GOLD,
  PLAYER_MAIL_MAX_MESSAGES,
  createItemDeliveryMail,
  createItemDeliveryMailBatch,
  createNoticeMail,
  sendPlayerMail,
  sendGuildMail,
  mailInfoPayload,
  mailListPayload,
  mailListPages,
  claimMailAttachments,
  deleteMailMessages,
  deleteUnclaimedLocalDeliveryMails,
  deleteClaimedLocalDeliveryMails,
};

