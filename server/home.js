'use strict';

const HOME_HOUSE_MAX_LEVEL = 80;
const HOME_STARTER_WALL_TEMPLATE_ID = 101001;
const HOME_STARTER_FLOOR_TEMPLATE_ID = 202001;
const BONFIRE_OFF = 0;
const BONFIRE_READY = 1;
const BONFIRE_ON = 2;

function nonNegativeInt(value, fallback = 0, max = 0x7fffffff) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(max, Math.floor(number))) : fallback;
}

// Millisecond epochs exceed signed 32-bit integers; IDs and counters stay bounded.
function timestamp(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(8.64e15, Math.floor(number))) : 0;
}

function ensureHomeState(account) {
  if (!account) return { state: null, changed: false };
  const gameState = account.gameState && typeof account.gameState === 'object' ? account.gameState : {};
  const previous = gameState.home && typeof gameState.home === 'object' ? gameState.home : {};
  const house = previous.house && typeof previous.house === 'object' ? previous.house : {};
  const bonfire = previous.bonfire && typeof previous.bonfire === 'object' ? previous.bonfire : {};
  const state = {
    house: {
      level: Math.max(1, nonNegativeInt(house.level, 1, HOME_HOUSE_MAX_LEVEL)),
      exp: nonNegativeInt(house.exp),
      totalLike: nonNegativeInt(house.totalLike),
      nextFurnitureId: Math.max(1, nonNegativeInt(house.nextFurnitureId, 1)),
      ownedFurniture: Array.isArray(house.ownedFurniture)
        ? house.ownedFurniture.filter((item) => item && typeof item === 'object').map((item) => ({
          furnitureId: String(item.furnitureId || ''),
          templateId: nonNegativeInt(item.templateId),
          posX: Number.isFinite(Number(item.posX)) ? Number(item.posX) : 0,
          posY: Number.isFinite(Number(item.posY)) ? Number(item.posY) : 0,
          rotation: nonNegativeInt(item.rotation, 0, 360),
        })).filter((item) => item.furnitureId && item.templateId) : [],
      placedFurnitureIds: Array.isArray(house.placedFurnitureIds)
        ? [...new Set(house.placedFurnitureIds.map(String))] : [],
      starterLayoutGranted: Boolean(house.starterLayoutGranted),
      likesReceivedToday: house.likesReceivedToday && typeof house.likesReceivedToday === 'object'
        ? { ...house.likesReceivedToday } : {},
      likeRecords: house.likeRecords && typeof house.likeRecords === 'object'
        ? { ...house.likeRecords } : {},
    },
    bonfire: {
      state: [BONFIRE_READY, BONFIRE_ON].includes(Number(bonfire.state))
        ? Number(bonfire.state) : BONFIRE_OFF,
      ownerId: nonNegativeInt(bonfire.ownerId) || nonNegativeInt(account.userId),
      houseLv: Math.max(1, nonNegativeInt(bonfire.houseLv, 1, HOME_HOUSE_MAX_LEVEL)),
      startTime: timestamp(bonfire.startTime),
      endTime: timestamp(bonfire.endTime),
      readyDurationMs: Math.max(0, nonNegativeInt(bonfire.readyDurationMs, 60000, 3600000)),
      actionDurationMs: Math.max(60000, nonNegativeInt(bonfire.actionDurationMs, 600000, 86400000)),
      isHold: Number(bonfire.isHold) ? 1 : 0,
      addExpTotal: nonNegativeInt(bonfire.addExpTotal),
      todayJoinTimes: nonNegativeInt(bonfire.todayJoinTimes),
      dateKey: String(bonfire.dateKey || ''),
      invitedUserIds: Array.isArray(bonfire.invitedUserIds)
        ? [...new Set(bonfire.invitedUserIds.map((id) => nonNegativeInt(id)).filter(Boolean))] : [],
      joinedUserIds: Array.isArray(bonfire.joinedUserIds)
        ? [...new Set(bonfire.joinedUserIds.map((id) => nonNegativeInt(id)).filter(Boolean))] : [],
      invites: Array.isArray(bonfire.invites)
        ? bonfire.invites.filter((invite) => invite && typeof invite === 'object').map((invite) => ({
          inviteUserId: nonNegativeInt(invite.inviteUserId),
          inviteUserName: String(invite.inviteUserName || ''),
          startTime: timestamp(invite.startTime),
        })) : [],
    },
    likesSent: previous.likesSent && typeof previous.likesSent === 'object' ? { ...previous.likesSent } : {},
    bonfireInvites: Array.isArray(previous.bonfireInvites)
      ? previous.bonfireInvites.filter((invite) => invite && typeof invite === 'object').map((invite) => ({
        ownerId: nonNegativeInt(invite.ownerId),
        ownerName: String(invite.ownerName || ''),
        startTime: timestamp(invite.startTime),
      })) : [],
  };
  // Every new home starts with one free wall style and one free floor style.
  // The client expands each placed wall/floor entry into the room's full grid;
  // with no entries, the House scene is just a black canvas.
  if (!state.house.starterLayoutGranted) {
    const ownedById = new Map(state.house.ownedFurniture.map((item) => [item.furnitureId, item]));
    const starterPieces = [
      { furnitureId: 'house-starter-wall', templateId: HOME_STARTER_WALL_TEMPLATE_ID },
      { furnitureId: 'house-starter-floor', templateId: HOME_STARTER_FLOOR_TEMPLATE_ID },
    ];
    for (const piece of starterPieces) {
      const hasPlacedType = state.house.placedFurnitureIds.some((id) => {
        const item = ownedById.get(id);
        return item && Math.floor(Number(item.templateId) / 10000)
          === Math.floor(piece.templateId / 10000);
      });
      if (hasPlacedType) continue;
      if (!ownedById.has(piece.furnitureId)) {
        const item = { ...piece, posX: 0, posY: 0, rotation: 0 };
        state.house.ownedFurniture.push(item);
        ownedById.set(item.furnitureId, item);
      }
      state.house.placedFurnitureIds.push(piece.furnitureId);
    }
    state.house.starterLayoutGranted = true;
  }
  const changed = JSON.stringify(previous) !== JSON.stringify(state);
  if (changed) account.gameState = { ...gameState, home: state };
  return { state, changed };
}

