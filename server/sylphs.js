'use strict';

const POTENTIAL_ITEMS = new Map([
  [208067, -1],
  [208068, 0],
  [208069, 1],
  [208070, 2],
  [208071, 3],
]);
const POTENTIAL_FIELDS = Object.freeze([
  'atkpotential', 'matpotential', 'defpotential', 'mdfpotential', 'hppotential',
]);
const POTENTIAL_ATTRIBUTE_FIELDS = Object.freeze([
  'atkpotentialAtr', 'matpotentialAtr', 'defpotentialAtr', 'mdfpotentialAtr', 'hppotentialAtr',
]);
const POTENTIAL_CAP_FIELDS = Object.freeze([
  'AtkPotential', 'MatPotential', 'DefPotential', 'MdfPotential', 'HpPotential',
]);
const SYLPH_GROWTH_ITEM_ID = 208023;
const SYLPH_RESOLVE_SOUL_STONE_ITEM_ID = 208023;
const SYLPH_ENCHANT_ITEM_ID = 3040001;
const SYLPH_CONVERSION_ITEM_ID = 208059;
const SYLPH_SKILL_SCROLL_ITEM_ID = 208061;
const SYLPH_GROWTH_POINTS_PER_ITEM = 10;
const SYLPH_GROWTH_POINT_COST = 10;
const SYLPH_ATTRIBUTE_POINTS_PER_LEVEL = 5;
const SYLPH_FAST_SKILL_SLOT_COUNT = 6;
const PLAYER_BAG_TYPE = 1;
const SYLPH_ARTIFACT_BAG_TYPE = 28;
const ARTIFACT_BLESSING_FIELDS = Object.freeze([
  ['Atk', 'randomSkill_1'],
  ['Mat', 'randomSkill_2'],
  ['Def', 'randomSkill_3'],
  ['Mdf', 'randomSkill_4'],
  ['Hp', 'randomSkill_5'],
]);
const SYLPH_CONVERSION_PROGRESS_FIELDS = Object.freeze([
  'quality', 'initQuality', 'qualityGp', 'curQualityGp', 'totalQualityGp', 'growthRate',
  'addPowerApti', 'addIntelApti', 'addPhysiApti', 'addArmorApti',
  'powerApti', 'intelApti', 'physiApti', 'armorApti',
]);
const SYLPH_QUALITY_UPGRADE_TYPES = Object.freeze({ 1: 27, 2: 29, 3: 107, 4: 108 });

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

function skillTemplates(options = {}) {
  return asMap(options.skillTemplates || options.skillTemplateRows);
}

