'use strict';

// Admin (pet artifact) operations.
//
// The admin grants API delivers through the mail, and mail attachments
// only carry templateId/count/grade/bind: a mailed pet artifact always
// arrives unappraised (all five blessing lines zero) and the player would
// have to appraise it in game — 10,000,000 gold per Level 9 piece, with
// each line rolled randomly inside [Min, Max], so all four lines at the
// exact property maximum is not something appraisal can promise. These
// helpers are the server-side counterpart: they use the pet artifact
// system's own data (t_s_petartifactproperty) and write the inventory
// entries directly, with every blessing line at its property maximum —
// exactly like an appraisal that rolled the maximum on every line. The
// HTTP route in index.js owns authentication, persistence (saveAccount)
// and pushing the snapshot to a live session.
//
// Target: every pet artifact whose property row is Level 9 (the top tier)
// and has exactly four non-zero blessing lines — the Fist Weapon and the
// Scepter of each Level 9 set (Ancient, Golden Ancient, Brilliant
// Ancient). Those are the only pet artifacts with four attributes: every
// other piece has two or three. Hero artifacts (SonType 117/118) are a
// different system — their refinement rolls five skill lines at grades
// 40-80 — so "four attributes, level 9" does not describe them.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { itemTemplates, petArtifactPropertyRows, playerBagCapacity }

const ARTIFACT_TARGET_LEVEL = 9;

// The six Level 9 four-attribute pet artifacts, in delivery order:
// Ancient, Golden Ancient, Brilliant Ancient; Fist Weapon then Scepter.
const ARTIFACT_TARGET_TEMPLATE_IDS = Object.freeze([
  1209044, 1209049, 1209344, 1209349, 1209644, 1209649,
]);

