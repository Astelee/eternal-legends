'use strict';

const FASHION_SON_TYPES = new Set([109, 110, 111, 112]);
const AVATAR_FRAME_SON_TYPE = 223;
const AVATAR_ITEM_SON_TYPE = 228;
const FASHION_OWNED_BAG_TYPES = new Set([0, 1, 4, 7]);

function unlockedFashionTemplateIds(account, itemTemplates) {
  const stored = account && account.gameState && account.gameState.unlockedFashionIds;
  if (!Array.isArray(stored)) return [];
  return [...new Set(stored.map(Number).filter((templateId) => {
    const template = itemTemplates && itemTemplates.get(templateId);
    return Number.isInteger(templateId) && templateId > 0
      && template && Number(template.MasterType) === 1
      && FASHION_SON_TYPES.has(Number(template.SonType));
  }))].sort((a, b) => a - b);
}

function seenFashionTemplateIds(account, itemTemplates, unlockedIds = unlockedFashionTemplateIds(account, itemTemplates)) {
  const state = account && account.gameState || {};
  // Older saves predate the collection's "new" marker. Preserve the old
  // behavior for them: their existing collection entries are already seen.
  if (!Array.isArray(state.fashionBookSeenIds)) return unlockedIds.slice();
  const unlocked = new Set(unlockedIds);
  return [...new Set(state.fashionBookSeenIds.map(Number).filter((templateId) => (
    Number.isInteger(templateId) && unlocked.has(templateId)
  )))].sort((a, b) => a - b);
}

function markFashionBookSeen(account, templateId, itemTemplates) {
  const id = Math.floor(Number(templateId));
  const unlockedIds = unlockedFashionTemplateIds(account, itemTemplates);
  if (!Number.isInteger(id) || id <= 0 || !unlockedIds.includes(id)) {
    return { ok: false, changed: false, reason: 'fashion-not-unlocked', templateId: id };
  }

  const seenIds = seenFashionTemplateIds(account, itemTemplates, unlockedIds);
  const changed = !seenIds.includes(id);
  if (changed) {
    account.gameState = {
      ...(account.gameState || {}),
      fashionBookSeenIds: [...seenIds, id].sort((a, b) => a - b),
    };
  }
  return {
    ok: true,
    changed,
    templateId: id,
    fashionBookSeenIds: changed ? account.gameState.fashionBookSeenIds : seenIds,
  };
}

function ownedFashionTemplateIds(account, itemTemplates) {
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const carried = inventory
    .filter((entry) => Math.max(0, Math.floor(Number(entry && entry.count) || 0)) > 0)
    .filter((entry) => FASHION_OWNED_BAG_TYPES.has(entry && entry.bagType === undefined
      ? 1 : Number(entry && entry.bagType)))
    .map((entry) => Number(entry && entry.templateId));
  return [...new Set([...carried, ...unlockedFashionTemplateIds(account, itemTemplates)])]
    .filter((templateId) => {
      const template = itemTemplates && itemTemplates.get(templateId);
      return template && Number(template.MasterType) === 1
        && FASHION_SON_TYPES.has(Number(template.SonType));
    })
    .sort((a, b) => a - b);
}

function validateFashionAppearanceOwnership(account, appearance, itemTemplates) {
  const unlocked = unlockedFashionTemplateIds(account, itemTemplates);
  const selectedIds = [...new Set(Object.values(appearance || {})
    .map((templateId) => Math.max(0, Math.floor(Number(templateId) || 0)))
    .filter((templateId) => templateId > 0))];

  for (const templateId of selectedIds) {
    const template = itemTemplates && itemTemplates.get(templateId);
    if (!template || Number(template.MasterType) !== 1
      || !FASHION_SON_TYPES.has(Number(template.SonType))) {
      return { ok: false, reason: 'invalid-fashion-item', templateId };
    }
    if (!ownedFashionTemplateIds(account, itemTemplates).includes(templateId)) {
      return { ok: false, reason: 'fashion-not-owned', templateId };
    }
  }

  return {
    ok: true,
    inventory: Array.isArray(account && account.gameState && account.gameState.inventory)
      ? account.gameState.inventory.map((entry) => ({ ...entry })) : [],
    // Wearing a physical item changes the outfit only. Collection activation
    // happens when clothing is engulfed, not merely when it is worn.
    unlockedFashionIds: unlocked,
    newlyUnlockedTemplateIds: [],
  };
}

// Fashion EXP for engulfing one clothing piece. Wings grant the release
// "Fashion_Wing" base (1600) and the other three slots the "Fashion_Other"
// base (300); a piece with a random skill scales by 2^(skillGrade-1).
// Mail pieces have no random skills, so they use skill grade 1.
function fashionPieceEngulfExperience(template, item, configValues, skillTemplates) {
  const sonType = Number(template && template.SonType);
  const configValue = (name, fallback = 0) => {
    const raw = configValues instanceof Map ? configValues.get(name) : configValues && configValues[name];
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
  };
  const baseKey = sonType === 109 ? 'Fashion_Wing' : 'Fashion_Other';
  const baseExperience = configValue(baseKey, sonType === 109 ? 1600 : 300);
  let skillGrade = 1;
  for (let slot = 1; slot <= 5; slot += 1) {
    const skillId = Math.floor(Number(item && item[`randomSkill${slot}`]) || 0);
    const skill = skillTemplates instanceof Map ? skillTemplates.get(skillId) : null;
    if (skill) {
      skillGrade = Math.max(1, Math.min(12, Math.floor(Number(skill.Grades) || 1)));
      break;
    }
  }
  const experience = baseExperience * (2 ** (skillGrade - 1));
  return Number.isSafeInteger(experience) && experience >= 1 ? experience : 0;
}

