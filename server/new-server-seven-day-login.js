'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT_ID = 'local-new-server-seven-day-login';
const EVENT_TYPE = 131;
const MAX_DAYS = 14;

// Re-anchored start (Diego, 2027-01-02): the 14-day window used to follow the
// realm Day 1 (2026-11-23), whose window ended 2026-12-07, so the event was
// invisible and unclaimable. It now runs its own 14-day window from
// 2027-01-02 00:00 UTC to 2027-01-16 00:00 UTC (server Days 40-53). The
// global realm Day 1 is NOT changed: the season schedule, seven-sign-in and
// seven-target all share it. Per-character progress still starts at the
// later of account creation and this start (see normalizeSevenLoginState).
const SEVEN_LOGIN_START_AT_MS = Date.UTC(2027, 0, 2);

// Reward substitutions (Diego, 2027-01-02): three release reward items have
// no template in any supported release (4.1.12, 4.2.0.0, 4.2.1.0), so every
// claim rolled back atomically and nothing was ever delivered. The beta-only
// config names them (Chinese only, no localized names) and the audit forbids
// using beta-only data to settle claims, so the rewards use the closest
// official existing equivalents, quantities unchanged:
// - 2126010 War God Shield (event exchange token, SonType 210) -> 2060014
//   Lv. 1-5 Gem Pack (official gem pack, already the Day 1 reward here).
//   2126001 Warlord Shield is the same item but the release marks it
//   "duplicate ID, do not use" (TemplateName_zhcn), so it is NOT used.
// - 2126147 Beast Spirit Stone Lucky Bag (opens -> 1-5 Mount Training
//   Whips) -> 2125090 Mount Training Whip Lucky Bag (same bag, same
//   contents 1-5 whips, SonType 206; already a reward in official-hot-events).
// - 2126148 Rune Stone Lucky Bag (opens -> 1-5 Runestones) -> 2131011
//   Iron Runestone Pack (opens -> Runestones, SonType 206).
// Swap the IDs back if the official templates are ever added to a
// supported release.
const SEVEN_LOGIN_ITEM_SUBSTITUTES = new Map([
  [2126010, 2060014],
  [2126147, 2125090],
  [2126148, 2131011],
]);

function resolveSevenLoginRewardRows(rows = []) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (!row || typeof row.Item !== 'string') return row;
    const item = row.Item.split('|').map((part) => {
      const [idText, ...rest] = part.split(',');
      const substitute = SEVEN_LOGIN_ITEM_SUBSTITUTES.get(Number(idText));
      return substitute ? [substitute, ...rest].join(',') : part;
    }).join('|');
    return item === row.Item ? row : { ...row, Item: item };
  });
}