function upgradeHouse(house, gainedExp, houseUpgradeRows) {
  let exp = nonNegativeInt(house.exp) + nonNegativeInt(gainedExp);
  let level = Math.max(1, nonNegativeInt(house.level, 1, HOME_HOUSE_MAX_LEVEL));
  const byLevel = houseUpgradeRows instanceof Map
    ? houseUpgradeRows : new Map((houseUpgradeRows || []).map((row) => [Number(row.Grades), row]));
  while (level < HOME_HOUSE_MAX_LEVEL) {
    const next = byLevel.get(level + 1);
    const need = nonNegativeInt(next && next.Data);
    if (!need || exp < need) break;
    exp -= need;
    level += 1;
  }
  house.level = level;
  house.exp = exp;
}

function furniturePayload(item) {
  return {
    furnitureId: String(item.furnitureId),
    posX: Number(item.posX) || 0,
    posY: Number(item.posY) || 0,
    templateId: nonNegativeInt(item.templateId),
    rotation: nonNegativeInt(item.rotation, 0, 360),
  };
}

function houseInfoPayload(account, ownerAccount = account) {
  const { state } = ensureHomeState(ownerAccount);
  if (!state) return null;
  const owned = state.house.ownedFurniture;
  const placedIds = new Set(state.house.placedFurnitureIds);
  const byId = new Map(owned.map((item) => [item.furnitureId, item]));
  const furniture = state.house.placedFurnitureIds.map((id) => byId.get(id)).filter(Boolean).map(furniturePayload);
  const furnitureList = owned.filter((item) => !placedIds.has(item.furnitureId)).map(furniturePayload);
  return {
    owner: nonNegativeInt(ownerAccount.userId),
    furniture,
    furnitureList,
    houseLevel: state.house.level,
    houseExp: state.house.exp,
    totalLike: state.house.totalLike,
    ownerName: String(ownerAccount.nickName || ownerAccount.userName || ''),
  };
}

function houseFriendStatePayload(account, friendIds = [], now = Date.now()) {
  const { state } = ensureHomeState(account);
  const dayKey = new Date(now).toISOString().slice(0, 10);
  const ids = Array.isArray(friendIds) ? friendIds : [];
  const friendLikeState = {};
  for (const rawId of ids) {
    const id = nonNegativeInt(rawId);
    if (!id) continue;
    friendLikeState[String(id)] = state.likesSent[String(id)] === dayKey ? 1 : 0;
  }
  return { friendIds: friendLikeState, likeRecords: { ...state.house.likeRecords } };
}

