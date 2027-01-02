'use strict';

const { nonNegativeInt } = require('./currencies');

function appellRowsById(appellTemplates) {
  const rows = appellTemplates instanceof Map
    ? [...appellTemplates.values()]
    : Array.isArray(appellTemplates) ? appellTemplates : [];
  return new Map(rows.map((row) => [Number(row && row.TemplateId), row])
    .filter(([id]) => Number.isInteger(id) && id > 0));
}

function timedAppellExpiry(account, appellId, nowMs = Date.now()) {
  const timed = account && account.gameState && account.gameState.timedAppells;
  const raw = timed && typeof timed === 'object' ? timed[String(appellId)] : null;
  const expiry = typeof raw === 'number' ? raw : Number(raw && raw.expiresAt);
  return Number.isFinite(expiry) && expiry > nowMs ? expiry : 0;
}

function formatAppellDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function ownedAppellIds(account, appellTemplates, nowMs = Date.now()) {
  const rows = appellRowsById(appellTemplates);
  const stored = Array.isArray(account && account.gameState && account.gameState.ownedAppellIds)
    ? account.gameState.ownedAppellIds : [];
  const timed = account && account.gameState && account.gameState.timedAppells;
  const timedIds = timed && typeof timed === 'object'
    ? Object.keys(timed).map((id) => Number(id)).filter((id) => timedAppellExpiry(account, id, nowMs) > 0)
    : [];
  return [...new Set([...stored, ...timedIds].map((id) => Math.floor(Number(id) || 0)))]
    .filter((id) => rows.has(id))
    .sort((a, b) => a - b);
}

function appellInfo(appellId, isGet = true, validDate = '') {
  return {
    appellId: Math.max(0, Math.floor(Number(appellId) || 0)),
    isGet: Boolean(isGet),
    value: '',
    validDate: String(validDate || ''),
  };
}

function appellListPayload(account, appellTemplates, nowMs = Date.now()) {
  const ownedIds = ownedAppellIds(account, appellTemplates, nowMs);
  return {
    appells: ownedIds.map((id) => {
      const expiry = timedAppellExpiry(account, id, nowMs);
      return appellInfo(id, true, expiry ? formatAppellDate(expiry) : '');
    }),
  };
}

function consumeOneFromBag(account, request) {
  const gameState = account && account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const position = Number(request && request.pos);
  const count = Math.floor(Number(request && request.count) || 1);
  if (bagType !== 1 || !Number.isInteger(position) || count !== 1) {
    return { ok: false, reason: 'invalid-appell-card-request' };
  }
  const index = inventory.findIndex((entry) => Number(entry && entry.pos) === position
    && Number(entry && (entry.bagType ?? 1)) === bagType
    && (Number(entry && entry.objectId) || 0) === 0);
  if (index < 0 || nonNegativeInt(inventory[index].count) < 1) {
    return { ok: false, reason: 'insufficient-count' };
  }
  const nextInventory = inventory.map((entry) => ({ ...entry }));
  nextInventory[index].count = nonNegativeInt(nextInventory[index].count) - 1;
  if (nextInventory[index].count === 0) nextInventory.splice(index, 1);
  return { ok: true, inventory: nextInventory };
}

