'use strict';

const { clampCurrency } = require('./currencies');

const STAR_BAG = Object.freeze({
  TEMP: 0,
  PLAYER: 1,
  THANE: 2,
});

const TEMP_STAR_SLOTS = 16;
const PLAYER_STAR_BASE_SLOTS = 8;
const PLAYER_STAR_MAX_SLOTS = 16;
const THANE_STAR_BASE_SLOTS = 4;
const THANE_STAR_MAX_SLOTS = 8;
const STAR_UNLOCK_GRADE = 25;
const THANE_STAR_SLOT_GRADE_STEP = 5;
const STAR_MAX_ID = 0x7fffffff;

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function accountStars(account) {
  const state = account && account.gameState;
  return Array.isArray(state && state.starItems) ? state.starItems : [];
}

function normalizedStar(item, userId) {
  if (!item || typeof item !== 'object') return null;
  const id = integer(item.id, 0);
  const templateId = integer(item.templateId, 0);
  const bagType = integer(item.bagType, -1);
  const pos = integer(item.pos, -1);
  if (id <= 0 || templateId <= 0 || ![STAR_BAG.TEMP, STAR_BAG.PLAYER, STAR_BAG.THANE].includes(bagType)
    || pos < 0) return null;
  return {
    id,
    templateId,
    userId: integer(item.userId, integer(userId, 0)),
    objectId: integer(item.objectId, 0),
    pos,
    exist: item.exist === undefined ? true : Boolean(item.exist),
    bagType,
    grade: Math.max(0, integer(item.grade, 0)),
    gp: Math.max(0, integer(item.gp, 0)),
    isLock: Boolean(item.isLock),
  };
}

function starInfoPayload(item, userId) {
  const star = normalizedStar(item, userId);
  return star || null;
}

function starItemsForAccount(account) {
  const raw = accountStars(account);
  const stars = [];
  const ids = new Set();
  const slots = new Set();
  for (const item of raw) {
    const star = normalizedStar(item, account && account.userId);
    if (!star) continue;
    const slotKey = `${star.bagType}:${star.pos}`;
    if (ids.has(star.id) || slots.has(slotKey)) continue;
    ids.add(star.id);
    slots.add(slotKey);
    stars.push(star);
  }
  return stars.sort((a, b) => a.bagType - b.bagType || a.pos - b.pos);
}

function playerStarCapacity(starBagBonus = 0) {
  return Math.min(PLAYER_STAR_MAX_SLOTS,
    PLAYER_STAR_BASE_SLOTS + Math.max(0, integer(starBagBonus, 0)));
}

function thaneStarCapacity(grade = 0) {
  const level = integer(grade, 0);
  if (level < STAR_UNLOCK_GRADE) return 0;
  return Math.min(THANE_STAR_MAX_SLOTS,
    THANE_STAR_BASE_SLOTS + Math.floor((level - STAR_UNLOCK_GRADE) / THANE_STAR_SLOT_GRADE_STEP));
}

function starBagCapacity(bagType, options = {}) {
  if (bagType === STAR_BAG.TEMP) return TEMP_STAR_SLOTS;
  if (bagType === STAR_BAG.PLAYER) return playerStarCapacity(options.starBagBonus);
  if (bagType === STAR_BAG.THANE) return thaneStarCapacity(options.grade);
  return 0;
}

function starHasValidSlot(star, options = {}) {
  if (!star || star.exist === false || !Number.isSafeInteger(star.pos) || star.pos < 0) return false;
  const capacity = starBagCapacity(star.bagType, options);
  return capacity > 0 && star.pos < capacity;
}

function starRecordIsUnique(account, star) {
  if (!star) return false;
  const raw = accountStars(account);
  const sameId = raw.filter((item) => integer(item && item.id, 0) === star.id);
  const sameSlot = raw.filter((item) => integer(item && item.bagType, -1) === star.bagType
    && integer(item && item.pos, -1) === star.pos);
  return sameId.length === 1 && sameSlot.length === 1;
}