function parseFurnitureCost(value) {
  const parts = String(value || '').split(',').map((part) => Number(part.trim()));
  if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
  const [templateId, count] = parts.map((part) => Math.floor(part));
  return templateId > 0 && count > 0 ? { templateId, count } : null;
}

function consumeInventoryItem(account, templateId, count) {
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory.map((item) => ({ ...item })) : [];
  let remaining = count;
  for (let index = inventory.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const item = inventory[index];
    if (Number(item.templateId) !== templateId || Number(item.bagType ?? 1) !== 1
      || Number(item.objectId) > 0) continue;
    const available = nonNegativeInt(item.count);
    const used = Math.min(available, remaining);
    remaining -= used;
    if (used === available) inventory.splice(index, 1);
    else item.count = available - used;
  }
  if (remaining > 0) return false;
  account.gameState = { ...(account.gameState || {}), inventory };
  return true;
}

function applyHouseOperation(account, request, {
  furnitureTemplates = new Map(), houseUpgradeRows = new Map(),
  furnitureLikeExp = 1, likeLimit = 10,
  targetAccount = null, now = Date.now(),
} = {}) {
  if (!account || !request) return { ok: false, changed: false, reason: 'missing-account-or-request' };
  const { state, changed: initialized } = ensureHomeState(account);
  const op = Math.floor(Number(request.op) || 0);
  if (op === 1) {
    const owner = targetAccount || account;
    const targetInitialized = ensureHomeState(owner).changed;
    return {
      ok: true,
      changed: initialized || targetInitialized,
      kind: 'house',
      payload: houseInfoPayload(account, owner),
      targetAccount: owner,
    };
  }
  if (op === 5) return {
    ok: true, changed: initialized, kind: 'friends', payload: houseFriendStatePayload(account, request.friendIds, now),
  };

  if (op === 2) {
    if (!Array.isArray(request.furniture)) return { ok: false, changed: false, reason: 'invalid-furniture-layout' };
    const ownedById = new Map(state.house.ownedFurniture.map((item) => [item.furnitureId, item]));
    const seen = new Set();
    const placed = [];
    for (const incoming of request.furniture) {
      const id = String(incoming && incoming.furnitureId || '');
      const owned = ownedById.get(id);
      const templateId = nonNegativeInt(incoming && incoming.templateId);
      const template = furnitureTemplates.get(templateId);
      const posX = Number(incoming && incoming.posX);
      const posY = Number(incoming && incoming.posY);
      const rotation = Number(incoming && incoming.rotation);
      if (!owned || seen.has(id) || !template || templateId !== owned.templateId
        || !Number.isFinite(posX) || !Number.isFinite(posY) || Math.abs(posX) > 5000 || Math.abs(posY) > 5000
        || !Number.isInteger(rotation) || rotation < 0 || rotation > 360) {
        return { ok: false, changed: false, reason: 'invalid-furniture-layout' };
      }
      seen.add(id);
      placed.push({ ...owned, posX, posY, rotation });
    }
    state.house.ownedFurniture = state.house.ownedFurniture.map((item) => {
      const replacement = placed.find((entry) => entry.furnitureId === item.furnitureId);
      return replacement || { ...item, posX: 0, posY: 0, rotation: 0 };
    });
    state.house.placedFurnitureIds = placed.map((item) => item.furnitureId);
    account.gameState = { ...(account.gameState || {}), home: state };
    return { ok: true, changed: true, kind: 'house', payload: houseInfoPayload(account) };
  }

  if (op === 6) {
    const templateId = nonNegativeInt(request.buyId);
    const template = furnitureTemplates.get(templateId);
    if (!template) return { ok: false, changed: false, reason: 'unknown-furniture' };
    const cost = parseFurnitureCost(template.NeedItem);
    if (!cost) return { ok: false, changed: false, reason: 'furniture-not-purchasable' };
    if (Number(template.NeedLevel) > state.house.level) {
      return { ok: false, changed: false, reason: 'house-level-too-low' };
    }
    if (!consumeInventoryItem(account, cost.templateId, cost.count)) {
      return { ok: false, changed: false, reason: 'insufficient-furniture-tickets' };
    }
    const furnitureId = String(state.house.nextFurnitureId++);
    state.house.ownedFurniture.push({ furnitureId, templateId, posX: 0, posY: 0, rotation: 0 });
    upgradeHouse(state.house, template.AddExp, houseUpgradeRows);
    account.gameState = { ...(account.gameState || {}), home: state };
    return { ok: true, changed: true, kind: 'house', payload: houseInfoPayload(account), cost };
  }

  if (op === 4) {
    const friendId = nonNegativeInt(request.friendId);
    if (!friendId || friendId === nonNegativeInt(account.userId)) {
      return { ok: false, changed: initialized, reason: 'cannot-admire-self' };
    }
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (state.likesSent[String(friendId)] === dayKey) {
      return { ok: false, changed: initialized, reason: 'already-admired-today' };
    }
    const likesSentToday = Object.values(state.likesSent).filter((date) => date === dayKey).length;
    if (likesSentToday >= Math.max(0, nonNegativeInt(likeLimit, 10))) {
      return { ok: false, changed: initialized, reason: 'daily-house-like-limit' };
    }
    const target = targetAccount;
    if (!target || nonNegativeInt(target.userId) !== friendId) {
      return { ok: false, changed: initialized, reason: 'house-owner-not-found' };
    }
    const targetState = ensureHomeState(target).state;
    state.likesSent[String(friendId)] = dayKey;
    targetState.house.likesReceivedToday[String(account.userId)] = dayKey;
    targetState.house.totalLike += 1;
    upgradeHouse(targetState.house, furnitureLikeExp, houseUpgradeRows);
    targetState.house.likeRecords[String(now)] = `${String(account.nickName || account.userName || '')} liked your house`;
    account.gameState = { ...(account.gameState || {}), home: state };
    target.gameState = { ...(target.gameState || {}), home: targetState };
    return {
      ok: true, changed: true, kind: 'admire', payload: houseInfoPayload(account, target),
      targetAccount: target,
    };
  }
  return { ok: false, changed: initialized, reason: 'unsupported-house-operation' };
}