// The five native artifact blessing fields (server/sylphs.js).
const ARTIFACT_BLESSING_FIELDS = Object.freeze([
  ['Atk', 'randomSkill_1'],
  ['Mat', 'randomSkill_2'],
  ['Def', 'randomSkill_3'],
  ['Mdf', 'randomSkill_4'],
  ['Hp', 'randomSkill_5'],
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

function propertyRows(options = {}) {
  return Array.isArray(options.petArtifactPropertyRows)
    ? options.petArtifactPropertyRows : [];
}

function propertyByItemId(options = {}) {
  return new Map(propertyRows(options)
    .map((row) => [integer(row && row.ItemId), row])
    .filter(([id]) => id > 0));
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

// Blessing values at the property maximum for one artifact. Zero-maximum
// lines stay zero by design (a Fist Weapon never rolls MATK).
function maxArtifactBlessing(property) {
  const blessing = {};
  for (const [suffix, field] of ARTIFACT_BLESSING_FIELDS) {
    blessing[field] = positive(property[`Max${suffix}`]);
  }
  return blessing;
}

function blessingLineCount(property) {
  return ARTIFACT_BLESSING_FIELDS
    .filter(([suffix]) => positive(property[`Max${suffix}`]) > 0).length;
}

function blessingValues(entry) {
  return ARTIFACT_BLESSING_FIELDS.map(([, field]) => positive(entry && entry[field]));
}

function isMaxedArtifact(entry, property) {
  if (!entry || !property) return false;
  const blessing = maxArtifactBlessing(property);
  return ARTIFACT_BLESSING_FIELDS
    .every(([, field]) => positive(entry[field]) === blessing[field]);
}

function playerBagArtifacts(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : [])
    .filter((entry) => integer(entry && entry.templateId) === templateId
      && integer(entry && entry.bagType, 1) === 1
      && integer(entry && entry.objectId) === 0);
}

function nextInventoryId(inventory) {
  return (Array.isArray(inventory) ? inventory : [])
    .reduce((max, entry) => Math.max(max, positive(entry && entry.id)), 0) + 1;
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

function describeTarget(templateId, options = {}) {
  const templates = itemTemplates(options);
  const properties = propertyByItemId(options);
  const template = templates.get(templateId) || {};
  const property = properties.get(templateId) || null;
  const inventory = Array.isArray(options && options.inventory)
    ? options.inventory : null;
  return {
    templateId,
    name: templateName(template),
    level: property ? positive(property.Level) : 0,
    attributeCount: property ? blessingLineCount(property) : 0,
    blessingMaxima: property ? blessingValues(maxArtifactBlessing(property)) : [0, 0, 0, 0, 0],
    copies: inventory === null ? undefined : playerBagArtifacts(inventory, templateId)
      .map((entry) => ({
        id: positive(entry.id),
        pos: positive(entry.pos),
        isMaxed: isMaxedArtifact(entry, property),
        blessing: blessingValues(entry),
      })),
  };
}

function adminArtifactsSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const targets = ARTIFACT_TARGET_TEMPLATE_IDS.map((templateId) => describeTarget(
    templateId, { ...options, inventory },
  ));
  return {
    targets,
    missingTargets: targets.filter((target) => (target.copies || []).length === 0)
      .map((target) => target.templateId),
    maxedCopies: targets.reduce((sum, target) => sum
      + (target.copies || []).filter((copy) => copy.isMaxed).length, 0),
    totalCopies: targets.reduce((sum, target) => sum + (target.copies || []).length, 0),
  };
}

// Grant every Level 9 four-attribute pet artifact, appraised at the
// maximum on every line. Copies already in the player bag are appraised
// in place (never duplicated); missing ones are created in the first free
// bag slots. A second call changes nothing.
function adminGrantMaxedArtifacts(account, options = {}) {
  const templates = itemTemplates(options);
  const properties = propertyByItemId(options);
  for (const templateId of ARTIFACT_TARGET_TEMPLATE_IDS) {
    const template = templates.get(templateId);
    if (!template) return fail('unknown-artifact-template', { templateId });
    const property = properties.get(templateId);
    if (!property) return fail('artifact-property-missing', { templateId });
    if (positive(property.Level) !== ARTIFACT_TARGET_LEVEL
      || blessingLineCount(property) !== 4) {
      return fail('artifact-not-four-attribute-level-9', { templateId });
    }
  }
  const state = (account && account.gameState) || {};
  const inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((entry) => ({ ...entry }));
  const capacity = Math.max(1, positive(options.playerBagCapacity, 100));
  const occupied = new Set(inventory
    .filter((entry) => integer(entry.bagType, 1) === 1 && integer(entry.objectId) === 0)
    .map((entry) => integer(entry.pos, -1)));
  const missing = ARTIFACT_TARGET_TEMPLATE_IDS.filter((templateId) => playerBagArtifacts(inventory, templateId).length === 0);
  const freeSlots = capacity - [...occupied].filter((pos) => pos >= 0 && pos < capacity).length;
  if (missing.length > freeSlots) {
    return fail('artifact-bag-full', { needed: missing.length, freeSlots });
  }
  let nextId = nextInventoryId(inventory);
  const granted = [];
  const appraised = [];
  const alreadyMaxed = [];
  for (const templateId of ARTIFACT_TARGET_TEMPLATE_IDS) {
    const property = properties.get(templateId);
    const blessing = maxArtifactBlessing(property);
    const copies = playerBagArtifacts(inventory, templateId);
    if (!copies.length) {
      let position = 0;
      while (position < capacity && occupied.has(position)) position += 1;
      inventory.push({
        id: nextId++,
        templateId,
        pos: position,
        bagType: 1,
        objectId: 0,
        count: 1,
        bind: false,
        used: false,
        strengthenGrade: 0,
        ...blessing,
      });
      occupied.add(position);
      granted.push({
        templateId,
        name: templateName(templates.get(templateId)),
        blessing: blessingValues(blessing),
      });
      continue;
    }
    for (const copy of copies) {
      if (isMaxedArtifact(copy, property)) {
        alreadyMaxed.push({
          templateId,
          name: templateName(templates.get(templateId)),
          id: positive(copy.id),
          pos: positive(copy.pos),
        });
      } else {
        Object.assign(copy, blessing);
        appraised.push({
          templateId,
          name: templateName(templates.get(templateId)),
          id: positive(copy.id),
          pos: positive(copy.pos),
          blessing: blessingValues(blessing),
        });
      }
    }
  }
  account.gameState = { ...state, inventory };
  return {
    ok: true,
    granted,
    appraised,
    alreadyMaxed,
    artifacts: adminArtifactsSummary(account, options).targets,
  };
}

module.exports = {
  ARTIFACT_TARGET_LEVEL,
  ARTIFACT_TARGET_TEMPLATE_IDS,
  ARTIFACT_BLESSING_FIELDS,
  adminArtifactsSummary,
  adminGrantMaxedArtifacts,
  maxArtifactBlessing,
  blessingLineCount,
  isMaxedArtifact,
};
