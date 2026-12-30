'use strict';

// Admin (equipment Sacred Forge + Refinement) operations.
//
// The admin grants API delivers new items through the mail, and a mailed
// item is always born without Sacred Forge (mouldGrade) and without
// refinement lines (randomSkill_*) — it cannot touch an equipped item at
// all. The in-game Blacksmith flow (tryMould / tryRefreshRandom /
// tryReplaceRandom, server/blacksmith.js) can only run from an
// authenticated game session, and its refinement roll is uniformly random
// inside the level range, so rolling forty lines to exactly grade 160
// with the right attribute on each is statistically out of reach. These
// helpers are the server-side counterpart: they use the blacksmith
// system's own data (t_s_itemtemplate, t_s_skilltemplate,
// t_s_equip_refresh, t_s_equipgodforge) and write the equipped inventory
// entries directly — Sacred Forge at its cap and every refinement line at
// grade 160 — exactly like a forge that succeeded on every attempt and a
// refinement that rolled the maximum on every line. The HTTP route in
// index.js owns authentication, persistence (saveAccount) and pushing the
// snapshot to a live session.
//
// Target: the ten equipped pieces of Dex's Transcendent Fire Wolf set
// (all +160 strengthening) — eight Lobo Flamejante pieces and the two
// hero artifacts (SonType 117/118). Diego's rule, from the inventory
// print: the five RED (left column) pieces carry Attack, Strength, Crit,
// Block and ARMOR; the five GREEN (right column + bottom row) pieces
// carry Attack, Strength, Crit, Block and MAGIC DEFENCE. Only the third
// line differs between the sides.
//
// Line order follows the Capacete's current layout (the only piece whose
// lines were visible): slot 1 Crit, slot 2 Strength, slot 3 Armor /
// Magic Defence, slot 4 Attack, slot 5 Block. Only the grades change and
// (on the green side) the slot-3 attribute.
//
// Out of scope, deliberately untouched: the Rank 1 Holy Dragon Insignia
// (30100001 — StrengthenMax 0, RandomSkillCount 0, Refresh 0, so the
// blacksmith does not accept it) and the "Nv. 350" five-star item (not in
// any bag of the account — it belongs to another system, probably wings).
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { itemTemplates, skillTemplates }

const EQUIPMENT_BAG_TYPE = 4;
const EQUIPMENT_MAX_MOULD_GRADE = 160;
const REFINEMENT_LINE_COUNT = 5;

// The ten equipped targets, in the order Diego's print shows them:
// five red (left column) then five green (right column + bottom row).
const EQUIPMENT_TARGETS = Object.freeze([
  { templateId: 2019201, side: 'red', name: 'Besta do Lobo Flamejante' },
  { templateId: 2019203, side: 'red', name: 'Capacete do Lobo Flamejante' },
  { templateId: 2019204, side: 'red', name: 'Armadura do Lobo Flamejante' },
  { templateId: 2019206, side: 'red', name: 'Espírito do Lobo Flamejante' },
  { templateId: 1180010, side: 'red', name: 'Confinamento Absoluto' },
  { templateId: 2019217, side: 'green', name: 'Anel do Lobo Flamejante' },
  { templateId: 2019227, side: 'green', name: 'Anel do Lobo Flamejante' },
  { templateId: 2019218, side: 'green', name: 'Marca do Lobo Flamejante' },
  { templateId: 2019228, side: 'green', name: 'Perseverança do Lobo Flamejante' },
  { templateId: 1170010, side: 'green', name: 'Alma do Espírito Sombrio' },
]);

// Refinement line template IDs at grade 160, per family. Normal pieces
// (SonType other than 117/118) use the 3xx lines; hero artifacts
// (SonType 117/118) use the heraldic 5xx lines. Every ID below exists in
// t_s_skilltemplate with Grades 160; the refresh rows cap at RangeUp 160
// for both types, so a grade-160 line is a legal state for the server's
// own isCurrentGradeAllowed check.
const REFINEMENT_LINES = Object.freeze({
  normal: Object.freeze({
    crit: 310160,
    strength: 301160,
    armor: 302160,
    magicDefence: 309160,
    attack: 306160,
    block: 321160,
  }),
  heraldic: Object.freeze({
    crit: 510160,
    strength: 506160,
    armor: 508160,
    magicDefence: 505160,
    attack: 502160,
    block: 511160,
  }),
});

