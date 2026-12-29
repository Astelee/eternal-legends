'use strict';

const { grantCampaignDrop } = require('./campaign-drops');
const { createItemDeliveryMail } = require('./local-mail');

const CAMPAIGN_BLITZ_TYPE = 1;
const CAMPAIGN_BLITZ_STAMINA_COST = 20;
// The bundled campaign Blitz panel (MopupWnd) sends two box checkboxes with
// the Mopup request: openSilverBox (gold) and openSecretBox (Mystery Box).
// The Mystery Box is the "usar chave" option: it spends Skeleton Keys
// (templateId 208005 — the same key the Temple, Inner Temple and Orc Plains
// mystery boxes use, one key per box) and, per run, rolls for the whole
// campaign drop pool instead of a single random item. No percentage for the
// all-items roll exists in the release data (t_s_campaign has no box fields
// and t_s_config has no mopup box rate), so the roll uses the 50% the player
// asked for. The Silver Box is left as-is (ignored, as before): it was not
// requested and its gold cost is a separate mechanic.
const CAMPAIGN_BLITZ_MYSTERY_BOX_KEY_ITEM_ID = 208005;
const CAMPAIGN_BLITZ_MYSTERY_BOX_KEYS_PER_RUN = 1;
const CAMPAIGN_BLITZ_MYSTERY_BOX_ALL_ITEMS_CHANCE = 0.5;
const CAMPAIGN_BLITZ_STATUS = Object.freeze({
  RUNNING: 1,
  COMPLETE: 10,
  CANCELLED: 11,
  INVALID: 2,
  INSUFFICIENT_STAMINA: 6,
  EMPTY: 9,
});

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
}

function countBagItems(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : []).reduce((sum, item) => (
    Number(item?.bagType ?? 1) === 1
      && (Number(item && item.objectId) || 0) === 0
      && Number(item && item.templateId) === Number(templateId)
      ? sum + Math.max(0, Number(item && item.count) || 0)
      : sum
  ), 0);
}

function consumeBagItems(inventory, templateId, count) {
  let remaining = Math.max(0, Math.floor(Number(count) || 0));
  const next = (Array.isArray(inventory) ? inventory : []).map((item) => ({ ...item }));
  for (const item of next) {
    if (remaining <= 0) break;
    if (Number(item?.bagType ?? 1) !== 1 || (Number(item && item.objectId) || 0) !== 0
      || Number(item && item.templateId) !== Number(templateId)) continue;
    const take = Math.min(Math.max(0, Number(item.count) || 0), remaining);
    item.count = Math.max(0, Number(item.count) || 0) - take;
    remaining -= take;
  }
  return next.filter((item) => Math.max(0, Number(item.count) || 0) > 0);
}

function restoreBagItems(inventory, templateId, count, maxCount = 9999) {
  const next = (Array.isArray(inventory) ? inventory : []).map((item) => ({ ...item }));
  let remaining = Math.max(0, Math.floor(Number(count) || 0));
  for (const item of next) {
    if (remaining <= 0) break;
    if (Number(item?.bagType ?? 1) !== 1 || (Number(item && item.objectId) || 0) !== 0
      || Number(item && item.templateId) !== Number(templateId)) continue;
    const room = Math.max(0, Math.max(1, Math.floor(Number(maxCount) || 9999))
      - Math.max(0, Number(item.count) || 0));
    const amount = Math.min(room, remaining);
    if (amount > 0) {
      item.count = Math.max(0, Number(item.count) || 0) + amount;
      remaining -= amount;
    }
  }
  if (remaining > 0) {
    const occupied = new Set(next
      .filter((item) => Number(item?.bagType ?? 1) === 1 && (Number(item && item.objectId) || 0) === 0)
      .map((item) => Number(item.pos)).filter((pos) => Number.isInteger(pos) && pos >= 0));
    const nextId = next.reduce((highest, item) => Math.max(highest, Number(item && item.id) || 0), 0) + 1;
    for (let position = 0; position < 1000 && remaining > 0; position += 1) {
      if (occupied.has(position)) continue;
      const stack = Math.min(Math.max(1, Math.floor(Number(maxCount) || 9999)), remaining);
      next.push({
        id: nextId, templateId, count: stack, bagType: 1, objectId: 0, pos: position, bind: false,
      });
      occupied.add(position);
      remaining -= stack;
    }
  }
  return next;
}

