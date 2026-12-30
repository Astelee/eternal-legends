'use strict';

// Admin (fashion identification) operations.
//
// The admin grants API delivers new fashion pieces through the mail, and
// a mailed piece arrives as a physical item — not unlocked and without an
// appraisal skill — so it cannot identify a style the player already
// wears. The in-game Identify flow (tryIdentifyFashion,
// server/cosmetics.js, packet 8781) can only run from an authenticated
// game session, and its success rate is 20% for most styles
// (rates[TransformId], TransformId 1), so bringing four styles to grade
// 5 would take roughly a hundred attempts with random failures. These
// helpers are the server-side counterpart: they use the fashion system's
// own data (t_s_itemtemplate, t_s_skilltemplate,
// t_s_skillpropertytemplate) and write the equipped styles' appraisal
// skills directly — every equipped style at grade 5, exactly like an
// identification that succeeded on every attempt. The HTTP route in
// index.js owns authentication, persistence (saveAccount) and pushing the
// snapshot to a live session.
//
// Target: the four EQUIPPED fashion styles of Dex — wing, hat, weapon
// and clothing, read live from gameState.fashionAppearance (fields
// wingAvata, hatAvata, armAvata, clothAvata), with the physical-piece
// fallback (bagType 4) when a field is 0 or absent. Identification is
// grade 5 of the appraisal skill for the style's slot and Property2:
// MasterType = 10 x SonType (1090 wing / 1100 hat / 1110 weapon /
// 1120 clothing), SonType = Property2 (1-4), Grades = 5. The skill is
// stored in gameState.fashionAppraisals[templateId] = skillId and enters
// the power calculation through heroPassiveStatBonuses, so identifying
// at grade 5 raises power — modestly (at most +100 in one attribute per
// style, in practice +20-40).
//
// Scope, deliberately: ONLY the four equipped styles. Appraisal bonuses
// apply to every appraised style in the collection, not just the
// equipped ones, but identifying all 1,153 unlocked styles is a
// different, much larger request. An empty slot (0 and no physical
// piece) is skipped and reported as empty — no style is invented.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { itemTemplates, skillTemplates, skillPropertyRows }

const {
  equippedFashionTemplateId,
  fashionAppraisalEntries,
  ownedFashionTemplateIds,
  unlockedFashionTemplateIds,
} = require('./cosmetics');

const FASHION_MAX_APPRAISAL_GRADE = 5;
const FASHION_APPRAISAL_MIN_GRADE = 27;

// The four equipped fashion slots, in panel order.
const FASHION_SLOTS = Object.freeze([
  { field: 'wingAvata', sonType: 109, name: 'Asa' },
  { field: 'hatAvata', sonType: 110, name: 'Chapéu' },
  { field: 'armAvata', sonType: 111, name: 'Arma' },
  { field: 'clothAvata', sonType: 112, name: 'Roupa' },
]);

function integer(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function positive(value, fallback = 0) {
  return Math.max(0, integer(value, fallback));
}

function asMap(source) {
  if (source instanceof Map) return source;
  if (!Array.isArray(source)) return new Map();
  return new Map(source.map((row) => [integer(row && row.TemplateId), row])
    .filter(([id]) => id > 0));
}

function itemTemplates(options = {}) {
  return asMap(options.itemTemplates || options.itemTemplateRows);
}

function skillTemplates(options = {}) {
  return asMap(options.skillTemplates || options.skillTemplateRows);
}

function skillPropertyRows(options = {}) {
  if (Array.isArray(options.skillPropertyRows)) return options.skillPropertyRows;
  if (options.skillPropertyRows instanceof Map) {
    return [...options.skillPropertyRows.values()].flat();
  }
  return [];
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_pt || template.TemplateName_en || template.TemplateName || '');
}