// Fashion grade rows (Types 113) keyed by grade; the row's Data is the EXP
// needed to reach that grade.
function fashionLevelMap(upgradeRows) {
  const levels = (Array.isArray(upgradeRows) ? upgradeRows : [])
    .filter((row) => Number(row.Types) === 113)
    .sort((left, right) => Number(left.Grades) - Number(right.Grades));
  return new Map(levels.map((row) => [Number(row.Grades), row]));
}

// Walk the fashion grade/EXP forward by the given amount: spend the level
// cost when the bar fills, stop at the max grade (no next row) with an
// empty bar.
function applyFashionExperience(fashionGrade, fashionGp, experience, levelMap) {
  let grade = Math.max(1, Math.floor(Number(fashionGrade) || 1));
  let gp = Math.max(0, Math.floor(Number(fashionGp) || 0)) + Math.max(0, Math.floor(Number(experience) || 0));
  while (levelMap.has(grade + 1)) {
    const required = Math.max(0, Math.floor(Number(levelMap.get(grade + 1).Data) || 0));
    if (required <= 0 || gp < required) break;
    gp -= required;
    grade += 1;
  }
  if (!levelMap.has(grade + 1)) gp = 0;
  return { fashionGrade: grade, fashionGp: gp };
}

function tryEngulfFashionItem(account, request, itemTemplates, upgradeRows, configValues, skillTemplates) {
  const gameState = account && account.gameState || {};
  const inventory = Array.isArray(gameState.inventory)
    ? gameState.inventory.map((entry) => ({ ...entry })) : [];
  const bagType = Math.floor(Number(request && request.bagType));
  const bagPos = Math.floor(Number(request && request.bagPos));
  const templateId = Math.floor(Number(request && request.composeId));
  const count = Math.floor(Number(request && request.count));
  if (![0, 1].includes(bagType) || !Number.isInteger(bagPos) || bagPos < 0
    || !Number.isInteger(templateId) || templateId <= 0
    || !Number.isInteger(count) || count < 1) {
    return { ok: false, reason: 'invalid-fashion-engulf-request' };
  }

  const itemIndex = inventory.findIndex((entry) => Number(entry.pos) === bagPos
    && (entry.bagType === undefined ? 1 : Number(entry.bagType)) === bagType
    && Number(entry.templateId) === templateId);
  const item = itemIndex >= 0 ? inventory[itemIndex] : null;
  const template = itemTemplates && itemTemplates.get(templateId);
  if (!item || !template) return { ok: false, reason: 'fashion-engulf-item-not-found' };
  if (Math.floor(Number(item.count) || 0) < count) {
    return { ok: false, reason: 'insufficient-fashion-engulf-count' };
  }

  const sonType = Number(template.SonType);
  const isFashionPiece = Number(template.MasterType) === 1 && FASHION_SON_TYPES.has(sonType);
  const isFashionMaterial = Number(template.MasterType) === 2 && sonType === 208
    && [208020, 208021].includes(templateId);
  if (!isFashionPiece && !isFashionMaterial) {
    return { ok: false, reason: 'unsupported-fashion-engulf-item' };
  }
  if (isFashionPiece && count !== 1) {
    return { ok: false, reason: 'fashion-piece-engulf-count-must-be-one' };
  }

  const configValue = (name, fallback = 0) => {
    const raw = configValues instanceof Map ? configValues.get(name) : configValues && configValues[name];
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
  };
  let experience = 0;
  if (isFashionMaterial) {
    const key = templateId === 208020 ? 'Fashion_Soul' : 'Fashion_Lucky';
    experience = configValue(key, 200) * count;
  } else {
    experience = fashionPieceEngulfExperience(template, item, configValues, skillTemplates);
  }
  if (!Number.isSafeInteger(experience) || experience < 1) {
    return { ok: false, reason: 'invalid-fashion-engulf-experience' };
  }

  // Engulfing consumes the physical clothing item. A new style is activated
  // once in the collection; engulfing another copy still grants EXP but does
  // not create a duplicate entry.
  const previousUnlockedIds = unlockedFashionTemplateIds(account, itemTemplates);
  const unlocked = new Set(previousUnlockedIds);
  const seenIdsBeforeUnlock = seenFashionTemplateIds(account, itemTemplates, previousUnlockedIds);
  const collectionUnlocked = isFashionPiece && !unlocked.has(templateId);
  if (collectionUnlocked) unlocked.add(templateId);

  const levelMap = fashionLevelMap(upgradeRows);
  let fashionGrade = Math.max(1, Math.floor(Number(gameState.fashionGrade) || 1));
  let fashionGp = Math.max(0, Math.floor(Number(gameState.fashionGp) || 0));
  // A maxed fashion grade used to reject the whole engulf, so a NEW style
  // could never be activated (the collection unlock only happens inside
  // engulf). A new piece still unlocks its style when maxed; it just
  // grants no EXP. An already-unlocked piece is consumed for no EXP, so
  // duplicate pieces can be cleared instead of erroring at max level.
  // Materials stay rejected at max level: Fashion Cores are spent on
  // identification refreshes, so engulfing them for no EXP would waste them.
  const fashionMaxed = !levelMap.has(fashionGrade + 1);
  if (fashionMaxed && isFashionMaterial) {
    return { ok: false, reason: 'fashion-level-maxed' };
  }
  if (fashionMaxed) experience = 0;

  item.count = Math.floor(Number(item.count) || 0) - count;
  if (item.count <= 0) inventory.splice(itemIndex, 1);
  const applied = applyFashionExperience(fashionGrade, fashionGp, experience, levelMap);
  fashionGrade = applied.fashionGrade;
  fashionGp = applied.fashionGp;

  // Auto-equip a newly unlocked style in its appearance slot, like the
  // official game: activating a fashion puts it on the character, so the
  // unlock is visible immediately instead of silently joining the book.
  // Duplicates and materials do not change the outfit. The other slots
  // are preserved from the previous appearance.
  let fashionAppearance = null;
  if (collectionUnlocked) {
    const slotField = Object.entries(FASHION_SLOT_FIELDS)
      .find(([, slotSonType]) => slotSonType === sonType)?.[0];
    if (slotField) {
      const previousAppearance = gameState.fashionAppearance
        && typeof gameState.fashionAppearance === 'object' ? gameState.fashionAppearance : {};
      fashionAppearance = { ...previousAppearance, [slotField]: templateId };
    }
  }

  account.gameState = {
    ...gameState,
    inventory,
    unlockedFashionIds: [...unlocked].sort((left, right) => left - right),
    ...(collectionUnlocked ? { fashionBookSeenIds: seenIdsBeforeUnlock } : {}),
    ...(fashionAppearance ? { fashionAppearance } : {}),
    fashionGrade,
    fashionGp,
  };
  return {
    ok: true,
    inventory,
    bagType,
    bagPos,
    templateId,
    consumed: count,
    collectionUnlocked,
    newlyUnlockedTemplateIds: collectionUnlocked ? [templateId] : [],
    unlockedFashionIds: [...unlocked].sort((left, right) => left - right),
    fashionAppearance,
    experienceAdded: experience,
    fashionGrade,
    fashionGp,
  };
}