function nonNegativeSafeInteger(value, fallback = 0) {
  const number = Number(value ?? fallback);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function normalizeStarRandomSites(gameState = {}) {
  const saved = Array.isArray(gameState && gameState.starRandomSites)
    ? gameState.starRandomSites : [];
  const sites = Array.from({ length: 5 }, (_, index) => index === 0
    || Boolean(saved[index]));
  // The client unlocks Astro tiers in order. Normalize malformed saves so a
  // later tier can never be open while a preceding tier is closed.
  for (let index = 1; index < sites.length; index += 1) {
    if (!sites[index - 1]) sites[index] = false;
  }
  return sites.map((open) => open ? 1 : 0);
}

function starRandomOpenSite(gameState = {}) {
  const sites = normalizeStarRandomSites(gameState);
  for (let index = sites.length - 1; index >= 0; index -= 1) {
    if (sites[index]) return index;
  }
  return 0;
}

function chooseWeightedStar(rows, randomInt = null) {
  const options = (Array.isArray(rows) ? rows : []).filter((row) => (
    Number.isSafeInteger(Number(row && row.ItemId)) && Number(row.ItemId) > 0
    && Number.isSafeInteger(Number(row && row.Random)) && Number(row.Random) > 0
    && Number.isSafeInteger(Number(row && row.Data)) && Number(row.Data) > 0
  ));
  const total = options.reduce((sum, row) => sum + Number(row.Random), 0);
  if (!options.length || !Number.isSafeInteger(total) || total <= 0) return null;
  let roll;
  if (typeof randomInt === 'function') {
    roll = integer(randomInt(total), -1);
    if (roll < 0 || roll >= total) roll = Math.floor(Math.random() * total);
  } else {
    roll = Math.floor(Math.random() * total);
  }
  let cumulative = 0;
  for (const row of options) {
    cumulative += Number(row.Random);
    if (roll < cumulative) return row;
  }
  return options[options.length - 1];
}

function starRandomConfigValue(options, name) {
  const value = options && options.drawConfig instanceof Map
    ? options.drawConfig.get(name)
    : options && options.drawConfig && options.drawConfig[name];
  return integer(value, -1);
}

function nextStarId(account) {
  const raw = accountStars(account);
  const used = new Set(raw.map((item) => integer(item && item.id, 0)).filter((id) => id > 0));
  let id = raw.reduce((maximum, item) => Math.max(maximum, integer(item && item.id, 0)), 0) + 1;
  if (id <= 0 || id > STAR_MAX_ID) id = 1;
  const start = id;
  while (used.has(id)) {
    id = id >= STAR_MAX_ID ? 1 : id + 1;
    if (id === start) return 0;
  }
  return id;
}

function performStarRandomDraw(account, request, options = {}) {
  if (!account || !account.gameState) return fail('account-missing', starItemsForAccount(account));
  const state = account.gameState;
  const savedSites = normalizeStarRandomSites(state);
  const requestedSite = integer(request && request.site, -99);
  const site = requestedSite === -1
    ? Math.min(4, Math.max(0, integer(state.starCurrentSite, 0)))
    : requestedSite;
  const responseBase = { site: savedSites, starRand: [] };
  if (!Number.isInteger(site) || site < 0 || site > 4) {
    return { ...fail('invalid-star-random-site', starItemsForAccount(account)), response: responseBase };
  }
  if (!savedSites[site]) {
    return { ...fail('star-random-site-locked', starItemsForAccount(account)), response: responseBase };
  }

  const conditions = Array.isArray(options.dropConditions) ? options.dropConditions : [];
  const dropRows = Array.isArray(options.dropRows) ? options.dropRows : [];
  const condition = conditions.find((row) => Number(row && row.CondictionType) === 19
    && Array.isArray(row.Para1) && Number(row.Para1[0]) === site);
  const rewards = dropRows.filter((row) => Number(row && row.DropId) === Number(condition && condition.DropId));
  const drop = chooseWeightedStar(rewards, options.randomInt);
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const template = drop && templateFor(Number(drop.ItemId));
  if (!condition || !drop || !template) {
    return { ...fail('star-random-drop-table-missing', starItemsForAccount(account)), response: responseBase };
  }

  const goldCost = starRandomConfigValue(options, `StarPickGold${site}`);
  const pointsAwarded = starRandomConfigValue(options, `StarPoint${site}`);
  if (goldCost < 0 || pointsAwarded < 0) {
    return { ...fail('star-random-cost-config-missing', starItemsForAccount(account)), response: responseBase };
  }
  const goldBefore = nonNegativeSafeInteger(state.gold);
  const pointsBefore = nonNegativeSafeInteger(state.starpoint ?? state.starPoint);
  if (goldBefore === null || pointsBefore === null || pointsBefore > STAR_MAX_ID) {
    return { ...fail('invalid-star-balance', starItemsForAccount(account)), response: responseBase };
  }
  if (goldBefore < goldCost) {
    return { ...fail('insufficient-gold', starItemsForAccount(account)), response: responseBase };
  }
  if (!Number.isSafeInteger(pointsBefore + pointsAwarded) || pointsBefore + pointsAwarded > 0x7fffffff) {
    return { ...fail('star-point-overflow', starItemsForAccount(account)), response: responseBase };
  }

  const stars = starItemsForAccount(account);
  const occupied = new Set(stars.filter((star) => star.bagType === STAR_BAG.TEMP).map((star) => star.pos));
  let dropSite = -1;
  for (let pos = 0; pos < TEMP_STAR_SLOTS; pos += 1) {
    if (!occupied.has(pos)) { dropSite = pos; break; }
  }
  if (dropSite < 0) {
    return { ...fail('temporary-star-bag-full', stars), response: responseBase };
  }
  const id = nextStarId(account);
  if (!id) return { ...fail('star-id-overflow', stars), response: responseBase };

  const star = {
    id,
    templateId: Number(drop.ItemId),
    userId: integer(account.userId, 0),
    objectId: 0,
    pos: dropSite,
    exist: true,
    bagType: STAR_BAG.TEMP,
    grade: 1,
    gp: 0,
    isLock: false,
  };
  const nextSites = savedSites.map((open) => Boolean(open));
  const highestOpen = starRandomOpenSite(state);
  let unlockedSite = null;
  // The shipped release has no tier-unlock probability. Legacy Wartune Astro
  // documentation describes a roughly one-in-three chance after each draw.
  if (site === highestOpen && site < 4) {
    const unlockRoll = typeof options.randomInt === 'function'
      ? integer(options.randomInt(3), -1)
      : Math.floor(Math.random() * 3);
    if (unlockRoll === 0) {
      nextSites[site + 1] = true;
      unlockedSite = site + 1;
    }
  }
  const nextStars = accountStars(account).filter((item) => item && typeof item === 'object').map((item) => ({ ...item }));
  nextStars.push(star);
  account.gameState = {
    ...state,
    starItems: nextStars,
    gold: goldBefore - goldCost,
    starpoint: pointsBefore + pointsAwarded,
    starRandomSites: nextSites.map((open) => open ? 1 : 0),
    starCurrentSite: site,
  };
  const response = {
    site: account.gameState.starRandomSites,
    starRand: [{ dropSite, starInfo: star }],
  };
  return {
    ok: true,
    site,
    star,
    dropSite,
    goldSpent: goldCost,
    goldTotal: goldBefore - goldCost,
    pointsAwarded,
    pointsTotal: pointsBefore + pointsAwarded,
    unlockedSite,
    response,
  };
}

function starMoveSnapshot(account) {
  const stars = starItemsForAccount(account);
  return {
    // Persistent Stars use the client's _startList; Astro pulls live in a
    // separate _tempStarList and must not be mirrored into Astrals.
    move: stars.filter((star) => star.bagType !== STAR_BAG.TEMP).map((star) => ({
      changeType: star.bagType,
      changePos: star.pos,
      star_Info: star,
    })),
  };
}

function fail(reason, stars) {
  return { ok: false, reason, stars };
}

function validOpenSlot(star, options) {
  return star.pos >= 0 && star.pos < starBagCapacity(star.bagType, options);
}

function moveStar(account, request, options = {}) {
  const original = starItemsForAccount(account);
  const beginBagType = integer(request && request.beginStarType, -1);
  const beginPos = integer(request && request.beginPos, -1);
  const endBagType = integer(request && request.endStarType, -1);
  const endPos = integer(request && request.endPos, -1);
  const count = integer(request && request.count, 1) || 1;
  if (![STAR_BAG.TEMP, STAR_BAG.PLAYER, STAR_BAG.THANE].includes(beginBagType)
    || ![STAR_BAG.TEMP, STAR_BAG.PLAYER, STAR_BAG.THANE].includes(endBagType)
    || beginPos < 0 || endPos < 0 || count !== 1 || beginBagType === endBagType && beginPos === endPos) {
    return fail('invalid-star-move', original);
  }
  if (Boolean(request && request.eat)) return fail('star-composition-requires-release-rule', original);

  const sourceIndex = original.findIndex((star) => star.bagType === beginBagType && star.pos === beginPos);
  if (sourceIndex < 0) return fail('star-not-found', original);
  const destinationIndex = original.findIndex((star) => star.bagType === endBagType && star.pos === endPos);
  const source = original[sourceIndex];
  const destination = destinationIndex >= 0 ? original[destinationIndex] : null;
  if (destination && (beginBagType === STAR_BAG.TEMP || endBagType === STAR_BAG.TEMP)) {
    return fail('temporary-star-slot-occupied', original);
  }

  const grade = integer(options.grade, 0);
  const starBagBonus = integer(options.starBagBonus, 0);
  const targetSource = { ...source, bagType: endBagType, pos: endPos };
  const targetDestination = destination
    ? { ...destination, bagType: beginBagType, pos: beginPos }
    : null;
  const capacityOptions = { grade, starBagBonus };
  if (!validOpenSlot(targetSource, capacityOptions)
    || targetDestination && !validOpenSlot(targetDestination, capacityOptions)) {
    return fail('star-slot-locked', original);
  }

  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const sourceTemplate = templateFor(source.templateId);
  const destinationTemplate = destination && templateFor(destination.templateId);
  if (!sourceTemplate || destination && !destinationTemplate) {
    return fail('unknown-star-template', original);
  }
  // Only MasterType 100 (Infortúnio / Energine / Energia Astral) is not an
  // equipable Star — those are Astro materials/energy. Every other star
  // MasterType (1–16, 101, 131) is a real Astral type and must be equipable;
  // the duplicate-type check below already enforces one per type. The old
  // [1, 2, 3] allowlist wrongly rejected most star types (e.g. Crueldade,
  // Misticismo, Força de Vontade) with "That Star cannot be equipped."
  if (endBagType === STAR_BAG.THANE
    && Number(sourceTemplate.MasterType) === 100) {
    return fail('star-not-equipable', original);
  }

  const remaining = original.filter((star) => star.bagType === STAR_BAG.THANE
    && star.id !== source.id && (!destination || star.id !== destination.id));
  const finalEquipment = remaining
    .concat(targetSource.bagType === STAR_BAG.THANE ? [targetSource] : [])
    .concat(targetDestination && targetDestination.bagType === STAR_BAG.THANE ? [targetDestination] : []);
  const finalTemplates = finalEquipment.map((star) => templateFor(star.templateId));
  const masterTypes = new Set();
  for (const template of finalTemplates) {
    const masterType = Number(template.MasterType);
    if (masterTypes.has(masterType)) return fail('duplicate-star-master-type', original);
    masterTypes.add(masterType);
  }

  const next = original.map((star) => ({ ...star }));
  next[sourceIndex] = targetSource;
  if (destinationIndex >= 0) next[destinationIndex] = targetDestination;
  account.gameState = { ...(account.gameState || {}), starItems: next };
  // The client keys Stars by the changeType/changePos pair. Updating the
  // star_Info at its old key changes the Star's displayed bagType but leaves
  // that old key alive, so an equipped Star appears in both the old bag and
  // the equipment slots. Clear every source slot first, then add the Stars at
  // their new slots. Clearing first also makes swaps safe when both slots are
  // occupied.
  const move = [
    { changeType: beginBagType, changePos: beginPos },
  ];
  if (destination) move.push({ changeType: endBagType, changePos: endPos });
  move.push({ changeType: endBagType, changePos: endPos, star_Info: targetSource });
  if (targetDestination) {
    move.push({ changeType: beginBagType, changePos: beginPos, star_Info: targetDestination });
  }
  return {
    ok: true,
    stars: next,
    move,
    swapped: Boolean(destination),
    equippedChanged: beginBagType === STAR_BAG.THANE || endBagType === STAR_BAG.THANE,
  };
}

function toggleStarLock(account, request, options = {}) {
  const stars = starItemsForAccount(account);
  const bagType = integer(request && request.starType, -1);
  const pos = integer(request && request.pos, -1);
  if (![STAR_BAG.PLAYER, STAR_BAG.THANE].includes(bagType) || pos < 0) {
    return fail('invalid-star-lock-request', stars);
  }
  const index = stars.findIndex((star) => star.bagType === bagType && star.pos === pos);
  if (index < 0) return fail('star-not-found', stars);
  if (!validOpenSlot(stars[index], options)) return fail('star-slot-locked', stars);

  const next = stars.map((star) => ({ ...star }));
  next[index].isLock = !next[index].isLock;
  account.gameState = { ...(account.gameState || {}), starItems: next };
  return { ok: true, star: next[index], stars: next };
}

function buyStarWithPoints(account, request, options = {}) {
  const stars = starItemsForAccount(account);
  const templateId = integer(request && request.goodId, 0);
  const quantity = Number(request && request.num);
  if (templateId <= 0 || !Number.isSafeInteger(quantity) || quantity < 1) {
    return fail('invalid-star-shop-request', stars);
  }

  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const template = templateFor(templateId);
  if (!template || Number(template.TemplateId) !== templateId) {
    return fail('unknown-star-template', stars);
  }
  const price = Number(template.StarPoint);
  if (!Number.isSafeInteger(price) || price <= 0) {
    return fail('star-not-for-sale', stars);
  }
  const requiredGrade = template.NeedGrades === undefined ? 0 : Number(template.NeedGrades);
  if (!Number.isSafeInteger(requiredGrade) || requiredGrade < 0) {
    return fail('invalid-star-shop-rule', stars);
  }
  if (integer(account && account.grade, 0) < requiredGrade) {
    return fail('star-shop-grade-too-low', stars);
  }
  const jobs = template.Job === undefined ? []
    : Array.isArray(template.Job) ? template.Job.map(Number) : null;
  if (!jobs || jobs.some((job) => !Number.isSafeInteger(job) || job < 0)) {
    return fail('invalid-star-shop-rule', stars);
  }
  if (jobs.length && !jobs.includes(0) && !jobs.includes(integer(account && account.job, 0))) {
    return fail('star-shop-class-restricted', stars);
  }

  const state = account && account.gameState || {};
  const starPoints = nonNegativeSafeInteger(state.starpoint ?? state.starPoint);
  if (starPoints === null || starPoints > STAR_MAX_ID) return fail('invalid-star-point-balance', stars);

  const capacity = starBagCapacity(STAR_BAG.PLAYER, { starBagBonus: options.starBagBonus });
  const occupied = new Set(stars.filter((star) => star.bagType === STAR_BAG.PLAYER)
    .map((star) => star.pos));
  const positions = [];
  for (let pos = 0; pos < capacity && positions.length < quantity; pos += 1) {
    if (!occupied.has(pos)) positions.push(pos);
  }
  if (positions.length !== quantity) return fail('star-bag-full', stars);
  const cost = price * quantity;
  if (!Number.isSafeInteger(cost)) return fail('star-shop-cost-overflow', stars);
  if (starPoints < cost) return fail('insufficient-star-points', stars);

  // Preserve unique IDs even if an old profile contains a Star record that the
  // normalizer cannot expose (for example, an invalid bag type or position).
  const rawStars = accountStars(account);
  const existingIds = new Set(rawStars
    .map((star) => integer(star && star.id, 0))
    .filter((id) => id > 0));
  let nextId = rawStars.reduce((maximum, star) => Math.max(maximum,
    Math.min(STAR_MAX_ID, integer(star && star.id, 0))), 0) + 1;
  if (nextId > STAR_MAX_ID) nextId = 1;
  const userId = integer(account && account.userId, 0);
  const purchased = [];
  for (const pos of positions) {
    let attempts = 0;
    while (existingIds.has(nextId)) {
      nextId = nextId >= STAR_MAX_ID ? 1 : nextId + 1;
      attempts += 1;
      if (attempts > existingIds.size) return fail('star-id-overflow', stars);
    }
    if (!Number.isSafeInteger(nextId) || nextId <= 0 || nextId > STAR_MAX_ID) {
      return fail('star-id-overflow', stars);
    }
    const star = {
      id: nextId,
      templateId,
      userId,
      objectId: 0,
      pos,
      exist: true,
      bagType: STAR_BAG.PLAYER,
      grade: 1,
      gp: 0,
      isLock: false,
    };
    existingIds.add(nextId);
    nextId = nextId >= STAR_MAX_ID ? 1 : nextId + 1;
    purchased.push(star);
  }

  const nextStars = accountStars(account).filter((item) => item && typeof item === 'object').map((item) => ({ ...item }));
  nextStars.push(...purchased);
  const nextPoints = starPoints - cost;
  account.gameState = {
    ...state,
    starItems: nextStars,
    starpoint: nextPoints,
  };
  return {
    ok: true,
    stars: starItemsForAccount(account),
    purchased,
    move: purchased.map((star) => ({
      changeType: STAR_BAG.PLAYER,
      changePos: star.pos,
      star_Info: star,
    })),
    quantity,
    cost,
    starpoint: nextPoints,
  };
}

const STAR_UPGRADE_TYPE_BY_PROFILE = Object.freeze({
  2: 9,
  3: 10,
  4: 11,
  5: 12,
  6: 13,
  7: 22,
});

function starUpgradeRows(profile, options) {
  const type = STAR_UPGRADE_TYPE_BY_PROFILE[integer(profile, 0)];
  if (!type || typeof options.upgradeRowsForType !== 'function') return [];
  const rows = options.upgradeRowsForType(type);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => Number.isSafeInteger(Number(row && row.Grades))
      && Number.isSafeInteger(Number(row && row.Data)) && Number(row.Data) >= 0)
    .sort((a, b) => Number(a.Grades) - Number(b.Grades));
}