function unlockAppellFromItem(account, request, itemTemplate, appellTemplates, nowMs = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const sonType = Number(itemTemplate && itemTemplate.SonType);
  if (!itemTemplate || Number(itemTemplate.MasterType) !== 2 || ![221, 224].includes(sonType)) {
    return { ok: false, reason: 'not-an-appell-card' };
  }
  const appellId = Math.floor(Number(itemTemplate.Property1) || 0);
  const appell = appellRowsById(appellTemplates).get(appellId);
  if (!appellId || !appell) return { ok: false, reason: 'appell-template-missing' };
  if (sonType === 224) {
    const durationDays = Math.floor(Number(appell.Time) || 0);
    if (durationDays <= 0) return { ok: false, reason: 'appell-duration-missing' };
    const currentExpiry = timedAppellExpiry(account, appellId, nowMs);
    const expiresAt = Math.max(nowMs, currentExpiry) + durationDays * 24 * 60 * 60 * 1000;
    const consumed = consumeOneFromBag(account, request);
    if (!consumed.ok) return consumed;
    account.gameState = {
      ...(account.gameState || {}),
      inventory: consumed.inventory,
      timedAppells: {
        ...((account.gameState && account.gameState.timedAppells) || {}),
        [String(appellId)]: { expiresAt },
      },
    };
    return {
      ok: true,
      resource: 'appell',
      consumed: 1,
      appellId,
      durationDays,
      durationExtended: currentExpiry > nowMs,
      expiresAt,
      appellInfo: appellInfo(appellId, true, formatAppellDate(expiresAt)),
    };
  }
  // The release card points directly to its title with Property1. Some older
  // release rows have a stale Para item ID, so accept either explicit mapping.
  const configuredCardIds = Array.isArray(appell.Para)
    ? appell.Para.map((id) => Math.floor(Number(id) || 0)) : [];
  const directMapping = appellId === Math.floor(Number(itemTemplate.Property1) || 0);
  if (!directMapping && !configuredCardIds.includes(Number(itemTemplate.TemplateId))) {
    return { ok: false, reason: 'appell-card-mismatch' };
  }
  const owned = ownedAppellIds(account, appellTemplates, nowMs);
  if (owned.includes(appellId)) return { ok: false, reason: 'appell-already-owned', appellId };
  const consumed = consumeOneFromBag(account, request);
  if (!consumed.ok) return consumed;
  // Using a permanent title card activates the title at once: the card is
  // the activation, so the title is equipped here instead of leaving the
  // player to find it in the titles panel. This matters for titles like
  // "Ilumine o Mundo" (218), whose text is hidden (IsHide 1) and which
  // grant no stats, so an unlock alone is invisible in-game.
  account.gameState = {
    ...(account.gameState || {}),
    inventory: consumed.inventory,
    ownedAppellIds: [...owned, appellId].sort((a, b) => a - b),
    appellId,
  };
  return {
    ok: true, resource: 'appell', consumed: 1, appellId,
    equipped: true, appellInfo: appellInfo(appellId),
  };
}

function exchangeAppell(account, request, appellTemplates, nowMs = Date.now()) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const appellId = Math.max(0, Math.floor(Number(request && request.appellId) || 0));
  if (Boolean(request && request.look)) {
    return {
      ok: true,
      operation: 'list',
      payload: appellListPayload(account, appellTemplates, nowMs),
    };
  }
  if (appellId !== 0 && !ownedAppellIds(account, appellTemplates, nowMs).includes(appellId)) {
    return { ok: false, reason: 'appell-not-owned', appellId };
  }
  const row = appellId === 0 ? null : appellRowsById(appellTemplates).get(appellId);
  const job = Math.max(0, Math.floor(Number(account.job) || 0));
  if (row && Number(row.Job) > 0 && Number(row.Job) !== job) {
    return { ok: false, reason: 'appell-job-mismatch', appellId };
  }
  const gameState = account.gameState || {};
  account.gameState = { ...gameState, appellId };
  return {
    ok: true,
    operation: 'equip',
    appellId,
    appellInfo: appellId ? appellInfo(appellId, true, formatAppellDate(timedAppellExpiry(account, appellId, nowMs)))
      : appellInfo(0, false),
    payload: appellListPayload(account, appellTemplates, nowMs),
  };
}

function equippedAppellId(account, appellTemplates, nowMs = Date.now()) {
  const appellId = Math.max(0, Math.floor(Number(account && account.gameState && account.gameState.appellId) || 0));
  if (appellId && account && account.gameState && account.gameState.timedAppells
    && Object.prototype.hasOwnProperty.call(account.gameState.timedAppells, String(appellId))
    && !timedAppellExpiry(account, appellId, nowMs)) return 0;
  return appellRowsById(appellTemplates).has(appellId) ? appellId : 0;
}

function equippedAppellSkillIds(account, appellTemplates) {
  const appellId = equippedAppellId(account, appellTemplates);
  const row = appellRowsById(appellTemplates).get(appellId);
  return row && Array.isArray(row.Skills)
    ? [...new Set(row.Skills.map((id) => Math.floor(Number(id) || 0)).filter((id) => id > 0))]
    : [];
}

module.exports = {
  appellInfo,
  appellListPayload,
  equippedAppellId,
  exchangeAppell,
  equippedAppellSkillIds,
  ownedAppellIds,
  unlockAppellFromItem,
};