function sylphGrowthRate(pet, template, templates) {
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

function sylphAttributeBaseline(pet, template, templates) {
  const grade = Math.max(1, positive(pet && pet.curGrade, 1));
  const growthRate = sylphGrowthRate(pet, template, templates);
  const gradeBonus = Math.floor((grade - 1) * growthRate / 80);
  return {
    power: positive(template && template.Power) + gradeBonus,
    intel: positive(template && template.Intel) + gradeBonus,
    physi: positive(template && template.Physi) + gradeBonus,
    armor: positive(template && template.Armor) + gradeBonus,
  };
}

function sylphCurrentAttributes(pet, template) {
  return {
    power: positive(pet && pet.power, positive(template && template.Power)),
    intel: positive(pet && pet.intel, positive(template && template.Intel)),
    physi: positive(pet && pet.physi, positive(template && template.Physi)),
    armor: positive(pet && pet.armor, positive(template && template.Armor)),
  };
}

function sylphRemainingAttributePoints(pet, baseline, template) {
  const grade = Math.max(1, positive(pet && pet.curGrade, 1));
  const current = sylphCurrentAttributes(pet, template);
  const assigned = ['power', 'intel', 'physi', 'armor'].reduce((sum, field) =>
    sum + current[field] - baseline[field], 0);
  return (grade - 1) * SYLPH_ATTRIBUTE_POINTS_PER_LEVEL - assigned;
}

function normalizedSkillList(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(/[|,;]/);
  const ids = [];
  const seen = new Set();
  for (const candidate of source) {
    const id = integer(candidate);
    if (id > 0 && !seen.has(id)) {
      ids.push(id);
      seen.add(id);
    }
  }
  return ids;
}

function petSkillProfile(pet, options = {}) {
  const template = petTemplates(options).get(integer(pet && pet.templateId)) || {};
  const defaultSkills = normalizedSkillList(template.DefaultSkills);
  const templateFollowSkills = normalizedSkillList(template.FollowSkills);
  let followSkills = normalizedSkillList(pet && pet.followSkills);
  // Older activation/promotion handlers mistakenly persisted the default
  // attack list as the follow/passive list. Repair that shape on read while
  // leaving any deliberate learned-skill selection untouched.
  if (!followSkills.length || (templateFollowSkills.length
    && followSkills.join(',') === defaultSkills.join(','))) {
    followSkills = templateFollowSkills;
  }

  const templateChangeSkills = normalizedSkillList(template.ChangeSkills);
  let changeSkills = normalizedSkillList(pet && pet.changeSkills);
  if (!changeSkills.length) changeSkills = templateChangeSkills;
  const skillRows = skillTemplates(options);
  const activeSkills = changeSkills.filter((id) => Number(skillRows.get(id)?.UseWay) === 1);
  const passiveSkills = changeSkills.filter((id) => Number(skillRows.get(id)?.UseWay) === 2);
  const activeSonTypes = [...new Set(activeSkills
    .map((id) => integer(skillRows.get(id)?.SonType)).filter((id) => id > 0))];
  const fastKeyText = String(pet && pet.fastKey || '').trim();
  const selectedFastKey = new Set();
  const fastKey = fastKeyText
    ? fastKeyText.split(/[,|;]/).slice(0, SYLPH_FAST_SKILL_SLOT_COUNT).map((field) => {
      const slot = field.trim() ? integer(field, -1) : -1;
      if (slot < 1 || !activeSonTypes.includes(slot) || selectedFastKey.has(slot)) return -1;
      selectedFastKey.add(slot);
      return slot;
    })
    : activeSonTypes.slice(0, SYLPH_FAST_SKILL_SLOT_COUNT);
  while (fastKey.length < SYLPH_FAST_SKILL_SLOT_COUNT) fastKey.push(-1);
  return { defaultSkills, followSkills, changeSkills, activeSkills, passiveSkills, fastKey };
}

function templateFastKey(template, options = {}) {
  const skillRows = skillTemplates(options);
  const slots = [...new Set(normalizedSkillList(template && template.ChangeSkills)
    .filter((id) => Number(skillRows.get(id)?.UseWay) === 1)
    .map((id) => integer(skillRows.get(id)?.SonType))
    .filter((id) => id > 0))].slice(0, SYLPH_FAST_SKILL_SLOT_COUNT);
  while (slots.length < SYLPH_FAST_SKILL_SLOT_COUNT) slots.push(-1);
  return `${slots.join(',')},`;
}

function repairStoredPetSkills(pet, options = {}) {
  if (!pet) return false;
  const profile = petSkillProfile(pet, options);
  const template = petTemplates(options).get(integer(pet.templateId)) || {};
  const defaultSkills = normalizedSkillList(template.DefaultSkills);
  let changed = false;
  const storedFollowSkills = normalizedSkillList(pet.followSkills);
  if (!storedFollowSkills.length || (profile.followSkills.length
    && storedFollowSkills.join(',') === defaultSkills.join(','))) {
    const next = profile.followSkills.join(',');
    if (String(pet.followSkills || '') !== next) { pet.followSkills = next; changed = true; }
  }
  if (!normalizedSkillList(pet.changeSkills).length && profile.changeSkills.length) {
    pet.changeSkills = profile.changeSkills.join(',');
    changed = true;
  }
  const nextFastKey = `${profile.fastKey.join(',')},`;
  if (String(pet.fastKey || '') !== nextFastKey) { pet.fastKey = nextFastKey; changed = true; }
  return changed;
}

function normalizedSylphs(gameState) {
  const source = Array.isArray(gameState && gameState.sylphs) ? gameState.sylphs : [];
  const seen = new Set();
  return source.map((entry) => {
    const petId = positive(entry && entry.petId);
    const templateId = positive(entry && entry.templateId);
    if (!petId || !templateId || seen.has(petId)) return null;
    seen.add(petId);
    const pet = { ...(entry || {}), petId, templateId };
    for (const field of [...POTENTIAL_FIELDS, ...POTENTIAL_ATTRIBUTE_FIELDS]) {
      pet[field] = positive(pet[field]);
    }
    pet.quality = Math.max(1, positive(pet.quality, 1));
    pet.curGrade = Math.max(1, positive(pet.curGrade, 1));
    pet.curGp = positive(pet.curGp);
    pet.curQualityGp = positive(pet.curQualityGp);
    pet.followSkills = normalizedSkillList(pet.followSkills).join(',');
    pet.changeSkills = normalizedSkillList(pet.changeSkills).join(',');
    pet.fastKey = String(pet.fastKey || '');
    pet.petName = String(pet.petName || '');
    return pet;
  }).filter(Boolean);
}

function findPet(pets, petId) {
  const wanted = integer(petId, -1);
  return wanted > 0 ? pets.find((entry) => entry.petId === wanted) || null : null;
}

function petName(pet, templates) {
  const row = templates.get(integer(pet && pet.templateId));
  return String(pet && pet.petName || row && (row.TemplateName_en || row.TemplateName) || 'Sylph');
}

function sylphFightingCapacity(pet, template, aptitude, equipment = {}) {
  const grade = positive(pet && (pet.curGrade || pet.grade), 1);
  const growthRate = positive(pet && pet.growthRate, positive(template && template.GrowthRate));
  const gradeGrowth = Math.floor((grade - 1) * growthRate / 80);
  const strength = positive(pet && pet.power,
    positive(template && template.Power) + gradeGrowth);
  const intellect = positive(pet && pet.intel,
    positive(template && template.Intel) + gradeGrowth);
  const stamina = positive(pet && pet.physi,
    positive(template && template.Physi) + gradeGrowth);
  const armor = positive(pet && pet.armor,
    positive(template && template.Armor) + gradeGrowth);
  const powerApt = positive(pet && pet.powerApti, aptitude('PowerApt'));
  const intelApt = positive(pet && pet.intelApti, aptitude('IntelApt'));
  const physiApt = positive(pet && pet.physiApti, aptitude('PhysiApt'));
  const armorApt = positive(pet && pet.armorApti, aptitude('ArmorApt'));
  const magicAttack = Math.floor(1.8 * intellect * intelApt / 1000)
    + positive(equipment.bagMagicattack);
  const magicDefense = Math.floor((0.9 * armor * armorApt + 0.9 * intellect * intelApt) / 1000)
    + positive(equipment.bagMagicdefence);
  const physicalAttack = Math.floor(1.8 * strength * powerApt / 1000)
    + positive(equipment.bagAttack);
  const physicalDefense = Math.floor((0.9 * armor * armorApt + 0.9 * strength * powerApt) / 1000)
    + positive(equipment.bagDefence);
  const hp = Math.floor(6 * stamina * physiApt / 1000) + positive(template && template.InitHp)
    + positive(equipment.bagLiving);
  // The 4.1.7.0 client fallback omits bag stats, but the server's supplied
  // fightingCapacity is authoritative. The local server supplies that value,
  // so include the same equipment totals exposed in the Sylph battle stats.
  return Math.ceil(700 + magicAttack + magicDefense + physicalAttack + physicalDefense + hp / 5);
}

function petEquipmentBonuses(pet, options = {}) {
  const state = options.account && options.account.gameState || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const templates = itemTemplates(options);
  const dropRows = Array.isArray(options.petEquipDropRows) ? options.petEquipDropRows : [];
  const attrRows = Array.isArray(options.petEquipAttrRows) ? options.petEquipAttrRows : [];
  const entryRows = Array.isArray(options.petEquipAddRows) ? options.petEquipAddRows : [];
  const artifactRows = Array.isArray(options.petArtifactPropertyRows) ? options.petArtifactPropertyRows : [];
  const petTemplate = petTemplates(options).get(integer(pet && pet.templateId)) || {};
  const totals = { 1: 0, 2: 0, 3: 0, 4: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 };
  const artifactTotals = { attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, hp: 0 };
  const entryRates = {};
  const addLines = (text, groupId, strengthenGrade) => {
    for (const rawLine of String(text || '').split(';')) {
      const [idText, valueText] = rawLine.split(':');
      const attributeId = integer(idText);
      const value = positive(valueText);
      if (!Object.hasOwn(totals, attributeId)) continue;
      const dropTemplates = dropRows.filter((row) => integer(row.DropId) === integer(groupId))
        .map((row) => attrRows.find((attr) => integer(attr.TemplateId) === integer(row.ItemId)))
        .filter((attr) => attr && integer(attr.AttributeId) === attributeId);
      const growth = positive(dropTemplates[0] && dropTemplates[0].StrengthenGrow);
      totals[attributeId] += value + growth * positive(strengthenGrade);
    }
  };
  for (const item of inventory) {
    if (integer(item && item.bagType) !== 28 || integer(item && item.objectId) !== integer(pet && pet.petId)) continue;
    const itemTemplate = templates.get(integer(item.templateId));
    if (itemTemplate && integer(itemTemplate.MasterType) === 1 && integer(itemTemplate.SonType) === 120) {
      const property = artifactRows.find((row) => integer(row.ItemId) === integer(item.templateId));
      if (property) {
        // The client reads Blessing from the five native randomSkill fields.
        // Release Max* values describe the range, not an unidentified item's
        // current bonus; defaulting to them made every equipped artifact look
        // fully appraised even while its client-side bars were still zero.
        const value = (randomSkillField, legacyField) => {
          const stored = Number(item[randomSkillField]);
          if (Number.isFinite(stored) && stored > 0) return Math.floor(stored);
          const legacy = Number(item[legacyField]);
          return Number.isFinite(legacy) && legacy > 0 ? Math.floor(legacy) : 0;
        };
        const attack = value('randomSkill_1', 'artifactAtk');
        const magicAttack = value('randomSkill_2', 'artifactMat');
        const defence = value('randomSkill_3', 'artifactDef');
        const magicDefence = value('randomSkill_4', 'artifactMdf');
        const hp = value('randomSkill_5', 'artifactHp');
        totals[6] += attack;
        totals[7] += defence;
        totals[8] += magicAttack;
        totals[9] += magicDefence;
        totals[10] += hp;
        artifactTotals.attack += attack;
        artifactTotals.magicAttack += magicAttack;
        artifactTotals.defence += defence;
        artifactTotals.magicDefence += magicDefence;
        artifactTotals.hp += hp;
      }
      continue;
    }
    if (!itemTemplate || integer(itemTemplate.MasterType) !== 5) continue;
    addLines(item.masterAttr, itemTemplate.Property1, item.strengthenGrade);
    addLines(item.sonAttr, itemTemplate.Property2, item.strengthenGrade);
    const entry = entryRows.find((row) => integer(row.TemplateId) === integer(item.entryId)
      && integer(row.AddGroup) === integer(itemTemplate.Property4));
    if (entry) {
      const [attribute, amount] = String(entry.AddType || '').split(',').map((part) => integer(part));
      if (attribute >= 1001 && attribute <= 1010) entryRates[attribute] = positive(entryRates[attribute]) + positive(amount);
    }
  }
  const base = {
    power: positive(pet && pet.power, positive(petTemplate.Power)),
    armor: positive(pet && pet.armor, positive(petTemplate.Armor)),
    intellect: positive(pet && pet.intel, positive(petTemplate.Intel)),
    physique: positive(pet && pet.physi, positive(petTemplate.Physi)),
  };
  const pct = (id, value) => Math.floor(value * positive(entryRates[id]) / 10_000);
  const power = base.power + totals[1] + pct(1001, base.power);
  const armor = base.armor + totals[2] + pct(1002, base.armor);
  const intellect = base.intellect + totals[3] + pct(1003, base.intellect);
  const physique = base.physique + totals[4] + pct(1004, base.physique);
  const aptitude = (field) => {
    const value = petTemplate[field];
    return positive(pet && pet[`${field === 'PowerApt' ? 'power' : field === 'IntelApt' ? 'intel'
      : field === 'PhysiApt' ? 'physi' : 'armor'}Apti`], Array.isArray(value)
      ? positive(value[0]) : positive(String(value == null ? '' : value).split(/[|,;]/)[0]));
  };
  const powerApt = aptitude('PowerApt');
  const armorApt = aptitude('ArmorApt');
  const intelApt = aptitude('IntelApt');
  const physiApt = aptitude('PhysiApt');
  const original = {
    attack: Math.floor(1.8 * base.power * powerApt / 1000),
    defence: Math.floor((0.9 * base.armor * armorApt + 0.9 * base.power * powerApt) / 1000),
    magicAttack: Math.floor(1.8 * base.intellect * intelApt / 1000),
    magicDefence: Math.floor((0.9 * base.armor * armorApt + 0.9 * base.intellect * intelApt) / 1000),
    living: Math.floor(6 * base.physique * physiApt / 1000),
  };
  const attack = Math.floor(1.8 * power * powerApt / 1000);
  const defence = Math.floor((0.9 * armor * armorApt + 0.9 * power * powerApt) / 1000);
  const magicAttack = Math.floor(1.8 * intellect * intelApt / 1000);
  const magicDefence = Math.floor((0.9 * armor * armorApt + 0.9 * intellect * intelApt) / 1000);
  const living = Math.floor(6 * physique * physiApt / 1000);
  return {
    bagAttack: Math.max(0, attack - original.attack + totals[6] + pct(1006, original.attack + totals[6])),
    bagDefence: Math.max(0, defence - original.defence + totals[7] + pct(1007, original.defence + totals[7])),
    bagMagicattack: Math.max(0, magicAttack - original.magicAttack + totals[8] + pct(1008, original.magicAttack + totals[8])),
    bagMagicdefence: Math.max(0, magicDefence - original.magicDefence + totals[9] + pct(1009, original.magicDefence + totals[9])),
    bagLiving: Math.max(0, living - original.living + totals[10] + pct(1010, original.living + totals[10])),
    artifactAttack: artifactTotals.attack,
    artifactMagicAttack: artifactTotals.magicAttack,
    artifactDefence: artifactTotals.defence,
    artifactMagicDefence: artifactTotals.magicDefence,
    artifactHp: artifactTotals.hp,
  };
}

function randomInteger(minInclusive, maxExclusive, options = {}) {
  const min = integer(minInclusive);
  const max = integer(maxExclusive);
  if (max <= min) return min;
  const supplied = options.randomInt;
  const value = typeof supplied === 'function'
    ? Number(supplied(min, max))
    : min + Math.floor(Math.random() * (max - min));
  return Math.min(max - 1, Math.max(min, Number.isFinite(value) ? Math.floor(value) : min));
}

function artifactRows(options = {}) {
  return Array.isArray(options.petArtifactPropertyRows) ? options.petArtifactPropertyRows : [];
}

function artifactItemTemplate(item, templates) {
  const template = templates.get(integer(item && item.templateId));
  return template && integer(template.MasterType) === 1 && integer(template.SonType) === 120
    ? template : null;
}

function artifactBagItem(inventory, bagType, objectId, pos) {
  return inventory.find((item) => integer(item && item.bagType, PLAYER_BAG_TYPE) === bagType
    && integer(item && item.objectId) === objectId
    && integer(item && item.pos, -1) === pos);
}

function artifactIsIdentified(item) {
  return ARTIFACT_BLESSING_FIELDS.some(([, field]) => positive(item && item[field]) > 0);
}

function applyPetArtifactAppraisal(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState;
  const inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((item) => ({ ...item }));
  const bagPos = integer(request && request.bagPos, -1);
  if (bagPos < 0) return { ok: false, reason: 'invalid-artifact-position' };
  const item = artifactBagItem(inventory, PLAYER_BAG_TYPE, 0, bagPos);
  const templates = itemTemplates(options);
  if (!item || !artifactItemTemplate(item, templates)) {
    return { ok: false, reason: 'artifact-not-in-player-bag' };
  }
  const property = artifactRows(options)
    .find((row) => integer(row && row.ItemId) === integer(item.templateId));
  if (!property) return { ok: false, reason: 'artifact-property-missing' };
  if (artifactIsIdentified(item)) return { ok: false, reason: 'artifact-already-identified' };

  const goldCost = positive(property.ActiveGold);
  const gold = positive(state.gold);
  if (gold < goldCost) return { ok: false, reason: 'insufficient-gold', goldCost };
  for (const [propertySuffix, skillField] of ARTIFACT_BLESSING_FIELDS) {
    const maximum = positive(property[`Max${propertySuffix}`]);
    const minimum = Math.min(maximum, positive(property[`Min${propertySuffix}`]));
    item[skillField] = maximum > 0
      ? randomInteger(minimum, maximum + 1, options)
      : 0;
  }
  account.gameState = {
    ...state,
    inventory,
    gold: gold - goldCost,
  };
  return {
    ok: true,
    changed: true,
    inventoryChanged: true,
    goldChanged: true,
    goldSpent: goldCost,
    bagPos,
    templateId: integer(item.templateId),
    blessing: ARTIFACT_BLESSING_FIELDS.map(([, field]) => positive(item[field])),
  };
}

function weightedArtifactTemplate(rows, level, options = {}) {
  const templates = itemTemplates(options);
  const candidates = rows.filter((row) => integer(row && row.Level) === level
    && positive(row && row.ReforgeObtainWeight) > 0
    && artifactItemTemplate({ templateId: row.ItemId }, templates));
  const totalWeight = candidates.reduce((sum, row) => sum + positive(row.ReforgeObtainWeight), 0);
  if (!totalWeight) return 0;
  let roll = randomInteger(1, totalWeight + 1, options);
  for (const row of candidates) {
    roll -= positive(row.ReforgeObtainWeight);
    if (roll <= 0) return integer(row.ItemId);
  }
  return integer(candidates[candidates.length - 1].ItemId);
}

function applyPetArtifactReforge(account, request, options = {}) {
  if (!account || !account.gameState) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState;
  const inventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((item) => ({ ...item }));
  const sourcePos = integer(request && request.holePos, -1);
  const fodderPos = integer(request && request.bagPos, -1);
  const sourceObjectId = positive(request && request.srcItemid);
  const fodderObjectId = positive(request && request.desItemid);
  if (sourcePos < 0 || fodderPos < 0 || fodderObjectId !== 0) {
    return { ok: false, reason: 'invalid-artifact-selection' };
  }
  const sourceBagType = sourceObjectId > 0 ? SYLPH_ARTIFACT_BAG_TYPE : PLAYER_BAG_TYPE;
  const fodderBagType = fodderObjectId > 0 ? SYLPH_ARTIFACT_BAG_TYPE : PLAYER_BAG_TYPE;
  const source = artifactBagItem(inventory, sourceBagType, sourceObjectId, sourcePos);
  const fodder = artifactBagItem(inventory, fodderBagType, fodderObjectId, fodderPos);
  const templates = itemTemplates(options);
  if (!source || !fodder || source === fodder
    || !artifactItemTemplate(source, templates) || !artifactItemTemplate(fodder, templates)) {
    return { ok: false, reason: 'artifact-selection-missing' };
  }
  const rows = artifactRows(options);
  const sourceProperty = rows.find((row) => integer(row && row.ItemId) === integer(source.templateId));
  const fodderProperty = rows.find((row) => integer(row && row.ItemId) === integer(fodder.templateId));
  if (!sourceProperty || !fodderProperty) return { ok: false, reason: 'artifact-property-missing' };
  const sourceLevel = positive(sourceProperty.Level);
  const fodderLevel = positive(fodderProperty.Level);
  if (!sourceLevel || !fodderLevel || Math.abs(sourceLevel - fodderLevel) > 1) {
    return { ok: false, reason: 'artifact-level-mismatch' };
  }

  const topProperty = sourceLevel >= fodderLevel ? sourceProperty : fodderProperty;
  const resultLevel = positive(topProperty.Level);
  const upgradeChance = sourceLevel === fodderLevel
    ? positive(sourceProperty.UpgradeRandom1)
    : positive(topProperty.UpgradeRandom2);
  const diamondCost = positive(topProperty.ReforgeDiamond);
  const balens = positive(state.balens ?? state.point);
  if (balens < diamondCost) {
    return { ok: false, reason: 'insufficient-balens', diamondCost };
  }

  const upgraded = randomInteger(0, 100, options) < upgradeChance;
  const resultTemplateId = weightedArtifactTemplate(rows, resultLevel + Number(upgraded), options);
  if (!resultTemplateId) return { ok: false, reason: 'artifact-result-table-missing' };

  const nextInventory = inventory.filter((item) => item !== source && item !== fodder);
  const bagCapacity = Math.max(1, positive(options.playerBagCapacity, 100));
  const occupied = new Set(nextInventory
    .filter((item) => integer(item && item.bagType, PLAYER_BAG_TYPE) === PLAYER_BAG_TYPE
      && integer(item && item.objectId) === 0)
    .map((item) => integer(item && item.pos, -1)));
  let resultPos = 0;
  while (resultPos < bagCapacity && occupied.has(resultPos)) resultPos += 1;
  if (resultPos >= bagCapacity) return { ok: false, reason: 'player-bag-full' };

  const resultItem = {
    id: inventory.reduce((max, item) => Math.max(max, positive(item && item.id)), 0) + 1,
    templateId: resultTemplateId,
    pos: resultPos,
    bagType: PLAYER_BAG_TYPE,
    objectId: 0,
    count: 1,
    bind: Boolean(source.bind || fodder.bind),
    randomSkill_1: 0,
    randomSkill_2: 0,
    randomSkill_3: 0,
    randomSkill_4: 0,
    randomSkill_5: 0,
  };
  nextInventory.push(resultItem);
  account.gameState = {
    ...state,
    inventory: nextInventory,
    balens: balens - diamondCost,
    ...(state.point !== undefined ? { point: balens - diamondCost } : {}),
  };
  return {
    ok: true,
    changed: true,
    inventoryChanged: true,
    currencyChanged: true,
    balensSpent: diamondCost,
    composeResult: true,
    composeTemplateId: resultTemplateId,
    resultLevel: resultLevel + Number(upgraded),
    upgraded,
    consumedItemIds: [positive(source.id), positive(fodder.id)],
  };
}

function initializeSylphEquipmentAttributes(account, options = {}) {
  const inventory = account && account.gameState && account.gameState.inventory;
  if (!Array.isArray(inventory)) return false;
  let changed = false;
  const templates = itemTemplates(options);
  // Sylph equipment granted via admin/mail lands in the main bag (1), but
  // the Equipar tab only reads the Sylph equipment bag (27), so granted
  // gear never appears for equipping. Move it into bag 27 here (this runs
  // whenever the Sylph panel is opened) so it shows up ready to equip.
  const PET_EQUIPMENT_BAG_TYPE = 27;
  const usedPositions = new Set(inventory
    .filter((entry) => integer(entry && entry.bagType) === PET_EQUIPMENT_BAG_TYPE)
    .map((entry) => integer(entry && entry.pos, -1)));
  let nextPos = 0;
  const nextFreePosition = () => {
    while (usedPositions.has(nextPos)) nextPos += 1;
    const pos = nextPos;
    usedPositions.add(pos);
    nextPos += 1;
    return pos;
  };
  for (const item of inventory) {
    if (integer(item && item.bagType, 1) !== 1 || positive(item && item.count) <= 0) continue;
    const template = templates.get(integer(item.templateId));
    if (!template || integer(template.MasterType) !== 5) continue;
    item.bagType = PET_EQUIPMENT_BAG_TYPE;
    item.objectId = 0;
    item.pos = nextFreePosition();
    changed = true;
  }
  for (const item of inventory) {
    if (![27, 28].includes(integer(item && item.bagType)) || positive(item && item.count) <= 0) continue;
    const template = templates.get(integer(item.templateId));
    if (!template || integer(template.MasterType) !== 5) continue;
    if (!item.masterAttr || !item.sonAttr) {
      const rolled = rollPetEquipmentAttributes(template, options);
      if (!item.masterAttr) item.masterAttr = rolled.masterAttr;
      if (!item.sonAttr) item.sonAttr = rolled.sonAttr;
      changed = true;
    }
    const masterAttr = withPetEquipmentAttributeGrowth(item.masterAttr, template.Property1, options);
    const sonAttr = withPetEquipmentAttributeGrowth(item.sonAttr, template.Property2, options);
    if (masterAttr !== String(item.masterAttr || '')) {
      item.masterAttr = masterAttr;
      changed = true;
    }
    if (sonAttr !== String(item.sonAttr || '')) {
      item.sonAttr = sonAttr;
      changed = true;
    }
  }
  return changed;
}

function petInfo(pet, options = {}) {
  const templates = petTemplates(options);
  const template = templates.get(integer(pet && pet.templateId)) || {};
  const skillProfile = petSkillProfile(pet, options);
  const aptitude = (name) => {
    const value = template[name];
    if (Array.isArray(value)) return positive(value[0]);
    const parsed = String(value == null ? '' : value).split(/[|,;]/)[0];
    return positive(parsed);
  };
  const potentials = POTENTIAL_FIELDS.map((field) => positive(pet && pet[field]));
  const equipment = petEquipmentBonuses(pet, options);
  const potentialAttributes = POTENTIAL_ATTRIBUTE_FIELDS.map((field, index) =>
    positive(pet && pet[field], potentials[index]));
  return {
    petId: positive(pet && pet.petId),
    templateId: positive(pet && pet.templateId),
    petName: petName(pet, templates),
    curGp: positive(pet && pet.curGp),
    curGrade: Math.max(1, positive(pet && pet.curGrade, 1)),
    power: positive(pet && pet.power, positive(template.Power)),
    intel: positive(pet && pet.intel, positive(template.Intel)),
    physi: positive(pet && pet.physi, positive(template.Physi)),
    armor: positive(pet && pet.armor, positive(template.Armor)),
    remainPoints: positive(pet && pet.remainPoints),
    addPowerApti: positive(pet && pet.addPowerApti),
    addIntelApti: positive(pet && pet.addIntelApti),
    addPhysiApti: positive(pet && pet.addPhysiApti),
    addArmorApti: positive(pet && pet.addArmorApti),
    powerApti: positive(pet && pet.powerApti, aptitude('PowerApt')),
    intelApti: positive(pet && pet.intelApti, aptitude('IntelApt')),
    physiApti: positive(pet && pet.physiApti, aptitude('PhysiApt')),
    armorApti: positive(pet && pet.armorApti, aptitude('ArmorApt')),
    curQualityGp: positive(pet && pet.curQualityGp),
    growthRate: positive(pet && pet.growthRate, positive(template.GrowthRate)),
    maxHp: positive(pet && pet.maxHp, positive(template.InitHp)),
    fireResi: positive(pet && pet.fireResi, positive(template.FireResi)),
    waterResi: positive(pet && pet.waterResi, positive(template.WaterResi)),
    electResi: positive(pet && pet.electResi, positive(template.ElectResi)),
    windResi: positive(pet && pet.windResi, positive(template.WindResi)),
    darkResi: positive(pet && pet.darkResi, positive(template.DarkResi)),
    lightResi: positive(pet && pet.lightResi, positive(template.LightResi)),
    followSkills: skillProfile.followSkills.join(','),
    changeSkills: skillProfile.changeSkills.join(','),
    chaSkillIndexs: String(pet && pet.chaSkillIndexs || ''),
    isFight: Boolean(pet && pet.isFight),
    isPractice: false,
    isBind: Boolean(pet && pet.isBind),
    totalGp: positive(pet && pet.totalGp),
    fightingCapacity: sylphFightingCapacity(pet, template, aptitude, equipment),
    isDel: false,
    quality: Math.max(1, positive(pet && pet.quality, positive(template.Quality, 1))),
    isGuard: Boolean(pet && pet.isGuard),
    fastKey: skillProfile.fastKey.length ? `${skillProfile.fastKey.join(',')},` : '',
    initQuality: Math.max(1, positive(pet && pet.initQuality, positive(template.Quality, 1))),
    isLocked: Boolean(pet && pet.isLocked),
    bagAttack: equipment.bagAttack,
    bagDefence: equipment.bagDefence,
    bagMagicattack: equipment.bagMagicattack,
    bagMagicdefence: equipment.bagMagicdefence,
    bagLiving: equipment.bagLiving,
    remotePetSkillIndexs: String(pet && pet.remotePetSkillIndexs || ''),
    remoteHp: positive(pet && pet.remoteHp),
    isRemote: false,
    remoteDie: false,
    skillIndex: positive(pet && pet.skillIndex),
    isActiveSecond: Boolean(pet && pet.isActiveSecond),
    totalQualityGp: positive(pet && pet.totalQualityGp),
    atkpotential: potentials[0],
    matpotential: potentials[1],
    defpotential: potentials[2],
    mdfpotential: potentials[3],
    hppotential: potentials[4],
    atkpotentialAtr: potentialAttributes[0],
    matpotentialAtr: potentialAttributes[1],
    defpotentialAtr: potentialAttributes[2],
    mdfpotentialAtr: potentialAttributes[3],
    hppotentialAtr: potentialAttributes[4],
    atkbeneAtr: equipment.artifactAttack,
    matbeneAtr: equipment.artifactMagicAttack,
    defbeneAtr: equipment.artifactDefence,
    mdfbeneAtr: equipment.artifactMagicDefence,
    hpbeneAtr: equipment.artifactHp,
  };
}

function playerPetPayload(account, options = {}) {
  const state = account && account.gameState || {};
  const pets = normalizedSylphs(state);
  const petInfoList = pets.map((pet) => petInfo(pet, { ...options, account }));
  // PlayerManager applies op=0 as a full snapshot, but it removes absent pets
  // only when the snapshot contains an explicit isDel tombstone. Sylph Resolve
  // otherwise leaves the removed pet in the client's model, so duplicate-type
  // detection immediately opens the keep-selection panel again.
  const ownedPetIds = new Set(pets.map((pet) => pet.petId));
  const removedPetIds = [...new Set((Array.isArray(options.removedPetIds) ? options.removedPetIds : [])
    .map((value) => positive(value)))]
    .filter((petId) => petId > 0 && !ownedPetIds.has(petId));
  for (const petId of removedPetIds) petInfoList.push({ petId, isDel: true });
  return {
    userId: positive(account && account.userId),
    nickName: String(account && account.nickName || ''),
    petInfo: petInfoList,
    order: 0,
    chaPos: String(state.petChallengeFormation || ''),
    score: 0,
    petCount: Math.max(pets.length, positive(state.sylphCapacity || state.petMaxCount, 10)),
    op: 0,
    fightIndex: String(state.petChallengeFightIndex || ''),
  };
}

function applySylphChallengeFormation(account, request) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const pets = normalizedSylphs(state);
  const chaPos = String(request && request.chaPos || '').trim();
  const fightIndex = String(request && request.fightIndex || '').trim();
  const positions = chaPos ? chaPos.split(',') : [];
  // The shipped challenge panel stores six pet IDs in order. Zero and empty
  // slots are valid; every occupied slot must reference an owned Sylph.
  if (positions.length > 6 || positions.some((entry) => !/^-?\d+$/.test(entry))) {
    return { ok: false, reason: 'invalid-sylph-challenge-formation' };
  }
  const ids = positions.map((entry) => integer(entry));
  if (ids.some((id) => id < -1)) {
    return { ok: false, reason: 'invalid-sylph-challenge-formation' };
  }
  const occupiedIds = ids.filter((id) => id > 0);
  if (new Set(occupiedIds).size !== occupiedIds.length
    || occupiedIds.some((id) => !pets.some((pet) => integer(pet.petId) === id))) {
    return { ok: false, reason: 'invalid-sylph-challenge-formation' };
  }
  if (fightIndex && !/^-?\d+(,-?\d+)*$/.test(fightIndex)) {
    return { ok: false, reason: 'invalid-sylph-challenge-formation' };
  }
  account.gameState = {
    ...state,
    petChallengeFormation: chaPos,
    petChallengeFightIndex: fightIndex,
    sylphs: pets,
  };
  return { ok: true, chaPos, fightIndex };
}