function starTotalExp(star, template, options) {
  if (!star || !template || Number(template.TemplateId) !== Number(star.templateId)) return null;
  const rows = starUpgradeRows(Number(template && template.Profile), options);
  const grade = integer(star && star.grade, 0);
  let exp = integer(star && star.gp, -1);
  const sellExp = integer(template && template.SellGp, 0);
  if (exp < 0 || sellExp < 0) return null;
  if (rows.length) {
    const maxGrade = rows.reduce((max, row) => Math.max(max, Number(row.Grades)), 0);
    const nextRow = rows.find((row) => Number(row.Grades) === grade + 1);
    if (grade < 1 || grade > maxGrade
      || (grade < maxGrade && (!nextRow || exp >= Number(nextRow.Data)))
      || (grade === maxGrade && exp !== 0)) return null;
  } else if (grade !== 1 || exp !== 0) {
    return null;
  }
  exp += sellExp;
  for (const row of rows) {
    if (Number(row.Grades) <= grade) exp += Number(row.Data);
  }
  return Number.isSafeInteger(exp) ? exp : null;
}

// ── Sublimation-skill bonuses (Fix A) ──────────────────────────────────────
// A special Star's SublimationSkill property rows are flat (AddType 1) for
// levels 1-10 (ATQ/DEF +54 per level, PV +500 per level) and percent-only
// (AddType 0) for levels 11-20 (the other stat family, 1-5%). The skill
// descriptions prove the intended total is cumulative — level 11 "ATQ +594
// e +1% PV", level 20 "ATQ +1080 e +5% PV" — but the server only read the
// row for the current grade, so at grade 11 the whole flat bonus vanished
// (a grade-10 Crueldade gave +540 ATQ; at grade 11 it gave +0 ATQ).
// Restore the flat part past level 10 from the level-10 row scaled by
// grade (row10 x grade/10 = 54 x grade), keeping the current row's percent
// part as-is. Grades 1-10 are unchanged.
function sublimationSkillBonuses(template, grade, skillPropertyRowsById) {
  const flatStats = {};
  const percentStats = {};
  const addStat = (target, key, value) => {
    const amount = Number(value) || 0;
    if (!amount) return;
    target[key] = (Number(target[key]) || 0) + amount;
  };
  const skills = Array.isArray(template && template.SublimationSkill)
    ? template.SublimationSkill : [];
  const level = Math.max(0, Math.floor(Number(grade) || 0));
  if (!level || !skills.length) return { flatStats, percentStats };
  const rowsById = skillPropertyRowsById && typeof skillPropertyRowsById.get === 'function'
    ? skillPropertyRowsById : new Map();
  const aggregate = (skillId, target, scale = 1) => {
    const rows = rowsById.get(Number(skillId)) || [];
    for (const row of rows) {
      // The flat restoration only ever reads AddType 1 rows; a percent row
      // under the same skill must never leak into the flat totals.
      if (!row || typeof row !== 'object' || Number(row.AddType) !== 1) continue;
      for (const key of Object.keys(row)) {
        if (key === 'TemplateId' || key === 'AddType') continue;
        addStat(target, key, (Number(row[key]) || 0) * scale);
      }
    }
  };
  const currentSkillId = Number(skills[level - 1]) || 0;
  if (!currentSkillId) return { flatStats, percentStats };
  // Current row: flat rows (levels 1-10) go to flatStats, percent rows
  // (levels 11-20) go to percentStats.
  const currentRows = rowsById.get(currentSkillId) || [];
  for (const row of currentRows) {
    if (!row || typeof row !== 'object') continue;
    const target = Number(row.AddType) === 0 ? percentStats
      : Number(row.AddType) === 1 ? flatStats : null;
    if (!target) continue;
    for (const key of Object.keys(row)) {
      if (key === 'TemplateId' || key === 'AddType') continue;
      addStat(target, key, row[key]);
    }
  }
  // Levels 11-20: restore the flat part from the level-10 row scaled by
  // grade (540 x 11/10 = 594, 540 x 20/10 = 1080) — but ONLY when the
  // current grade's rows have no flat row of their own. The 5bce35e fix
  // assumed levels 11-20 were percent-only, and its test fixtures model
  // them that way. The real data is not: every sublimation family's
  // grade 11-20 rows already carry the correctly-scaled flat value
  // (grade 11: 594, grade 20: 1080 — verified across all 10 families in
  // the official 4.2 data), so restoring the level-10 flat on top of it
  // DOUBLED the flat stats at grade 20 (ATQ 2160 instead of the panel's
  // 1080, PV 20000 instead of 10000). With real data the restoration is
  // a no-op and the current row alone matches the panel.
  if (level > 10) {
    const hasCurrentFlatRow = currentRows.some((row) => row && typeof row === 'object'
      && Number(row.AddType) === 1);
    if (!hasCurrentFlatRow) {
      const flatRowSkillId = Number(skills[9]) || 0;
      if (flatRowSkillId && flatRowSkillId !== currentSkillId) {
        const flatRows = rowsById.get(flatRowSkillId) || [];
        const isFlatRow = flatRows.some((row) => Number(row && row.AddType) === 1);
        if (isFlatRow) aggregate(flatRowSkillId, flatStats, level / 10);
      }
    }
  }
  return { flatStats, percentStats };
}