// Engulf EVERY fashion piece the player owns but has not unlocked, in one
// action: every piece in the bag plus every unclaimed fashion attachment in
// the mailbox. The bag cannot hold all mailed fashions at once (470 slots
// max), so the mailbox is consumed directly and bag capacity never blocks
// it. Only fashion pieces (MasterType 1, SonType 109-112) are touched:
// Fashion Cores, other materials, currencies and non-fashion mail
// attachments are left alone, and mails are never deleted — a consumed
// attachment is simply marked claimed. Idempotent: a second run finds
// nothing left to engulf and returns engulfedCount 0.
function tryEngulfAllFashions(account, itemTemplates, upgradeRows, configValues, skillTemplates) {
  const gameState = account && account.gameState || {};
  const inventory = Array.isArray(gameState.inventory)
    ? gameState.inventory.map((entry) => ({ ...entry })) : [];
  const mailbox = Array.isArray(gameState.mailbox)
    ? gameState.mailbox.map((mail) => ({
      ...mail,
      attachments: Array.isArray(mail.attachments)
        ? mail.attachments.map((attachment) => ({ ...attachment })) : [],
    })) : [];
  const levelMap = fashionLevelMap(upgradeRows);
  let fashionGrade = Math.max(1, Math.floor(Number(gameState.fashionGrade) || 1));
  let fashionGp = Math.max(0, Math.floor(Number(gameState.fashionGp) || 0));
  const fashionMaxed = !levelMap.has(fashionGrade + 1);
  const unlocked = new Set(unlockedFashionTemplateIds(account, itemTemplates));
  const newlyUnlockedTemplateIds = [];
  let engulfedCount = 0;
  let experienceAdded = 0;
  const unlockPiece = (template, item) => {
    const templateId = Number(template.TemplateId);
    if (!unlocked.has(templateId)) {
      unlocked.add(templateId);
      newlyUnlockedTemplateIds.push(templateId);
    }
    if (!fashionMaxed) {
      experienceAdded += fashionPieceEngulfExperience(template, item, configValues, skillTemplates);
    }
    engulfedCount += 1;
  };
  // 1) Bag pieces. One physical item per inventory entry: a stack of the
  // same style engulfs once per piece, like the single engulf, and all
  // copies are consumed.
  for (const item of inventory) {
    if (!item || Math.floor(Number(item.count) || 0) <= 0) continue;
    const template = itemTemplates.get(Number(item.templateId));
    if (!template || Number(template.MasterType) !== 1) continue;
    if (!FASHION_SON_TYPES.has(Number(template.SonType))) continue;
    const copies = Math.floor(Number(item.count) || 0);
    for (let copy = 0; copy < copies; copy += 1) unlockPiece(template, item);
    item.count = 0;
  }
  const newInventory = inventory.filter((item) => Math.floor(Number(item.count) || 0) > 0);
  // 2) Unclaimed fashion attachments in local-delivery mails (mailType 2,
  // sendId 0). Each consumed attachment is marked claimed; the mail stays
  // in place, and non-fashion attachments are left unclaimed.
  for (const mail of mailbox) {
    if (!mail || Number(mail.mailType) !== 2 || Number(mail.sendId) !== 0) continue;
    if (!Array.isArray(mail.attachments)) continue;
    for (const attachment of mail.attachments) {
      if (!attachment || attachment.claimed) continue;
      const template = itemTemplates.get(Number(attachment.templateId));
      if (!template || Number(template.MasterType) !== 1) continue;
      if (!FASHION_SON_TYPES.has(Number(template.SonType))) continue;
      const copies = Math.max(1, Math.floor(Number(attachment.count) || 1));
      for (let copy = 0; copy < copies; copy += 1) unlockPiece(template, null);
      attachment.claimed = true;
    }
  }
  // Grade/EXP walk once, with the total EXP.
  const applied = applyFashionExperience(fashionGrade, fashionGp, experienceAdded, levelMap);
  fashionGrade = applied.fashionGrade;
  fashionGp = applied.fashionGp;
  // Auto-equip one newly unlocked style per slot that is currently
  // empty/unset, so the character visibly changes; never override a slot
  // the player already has equipped or selected.
  const previousAppearance = gameState.fashionAppearance
    && typeof gameState.fashionAppearance === 'object' ? gameState.fashionAppearance : {};
  const fashionAppearance = { ...previousAppearance };
  const newlySorted = [...newlyUnlockedTemplateIds].sort((a, b) => a - b);
  for (const [field, sonType] of Object.entries(FASHION_SLOT_FIELDS)) {
    if (activeFashionTemplateId(account, itemTemplates, sonType) !== 0) continue;
    const firstForSlot = newlySorted.find((templateId) => {
      const template = itemTemplates.get(templateId);
      return template && Number(template.SonType) === sonType;
    });
    if (firstForSlot) fashionAppearance[field] = firstForSlot;
  }
  const appearanceChanged = Object.keys(fashionAppearance)
    .some((field) => fashionAppearance[field] !== previousAppearance[field]);
  account.gameState = {
    ...gameState,
    inventory: newInventory,
    mailbox,
    unlockedFashionIds: [...unlocked].sort((a, b) => a - b),
    ...(appearanceChanged ? { fashionAppearance } : {}),
    fashionGrade,
    fashionGp,
  };
  return {
    ok: true,
    engulfedCount,
    newlyUnlockedTemplateIds: newlySorted,
    experienceAdded,
    fashionGrade,
    fashionGp,
    inventory: newInventory,
    unlockedFashionIds: [...unlocked].sort((a, b) => a - b),
    fashionAppearance: appearanceChanged ? fashionAppearance : null,
  };
}