function applySylphChallengeSkills(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const pets = normalizedSylphs(state);
  const pet = findPet(pets, request && request.petId);
  if (!pet) return { ok: false, reason: 'sylph-not-found', petId: integer(request && request.petId) };
  repairStoredPetSkills(pet, options);
  const raw = String(request && request.chaSkillIndexs || '').trim();
  if (!raw) {
    pet.chaSkillIndexs = '';
  } else {
    const fields = raw.split(',');
    if (fields[fields.length - 1] === '') fields.pop();
    if (fields.length !== 3 || fields.some((field) => !/^-?\d+$/.test(field))) {
      return { ok: false, reason: 'invalid-sylph-challenge-skills', petId: pet.petId };
    }
    const indices = fields.map((field) => integer(field, -2));
    const learnedSkills = normalizedSkillList(pet.changeSkills);
    if (indices.some((index) => index < -1 || index >= learnedSkills.length)
      || new Set(indices.filter((index) => index >= 0)).size !== indices.filter((index) => index >= 0).length) {
      return { ok: false, reason: 'invalid-sylph-challenge-skills', petId: pet.petId };
    }
    pet.chaSkillIndexs = `${indices.join(',')},`;
  }
  account.gameState = { ...state, sylphs: pets };
  return { ok: true, petId: pet.petId, chaSkillIndexs: pet.chaSkillIndexs };
}

function detailPayload(account, pet, options = {}) {
  const state = account && account.gameState || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const ownerId = positive(pet && pet.petId);
  const items = inventory.filter((entry) => integer(entry && entry.bagType) === 28
    && integer(entry && entry.objectId) === ownerId && positive(entry && entry.count) > 0);
  return {
    petmsg: {
      ...playerPetPayload(account, options),
      petInfo: [petInfo(pet, { ...options, account })],
    },
    item: items.map((entry) => ({
      id: positive(entry.id),
      templateId: positive(entry.templateId),
      pos: positive(entry.pos),
      exist: true,
      objectId: ownerId,
      bagType: 28,
      bind: Boolean(entry.bind),
      used: Boolean(entry.used),
      validDate: positive(entry.validDate),
      beginDate: String(entry.beginDate || ''),
      count: positive(entry.count),
      strengthenGrade: positive(entry.strengthenGrade),
      masterAttr: String(entry.masterAttr || ''),
      sonAttr: String(entry.sonAttr || ''),
      suitId: positive(entry.suitId),
      entryId: positive(entry.entryId),
    })),
  };
}

function firstInventoryPosition(inventory, templateId) {
  return (Array.isArray(inventory) ? inventory : []).find((entry) =>
    integer(entry && entry.templateId) === integer(templateId)
      && integer(entry && entry.bagType, 1) === 1
      && integer(entry && entry.objectId) === 0
      && positive(entry && entry.count) > 0) || null;
}

function consumeTemplate(inventory, templateId, count) {
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  let remaining = positive(count);
  for (let index = 0; index < next.length && remaining > 0; index += 1) {
    const entry = next[index];
    if (integer(entry.templateId) !== integer(templateId)
      || integer(entry.bagType, 1) !== 1 || integer(entry.objectId) !== 0) continue;
    const used = Math.min(remaining, positive(entry.count));
    entry.count = positive(entry.count) - used;
    remaining -= used;
  }
  if (remaining > 0) return null;
  return next.filter((entry) => positive(entry.count) > 0);
}

function consumeTemplateUpTo(inventory, templateId, count) {
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  let remaining = positive(count);
  for (const entry of next) {
    if (integer(entry.templateId) !== integer(templateId)
      || integer(entry.bagType, 1) !== 1 || integer(entry.objectId) !== 0) continue;
    const used = Math.min(remaining, positive(entry.count));
    entry.count = positive(entry.count) - used;
    remaining -= used;
    if (!remaining) break;
  }
  return next.filter((entry) => positive(entry.count) > 0);
}

function sylphSoulCrystalCount(inventory) {
  return (Array.isArray(inventory) ? inventory : []).reduce((sum, entry) =>
    sum + (integer(entry && entry.templateId) === -910
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0
      ? positive(entry && entry.count) : 0), 0);
}

function addSylphSoulCrystals(inventory, amount, options = {}) {
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const template = itemTemplates(options).get(-910) || {};
  const maxStack = Math.max(1, positive(template.MaxCount, 10000000));
  const capacity = Math.max(1, positive(options.playerBagCapacity, 100));
  const maxItemId = next.reduce((max, entry) => Math.max(max, positive(entry && entry.id)), 0);
  let nextItemId = maxItemId + 1;
  let remaining = positive(amount);
  for (const entry of next) {
    if (integer(entry.templateId) !== -910
      || integer(entry.bagType, 1) !== 1 || integer(entry.objectId) !== 0) continue;
    const added = Math.min(remaining, Math.max(0, maxStack - positive(entry.count)));
    entry.count = positive(entry.count) + added;
    remaining -= added;
    if (!remaining) return next;
  }
  const occupied = new Set(next.filter((entry) => integer(entry.bagType, 1) === 1
    && integer(entry.objectId) === 0).map((entry) => integer(entry.pos, -1)));
  while (remaining > 0) {
    let position = 0;
    while (position < capacity && occupied.has(position)) position += 1;
    if (position >= capacity) return null;
    const count = Math.min(remaining, maxStack);
    next.push({
      id: nextItemId++, templateId: -910, pos: position, bagType: 1, objectId: 0,
      count, bind: false, used: false, strengthenGrade: 0,
    });
    occupied.add(position);
    remaining -= count;
  }
  return next;
}

function addInventoryTemplateItems(inventory, templateId, amount, options = {}) {
  const itemId = positive(templateId);
  let remaining = positive(amount);
  const template = itemTemplates(options).get(itemId);
  if (!itemId || !remaining || !template) return null;

  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const maxStack = Math.max(1, positive(template.MaxCount, 9999));
  const capacity = Math.max(1, positive(options.playerBagCapacity, 100));
  const maxItemId = next.reduce((max, entry) => Math.max(max, positive(entry && entry.id)), 0);
  let nextItemId = maxItemId + 1;
  for (const entry of next) {
    if (integer(entry.templateId) !== itemId
      || integer(entry.bagType, 1) !== 1 || integer(entry.objectId) !== 0) continue;
    const added = Math.min(remaining, Math.max(0, maxStack - positive(entry.count)));
    entry.count = positive(entry.count) + added;
    remaining -= added;
    if (!remaining) return next;
  }

  const occupied = new Set(next.filter((entry) => integer(entry.bagType, 1) === 1
    && integer(entry.objectId) === 0).map((entry) => integer(entry.pos, -1)));
  while (remaining > 0) {
    let position = 0;
    while (position < capacity && occupied.has(position)) position += 1;
    if (position >= capacity) return null;
    const count = Math.min(remaining, maxStack);
    next.push({
      id: nextItemId++, templateId: itemId, pos: position, bagType: 1, objectId: 0,
      count, bind: false, used: false, strengthenGrade: 0,
    });
    occupied.add(position);
    remaining -= count;
  }
  return next;
}