// Combat DefaultSkill AttackTypes the server applies in battle. Every other
// DefaultSkill (e.g. Energine 80000-80002, which grants EXP when consumed)
// is not a combat effect and is left out.
const STAR_DEFAULT_SKILL_COMBAT_ATTACK_TYPES = new Set([15, 16, 17, 20, 31, 32, 33, 43]);

// DefaultSkills that fire on a battle event instead of sitting as a
// permanent status: 80601-80603 heal after the hero attacks, 81201-81203
// heal when the hero blocks, 81001-81002 debuff the hero's receive-crit
// chance for 2 turns when the hero is attacked. Keyed by skill id (= the
// buffer id in t_s_skillbuffertemplate).
const STAR_DEFAULT_SKILL_TRIGGERS = Object.freeze({
  80601: 'afterAttack',
  80602: 'afterAttack',
  80603: 'afterAttack',
  81201: 'onBlock',
  81202: 'onBlock',
  81203: 'onBlock',
  81001: 'onAttacked',
  81002: 'onAttacked',
});

// Equipped (THANE) Stars whose DefaultSkill is a combat effect, with the
// level the battle code must scale the buffer by: the client displays the
// buffer value x min(grade, DefaultSkillLimit) (getStarBufferDesc), so the
// server scales by the same factor to match what the player sees.
function equippedStarDefaultSkills(account, { templateFor, skillBufferRowsById } = {}) {
  const skills = [];
  if (typeof templateFor !== 'function') return skills;
  const bufferRows = skillBufferRowsById && typeof skillBufferRowsById.get === 'function'
    ? skillBufferRowsById : new Map();
  for (const star of starItemsForAccount(account)) {
    if (Number(star.bagType) !== STAR_BAG.THANE) continue;
    const template = templateFor(Number(star.templateId));
    if (!template) continue;
    // DefaultSkill is a one-element array in the shipped data ([80202]).
    const defaultSkill = Array.isArray(template.DefaultSkill)
      ? template.DefaultSkill[0] : template.DefaultSkill;
    const skillId = Number(defaultSkill) || 0;
    if (!skillId) continue;
    const buffer = bufferRows.get(skillId);
    if (!buffer || !STAR_DEFAULT_SKILL_COMBAT_ATTACK_TYPES.has(Number(buffer.AttackType))) continue;
    const grade = Math.max(0, Math.floor(Number(star.grade) || 0));
    if (!grade) continue;
    const limit = Math.max(1, Math.floor(Number(template.DefaultSkillLimit) || 10));
    skills.push({
      skillId,
      level: Math.min(grade, limit),
      trigger: STAR_DEFAULT_SKILL_TRIGGERS[skillId] || null,
    });
  }
  return skills;
}

