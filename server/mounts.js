'use strict';

const MOUNT_TRAINING_WHIP_ID = 208017;
const MOUNT_ESSENCE_ID = 208051;
const DEFAULT_MOUNT_TEMPLATE_ID = 1000;
const MOUNT_UNLOCK_GRADE = 16;
const MOUNT_MAX_STAR_LEVEL = 5;
const MOUNT_KING_MAX_REQUEST = 9999;
const MOUNT_KING_EXP_PER_WHIP = 10;
const MOUNT_KING_PROPERTY_FIELDS = new Map([
  [1, 'Power'],
  [2, 'Agility'],
  [3, 'Intellect'],
  [4, 'Physique'],
]);

const PROPERTY_FIELDS = new Map([
  [0, ['powerGp', 'Power']],
  [1, ['agilityGp', 'Agility']],
  [2, ['intellectGp', 'Intellect']],
  [5, ['physiqueGp', 'Physique']],
]);

function int(value, fallback = 0, max = 0x7fffffff) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(max, Math.floor(parsed))) : fallback;
}

function rowsFor(source, type) {
  const rows = source instanceof Map ? [...source.values()] : Array.isArray(source) ? source : [];
  return rows.filter((row) => Number(row && row.Types) === Number(type))
    .sort((left, right) => Number(left.Grades) - Number(right.Grades));
}

function rowMap(source) {
  if (source instanceof Map) return source;
  return new Map((Array.isArray(source) ? source : []).map((row) => [Number(row.Grades), row]));
}