const FASHION_COMBAT_STAT_FIELDS = Object.freeze([
  'Attack', 'MagicAttack', 'Defence', 'MagicDefence', 'Live', 'Power', 'Agility',
  'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat', 'Strength',
  'Tenacity', 'DefensePenetration', 'CriticalResistance', 'ParryResistance',
  'ParryPenetration', 'ReduceResi', 'FireResi', 'WaterResi', 'WindResi',
  'ElectResi', 'DarkResi', 'LightResi',
]);

function fashionEngulfEffects(account, upgradeRows, skillPropertyRows, skillBufferRows) {
  const state = account && account.gameState || {};
  const grade = Math.max(1, Math.floor(Number(state.fashionGrade) || 1));
  const level = (Array.isArray(upgradeRows) ? upgradeRows : []).find((row) => (
    Number(row && row.Types) === 113 && Number(row && row.Grades) === grade
  ));
  const templateIds = String(level && level.TemplateName || '').split(',')
    .map((value) => Math.floor(Number(value)))
    .filter((value) => Number.isInteger(value) && value > 0);
  const properties = new Map((Array.isArray(skillPropertyRows) ? skillPropertyRows : [])
    .map((row) => [Number(row && row.TemplateId), row]));
  const buffers = new Map((Array.isArray(skillBufferRows) ? skillBufferRows : [])
    .map((row) => [Number(row && row.Id), row]));
  const percentStats = {};
  const flatStats = {};

  for (const templateId of templateIds) {
    const property = properties.get(templateId);
    if (!property) continue;
    const target = Number(property.AddType) === 0 ? percentStats
      : Number(property.AddType) === 1 ? flatStats : null;
    if (!target) continue;
    for (const field of FASHION_COMBAT_STAT_FIELDS) {
      const value = Number(property[field]);
      if (Number.isFinite(value) && value !== 0) target[field] = value;
    }
  }

  // Initial rage comes only from buffers of AttackType 23 ("Initial
  // Rage"). The grade's template list also carries flat-stat properties
  // (40802xxx) that are not buffers at all, and a buffer of another
  // AttackType must never be mistaken for initial rage. The highest
  // value across the grade's templates wins — today the fashion grants
  // exactly one Initial Rage buffer per grade (grade 200: 40801200,
  // +110). Any other source that grants initial rage feeds the same
  // max where the battle payload is built.
  const initialRage = templateIds.reduce((value, templateId) => {
    const buffer = buffers.get(templateId);
    if (!buffer || Number(buffer.AttackType) !== 23) return value;
    return Math.max(value, Math.max(0, Math.floor(Number(buffer.AttackValue) || 0)));
  }, 0);

  return { grade, initialRage, percentStats, flatStats };
}