function consumeAtPosition(inventory, position, count, expectedTemplateId) {
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const index = next.findIndex((entry) => integer(entry && entry.pos, -1) === integer(position, -2)
    && integer(entry && entry.bagType, 1) === 1
    && integer(entry && entry.objectId) === 0
    && (expectedTemplateId == null || integer(entry && entry.templateId) === integer(expectedTemplateId)));
  const amount = positive(count);
  if (index < 0 || !amount || positive(next[index].count) < amount) return null;
  next[index].count = positive(next[index].count) - amount;
  return next.filter((entry) => positive(entry.count) > 0);
}

function initializeSylph(petId, template, options = {}) {
  const aptitude = (name) => {
    const value = template[name];
    if (Array.isArray(value)) return positive(value[0]);
    return positive(String(value == null ? '' : value).split(/[|,;]/)[0]);
  };
  return {
    petId,
    templateId: integer(template.TemplateId),
    petName: '',
    curGp: 0,
    curGrade: 1,
    power: positive(template.Power),
    intel: positive(template.Intel),
    physi: positive(template.Physi),
    armor: positive(template.Armor),
    remainPoints: 0,
    addPowerApti: 0,
    addIntelApti: 0,
    addPhysiApti: 0,
    addArmorApti: 0,
    powerApti: aptitude('PowerApt'),
    intelApti: aptitude('IntelApt'),
    physiApti: aptitude('PhysiApt'),
    armorApti: aptitude('ArmorApt'),
    curQualityGp: 0,
    growthRate: positive(template.GrowthRate),
    maxHp: positive(template.InitHp),
    fireResi: positive(template.FireResi),
    waterResi: positive(template.WaterResi),
    electResi: positive(template.ElectResi),
    windResi: positive(template.WindResi),
    darkResi: positive(template.DarkResi),
    lightResi: positive(template.LightResi),
    followSkills: normalizedSkillList(template.FollowSkills).join(','),
    changeSkills: normalizedSkillList(template.ChangeSkills).join(','),
    isFight: false,
    isBind: false,
    totalGp: 0,
    fightingCapacity: 0,
    quality: Math.max(1, positive(template.Quality, 1)),
    initQuality: Math.max(1, positive(template.Quality, 1)),
    fastKey: templateFastKey(template, options),
    skillIndex: 0,
    isActiveSecond: false,
    ...Object.fromEntries(POTENTIAL_FIELDS.map((field) => [field, 0])),
    ...Object.fromEntries(POTENTIAL_ATTRIBUTE_FIELDS.map((field) => [field, 0])),
  };
}

function activateSylphFromSeal(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const bagType = integer(request && request.bagType, 1);
  const position = integer(request && request.pos, -1);
  const count = Math.max(1, positive(request && request.count, 1));
  if (bagType !== 1 || position < 0 || count !== 1) {
    return { ok: false, reason: 'one-seal-at-a-time' };
  }
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const source = inventory.find((entry) => integer(entry && entry.pos, -1) === position
    && integer(entry && entry.bagType, 1) === bagType
    && integer(entry && entry.objectId) === 0
    && positive(entry && entry.count) > 0);
  const itemTemplate = itemTemplates(options).get(integer(source && source.templateId));
  const petTemplateId = integer(itemTemplate && itemTemplate.Property1);
  const petTemplate = petTemplates(options).get(petTemplateId);
  if (!source || !itemTemplate || integer(itemTemplate.MasterType) !== 4
    || integer(itemTemplate.SonType) !== 306 || !petTemplate) {
    return { ok: false, reason: 'invalid-sylph-seal' };
  }
  const requiredGrade = positive(itemTemplate.NeedGrades);
  if (positive(account.grade, 1) < requiredGrade) {
    return { ok: false, reason: 'character-level-too-low', requiredGrade };
  }
  const consumed = consumeAtPosition(inventory, position, 1, integer(itemTemplate.TemplateId));
  if (!consumed) return { ok: false, reason: 'insufficient-count' };
  const pets = normalizedSylphs(state);
  const petId = pets.reduce((max, pet) => Math.max(max, pet.petId), 0) + 1;
  const pet = initializeSylph(petId, petTemplate, options);
  const sylphs = [...pets, pet];
  account.gameState = { ...state, inventory: consumed, sylphs };
  return {
    ok: true,
    resource: 'sylph',
    consumed: 1,
    sylphId: petId,
    templateId: petTemplateId,
    gradeBefore: positive(account.grade, 1),
    gradeAfter: positive(account.grade, 1),
  };
}

function potentialLimits(pet, options = {}) {
  const templates = petTemplates(options);
  const template = templates.get(integer(pet && pet.templateId));
  if (!template) return POTENTIAL_CAP_FIELDS.map(() => 0);
  // This is the same quality-tier lookup used by the bundled Sylph panel.
  const quality = Math.max(1, positive(pet && pet.quality, 1));
  const qualityTier = Math.floor((quality - 1) / 5) + 1;
  const capTemplate = templates.get(integer(template.TemplateId) + qualityTier - integer(template.Quality));
  const source = capTemplate || template;
  return POTENTIAL_CAP_FIELDS.map((field) => positive(source[field]));
}

function rollPotential(pet, crystalId, count, options = {}) {
  const limits = potentialLimits(pet, options);
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const preferred = POTENTIAL_ITEMS.get(integer(crystalId));
  const current = POTENTIAL_FIELDS.map((field) => positive(pet[field]));
  for (let crystal = 0; crystal < count; crystal += 1) {
    let pointsLeft = 5;
    while (pointsLeft > 0) {
      const eligible = current.map((value, index) => ({ index, room: limits[index] - value }))
        .filter((entry) => entry.room > 0);
      if (eligible.length === 0) return { ok: false, reason: 'potential-maxed' };
      let target;
      if (preferred !== undefined && preferred >= 0 && current[preferred] < limits[preferred]) {
        target = preferred;
      } else {
        const totalRoom = eligible.reduce((sum, entry) => sum + entry.room, 0);
        let pick = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * totalRoom;
        target = eligible[0].index;
        for (const entry of eligible) {
          pick -= entry.room;
          if (pick < 0) {
            target = entry.index;
            break;
          }
        }
      }
      const gained = Math.min(pointsLeft, limits[target] - current[target]);
      current[target] += gained;
      pointsLeft -= gained;
    }
  }
  POTENTIAL_FIELDS.forEach((field, index) => {
    pet[field] = current[index];
    // The release client keeps the bar value and the displayed attribute
    // bonus as separate fields. In this local realm potential points grant
    // the matching one-for-one attribute until a release conversion table is
    // available.
    pet[POTENTIAL_ATTRIBUTE_FIELDS[index]] = current[index];
  });
  return { ok: true, limits, potential: current };
}

function composeSylph(pet, pets, inventory, state, options = {}) {
  const templates = petTemplates(options);
  const sourceTemplate = templates.get(pet.templateId);
  if (!sourceTemplate) return { ok: false, reason: 'pet-template-missing' };
  const recipes = Array.isArray(options.composeRows) ? options.composeRows : [];
  const recipe = recipes.find((row) => integer(row.Types) === 7
    && integer(row.Material1) === integer(sourceTemplate.PetType)
    && integer(row.Count1) === integer(sourceTemplate.Property2));
  if (!recipe) return { ok: false, reason: 'conversion-unavailable' };
  if (positive(state.gold) < positive(recipe.NeedGold)) {
    return { ok: false, reason: 'insufficient-gold' };
  }
  let nextInventory = inventory;
  for (let index = 2; index <= 4; index += 1) {
    const materialId = integer(recipe[`Material${index}`]);
    const amount = positive(recipe[`Count${index}`]);
    if (!materialId || !amount) continue;
    if (!itemTemplates(options).has(materialId)) return { ok: false, reason: 'conversion-material-missing' };
    nextInventory = consumeTemplate(nextInventory, materialId, amount);
    if (!nextInventory) return { ok: false, reason: 'insufficient-materials' };
  }
  const target = [...templates.values()].find((row) => integer(row.PetType) === integer(sourceTemplate.PetType)
    && integer(row.Property2) === integer(recipe.NewMaterial)
    && integer(row.Quality) === integer(sourceTemplate.Quality));
  if (!target) return { ok: false, reason: 'conversion-target-missing' };
  const targetSkills = new Set([
    ...normalizedSkillList(target.FollowSkills),
    ...normalizedSkillList(target.ChangeSkills),
  ]);
  const changeSkills = normalizedSkillList(pet.changeSkills)
    .filter((skillId) => targetSkills.has(skillId));
  return {
    ok: true,
    inventory: nextInventory,
    gold: positive(state.gold) - positive(recipe.NeedGold),
    pet: {
      ...pet,
      templateId: integer(target.TemplateId),
      followSkills: normalizedSkillList(target.FollowSkills).join(','),
      changeSkills: changeSkills.join(','),
    },
  };
}

function sylphQualityRows(pet, options = {}) {
  const template = petTemplates(options).get(integer(pet && pet.templateId));
  const tableType = SYLPH_QUALITY_UPGRADE_TYPES[integer(template && template.Property2)];
  if (!tableType) return [];
  return (Array.isArray(options.petQualityUpgradeRows) ? options.petQualityUpgradeRows : [])
    .filter((row) => integer(row.Types) === tableType)
    .sort((left, right) => integer(left.Grades) - integer(right.Grades));
}

function sylphQualityPointsNeeded(pet, rows) {
  const maxGrade = rows.reduce((max, row) => Math.max(max, positive(row.Grades)), 0);
  let grade = Math.max(1, positive(pet && pet.quality, 1));
  let progress = positive(pet && pet.curQualityGp);
  while (grade < maxGrade) {
    const next = rows.find((row) => integer(row.Grades) === grade + 1);
    if (!next || positive(next.Data) > progress) break;
    progress -= positive(next.Data);
    grade += 1;
  }
  let pointsNeeded = 0;
  while (grade < maxGrade) {
    const next = rows.find((row) => integer(row.Grades) === grade + 1);
    if (!next) break;
    pointsNeeded += Math.max(0, positive(next.Data) - progress);
    progress = 0;
    grade += 1;
  }
  return pointsNeeded;
}

function countSylphGrowthStones(inventory, selection) {
  return (Array.isArray(inventory) ? inventory : []).reduce((sum, entry) => {
    const bound = Boolean(entry && entry.bind);
    const selected = selection === 0 || (selection === 1 && bound) || (selection === 2 && !bound);
    return sum + (selected && integer(entry && entry.templateId) === SYLPH_GROWTH_ITEM_ID
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0
      ? positive(entry && entry.count) : 0);
  }, 0);
}

function consumeSylphGrowthStones(inventory, amount, selection) {
  let remaining = positive(amount);
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const candidates = next.filter((entry) => {
    const bound = Boolean(entry && entry.bind);
    const selected = selection === 0 || (selection === 1 && bound) || (selection === 2 && !bound);
    return selected && integer(entry && entry.templateId) === SYLPH_GROWTH_ITEM_ID
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0;
  }).sort((left, right) => Number(Boolean(right.bind)) - Number(Boolean(left.bind))
    || integer(left.pos) - integer(right.pos));
  for (const entry of candidates) {
    const used = Math.min(remaining, positive(entry.count));
    entry.count = positive(entry.count) - used;
    remaining -= used;
    if (!remaining) break;
  }
  return remaining ? null : next.filter((entry) => positive(entry.count) > 0);
}

function spendSylphPoints(state, amount, useBoundPoints) {
  let remaining = positive(amount);
  let balens = positive(state && state.balens);
  const boundField = state && state.boundBalens == null && state.giftToken != null
    ? 'giftToken' : 'boundBalens';
  let boundBalens = positive(state && (state.boundBalens ?? state.giftToken));
  if (useBoundPoints) {
    const boundSpent = Math.min(boundBalens, remaining);
    boundBalens -= boundSpent;
    remaining -= boundSpent;
  }
  if (balens < remaining) return null;
  balens -= remaining;
  return { balens, boundBalens, boundField };
}

function sylphBalanceFields(state, balances) {
  if (!balances) return {};
  const fields = { balens: balances.balens, [balances.boundField]: balances.boundBalens };
  if (state && state.boundBalens !== undefined) fields.boundBalens = balances.boundBalens;
  if (state && state.giftToken !== undefined) fields.giftToken = balances.boundBalens;
  return fields;
}

function currentSylphBalances(state) {
  return {
    balens: positive(state && state.balens),
    boundBalens: positive(state && (state.boundBalens ?? state.giftToken)),
    boundField: state && state.boundBalens == null && state.giftToken != null
      ? 'giftToken' : 'boundBalens',
  };
}

function applySylphGrowth(account, pet, request, pets, inventory, state, options = {}) {
  const rows = sylphQualityRows(pet, options);
  if (!rows.length) return { ok: false, reason: 'sylph-growth-table-missing', opType: 4 };
  const selection = integer(request && request.itemPos, 0);
  if (![0, 1, 2].includes(selection)) {
    return { ok: false, reason: 'invalid-sylph-growth-stone-selection', opType: 4 };
  }
  const payType = integer(request && request.payType);
  if (![0, 1].includes(payType)) return { ok: false, reason: 'invalid-sylph-growth-payment', opType: 4 };
  const requested = Math.max(1, Math.min(99999, positive(request && request.value, 1)));
  const pointsNeeded = sylphQualityPointsNeeded(pet, rows);
  if (pointsNeeded <= 0) return { ok: false, reason: 'sylph-growth-maxed', opType: 4 };
  const attempts = Math.min(requested, Math.ceil(pointsNeeded / SYLPH_GROWTH_POINTS_PER_ITEM));
  const availableStones = countSylphGrowthStones(inventory, selection);
  const stonesUsed = Math.min(attempts, availableStones);
  const paidAttempts = attempts - stonesUsed;
  const pointCost = positive(options.petGrowthPointCost, SYLPH_GROWTH_POINT_COST) * paidAttempts;
  const points = pointCost ? spendSylphPoints(state, pointCost, payType === 0) : {
    ...currentSylphBalances(state),
  };
  if (!points) return { ok: false, reason: 'sylph-growth-stones-or-points-required', opType: 4 };
  const nextInventory = stonesUsed ? consumeSylphGrowthStones(inventory, stonesUsed, selection) : inventory;
  if (!nextInventory) return { ok: false, reason: 'sylph-growth-stones-required', opType: 4 };

  let pointsLeft = Math.min(pointsNeeded, attempts * SYLPH_GROWTH_POINTS_PER_ITEM);
  let grade = Math.max(1, positive(pet.quality, 1));
  let progress = positive(pet.curQualityGp);
  const maxGrade = rows.reduce((max, row) => Math.max(max, positive(row.Grades)), 0);
  while (grade < maxGrade) {
    const next = rows.find((row) => integer(row.Grades) === grade + 1);
    if (!next || positive(next.Data) > progress) break;
    progress -= positive(next.Data);
    grade += 1;
  }
  while (pointsLeft > 0 && grade < maxGrade) {
    const next = rows.find((row) => integer(row.Grades) === grade + 1);
    if (!next) break;
    const required = positive(next.Data);
    const added = Math.min(pointsLeft, Math.max(0, required - progress));
    progress += added;
    pointsLeft -= added;
    if (progress >= required) {
      grade += 1;
      progress = 0;
    }
  }
  pet.quality = grade;
  pet.curQualityGp = progress;
  pet.totalQualityGp = rows.reduce((sum, row) => sum + (integer(row.Grades) <= grade ? positive(row.Data) : 0), 0)
    + progress;
  account.gameState = {
    ...state,
    inventory: nextInventory,
    ...sylphBalanceFields(state, points),
    sylphs: pets,
  };
  return {
    ok: true,
    opType: 4,
    petId: pet.petId,
    inventoryChanged: stonesUsed > 0,
    currencyChanged: pointCost > 0,
    statsChanged: true,
    quality: grade,
    qualityGp: progress,
    growthPointsAdded: Math.min(pointsNeeded, attempts * SYLPH_GROWTH_POINTS_PER_ITEM),
  };
}