function int(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function validTimestamp(value) {
  const timestamp = Number(value);
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : 0;
}

function utcDayStart(timestamp) {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function normalizeSevenLoginState(gameState = {}, accountCreatedAt = 0, now = Date.now(), serverDayOneAtMs = 0) {
  const source = gameState.newServerSevenDayLogin && typeof gameState.newServerSevenDayLogin === 'object'
    ? gameState.newServerSevenDayLogin : {};
  const nowMs = validTimestamp(now) || Date.now();
  const savedStart = validTimestamp(source.startTimeMs);
  const firstEligibleAt = Math.max(validTimestamp(accountCreatedAt), validTimestamp(serverDayOneAtMs));
  const startTimeMs = savedStart || (firstEligibleAt && firstEligibleAt <= nowMs ? firstEligibleAt : nowMs);
  const claimedIds = [...new Set((Array.isArray(source.claimedIds) ? source.claimedIds : [])
    .map((value) => int(value, 0)).filter((id) => id >= 1 && id <= MAX_DAYS))].sort((a, b) => a - b);
  const elapsed = Math.floor((utcDayStart(nowMs) - utcDayStart(startTimeMs)) / DAY_MS);
  const loginDays = Math.max(1, Math.min(MAX_DAYS, elapsed + 1));
  const stage = Math.min(2, Math.ceil(loginDays / 7));
  return {
    state: { startTimeMs, claimedIds },
    loginDays,
    stage,
    phaseDay: loginDays - 7 * (stage - 1),
  };
}

function sevenLoginSnapshot(account, rows = [], now = Date.now(), serverDayOneAtMs = 0) {
  if (!account || typeof account !== 'object') return null;
  const normalized = normalizeSevenLoginState(account.gameState || {}, account.createdAt, now, serverDayOneAtMs);
  const safeRows = (Array.isArray(rows) ? rows : [])
    .filter((row) => int(row && row.Id) >= 1 && int(row && row.Id) <= MAX_DAYS
      && [1, 2].includes(int(row && row.Phase))
      && int(row && row.Day) >= 1 && int(row && row.Day) <= 7
      && typeof row.Item === 'string' && row.Item.trim())
    .sort((left, right) => int(left.Phase) - int(right.Phase) || int(left.Day) - int(right.Day));
  return {
    ...normalized,
    rows: safeRows,
    response: {
      loginDays: normalized.loginDays,
      stage: normalized.stage,
      awardRecord: [...normalized.state.claimedIds],
    },
  };
}

function formatClientDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function sevenLoginActivity(rows = [], serverDayOneAtMs = 0, now = Date.now()) {
  const start = validTimestamp(serverDayOneAtMs) || now;
  const end = start + MAX_DAYS * DAY_MS;
  if (now >= end) return null;
  const packages = (Array.isArray(rows) ? rows : [])
    .filter((row) => int(row && row.Id) >= 1 && int(row && row.Id) <= MAX_DAYS
      && [1, 2].includes(int(row && row.Phase))
      && int(row && row.Day) >= 1 && int(row && row.Day) <= 7)
    .sort((left, right) => int(left.Phase) - int(right.Phase) || int(left.Day) - int(right.Day))
    .map((row, index) => {
      const items = String(row.Item || '').split('|').map((part) => {
        const [idText, countText, bindText] = part.split(',');
        const templateId = int(idText, 0);
        const count = int(countText, 0);
        const isbind = bindText === undefined ? false : int(bindText, -1) === 1;
        return templateId && count > 0
          ? { templateId, templateType: 1, count, isbind, length: 0, job: 0 } : null;
      }).filter(Boolean);
      return {
        packageId: String(int(row.Id)),
        order: index + 1,
        items,
        conditions: [{
          conditionId: 0,
          conditionValue: int(row.Day),
          conditionBak: 0,
          conditionBak2: 0,
          conditionBak3: 0,
          conditionBak4: int(row.Phase),
        }],
      };
    });
  return {
    activeId: EVENT_ID,
    beginDate: formatClientDate(start),
    endDate: formatClientDate(end),
    title: 'Login de 7 Dias do Servidor Novo',
    detail: 'Duas fases de recompensas de login de sete dias para servidores novos.',
    conditionDetail: 'Entre todos os dias para desbloquear a recompensa daquele dia.',
    getway: 1,
    activeType: EVENT_TYPE,
    startTime: formatClientDate(start),
    stopTime: formatClientDate(end),
    order: 1,
    appendParam: '',
    packages,
  };
}

function sevenLoginActivityStatus(account, rows = [], now = Date.now(), serverDayOneAtMs = 0) {
  const snapshot = sevenLoginSnapshot(account, rows, now, serverDayOneAtMs);
  if (!snapshot) return null;
  const claimed = new Set(snapshot.state.claimedIds);
  return {
    activeId: EVENT_ID,
    value: snapshot.loginDays,
    state: 0,
    type: EVENT_TYPE,
    activeCharge: 0,
    packdata: snapshot.rows.map((row) => {
      const id = int(row.Id);
      const eligible = int(row.Phase) === snapshot.stage && int(row.Day) <= snapshot.phaseDay;
      const isClaimed = claimed.has(id);
      return {
        packId: String(id),
        status: isClaimed ? 2 : eligible ? 1 : 0,
        countDown: 0,
        isShow: true,
        getCount: isClaimed ? 1 : 0,
        finishValue: int(row.Day),
        param1: int(row.Phase),
      };
    }),
  };
}

function claimSevenLoginPackage(account, packageId, rows = [], {
  itemTemplates = new Map(),
  bagCapacity = 100,
  now = Date.now(),
  serverDayOneAtMs = 0,
  grantReward,
} = {}) {
  const id = int(packageId, 0);
  const snapshot = sevenLoginSnapshot(account, rows, now, serverDayOneAtMs);
  if (!snapshot || id < 1 || id > MAX_DAYS) return { ok: false, reason: 'invalid-package' };
  const row = snapshot.rows.find((entry) => int(entry.Id) === id);
  if (!row) return { ok: false, reason: 'reward-not-configured' };
  if (snapshot.state.claimedIds.includes(id)) return { ok: false, reason: 'already-claimed' };
  if (int(row.Phase) !== snapshot.stage || int(row.Day) > snapshot.phaseDay) {
    return { ok: false, reason: 'login-day-locked', loginDays: snapshot.loginDays };
  }

  const items = String(row.Item).split('|').map((part) => {
    const [itemIdText, countText, bindText] = part.split(',');
    const itemId = int(itemIdText, 0);
    const count = int(countText, 0);
    const bind = bindText === undefined ? 0 : int(bindText, -1);
    return itemId && count > 0 && count <= 0x7fffffff && [0, 1].includes(bind)
      ? { itemId, count, isBind: bind === 1 } : null;
  });
  if (!items.length || items.some((item) => !item)) return { ok: false, reason: 'invalid-release-reward' };

  const working = {
    ...account,
    gameState: {
      ...(account.gameState || {}),
      inventory: Array.isArray(account.gameState && account.gameState.inventory)
        ? account.gameState.inventory.map((item) => ({ ...item })) : [],
      mailbox: Array.isArray(account.gameState && account.gameState.mailbox)
        ? account.gameState.mailbox.map((mail) => ({
          ...mail,
          attachments: Array.isArray(mail.attachments)
            ? mail.attachments.map((attachment) => ({ ...attachment })) : [],
        })) : [],
    },
  };
  const deliveries = [];
  for (const item of items) {
    const result = grantReward(working, item, itemTemplates, bagCapacity, now);
    if (!result || !result.ok) return { ok: false, reason: result && result.reason || 'reward-delivery-failed' };
    deliveries.push(result);
  }
  working.gameState.newServerSevenDayLogin = {
    ...snapshot.state,
    claimedIds: [...snapshot.state.claimedIds, id].sort((a, b) => a - b),
  };
  account.gameState = working.gameState;
  return { ok: true, id, phase: int(row.Phase), day: int(row.Day), deliveries };
}

module.exports = {
  DAY_MS,
  EVENT_ID,
  EVENT_TYPE,
  MAX_DAYS,
  SEVEN_LOGIN_START_AT_MS,
  SEVEN_LOGIN_ITEM_SUBSTITUTES,
  resolveSevenLoginRewardRows,
  normalizeSevenLoginState,
  sevenLoginSnapshot,
  sevenLoginActivity,
  sevenLoginActivityStatus,
  claimSevenLoginPackage,
};
