'use strict';

// Admin (Sylph / pet) operations.
//
// The admin grants API only knows the bundled item table and delivers
// through the mail, so it cannot create pets: pets live in
// `gameState.sylphs`, their gear and artifacts live in the inventory bag
// 28 (`objectId` = petId), and the Sylph capacity lives in
// `gameState.sylphCapacity`. These helpers are the server-side counterpart:
// they use the sylph system's own data and rules (server/sylphs.js) and
// mutate `account.gameState` in place, exactly like the in-game pet
// operations do. The HTTP route in index.js owns authentication,
// persistence (saveAccount) and pushing the snapshot to a live session.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { petTemplates, itemTemplates, skillTemplates, petEquipDropRows,
//     petEquipAttrRows, petEquipAddRows, petEquipQualityRows,
//     petEquipStrengthenRows, petEquipSuitRows, petArtifactPropertyRows,
//     petQualityUpgradeRows, petPromotionRows, composeRows,
//     playerBagCapacity }
//
// "Full" (maxed) means, for each pet:
//   - level (curGrade) 160, the character-grade ceiling,
//   - quality at the top of its growth table (21 for the first-stage pets,
//     36 for the gods), with curQualityGp 0,
//   - aptitudes at the maximum of the template range (quality-band aware,
//     same lookup the enchant handler uses),
//   - potentials at the template caps, with the matching attribute fields,
//   - all (160 - 1) * 5 = 795 attribute points spent, all of them on the
//     stat with the highest marginal fighting capacity for that pet
//     (computed from its maxed aptitudes with the server's own formula),
//   - the elemental EX equipment set (Profile 6) for its element, all six
//     pieces at strengthen 90, with the best master/son attribute lines at
//     their maximum values,
//   - the four best Brilliant Ancient artifacts (the top tier), appraised
//     at their maximum blessings, in the artifact slots 6-9.
//
// The target set is the twelve pets of the earlier Termux delivery: the
// six gods (quality 8, the highest evolution in t_s_pettemplate) and the
// six first-stage pets at quality 5 (one per element, the promotion
// material for the next stage). Nothing in the bundled tables evolves
// past quality 8, so these are the most advanced pets that exist.

const {
  addInventoryTemplateItems,
  initializeSylph,
  normalizedSylphs,
  petInfo,
} = require('./sylphs');

const SYLPH_MAX_GRADE = 160;
const SYLPH_ATTRIBUTE_POINTS_PER_LEVEL = 5;
const SYLPH_EQUIP_STRENGTHEN_MAX = 90;
const SYLPH_EQUIP_SON_TYPES = Object.freeze([501, 502, 503, 504, 505, 506]);
const SYLPH_ARTIFACT_SLOTS = Object.freeze([6, 7, 8, 9]);
const SYLPH_MIN_CAPACITY = 20;

// The twelve target pets, in delivery order: first stage (one per
// element), then the gods (one per element).
const SYLPH_TARGET_TEMPLATE_IDS = Object.freeze([
  101105, 102105, 103105, 104105, 105105, 106105,
  101408, 102408, 103408, 104408, 105408, 106408,
]);

// Brilliant Ancient, the top artifact tier (property Level 9). The grant
// equips the four highest-scoring pieces of this set per pet; the full
// set is listed here so the choice stays explicit and testable.
const BRILLIANT_ANCIENT_ARTIFACT_IDS = Object.freeze([
  1209620, 1209621, 1209622, 1209625, 1209626, 1209627, 1209631, 1209632,
  1209633, 1209636, 1209637, 1209638, 1209644, 1209649,
]);

// Materials for keeping pets maxed (same amounts as the earlier Termux
// delivery). Mahra stacks at 9,999, so 100,000 lands as eleven stacks.
const SYLPH_MATERIALS = Object.freeze([
  [208023, 100000], // Mahra
  [3040001, 9999], // Sylph Sepulcrum (aptitude enchant)
  [208067, 9999], // Potential Crystal (random)
  [208068, 9999], // PATK Potential Crystal
  [208069, 9999], // MATK Potential Crystal
  [208070, 9999], // PDEF Potential Crystal
  [208071, 9999], // MDEF Potential Crystal
]);