function aptitudeMaximum(template, field) {
  const value = template && template[field];
  if (Array.isArray(value)) return positive(value[1], positive(value[0]));
  const parsed = String(value == null ? '' : value).split(/[|,;]/).map((part) => integer(part));
  return positive(parsed[1], positive(parsed[0]));
}

function sylphAptitudeMaximum(pet, template, field, templates) {
  const templateQuality = Math.max(1, positive(template && template.Quality, 1));
  const quality = Math.max(1, positive(pet && pet.quality, templateQuality));
  const band = Math.floor((quality - 1) / 5) + 1;
  const position = (quality % 5 || 5) - 1;
  const templateId = integer(template && template.TemplateId, integer(pet && pet.templateId));
  const rowId = templateId + band - templateQuality;
  const current = templates.get(rowId) || template;
  const next = templates.get(rowId + 1);
  const maximum = aptitudeMaximum(current, field);
  if (!next) return maximum;
  const nextMaximum = aptitudeMaximum(next, field);
  return Math.max(maximum, maximum + Math.floor((nextMaximum - maximum) / 5) * position);
}

function countSylphEnchantStones(inventory, selection) {
  return (Array.isArray(inventory) ? inventory : []).reduce((sum, entry) => {
    const bound = Boolean(entry && entry.bind);
    const selected = selection === 0 || (selection === 1 && bound) || (selection === 2 && !bound);
    return sum + (selected && integer(entry && entry.templateId) === SYLPH_ENCHANT_ITEM_ID
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0
      ? positive(entry && entry.count) : 0);
  }, 0);
}

function consumeSylphEnchantStones(inventory, amount, selection) {
  let remaining = positive(amount);
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const candidates = next.filter((entry) => {
    const bound = Boolean(entry && entry.bind);
    const selected = selection === 0 || (selection === 1 && bound) || (selection === 2 && !bound);
    return selected && integer(entry && entry.templateId) === SYLPH_ENCHANT_ITEM_ID
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0;
  }).sort((left, right) => Number(Boolean(right.bind)) - Number(Boolean(left.bind))
    || integer(left.pos) - integer(right.pos));
  for (const entry of candidates) {
    const used = Math.min(remaining, positive(entry.count));
    entry.count = positive(entry.count) - used;
    remaining -= used;
    if (!remaining) break;
  }
  return remaining ? null : next.filter((entry) => positive(entry.count) > 0);
}

function applySylphEnchant(account, pet, pets, inventory, state, request, options = {}) {
  const selection = integer(request && request.itemPos, 0);
  if (![0, 1, 2].includes(selection)) {
    return { ok: false, reason: 'invalid-sylph-enchant-stone-selection', opType: 7 };
  }
  const item = itemTemplates(options).get(SYLPH_ENCHANT_ITEM_ID);
  if (!item || integer(item.MasterType) !== 4 || integer(item.SonType) !== 304) {
    return { ok: false, reason: 'sylph-enchant-item-missing', opType: 7 };
  }
  const templates = petTemplates(options);
  const template = templates.get(pet.templateId);
  if (!template) return { ok: false, reason: 'sylph-template-missing', opType: 7 };
  const stats = [
    ['powerApti', 'PowerApt'],
    ['intelApti', 'IntelApt'],
    ['physiApti', 'PhysiApt'],
    ['armorApti', 'ArmorApt'],
  ];
  const maxima = new Map(stats.map(([field, cap]) => [
    field, sylphAptitudeMaximum(pet, template, cap, templates),
  ]));
  const eligible = () => stats.filter(([field]) => positive(pet[field]) < maxima.get(field));
  if (!eligible().length) return { ok: false, reason: 'sylph-aptitudes-maxed', opType: 7 };

  const requested = Math.max(1, Math.min(99999, positive(request && request.value, 1)));
  const attempts = Math.min(requested, countSylphEnchantStones(inventory, selection));
  if (!attempts) return { ok: false, reason: 'sylph-sepulcrum-required', opType: 7 };
  const random = typeof options.random === 'function' ? options.random : Math.random;
  let used = 0;
  for (; used < attempts; used += 1) {
    const choices = eligible();
    if (!choices.length) break;
    const roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
    const [field] = choices[Math.floor(roll * choices.length)];
    pet[field] = Math.min(maxima.get(field), positive(pet[field]) + 1);
  }
  if (!used) return { ok: false, reason: 'sylph-aptitudes-maxed', opType: 7 };
  const nextInventory = consumeSylphEnchantStones(inventory, used, selection);
  if (!nextInventory) return { ok: false, reason: 'sylph-sepulcrum-required', opType: 7 };
  account.gameState = { ...state, inventory: nextInventory, sylphs: pets };
  return {
    ok: true,
    opType: 7,
    petId: pet.petId,
    inventoryChanged: true,
    statsChanged: true,
    enchantAttempts: used,
    powerApti: pet.powerApti,
    intelApti: pet.intelApti,
    physiApti: pet.physiApti,
    armorApti: pet.armorApti,
  };
}

function sylphPromotionRequirements(pet, template, promotion, options = {}) {
  const qualityRows = sylphQualityRows(pet, options);
  const maximumGrade = qualityRows.reduce((max, row) => Math.max(max, positive(row.Grades)), 0);
  const maxAptitudes = [
    ['powerApti', 'PowerApt'], ['intelApti', 'IntelApt'],
    ['physiApti', 'PhysiApt'], ['armorApti', 'ArmorApt'],
  ].every(([currentField, templateField]) => positive(pet[currentField])
    >= sylphAptitudeMaximum(pet, template, templateField, petTemplates(options)));
  for (const requirement of String(promotion && promotion.NeedType || '').split('|').filter(Boolean)) {
    const [type, value] = requirement.split(',').map((part) => integer(part));
    if (type === 1 && integer(template.Property2) < value) return 'sylph-promotion-tier-required';
    if (type === 2 && (maximumGrade <= 0 || positive(pet.quality, 1) < maximumGrade)) {
      return 'sylph-promotion-growth-required';
    }
    if (type === 3 && !maxAptitudes) return 'sylph-promotion-aptitudes-required';
    if (![1, 2, 3].includes(type)) return 'sylph-promotion-condition-unsupported';
  }
  return '';
}

function promoteSylph(account, pet, pets, inventory, state, request, options = {}) {
  const template = petTemplates(options).get(integer(pet && pet.templateId));
  if (!template) return { ok: false, reason: 'pet-template-missing', opType: 21 };
  const promotion = (Array.isArray(options.petPromotionRows) ? options.petPromotionRows : [])
    .find((row) => integer(row.MaterialType) === integer(template.PetType)
      && integer(row.MaterialOrder) === integer(template.Property2));
  if (!promotion) return { ok: false, reason: 'sylph-promotion-unavailable', opType: 21 };
  const product = petTemplates(options).get(integer(promotion.Product));
  if (!product) return { ok: false, reason: 'sylph-promotion-target-missing', opType: 21 };
  if (integer(product.Property2) > 4
    || integer(product.Property2) <= integer(template.Property2)) {
    return { ok: false, reason: 'sylph-promotion-maxed', opType: 21 };
  }
  const conditionFailure = sylphPromotionRequirements(pet, template, promotion, options);
  if (conditionFailure) return { ok: false, reason: conditionFailure, opType: 21 };
  const payType = integer(request && request.payType);
  const diamondCost = positive(promotion.NeedDiamond);
  if (diamondCost > 0 && ![1, 2].includes(payType)) {
    return { ok: false, reason: 'sylph-promotion-payment-required', opType: 21 };
  }
  if (positive(state.gold) < positive(promotion.NeedGold)) {
    return { ok: false, reason: 'insufficient-gold', opType: 21 };
  }
  let nextInventory = inventory;
  const costs = String(promotion.NeedItem || '').split('|').filter(Boolean);
  for (const cost of costs) {
    const [itemId, count] = cost.split(',').map((part) => integer(part));
    if (itemId <= 0 || count <= 0 || !itemTemplates(options).has(itemId)) {
      return { ok: false, reason: 'sylph-promotion-cost-data-missing', opType: 21 };
    }
    nextInventory = consumeTemplate(nextInventory, itemId, count);
    if (!nextInventory) return { ok: false, reason: 'sylph-promotion-materials-required', opType: 21 };
  }
  const points = diamondCost ? spendSylphPoints(state, diamondCost, payType === 2) : {
    ...currentSylphBalances(state),
  };
  if (!points) return { ok: false, reason: 'sylph-promotion-diamonds-required', opType: 21 };
  const targetSkills = new Set([
    ...normalizedSkillList(product.FollowSkills), ...normalizedSkillList(product.ChangeSkills),
  ]);
  pet.templateId = integer(product.TemplateId);
  pet.followSkills = normalizedSkillList(product.FollowSkills).join(',');
  pet.changeSkills = normalizedSkillList(pet.changeSkills).filter((skillId) => targetSkills.has(skillId)).join(',');
  if (!pet.changeSkills) {
    pet.isActiveSecond = false;
    pet.skillIndex = 0;
  }
  const gold = positive(state.gold) - positive(promotion.NeedGold);
  account.gameState = {
    ...state,
    inventory: nextInventory,
    gold,
    ...sylphBalanceFields(state, points),
    sylphs: pets,
  };
  return {
    ok: true,
    opType: 21,
    petId: pet.petId,
    inventoryChanged: costs.length > 0,
    currencyChanged: diamondCost > 0,
    goldChanged: gold !== positive(state.gold),
    templateId: pet.templateId,
  };
}

function expandSylphCapacity(account, request, options = {}) {
  const state = account.gameState || {};
  const pets = normalizedSylphs(state);
  const current = Math.max(pets.length, positive(state.sylphCapacity || state.petMaxCount, 10));
  const added = Math.max(0, Math.min(1000, positive(request && request.value)));
  const payType = integer(request && request.payType);
  if (!added) return { ok: false, reason: 'invalid-sylph-capacity-increase', opType: 12 };
  if (![0, 1].includes(payType)) return { ok: false, reason: 'invalid-sylph-capacity-payment', opType: 12 };

  const [baseCost, stepCost, maxCost] = String(options.petCarryCost || '100,100,300')
    .split(',').map((part) => positive(part));
  const startCost = baseCost || 100;
  const step = stepCost || 100;
  const cap = maxCost || 300;
  let cost = 0;
  const alreadyPurchased = Math.max(0, current - 6);
  for (let index = 0; index < added; index += 1) {
    cost += Math.min(startCost + (alreadyPurchased + index) * step, cap);
  }
  const balances = spendSylphPoints(state, cost, payType === 0);
  if (!balances) return { ok: false, reason: 'sylph-capacity-cost-required', opType: 12 };

  const capacity = current + added;
  account.gameState = {
    ...state,
    ...sylphBalanceFields(state, balances),
    sylphCapacity: capacity,
    sylphs: pets,
  };
  return {
    ok: true,
    opType: 12,
    petId: 0,
    capacity,
    slotsAdded: added,
    currencyChanged: cost > 0,
  };
}

function applySylphAttributePoints(account, pet, pets, request, options = {}) {
  const templates = petTemplates(options);
  const template = templates.get(integer(pet && pet.templateId));
  if (!template) return { ok: false, reason: 'sylph-template-missing', opType: 2 };
  const requested = Array.isArray(request && request.attributes)
    ? request.attributes.map((value) => integer(value, -1)) : [];
  if (requested.length !== 4 || requested.some((value) => value < 0)) {
    return { ok: false, reason: 'invalid-sylph-attribute-allocation', opType: 2 };
  }
  const amount = requested.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, reason: 'invalid-sylph-attribute-allocation', opType: 2 };
  }
  const baseline = sylphAttributeBaseline(pet, template, templates);
  const available = sylphRemainingAttributePoints(pet, baseline, template);
  if (available < 0 || amount > available) {
    return { ok: false, reason: 'insufficient-sylph-attribute-points', opType: 2 };
  }
  const current = sylphCurrentAttributes(pet, template);
  const fields = ['power', 'intel', 'physi', 'armor'];
  fields.forEach((field, index) => { pet[field] = current[field] + requested[index]; });
  pet.remainPoints = available - amount;
  account.gameState = { ...(account.gameState || {}), sylphs: pets };
  return {
    ok: true,
    opType: 2,
    petId: pet.petId,
    statsChanged: true,
    remainPoints: pet.remainPoints,
    attributes: fields.map((field) => pet[field]),
  };
}