function currentBonfirePayload(account, now = Date.now()) {
  const { state } = ensureHomeState(account);
  const bonfire = state.bonfire;
  const today = new Date(now).toISOString().slice(0, 10);
  if (bonfire.dateKey !== today) {
    bonfire.dateKey = today;
    bonfire.todayJoinTimes = 0;
    bonfire.joinedUserIds = [];
    account.gameState = { ...(account.gameState || {}), home: state };
  }
  if ([BONFIRE_READY, BONFIRE_ON].includes(bonfire.state) && bonfire.endTime <= now) {
    bonfire.state = BONFIRE_OFF;
    bonfire.ownerId = nonNegativeInt(account.userId);
    bonfire.isHold = 0;
    bonfire.startTime = 0;
    bonfire.endTime = 0;
    bonfire.readyDurationMs = 60000;
    bonfire.actionDurationMs = 600000;
    bonfire.addExpTotal = 0;
    bonfire.invitedUserIds = [];
    bonfire.invites = [];
    account.gameState = { ...(account.gameState || {}), home: state };
  } else if (bonfire.state === BONFIRE_READY
    && now >= bonfire.startTime + bonfire.readyDurationMs) {
    bonfire.state = BONFIRE_ON;
    account.gameState = { ...(account.gameState || {}), home: state };
  }
  return {
    state: bonfire.state,
    ownerId: bonfire.ownerId,
    houseLv: state.house.level,
    startTime: bonfire.startTime,
    endTime: bonfire.endTime,
    isHold: bonfire.isHold,
    addExpTotal: bonfire.addExpTotal,
    todayJoinTimes: bonfire.todayJoinTimes,
  };
}

function bonfireInvitePayload(account, { incoming = false } = {}) {
  const { state } = ensureHomeState(account);
  const invites = incoming
    ? state.bonfireInvites.map((invite) => ({
      inviteUserId: invite.ownerId,
      inviteUserName: invite.ownerName,
      startTime: invite.startTime,
    }))
    : state.bonfire.invites.map((invite) => ({
      inviteUserId: invite.inviteUserId,
      inviteUserName: invite.inviteUserName,
      startTime: invite.startTime,
    }));
  return { inviteList: invites, todayJoinTimes: state.bonfire.todayJoinTimes };
}