const FASHION_SLOT_FIELDS = Object.freeze({
  wingAvata: 109,
  hatAvata: 110,
  armAvata: 111,
  clothAvata: 112,
});

function equippedFashionTemplateId(account, itemTemplates, sonType) {
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const equipped = inventory.find((entry) => Number(entry && entry.bagType) === 4
    && Number(entry && entry.objectId) === Number(account && account.userId)
    && Number(entry && entry.count) > 0
    && Number((itemTemplates.get(Number(entry.templateId)) || {}).SonType) === sonType);
  return Number(equipped && equipped.templateId) || 0;
}

function activeFashionTemplateId(account, itemTemplates, sonType) {
  const fields = Object.entries(FASHION_SLOT_FIELDS);
  const field = fields.find(([, slotSonType]) => slotSonType === Number(sonType))?.[0];
  const appearance = account && account.gameState && account.gameState.fashionAppearance;
  if (appearance && Object.prototype.hasOwnProperty.call(appearance, field)) {
    const selected = Math.max(0, Math.floor(Number(appearance[field]) || 0));
    if (selected === 0 || ownedFashionTemplateIds(account, itemTemplates).includes(selected)) return selected;
    return 0;
  }
  return equippedFashionTemplateId(account, itemTemplates, sonType);
}

function fashionInfoPayload(account, itemTemplates) {
  const gameState = account && account.gameState || {};
  const visibility = gameState.fashionVisibility && typeof gameState.fashionVisibility === 'object'
    ? gameState.fashionVisibility : {};
  const hidden = Boolean(gameState.hideFashion);
  return {
    gp: Math.max(0, Math.floor(Number(gameState.fashionGp) || 0)),
    grades: Math.max(1, Math.floor(Number(gameState.fashionGrade) || 1)),
    wingAvata: activeFashionTemplateId(account, itemTemplates, 109),
    hatAvata: activeFashionTemplateId(account, itemTemplates, 110),
    armAvata: activeFashionTemplateId(account, itemTemplates, 111),
    clothAvata: activeFashionTemplateId(account, itemTemplates, 112),
    isHidenWingAvata: hidden || Boolean(visibility.wing),
    isHidenHatAvat: hidden || Boolean(visibility.hat),
    isHidenArmAvata: hidden || Boolean(visibility.arm),
    isHidenClothAvata: hidden || Boolean(visibility.cloth),
    dragonWingAvata: 0,
    dragonHatAvata: 0,
    dragonArmAvata: 0,
    dragonClothAvata: 0,
    isHidendDragonWingAvata: false,
    isHidenDragonHatAvat: false,
    isHidenDragonArmAvata: false,
    isHidenDragonClothAvata: false,
    defaultFashion: 0,
    status: [
      hidden || Boolean(visibility.hat) ? '0' : '1',
      hidden || Boolean(visibility.cloth) ? '0' : '1',
      hidden || Boolean(visibility.arm) ? '0' : '1',
      hidden || Boolean(visibility.wing) ? '0' : '1',
    ].join(','),
    flag: 0,
  };
}

function fashionAppraisalEntries(account, itemTemplates, skillTemplates) {
  const state = account && account.gameState || {};
  const appraisals = state.fashionAppraisals && typeof state.fashionAppraisals === 'object'
    && !Array.isArray(state.fashionAppraisals) ? state.fashionAppraisals : {};
  const unlocked = new Set(unlockedFashionTemplateIds(account, itemTemplates));
  const result = new Map();
  for (const [rawTemplateId, rawSkillId] of Object.entries(appraisals)) {
    const templateId = Math.floor(Number(rawTemplateId));
    const skillId = Math.floor(Number(rawSkillId));
    if (!unlocked.has(templateId) || !Number.isInteger(skillId) || skillId <= 0) continue;
    const item = itemTemplates && itemTemplates.get(templateId);
    const skill = skillTemplates instanceof Map ? skillTemplates.get(skillId) : null;
    if (!item || !skill || Number(skill.MasterType) !== 10 * Number(item.SonType)
      || Number(skill.SonType) !== Number(item.Property2)
      || Number(skill.Grades) < 1 || Number(skill.Grades) > 5) continue;
    result.set(templateId, skillId);
  }
  return result;
}

function fashionAppraisalSkillIds(account, itemTemplates, skillTemplates) {
  return [...fashionAppraisalEntries(account, itemTemplates, skillTemplates).values()];
}