function resetSylphAttributePoints(account, pet, pets, state, request, options = {}) {
  const templates = petTemplates(options);
  const template = templates.get(integer(pet && pet.templateId));
  if (!template) return { ok: false, reason: 'sylph-template-missing', opType: 3 };
  const baseline = sylphAttributeBaseline(pet, template, templates);
  const current = sylphCurrentAttributes(pet, template);
  const fields = ['power', 'intel', 'physi', 'armor'];
  if (fields.every((field) => current[field] === baseline[field])) {
    return { ok: false, reason: 'sylph-attributes-already-reset', opType: 3 };
  }
  const payType = integer(request && request.payType, 0);
  if (![0, 1].includes(payType)) {
    return { ok: false, reason: 'invalid-sylph-attribute-reset-payment', opType: 3 };
  }
  const cost = positive(options.petResetAttributeCost, 100);
  const balances = spendSylphPoints(state, cost, payType === 0);
  if (!balances) return { ok: false, reason: 'sylph-attribute-reset-cost-required', opType: 3 };

  fields.forEach((field) => { pet[field] = baseline[field]; });
  pet.remainPoints = (Math.max(1, positive(pet.curGrade, 1)) - 1) * SYLPH_ATTRIBUTE_POINTS_PER_LEVEL;
  account.gameState = {
    ...state,
    ...sylphBalanceFields(state, balances),
    sylphs: pets,
  };
  return {
    ok: true,
    opType: 3,
    petId: pet.petId,
    currencyChanged: cost > 0,
    statsChanged: true,
    remainPoints: pet.remainPoints,
    attributes: fields.map((field) => pet[field]),
  };
}

function sylphConversionFamily(template) {
  const petType = integer(template && template.PetType);
  if ([101, 102, 103, 104].includes(petType)) return 'elemental';
  if ([105, 106].includes(petType)) return 'light-dark';
  return '';
}

function exchangeSylphs(account, sourcePet, pets, inventory, state, request, options = {}) {
  const targetPetId = positive(request && request.value);
  const targetPet = findPet(pets, targetPetId);
  if (!targetPet || targetPet.petId === sourcePet.petId) {
    return { ok: false, reason: 'sylph-conversion-target-required', opType: 15 };
  }

  const templates = petTemplates(options);
  const sourceTemplate = templates.get(integer(sourcePet.templateId));
  const targetTemplate = templates.get(integer(targetPet.templateId));
  if (!sourceTemplate || !targetTemplate) {
    return { ok: false, reason: 'sylph-template-missing', opType: 15 };
  }
  // The client uses Property2 as the conversion-rank gate; its help also
  // limits conversion to the four elemental Sylphs or the Light/Dark pair.
  if (integer(sourceTemplate.Property2) <= 0
    || integer(sourceTemplate.Property2) !== integer(targetTemplate.Property2)) {
    return { ok: false, reason: 'sylph-conversion-rank-mismatch', opType: 15 };
  }
  const family = sylphConversionFamily(sourceTemplate);
  if (!family || family !== sylphConversionFamily(targetTemplate)) {
    return { ok: false, reason: 'sylph-conversion-type-incompatible', opType: 15 };
  }

  const conversionItem = itemTemplates(options).get(SYLPH_CONVERSION_ITEM_ID);
  if (!conversionItem || integer(conversionItem.MasterType) !== 2
    || integer(conversionItem.SonType) !== 208) {
    return { ok: false, reason: 'sylph-conversion-item-missing', opType: 15 };
  }
  const nextInventory = consumeTemplate(inventory, SYLPH_CONVERSION_ITEM_ID, 1);
  if (!nextInventory) return { ok: false, reason: 'sylph-conversion-material-required', opType: 15 };

  const sourceTemplateId = sourcePet.templateId;
  sourcePet.templateId = targetPet.templateId;
  targetPet.templateId = sourceTemplateId;
  for (const field of SYLPH_CONVERSION_PROGRESS_FIELDS) {
    const sourceValue = sourcePet[field];
    const targetValue = targetPet[field];
    if (sourceValue === undefined && targetValue === undefined) continue;
    sourcePet[field] = targetValue ?? 0;
    targetPet[field] = sourceValue ?? 0;
  }

  account.gameState = { ...state, inventory: nextInventory, sylphs: pets };
  return {
    ok: true,
    opType: 15,
    petId: sourcePet.petId,
    relatedPetId: targetPet.petId,
    inventoryChanged: true,
  };
}

function sacrificeSylph(account, pet, pets, inventory, state, options = {}) {
  const opType = 6;
  const petId = positive(pet && pet.petId);
  if (pet.isEquiped || pet.isPractice || pet.isRemote) {
    return { ok: false, reason: 'sylph-unavailable-for-sacrifice', opType };
  }
  if (pet.isFight || pet.isEnterWar) {
    return { ok: false, reason: 'sylph-in-battle', opType };
  }
  if (inventory.some((entry) => integer(entry && entry.bagType, 1) === 28
    && integer(entry && entry.objectId) === petId)) {
    return { ok: false, reason: 'sylph-has-equipped-gear', opType };
  }

  const quality = Math.max(1, positive(pet.quality, 1));
  if (quality < 3) {
    // The client labels these as a chance-based reward but ships no odds table.
    // Keep the pet intact until that rate can be sourced instead of inventing it.
    return { ok: false, reason: 'sylph-sacrifice-odds-unavailable', opType };
  }
  const rewardCount = Math.pow(quality - 1, 4);
  if (!Number.isSafeInteger(rewardCount) || rewardCount <= 0 || rewardCount > 0x7fffffff) {
    return { ok: false, reason: 'sylph-sacrifice-reward-out-of-range', opType };
  }
  const nextInventory = addInventoryTemplateItems(
    inventory, SYLPH_ENCHANT_ITEM_ID, rewardCount, options,
  );
  if (!nextInventory) return { ok: false, reason: 'sylph-sacrifice-bag-full', opType };

  account.gameState = {
    ...state,
    inventory: nextInventory,
    sylphs: pets.filter((entry) => entry.petId !== petId),
  };
  return {
    ok: true,
    opType,
    petId,
    inventoryChanged: true,
    statsChanged: true,
    rewardTemplateId: SYLPH_ENCHANT_ITEM_ID,
    rewardCount,
  };
}

// How many NEW main-bag positions adding `amount` of `templateId` needs,
// after filling the existing partial stacks of that item.
function countNewMainBagSlots(inventory, templateId, amount, options = {}) {
  const itemId = positive(templateId);
  let remaining = positive(amount);
  if (!itemId || !remaining) return 0;
  const template = itemTemplates(options).get(itemId);
  if (!template) return 0;
  const maxStack = Math.max(1, positive(template.MaxCount, 9999));
  for (const entry of (Array.isArray(inventory) ? inventory : [])) {
    if (integer(entry.templateId) !== itemId
      || integer(entry.bagType, 1) !== 1 || integer(entry.objectId) !== 0) continue;
    remaining -= Math.min(remaining, Math.max(0, maxStack - positive(entry.count)));
    if (!remaining) return 0;
  }
  return Math.ceil(remaining / maxStack);
}

// Sylph gear bag (27): where unequipped pet gear lives. The Equipar tab
// reads it, so gear parked here stays usable for the kept Sylphs.
const SYLPH_GEAR_BAG_TYPE = 27;

function resolvePetEquipmentToPlayerBag(inventory, petIds, options = {}) {
  const selectedIds = new Set(petIds);
  const next = (Array.isArray(inventory) ? inventory : []).map((entry) => ({ ...entry }));
  const equipped = next.filter((entry) => integer(entry && entry.bagType, 1) === 28
    && selectedIds.has(integer(entry && entry.objectId)));
  if (!equipped.length) return { inventory: next, parkedInGearBag: 0 };

  const capacity = Math.max(1, positive(options.playerBagCapacity, 100));
  const reserve = Math.max(0, positive(options.reserveMainBagSlots, 0));
  const occupied = new Set(next.filter((entry) => integer(entry && entry.bagType, 1) === 1
    && integer(entry && entry.objectId) === 0).map((entry) => integer(entry && entry.pos, -1)));
  // Keep `reserve` main-bag positions free for the resolve refunds below.
  // Gear that does not fit there parks in the Sylph gear bag (27) instead
  // of failing the whole resolve: a full main bag used to reject the
  // keep-selection with 'sylph-resolve-bag-full' and the client showed
  // nothing, so the dialog just reappeared.
  const gearBagCapacity = Math.max(1, positive(options.petBagCapacity, 100));
  const gearOccupied = new Set(next.filter((entry) => integer(entry && entry.bagType, 1) === SYLPH_GEAR_BAG_TYPE
    && integer(entry && entry.objectId) === 0).map((entry) => integer(entry && entry.pos, -1)));
  const mainBagRoom = Math.max(0, capacity - occupied.size - reserve);
  let placedInMainBag = 0;
  let parkedInGearBag = 0;
  for (const entry of equipped) {
    if (placedInMainBag < mainBagRoom) {
      let position = 0;
      while (position < capacity && occupied.has(position)) position += 1;
      if (position >= capacity) return null;
      occupied.add(position);
      entry.pos = position;
      entry.bagType = 1;
      entry.objectId = 0;
      placedInMainBag += 1;
      continue;
    }
    let gearPosition = 0;
    while (gearPosition < gearBagCapacity && gearOccupied.has(gearPosition)) gearPosition += 1;
    if (gearPosition >= gearBagCapacity) return null;
    gearOccupied.add(gearPosition);
    entry.pos = gearPosition;
    entry.bagType = SYLPH_GEAR_BAG_TYPE;
    entry.objectId = 0;
    parkedInGearBag += 1;
  }
  return { inventory: next, parkedInGearBag };
}

function resolveSylphs(account, request, pets, inventory, state, options = {}) {
  const opType = 16;
  const requestedIds = Array.isArray(request && request.petIds)
    ? request.petIds.map((value) => integer(value, -1)) : [];
  if (!requestedIds.length || requestedIds.some((petId) => petId <= 0)
    || new Set(requestedIds).size !== requestedIds.length) {
    return { ok: false, reason: 'invalid-sylph-resolve-list', opType };
  }

  const selectedIds = new Set(requestedIds);
  const selectedPets = pets.filter((entry) => selectedIds.has(entry.petId));
  if (selectedPets.length !== selectedIds.size) {
    return { ok: false, reason: 'sylph-not-found', opType };
  }
  if (selectedPets.some((entry) => entry.isLocked || entry.isPractice || entry.isRemote || entry.isGuard)) {
    return { ok: false, reason: 'sylph-unavailable-for-resolve', opType };
  }
  const challengePetIds = Array.isArray(state.petChallengeFormationOfArray)
    ? state.petChallengeFormationOfArray.map((value) => integer(value, -1)) : [];
  if (requestedIds.some((petId) => challengePetIds.includes(petId))) {
    return { ok: false, reason: 'sylph-in-challenge-formation', opType };
  }

  const templates = petTemplates(options);
  const retainedPets = pets.filter((entry) => !selectedIds.has(entry.petId));
  const retainedTypes = new Set(retainedPets.map((entry) => {
    const template = templates.get(integer(entry.templateId));
    return integer(template && template.PetType, -1);
  }).filter((petType) => petType > 0));
  for (const entry of selectedPets) {
    const template = templates.get(integer(entry.templateId));
    const petType = integer(template && template.PetType, -1);
    if (petType <= 0 || !retainedTypes.has(petType)) {
      return { ok: false, reason: 'sylph-type-must-have-a-saved-pet', opType };
    }
  }

  // The Mahra refund comes from the Types-27 rows (the client's
  // UPGRADE_TYPE_SOUL_STONE), not Types 25: the keep-selection dialog
  // shows the Types-27 total, so the server must refund the same amount.
  const upgradeRows = Array.isArray(options.petResolveUpgradeRows)
    ? options.petResolveUpgradeRows.filter((row) => integer(row && row.Types) === 27) : [];
  let corneaCount = 0;
  let soulStoneCount = 0;
  for (const entry of selectedPets) {
    const template = templates.get(integer(entry.templateId));
    const initQuality = Math.max(1, positive(entry.initQuality, positive(template && template.Quality, 1)));
    const quality = Math.max(1, positive(entry.quality, initQuality));
    const qualityProgress = positive(entry.curQualityGp);
    const qualityGpByGrade = (maxGrade) => upgradeRows.reduce((sum, row) => (
      integer(row && row.Grades) <= maxGrade ? sum + positive(row && row.Data) : sum
    ), 0);
    const storedQualityGp = positive(entry.totalQualityGp);
    const totalQualityGp = storedQualityGp || qualityGpByGrade(quality) + qualityProgress;
    const initialQualityGp = qualityGpByGrade(initQuality);
    const petCornea = positive(entry.addPowerApti) + positive(entry.addIntelApti)
      + positive(entry.addPhysiApti) + positive(entry.addArmorApti) + 2;
    const petSoulStones = Math.ceil((totalQualityGp + initialQualityGp) / 12);
    if (!Number.isSafeInteger(petCornea) || !Number.isSafeInteger(petSoulStones)
      || petCornea < 0 || petSoulStones < 0
      || petCornea > 0x7fffffff || petSoulStones > 0x7fffffff) {
      return { ok: false, reason: 'sylph-resolve-refund-out-of-range', opType };
    }
    corneaCount += petCornea;
    soulStoneCount += petSoulStones;
  }

  // Reserve the main-bag positions the refunds need, so the equipment
  // return leaves them free instead of filling the bag and failing the
  // refund adds below.
  const refundSlots = countNewMainBagSlots(inventory, SYLPH_ENCHANT_ITEM_ID, corneaCount, options)
    + (soulStoneCount > 0
      ? countNewMainBagSlots(inventory, SYLPH_RESOLVE_SOUL_STONE_ITEM_ID, soulStoneCount, options) : 0);
  const returned = resolvePetEquipmentToPlayerBag(inventory, requestedIds, {
    ...options,
    reserveMainBagSlots: refundSlots,
  });
  if (!returned) return { ok: false, reason: 'sylph-resolve-bag-full', opType };
  const returnedInventory = returned.inventory;
  let nextInventory = addInventoryTemplateItems(
    returnedInventory, SYLPH_ENCHANT_ITEM_ID, corneaCount, options,
  );
  if (!nextInventory) return { ok: false, reason: 'sylph-resolve-bag-full', opType };
  if (soulStoneCount > 0) {
    nextInventory = addInventoryTemplateItems(
      nextInventory, SYLPH_RESOLVE_SOUL_STONE_ITEM_ID, soulStoneCount, options,
    );
    if (!nextInventory) return { ok: false, reason: 'sylph-resolve-bag-full', opType };
  }

  const consumedActivePet = selectedPets.find((entry) => Boolean(entry.isFight));
  if (consumedActivePet && !retainedPets.some((entry) => Boolean(entry.isFight))) {
    const activeType = integer(templates.get(integer(consumedActivePet.templateId))?.PetType, -1);
    const replacement = retainedPets.find((entry) => (
      integer(templates.get(integer(entry.templateId))?.PetType, -2) === activeType
    ));
    if (replacement) replacement.isFight = true;
  }

  account.gameState = {
    ...state,
    inventory: nextInventory,
    sylphs: retainedPets,
  };
  const rewards = [
    { templateId: SYLPH_ENCHANT_ITEM_ID, count: corneaCount },
    ...(soulStoneCount > 0
      ? [{ templateId: SYLPH_RESOLVE_SOUL_STONE_ITEM_ID, count: soulStoneCount }] : []),
  ];
  return {
    ok: true,
    opType,
    petId: 0,
    petIds: requestedIds,
    inventoryChanged: true,
    statsChanged: true,
    corneaCount,
    soulStoneCount,
    rewards,
    parkedInGearBag: returned.parkedInGearBag,
  };
}