function composeStars(account, request, options = {}) {
  const stars = starItemsForAccount(account);
  const bagType = integer(request && request.bagType, -1);
  const pos = integer(request && request.pos, -1);
  if (![STAR_BAG.TEMP, STAR_BAG.PLAYER].includes(bagType) || pos < 0) {
    return fail('invalid-star-compose-request', stars);
  }

  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const inBag = stars.filter((star) => star.bagType === bagType);
  const target = inBag.find((star) => star.pos === pos);
  if (!target) return fail('star-not-found', stars);
  const targetTemplate = templateFor(target.templateId);
  if (!targetTemplate || Number(targetTemplate.TemplateId) !== target.templateId) {
    return fail('unknown-star-template', stars);
  }
  if (!starHasValidSlot(target, options) || !starRecordIsUnique(account, target)) {
    return fail('invalid-star-state', stars);
  }

  // Keep the client's source-bag eligibility and lock rules, but do not require
  // the target to outrank feed Stars by grade or quality.
  const eligible = inBag.filter((star) => {
    const template = templateFor(star.templateId);
    if (!template || !starHasValidSlot(star, options) || star.isLock) return false;
    if (Number.isSafeInteger(Number(options.maxFeedProfile))
      && Number(template.Profile) > Number(options.maxFeedProfile)) return false;
    return bagType === STAR_BAG.TEMP
      ? Number(template.Profile) > 1
      : star.grade < 10;
  });
  if (!eligible.some((star) => star.id === target.id)) return fail('star-not-composeable', stars);

  const possibleTargets = eligible.map((star) => ({
    star,
    template: templateFor(star.templateId),
    rows: starUpgradeRows(Number(templateFor(star.templateId)?.Profile), options),
  })).filter(({ star, template, rows }) => (!Number.isSafeInteger(Number(options.maxTargetProfile))
      || Number(template.Profile) <= Number(options.maxTargetProfile))
    && star.grade < rows.reduce((max, row) => Math.max(max, Number(row.Grades)), 0)
    && rows.some((row) => Number(row.Grades) === star.grade));
  if (!possibleTargets.length) return fail('star-no-upgrade-data', stars);
  if (!possibleTargets.some(({ star }) => star.id === target.id)) {
    return fail('star-invalid-compose-target', stars);
  }

  const targetRows = starUpgradeRows(Number(targetTemplate.Profile), options);
  const targetMaxGrade = targetRows.reduce((max, row) => Math.max(max, Number(row.Grades)), 0);
  if (!targetMaxGrade || target.grade >= targetMaxGrade) return fail('star-at-max-grade', stars);
  if (starTotalExp(target, targetTemplate, options) === null) return fail('invalid-star-exp', stars);

  const feed = eligible.filter((star) => star.id !== target.id);
  if (!feed.length) return fail('no-star-compose-exp', stars);
  // When composing from the player's Star bag, the client shows a second
  // confirmation listing every unlocked temporary Star with Profile >= 5
  // except Profile 9. Those are consumed by the confirmed operation, but the
  // client preview's EXP calculation is based only on the selected bag.
  const extraTemporaryFeed = bagType === STAR_BAG.PLAYER
    ? stars.filter((star) => {
      if (star.bagType !== STAR_BAG.TEMP || star.isLock) return false;
      const template = templateFor(star.templateId);
      return template && Number(template.Profile) >= 5 && Number(template.Profile) !== 9;
    })
    : [];
  let feedExp = 0;
  for (const star of feed) {
    const exp = starTotalExp(star, templateFor(star.templateId), options);
    if (exp === null || !Number.isSafeInteger(feedExp + exp)) return fail('invalid-star-exp', stars);
    feedExp += exp;
  }
  if (feedExp <= 0) return fail('no-star-compose-exp', stars);

  let grade = target.grade;
  let gp = target.gp;
  let remainingExp = feedExp;
  for (const row of targetRows) {
    const rowGrade = Number(row.Grades);
    if (rowGrade <= grade) continue;
    const required = Number(row.Data) - (rowGrade === grade + 1 ? gp : 0);
    if (remainingExp < required) {
      gp += remainingExp;
      remainingExp = 0;
      break;
    }
    remainingExp -= required;
    grade = rowGrade;
    gp = 0;
  }
  // Once the target reaches its configured cap, extra EXP is consumed with
  // the feed Stars, matching the client's max-grade behavior.
  if (grade >= targetMaxGrade) gp = 0;
  if (!Number.isSafeInteger(gp) || gp < 0) return fail('invalid-star-exp', stars);

  const updatedTarget = { ...target, grade, gp };
  const consumed = [...feed, ...extraTemporaryFeed];
  if (consumed.some((star) => !starHasValidSlot(star, options) || !starRecordIsUnique(account, star))) {
    return fail('invalid-star-state', stars);
  }
  const consumedIds = new Set(consumed.map((star) => star.id));
  const nextRaw = accountStars(account).filter((star) => !consumedIds.has(integer(star && star.id, 0)))
    .map((star) => integer(star && star.id, 0) === target.id
      ? { ...star, grade, gp }
      : star);
  account.gameState = { ...(account.gameState || {}), starItems: nextRaw };
  const nextStars = starItemsForAccount(account);

  // U_C_STAR_COMPOSE reconciles the temporary-Star collection by dropSite.
  // Return all surviving temp Stars so the client does not delete untouched
  // items while applying the composition result.
  const tempStarRand = nextStars.filter((star) => star.bagType === STAR_BAG.TEMP)
    .map((star) => ({ dropSite: star.pos, starInfo: star }));
  const changedPlayerPositions = bagType === STAR_BAG.PLAYER
    ? [...new Set([target.pos, ...feed.map((star) => star.pos)])]
    : [];
  const playerMove = changedPlayerPositions.map((changePos) => ({
    changeType: STAR_BAG.PLAYER,
    changePos,
  }));
  if (bagType === STAR_BAG.PLAYER) {
    playerMove.push({ changeType: STAR_BAG.PLAYER, changePos: updatedTarget.pos, star_Info: updatedTarget });
  }

  return {
    ok: true,
    target: updatedTarget,
    consumed,
    feedExp,
    stars: nextStars,
    playerMove,
    tempStarRand,
  };
}