function tryIdentifyFashion(account, templateId, itemTemplates, skillTemplates, skillPropertyRows, random = Math.random) {
  const id = Math.floor(Number(templateId));
  if (!Number.isInteger(id) || id <= 0) return { ok: false, reason: 'invalid-fashion-template' };
  const item = itemTemplates instanceof Map ? itemTemplates.get(id) : null;
  if (!item || Number(item.MasterType) !== 1 || !FASHION_SON_TYPES.has(Number(item.SonType))) {
    return { ok: false, reason: 'invalid-fashion-template', templateId: id };
  }
  // Identification applies to a style the player owns: either activated in
  // the collection or carried as a physical piece in the bag. Requiring an
  // engulf first forced an extra step for a piece the player already holds.
  if (!ownedFashionTemplateIds(account, itemTemplates).includes(id)) {
    return { ok: false, reason: 'fashion-not-unlocked', templateId: id };
  }
  const characterGrade = Math.max(1, Math.floor(Number(account && account.grade) || 1));
  if (characterGrade < 27) {
    return { ok: false, reason: 'fashion-appraisal-level-too-low', requiredGrade: 27, templateId: id };
  }

  const propertyGrade = Math.floor(Number(item.Property2));
  const costCount = 6 - propertyGrade;
  if (!Number.isInteger(propertyGrade) || propertyGrade < 1 || propertyGrade > 4
    || !Number.isSafeInteger(costCount) || costCount < 1) {
    return { ok: false, reason: 'fashion-appraisal-data-unavailable', templateId: id };
  }

  const previousAppraisals = fashionAppraisalEntries(account, itemTemplates, skillTemplates);
  const currentSkillId = previousAppraisals.get(id) || 0;
  const currentSkill = currentSkillId && skillTemplates instanceof Map
    ? skillTemplates.get(currentSkillId) : null;
  if (currentSkill && Number(currentSkill.Grades) >= 5) {
    return { ok: false, reason: 'fashion-appraisal-maxed', templateId: id };
  }
  const nextGrade = currentSkill ? Number(currentSkill.Grades) + 1 : 1;
  const nextSkill = skillTemplates instanceof Map
    ? [...skillTemplates.values()].find((skill) => Number(skill.MasterType) === 10 * Number(item.SonType)
      && Number(skill.SonType) === propertyGrade && Number(skill.Grades) === nextGrade)
    : null;
  const propertyRows = Array.isArray(skillPropertyRows) ? skillPropertyRows : [];
  if (!nextSkill || !propertyRows.some((row) => Number(row.TemplateId) === Number(nextSkill.TemplateId))) {
    return { ok: false, reason: 'fashion-appraisal-data-unavailable', templateId: id };
  }

  const gameState = account && account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory.map((entry) => ({ ...entry })) : [];
  let goldCost = 0;
  let soulCost = 0;
  if (currentSkill) {
    soulCost = costCount;
    const availableSouls = inventory.reduce((total, entry) => total
      + (Number(entry.templateId) === 208020 && Number(entry.bagType ?? 1) === 1
        ? Math.max(0, Math.floor(Number(entry.count) || 0)) : 0), 0);
    if (availableSouls < soulCost) {
      return { ok: false, reason: 'insufficient-fashion-soul', templateId: id, required: soulCost };
    }
  } else {
    // The bundled FashionSwitchItem prompt computes this directly from
    // Property2 (2e5 * (6 - Property2)); Property1 is not used by that action.
    goldCost = 200000 * costCount;
    const gold = Math.max(0, Math.floor(Number(gameState.gold) || 0));
    if (!Number.isSafeInteger(goldCost) || gold < goldCost) {
      return { ok: false, reason: 'insufficient-gold', templateId: id, required: goldCost };
    }
  }

  if (soulCost > 0) {
    let remaining = soulCost;
    for (const entry of inventory) {
      if (remaining <= 0) break;
      if (Number(entry.templateId) !== 208020 || Number(entry.bagType ?? 1) !== 1) continue;
      const consumed = Math.min(remaining, Math.max(0, Math.floor(Number(entry.count) || 0)));
      entry.count = Math.max(0, Math.floor(Number(entry.count) || 0) - consumed);
      remaining -= consumed;
    }
    for (let index = inventory.length - 1; index >= 0; index -= 1) {
      if (Number(inventory[index].count) <= 0) inventory.splice(index, 1);
    }
  }

  const rates = [0, 20, 30, 40, 50, 60];
  const successRate = Math.max(0, Math.min(100, Number(rates[Number(item.TransformId)]) || 0));
  const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  const succeeded = roll * 100 < successRate;
  const appraisals = Object.fromEntries(previousAppraisals);
  if (succeeded) appraisals[id] = Number(nextSkill.TemplateId);
  account.gameState = {
    ...gameState,
    ...(goldCost > 0 ? { gold: Math.max(0, Math.floor(Number(gameState.gold) || 0) - goldCost) } : {}),
    ...(soulCost > 0 ? { inventory } : {}),
    fashionAppraisals: appraisals,
  };
  return {
    ok: true,
    changed: true,
    succeeded,
    templateId: id,
    appraisalSkill: appraisals[id] || 0,
    previousSkillId: currentSkillId,
    nextSkillId: succeeded ? Number(nextSkill.TemplateId) : currentSkillId,
    nextSkillName: nextSkill.TemplateName_en || nextSkill.TemplateName || '',
    successRate,
    goldCost,
    soulCost,
    inventory,
  };
}