function ownedMounts(gameState = {}, mountTemplates = []) {
  const templates = new Map((Array.isArray(mountTemplates) ? mountTemplates : [])
    .map((row) => [Number(row.TemplateId), row]));
  return (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .filter((entry) => entry && entry.isExist !== false && Number(entry.mountTempId) > 0)
    .map((entry) => ({ entry, template: templates.get(Number(entry.mountTempId)) }))
    .filter(({ template }) => template);
}

function ensureStarterMount(account, mountTemplates, nowMs = Date.now()) {
  if (!account) return false;
  const grade = int(account.grade, 1);
  const template = (Array.isArray(mountTemplates) ? mountTemplates : [])
    .find((row) => Number(row.TemplateId) === DEFAULT_MOUNT_TEMPLATE_ID);
  if (grade < MOUNT_UNLOCK_GRADE || !template) return false;
  const gameState = account.gameState || {};
  const current = Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [];
  if (current.some((entry) => Number(entry && entry.mountTempId) === DEFAULT_MOUNT_TEMPLATE_ID
    && entry.isExist !== false)) return false;
  const activeDate = new Date(Number(nowMs)).toISOString().replace('T', ' ').slice(0, 19);
  account.gameState = {
    ...gameState,
    mountAvatars: [...current, {
      mountTempId: DEFAULT_MOUNT_TEMPLATE_ID,
      isExist: true,
      activeDate,
      expairDate: '2000-01-01 00:00:00',
      param1: 0,
      param2: 0,
      starLevel: 0,
      blessing: 0,
    }],
    mountTraining: normalizedTraining(gameState.mountTraining),
  };
  return true;
}

function normalizedTraining(value = {}) {
  const training = value && typeof value === 'object' ? value : {};
  const powerGp = int(training.powerGp);
  const agilityGp = int(training.agilityGp);
  const intellectGp = int(training.intellectGp);
  const physiqueGp = int(training.physiqueGp);
  return {
    powerGp,
    agilityGp,
    intellectGp,
    physiqueGp,
    totalGp: int(training.totalGp, powerGp + agilityGp + intellectGp + physiqueGp),
  };
}

function kingMountTemplates(source = []) {
  const rows = Array.isArray(source) ? source : [];
  return rows.filter((row) => row && Number(row.Sort) === -1)
    .sort((left, right) => Number(left.TemplateId) - Number(right.TemplateId));
}

function mountKingUpgradeRow(templateId, level, upgradeRows = []) {
  return (Array.isArray(upgradeRows) ? upgradeRows : [])
    .find((row) => Number(row.TemplateId) === Number(templateId)
      && Number(row.Grades) === Number(level)) || null;
}

function mountKingPropertiesFromRow(row) {
  const values = [];
  for (const pair of String(row && row.Basic || '').split('|')) {
    const [rawType, rawValue] = pair.split(',');
    const propertyType = Number(rawType);
    const value = Number(rawValue);
    if (Number.isInteger(propertyType) && Number.isFinite(value)) {
      values.push({ propertyType, value: Math.max(0, Math.floor(value)) });
    }
  }
  return values;
}

function mountKingLevelForGp(templateId, gp, upgradeRows = []) {
  const rows = (Array.isArray(upgradeRows) ? upgradeRows : [])
    .filter((row) => Number(row.TemplateId) === Number(templateId))
    .sort((left, right) => Number(left.Grades) - Number(right.Grades));
  let level = 0;
  for (const row of rows) {
    if (Number(row.Data) > gp) break;
    level = Math.max(level, int(row.Grades));
  }
  return level;
}

function mountKingListPayload(account, mountTemplates = [], upgradeRows = []) {
  if (!account) return { kingList: [] };
  const gameState = account.gameState || {};
  const saved = Array.isArray(gameState.mountKingProgress) ? gameState.mountKingProgress : [];
  const savedByTemplate = new Map(saved
    .filter((entry) => entry && Number(entry.templateId) > 0)
    .map((entry) => [Number(entry.templateId), entry]));
  const kingList = kingMountTemplates(mountTemplates).map((template) => {
    const templateId = int(template.TemplateId);
    const previous = savedByTemplate.get(templateId) || {};
    const matchingRows = upgradeRows.filter((row) => Number(row.TemplateId) === templateId);
    const maxGp = matchingRows.reduce((max, row) => Math.max(max, int(row.Data)), 0);
    const gp = Math.min(maxGp, int(previous.gp));
    const level = mountKingLevelForGp(templateId, gp, upgradeRows);
    return {
      templateId,
      level,
      gp,
      bonus: int(previous.bonus),
      propertyList: mountKingPropertiesFromRow(mountKingUpgradeRow(templateId, level, upgradeRows)),
      oriBonus: int(previous.oriBonus),
    };
  });
  account.gameState = { ...gameState, mountKingProgress: kingList };
  return { kingList };
}

function trainMountKing(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const templateId = Math.floor(Number(request && request.param1));
  const requestedWhips = Math.floor(Number(request && request.param2));
  const templates = kingMountTemplates(options.mountTemplates);
  const template = templates.find((row) => Number(row.TemplateId) === templateId);
  if (!template) return { ok: false, reason: 'invalid-mount-king' };
  if (!Number.isInteger(requestedWhips) || requestedWhips < 1
    || requestedWhips > MOUNT_KING_MAX_REQUEST) {
    return { ok: false, reason: 'invalid-mount-king-training-count' };
  }

  const gameState = account.gameState || {};
  const owned = (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .some((entry) => Number(entry && entry.mountTempId) === templateId && entry.isExist !== false);
  if (!owned) return { ok: false, reason: 'mount-king-not-owned' };

  const upgradeRows = Array.isArray(options.mountKingUpgradeRows) ? options.mountKingUpgradeRows : [];
  const currentList = mountKingListPayload(account, templates, upgradeRows).kingList;
  const current = currentList.find((entry) => entry.templateId === templateId);
  const maxGp = upgradeRows
    .filter((row) => Number(row.TemplateId) === templateId)
    .reduce((max, row) => Math.max(max, int(row.Data)), 0);
  if (!maxGp || !current) return { ok: false, reason: 'mount-king-config-missing' };
  if (current.gp >= maxGp) return { ok: false, reason: 'mount-king-at-cap' };

  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const available = bagCount(inventory, MOUNT_TRAINING_WHIP_ID);
  if (available < requestedWhips) return { ok: false, reason: 'insufficient-mount-whips' };
  const consumed = Math.min(requestedWhips, available,
    Math.ceil((maxGp - current.gp) / MOUNT_KING_EXP_PER_WHIP));
  const experienceAdded = Math.min(consumed * MOUNT_KING_EXP_PER_WHIP, maxGp - current.gp);
  const nextInventory = consumeItem(inventory, MOUNT_TRAINING_WHIP_ID, consumed);
  if (!nextInventory) return { ok: false, reason: 'insufficient-mount-whips' };

  const gp = current.gp + experienceAdded;
  const level = mountKingLevelForGp(templateId, gp, upgradeRows);
  const info = {
    ...current,
    level,
    gp,
    propertyList: mountKingPropertiesFromRow(mountKingUpgradeRow(templateId, level, upgradeRows)),
  };
  const mountKingProgress = currentList.map((entry) => (
    entry.templateId === templateId ? info : entry
  ));
  account.gameState = { ...gameState, inventory: nextInventory, mountKingProgress };
  return {
    ok: true,
    resource: 'mount-king-training',
    ...info,
    consumed,
    experienceAdded,
    maxGp,
  };
}

function propertyGrade(exp, mountExpRows) {
  const rows = rowsFor(mountExpRows, 18);
  const value = int(exp);
  let selected = rows[0] || { Grades: 1, Data: 0 };
  for (const row of rows) {
    if (Number(row.Data) > value) break;
    selected = row;
  }
  return Math.max(1, int(selected.Grades, 1));
}

// Overall mount grade ("Estábulos Nv.") from the total training GP, using the
// Types=19 rows of t_s_upgradetemplate (grade 1 at 0 GP, grade 8 at 740000).
function mountGrade(totalGp, mountGradeRows) {
  const rows = rowsFor(mountGradeRows, 19);
  const value = int(totalGp);
  let selected = rows[0] || { Grades: 1, Data: 0 };
  for (const row of rows) {
    if (Number(row.Data) > value) break;
    selected = row;
  }
  return Math.max(1, int(selected.Grades, 1));
}

function normalMountTemplates(mountTemplates = []) {
  return (Array.isArray(mountTemplates) ? mountTemplates : [])
    .filter((row) => row && Number(row.MountType) === 0
      && Number(row.TemplateId) !== DEFAULT_MOUNT_TEMPLATE_ID
      && int(row.Property2) >= 1)
    .sort((left, right) => int(left.Property2) - int(right.Property2)
      || Number(left.TemplateId) - Number(right.TemplateId));
}

// Grants the Normal (MountType 0) mounts earned by mount grade. Each Normal
// mount's Property2 is the grade that unlocks it (1-8), so a player at a
// grade owns every Normal mount up to that grade. The grade-1 mount (1000)
// is owned by ensureStarterMount and is intentionally excluded here.
// The grant is idempotent — mounts the player already owns are never
// duplicated — and it also covers players who already sit at a grade
// (retroactive grant: they receive every missing Normal mount up to their
// current grade). Returns the templateIds granted by this call.
function grantNormalMountsForGrade(account, mountTemplates = [], mountGradeRows = [], nowMs = Date.now()) {
  if (!account) return [];
  const gameState = account.gameState || {};
  const grade = mountGrade(normalizedTraining(gameState.mountTraining).totalGp, mountGradeRows);
  if (grade < 2) return [];
  const activeDate = new Date(Number(nowMs)).toISOString().replace('T', ' ').slice(0, 19);
  const nextMountAvatars = Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars.slice() : [];
  const granted = [];
  for (const template of normalMountTemplates(mountTemplates)) {
    const templateId = int(template.TemplateId);
    if (int(template.Property2) > grade) break;
    const existingIndex = nextMountAvatars.findIndex((entry) => Number(entry && entry.mountTempId) === templateId);
    const existing = existingIndex >= 0 ? nextMountAvatars[existingIndex] : null;
    if (existing && !mountEntryIsExpired(existing, Number(nowMs))) continue;
    const grantedEntry = {
      ...(existing || {}),
      mountTempId: templateId,
      isExist: true,
      activeDate,
      expairDate: '2000-01-01 00:00:00',
      param1: int(existing && existing.param1),
      param2: int(existing && existing.param2),
      starLevel: Math.min(MOUNT_MAX_STAR_LEVEL, int(existing && existing.starLevel)),
      blessing: int(existing && existing.blessing),
    };
    if (existingIndex >= 0) nextMountAvatars[existingIndex] = grantedEntry;
    else nextMountAvatars.push(grantedEntry);
    granted.push(templateId);
  }
  if (!granted.length) return [];
  const nextState = { ...gameState, mountAvatars: nextMountAvatars };
  nextState.mountSoulScore = mountSoulScore(nextState, mountTemplates);
  account.gameState = nextState;
  return granted;
}

function mountPropertyGradeLimit(account, playerGradeRows) {
  const rows = rowMap(playerGradeRows);
  const grade = int(account && account.grade, 1);
  let row = rows.get(grade);
  if (!row) {
    let nearestGrade = -Infinity;
    for (const [configuredGrade, configuredRow] of rows) {
      const value = Number(configuredGrade);
      if (Number.isFinite(value) && value <= grade && value > nearestGrade) {
        nearestGrade = value;
        row = configuredRow;
      }
    }
  }
  if (!row && rows.size) {
    row = [...rows.entries()]
      .filter(([configuredGrade]) => Number.isFinite(Number(configuredGrade)))
      .sort(([left], [right]) => Number(left) - Number(right))[0]?.[1];
  }
  return Math.max(1, int(row && row.Data, 1));
}

function effectivePropertyGradeLimit(account, playerGradeRows, mountExpRows) {
  const maxConfigured = mountPropertyGradeLimit(account, playerGradeRows);
  const availableGrades = rowsFor(mountExpRows, 18).map((row) => int(row.Grades));
  const maxAvailable = availableGrades.length ? Math.max(...availableGrades) : 1;
  return Math.max(1, Math.min(maxConfigured, maxAvailable));
}

function mountTrainingStatBonuses(gameState = {}, mountExpRows = [], playerGradeLimit = 0) {
  const training = normalizedTraining(gameState.mountTraining);
  const maxGrade = Math.max(1, int(playerGradeLimit, 1));
  const toBonus = (exp) => Math.max(0, Math.min(maxGrade, propertyGrade(exp, mountExpRows)) - 1) * 5;
  return {
    Power: toBonus(training.powerGp),
    Agility: toBonus(training.agilityGp),
    Intellect: toBonus(training.intellectGp),
    Physique: toBonus(training.physiqueGp),
  };
}

function mountStatBonuses(gameState = {}, mountTemplates = [], mountExpRows = [], playerGradeLimit = 0) {
  const bonuses = mountTrainingStatBonuses(gameState, mountExpRows, playerGradeLimit);
  for (const { entry, template } of ownedMounts(gameState, mountTemplates)) {
    const starLevel = Math.min(MOUNT_MAX_STAR_LEVEL, int(entry.starLevel));
    const starBonus = Math.max(0, Number(template.StarPower) || 0) * starLevel;
    for (const key of ['Power', 'Intellect', 'Physique', 'Agility']) {
      bonuses[key] = (Number(bonuses[key]) || 0)
        + Math.max(0, Number(template[key]) || 0) + starBonus;
    }
  }
  for (const king of Array.isArray(gameState.mountKingProgress) ? gameState.mountKingProgress : []) {
    for (const property of Array.isArray(king && king.propertyList) ? king.propertyList : []) {
      const key = MOUNT_KING_PROPERTY_FIELDS.get(Number(property && property.propertyType));
      if (key) bonuses[key] = (Number(bonuses[key]) || 0) + int(property.value);
    }
  }
  return bonuses;
}

function mountSoulScore(gameState = {}, mountTemplates = []) {
  return ownedMounts(gameState, mountTemplates).reduce((total, { entry, template }) => (
    total + Math.max(0, Number(template.SoulScore) || 0)
      + Math.min(MOUNT_MAX_STAR_LEVEL, int(entry.starLevel)) * Math.max(0, Number(template.StarSoulScore) || 0)
  ), 0);
}

function mountAvatarListPayload(gameState = {}, mountTemplates = []) {
  const avatarInfo = (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .filter((entry) => entry && Number(entry.mountTempId) > 0)
    .map((entry) => ({
      mountTempId: int(entry.mountTempId),
      isExist: entry.isExist !== false,
      expairDate: String(entry.expairDate || '2000-01-01 00:00:00'),
      activeDate: String(entry.activeDate || '2000-01-01 00:00:00'),
      validity: -1,
      param1: int(entry.param1),
      param2: int(entry.param2),
      starLevel: Math.min(MOUNT_MAX_STAR_LEVEL, int(entry.starLevel)),
      blessing: int(entry.blessing),
    }));
  return { avatarInfo, soulScore: mountSoulScore(gameState, mountTemplates) };
}

function mountInfoPayload(account, mountTemplates, mountExpRows, playerGradeRows) {
  const gameState = account && account.gameState || {};
  const training = normalizedTraining(gameState.mountTraining);
  const owned = ownedMounts(gameState, mountTemplates);
  const selected = owned.find(({ entry }) => Number(entry.mountTempId) === Number(gameState.mountActiveId))
    || owned[0];
  const maxGrade = effectivePropertyGradeLimit(account, playerGradeRows, mountExpRows);
  const totals = mountStatBonuses(gameState, mountTemplates, mountExpRows, maxGrade);
  const totalGp = training.totalGp;
  return {
    mountTempId: gameState.mountRiding === false ? 0 : selected ? int(selected.entry.mountTempId) : 0,
    power: totals.Power,
    intellect: totals.Intellect,
    physique: totals.Physique,
    agility: totals.Agility,
    speed: Math.max(0, Number(selected && selected.template.Speed) || 0),
    powerGp: training.powerGp,
    intellectGp: training.intellectGp,
    physiqueGp: training.physiqueGp,
    agilityGp: training.agilityGp,
    mountTotalGp: totalGp,
    levelMax: maxGrade,
    discount: Math.max(0, Number(gameState.mountDiscount) || 0),
  };
}

function changeActiveMount(account, request, mountTemplates = []) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const mountTemplateId = int(request && request.param1);
  const template = (Array.isArray(mountTemplates) ? mountTemplates : [])
    .find((row) => Number(row.TemplateId) === mountTemplateId);
  if (!template || mountTemplateId < 1) return { ok: false, reason: 'invalid-mount' };
  const gameState = account.gameState || {};
  const owned = (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .some((entry) => Number(entry && entry.mountTempId) === mountTemplateId && entry.isExist !== false);
  if (!owned) return { ok: false, reason: 'mount-not-owned' };
  account.gameState = { ...gameState, mountActiveId: mountTemplateId, mountRiding: true };
  return { ok: true, mountTemplateId };
}

function setMountRiding(account, request, mountTemplates = []) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const requested = Number(request && request.param1);
  if (requested !== 0 && requested !== 1) return { ok: false, reason: 'invalid-mount-state' };
  const gameState = account.gameState || {};
  const owned = ownedMounts(gameState, mountTemplates);
  if (requested === 1 && owned.length === 0) return { ok: false, reason: 'mount-not-owned' };
  const active = owned.find(({ entry }) => Number(entry.mountTempId) === Number(gameState.mountActiveId))
    || owned[0];
  if (requested === 1 && !active) return { ok: false, reason: 'mount-not-owned' };
  account.gameState = {
    ...gameState,
    ...(active ? { mountActiveId: int(active.entry.mountTempId) } : {}),
    mountRiding: requested === 1,
  };
  return {
    ok: true,
    riding: requested === 1,
    mountTemplateId: requested === 1 && active ? int(active.entry.mountTempId) : 0,
  };
}

function utcTimestamp(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return NaN;
  const withTimezone = normalized.includes('T')
    ? normalized
    : normalized.replace(' ', 'T');
  return Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(withTimezone)
    ? withTimezone : `${withTimezone}Z`);
}

function mountEntryIsExpired(entry, nowMs) {
  if (!entry || entry.isExist === false) return true;
  const expiresAt = String(entry.expairDate || '2000-01-01 00:00:00');
  if (expiresAt.startsWith('2000-')) return false;
  const expiresMs = utcTimestamp(expiresAt);
  // Preserve malformed dates as owned instead of accidentally consuming a card.
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

function activateMountCard(account, request, cardTemplate, mountTemplates = [], nowMs = Date.now(), mountExpRows = []) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  if (!cardTemplate || Number(cardTemplate.MasterType) !== 2 || Number(cardTemplate.SonType) !== 218) {
    return { ok: false, reason: 'invalid-mount-card' };
  }
  const requiredCharacterGrade = int(cardTemplate.NeedGrades);
  if ((Number(account.grade) || 1) < requiredCharacterGrade) {
    return { ok: false, reason: 'character-level-too-low', requiredGrade: requiredCharacterGrade };
  }
  const gameState = account.gameState || {};
  const mountTemplateId = int(cardTemplate.Property1);
  const mountTemplate = (Array.isArray(mountTemplates) ? mountTemplates : [])
    .find((row) => Number(row.TemplateId) === mountTemplateId
      && Number(row.NeedItemId) === Number(cardTemplate.TemplateId));
  if (!mountTemplate || mountTemplateId < 1) return { ok: false, reason: 'mount-template-missing' };

  const requiredMountGrade = int(mountTemplate.NeedMountGrade);
  const currentMountGrade = propertyGrade(normalizedTraining(gameState.mountTraining).totalGp, mountExpRows);
  if (currentMountGrade < requiredMountGrade) {
    return { ok: false, reason: 'mount-grade-too-low', requiredMountGrade, currentMountGrade };
  }

  const bagType = request && request.bagType != null ? Number(request.bagType) : 1;
  const position = Number(request && request.pos);
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const itemIndex = inventory.findIndex((entry) => Number(entry.pos) === position
    && Number(entry.bagType ?? 1) === bagType
    && (Number(entry.objectId) || 0) === 0
    && Number(entry.templateId) === Number(cardTemplate.TemplateId));
  if (bagType !== 1 || !Number.isInteger(position) || itemIndex < 0
    || int(inventory[itemIndex].count) < 1) {
    return { ok: false, reason: 'insufficient-count' };
  }

  const mountAvatars = Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [];
  const existingIndex = mountAvatars.findIndex((entry) => Number(entry && entry.mountTempId) === mountTemplateId);
  const existing = existingIndex >= 0 ? mountAvatars[existingIndex] : null;
  if (existing && !mountEntryIsExpired(existing, Number(nowMs))) {
    return { ok: false, reason: 'mount-already-owned' };
  }

  const nextInventory = inventory.map((entry) => ({ ...entry }));
  nextInventory[itemIndex].count = int(nextInventory[itemIndex].count) - 1;
  if (nextInventory[itemIndex].count === 0) nextInventory.splice(itemIndex, 1);
  const activeDate = new Date(Number(nowMs)).toISOString().replace('T', ' ').slice(0, 19);
  const validityDays = int(cardTemplate.Property2);
  const expairDate = validityDays > 0
    ? new Date(Number(nowMs) + validityDays * 86400000).toISOString().replace('T', ' ').slice(0, 19)
    : '2000-01-01 00:00:00';
  const activated = {
    ...(existing || {}),
    mountTempId: mountTemplateId,
    isExist: true,
    activeDate,
    expairDate,
    param1: int(existing && existing.param1),
    param2: int(existing && existing.param2),
    starLevel: Math.min(MOUNT_MAX_STAR_LEVEL, int(existing && existing.starLevel)),
    blessing: int(existing && existing.blessing),
  };
  const nextMountAvatars = mountAvatars.slice();
  if (existingIndex >= 0) nextMountAvatars[existingIndex] = activated;
  else nextMountAvatars.push(activated);
  const nextState = {
    ...gameState,
    inventory: nextInventory,
    mountAvatars: nextMountAvatars,
  };
  nextState.mountSoulScore = mountSoulScore(nextState, mountTemplates);
  account.gameState = nextState;
  return {
    ok: true,
    resource: 'mount-avatar',
    consumed: 1,
    mountTemplateId,
    activationMethod: 'item',
    expairDate,
    validityDays,
  };
}

function activateMount(account, request, {
  mountTemplates = [], itemTemplates = new Map(), mountExpRows = [], nowMs = Date.now(),
} = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const mountTemplateId = int(request && request.param1);
  const mountTemplate = (Array.isArray(mountTemplates) ? mountTemplates : [])
    .find((row) => Number(row.TemplateId) === mountTemplateId);
  if (!mountTemplate || mountTemplateId < 1) return { ok: false, reason: 'invalid-mount' };

  const itemId = int(mountTemplate.NeedItemId);
  const cardTemplate = itemId > 0 && itemTemplates && itemTemplates.get(itemId);
  const inventory = Array.isArray(account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const card = itemId > 0 && inventory.find((entry) => Number(entry.templateId) === itemId
    && Number(entry.bagType ?? 1) === 1 && (Number(entry.objectId) || 0) === 0
    && int(entry.count) > 0);
  if (card) {
    return activateMountCard(account, { bagType: 1, pos: Number(card.pos), count: 1 },
      cardTemplate, mountTemplates, nowMs, mountExpRows);
  }

  const cost = int(mountTemplate.Property1);
  if (cost < 1) return { ok: false, reason: itemId > 0 ? 'mount-card-required' : 'mount-activation-unavailable' };
  const gameState = account.gameState || {};
  const existing = (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .find((entry) => Number(entry && entry.mountTempId) === mountTemplateId);
  if (existing && !mountEntryIsExpired(existing, Number(nowMs))) {
    return { ok: false, reason: 'mount-already-owned' };
  }

  const payType = Number(request && request.payType);
  if (payType !== 0 && payType !== 1) return { ok: false, reason: 'invalid-mount-payment-type' };
  const balensKey = gameState.balens == null && gameState.point != null ? 'point' : 'balens';
  const boundKey = gameState.boundBalens == null && gameState.giftToken != null ? 'giftToken' : 'boundBalens';
  const balens = int(gameState[balensKey]);
  const boundBalens = int(gameState[boundKey]);
  let nextBalens = balens;
  let nextBoundBalens = boundBalens;
  if (payType === 1) {
    if (balens < cost) return { ok: false, reason: 'insufficient-balens', cost };
    nextBalens -= cost;
  } else {
    if (balens + boundBalens < cost) return { ok: false, reason: 'insufficient-balens', cost };
    const fromBound = Math.min(boundBalens, cost);
    nextBoundBalens -= fromBound;
    nextBalens -= cost - fromBound;
  }

  const activeDate = new Date(Number(nowMs)).toISOString().replace('T', ' ').slice(0, 19);
  const activated = {
    ...(existing || {}),
    mountTempId: mountTemplateId,
    isExist: true,
    activeDate,
    expairDate: '2000-01-01 00:00:00',
    param1: int(existing && existing.param1),
    param2: int(existing && existing.param2),
    starLevel: Math.min(MOUNT_MAX_STAR_LEVEL, int(existing && existing.starLevel)),
    blessing: int(existing && existing.blessing),
  };
  const mountAvatars = Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars.slice() : [];
  const existingIndex = mountAvatars.findIndex((entry) => Number(entry && entry.mountTempId) === mountTemplateId);
  if (existingIndex >= 0) mountAvatars[existingIndex] = activated;
  else mountAvatars.push(activated);
  const nextState = {
    ...gameState,
    [balensKey]: nextBalens,
    [boundKey]: nextBoundBalens,
    mountAvatars,
  };
  nextState.mountSoulScore = mountSoulScore(nextState, mountTemplates);
  account.gameState = nextState;
  return {
    ok: true,
    resource: 'mount-avatar',
    consumed: 0,
    mountTemplateId,
    activationMethod: 'balens',
    balensSpent: balens - nextBalens,
    boundBalensSpent: boundBalens - nextBoundBalens,
    expairDate: activated.expairDate,
    validityDays: -1,
  };
}

function consumeItem(inventory, templateId, count) {
  const next = inventory.map((entry) => ({ ...entry }));
  let remaining = count;
  for (let index = 0; index < next.length && remaining > 0; index += 1) {
    const item = next[index];
    if (Number(item.templateId) !== templateId || Number(item.bagType ?? 1) !== 1
      || (Number(item.objectId) || 0) !== 0) continue;
    const take = Math.min(remaining, int(item.count));
    item.count = int(item.count) - take;
    remaining -= take;
    if (item.count <= 0) {
      next.splice(index, 1);
      index -= 1;
    }
  }
  return remaining === 0 ? next : null;
}

function bagCount(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : []).reduce((total, item) => (
    total + (Number(item.templateId) === templateId && Number(item.bagType ?? 1) === 1
      && (Number(item.objectId) || 0) === 0 ? int(item.count) : 0)
  ), 0);
}

function trainMount(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const grade = int(account.grade, 1);
  if (grade < MOUNT_UNLOCK_GRADE) return { ok: false, reason: 'mount-level-locked' };
  const propertyType = Math.floor(Number(request && request.propertyType));
  const property = PROPERTY_FIELDS.get(propertyType);
  if (!property) return { ok: false, reason: 'invalid-mount-property' };
  if (Number(request && request.payType) !== 1) return { ok: false, reason: 'unsupported-mount-training-type' };
  const requestedWhips = Math.floor(Number(request && request.param1));
  if (!Number.isInteger(requestedWhips) || requestedWhips < 1 || requestedWhips > 9999) {
    return { ok: false, reason: 'invalid-mount-training-count' };
  }

  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  if (!ownedMounts(gameState, options.mountTemplates).length) {
    return { ok: false, reason: 'mount-not-owned' };
  }
  const available = bagCount(inventory, MOUNT_TRAINING_WHIP_ID);
  if (available < requestedWhips) return { ok: false, reason: 'insufficient-mount-whips' };

  const training = normalizedTraining(gameState.mountTraining);
  const [field] = property;
  const currentExp = int(training[field]);
  const expRows = rowsFor(options.mountExpRows, 18);
  const maxGrade = effectivePropertyGradeLimit(account, options.playerGradeRows, expRows);
  const capRow = expRows.find((row) => Number(row.Grades) === maxGrade);
  const capExp = capRow ? int(capRow.Data) : Number.MAX_SAFE_INTEGER;
  const remainingExp = Math.max(0, capExp - currentExp);
  if (remainingExp === 0) return { ok: false, reason: 'mount-property-at-level-cap' };
  const consumed = Math.min(requestedWhips, available, Math.ceil(remainingExp / 10));
  const experienceAdded = Math.min(consumed * 10, remainingExp);
  const nextInventory = consumeItem(inventory, MOUNT_TRAINING_WHIP_ID, consumed);
  if (!nextInventory) return { ok: false, reason: 'insufficient-mount-whips' };
  const nextTraining = {
    ...training,
    [field]: currentExp + experienceAdded,
    totalGp: training.totalGp + experienceAdded,
  };
  account.gameState = { ...gameState, inventory: nextInventory, mountTraining: nextTraining };
  const grantedMounts = grantNormalMountsForGrade(account, options.mountTemplates, options.mountGradeRows);
  return {
    ok: true,
    resource: 'mount-training',
    propertyType,
    consumed,
    experienceAdded,
    propertyGrade: propertyGrade(nextTraining[field], expRows),
    propertyAtCap: nextTraining[field] >= capExp,
    gradeBefore: grade,
    gradeAfter: grade,
    grantedMounts,
  };
}

function refineMount(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const gameState = account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory : [];
  const mountTemplateId = Math.floor(Number(request && request.param1));
  const paymentType = Math.floor(Number(request && request.param2));
  const templates = Array.isArray(options.mountTemplates) ? options.mountTemplates : [];
  const mountTemplate = templates.find((row) => Number(row.TemplateId) === mountTemplateId);
  const mountEntry = (Array.isArray(gameState.mountAvatars) ? gameState.mountAvatars : [])
    .find((entry) => Number(entry && entry.mountTempId) === mountTemplateId && entry.isExist !== false);
  if (!mountTemplate || !mountEntry) return { ok: false, reason: 'mount-not-owned' };
  if (Number(mountTemplate.StarItem) <= 0) return { ok: false, reason: 'mount-cannot-be-refined' };
  const starLevel = Math.min(MOUNT_MAX_STAR_LEVEL, int(mountEntry.starLevel));
  if (starLevel >= MOUNT_MAX_STAR_LEVEL) return { ok: false, reason: 'mount-star-at-cap' };
  if (paymentType !== 0 && paymentType !== 1) return { ok: false, reason: 'invalid-mount-refine-payment' };
  // The release UI consumes one duplicate card for mode 0, or ceil(Power / 5)
  // Mount Essence for mode 1.
  const usesEssence = paymentType === 1;
  const cost = usesEssence
    ? Math.max(1, Math.ceil(Math.max(0, Number(mountTemplate.Power) || 0) / 5))
    : 1;
  const costItemId = usesEssence ? MOUNT_ESSENCE_ID : int(mountTemplate.StarItem);
  if (bagCount(inventory, costItemId) < cost) {
    return {
      ok: false,
      reason: usesEssence ? 'insufficient-mount-essence' : 'insufficient-mount-duplicate-cards',
      cost,
      itemId: costItemId,
    };
  }
  const nextInventory = consumeItem(inventory, costItemId, cost);
  if (!nextInventory) return { ok: false, reason: 'insufficient-mount-refine-items' };
  const thresholdRow = rowsFor(options.refineRows, 37)
    .find((row) => Number(row.Grades) === starLevel + 1);
  const threshold = Math.max(1, int(thresholdRow && thresholdRow.Data, 1));
  // The shipped refine note promises each attempt adds a Blessing point "or
  // bonus Blessing point with chances" (mountRefiningWnd.help.helpContent).
  // Before this fix every attempt granted exactly +1: the bonus roll did not
  // exist anywhere in code or data (the Types=37 rows only carry the
  // per-grade thresholds 2/4/8/16/32), so a player never saw a bonus jump.
  // The bonus is a documented calibrated value, tunable by env
  // (WARTUNE_MOUNT_REFINE_BONUS_CHANCE, default 0.25;
  // WARTUNE_MOUNT_REFINE_BONUS_POINTS, default 2 extra points, so a bonus
  // attempt grants +3 total). Tests inject `random` / overrides.
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const bonusChance = Math.max(0, Math.min(1, Number(options.bonusChance
    ?? mountRefineEnvNumber('WARTUNE_MOUNT_REFINE_BONUS_CHANCE', 0.25)) || 0));
  const bonusPoints = Math.max(0, Math.floor(Number(options.bonusPoints
    ?? mountRefineEnvNumber('WARTUNE_MOUNT_REFINE_BONUS_POINTS', 2)) || 0));
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  const bonusBlessing = bonusPoints > 0 && roll < bonusChance;
  const blessingGained = 1 + (bonusBlessing ? bonusPoints : 0);
  const blessing = int(mountEntry.blessing) + blessingGained;
  const starUp = blessing >= threshold;
  const nextEntry = {
    ...mountEntry,
    starLevel: starUp ? starLevel + 1 : starLevel,
    blessing: starUp ? 0 : blessing,
  };
  const nextMountAvatars = (gameState.mountAvatars || []).map((entry) => (
    Number(entry.mountTempId) === mountTemplateId ? nextEntry : entry
  ));
  const nextState = {
    ...gameState,
    inventory: nextInventory,
    mountAvatars: nextMountAvatars,
  };
  nextState.mountSoulScore = mountSoulScore(nextState, templates);
  account.gameState = nextState;
  return {
    ok: true,
    resource: 'mount-refining',
    mountTemplateId,
    cost,
    itemId: costItemId,
    starLevel: nextEntry.starLevel,
    blessing: nextEntry.blessing,
    blessingGained,
    bonusBlessing,
    starUp,
    mountSoulScore: nextState.mountSoulScore,
  };
}

function mountRefineEnvNumber(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) ? raw : fallback;
}

module.exports = {
  DEFAULT_MOUNT_TEMPLATE_ID,
  MOUNT_ESSENCE_ID,
  MOUNT_TRAINING_WHIP_ID,
  activateMount,
  activateMountCard,
  changeActiveMount,
  ensureStarterMount,
  effectivePropertyGradeLimit,
  grantNormalMountsForGrade,
  mountAvatarListPayload,
  mountGrade,
  mountInfoPayload,
  mountKingListPayload,
  mountSoulScore,
  mountStatBonuses,
  mountTrainingStatBonuses,
  propertyGrade,
  refineMount,
  setMountRiding,
  trainMountKing,
  trainMount,
};