function arrangePlayerStars(account, options = {}) {
  const raw = accountStars(account);
  const stars = starItemsForAccount(account)
    .filter((star) => star.bagType === STAR_BAG.PLAYER)
    .sort((a, b) => a.pos - b.pos);
  const capacity = playerStarCapacity(options.starBagBonus);
  if (stars.length > capacity || stars.some((star) => !validOpenSlot(star, options))) {
    return fail('invalid-star-bag-state', starItemsForAccount(account));
  }
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  if (stars.some((star) => !templateFor(star.templateId))) {
    return fail('unknown-star-template', starItemsForAccount(account));
  }

  const arranged = stars.map((star, pos) => ({ ...star, pos }));
  const changed = arranged.some((star, index) => star.pos !== stars[index].pos);
  if (!changed) return { ok: true, changed: false, stars: starItemsForAccount(account), move: [] };

  const byId = new Map(arranged.map((star) => [star.id, star]));
  const nextRaw = raw.map((item) => {
    if (integer(item && item.bagType, -1) !== STAR_BAG.PLAYER) return item;
    const arrangedStar = byId.get(integer(item && item.id, 0));
    return arrangedStar ? { ...item, pos: arrangedStar.pos } : item;
  });
  account.gameState = { ...(account.gameState || {}), starItems: nextRaw };

  // The client applies each move in order. Clear the previous positions first,
  // then populate the compacted slots so overlapping moves cannot erase data.
  const move = stars.map((star) => ({
    changeType: STAR_BAG.PLAYER,
    changePos: star.pos,
  }));
  for (const star of arranged) {
    move.push({
      changeType: STAR_BAG.PLAYER,
      changePos: star.pos,
      star_Info: star,
    });
  }
  return { ok: true, changed: true, stars: starItemsForAccount(account), move };
}

function starSaleValue(star, options = {}) {
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const template = star && templateFor(star.templateId);
  if (!template || Number(template.TemplateId) !== Number(star.templateId)) {
    return { ok: false, reason: 'unknown-star-template' };
  }
  const value = Number(template.SellGold);
  if (!Number.isSafeInteger(value) || value < 0) {
    return { ok: false, reason: 'invalid-star-sale-value' };
  }
  return { ok: true, value };
}

function starSaleTotal(sold, options = {}) {
  let total = 0;
  for (const star of sold) {
    const price = starSaleValue(star, options);
    if (!price.ok) return price;
    total += price.value;
    if (!Number.isSafeInteger(total)) return { ok: false, reason: 'star-sale-gold-overflow' };
  }
  return { ok: true, total };
}

function pickOrSellTemporaryStars(account, request, options = {}) {
  const stars = starItemsForAccount(account);
  const temporary = stars.filter((star) => star.bagType === STAR_BAG.TEMP)
    .sort((a, b) => a.pos - b.pos);
  const dropSite = integer(request && request.dropsite, -3);
  const way = integer(request && request.way, -1);
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;
  const templateForStar = (star) => templateFor(star.templateId);
  const freePositions = [];
  const occupied = new Set(stars.filter((star) => star.bagType === STAR_BAG.PLAYER)
    .map((star) => star.pos));
  const capacity = playerStarCapacity(options.starBagBonus);
  for (let pos = 0; pos < capacity; pos += 1) {
    if (!occupied.has(pos)) freePositions.push(pos);
  }

  let picked = [];
  let sold = [];
  if (dropSite === -2 && way === 0) {
    const eligible = temporary.filter((star) => starHasValidSlot(star, options)
      && Number(templateForStar(star)?.Profile) > 1);
    if (!eligible.length) return fail('no-pickable-temporary-stars', stars);
    if (!freePositions.length) return fail('star-bag-full', stars);
    picked = eligible.slice(0, freePositions.length)
      .map((star, index) => ({ star, pos: freePositions[index] }));
  } else if (dropSite === -1 && way >= 1 && way <= 5) {
    sold = temporary.filter((star) => starHasValidSlot(star, options)
      && Number(templateForStar(star)?.Profile) <= way
      && star.grade === 1 && star.gp === 0 && !star.isLock);
    if (!sold.length) return fail('no-sellable-temporary-stars', stars);
  } else if (dropSite >= 0) {
    const selected = temporary.find((star) => star.pos === dropSite);
    if (!selected) return fail('temporary-star-not-found', stars);
    if (!starHasValidSlot(selected, options) || !starRecordIsUnique(account, selected)) {
      return fail('invalid-star-state', stars);
    }
    const selectedTemplate = templateForStar(selected);
    if (!selectedTemplate || Number(selectedTemplate.TemplateId) !== selected.templateId) {
      return fail('unknown-star-template', stars);
    }
    if (way === 1) {
      if (selected.isLock) return fail('star-locked', stars);
      if (Number(selectedTemplate.Profile) <= 1) return fail('star-not-pickable', stars);
      if (!freePositions.length) return fail('star-bag-full', stars);
      picked = [{ star: selected, pos: freePositions[0] }];
    } else if (way === 2) {
      if (selected.grade !== 1 || selected.gp !== 0) return fail('star-not-sellable', stars);
      if (selected.isLock) return fail('star-locked', stars);
      sold = [selected];
    } else {
      return fail('invalid-star-pick-request', stars);
    }
  } else {
    return fail('invalid-star-pick-request', stars);
  }

  const removed = picked.map(({ star }) => star).concat(sold);
  if (removed.some((star) => !starHasValidSlot(star, options) || !starRecordIsUnique(account, star))) {
    return fail('invalid-star-state', stars);
  }
  const removedIds = new Set(removed.map((star) => star.id));
  const raw = accountStars(account);
  const next = raw.filter((star) => !removedIds.has(integer(star && star.id, 0)));
  for (const { star, pos } of picked) {
    next.push({ ...star, bagType: STAR_BAG.PLAYER, pos });
  }

  const sale = starSaleTotal(sold, options);
  if (!sale.ok) return fail(sale.reason, stars);
  const sellGold = sale.total;
  const checkedGold = nonNegativeSafeInteger(account && account.gameState && account.gameState.gold);
  if (sold.length && (checkedGold === null || !Number.isSafeInteger(checkedGold + sellGold))) {
    return fail('star-sale-gold-overflow', stars);
  }
  const goldBefore = checkedGold === null ? 0 : checkedGold;

  account.gameState = {
    ...(account.gameState || {}),
    starItems: next,
    // Clamp the sale gold to the safe currency cap (never over INT32_MAX).
    ...(sold.length ? { gold: clampCurrency(goldBefore + sellGold) } : {}),
  };
  return {
    ok: true,
    stars: starItemsForAccount(account),
    picked: picked.map(({ star, pos }) => ({
      star: { ...star, bagType: STAR_BAG.PLAYER, pos },
      dropSite: star.pos,
    })),
    sold: sold.map((star) => ({ star, dropSite: star.pos })),
    goldAdded: sellGold,
    goldTotal: goldBefore + sellGold,
  };
}