function skillName(skill) {
  if (!skill) return '';
  return String(skill.TemplateName_pt || skill.TemplateName_en || skill.TemplateName || '');
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

// The equipped template for a slot: the appearance field when it holds a
// style, otherwise the physical piece in the equipment bag (same fallback
// the game itself uses). 0 means the slot is empty.
function equippedTemplateIdFor(account, slot, options = {}) {
  const appearance = account && account.gameState && account.gameState.fashionAppearance;
  if (appearance && typeof appearance === 'object') {
    const selected = Math.max(0, Math.floor(Number(appearance[slot.field]) || 0));
    if (selected > 0) return selected;
  }
  return equippedFashionTemplateId(account, itemTemplates(options), slot.sonType);
}

// The grade-5 appraisal skill for a fashion template: MasterType =
// 10 x SonType, SonType = Property2, Grades = 5, with a property line
// (the same existence check tryIdentifyFashion applies to the next
// skill). Null when the data does not describe one.
function gradeFiveSkillFor(template, options = {}) {
  if (!template) return null;
  const propertyGrade = Math.floor(Number(template.Property2));
  if (!Number.isInteger(propertyGrade) || propertyGrade < 1 || propertyGrade > 4) return null;
  const masterType = 10 * Math.floor(Number(template.SonType));
  const skill = [...skillTemplates(options).values()].find((row) => (
    Number(row.MasterType) === masterType
    && Number(row.SonType) === propertyGrade
    && Number(row.Grades) === FASHION_MAX_APPRAISAL_GRADE
  )) || null;
  if (!skill) return null;
  const hasProperty = skillPropertyRows(options)
    .some((row) => Number(row.TemplateId) === Number(skill.TemplateId));
  return hasProperty ? skill : null;
}

// The single nonzero stat on a skill's property line, e.g.
// { stat: 'Physique', value: 100 } for "Resistência +100".
function skillBonus(skill, options = {}) {
  if (!skill) return null;
  const row = skillPropertyRows(options)
    .find((entry) => Number(entry.TemplateId) === Number(skill.TemplateId));
  if (!row) return null;
  for (const [key, value] of Object.entries(row)) {
    if (key === 'TemplateId' || key === 'AddType') continue;
    if (Number(value) !== 0) return { stat: key, value: Number(value) };
  }
  return null;
}

function currentAppraisal(templateId, account, options = {}) {
  const entries = fashionAppraisalEntries(
    account, itemTemplates(options), skillTemplates(options),
  );
  const skillId = entries.get(templateId) || 0;
  const skill = skillId ? skillTemplates(options).get(skillId) || null : null;
  return {
    skillId,
    grade: skill ? positive(skill.Grades) : 0,
    name: skillName(skill),
  };
}

function describeSlot(slot, account, options = {}) {
  const templates = itemTemplates(options);
  const templateId = equippedTemplateIdFor(account, slot, options);
  const template = templateId ? templates.get(templateId) || null : null;
  const current = templateId ? currentAppraisal(templateId, account, options)
    : { skillId: 0, grade: 0, name: '' };
  const wanted = template ? gradeFiveSkillFor(template, options) : null;
  return {
    field: slot.field,
    sonType: slot.sonType,
    slotName: slot.name,
    templateId,
    name: template ? templateName(template) : '',
    equipped: templateId > 0,
    currentSkillId: current.skillId,
    currentGrade: current.grade,
    currentSkillName: current.name,
    wantedSkillId: wanted ? positive(wanted.TemplateId) : 0,
    wantedGrade: FASHION_MAX_APPRAISAL_GRADE,
    wantedSkillName: wanted ? skillName(wanted) : '',
    wantedBonus: wanted ? skillBonus(wanted, options) : null,
    isMaxed: templateId > 0 && Boolean(wanted)
      && current.skillId === positive(wanted.TemplateId),
  };
}

function adminFashionSummary(account, options = {}) {
  const slots = FASHION_SLOTS.map((slot) => describeSlot(slot, account, options));
  return {
    slots,
    equippedCount: slots.filter((slot) => slot.equipped).length,
    maxedCount: slots.filter((slot) => slot.isMaxed).length,
    totalSlots: FASHION_SLOTS.length,
    emptySlots: slots.filter((slot) => !slot.equipped).map((slot) => slot.field),
  };
}

// Validate every equipped style before touching anything, so a failure
// changes nothing. Empty slots are skipped, not failures.
function validateSlots(account, options = {}) {
  const templates = itemTemplates(options);
  const characterGrade = Math.max(1, Math.floor(Number(account && account.grade) || 1));
  if (characterGrade < FASHION_APPRAISAL_MIN_GRADE) {
    return fail('fashion-appraisal-level-too-low', { requiredGrade: FASHION_APPRAISAL_MIN_GRADE });
  }
  const owned = new Set(ownedFashionTemplateIds(account, templates));
  for (const slot of FASHION_SLOTS) {
    const templateId = equippedTemplateIdFor(account, slot, options);
    if (templateId <= 0) continue;
    const template = templates.get(templateId);
    if (!template) return fail('unknown-fashion-template', { templateId, field: slot.field });
    if (integer(template.MasterType) !== 1 || integer(template.SonType) !== slot.sonType) {
      return fail('invalid-fashion-template', { templateId, field: slot.field });
    }
    if (!owned.has(templateId)) {
      return fail('fashion-not-unlocked', { templateId, field: slot.field });
    }
    if (!gradeFiveSkillFor(template, options)) {
      return fail('fashion-appraisal-data-unavailable', { templateId, field: slot.field });
    }
  }
  return { ok: true };
}

// Bring every equipped fashion style to appraisal grade 5. Styles
// already there are reported separately; empty slots are skipped; a
// second call changes nothing. Nothing is consumed (no gold, no Fashion
// Cores) and no other appraisal entry is touched.
function adminMaxIdentifyFashion(account, options = {}) {
  const validated = validateSlots(account, options);
  if (!validated.ok) return validated;
  const state = (account && account.gameState) || {};
  const rawAppraisals = state.fashionAppraisals
    && typeof state.fashionAppraisals === 'object'
    && !Array.isArray(state.fashionAppraisals) ? state.fashionAppraisals : {};
  // Copy the raw map, not the validated view, so appraisal entries for
  // other styles survive byte-for-byte.
  const appraisals = { ...rawAppraisals };
  const maxed = [];
  const alreadyMax = [];
  const empty = [];
  for (const slot of FASHION_SLOTS) {
    const before = describeSlot(slot, account, options);
    if (!before.equipped) {
      empty.push(before);
      continue;
    }
    if (before.isMaxed) {
      alreadyMax.push(before);
      continue;
    }
    appraisals[before.templateId] = before.wantedSkillId;
    const afterAccount = {
      ...account,
      gameState: { ...state, fashionAppraisals: appraisals },
    };
    maxed.push({
      ...describeSlot(slot, afterAccount, options),
      skillIdBefore: before.currentSkillId,
      gradeBefore: before.currentGrade,
    });
  }
  account.gameState = { ...state, fashionAppraisals: appraisals };
  return {
    ok: true,
    maxed,
    alreadyMax,
    empty,
    fashion: adminFashionSummary(account, options).slots,
  };
}

// Summary over the whole unlocked collection: how many styles are
// unlocked, how many have any appraisal, how many are already at grade
// 5, which unlocked styles have no grade-5 skill in the data at all,
// and the four equipped slots (the same describeSlot view).
function adminFashionAllSummary(account, options = {}) {
  const templates = itemTemplates(options);
  const unlocked = unlockedFashionTemplateIds(account, templates);
  const entries = fashionAppraisalEntries(account, templates, skillTemplates(options));
  let gradeFive = 0;
  const missingSkillTemplateIds = [];
  for (const templateId of unlocked) {
    const template = templates.get(templateId);
    const skill = template ? gradeFiveSkillFor(template, options) : null;
    if (!skill) {
      missingSkillTemplateIds.push(templateId);
      continue;
    }
    if (entries.get(templateId) === positive(skill.TemplateId)) gradeFive += 1;
  }
  return {
    totalUnlocked: unlocked.length,
    appraisedCount: entries.size,
    gradeFiveCount: gradeFive,
    missingSkillTemplateIds,
    equipped: FASHION_SLOTS.map((slot) => describeSlot(slot, account, options)),
  };
}

// Bring EVERY unlocked fashion style to appraisal grade 5. Appraisal
// bonuses stack across the whole collection (heroPassiveStatBonuses
// sums every entry in fashionAppraisals), so identifying the full
// collection is worth far more power than the four equipped styles
// alone. A style with no grade-5 skill in the data is skipped and
// reported — it never fails the rest. The four equipped slots are
// returned with before x after, so the result shows exactly which
// styles the character wears. Idempotent; nothing is consumed; no other
// appraisal entry is touched.
function adminMaxIdentifyAllFashion(account, options = {}) {
  const characterGrade = Math.max(1, Math.floor(Number(account && account.grade) || 1));
  if (characterGrade < FASHION_APPRAISAL_MIN_GRADE) {
    return fail('fashion-appraisal-level-too-low', { requiredGrade: FASHION_APPRAISAL_MIN_GRADE });
  }
  const templates = itemTemplates(options);
  const unlocked = unlockedFashionTemplateIds(account, templates);
  const state = (account && account.gameState) || {};
  const rawAppraisals = state.fashionAppraisals
    && typeof state.fashionAppraisals === 'object'
    && !Array.isArray(state.fashionAppraisals) ? state.fashionAppraisals : {};
  const appraisals = { ...rawAppraisals };
  const equippedBefore = FASHION_SLOTS.map((slot) => describeSlot(slot, account, options));
  const entries = fashionAppraisalEntries(account, templates, skillTemplates(options));
  let changed = 0;
  let alreadyMax = 0;
  const skipped = [];
  for (const templateId of unlocked) {
    const template = templates.get(templateId);
    if (!template || integer(template.MasterType) !== 1
      || ![109, 110, 111, 112].includes(integer(template.SonType))) {
      skipped.push({ templateId, reason: 'invalid-fashion-template' });
      continue;
    }
    const wanted = gradeFiveSkillFor(template, options);
    if (!wanted) {
      skipped.push({ templateId, reason: 'fashion-appraisal-data-unavailable' });
      continue;
    }
    if (entries.get(templateId) === positive(wanted.TemplateId)) {
      alreadyMax += 1;
      continue;
    }
    appraisals[templateId] = positive(wanted.TemplateId);
    changed += 1;
  }
  account.gameState = { ...state, fashionAppraisals: appraisals };
  const equipped = equippedBefore.map((before) => {
    const slot = FASHION_SLOTS.find((entry) => entry.field === before.field);
    return {
      ...describeSlot(slot, account, options),
      skillIdBefore: before.currentSkillId,
      gradeBefore: before.currentGrade,
    };
  });
  return {
    ok: true,
    total: unlocked.length,
    changed,
    alreadyMax,
    skipped,
    equipped,
    fashion: adminFashionAllSummary(account, options),
  };
}

module.exports = {
  FASHION_MAX_APPRAISAL_GRADE,
  FASHION_APPRAISAL_MIN_GRADE,
  FASHION_SLOTS,
  adminFashionSummary,
  adminFashionAllSummary,
  adminMaxIdentifyFashion,
  adminMaxIdentifyAllFashion,
  gradeFiveSkillFor,
  equippedTemplateIdFor,
};