function campaignBlitzDropItems(sweep) {
  const totals = new Map();
  for (const result of Array.isArray(sweep && sweep.results) ? sweep.results : []) {
    for (const item of Array.isArray(result && result.items) ? result.items : []) {
      const templateId = int(item && item.templateId);
      const count = Math.max(0, int(item && item.count));
      if (templateId > 0 && count > 0) totals.set(templateId, (totals.get(templateId) || 0) + count);
    }
  }
  return [...totals].map(([templateId, count]) => ({ templateId, count }));
}

function startCampaignBlitz(account, {
  campaign,
  campaignId,
  count,
  completed = false,
  itemTemplates,
  staminaCost = CAMPAIGN_BLITZ_STAMINA_COST,
  secondsPerRun = 1,
  settlementDelayMs,
  maxCount = 250,
  useMysteryBox = false,
  mysteryBoxKeyItemId = CAMPAIGN_BLITZ_MYSTERY_BOX_KEY_ITEM_ID,
  mysteryBoxKeysPerRun = CAMPAIGN_BLITZ_MYSTERY_BOX_KEYS_PER_RUN,
  mysteryBoxAllItemsChance = CAMPAIGN_BLITZ_MYSTERY_BOX_ALL_ITEMS_CHANCE,
  now = Date.now(),
  random = Math.random,
} = {}) {
  const gameState = { ...(account && account.gameState || {}) };
  const active = gameState.campaignSweep;
  const id = int(campaignId || campaign && campaign.CampaignId);
  const requestedCount = int(count);
  const cost = Math.max(1, int(staminaCost, CAMPAIGN_BLITZ_STAMINA_COST));
  const runLimit = Math.max(1, int(maxCount, 250));

  if (!account || !campaign || !id || !completed) {
    return { ok: false, reason: 'campaign-not-cleared', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  if (active && active.status === 'running') {
    if (Number(active.campaignId) === id && Number(active.count) === requestedCount) {
      return { ok: true, duplicate: true, sweep: active };
    }
    return { ok: false, reason: 'sweep-already-running', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  const stamina = Math.max(0, int(gameState.weary));
  if (requestedCount < 1 || requestedCount > runLimit) {
    return { ok: false, reason: 'invalid-count', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }
  if (requestedCount * cost > stamina) {
    return { ok: false, reason: 'insufficient-stamina', status: CAMPAIGN_BLITZ_STATUS.INSUFFICIENT_STAMINA };
  }

  // The Mystery Box ("usar chave") spends one Skeleton Key per run, up
  // front, like the Temple mystery boxes. The keys are only deducted once
  // every check below passes, together with the stamina reservation.
  const keyItemId = int(mysteryBoxKeyItemId);
  const keysPerRun = Math.max(0, int(mysteryBoxKeysPerRun, CAMPAIGN_BLITZ_MYSTERY_BOX_KEYS_PER_RUN));
  const allItemsChance = Math.max(0, Math.min(1,
    Number(mysteryBoxAllItemsChance ?? CAMPAIGN_BLITZ_MYSTERY_BOX_ALL_ITEMS_CHANCE) || 0));
  const wantsMysteryBox = Boolean(useMysteryBox) && keysPerRun > 0 && keyItemId > 0;
  const keysNeeded = wantsMysteryBox ? requestedCount * keysPerRun : 0;
  if (wantsMysteryBox
    && countBagItems(gameState.inventory, keyItemId) < keysNeeded) {
    return { ok: false, reason: 'insufficient-mystery-box-keys', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }

  const pool = (Array.isArray(campaign.Item) ? campaign.Item : [])
    .map(Number)
    .filter((templateId) => Number.isInteger(templateId) && templateId > 0
      && itemTemplates && itemTemplates.has(templateId));
  if (!pool.length) {
    return { ok: false, reason: 'reward-pool-unavailable', status: CAMPAIGN_BLITZ_STATUS.INVALID };
  }

  const baseGp = Math.max(0, int(campaign.BaseGp));
  const seconds = Math.max(1, int(secondsPerRun, 1));
  const fullSweepDurationMs = seconds * requestedCount * 1000;
  const sweepSettlementDelayMs = settlementDelayMs === undefined
    ? fullSweepDurationMs
    : Math.max(0, int(settlementDelayMs));
  const results = [];
  for (let index = 0; index < requestedCount; index += 1) {
    // With the Mystery Box checked, each run first rolls the all-items
    // chance: on success the run pays out the whole campaign drop pool
    // (every template in campaign.Item, count 1 each) instead of a single
    // random item. On failure — and with the box unchecked — the run keeps
    // the historical single random item. The key roll is drawn before the
    // pool pick, so the no-key behaviour consumes randomness exactly as
    // before.
    let items = null;
    let mysteryBoxAllItems = false;
    if (wantsMysteryBox) {
      const keyRoll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0));
      if (keyRoll < allItemsChance) {
        mysteryBoxAllItems = true;
        items = pool.map((templateId) => ({ templateId, count: 1 }));
      }
    }
    if (!items) {
      const roll = Math.min(0.999999999999, Math.max(0, Number(random()) || 0));
      const itemIndex = Math.min(pool.length - 1, Math.floor(roll * pool.length));
      items = [{ templateId: pool[itemIndex], count: 1 }];
    }
    results.push({
      type: 1,
      gold: 0,
      gp: baseGp,
      campaignId: id,
      time: seconds,
      items,
      cIndex: index,
      eIndex: 0,
      finishCount: index + 1,
      count: 1,
      mailIn: 0,
      level: Math.max(0, int(account.grade)),
      ...(mysteryBoxAllItems ? { mysteryBoxAllItems: true } : {}),
    });
  }

  const sweep = {
    status: 'running',
    campaignId: id,
    count: requestedCount,
    // Result records keep the configured per-run time for the client UI, but
    // the local server settles the bounded batch on its own short queue. This
    // avoids making a 250-run Blitz wait 250 seconds before rewards arrive.
    durationSeconds: Math.ceil(sweepSettlementDelayMs / 1000),
    readyAt: int(now) + sweepSettlementDelayMs,
    staminaCost: cost,
    staminaSpent: requestedCount * cost,
    totalGp: baseGp * requestedCount,
    results,
    createdAt: int(now),
    ...(wantsMysteryBox ? {
      mysteryBox: {
        used: true,
        keyItemId,
        keysSpent: keysNeeded,
        allItemsChance,
      },
    } : {}),
  };
  gameState.weary = stamina - sweep.staminaSpent;
  if (wantsMysteryBox && keysNeeded > 0) {
    gameState.inventory = consumeBagItems(gameState.inventory, keyItemId, keysNeeded);
  }
  gameState.campaignSweep = sweep;
  account.gameState = gameState;
  return { ok: true, duplicate: false, sweep };
}

function completeCampaignBlitz(account, {
  itemTemplates,
  bagCapacity = 100,
  now = Date.now(),
  allowEarly = false,
} = {}) {
  const saved = account && account.gameState && account.gameState.campaignSweep;
  if (!account || !saved || !['running', 'complete'].includes(String(saved.status))) {
    return { ok: false, reason: 'no-active-sweep' };
  }
  if (saved.status === 'complete') return { ok: true, duplicate: true, sweep: saved, mails: [] };
  if (!allowEarly && int(now) < Math.max(0, int(saved.readyAt))) {
    return { ok: false, reason: 'not-ready', sweep: saved };
  }

  const working = { ...account, gameState: { ...(account.gameState || {}) } };
  const sweep = {
    ...saved,
    results: (Array.isArray(saved.results) ? saved.results : []).map((result) => ({
      ...result,
      items: (Array.isArray(result.items) ? result.items : []).map((item) => ({ ...item })),
    })),
  };
  const mails = [];
  for (const result of sweep.results) {
    for (const reward of result.items) {
      const itemId = int(reward.templateId);
      const count = Math.max(1, int(reward.count, 1));
      const delivery = { itemId, count, isBind: true };
      const granted = grantCampaignDrop(working, delivery, itemTemplates, bagCapacity);
      if (granted.ok) continue;
      if (granted.reason !== 'bag-full') return { ok: false, reason: granted.reason };
      const mailed = createItemDeliveryMail(working, delivery, itemTemplates && itemTemplates.get(itemId), now);
      if (!mailed.ok) return { ok: false, reason: mailed.reason };
      mails.push(mailed.mail);
      result.mailIn = Math.max(0, int(result.mailIn)) + 1;
    }
  }

  sweep.status = 'complete';
  sweep.completedAt = int(now);
  working.gameState = { ...working.gameState, campaignSweep: sweep };
  account.gameState = working.gameState;
  return { ok: true, duplicate: false, sweep, mails };
}

function cancelCampaignBlitz(account, { maxStamina = 5000 } = {}) {
  const gameState = { ...(account && account.gameState || {}) };
  const sweep = gameState.campaignSweep;
  if (!account || !sweep || sweep.status !== 'running') {
    return { ok: false, reason: 'no-active-sweep' };
  }
  const staminaBefore = Math.max(0, int(gameState.weary));
  const staminaRefund = Math.max(0, int(sweep.staminaSpent));
  gameState.weary = Math.min(Math.max(0, int(maxStamina, 5000)), staminaBefore + staminaRefund);
  // A cancelled Mystery Box Blitz never pays out, so its keys come back
  // with the stamina — same refund rule, same sweep record as the source.
  const mysteryBox = sweep.mysteryBox && typeof sweep.mysteryBox === 'object' ? sweep.mysteryBox : null;
  const keysSpent = mysteryBox ? Math.max(0, int(mysteryBox.keysSpent)) : 0;
  const keyItemId = mysteryBox ? int(mysteryBox.keyItemId) : 0;
  let keysRefund = 0;
  if (keysSpent > 0 && keyItemId > 0) {
    gameState.inventory = restoreBagItems(gameState.inventory, keyItemId, keysSpent);
    keysRefund = keysSpent;
  }
  gameState.campaignSweep = { ...sweep, status: 'cancelled', cancelledAt: Date.now() };
  account.gameState = gameState;
  return { ok: true, staminaRefund, staminaAfter: gameState.weary, keysRefund };
}

function campaignBlitzResponse(sweep, status) {
  const state = sweep || {};
  const complete = Number(status) === CAMPAIGN_BLITZ_STATUS.COMPLETE;
  return {
    result: complete && Array.isArray(state.results)
      ? state.results : [],
    status: int(status),
    sweepType: CAMPAIGN_BLITZ_TYPE,
    totalGp: complete ? Math.max(0, int(state.totalGp)) : 0,
    dropItems: complete ? campaignBlitzDropItems(state) : [],
    campaignId: Math.max(0, int(state.campaignId)),
  };
}

module.exports = {
  CAMPAIGN_BLITZ_TYPE,
  CAMPAIGN_BLITZ_STAMINA_COST,
  CAMPAIGN_BLITZ_MYSTERY_BOX_KEY_ITEM_ID,
  CAMPAIGN_BLITZ_MYSTERY_BOX_KEYS_PER_RUN,
  CAMPAIGN_BLITZ_MYSTERY_BOX_ALL_ITEMS_CHANCE,
  CAMPAIGN_BLITZ_STATUS,
  campaignBlitzDropItems,
  startCampaignBlitz,
  completeCampaignBlitz,
  cancelCampaignBlitz,
  campaignBlitzResponse,
};