function allFashionTemplateIds(itemTemplates) {
  if (!itemTemplates || typeof itemTemplates.values !== 'function') return [];
  const ids = [];
  for (const template of itemTemplates.values()) {
    if (template && Number(template.MasterType) === 1
      && FASHION_SON_TYPES.has(Number(template.SonType))) {
      ids.push(Number(template.TemplateId));
    }
  }
  return [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))]
    .sort((a, b) => a - b);
}

function fashionBookPayload(account, itemTemplates, skillTemplates) {
  // The collection is a full catalog: every fashion in the game, so the
  // player can SEE the styles he does not own yet. But the two lists
  // play different roles client-side, and mixing them up is what made
  // every bag style look activated:
  // - `info` drives bookList (tempId -> isSwitch). The client treats a
  //   style as owned/active when its id is a key in bookList, and the
  //   bag stamps such a style "Ativado". So `info` must list ONLY the
  //   styles the player actually unlocked by engulfing them. A physical
  //   piece sitting in the bag is NOT unlocked: engulfing consumes the
  //   piece, so a fashion item in the bag is by definition not yet
  //   activated, and putting it in `info` made the client stamp every
  //   bag fashion "Ativado" the moment the book synced after one engulf.
  // - `fashionIds` is the display list. An id here that is NOT in
  //   bookList is rendered by the client in black and white (the
  //   not-owned group), which is how an unactivated style should look.
  //   (It is only dropped when bookList is null AND Property3 == 1;
  //   every fashion template has Property3 == 0, so none are dropped.)
  // So: unlocked styles go in `info` AND first in `fashionIds`; the
  // styles he does not own yet (including physical pieces in the bag)
  // go only in `fashionIds`, after the unlocked ones.
  // Equipping still requires owning the piece (validateFashionAppearance),
  // so this only changes what the collection reports as activated.
  const ownedIds = ownedFashionTemplateIds(account, itemTemplates);
  const ownedSet = new Set(ownedIds);
  const allIds = allFashionTemplateIds(itemTemplates);
  const unlockedIds = unlockedFashionTemplateIds(account, itemTemplates);
  const seenIds = new Set(seenFashionTemplateIds(account, itemTemplates, unlockedIds));
  const appraisals = fashionAppraisalEntries(account, itemTemplates, skillTemplates);
  return {
    templateId: 0,
    info: unlockedIds.map((tempId) => ({
      tempId,
      isSwitch: seenIds.has(tempId),
      appraisalSkill: appraisals.get(tempId) || 0,
    })),
    fashionIds: [
      ...ownedIds,
      ...allIds.filter((tempId) => !ownedSet.has(tempId)),
    ],
  };
}

function validateFashionAppearance(account, request, itemTemplates) {
  const owned = new Set(ownedFashionTemplateIds(account, itemTemplates));
  const appearance = {};
  for (const [field, sonType] of Object.entries(FASHION_SLOT_FIELDS)) {
    const templateId = Math.max(0, Math.floor(Number(request && request[field]) || 0));
    if (templateId === 0) {
      appearance[field] = 0;
      continue;
    }
    const template = itemTemplates && itemTemplates.get(templateId);
    if (!owned.has(templateId) || !template || Number(template.MasterType) !== 1
      || Number(template.SonType) !== sonType) {
      return { ok: false, reason: 'fashion-not-owned', field, templateId };
    }
    const requiredGrade = Math.max(0, Math.floor(Number(template.NeedGrades) || 0));
    if ((Number(account && account.grade) || 1) < requiredGrade) {
      return { ok: false, reason: 'character-level-too-low', field, templateId, requiredGrade };
    }
    appearance[field] = templateId;
  }
  return { ok: true, appearance };
}

function ownedAvatarFrameIds(account, itemTemplates) {
  const stored = account && account.gameState && account.gameState.ownedAvatarFrames;
  if (!Array.isArray(stored)) return [];
  return [...new Set(stored.map(Number).filter((frameId) => {
    const template = itemTemplates && itemTemplates.get(frameId);
    return Number.isInteger(frameId) && frameId > 0
      && template && Number(template.MasterType) === 2
      && Number(template.SonType) === AVATAR_FRAME_SON_TYPE;
  }))].sort((a, b) => a - b);
}

function avatarFrameListPayload(account, itemTemplates, op = 0) {
  const owned = ownedAvatarFrameIds(account, itemTemplates);
  const equipped = Math.max(0, Math.floor(Number(account && account.gameState
    && account.gameState.currentAvatarFrameId) || 0));
  return {
    op: Number(op) || 0,
    frames: owned.map((frameId) => ({ frameId, isUse: frameId === equipped ? 1 : 0 })),
  };
}

