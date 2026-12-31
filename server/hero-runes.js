'use strict';

const LEARN_RUNESTONE_SON_TYPE = 302;
const DEFAULT_RUNESTONE_ID = 3020010;
const RUNESTONE_DAILY_LIMIT = 1000;
const RUNESTONE_EXP_FALLBACK = 50;
const EMPTY_RUNE_KEY = '-1,-1,-1';

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

// Audit Fase 6, §10 — Rage rune (SonType 9001) restore amount.
//
// The 9101-9110 skill rows carry no buffer (BufferIds is empty and
// Parameter1 is 0): the restore amount exists only in the description
// text ("Immediately restores 50/70/90 Rage") and, identically, in the
// Cost field (50/50/70/70/70/70/90/90/90/90). The battle engine used a
// fixed +50 for every rank, so ranks 3-10 restored 20-40 rage less than
// the official config. Parse the description first, fall back to Cost,
// then to the rank-1 value 50.
function rageRuneRestoreAmount(skill) {
  if (skill && typeof skill === 'object') {
    const text = [skill.Description_en, skill.Description_pt]
      .filter((value) => typeof value === 'string' && value.length)
      .join(' ')
      .toLowerCase();
    const match = /restores\s+(\d+)\s+rage|restaura\D*?(\d+)\s+de\s+f[úu]ria/.exec(text);
    if (match) {
      const amount = Number(match[1] || match[2]);
      if (amount > 0) return amount;
    }
    const cost = Math.abs(Number(skill.Cost) || 0);
    if (cost > 0) return cost;
  }
  return 50;
}