function bonfireFriendStatePayload(account, friendIds = []) {
  const { state } = ensureHomeState(account);
  const friendsState = {};
  if (Array.isArray(friendIds)) {
    for (const rawId of friendIds) {
      const id = nonNegativeInt(rawId);
      if (id) friendsState[String(id)] = state.bonfire.invitedUserIds.includes(id) ? 1 : 0;
    }
  }
  return { friendsState };
}

function applyBonfireOperation(account, request, {
  now = Date.now(), readyDurationMs = 60000, durationMs = 600000,
} = {}) {
  if (!account || !request) return { ok: false, changed: false, reason: 'missing-account-or-request' };
  const { state, changed: initialized } = ensureHomeState(account);
  const op = Math.floor(Number(request.op) || 0);
  const bonfire = state.bonfire;
  const beforeBonfire = JSON.stringify(bonfire);
  currentBonfirePayload(account, now);
  const refreshed = ensureHomeState(account);
  const activeState = refreshed.state;
  const activeBonfire = activeState.bonfire;
  const expired = beforeBonfire !== JSON.stringify(activeBonfire);

  if (op === 1) return { ok: true, changed: initialized || expired, kind: 'state', payload: currentBonfirePayload(account, now) };
  if (op === 6) return { ok: true, changed: initialized || expired, kind: 'friends', payload: bonfireFriendStatePayload(account, request.friendIds) };
  if (op === 2) {
    if ([BONFIRE_READY, BONFIRE_ON].includes(activeBonfire.state) && activeBonfire.endTime > now) {
      return { ok: true, changed: initialized || expired, kind: 'state', payload: currentBonfirePayload(account, now) };
    }
    const previousDateKey = activeBonfire.dateKey;
    activeBonfire.state = BONFIRE_READY;
    activeBonfire.ownerId = nonNegativeInt(account.userId);
    activeBonfire.houseLv = activeState.house.level;
    activeBonfire.startTime = timestamp(now);
    activeBonfire.readyDurationMs = Math.max(0, nonNegativeInt(readyDurationMs, 60000, 3600000));
    activeBonfire.actionDurationMs = Math.max(60000, nonNegativeInt(durationMs, 600000, 86400000));
    activeBonfire.endTime = activeBonfire.startTime + activeBonfire.readyDurationMs + activeBonfire.actionDurationMs;
    activeBonfire.isHold = 0;
    activeBonfire.addExpTotal = 0;
    activeBonfire.dateKey = new Date(now).toISOString().slice(0, 10);
    activeBonfire.todayJoinTimes = activeBonfire.dateKey === previousDateKey ? activeBonfire.todayJoinTimes : 0;
    activeBonfire.invitedUserIds = [];
    activeBonfire.joinedUserIds = [];
    activeBonfire.invites = [];
    account.gameState = { ...(account.gameState || {}), home: activeState };
    return { ok: true, changed: true, kind: 'state', payload: currentBonfirePayload(account, now) };
  }
  if (op === 3) {
    const invitedUserId = nonNegativeInt(request.friendId);
    if (!invitedUserId || invitedUserId === nonNegativeInt(account.userId)) {
      return { ok: false, changed: initialized, reason: 'invalid-bonfire-invite' };
    }
    if (activeBonfire.invites.some((invite) => invite.inviteUserId === invitedUserId)) {
      return { ok: true, changed: initialized, kind: 'invite', payload: bonfireInvitePayload(account) };
    }
    activeBonfire.invitedUserIds = [...new Set([...activeBonfire.invitedUserIds, invitedUserId])];
    activeBonfire.invites.push({ inviteUserId: invitedUserId, inviteUserName: '', startTime: timestamp(now) });
    account.gameState = { ...(account.gameState || {}), home: activeState };
    return { ok: true, changed: true, kind: 'invite', payload: bonfireInvitePayload(account), invitedUserId };
  }
  if (op === 4) {
    const ownerId = nonNegativeInt(request.inviteUserId);
    const invite = state.bonfireInvites.find((entry) => entry.ownerId === ownerId);
    if (!ownerId || !invite) {
      return { ok: false, changed: initialized, reason: 'bonfire-invitation-not-found' };
    }
    return { ok: true, changed: initialized, kind: 'accepted', ownerId };
  }
  if (op === 7) {
    if (bonfire.isHold) {
      state.bonfire = {
        ...bonfire,
        state: BONFIRE_OFF,
        ownerId: nonNegativeInt(account.userId),
        houseLv: state.house.level,
        startTime: 0,
        endTime: 0,
        isHold: 0,
        addExpTotal: 0,
        invitedUserIds: [],
        invites: [],
      };
      account.gameState = { ...(account.gameState || {}), home: state };
      return { ok: true, changed: true, kind: 'state', payload: currentBonfirePayload(account, now) };
    }
    return { ok: true, changed: initialized || expired, kind: 'state', payload: currentBonfirePayload(account, now) };
  }
  return { ok: false, changed: initialized, reason: 'unsupported-bonfire-operation' };
}