function applyPetOperation(account, request, options = {}) {
  const opType = integer(request && request.opType, -1);
  if (!account) return { ok: false, reason: 'account-not-found', opType };
  const state = account.gameState || {};
  const pets = normalizedSylphs(state);
  if (opType === 12) return expandSylphCapacity(account, request, options);
  if (opType === 16) {
    const inventory = Array.isArray(state.inventory) ? state.inventory.map((entry) => ({ ...entry })) : [];
    return resolveSylphs(account, request, pets, inventory, state, options);
  }
  const pet = findPet(pets, request && request.petId);
  if (!pet) return { ok: false, reason: 'sylph-not-found', opType };
  repairStoredPetSkills(pet, options);
  const inventory = Array.isArray(state.inventory) ? state.inventory.map((entry) => ({ ...entry })) : [];
  let inventoryChanged = false;
  let currencyChanged = false;
  let balanceUpdate = null;
  let gold = positive(state.gold);

  if (opType === 6) return sacrificeSylph(account, pet, pets, inventory, state, options);
  if (opType === 4) return applySylphGrowth(account, pet, request, pets, inventory, state, options);
  if (opType === 21) return promoteSylph(account, pet, pets, inventory, state, request, options);
  if (opType === 7) return applySylphEnchant(account, pet, pets, inventory, state, request, options);
  if (opType === 2) return applySylphAttributePoints(account, pet, pets, request, options);
  if (opType === 3) return resetSylphAttributePoints(account, pet, pets, state, request, options);
  if (opType === 15) return exchangeSylphs(account, pet, pets, inventory, state, request, options);

  if (opType === 17) {
    // The bundled Potential panel sends the selected crystal's template ID
    // in itemPos (from potencyActiveTempIdArr), not its bag slot position.
    // Accept a real bag position as a fallback for older clients.
    const requestedItem = integer(request.itemPos, -1);
    const bagItem = inventory.find((entry) => integer(entry && entry.pos, -1) === requestedItem
      && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0);
    const crystalId = POTENTIAL_ITEMS.has(requestedItem)
      ? requestedItem : integer(bagItem && bagItem.templateId);
    const count = positive(request.value);
    const available = inventory.reduce((total, entry) => total
      + (integer(entry && entry.templateId) === crystalId
        && integer(entry && entry.bagType, 1) === 1 && integer(entry && entry.objectId) === 0
        ? positive(entry && entry.count) : 0), 0);
    const crystalTemplate = itemTemplates(options).get(crystalId);
    if (!POTENTIAL_ITEMS.has(crystalId) || !crystalTemplate
      || integer(crystalTemplate.MasterType) !== 2 || integer(crystalTemplate.SonType) !== 208
      || count < 1 || available < count) {
      return { ok: false, reason: 'potential-crystal-required', opType };
    }
    const rolled = rollPotential(pet, crystalId, count, options);
    if (!rolled.ok) return { ok: false, reason: rolled.reason, opType };
    const nextInventory = consumeTemplate(inventory, crystalId, count);
    if (!nextInventory) return { ok: false, reason: 'potential-crystal-required', opType };
    account.gameState = { ...state, inventory: nextInventory, sylphs: pets };
    return {
      ok: true, opType, petId: pet.petId, inventoryChanged: true,
      potential: rolled.potential, limits: rolled.limits,
    };
  }

  if (opType === 5) {
    const skillId = integer(request.skillId);
    const skillTemplate = skillTemplates(options).get(skillId);
    const template = petTemplates(options).get(pet.templateId);
    const currentSkills = normalizedSkillList(pet.changeSkills);
    const skillHasDisplayData = Boolean(skillTemplate
      && positive(skillTemplate.Grades) > 0
      && String(skillTemplate.Icons || '').trim()
      && (String(skillTemplate.TemplateName_en || '').trim()
        || String(skillTemplate.TemplateName_zhcn || '').trim()));
    if (!skillTemplate || !template
      || !skillHasDisplayData
      || integer(skillTemplate.MasterType) !== integer(template.PetType)
      || ![1, 2].includes(integer(skillTemplate.UseWay))) {
      return { ok: false, reason: 'invalid-sylph-skill', opType };
    }
    if (currentSkills.includes(skillId) || normalizedSkillList(pet.followSkills).includes(skillId)) {
      return { ok: false, reason: 'skill-already-learned', opType };
    }
    if (positive(skillTemplate.NeedPlayerGrade) > positive(account.grade, 1)) {
      return { ok: false, reason: 'character-level-too-low', opType };
    }
    const payType = integer(request.payType, -1);
    if (![0, 1].includes(payType)) {
      return { ok: false, reason: 'invalid-sylph-skill-mode', opType };
    }
    const scrollCost = positive(skillTemplate.Parameter3);
    let nextInventory = inventory;
    if (scrollCost > 0) {
      // The client checks the scroll total across the player bag and sends no
      // itemPos for this operation. Consume the configured count by template
      // instead of assuming the scroll stack sits in slot zero.
      nextInventory = consumeTemplate(inventory, SYLPH_SKILL_SCROLL_ITEM_ID, scrollCost);
      if (!nextInventory) return { ok: false, reason: 'skill-scroll-required', opType };
      inventoryChanged = true;
    }
    pet.changeSkills = [...currentSkills, skillId].join(',');
    account.gameState = {
      ...state,
      ...(inventoryChanged ? { inventory: nextInventory } : {}),
      sylphs: pets,
    };
    return { ok: true, opType, petId: pet.petId, inventoryChanged };
  }

  if (opType === 18) {
    const skillId = integer(request.skillId);
    const currentSkills = normalizedSkillList(pet.changeSkills);
    if (!currentSkills.includes(skillId)) return { ok: false, reason: 'skill-not-learned', opType };
    const payType = integer(request.payType);
    if (![0, 1].includes(payType)) return { ok: false, reason: 'invalid-sylph-skill-payment', opType };
    const forgetCost = positive(options.petForgetSkillCost, 300);
    balanceUpdate = spendSylphPoints(state, forgetCost, payType === 0);
    if (!balanceUpdate) return { ok: false, reason: 'sylph-skill-forget-cost-required', opType };
    currencyChanged = forgetCost > 0;
    pet.changeSkills = currentSkills.filter((id) => id !== skillId).join(',');
  } else if (opType === 11) {
    pet.fastKey = String(request.petName || '').slice(0, 128);
  } else if (opType === 20) {
    const skillIndex = Math.max(0, Math.min(1, integer(request.value)));
    if (skillIndex === 1 && !pet.isActiveSecond) {
      return { ok: false, reason: 'sylph-second-skill-slot-locked', opType };
    }
    pet.skillIndex = skillIndex;
  } else if (opType === 19) {
    if (!pet.isActiveSecond) {
      const payType = integer(request.payType);
      if (![0, 1].includes(payType)) return { ok: false, reason: 'invalid-sylph-skill-payment', opType };
      const skillPointCost = positive(options.petSkillPointCost, 300);
      balanceUpdate = spendSylphPoints(state, skillPointCost, payType === 0);
      if (!balanceUpdate) return { ok: false, reason: 'sylph-second-skill-cost-required', opType };
      currencyChanged = skillPointCost > 0;
    }
    pet.isActiveSecond = true;
  } else if (opType === 14) {
    pet.petName = String(request.petName || '').trim().slice(0, 20);
    if (!pet.petName) return { ok: false, reason: 'invalid-sylph-name', opType };
  } else if (opType === 9) {
    for (const entry of pets) entry.isFight = entry.petId === pet.petId;
  } else if (opType === 10) {
    pet.isFight = false;
  } else if (opType === 13) {
    const result = composeSylph(pet, pets, inventory, state, options);
    if (!result.ok) return { ok: false, reason: result.reason, opType };
    Object.assign(pet, result.pet);
    account.gameState = {
      ...state,
      inventory: result.inventory,
      gold: result.gold,
      sylphs: pets,
    };
    return { ok: true, opType, petId: pet.petId, inventoryChanged: true, goldChanged: true };
  } else {
    return { ok: false, reason: 'unsupported-sylph-operation', opType };
  }

  account.gameState = {
    ...state,
    ...sylphBalanceFields(state, balanceUpdate),
    sylphs: pets,
  };
  return { ok: true, opType, petId: pet.petId, inventoryChanged, currencyChanged };
}

function equipmentAt(account, bagType, position, petId) {
  const inventory = Array.isArray(account && account.gameState && account.gameState.inventory)
    ? account.gameState.inventory : [];
  const wantedBag = integer(bagType, -1);
  const wantedOwner = wantedBag === 28 ? integer(petId) : 0;
  return inventory.find((entry) => integer(entry && entry.bagType, 1) === wantedBag
    && integer(entry && entry.pos, -1) === integer(position, -2)
    && integer(entry && entry.objectId) === wantedOwner) || null;
}

function rollPetEquipmentAttributes(template, options = {}, random = Math.random) {
  const dropRows = Array.isArray(options.petEquipDropRows) ? options.petEquipDropRows : [];
  const attributeRows = Array.isArray(options.petEquipAttrRows) ? options.petEquipAttrRows : [];
  const quality = (Array.isArray(options.petEquipQualityRows) ? options.petEquipQualityRows : [])
    .find((row) => integer(row.TemplateId) === integer(template.Profile));
  const getRows = (dropId) => dropRows.filter((row) => integer(row.DropId) === integer(dropId))
    .map((row) => attributeRows.find((attr) => integer(attr.TemplateId) === integer(row.ItemId)))
    .filter(Boolean);
  const randomIndex = (length) => Math.floor(Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * length);
  const roll = (row) => {
    const range = String(row && row.BaseValue || '').split(',').map((part) => integer(part));
    const low = Math.max(0, range[0] || 0);
    const high = Math.max(low, range[1] || low);
    return Math.floor(low + (high - low + 1) * Math.max(0, Math.min(0.999999999, Number(random()) || 0)));
  };
  const masterRows = getRows(template.Property1);
  const sonRows = getRows(template.Property2);
  const masterCount = Math.max(1, positive(quality && quality.MasterAttrNum, 1));
  const sonCount = Math.min(sonRows.length, positive(quality && quality.SonAttrNum));
  const selectLines = (rows, count) => {
    const available = [...rows];
    const selected = [];
    while (available.length && selected.length < count) {
      selected.push(available.splice(randomIndex(available.length), 1)[0]);
    }
    return selected;
  };
  // Client previews add this third field to the current attribute value.
  // Omitting it makes the shared Sylph Equipment enchant panel display NaN.
  const lineText = (row) => `${integer(row.AttributeId)}:${roll(row)}:${positive(row.StrengthenGrow)}`;
  return {
    masterAttr: selectLines(masterRows, masterCount).map(lineText).join(';'),
    sonAttr: selectLines(sonRows, sonCount).map(lineText).join(';'),
  };
}

function withPetEquipmentAttributeGrowth(text, dropGroupId, options = {}) {
  const dropRows = Array.isArray(options.petEquipDropRows) ? options.petEquipDropRows : [];
  const attrRows = Array.isArray(options.petEquipAttrRows) ? options.petEquipAttrRows : [];
  return String(text || '').split(';').map((line) => {
    if (!line) return '';
    const [idText, valueText, growthText] = line.split(':');
    const attributeId = integer(idText);
    const value = integer(valueText, NaN);
    if (!attributeId || !Number.isFinite(value)) return line;
    const candidates = dropRows.filter((row) => integer(row.DropId) === integer(dropGroupId))
      .map((row) => attrRows.find((attr) => integer(attr.TemplateId) === integer(row.ItemId)))
      .filter((attr) => attr && integer(attr.AttributeId) === attributeId);
    const growth = Math.max(0, ...candidates.map((attr) => positive(attr.StrengthenGrow)));
    const existingGrowth = Number(growthText);
    return `${attributeId}:${value}:${Number.isFinite(existingGrowth) && existingGrowth >= 0
      ? existingGrowth : growth}`;
  }).filter(Boolean).join(';');
}

function applyPetEquipmentStrengthen(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory.map((entry) => ({ ...entry })) : [];
  const item = equipmentAt(account, request && request.bagType, request && request.pos, request && request.petId);
  const template = itemTemplates(options).get(integer(item && item.templateId));
  if (!item || !template || integer(template.MasterType) !== 5) {
    return { ok: false, reason: 'sylph-equipment-not-found', strengResult: false };
  }
  if (integer(request.bagType) === 28 && integer(item.objectId) !== integer(request.petId)) {
    return { ok: false, reason: 'invalid-pet-equipment-owner', strengResult: false };
  }
  const current = inventory.find((entry) => integer(entry.templateId) === integer(item.templateId)
    && integer(entry.pos) === integer(item.pos)
    && integer(entry.bagType, 1) === integer(item.bagType, 1)
    && integer(entry.objectId) === integer(item.objectId));
  if (!current) return { ok: false, reason: 'sylph-equipment-not-found', strengResult: false };
  const profile = integer(template.Profile);
  const quality = (Array.isArray(options.petEquipQualityRows) ? options.petEquipQualityRows : [])
    .find((row) => integer(row.TemplateId) === profile);
  if (!quality) return { ok: false, reason: 'sylph-equipment-quality-missing', strengResult: false };
  const strengthRows = Array.isArray(options.petEquipStrengthenRows) ? options.petEquipStrengthenRows : [];
  const maxLevel = positive(quality.StrengMax);
  let level = positive(current.strengthenGrade);
  const availablePool = Math.max(positive(state.petEquipStrengNum), sylphSoulCrystalCount(inventory));
  let pool = availablePool;
  let gold = positive(state.gold);
  let attempts = 0;
  let successes = 0;
  const continueUntilBlocked = Boolean(request.isContinue);
  const random = typeof options.random === 'function' ? options.random : Math.random;
  while (level < maxLevel && attempts < 100) {
    const row = strengthRows.find((entry) => integer(entry.StrengthenGrow) === level + 1);
    if (!row) break;
    const requiredPoints = positive(row.StrengthenConsume);
    const requiredGold = positive(row.StrengthenGold);
    if (pool < requiredPoints || gold < requiredGold) break;
    pool -= requiredPoints;
    gold -= requiredGold;
    attempts += 1;
    const chance = Math.max(0, Math.min(10_000, positive(row.Probability)));
    if (Math.floor(Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * 10_000) < chance) {
      level += 1;
      successes += 1;
    }
    if (!continueUntilBlocked) break;
  }
  if (attempts === 0) {
    return {
      ok: false,
      reason: level >= maxLevel ? 'sylph-equipment-maxed' : 'sylph-equipment-strengthen-cost',
      strengResult: false,
      strengthenGrade: level,
      masterAttr: String(current.masterAttr || ''),
      sonAttr: String(current.sonAttr || ''),
    };
  }
  current.strengthenGrade = level;
  const spentPoints = availablePool - pool;
  account.gameState = {
    ...state,
    inventory: consumeTemplateUpTo(inventory, -910, spentPoints),
    gold,
    petEquipStrengNum: pool,
  };
  return {
    ok: true,
    reason: successes ? '' : 'strengthen-failed',
    attempts,
    successes,
    petId: integer(request.petId),
    strengResult: successes > 0,
    strengthenGrade: level,
    masterAttr: String(current.masterAttr || ''),
    sonAttr: String(current.sonAttr || ''),
  };
}