function runeTemplatesById(options = {}) {
  if (options.templatesById instanceof Map) return options.templatesById;
  return new Map((Array.isArray(options.templates) ? options.templates : [])
    .map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function normalizeLearnedRunes(gameState, options = {}) {
  const byId = runeTemplatesById(options);
  const source = Array.isArray(gameState && gameState.heroRunes) ? gameState.heroRunes : [];
  const learned = new Map();
  for (const entry of source) {
    const runeId = integer(entry && entry.runeId);
    const template = byId.get(runeId);
    if (!template) continue;
    const runeType = integer(template.RuneType);
    if (!runeType || learned.has(runeType)) continue;
    learned.set(runeType, {
      runeType,
      runeId,
      runeGp: Math.max(0, integer(entry.runeGp)),
      swallowCount: Math.max(0, integer(entry.swallowCount)),
      runeHole: String(entry.runeHole || ''),
      tempHole: String(entry.tempHole || ''),
      newSkillTempId: Math.max(0, integer(entry.newSkillTempId)),
      baseProperties: entry.baseProperties && typeof entry.baseProperties === 'object'
        ? { ...entry.baseProperties }
        : {},
    });
  }
  return learned;
}

function normalizedRuneKey(value) {
  const source = String(value == null || value === '' ? EMPTY_RUNE_KEY : value)
    .split(',').map((part) => part.trim());
  // The bundled client serializes its three rune slots with a trailing comma
  // (for example "101,-1,-1,"). Ignore that final separator so valid loadouts
  // can be saved and then rebuilt for battle.
  while (source.length && source[source.length - 1] === '') source.pop();
  if (source.length > 3) return null;
  while (source.length < 3) source.push('-1');
  const normalized = [];
  for (const part of source) {
    if (part === '' || part === '-1' || part === '0') {
      normalized.push('-1');
      continue;
    }
    const runeId = integer(part, -1);
    if (runeId <= 0 || String(runeId) !== part) return null;
    normalized.push(String(runeId));
  }
  return normalized;
}

function resolvedRuneKey(gameState, options = {}) {
  const source = gameState && gameState.heroRuneKey || EMPTY_RUNE_KEY;
  const slots = normalizedRuneKey(source);
  if (!slots) return EMPTY_RUNE_KEY.split(',');

  const templates = runeTemplatesById(options);
  const learned = normalizeLearnedRunes(gameState, options);
  const usedTypes = new Set();
  return slots.map((rawRuneId) => {
    const runeId = integer(rawRuneId, -1);
    if (runeId <= 0) return '-1';
    const template = templates.get(runeId);
    const runeType = integer(template && template.RuneType);
    const owned = learned.get(runeType);
    if (!template || !owned || !runeType || usedTypes.has(runeType)) return '-1';
    usedTypes.add(runeType);
    // Training consumes each previous rune rank. Keep the equipped slot on
    // the newly owned rank so battle and the rune panel agree after upgrades.
    return String(owned.runeId);
  });
}

function heroRuneSnapshot(account, options = {}) {
  const gameState = account && account.gameState || {};
  const learned = normalizeLearnedRunes(gameState, options);
  return {
    userId: Math.max(0, integer(account && account.userId)),
    runeinfo: [...learned.values()].map((rune) => ({
      runeId: rune.runeId,
      runeGp: rune.runeGp,
      swallowCount: rune.swallowCount,
      runeHole: rune.runeHole,
      tempHole: rune.tempHole,
      newSkillTempId: rune.newSkillTempId,
      baseProperties: rune.baseProperties,
    })),
    runeKey: resolvedRuneKey(gameState, options).join(','),
  };
}

function equippedHeroRuneSkills(account, options = {}) {
  if (!account) return [];
  const gameState = account.gameState || {};
  const slots = resolvedRuneKey(gameState, options);

  const byId = runeTemplatesById(options);
  const learned = normalizeLearnedRunes(gameState, options);
  const playerGrade = Math.max(0, integer(account.grade));
  const maxSlots = playerGrade >= 45 ? 3 : playerGrade >= 40 ? 2 : playerGrade >= 35 ? 1 : 0;
  return slots.map((rawRuneId, slotIndex) => {
    if (slotIndex >= maxSlots) return null;
    const runeId = integer(rawRuneId, -1);
    const template = byId.get(runeId);
    const owned = template && learned.get(integer(template.RuneType));
    if (!template || !owned || owned.runeId !== runeId) return null;
    const jobs = String(template.Job == null ? '' : template.Job).split(/[|,;]/)
      .map((value) => integer(value, -1)).filter((job) => job >= 0);
    if (jobs.length && !jobs.includes(0) && !jobs.includes(integer(account.job, -1))) return null;
    const skillTemplateId = integer(template.SkillTemplateId);
    if (skillTemplateId <= 0) return null;
    return {
      slotIndex,
      runeId,
      runeType: integer(template.RuneType),
      runeGrade: integer(template.RuneGrade),
      skillTemplateId,
      useCount: Math.max(0, integer(template.UseCount)),
    };
  }).filter(Boolean);
}

function bagItemAtPosition(inventory, position) {
  const wanted = integer(position, -1);
  if (wanted < 0) return null;
  return (Array.isArray(inventory) ? inventory : []).find((entry) =>
    integer(entry && entry.bagType, 1) === 1
    && integer(entry && entry.objectId) === 0
    && integer(entry && entry.pos, -1) === wanted
    && integer(entry && entry.count) > 0) || null;
}

function itemTemplateFor(options, templateId) {
  const templates = options.itemTemplates;
  if (templates instanceof Map) return templates.get(Number(templateId)) || null;
  if (Array.isArray(templates)) {
    return templates.find((row) => integer(row && row.TemplateId) === Number(templateId)) || null;
  }
  return null;
}

function consumeBagItemAtPosition(inventory, position, count) {
  const items = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const target = bagItemAtPosition(items, position);
  const amount = Math.max(0, integer(count));
  if (!target || !amount || integer(target.count) < amount) return { ok: false, inventory };
  target.count = integer(target.count) - amount;
  return {
    ok: true,
    inventory: items.filter((entry) => !(integer(entry.bagType, 1) === 1
      && integer(entry.objectId) === 0
      && integer(entry.pos, -1) === integer(position)
      && integer(entry.count) <= 0)),
  };
}

function consumeBagItem(inventory, templateId, count) {
  const items = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  let remaining = Math.max(0, integer(count));
  for (const item of items) {
    if (integer(item && item.bagType, 1) !== 1 || integer(item && item.objectId) !== 0
      || integer(item && item.templateId) !== Number(templateId) || remaining <= 0) continue;
    const used = Math.min(Math.max(0, integer(item.count)), remaining);
    item.count = Math.max(0, integer(item.count)) - used;
    remaining -= used;
  }
  if (remaining > 0) return { ok: false, inventory };
  return {
    ok: true,
    inventory: items.filter((entry) => !(integer(entry && entry.bagType, 1) === 1
      && integer(entry && entry.objectId) === 0
      && integer(entry && entry.templateId) === Number(templateId)
      && integer(entry && entry.count) <= 0)),
  };
}

function dailyConsumption(gameState, dateKey) {
  const raw = gameState && gameState.heroRuneDaily;
  if (!raw || raw.date !== dateKey || !raw.countByType || typeof raw.countByType !== 'object') {
    return { date: dateKey, countByType: {} };
  }
  return {
    date: dateKey,
    countByType: Object.fromEntries(Object.entries(raw.countByType)
      .map(([key, value]) => [key, Math.max(0, integer(value))])),
  };
}

function operationResponse(account, opType, options, opResult = false) {
  return {
    userId: Math.max(0, integer(account && account.userId)),
    opType: integer(opType),
    opResult: Boolean(opResult),
    runeInfo: heroRuneSnapshot(account, options),
    // The client interprets a non-zero response count as its Balens balance.
    // Keep it zero here; native paid rune training is deliberately not settled.
    count: 0,
  };
}

function fail(account, opType, options, reason) {
  return { ok: false, changed: false, inventoryChanged: false, reason,
    response: operationResponse(account, opType, options, false) };
}

function performHeroRuneOperation(account, request, options = {}) {
  const opType = integer(request && request.opType);
  if (!account || !account.gameState) return fail(account, opType, options, 'account-not-found');
  if (integer(request && request.userId) !== integer(account.userId)) {
    return fail(account, opType, options, 'wrong-user');
  }

  const byId = runeTemplatesById(options);
  const state = { ...account.gameState };
  const learned = normalizeLearnedRunes(state, options);
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const playerGrade = Math.max(0, integer(account.grade));
  const runestoneId = Math.max(1, integer(options.runestoneId, DEFAULT_RUNESTONE_ID));
  let rune;
  let inventoryChanged = false;

  if (opType === 1) {
    const runeId = integer(request.runeId);
    const template = byId.get(runeId);
    if (!template || integer(template.RuneGrade) !== 1) return fail(account, opType, options, 'invalid-rune');
    if (playerGrade < integer(template.NeedGrade)) return fail(account, opType, options, 'level-required');
    const runeType = integer(template.RuneType);
    if (learned.has(runeType)) return fail(account, opType, options, 'already-learned');
    const item = bagItemAtPosition(inventory, request.learnRunePos);
    const itemTemplate = item && itemTemplateFor(options, item.templateId);
    if (!item || !itemTemplate || integer(itemTemplate.SonType) !== LEARN_RUNESTONE_SON_TYPE
      || integer(itemTemplate.Property1) !== runeType) {
      return fail(account, opType, options, 'matching-runestone-required');
    }
    const requestedCount = integer(request.learnRuneCount, 1);
    if (requestedCount !== 1) return fail(account, opType, options, 'learn-one-rune-at-a-time');
    const consumed = consumeBagItemAtPosition(inventory, request.learnRunePos, 1);
    if (!consumed.ok) return fail(account, opType, options, 'matching-runestone-required');
    learned.set(runeType, {
      runeType,
      runeId,
      runeGp: 0,
      swallowCount: 0,
      runeHole: '',
      tempHole: '',
      newSkillTempId: 0,
      baseProperties: {},
    });
    state.inventory = consumed.inventory;
    state.heroRunes = [...learned.values()];
    inventoryChanged = true;
  } else if (opType === 2) {
    const runeId = integer(request.runeId);
    rune = [...learned.values()].find((entry) => entry.runeId === runeId);
    const currentTemplate = byId.get(runeId);
    if (!rune || !currentTemplate) return fail(account, opType, options, 'rune-not-learned');
    const count = integer(request.count);
    if (count <= 0) return fail(account, opType, options, 'paid-rune-training-unavailable');
    if (currentTemplate.NextRuneId === 0 || integer(currentTemplate.RuneGrade) >= 10) {
      return fail(account, opType, options, 'rune-max-level');
    }
    const next = byId.get(integer(currentTemplate.NextRuneId));
    if (!next) return fail(account, opType, options, 'rune-upgrade-data-missing');
    if (playerGrade < integer(currentTemplate.NeedGrade)) return fail(account, opType, options, 'level-required');
    const lowRunestone = itemTemplateFor(options, runestoneId);
    if (!lowRunestone || integer(lowRunestone.SonType) !== LEARN_RUNESTONE_SON_TYPE
      || integer(lowRunestone.Property1) !== 0) {
      return fail(account, opType, options, 'runestone-data-missing');
    }
    const daily = dailyConsumption(state, options.dateKey || new Date(options.nowMs || Date.now()).toISOString().slice(0, 10));
    const usedToday = Math.max(0, integer(daily.countByType[String(rune.runeType)]));
    if (count > RUNESTONE_DAILY_LIMIT - usedToday) {
      return fail(account, opType, options, 'daily-runestone-limit');
    }
    const consumed = consumeBagItem(inventory, runestoneId, count);
    if (!consumed.ok) return fail(account, opType, options, 'insufficient-runestones');
    const expPerStone = Math.max(1, integer(lowRunestone.Property2, RUNESTONE_EXP_FALLBACK));
    rune.runeGp += count * expPerStone;
    rune.swallowCount += count;
    let current = currentTemplate;
    while (integer(current.NextRuneId) > 0) {
      const following = byId.get(integer(current.NextRuneId));
      if (!following || rune.runeGp < integer(following.NeedGp)
        || playerGrade < integer(following.NeedGrade)) break;
      rune.runeId = integer(following.TemplateId);
      current = following;
    }
    daily.countByType[String(rune.runeType)] = usedToday + count;
    state.heroRuneDaily = daily;
    state.inventory = consumed.inventory;
    state.heroRunes = [...learned.values()];
    state.heroRuneKey = resolvedRuneKey(state, options).join(',');
    inventoryChanged = true;
  } else if (opType === 3) {
    const slots = normalizedRuneKey(request.runeKey);
    if (!slots) return fail(account, opType, options, 'invalid-rune-key');
    const usedTypes = new Set();
    const maxSlots = playerGrade >= 45 ? 3 : playerGrade >= 40 ? 2 : playerGrade >= 35 ? 1 : 0;
    for (let index = 0; index < slots.length; index += 1) {
      const runeId = integer(slots[index], -1);
      if (runeId <= 0) continue;
      const template = byId.get(runeId);
      const owned = template && learned.get(integer(template.RuneType));
      if (!owned || owned.runeId !== runeId) return fail(account, opType, options, 'rune-not-learned');
      if (index >= maxSlots || usedTypes.has(integer(template.RuneType))) {
        return fail(account, opType, options, 'rune-slot-locked-or-duplicate');
      }
      usedTypes.add(integer(template.RuneType));
    }
    const runeKey = slots.join(',');
    if (String(state.heroRuneKey || EMPTY_RUNE_KEY) === runeKey) {
      return { ok: true, changed: false, inventoryChanged: false,
        response: operationResponse(account, opType, options, true) };
    }
    state.heroRuneKey = runeKey;
  } else if ([4, 5, 6].includes(opType)) {
    return fail(account, opType, options, 'rune-hole-operation-unavailable');
  } else {
    return fail(account, opType, options, 'unknown-rune-operation');
  }

  const resultAccount = { ...account, gameState: state };
  return {
    ok: true,
    changed: true,
    inventoryChanged,
    gameState: state,
    response: operationResponse(resultAccount, opType, options, true),
    consumedItems: opType === 1
      ? [{ templateId: integer(bagItemAtPosition(inventory, request.learnRunePos)?.templateId), count: 1 }]
      : opType === 2 ? [{ templateId: runestoneId, count: integer(request.count) }] : [],
  };
}

module.exports = {
  DEFAULT_RUNESTONE_ID,
  EMPTY_RUNE_KEY,
  RUNESTONE_DAILY_LIMIT,
  equippedHeroRuneSkills,
  heroRuneSnapshot,
  performHeroRuneOperation,
  rageRuneRestoreAmount,
};