// Slot order of the five lines (see the module header): Crit, Strength,
// Armor/MagicDefence, Attack, Block.
const REFINEMENT_SLOT_KEYS = Object.freeze([
  'crit', 'strength', 'armorOrDefence', 'attack', 'block',
]);

const NORMAL_REFINEMENT_PREFIXES = new Set([
  '301', '302', '303', '304', '305', '306', '307', '308', '309', '310', '311', '321',
]);
const HERALDRY_REFINEMENT_PREFIXES = new Set([
  '501', '502', '503', '504', '505', '506', '507', '508', '509', '510', '511',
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

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

function isHeraldic(template) {
  return [117, 118].includes(integer(template && template.SonType));
}

function lineTemplatesFor(template, side) {
  const family = isHeraldic(template) ? REFINEMENT_LINES.heraldic : REFINEMENT_LINES.normal;
  return REFINEMENT_SLOT_KEYS.map((key) => {
    if (key === 'armorOrDefence') return side === 'green' ? family.magicDefence : family.armor;
    return family[key];
  });
}

function lineNamesFor(template, side, options = {}) {
  const templates = skillTemplates(options);
  return lineTemplatesFor(template, side).map((templateId) => {
    const line = templates.get(templateId);
    return line ? String(line.TemplateName_pt || line.TemplateName_en || '') : '';
  });
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

function equippedEntries(inventory, userId) {
  return (Array.isArray(inventory) ? inventory : [])
    .filter((entry) => integer(entry && entry.bagType, 1) === EQUIPMENT_BAG_TYPE
      && integer(entry && entry.objectId) === userId);
}

function equippedEntryFor(inventory, userId, templateId) {
  return equippedEntries(inventory, userId)
    .find((entry) => integer(entry && entry.templateId) === templateId) || null;
}

function currentLines(entry) {
  return [1, 2, 3, 4, 5].map((index) => positive(entry && entry[`randomSkill_${index}`]));
}

function currentLocks(entry) {
  return [1, 2, 3, 4, 5].map((index) => Boolean(entry && entry[`randomLock_${index}`]));
}

function isMaxedEntry(entry, template, side) {
  if (!entry || !template) return false;
  if (positive(entry.mouldGrade) !== EQUIPMENT_MAX_MOULD_GRADE) return false;
  if (positive(entry.blessValue) !== 0) return false;
  const wanted = lineTemplatesFor(template, side);
  const lines = currentLines(entry);
  if (!wanted.every((templateId, index) => lines[index] === templateId)) return false;
  return currentLocks(entry).every((locked) => !locked);
}

function describeTarget(target, account, options = {}) {
  const templates = itemTemplates(options);
  const template = templates.get(target.templateId) || null;
  const state = (account && account.gameState) || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const userId = integer(account && account.userId, 0);
  const entry = equippedEntryFor(inventory, userId, target.templateId);
  return {
    templateId: target.templateId,
    name: template ? templateName(template) : target.name,
    side: target.side,
    heraldic: template ? isHeraldic(template) : false,
    equipped: Boolean(entry),
    id: entry ? positive(entry.id) : 0,
    pos: entry ? positive(entry.pos) : 0,
    strengthenGrade: entry ? positive(entry.strengthenGrade) : 0,
    mouldGrade: entry ? positive(entry.mouldGrade) : 0,
    mouldGradeMax: EQUIPMENT_MAX_MOULD_GRADE,
    blessValue: entry ? positive(entry.blessValue) : 0,
    lines: entry ? currentLines(entry) : [0, 0, 0, 0, 0],
    lineNames: entry ? lineNamesFor(template, target.side, options) : [],
    wantedLines: template ? lineTemplatesFor(template, target.side) : [],
    wantedLineNames: template ? lineNamesFor(template, target.side, options) : [],
    isMaxed: isMaxedEntry(entry, template, target.side),
  };
}

function adminEquipmentSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const userId = integer(account && account.userId, 0);
  const targets = EQUIPMENT_TARGETS.map((target) => describeTarget(target, account, options));
  const targetIds = new Set(EQUIPMENT_TARGETS.map((target) => target.templateId));
  const untouched = equippedEntries(inventory, userId)
    .filter((entry) => !targetIds.has(integer(entry.templateId)))
    .map((entry) => {
      const template = itemTemplates(options).get(integer(entry.templateId)) || null;
      return {
        templateId: integer(entry.templateId),
        name: templateName(template),
        id: positive(entry.id),
        pos: positive(entry.pos),
        strengthenGrade: positive(entry.strengthenGrade),
        mouldGrade: positive(entry.mouldGrade),
        lines: currentLines(entry),
      };
    });
  return {
    targets,
    missingTargets: targets.filter((target) => !target.equipped)
      .map((target) => target.templateId),
    maxedCount: targets.filter((target) => target.isMaxed).length,
    totalTargets: targets.length,
    untouchedEquipped: untouched,
  };
}

// Validate every target and every refinement line before touching
// anything, so a failure changes nothing.
function validateTargets(account, options = {}) {
  const templates = itemTemplates(options);
  const skills = skillTemplates(options);
  const state = (account && account.gameState) || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const userId = integer(account && account.userId, 0);
  for (const target of EQUIPMENT_TARGETS) {
    const template = templates.get(target.templateId);
    if (!template) return fail('unknown-equipment-template', { templateId: target.templateId });
    if (integer(template.MasterType) !== 1) {
      return fail('equipment-not-gear', { templateId: target.templateId });
    }
    if (integer(template.Property6) !== 1) {
      return fail('equipment-not-job-change', { templateId: target.templateId });
    }
    if (positive(template.StrengthenMax) < EQUIPMENT_MAX_MOULD_GRADE
      || positive(template.RandomSkillCount) < REFINEMENT_LINE_COUNT) {
      return fail('equipment-cannot-reach-max', { templateId: target.templateId });
    }
    const family = isHeraldic(template) ? REFINEMENT_LINES.heraldic : REFINEMENT_LINES.normal;
    const prefixes = isHeraldic(template)
      ? HERALDRY_REFINEMENT_PREFIXES : NORMAL_REFINEMENT_PREFIXES;
    for (const templateId of Object.values(family)) {
      const line = skills.get(templateId);
      if (!line || integer(line.Grades) !== EQUIPMENT_MAX_MOULD_GRADE
        || integer(line.MasterType) !== 0 || integer(line.ActionId) !== 0
        || !prefixes.has(String(templateId).slice(0, 3))) {
        return fail('refinement-line-missing', {
          templateId: target.templateId,
          lineTemplateId: templateId,
        });
      }
    }
    if (!equippedEntryFor(inventory, userId, target.templateId)) {
      return fail('equipment-target-missing', { templateId: target.templateId });
    }
  }
  return { ok: true };
}

// Bring all ten equipped pieces to Sacred Forge 160 (blessing 0) and
// every refinement line to grade 160 with the side's attributes. Pieces
// already there are reported separately; a second call changes nothing.
function adminMaxForgeRefine(account, options = {}) {
  const validated = validateTargets(account, options);
  if (!validated.ok) return validated;
  const state = (account && account.gameState) || {};
  const inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((entry) => ({ ...entry }));
  const userId = integer(account && account.userId, 0);
  const templates = itemTemplates(options);
  const maxed = [];
  const alreadyMax = [];
  for (const target of EQUIPMENT_TARGETS) {
    const template = templates.get(target.templateId);
    const entry = equippedEntryFor(inventory, userId, target.templateId);
    const before = describeTarget(target, account, options);
    if (isMaxedEntry(entry, template, target.side)) {
      alreadyMax.push(before);
      continue;
    }
    const wanted = lineTemplatesFor(template, target.side);
    entry.mouldGrade = EQUIPMENT_MAX_MOULD_GRADE;
    entry.blessValue = 0;
    for (let index = 1; index <= REFINEMENT_LINE_COUNT; index += 1) {
      entry[`randomSkill_${index}`] = wanted[index - 1];
      entry[`randomLock_${index}`] = false;
    }
    maxed.push({
      ...describeTarget(target, { ...account, gameState: { ...state, inventory } }, options),
      mouldGradeBefore: before.mouldGrade,
      blessValueBefore: before.blessValue,
      linesBefore: before.lines,
    });
  }
  account.gameState = { ...state, inventory };
  return {
    ok: true,
    maxed,
    alreadyMax,
    equipment: adminEquipmentSummary(account, options).targets,
  };
}

module.exports = {
  EQUIPMENT_BAG_TYPE,
  EQUIPMENT_MAX_MOULD_GRADE,
  EQUIPMENT_TARGETS,
  REFINEMENT_LINES,
  adminEquipmentSummary,
  adminMaxForgeRefine,
  isMaxedEntry,
  lineTemplatesFor,
};