function performBatchStarOperation(account, request, options = {}) {
  const stars = starItemsForAccount(account);
  const way = integer(request && request.way, -1);
  const mergePos = integer(request && request.mergePos, -1);
  const beginType = integer(request && request.beginType, STAR_BAG.TEMP);
  const endType = integer(request && request.endType, STAR_BAG.TEMP);
  const itemInfo = Array.isArray(request && request.itemInfo) ? request.itemInfo : [];
  const templateFor = typeof options.templateFor === 'function' ? options.templateFor : () => null;

  if (![1, 2, 3].includes(way)) return fail('invalid-star-batch-way', stars);

  if (way === 1) {
    // The shipped client uses C_STAR_BATCH_OP/QUICK_SELL for the Player Star
    // bag; temporary Stars use C_STAR_PICK instead.
    const positions = itemInfo.map((item) => integer(item && item.pos, -1));
    if (!positions.length || positions.some((pos) => pos < 0)
      || positions.length > playerStarCapacity(options.starBagBonus)
      || positions.some((pos) => pos >= playerStarCapacity(options.starBagBonus))
      || new Set(positions).size !== positions.length) return fail('invalid-star-batch-selection', stars);
    const selected = positions.map((pos) => stars.find((star) =>
      star.bagType === STAR_BAG.PLAYER && star.pos === pos));
    if (selected.some((star) => !star)) return fail('star-not-found', stars);
    if (selected.some((star) => !starHasValidSlot(star, options) || !starRecordIsUnique(account, star))) {
      return fail('invalid-star-state', stars);
    }
    if (selected.some((star) => star.isLock || star.grade !== 1 || star.gp !== 0)) {
      return fail('star-not-sellable', stars);
    }
    const sale = starSaleTotal(selected, options);
    if (!sale.ok) return fail(sale.reason, stars);
    const sellGold = sale.total;
    const goldBefore = nonNegativeSafeInteger(account && account.gameState && account.gameState.gold);
    if (goldBefore === null || !Number.isSafeInteger(goldBefore + sellGold)) {
      return fail('star-sale-gold-overflow', stars);
    }
    const selectedIds = new Set(selected.map((star) => star.id));
    account.gameState = {
      ...(account.gameState || {}),
      starItems: accountStars(account).filter((star) => !selectedIds.has(integer(star && star.id, 0))),
      // Clamp the sale gold to the safe currency cap (never over INT32_MAX).
      gold: clampCurrency(goldBefore + sellGold),
    };
    return {
      ok: true,
      way,
      stars: starItemsForAccount(account),
      consumed: selected,
      move: selected.map((star) => ({ changeType: STAR_BAG.PLAYER, changePos: star.pos })),
      goldAdded: sellGold,
      goldTotal: goldBefore + sellGold,
    };
  }

  if (way === 2) {
    const beginCapacity = starBagCapacity(beginType, options);
    const endCapacity = starBagCapacity(endType, options);
    if (![STAR_BAG.TEMP, STAR_BAG.PLAYER].includes(beginType)
      || ![STAR_BAG.TEMP, STAR_BAG.PLAYER].includes(endType)
      || mergePos < 0 || mergePos >= endCapacity || itemInfo.length === 0
      || itemInfo.length > beginCapacity) return fail('invalid-star-batch-request', stars);
    const positions = itemInfo.map((item) => integer(item && item.pos, -1));
    if (positions.some((pos) => pos < 0 || pos >= beginCapacity)
      || new Set(positions).size !== positions.length) {
      return fail('invalid-star-batch-selection', stars);
    }
    const target = stars.find((star) => star.bagType === endType && star.pos === mergePos);
    if (!target) return fail('star-not-found', stars);
    const targetTemplate = templateFor(target.templateId);
    if (!targetTemplate || Number(targetTemplate.TemplateId) !== target.templateId) {
      return fail('unknown-star-template', stars);
    }
    if (!starHasValidSlot(target, options) || !starRecordIsUnique(account, target)) {
      return fail('invalid-star-state', stars);
    }
    if (target.isLock) return fail('star-locked', stars);
    const feed = positions.map((pos) => stars.find((star) => star.bagType === beginType && star.pos === pos));
    if (feed.some((star) => !star)) return fail('star-not-found', stars);
    if (feed.some((star) => star.id === target.id)) return fail('star-target-selected-as-feed', stars);
    if (feed.some((star) => !starHasValidSlot(star, options) || !starRecordIsUnique(account, star))) {
      return fail('invalid-star-state', stars);
    }
    if (feed.some((star) => !templateFor(star.templateId)
      || Number(templateFor(star.templateId).TemplateId) !== star.templateId)) {
      return fail('unknown-star-template', stars);
    }
    if (feed.some((star) => star.isLock
      || (beginType === STAR_BAG.TEMP ? Number(templateFor(star.templateId)?.Profile) <= 1 : star.grade >= 10))) {
      return fail('star-not-composeable', stars);
    }

    const targetRows = starUpgradeRows(Number(targetTemplate.Profile), options);
    const targetMaxGrade = targetRows.reduce((max, row) => Math.max(max, Number(row.Grades)), 0);
    if (!targetMaxGrade || target.grade >= targetMaxGrade) {
      return fail('star-at-max-grade', stars);
    }
    if (starTotalExp(target, targetTemplate, options) === null) return fail('invalid-star-exp', stars);
    let feedExp = 0;
    for (const star of feed) {
      const exp = starTotalExp(star, templateFor(star.templateId), options);
      if (exp === null || !Number.isSafeInteger(feedExp + exp)) return fail('invalid-star-exp', stars);
      feedExp += exp;
    }
    if (feedExp <= 0) return fail('no-star-compose-exp', stars);

    let grade = target.grade;
    let gp = target.gp;
    let remainingExp = feedExp;
    for (const row of targetRows) {
      const rowGrade = Number(row.Grades);
      if (rowGrade <= grade) continue;
      const required = Number(row.Data) - (rowGrade === grade + 1 ? gp : 0);
      if (remainingExp < required) {
        gp += remainingExp;
        remainingExp = 0;
        break;
      }
      remainingExp -= required;
      grade = rowGrade;
      gp = 0;
    }
    if (grade >= targetMaxGrade) gp = 0;
    if (!Number.isSafeInteger(gp) || gp < 0) return fail('invalid-star-exp', stars);

    const consumedIds = new Set(feed.map((star) => star.id));
    const nextTarget = { ...target, grade, gp };
    const nextRaw = accountStars(account).filter((star) => !consumedIds.has(integer(star && star.id, 0)))
      .map((star) => integer(star && star.id, 0) === target.id ? { ...star, grade, gp } : star);
    account.gameState = { ...(account.gameState || {}), starItems: nextRaw };
    return {
      ok: true,
      way,
      target: nextTarget,
      consumed: feed,
      feedExp,
      stars: starItemsForAccount(account),
      move: [
        ...feed.map((star) => ({ changeType: beginType, changePos: star.pos })),
        { changeType: endType, changePos: target.pos, star_Info: nextTarget },
      ],
    };
  }

  // Sublimation upgrades an unequipped level-5 Star in the Player Star bag.
  // The release table supplies the exact material, output, gold, and item cost.
  if (beginType !== STAR_BAG.PLAYER || endType !== STAR_BAG.TEMP || mergePos < 0 || itemInfo.length) {
    return fail('invalid-star-sublimation-request', stars);
  }
  if (mergePos < 0 || mergePos >= playerStarCapacity(options.starBagBonus)) {
    return fail('invalid-star-sublimation-request', stars);
  }
  const target = stars.find((star) => star.bagType === STAR_BAG.PLAYER && star.pos === mergePos);
  if (!target) return fail('star-not-found', stars);
  if (!starHasValidSlot(target, options) || !starRecordIsUnique(account, target)) {
    return fail('invalid-star-state', stars);
  }
  if (target.isLock) return fail('star-locked', stars);
  const sourceTemplate = templateFor(target.templateId);
  if (!sourceTemplate || Number(sourceTemplate.TemplateId) !== target.templateId) {
    return fail('unknown-star-template', stars);
  }
  const rule = typeof options.sublimationFor === 'function' ? options.sublimationFor(target.templateId) : null;
  if (!rule || Number(rule.Material) !== target.templateId) return fail('star-not-sublimatable', stars);
  const productTemplate = templateFor(Number(rule.Product));
  if (!productTemplate || Number(productTemplate.TemplateId) !== Number(rule.Product)) {
    return fail('unknown-star-template', stars);
  }
  if (Number(sourceTemplate.Profile) !== 5 || Number(productTemplate.Profile) !== 6) {
    return fail('invalid-star-sublimation-rule', stars);
  }
  const goldCost = rule.NeedGold === undefined || rule.NeedGold === null
    ? Number.NaN : Number(rule.NeedGold);
  const goldBefore = nonNegativeSafeInteger(account && account.gameState && account.gameState.gold);
  if (!Number.isSafeInteger(goldCost) || goldCost < 0) {
    return fail('invalid-star-sublimation-rule', stars);
  }
  if (goldBefore === null) return fail('invalid-star-balance', stars);
  if (goldBefore < goldCost) return fail('insufficient-gold', stars);
  if (starTotalExp(target, sourceTemplate, options) === null) {
    return fail('invalid-star-exp', stars);
  }

  const materialMatch = String(rule.NeedItem || '').match(/^\s*(\d+)\s*,\s*(\d+)\s*$/);
  const materialId = materialMatch ? integer(materialMatch[1], -1) : -1;
  const materialCount = materialMatch ? integer(materialMatch[2], -1) : -1;
  const itemTemplateFor = typeof options.itemTemplateFor === 'function'
    ? options.itemTemplateFor : null;
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory.filter((item) => item && typeof item === 'object')
      .map((item) => ({ ...item })) : [];
  if (materialId <= 0 || materialCount <= 0) return fail('invalid-star-sublimation-rule', stars);
  if (itemTemplateFor && !itemTemplateFor(materialId)) return fail('invalid-star-sublimation-rule', stars);
  const available = inventory.filter((item) => Number(item.templateId) === materialId
    && Number(item.bagType ?? 1) === 1).reduce((sum, item) => {
    const count = nonNegativeSafeInteger(item.count);
    return count === null || !Number.isSafeInteger(sum + count) ? Number.NaN : sum + count;
  }, 0);
  if (!Number.isSafeInteger(available)) return fail('invalid-star-sublimation-inventory', stars);
  if (available < materialCount) return fail('insufficient-star-sublimation-material', stars);
  let remaining = materialCount;
  for (let index = 0; index < inventory.length && remaining > 0; index += 1) {
    const item = inventory[index];
    if (Number(item.templateId) !== materialId || Number(item.bagType ?? 1) !== 1) continue;
    const consumed = Math.min(remaining, Math.max(0, integer(item.count, 0)));
    item.count = Math.max(0, integer(item.count, 0) - consumed);
    remaining -= consumed;
  }
  const nextInventory = inventory.filter((item) => !(Number(item.templateId) === materialId
    && Number(item.bagType ?? 1) === 1 && Number(item.count) === 0));
  const updatedTarget = { ...target, templateId: Number(rule.Product) };
  const nextRaw = accountStars(account).map((star) => integer(star && star.id, 0) === target.id
    ? updatedTarget : star);
  account.gameState = {
    ...(account.gameState || {}),
    starItems: nextRaw,
    inventory: nextInventory,
    gold: goldBefore - goldCost,
  };
  return {
    ok: true,
    way,
    target: updatedTarget,
    consumed: [{ templateId: materialId, count: materialCount }],
    goldSpent: goldCost,
    goldTotal: goldBefore - goldCost,
    inventoryChanged: true,
    stars: starItemsForAccount(account),
    // Sublimation used to send only 4953 (StarInfoMsg). The client's 4953
    // handler updates its star list, but the 4178 move is what re-renders
    // the slot everywhere else — without it a sublimated Star could keep
    // showing its old (unsynthesized) silhouette until relog. Mirror the
    // composition result and send the updated Star as a move too.
    move: [{ changeType: target.bagType, changePos: target.pos, star_Info: updatedTarget }],
  };
}

module.exports = {
  STAR_BAG,
  TEMP_STAR_SLOTS,
  arrangePlayerStars,
  buyStarWithPoints,
  composeStars,
  equippedStarDefaultSkills,
  moveStar,
  normalizeStarRandomSites,
  pickOrSellTemporaryStars,
  performStarRandomDraw,
  playerStarCapacity,
  performBatchStarOperation,
  starRandomOpenSite,
  starInfoPayload,
  starItemsForAccount,
  starMoveSnapshot,
  starBagCapacity,
  starTotalExp,
  starUpgradeRows,
  sublimationSkillBonuses,
  thaneStarCapacity,
  toggleStarLock,
};