function recordBonfireInvitation(targetAccount, ownerAccount, now = Date.now()) {
  if (!targetAccount || !ownerAccount || nonNegativeInt(targetAccount.userId) === nonNegativeInt(ownerAccount.userId)) return false;
  const { state } = ensureHomeState(targetAccount);
  state.bonfireInvites = state.bonfireInvites.filter((invite) => invite.ownerId !== nonNegativeInt(ownerAccount.userId));
  state.bonfireInvites.push({
    ownerId: nonNegativeInt(ownerAccount.userId),
    ownerName: String(ownerAccount.nickName || ownerAccount.userName || ''),
    startTime: timestamp(now),
  });
  targetAccount.gameState = { ...(targetAccount.gameState || {}), home: state };
  return true;
}

function acceptBonfireInvitation(account, ownerAccount, now = Date.now()) {
  if (!account || !ownerAccount) return false;
  const { state } = ensureHomeState(account);
  const ownerState = ensureHomeState(ownerAccount).state;
  if (!state.bonfireInvites.some((invite) => invite.ownerId === nonNegativeInt(ownerAccount.userId))) return false;
  const ownerPayload = currentBonfirePayload(ownerAccount, now);
  if (![BONFIRE_READY, BONFIRE_ON].includes(ownerPayload.state) || ownerPayload.endTime <= now
    || !ownerState.bonfire.invitedUserIds.includes(nonNegativeInt(account.userId))) return false;
  const visitorId = nonNegativeInt(account.userId);
  const activeVisitorBonfire = state.bonfire;
  if (activeVisitorBonfire.isHold && activeVisitorBonfire.endTime > now
    && activeVisitorBonfire.ownerId !== nonNegativeInt(ownerAccount.userId)) return false;
  if (ownerState.bonfire.joinedUserIds.includes(visitorId)) {
    state.bonfireInvites = state.bonfireInvites.filter((invite) => invite.ownerId !== nonNegativeInt(ownerAccount.userId));
    account.gameState = { ...(account.gameState || {}), home: state };
    return true;
  }
  state.bonfireInvites = state.bonfireInvites.filter((invite) => invite.ownerId !== nonNegativeInt(ownerAccount.userId));
  state.bonfire.state = ownerPayload.state;
  state.bonfire.ownerId = nonNegativeInt(ownerAccount.userId);
  state.bonfire.houseLv = ownerState.house.level;
  state.bonfire.startTime = ownerState.bonfire.startTime;
  state.bonfire.endTime = ownerState.bonfire.endTime;
  state.bonfire.readyDurationMs = ownerState.bonfire.readyDurationMs;
  state.bonfire.actionDurationMs = ownerState.bonfire.actionDurationMs;
  state.bonfire.isHold = 1;
  state.bonfire.addExpTotal = ownerState.bonfire.addExpTotal;
  account.gameState = { ...(account.gameState || {}), home: state };
  ownerState.bonfire.joinedUserIds.push(visitorId);
  ownerAccount.gameState = { ...(ownerAccount.gameState || {}), home: ownerState };
  return true;
}

module.exports = {
  HOME_HOUSE_MAX_LEVEL,
  BONFIRE_OFF,
  BONFIRE_READY,
  BONFIRE_ON,
  ensureHomeState,
  houseInfoPayload,
  houseFriendStatePayload,
  applyHouseOperation,
  currentBonfirePayload,
  bonfireInvitePayload,
  bonfireFriendStatePayload,
  applyBonfireOperation,
  recordBonfireInvitation,
  acceptBonfireInvitation,
};