// Same table-type map the growth handler uses (server/sylphs.js).
const SYLPH_QUALITY_UPGRADE_TYPES = Object.freeze({ 1: 27, 2: 29, 3: 107, 4: 108 });
const POTENTIAL_FIELDS = Object.freeze([
  'atkpotential', 'matpotential', 'defpotential', 'mdfpotential', 'hppotential',
]);
const POTENTIAL_ATTRIBUTE_FIELDS = Object.freeze([
  'atkpotentialAtr', 'matpotentialAtr', 'defpotentialAtr', 'mdfpotentialAtr', 'hppotentialAtr',
]);
const POTENTIAL_CAP_FIELDS = Object.freeze([
  'AtkPotential', 'MatPotential', 'DefPotential', 'MdfPotential', 'HpPotential',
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

function petTemplates(options = {}) {
  return asMap(options.petTemplates || options.petTemplateRows);
}

function itemTemplates(options = {}) {
  return asMap(options.itemTemplates || options.itemTemplateRows);
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

// PetType 101-106 (Fire, Water, Electro, Wind, Dark, Light) maps to the
// equipment element code 1-6. Elemental EX gear only fits its own
// element (its Job is [PetType]), so this mapping is required, not
// cosmetic.
function elementCodeForPet(template) {
  return integer(template && template.PetType) - 100;
}

function isPhysicalPet(template) {
  return positive(aptitudeMaxValue(template, 'PowerApt'))
    >= positive(aptitudeMaxValue(template, 'IntelApt'));
}

function qualityUpgradeRowsFor(template, options = {}) {
  const tableType = SYLPH_QUALITY_UPGRADE_TYPES[integer(template && template.Property2)];
  if (!tableType) return [];
  return (Array.isArray(options.petQualityUpgradeRows) ? options.petQualityUpgradeRows : [])
    .filter((row) => integer(row.Types) === tableType)
    .sort((left, right) => integer(left.Grades) - integer(right.Grades));
}

function qualityMaxGrade(template, options = {}) {
  return qualityUpgradeRowsFor(template, options)
    .reduce((max, row) => Math.max(max, positive(row.Grades)), 0);
}

function qualityTotalGp(template, options = {}) {
  const maxGrade = qualityMaxGrade(template, options);
  return qualityUpgradeRowsFor(template, options)
    .reduce((sum, row) => sum + (positive(row.Grades) <= maxGrade ? positive(row.Data) : 0), 0);
}

// Highest value of an aptitude range: the template stores [min, max] (or
// "min,max"). Mirrors aptitudeMaximum in server/sylphs.js.
function aptitudeMaxValue(template, field) {
  const value = template && template[field];
  if (Array.isArray(value)) return positive(value[1], positive(value[0]));
  const parsed = String(value == null ? '' : value).split(/[|,;]/).map((part) => integer(part));
  return positive(parsed[1], positive(parsed[0]));
}

// Quality-band-aware aptitude maximum. Mirrors sylphAptitudeMaximum in
// server/sylphs.js: at max quality the band lands on the template itself,
// so the maximum is the top of the template range.
function sylphAptitudeMaximum(pet, template, field, options = {}) {
  const templates = petTemplates(options);
  const templateQuality = Math.max(1, positive(template && template.Quality, 1));
  const quality = Math.max(1, positive(pet && pet.quality, templateQuality));
  const band = Math.floor((quality - 1) / 5) + 1;
  const position = (quality % 5 || 5) - 1;
  const templateId = integer(template && template.TemplateId, integer(pet && pet.templateId));
  const rowId = templateId + band - templateQuality;
  const current = templates.get(rowId) || template;
  const next = templates.get(rowId + 1);
  const maximum = aptitudeMaxValue(current, field);
  if (!next) return maximum;
  const nextMaximum = aptitudeMaxValue(next, field);
  return Math.max(maximum, maximum + Math.floor((nextMaximum - maximum) / 5) * position);
}

// Potential caps for the pet's quality tier. Mirrors potentialLimits in
// server/sylphs.js: at max quality the tier lands on the template itself.
function potentialCaps(pet, template, options = {}) {
  const templates = petTemplates(options);
  const quality = Math.max(1, positive(pet && pet.quality, 1));
  const qualityTier = Math.floor((quality - 1) / 5) + 1;
  const capTemplate = templates.get(
    integer(template.TemplateId) + qualityTier - integer(template.Quality),
  );
  const source = capTemplate || template;
  return POTENTIAL_CAP_FIELDS.map((field) => positive(source[field]));
}

// Quality-band-aware growth rate. Mirrors sylphGrowthRate in
// server/sylphs.js; at max quality it is the template's GrowthRate.
function sylphGrowthRate(pet, template, options = {}) {
  const templates = petTemplates(options);
  const baseQuality = Math.max(1, positive(template && template.Quality, 1));
  const quality = Math.max(baseQuality, positive(pet && pet.quality, baseQuality));
  const band = Math.floor((quality - 1) / 5) + 1;
  const position = (quality % 5 || 5) - 1;
  const rowId = integer(template && template.TemplateId) + band - baseQuality;
  const row = templates.get(rowId) || template || {};
  const next = templates.get(rowId + 1);
  const currentRate = positive(row.GrowthRate, positive(template && template.GrowthRate));
  if (!next) return currentRate;
  const nextRate = positive(next.GrowthRate, currentRate);
  return Math.max(0, currentRate + Math.floor((nextRate - currentRate) / 5) * position);
}

function attributeBaseline(pet, template, options = {}) {
  const grade = Math.max(1, positive(pet && pet.curGrade, 1));
  const growthRate = sylphGrowthRate(pet, template, options);
  const gradeBonus = Math.floor((grade - 1) * growthRate / 80);
  return {
    power: positive(template && template.Power) + gradeBonus,
    intel: positive(template && template.Intel) + gradeBonus,
    physi: positive(template && template.Physi) + gradeBonus,
    armor: positive(template && template.Armor) + gradeBonus,
  };
}

// Fighting-capacity gained per attribute point, from the server's own
// formula (server/sylphs.js sylphFightingCapacity): power and intellect
// feed attack and defence, physique feeds HP (counted at HP/5), armor
// feeds both defences. Flat equipment/artifact lines are not part of
// this: they are added after the attributes.
function attributeMarginals(aptitudes) {
  const powerApt = positive(aptitudes.powerApti);
  const intelApt = positive(aptitudes.intelApti);
  const physiApt = positive(aptitudes.physiApti);
  const armorApt = positive(aptitudes.armorApti);
  return {
    power: 2.7 * powerApt / 1000,
    intel: 2.7 * intelApt / 1000,
    physi: 1.2 * physiApt / 1000,
    armor: 1.8 * armorApt / 1000,
  };
}

function maxedAptitudes(pet, template, options = {}) {
  return {
    powerApti: sylphAptitudeMaximum(pet, template, 'PowerApt', options),
    intelApti: sylphAptitudeMaximum(pet, template, 'IntelApt', options),
    physiApti: sylphAptitudeMaximum(pet, template, 'PhysiApt', options),
    armorApti: sylphAptitudeMaximum(pet, template, 'ArmorApt', options),
  };
}

// Return the maxed copy of a pet record. Only the maxed fields are
// touched: level, quality, aptitudes, potentials, attributes. Name,
// skills, fight flags, locks and any learned skills stay as they are.
function buildMaxedSylph(pet, template, options = {}) {
  const next = { ...pet, templateId: integer(template.TemplateId) };
  next.curGrade = SYLPH_MAX_GRADE;
  next.curGp = 0;
  const maxQuality = qualityMaxGrade(template, options);
  next.quality = Math.max(positive(template.Quality, 1), maxQuality);
  next.curQualityGp = 0;
  next.totalQualityGp = qualityTotalGp(template, options);
  next.growthRate = positive(template.GrowthRate);
  const aptitudes = maxedAptitudes(next, template, options);
  Object.assign(next, aptitudes);
  const caps = potentialCaps(next, template, options);
  POTENTIAL_FIELDS.forEach((field, index) => {
    next[field] = caps[index];
    next[POTENTIAL_ATTRIBUTE_FIELDS[index]] = caps[index];
  });
  const baseline = attributeBaseline(next, template, options);
  const points = (SYLPH_MAX_GRADE - 1) * SYLPH_ATTRIBUTE_POINTS_PER_LEVEL;
  const marginals = attributeMarginals(aptitudes);
  const best = ['power', 'intel', 'physi', 'armor']
    .reduce((winner, field) => (marginals[field] > marginals[winner] ? field : winner));
  next.power = baseline.power;
  next.intel = baseline.intel;
  next.physi = baseline.physi;
  next.armor = baseline.armor;
  next[best] = baseline[best] + points;
  next.remainPoints = 0;
  return next;
}

function isMaxedSylph(pet, template, options = {}) {
  if (!pet || !template) return false;
  const maxed = buildMaxedSylph(pet, template, options);
  return ['curGrade', 'quality', 'curQualityGp', 'powerApti', 'intelApti',
    'physiApti', 'armorApti', 'power', 'intel', 'physi', 'armor',
    'remainPoints', ...POTENTIAL_FIELDS, ...POTENTIAL_ATTRIBUTE_FIELDS]
    .every((field) => positive(pet[field]) === positive(maxed[field]));
}

// --- Equipment (EX set, strengthen 90, best lines at max) ---------------

function equipmentTemplateId(sonType, elementCode) {
  return sonType * 10000 + elementCode * 100 + 6;
}

function equipmentQualityRow(template, options = {}) {
  return (Array.isArray(options.petEquipQualityRows) ? options.petEquipQualityRows : [])
    .find((row) => integer(row.TemplateId) === integer(template && template.Profile)) || {};
}

// Fighting-capacity value of one attribute line at strengthen 90, for a
// pet with the given (maxed) aptitudes. Attribute-point lines (1-4) are
// multiplied by the aptitudes; flat lines (6-10) count one-for-one (HP
// at HP/5). The entry multiplier applies to the flat attack line the
// equipped entry boosts (+5% on the attack total).
function equipmentLineScore(attrRow, marginals, entryId) {
  const range = String(attrRow && attrRow.BaseValue || '').split(',').map((part) => integer(part));
  const value = Math.max(0, range[1] === undefined ? range[0] || 0 : range[1]);
  const growth = positive(attrRow && attrRow.StrengthenGrow);
  const total = value + growth * SYLPH_EQUIP_STRENGTHEN_MAX;
  const attributeId = integer(attrRow && attrRow.AttributeId);
  let perPoint = 0;
  if (attributeId === 1) perPoint = marginals.power;
  else if (attributeId === 2) perPoint = marginals.armor;
  else if (attributeId === 3) perPoint = marginals.intel;
  else if (attributeId === 4) perPoint = marginals.physi;
  else if (attributeId === 6) perPoint = entryId === 1006 ? 1.05 : 1;
  else if (attributeId === 7) perPoint = 1;
  else if (attributeId === 8) perPoint = entryId === 1008 ? 1.05 : 1;
  else if (attributeId === 9) perPoint = 1;
  else if (attributeId === 10) perPoint = 0.2;
  return { attributeId, value, growth, total, score: total * perPoint };
}

// Best master/son attribute lines at their maximum values for one
// equipment piece. The master group has a single row per piece; the son
// group has six, of which the quality row allows four (Profile 6).
function maxEquipmentAttributes(template, marginals, entryId, options = {}) {
  const dropRows = Array.isArray(options.petEquipDropRows) ? options.petEquipDropRows : [];
  const attrRows = Array.isArray(options.petEquipAttrRows) ? options.petEquipAttrRows : [];
  const rowsFor = (dropId) => dropRows
    .filter((row) => integer(row.DropId) === integer(dropId))
    .map((row) => attrRows.find((attr) => integer(attr.TemplateId) === integer(row.ItemId)))
    .filter(Boolean)
    .map((attr) => equipmentLineScore(attr, marginals, entryId));
  const rank = (lines) => [...lines].sort((a, b) => (b.score - a.score)
    || (b.total - a.total) || (a.attributeId - b.attributeId));
  const quality = equipmentQualityRow(template, options);
  const masterCount = Math.max(1, positive(quality.MasterAttrNum, 1));
  const sonCount = Math.max(0, positive(quality.SonAttrNum, 0));
  const masterLines = rank(rowsFor(template.Property1)).slice(0, masterCount);
  const sonLines = rank(rowsFor(template.Property2)).slice(0, sonCount);
  if (!masterLines.length || sonLines.length < sonCount) return null;
  const lineText = (line) => `${line.attributeId}:${line.value}:${line.growth}`;
  return {
    masterAttr: masterLines.map(lineText).join(';'),
    sonAttr: sonLines.map(lineText).join(';'),
  };
}

// The entry (affix) bonus: +5% on the attack total for physical pets,
// +5% on the magic-attack total for magic pets (t_s_petequipadd,
// AddGroup 101).
function entryIdForPet(template) {
  return isPhysicalPet(template) ? 1006 : 1008;
}

// --- Artifacts (Brilliant Ancient, appraised at max) --------------------

function artifactScore(property) {
  if (!property) return -1;
  return positive(property.MaxAtk) + positive(property.MaxDef)
    + positive(property.MaxMat) + positive(property.MaxMdf)
    + positive(property.MaxHp) / 5;
}

// The four best Brilliant Ancient pieces by fighting-capacity score.
// Ties break on the lower template id, so the choice is deterministic.
function topArtifacts(options = {}) {
  const rows = Array.isArray(options.petArtifactPropertyRows)
    ? options.petArtifactPropertyRows : [];
  const byId = new Map(rows.map((row) => [integer(row.ItemId), row]));
  return BRILLIANT_ANCIENT_ARTIFACT_IDS
    .map((templateId) => ({ templateId, property: byId.get(templateId) }))
    .filter((entry) => entry.property)
    .sort((a, b) => (artifactScore(b.property) - artifactScore(a.property))
      || (a.templateId - b.templateId))
    .slice(0, SYLPH_ARTIFACT_SLOTS.length);
}

function maxArtifactBlessing(property) {
  const blessing = {};
  for (const [suffix, field] of ARTIFACT_BLESSING_FIELDS) {
    blessing[field] = positive(property[`Max${suffix}`]);
  }
  return blessing;
}

// --- Inventory helpers ---------------------------------------------------

function bagItems(inventory, bagType, objectId) {
  return (Array.isArray(inventory) ? inventory : [])
    .filter((entry) => integer(entry && entry.bagType) === bagType
      && integer(entry && entry.objectId) === objectId);
}

function nextInventoryId(inventory) {
  return (Array.isArray(inventory) ? inventory : [])
    .reduce((max, entry) => Math.max(max, positive(entry && entry.id)), 0) + 1;
}

function materialCount(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : [])
    .reduce((sum, entry) => sum + (integer(entry && entry.templateId) === templateId
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0
      ? positive(entry && entry.count) : 0), 0);
}

// --- Summary ---------------------------------------------------------------

function summarizeSylph(pet, account, options = {}) {
  const templates = petTemplates(options);
  const template = templates.get(integer(pet && pet.templateId)) || {};
  const info = petInfo(pet, { ...options, account });
  const inventory = Array.isArray(account && account.gameState
    && account.gameState.inventory) ? account.gameState.inventory : [];
  const equipped = bagItems(inventory, 28, positive(pet && pet.petId));
  const itemMap = itemTemplates(options);
  const gear = equipped.filter((entry) => {
    const item = itemMap.get(integer(entry.templateId));
    return item && integer(item.MasterType) === 5;
  });
  const artifacts = equipped.filter((entry) => {
    const item = itemMap.get(integer(entry.templateId));
    return item && integer(item.MasterType) === 1 && integer(item.SonType) === 120;
  });
  // An artifact is maxed when every blessing line equals the property
  // maximum for its template. Some lines have a maximum of zero by
  // design (a Shoulderpads never rolls MATK or HP), so "every line
  // above zero" would wrongly report a fully appraised set as not maxed.
  const artifactProperties = new Map(
    (Array.isArray(options.petArtifactPropertyRows) ? options.petArtifactPropertyRows : [])
      .map((row) => [integer(row.ItemId), row]),
  );
  const artifactIsMaxed = (entry) => {
    const property = artifactProperties.get(integer(entry.templateId));
    if (!property) return false;
    const blessing = maxArtifactBlessing(property);
    return ARTIFACT_BLESSING_FIELDS
      .every(([, field]) => positive(entry[field]) === blessing[field]);
  };
  const maxed = buildMaxedSylph(pet, template, options);
  return {
    petId: positive(pet && pet.petId),
    templateId: positive(pet && pet.templateId),
    name: templateName(template),
    element: integer(template.PetType),
    isFight: Boolean(pet && pet.isFight),
    grade: info.curGrade,
    quality: info.quality,
    maxQuality: qualityMaxGrade(template, options),
    isMaxed: isMaxedSylph(pet, template, options),
    aptitudes: {
      power: info.powerApti, intel: info.intelApti,
      physi: info.physiApti, armor: info.armorApti,
      maxima: {
        power: maxed.powerApti, intel: maxed.intelApti,
        physi: maxed.physiApti, armor: maxed.armorApti,
      },
    },
    potentials: {
      values: [info.atkpotential, info.matpotential, info.defpotential,
        info.mdfpotential, info.hppotential],
      caps: POTENTIAL_CAP_FIELDS.map((field, index) => maxed[POTENTIAL_FIELDS[index]]),
    },
    fightingCapacity: info.fightingCapacity,
    gear: gear.map((entry) => ({
      id: positive(entry.id),
      pos: positive(entry.pos),
      templateId: positive(entry.templateId),
      name: templateName(itemMap.get(integer(entry.templateId))),
      strengthenGrade: positive(entry.strengthenGrade),
    })),
    gearEquipped: gear.length,
    gearMaxed: gear.length === SYLPH_EQUIP_SON_TYPES.length
      && gear.every((entry) => positive(entry.strengthenGrade) >= SYLPH_EQUIP_STRENGTHEN_MAX),
    artifacts: artifacts.map((entry) => ({
      id: positive(entry.id),
      pos: positive(entry.pos),
      templateId: positive(entry.templateId),
      name: templateName(itemMap.get(integer(entry.templateId))),
    })),
    artifactsEquipped: artifacts.length,
    artifactsMaxed: artifacts.length === SYLPH_ARTIFACT_SLOTS.length
      && artifacts.every(artifactIsMaxed),
  };
}

function adminSylphSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const pets = normalizedSylphs(state);
  const capacity = Math.max(pets.length,
    positive(state.sylphCapacity || state.petMaxCount, 10));
  const owned = new Set(pets.map((pet) => integer(pet.templateId)));
  return {
    petCount: pets.length,
    capacity,
    missingTargets: SYLPH_TARGET_TEMPLATE_IDS.filter((id) => !owned.has(id)),
    pets: pets.map((pet) => summarizeSylph(pet, account, options)),
    materials: SYLPH_MATERIALS.map(([templateId, amount]) => ({
      templateId,
      count: materialCount(state.inventory, templateId),
      grantedAmount: amount,
    })),
  };
}

function fail(reason, summary) {
  return { ok: false, reason, ...summary };
}

// Equip (or upgrade in place) the full EX set and the four best
// artifacts for one maxed pet. Returns the new inventory and the next
// free inventory id. Existing pieces are upgraded in place so a second
// grant never duplicates gear.
function equipMaxedSylph(pet, template, inventory, nextItemId, options = {}) {
  const templates = itemTemplates(options);
  const elementCode = elementCodeForPet(template);
  if (elementCode < 1 || elementCode > 6) return { ok: false, reason: 'sylph-element-unknown' };
  const aptitudes = maxedAptitudes(pet, template, options);
  const marginals = attributeMarginals(aptitudes);
  const entryId = entryIdForPet(template);
  const next = inventory.map((entry) => ({ ...entry }));
  let nextId = nextItemId;
  const equipped = [];
  for (let slot = 0; slot < SYLPH_EQUIP_SON_TYPES.length; slot += 1) {
    const sonType = SYLPH_EQUIP_SON_TYPES[slot];
    const templateId = equipmentTemplateId(sonType, elementCode);
    const itemTemplate = templates.get(templateId);
    if (!itemTemplate || integer(itemTemplate.MasterType) !== 5) {
      return { ok: false, reason: 'sylph-equipment-template-missing', templateId };
    }
    const attrs = maxEquipmentAttributes(itemTemplate, marginals, entryId, options);
    if (!attrs) {
      return { ok: false, reason: 'sylph-equipment-data-missing', templateId };
    }
    const existing = next.find((entry) => integer(entry.bagType) === 28
      && integer(entry.objectId) === positive(pet.petId)
      && integer(entry.pos) === slot);
    if (existing) {
      Object.assign(existing, {
        templateId,
        count: 1,
        strengthenGrade: SYLPH_EQUIP_STRENGTHEN_MAX,
        masterAttr: attrs.masterAttr,
        sonAttr: attrs.sonAttr,
        suitId: positive(itemTemplate.SuiteId),
        entryId,
      });
      equipped.push({ templateId, slot, created: false });
      continue;
    }
    next.push({
      id: nextId++,
      templateId,
      pos: slot,
      bagType: 28,
      objectId: positive(pet.petId),
      count: 1,
      bind: false,
      used: false,
      strengthenGrade: SYLPH_EQUIP_STRENGTHEN_MAX,
      masterAttr: attrs.masterAttr,
      sonAttr: attrs.sonAttr,
      suitId: positive(itemTemplate.SuiteId),
      entryId,
    });
    equipped.push({ templateId, slot, created: true });
  }
  const artifacts = topArtifacts(options);
  if (artifacts.length < SYLPH_ARTIFACT_SLOTS.length) {
    return { ok: false, reason: 'sylph-artifact-data-missing' };
  }
  const artifacted = [];
  artifacts.forEach(({ templateId, property }, index) => {
    const pos = SYLPH_ARTIFACT_SLOTS[index];
    const blessing = maxArtifactBlessing(property);
    const existing = next.find((entry) => integer(entry.bagType) === 28
      && integer(entry.objectId) === positive(pet.petId)
      && integer(entry.pos) === pos);
    if (existing) {
      Object.assign(existing, { templateId, count: 1, strengthenGrade: 0, ...blessing });
      artifacted.push({ templateId, slot: pos, created: false });
      return;
    }
    next.push({
      id: nextId++,
      templateId,
      pos,
      bagType: 28,
      objectId: positive(pet.petId),
      count: 1,
      bind: false,
      used: false,
      strengthenGrade: 0,
      ...blessing,
    });
    artifacted.push({ templateId, slot: pos, created: true });
  });
  return { ok: true, inventory: next, nextItemId: nextId, equipped, artifacted };
}

// Grant the twelve target pets, all maxed, with full gear, artifacts,
// materials and room in the Sylph bag. Existing target pets are maxed in
// place (never duplicated); other pets the account owns are left alone.
function adminGrantAllSylphs(account, options = {}) {
  const templates = petTemplates(options);
  for (const templateId of SYLPH_TARGET_TEMPLATE_IDS) {
    if (!templates.has(templateId)) {
      return fail('unknown-sylph-template', { templateId });
    }
  }
  const state = (account && account.gameState) || {};
  const pets = normalizedSylphs(state);
  let inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((entry) => ({ ...entry }));
  let nextPetId = pets.reduce((max, pet) => Math.max(max, positive(pet.petId)), 0) + 1;
  let nextItemId = nextInventoryId(inventory);
  const granted = [];
  const updated = [];
  const targetPets = [];
  for (const templateId of SYLPH_TARGET_TEMPLATE_IDS) {
    const template = templates.get(templateId);
    let pet = pets.find((entry) => integer(entry.templateId) === templateId);
    if (pet) {
      const alreadyMaxed = isMaxedSylph(pet, template, options);
      Object.assign(pet, buildMaxedSylph(pet, template, options));
      updated.push({ templateId, name: templateName(template), wasMaxed: alreadyMaxed });
    } else {
      pet = initializeSylph(nextPetId, template, options);
      nextPetId += 1;
      Object.assign(pet, buildMaxedSylph(pet, template, options));
      pets.push(pet);
      granted.push({ petId: pet.petId, templateId, name: templateName(template) });
    }
    targetPets.push(pet);
  }
  const gear = [];
  for (const pet of targetPets) {
    const template = templates.get(integer(pet.templateId));
    const result = equipMaxedSylph(pet, template, inventory, nextItemId, options);
    if (!result.ok) return fail(result.reason, { templateId: result.templateId });
    inventory = result.inventory;
    nextItemId = result.nextItemId;
    gear.push({ petId: pet.petId, templateId: integer(pet.templateId), ...result });
  }
  const capacityBefore = Math.max(pets.length,
    positive(state.sylphCapacity || state.petMaxCount, 10));
  const capacity = Math.max(capacityBefore, pets.length, SYLPH_MIN_CAPACITY);
  const materials = [];
  let materialsError = null;
  for (const [templateId, amount] of SYLPH_MATERIALS) {
    const next = addInventoryTemplateItems(inventory, templateId, amount, options);
    if (!next) {
      materialsError = 'sylph-materials-bag-full';
      break;
    }
    inventory = next;
    materials.push({ templateId, amount });
  }
  account.gameState = {
    ...state,
    sylphs: pets,
    inventory,
    sylphCapacity: capacity,
  };
  return {
    ok: true,
    granted,
    updated,
    gear: gear.map(({ petId, templateId, equipped, artifacted }) => ({
      petId, templateId, equipped, artifacted,
    })),
    capacity,
    capacityBefore,
    materials,
    materialsError,
    pets: adminSylphSummary(account, options).pets,
  };
}

// Max every pet the account already owns (stats only: level, quality,
// aptitudes, potentials, attributes). No new pets, no gear.
function adminMaxAllSylphs(account, options = {}) {
  const templates = petTemplates(options);
  const state = (account && account.gameState) || {};
  const pets = normalizedSylphs(state);
  const maxed = [];
  const alreadyMax = [];
  const skipped = [];
  for (const pet of pets) {
    const template = templates.get(integer(pet.templateId));
    if (!template) {
      skipped.push({ petId: pet.petId, templateId: pet.templateId, reason: 'unknown-sylph-template' });
      continue;
    }
    if (isMaxedSylph(pet, template, options)) {
      alreadyMax.push({ petId: pet.petId, templateId: pet.templateId });
      continue;
    }
    Object.assign(pet, buildMaxedSylph(pet, template, options));
    maxed.push({ petId: pet.petId, templateId: pet.templateId, name: templateName(template) });
  }
  account.gameState = { ...state, sylphs: pets };
  return {
    ok: true,
    maxed,
    alreadyMax,
    skipped,
    pets: adminSylphSummary(account, options).pets,
  };
}

// Materials only, for topping up without touching pets.
function adminGrantSylphMaterials(account, options = {}) {
  const state = (account && account.gameState) || {};
  let inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((entry) => ({ ...entry }));
  const materials = [];
  for (const [templateId, amount] of SYLPH_MATERIALS) {
    const next = addInventoryTemplateItems(inventory, templateId, amount, options);
    if (!next) return fail('sylph-materials-bag-full', { materials });
    inventory = next;
    materials.push({ templateId, amount });
  }
  account.gameState = { ...state, inventory };
  return { ok: true, materials };
}

module.exports = {
  SYLPH_TARGET_TEMPLATE_IDS,
  SYLPH_MAX_GRADE,
  SYLPH_EQUIP_STRENGTHEN_MAX,
  SYLPH_ARTIFACT_SLOTS,
  SYLPH_MATERIALS,
  BRILLIANT_ANCIENT_ARTIFACT_IDS,
  adminGrantAllSylphs,
  adminGrantSylphMaterials,
  adminMaxAllSylphs,
  adminSylphSummary,
  buildMaxedSylph,
  equipMaxedSylph,
  isMaxedSylph,
  maxEquipmentAttributes,
  topArtifacts,
};