function activateAvatarFrameItem(inventory, request, template, ownedFrameIds = []) {
  const items = Array.isArray(inventory) ? inventory.map((item) => ({ ...item })) : [];
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const pos = Number(request && request.pos);
  const requestedCount = Math.floor(Number(request && request.count) || 1);
  if (bagType !== 1) return { ok: false, reason: 'unsupported-bag-type' };
  if (!Number.isInteger(pos) || pos < 0 || requestedCount !== 1) {
    return { ok: false, reason: 'invalid-use-request' };
  }
  const index = items.findIndex((entry) => Number(entry.pos) === pos
    && Number(entry.bagType ?? 1) === 1
    && Number(entry.templateId) === Number(template && template.TemplateId));
  if (index < 0) return { ok: false, reason: 'item-not-found' };
  if (Number(items[index].count) < 1) return { ok: false, reason: 'insufficient-count' };

  const frameId = Number(template && template.TemplateId) || 0;
  if (frameId <= 0) return { ok: false, reason: 'invalid-avatar-frame' };
  if ((Array.isArray(ownedFrameIds) ? ownedFrameIds : []).map(Number).includes(frameId)) {
    return { ok: false, reason: 'avatar-frame-already-owned' };
  }

  items[index].count = Math.max(0, Math.floor(Number(items[index].count) || 0) - 1);
  if (!items[index].count) items.splice(index, 1);
  return {
    ok: true,
    changed: true,
    inventory: items,
    frameId,
    ownedAvatarFrames: [...new Set([...(Array.isArray(ownedFrameIds) ? ownedFrameIds : []).map(Number), frameId])],
    consumed: 1,
    resource: 'avatar-frame',
  };
}

function ownedAvatarIds(account, avatarRows) {
  const stored = account && account.gameState && account.gameState.ownedAvatars;
  if (!Array.isArray(stored)) return [];
  const known = new Set((Array.isArray(avatarRows) ? avatarRows : [])
    .map((row) => Math.floor(Number(row && row.Id)))
    .filter((id) => Number.isInteger(id) && id > 0));
  return [...new Set(stored.map((value) => Math.floor(Number(value)))
    .filter((id) => Number.isInteger(id) && id > 0 && known.has(id)))]
    .sort((left, right) => left - right);
}

function activateAvatarItem(account, request, template, avatarRows) {
  const gameState = account && account.gameState || {};
  const inventory = Array.isArray(gameState.inventory) ? gameState.inventory.map((entry) => ({ ...entry })) : [];
  const bagType = request && request.bagType !== undefined && request.bagType !== null
    ? Number(request.bagType) : 1;
  const pos = Math.floor(Number(request && request.pos));
  const count = Math.floor(Number(request && request.count) || 1);
  if (bagType !== 1) return { ok: false, reason: 'unsupported-bag-type' };
  if (!Number.isInteger(pos) || pos < 0 || count !== 1) {
    return { ok: false, reason: 'invalid-use-request' };
  }

  const itemId = Math.floor(Number(template && template.TemplateId));
  if (Number(template && template.MasterType) !== 2
    || Number(template && template.SonType) !== AVATAR_ITEM_SON_TYPE
    || itemId <= 0) return { ok: false, reason: 'invalid-avatar-item' };
  const itemIndex = inventory.findIndex((entry) => Number(entry.pos) === pos
    && Number(entry.bagType ?? 1) === 1 && Number(entry.templateId) === itemId);
  if (itemIndex < 0) return { ok: false, reason: 'item-not-found' };
  if (Math.floor(Number(inventory[itemIndex].count) || 0) < 1) {
    return { ok: false, reason: 'insufficient-count' };
  }

  const avatarId = Math.floor(Number(template.Property1));
  const avatar = (Array.isArray(avatarRows) ? avatarRows : []).find((row) => (
    Math.floor(Number(row && row.Id)) === avatarId
      && Math.floor(Number(row && row.NeedItemId)) === itemId
  ));
  if (!avatar || avatarId <= 0) return { ok: false, reason: 'avatar-definition-missing' };
  const owned = ownedAvatarIds(account, avatarRows);
  if (owned.includes(avatarId)) return { ok: false, reason: 'avatar-already-owned' };

  inventory[itemIndex].count = Math.floor(Number(inventory[itemIndex].count) || 0) - 1;
  if (inventory[itemIndex].count <= 0) inventory.splice(itemIndex, 1);
  const ownedAvatars = [...owned, avatarId].sort((left, right) => left - right);
  account.gameState = { ...gameState, inventory, ownedAvatars };
  return {
    ok: true,
    changed: true,
    inventory,
    avatarId,
    ownedAvatars,
    consumed: 1,
    resource: 'avatar',
    gradeBefore: Number(account.grade) || 1,
    gradeAfter: Number(account.grade) || 1,
  };
}

module.exports = {
  FASHION_SON_TYPES,
  FASHION_OWNED_BAG_TYPES,
  AVATAR_FRAME_SON_TYPE,
  AVATAR_ITEM_SON_TYPE,
  unlockedFashionTemplateIds,
  seenFashionTemplateIds,
  markFashionBookSeen,
  ownedFashionTemplateIds,
  validateFashionAppearanceOwnership,
  tryEngulfFashionItem,
  tryEngulfAllFashions,
  FASHION_COMBAT_STAT_FIELDS,
  fashionEngulfEffects,
  equippedFashionTemplateId,
  activeFashionTemplateId,
  fashionInfoPayload,
  fashionBookPayload,
  fashionAppraisalEntries,
  fashionAppraisalSkillIds,
  tryIdentifyFashion,
  validateFashionAppearance,
  ownedAvatarFrameIds,
  avatarFrameListPayload,
  activateAvatarFrameItem,
  ownedAvatarIds,
  activateAvatarItem,
};