function applyPetEquipmentResolve(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const state = account.gameState || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory.map((entry) => ({ ...entry })) : [];
  const positions = [...new Set(String(request && request.pos || '').split(',')
    .map((value) => integer(value, -1)).filter((value) => value >= 0))];
  if (!positions.length) return { ok: false, reason: 'no-equipment-selected' };
  const selected = [];
  let crystals = 0;
  const strengthenRows = Array.isArray(options.petEquipStrengthenRows) ? options.petEquipStrengthenRows : [];
  for (const position of positions) {
    const index = inventory.findIndex((entry) => integer(entry && entry.bagType) === 27
      && integer(entry && entry.objectId) === 0
      && integer(entry && entry.pos, -1) === position);
    if (index < 0) continue;
    const entry = inventory[index];
    const template = itemTemplates(options).get(integer(entry.templateId));
    if (!template || integer(template.MasterType) !== 5) continue;
    let refund = positive(template.Property5);
    for (let grade = 1; grade <= positive(entry.strengthenGrade); grade += 1) {
      const row = strengthenRows.find((candidate) => integer(candidate.StrengthenGrow) === grade);
      if (row) refund += Math.floor(positive(row.StrengthenConsume) * positive(row.Resolveadd) / 100);
    }
    crystals += refund;
    selected.push({ templateId: integer(entry.templateId), pos: position });
    inventory.splice(index, 1);
  }
  if (!selected.length) return { ok: false, reason: 'sylph-equipment-not-found' };
  const nextInventory = addSylphSoulCrystals(inventory, crystals, options);
  if (!nextInventory) return { ok: false, reason: 'sylph-resource-bag-full' };
  account.gameState = {
    ...state,
    inventory: nextInventory,
    petEquipStrengNum: positive(state.petEquipStrengNum) + crystals,
  };
  return { ok: true, selected, soulCrystalAdded: crystals };
}

function applyPetEquipmentSuccinct(account, request, options = {}) {
  if (!account) return { ok: false, reason: 'account-not-found' };
  const op = integer(request && request.op, -1);
  const item = equipmentAt(account, request && request.bagType, request && request.pos, request && request.petId);
  const template = itemTemplates(options).get(integer(item && item.templateId));
  if (!item || !template || integer(template.MasterType) !== 5
    || ![501, 502, 503, 504, 505, 506].includes(integer(template.SonType))) {
    return { ok: false, reason: 'sylph-equipment-not-found', op };
  }
  const state = account.gameState || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory.map((entry) => ({ ...entry })) : [];
  const currentIndex = inventory.findIndex((entry) => integer(entry.id) === integer(item.id)
    && integer(entry.templateId) === integer(item.templateId)
    && integer(entry.pos) === integer(item.pos)
    && integer(entry.bagType, 1) === integer(item.bagType, 1)
    && integer(entry.objectId) === integer(item.objectId));
  const current = currentIndex >= 0 ? inventory[currentIndex] : null;
  if (!current) return { ok: false, reason: 'sylph-equipment-not-found', op };
  const response = {
    op,
    result: true,
    bagType: integer(request.bagType),
    pos: integer(request.pos),
    objectId: integer(request.petId),
    masterAttr: String(current.masterAttr || ''),
    sonAttr: String(current.sonAttr || ''),
    petSuitId: positive(item.suitId || template.SuiteId),
    petEntryId: positive(item.entryId),
  };
  if (op === 2) return { ok: true, response, petId: integer(request.petId) };
  const entryRows = Array.isArray(options.petEquipAddRows) ? options.petEquipAddRows : [];
  const availableEntries = entryRows.filter((row) => integer(row.AddGroup) === integer(template.Property4));
  if (op === 4) {
    const entryId = integer(request.attrPos);
    if (!availableEntries.some((row) => integer(row.TemplateId) === entryId)) {
      return { ok: false, reason: 'sylph-equipment-entry-missing', response: { ...response, result: false } };
    }
    if (positive(current.entryId) === entryId) return { ok: true, response, petId: integer(request.petId) };
    const [costItemId, costCount] = String(options.petEquipEntryChangeCost || '2127299,1')
      .split(',').map((part) => integer(part));
    const nextInventory = consumeTemplate(inventory, costItemId, Math.max(1, costCount));
    if (!nextInventory) {
      return { ok: false, reason: 'sylph-equipment-entry-change-item-required', response: { ...response, result: false } };
    }
    current.entryId = entryId;
    account.gameState = {
      ...state,
      inventory: nextInventory.map((entry) => integer(entry.id) === integer(current.id)
        && integer(entry.pos) === integer(current.pos)
        && integer(entry.bagType, 1) === integer(current.bagType, 1)
        && integer(entry.objectId) === integer(current.objectId) ? current : entry),
    };
    response.petEntryId = entryId;
    return { ok: true, response, petId: integer(request.petId), inventoryChanged: true, statsChanged: true };
  }
  if (op === 3) {
    // The client treats every response with op=3 as a completed promotion
    // and hides the entry/material controls. Keep rejected attempts on the
    // query op so the window remains usable for a corrected retry.
    const rejectPromotion = (reason, missingMaterials = []) => ({
      ok: false,
      reason,
      missingMaterials,
      response: { ...response, op: 2, result: false },
    });
    const entryId = integer(request.attrPos);
    if (![0, 1].includes(integer(request.type))) return rejectPromotion('invalid-promotion-material-mode');
    const recipe = (Array.isArray(options.composeRows) ? options.composeRows : []).find((row) =>
      integer(row.Types) === 14 && integer(row.Material1) === integer(current.templateId));
    if (!recipe || positive(account.grade, 1) < positive(recipe.NeedMinLevel)) {
      return rejectPromotion('sylph-equipment-promotion-unavailable');
    }
    const promotedTemplate = itemTemplates(options).get(integer(recipe.NewMaterial));
    const promotedEntries = entryRows.filter((row) => integer(row.AddGroup) === integer(promotedTemplate && promotedTemplate.Property4));
    if (!promotedTemplate || !promotedEntries.some((row) => integer(row.TemplateId) === entryId)) {
      return rejectPromotion('sylph-equipment-entry-missing');
    }
    if (positive(state.gold) < positive(recipe.NeedGold)) {
      return rejectPromotion('insufficient-gold');
    }
    let nextInventory = inventory;
    for (let materialIndex = 2; materialIndex <= 4; materialIndex += 1) {
      const materialId = integer(recipe[`Material${materialIndex}`]);
      const materialCount = positive(recipe[`Count${materialIndex}`]);
      if (!materialId || !materialCount) continue;
      if (materialIndex === 2) {
        const specificCount = nextInventory.reduce((sum, entry) => sum
          + (integer(entry.templateId) === materialId && integer(entry.bagType, 1) === 1
            && integer(entry.objectId) === 0 ? positive(entry.count) : 0), 0);
        const useSpecific = Math.min(specificCount, materialCount);
        if (integer(request.type) === 1) {
          // The checked client option allows universal promotion stones to
          // supplement the matching stones. The release help explicitly says
          // matching stones are used first, with universal stones covering
          // any shortage.
          if (useSpecific > 0) nextInventory = consumeTemplate(nextInventory, materialId, useSpecific);
          if (!nextInventory) {
            return rejectPromotion('sylph-promotion-materials-required', [{
              templateId: materialId, required: useSpecific, owned: specificCount,
            }]);
          }
          const commonRequired = materialCount - useSpecific;
          if (commonRequired > 0) {
            const commonCostId = positive(options.petEquipPromotionCostId, 2127200);
            const commonCount = nextInventory.reduce((sum, entry) => sum
              + (integer(entry.templateId) === commonCostId && integer(entry.bagType, 1) === 1
                && integer(entry.objectId) === 0 ? positive(entry.count) : 0), 0);
            if (commonCount < commonRequired) {
              return rejectPromotion('sylph-promotion-materials-required', [{
                templateId: materialId, required: materialCount, owned: specificCount,
              }, {
                templateId: commonCostId, required: commonRequired, owned: commonCount,
              }]);
            }
            nextInventory = consumeTemplate(nextInventory, commonCostId, commonRequired);
          }
        } else {
          // With the universal option unchecked, only matching promotion
          // stones can pay the full recipe requirement.
          if (specificCount < materialCount) {
            return rejectPromotion('sylph-promotion-materials-required', [{
              templateId: materialId, required: materialCount, owned: specificCount,
            }]);
          }
          nextInventory = consumeTemplate(nextInventory, materialId, materialCount);
        }
      } else {
        nextInventory = consumeTemplate(nextInventory, materialId, materialCount);
      }
      if (!nextInventory) {
        const owned = inventory.reduce((sum, entry) => sum
          + (integer(entry.templateId) === materialId && integer(entry.bagType, 1) === 1
            && integer(entry.objectId) === 0 ? positive(entry.count) : 0), 0);
        return rejectPromotion('sylph-promotion-materials-required', [{
          templateId: materialId, required: materialCount, owned,
        }]);
      }
    }
    if (integer(promotedTemplate.MasterType) !== 5) {
      return rejectPromotion('sylph-promotion-target-missing');
    }
    current.templateId = integer(recipe.NewMaterial);
    current.entryId = entryId;
    account.gameState = {
      ...state,
      inventory: nextInventory.map((entry) => integer(entry.id) === integer(current.id)
        && integer(entry.pos) === integer(current.pos)
        && integer(entry.bagType, 1) === integer(current.bagType, 1)
        && integer(entry.objectId) === integer(current.objectId) ? current : entry),
      gold: positive(state.gold) - positive(recipe.NeedGold),
    };
    response.petEntryId = entryId;
    response.petSuitId = positive(current.suitId || promotedTemplate.SuiteId);
    return {
      ok: true, response, petId: integer(request.petId), inventoryChanged: true,
      goldChanged: true, statsChanged: true, promotedTemplateId: integer(recipe.NewMaterial),
    };
  }
  if (op !== 0 && op !== 1) {
    return { ok: false, reason: 'unsupported-sylph-equipment-operation', response: { ...response, result: false } };
  }
  const refinements = { ...(state.sylphEquipmentRefinements || {}) };
  const refinementKey = `${integer(current.bagType, 1)}:${integer(current.objectId)}:${integer(current.pos)}:${integer(current.templateId)}`;
  if (op === 1) {
    const pending = refinements[refinementKey];
    if (!pending) {
      return { ok: false, reason: 'sylph-equipment-refinement-preview-required', response: { ...response, result: false } };
    }
    current.masterAttr = String(pending.masterAttr || '');
    current.sonAttr = String(pending.sonAttr || '');
    delete refinements[refinementKey];
    account.gameState = {
      ...state,
      inventory,
      sylphEquipmentRefinements: refinements,
    };
    response.masterAttr = current.masterAttr;
    response.sonAttr = current.sonAttr;
    return { ok: true, response, petId: integer(request.petId), inventoryChanged: true, statsChanged: true };
  }
  const refreshItemId = integer(template.Property6);
  if (refreshItemId <= 0) {
    return { ok: false, reason: 'sylph-equipment-refinement-unavailable', response: { ...response, result: false } };
  }
  const [baseCost, gradeStepCost] = String(options.petEquipRefreshCost || '5,1')
    .split(',').map((part) => Math.max(0, integer(part)));
  const refreshCost = Math.max(1, baseCost + gradeStepCost * Math.floor(positive(current.strengthenGrade) / 5));
  const nextInventory = consumeTemplate(inventory, refreshItemId, refreshCost);
  if (!nextInventory) {
    return { ok: false, reason: 'sylph-equipment-refresh-item-required', response: { ...response, result: false } };
  }
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const rolled = rollPetEquipmentAttributes(template, options, random);
  if (!rolled.masterAttr) {
    return { ok: false, reason: 'sylph-equipment-attribute-data-missing', response: { ...response, result: false } };
  }
  refinements[refinementKey] = rolled;
  account.gameState = {
    ...state,
    inventory: nextInventory,
    sylphEquipmentRefinements: refinements,
  };
  response.masterAttr = rolled.masterAttr;
  response.sonAttr = rolled.sonAttr;
  return { ok: true, response, petId: integer(request.petId), inventoryChanged: true, stateChanged: true };
}

module.exports = {
  POTENTIAL_FIELDS,
  POTENTIAL_ITEMS,
  POTENTIAL_ATTRIBUTE_FIELDS,
  activateSylphFromSeal,
  applyPetOperation,
  applySylphChallengeFormation,
  applySylphChallengeSkills,
  applyPetArtifactAppraisal,
  applyPetArtifactReforge,
  applyPetEquipmentResolve,
  applyPetEquipmentStrengthen,
  applyPetEquipmentSuccinct,
  addInventoryTemplateItems,
  initializeSylph,
  initializeSylphEquipmentAttributes,
  detailPayload,
  findPet,
  normalizedSylphs,
  petSkillProfile,
  petInfo,
  playerPetPayload,
};
