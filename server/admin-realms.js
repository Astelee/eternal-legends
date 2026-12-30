'use strict';

// Admin (Realms / rune holes) operations.
//
// The in-game panel the player calls "Reinos" is the rune-hole system
// (language key armyII.SkillFrame.runeHole, "Realms"): one hole per realm
// — Midgard (1), Asgard (2), Hel (3), Nifl (4), Muspel (5), Jotun (6) —
// each with 5 jewel slots (gameState.runeHoles[].pos) holding rune gems
// (bagType 26, equipped) plus a hole grade and an engraved skill. The
// in-game flows raise one thing at a time: opening a slot costs Realm
// Drills (template 4010001, RuneOpen_Cost 0,0,0,1,3), upgrading a hole
// one grade costs drills (t_s_upgradetemplate Types=201, grades 1-10,
// Data 10-100), engraving a skill is a random roll (Effect_Engraving_Cost
// 5 drills) and strengthening a gem one grade costs Jewel Shards
// (t_s_upgradetemplate Types=200, runeNum). Bringing every hole to max
// that way would take hundreds of drills and tens of thousands of shards
// the player does not have. These helpers are the server-side
// counterpart: they use the realm system's own data and write the holes
// directly — every position open, grade 10, one Legendary (SonType 425)
// gem of each requested type at strengthen grade 50, and the best
// engraved skill the maxed stats activate — exactly like the in-game
// flows succeeding on every attempt. The HTTP route in index.js owns
// authentication, persistence (saveAccount) and pushing the snapshot to
// a live session (sendRuneHoleInfo, packet 4980).
//
// The requested jewels ("ataque, crítico, crítico e ataque, bloqueio,
// defesa e resistência") list 7 attributes, but a hole has 5 slots and
// the game forbids two gems of the same type in one hole
// ('duplicate-rune-gem-type', server/rune-gems.js). The 7 collapse to
// the 5 distinct types, in the order listed: Attack, Crit (ForceHit),
// Block (Parry), Defence, MagicDefence (Resistência). They map to the
// pure single-stat Legendary gems (SonType 425, RuneGemTypes 6/11/12/8/9):
//   Attack 4155006, Crit 4155011, Block 4155012, Defence 4155008,
//   MagicDefence 4155009.
// SonType 425 is the best gem family: highest base stats in
// t_s_runegem (60 at grade 1) and highest strengthen cap (grade 50 in
// t_s_upgradetemplate Types=200). At grade 50 each pure gem gives 1530
// of its stat; hole grade 10 adds +20% (Types=201 TemplateId 20), so
// each hole contributes 1836 Attack, 1836 Defence, 1836 MagicDefence,
// 1836 ForceHit and 1836 Parry.
//
// Out of scope, deliberately untouched:
// - Holes whose open level (RuneHole_OpenLevel 35,40,...,80) is above
//   the character grade: the game reports them locked
//   ('rune-hole-locked'), so they are reported and skipped, not forced
//   open. (At grade 160 all 10 holes are open.)
// - Gems the player already owns in the rune bag (bagType 25): the
//   endpoint creates fresh Legendary gems for empty slots instead of
//   consuming his bag; the bag is left exactly as it was, except that
//   a non-target gem unloaded from a slot is returned to it (the same
//   rule as the in-game Replace flow).
// - The second talent tree, mounts, equipment, fashion, pets, gold,
//   shards, drills and energy: nothing is consumed and nothing else
//   is touched.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers use:
//   { openLevels, upgradeRows, strengthenRows, activationRows,
//     skillTemplates, runeGemRows, itemTemplates }

const { returnRuneGemToInventory, RUNE_EQUIPMENT_BAG_TYPE } = require('./rune-gems');
const {
  RUNE_HOLE_SLOT_COUNT,
  runeHoleActivationMap,
  runeGemProperties,
  validRuneHoleSkills,
} = require('./rune-holes');

const REALM_HOLE_NAMES = ['Midgard', 'Asgard', 'Hel', 'Nifl', 'Muspel', 'Jotun'];
const REALM_DRILL_TEMPLATE_ID = 4010001;

// The 5 jewel types, in the order Diego listed the distinct attributes:
// Attack, Crit, Block, Defence, MagicDefence (Resistência).
const TARGET_GEM_TYPES = [
  { key: 'Attack', runeGemType: 6, name: 'Attack', namePt: 'Ataque' },
  { key: 'ForceHit', runeGemType: 11, name: 'Crit', namePt: 'Crítico' },
  { key: 'Parry', runeGemType: 12, name: 'Block', namePt: 'Bloqueio' },
  { key: 'Defence', runeGemType: 8, name: 'Defence', namePt: 'Defesa' },
  { key: 'MagicDefence', runeGemType: 9, name: 'MagicDefence', namePt: 'Resistência' },
];
const TARGET_GEM_SON_TYPE = 425;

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
  return asMap(options.itemTemplates);
}

function parseIntegerList(value) {
  if (Array.isArray(value)) return value.map((entry) => Number(entry) || 0);
  return String(value == null ? '' : value).split(',').map((entry) => Number(entry.trim()) || 0);
}

function runeHoleOpenLevels(options = {}) {
  return parseIntegerList(options.openLevels).filter((value) => value > 0);
}

function openHoleIds(account, options = {}) {
  const levels = runeHoleOpenLevels(options);
  const grade = Math.max(0, Math.floor(Number(account && account.grade) || 0));
  const ids = [];
  for (let index = 0; index < levels.length; index += 1) {
    if (levels[index] <= grade) ids.push(index + 1);
  }
  return ids;
}

function holeMaxGrade(options = {}) {
  const rows = (Array.isArray(options.upgradeRows) ? options.upgradeRows : [])
    .filter((row) => Number(row && row.Types) === 201);
  if (!rows.length) return 0;
  return Math.max(...rows.map((row) => integer(row.Grades, 0)));
}

function gemMaxGrade(sonType, options = {}) {
  const rows = (Array.isArray(options.strengthenRows) ? options.strengthenRows : [])
    .filter((row) => Number(row && row.Types) === 200
      && Number(row && row.TemplateId) === Number(sonType));
  if (!rows.length) return 0;
  return Math.max(...rows.map((row) => integer(row.Grades, 0)));
}

// The Legendary (SonType 425) gem template for a RuneGemTypes value, or
// null when the bundled item table has none.
function targetGemTemplate(runeGemType, options = {}) {
  const templates = itemTemplates(options);
  for (const template of templates.values()) {
    if (Number(template.MasterType) === 2
      && Number(template.SonType) === TARGET_GEM_SON_TYPE
      && Number(template.Property1) === Number(runeGemType)) {
      return template;
    }
  }
  return null;
}

function targetGemTemplates(options = {}) {
  return TARGET_GEM_TYPES.map((type) => ({
    ...type,
    template: targetGemTemplate(type.runeGemType, options),
    templateId: integer(targetGemTemplate(type.runeGemType, options)
      && targetGemTemplate(type.runeGemType, options).TemplateId),
  }));
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_en || template.TemplateName_pt
    || template.TemplateName || '');
}

function normalizeRunePositions(value) {
  const source = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(',');
  return Array.from({ length: RUNE_HOLE_SLOT_COUNT }, (_, index) => {
    const parsed = Number(source[index]);
    return Number.isInteger(parsed) && parsed >= -1 ? parsed : 0;
  });
}

function normalizedStoredHoles(gameState) {
  const raw = gameState && gameState.runeHoles;
  const values = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : [];
  const result = new Map();
  for (const entry of values) {
    const holeId = Math.floor(Number(entry && entry.holeId) || 0);
    if (holeId < 1) continue;
    result.set(holeId, {
      id: Math.max(0, Math.floor(Number(entry.id) || holeId)),
      holeId,
      exp: Math.max(0, Math.floor(Number(entry.exp) || 0)),
      grade: Math.max(0, Math.floor(Number(entry.grade) || 0)),
      skill: Math.max(0, Math.floor(Number(entry.skill) || 0)),
      pos: normalizeRunePositions(entry.pos),
      tempSkillId: Math.max(0, Math.floor(Number(entry.tempSkillId) || 0)),
    });
  }
  return result;
}

function gemStatTotals(hole, inventory, options = {}) {
  const equipped = new Map((Array.isArray(inventory) ? inventory : [])
    .filter((item) => Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE)
    .map((item) => [Number(item && item.id), item]));
  const templates = itemTemplates(options);
  const upgrade = (Array.isArray(options.upgradeRows) ? options.upgradeRows : [])
    .find((row) => Number(row && row.Types) === 201
      && Number(row && row.Grades) === Number(hole.grade));
  const rate = Math.max(0, Number(upgrade && upgrade.TemplateId) || 0) / 100;
  const totals = {};
  for (const objectId of hole.pos) {
    if (objectId <= 0) continue;
    const item = equipped.get(objectId);
    const template = item && templates.get(Number(item.templateId));
    const properties = runeGemProperties(item, template, options.runeGemRows);
    for (const [key, value] of Object.entries(properties)) {
      const scaled = Math.floor((Number(value) || 0) * (1 + rate));
      if (scaled) totals[key] = (Number(totals[key]) || 0) + scaled;
    }
  }
  return totals;
}

// The best engraved skill for a hole: among the valid candidates for the
// character class, the one whose activation requirements the hole's (maxed)
// stat totals meet, preferring the highest activation tier (TemplateId)
// and then the highest skill id. Returns 0 when no candidate is met —
// the hole keeps no skill rather than an inactive one.
function bestHoleSkill(hole, inventory, account, options = {}) {
  const candidates = validRuneHoleSkills(options, account && account.job);
  if (!candidates.length) return 0;
  const activations = runeHoleActivationMap(options.activationRows);
  const totals = gemStatTotals(hole, inventory, options);
  const statKeys = ['Attack', 'Defence', 'ForceHit', 'Live', 'MagicAttack', 'MagicDefence', 'Parry'];
  let best = 0;
  let bestTier = -1;
  for (const skillId of candidates) {
    const activation = activations.get(Number(skillId));
    if (!activation) continue;
    const met = statKeys.every((key) => (
      Math.floor(Number(totals[key]) || 0) >= Math.max(0, Number(activation[key]) || 0)
    ));
    if (!met) continue;
    const tier = Math.max(0, Number(activation.TemplateId) || 0);
    if (tier > bestTier || (tier === bestTier && Number(skillId) > Number(best))) {
      best = Number(skillId);
      bestTier = tier;
    }
  }
  return best;
}

function describeGem(item, options = {}) {
  if (!item) return null;
  const template = itemTemplates(options).get(Number(item.templateId)) || null;
  const type = TARGET_GEM_TYPES.find((entry) => Number(entry.runeGemType)
    === Number(template && template.Property1)) || null;
  return {
    itemId: integer(item.id),
    templateId: integer(item.templateId),
    name: templateName(template) || String(item.name || ''),
    runeGemType: template ? integer(template.Property1) : 0,
    typeKey: type ? type.key : '',
    typeNamePt: type ? type.namePt : '',
    strengthenGrade: Math.max(0, integer(item.strengthenGrade, 0)),
    isTargetType: Boolean(type),
  };
}

function describeHole(hole, inventory, options = {}) {
  const equipped = new Map((Array.isArray(inventory) ? inventory : [])
    .filter((item) => Number(item && item.bagType) === RUNE_EQUIPMENT_BAG_TYPE)
    .map((item) => [Number(item && item.id), item]));
  const maxGrade = holeMaxGrade(options);
  const positions = hole.pos.map((objectId, index) => {
    const slot = index + 1;
    if (objectId === 0) return { slot, state: 'locked', gem: null };
    if (objectId < 0) return { slot, state: 'empty', gem: null };
    const item = equipped.get(objectId);
    if (!item) return { slot, state: 'missing', gem: null };
    return { slot, state: 'equipped', gem: describeGem(item, options) };
  });
  return {
    holeId: hole.holeId,
    name: REALM_HOLE_NAMES[hole.holeId - 1] || null,
    openLevel: runeHoleOpenLevels(options)[hole.holeId - 1] || 0,
    grade: Math.max(0, integer(hole.grade, 0)),
    gradeMax: maxGrade,
    skill: Math.max(0, integer(hole.skill, 0)),
    tempSkillId: Math.max(0, integer(hole.tempSkillId, 0)),
    positions,
    isMaxed: hole.grade >= maxGrade && maxGrade > 0
      && positions.every((position) => position.state === 'equipped'
        && position.gem && position.gem.isTargetType
        && position.gem.strengthenGrade >= gemMaxGrade(TARGET_GEM_SON_TYPE, options)),
  };
}

function adminRealmSummary(account, options = {}) {
  const state = (account && account.gameState) || {};
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const stored = normalizedStoredHoles(state);
  const open = openHoleIds(account, options);
  const holes = open.map((holeId) => {
    const hole = stored.get(holeId) || {
      id: holeId, holeId, exp: 0, grade: 0, skill: 0,
      pos: Array(RUNE_HOLE_SLOT_COUNT).fill(0), tempSkillId: 0,
    };
    return describeHole(hole, inventory, options);
  });
  const locked = runeHoleOpenLevels(options)
    .map((level, index) => ({ holeId: index + 1, openLevel: level }))
    .filter((entry) => !open.includes(entry.holeId));
  return {
    holes,
    totalHoles: holes.length,
    maxedHoles: holes.filter((hole) => hole.isMaxed).length,
    lockedHoles: locked,
    targetGems: targetGemTemplates(options).map((entry) => ({
      key: entry.key,
      namePt: entry.namePt,
      runeGemType: entry.runeGemType,
      templateId: entry.templateId,
      templateKnown: Boolean(entry.template),
    })),
    holeMaxGrade: holeMaxGrade(options),
    gemMaxGrade: gemMaxGrade(TARGET_GEM_SON_TYPE, options),
  };
}

// Bring every open hole to max: all 5 positions open, grade 10, one
// Legendary gem of each target type at strengthen grade 50, and the best
// engraved skill the maxed stats activate. Gems already equipped keep
// their item (raised to 50 in place); a non-target gem in a slot is
// returned to the rune bag; empty slots get a fresh Legendary gem.
// Nothing is consumed. A second call changes nothing.
function adminMaxAllRealms(account, options = {}) {
  const state = (account && account.gameState) || {};
  const maxGrade = holeMaxGrade(options);
  const maxGemGrade = gemMaxGrade(TARGET_GEM_SON_TYPE, options);
  const targets = targetGemTemplates(options);
  if (!maxGrade || !maxGemGrade) {
    return { ok: false, reason: 'realm-max-config-unavailable' };
  }
  const missingTarget = targets.find((entry) => !entry.template);
  if (missingTarget) {
    return { ok: false, reason: 'realm-target-gem-missing', runeGemType: missingTarget.runeGemType };
  }
  const open = openHoleIds(account, options);
  if (!open.length) return { ok: false, reason: 'realm-no-open-hole' };

  const stored = normalizedStoredHoles(state);
  const nextInventory = (Array.isArray(state.inventory) ? state.inventory : [])
    .map((entry) => ({ ...entry }));
  const byItemId = new Map(nextInventory
    .map((item, index) => [Number(item && item.id), index])
    .filter(([id]) => id > 0));
  let nextId = nextInventory.reduce((max, item) => Math.max(max, integer(item && item.id, 0)), 0) + 1;

  const nextHoles = new Map();
  for (const [holeId, hole] of stored) nextHoles.set(holeId, { ...hole, pos: [...hole.pos] });

  const changed = [];
  const alreadyMax = [];
  const unloaded = [];
  const created = [];
  for (const holeId of open) {
    const before = describeHole(stored.get(holeId) || {
      id: holeId, holeId, exp: 0, grade: 0, skill: 0,
      pos: Array(RUNE_HOLE_SLOT_COUNT).fill(0), tempSkillId: 0,
    }, nextInventory, options);
    const hole = nextHoles.get(holeId) || {
      id: holeId, holeId, exp: 0, grade: 0, skill: 0,
      pos: Array(RUNE_HOLE_SLOT_COUNT).fill(0), tempSkillId: 0,
    };
    let holeChanged = false;
    if (hole.grade !== maxGrade) {
      hole.grade = maxGrade;
      holeChanged = true;
    }
    for (let slot = 0; slot < RUNE_HOLE_SLOT_COUNT; slot += 1) {
      const target = targets[slot];
      const occupantId = hole.pos[slot];
      const occupant = occupantId > 0 ? nextInventory[byItemId.get(occupantId)] : null;
      const occupantTemplate = occupant
        ? itemTemplates(options).get(Number(occupant.templateId)) : null;
      const occupantIsTarget = Boolean(occupant && occupantTemplate
        && Number(occupantTemplate.MasterType) === 2
        && Number(occupantTemplate.SonType) === TARGET_GEM_SON_TYPE
        && Number(occupantTemplate.Property1) === Number(target.runeGemType));
      if (occupantIsTarget) {
        if (Number(occupant.strengthenGrade) !== maxGemGrade || Number(occupant.gp) !== 0) {
          occupant.strengthenGrade = maxGemGrade;
          occupant.gp = 0;
          holeChanged = true;
        }
        continue;
      }
      if (occupant) {
        // A non-target gem in the slot goes back to the rune bag (the
        // in-game Replace flow preserves it the same way).
        const returned = returnRuneGemToInventory(occupant, nextInventory, state, options);
        if (returned) unloaded.push(describeGem(occupant, options));
      }
      const createdItem = {
        id: nextId++,
        templateId: Number(target.template.TemplateId),
        count: 1,
        bagType: RUNE_EQUIPMENT_BAG_TYPE,
        objectId: 0,
        pos: (holeId - 1) * 10 + slot,
        bind: true,
        strengthenGrade: maxGemGrade,
        gp: 0,
        userId: integer(account.userId, 0),
      };
      nextInventory.push(createdItem);
      byItemId.set(createdItem.id, nextInventory.length - 1);
      hole.pos[slot] = createdItem.id;
      created.push(describeGem(createdItem, options));
      holeChanged = true;
    }
    // Engrave the best skill the maxed stats activate, keeping an
    // already-active skill the player has.
    const activations = runeHoleActivationMap(options.activationRows);
    const currentSkill = Math.max(0, integer(hole.skill, 0));
    const currentActivation = activations.get(currentSkill);
    const totals = gemStatTotals(hole, nextInventory, options);
    const statKeys = ['Attack', 'Defence', 'ForceHit', 'Live', 'MagicAttack', 'MagicDefence', 'Parry'];
    const currentMet = Boolean(currentSkill && currentActivation
      && statKeys.every((key) => Math.floor(Number(totals[key]) || 0)
        >= Math.max(0, Number(currentActivation[key]) || 0)));
    if (!currentMet) {
      const best = bestHoleSkill(hole, nextInventory, account, options);
      if (best && best !== currentSkill) {
        hole.skill = best;
        hole.tempSkillId = 0;
        holeChanged = true;
      } else if (!best && currentSkill) {
        hole.skill = 0;
        hole.tempSkillId = 0;
        holeChanged = true;
      }
    } else if (hole.tempSkillId) {
      hole.tempSkillId = 0;
      holeChanged = true;
    }
    nextHoles.set(holeId, hole);
    const after = describeHole(hole, nextInventory, options);
    if (holeChanged) changed.push({ ...after, gradeBefore: before.grade, skillBefore: before.skill });
    else alreadyMax.push(after);
  }

  const nextState = {
    ...state,
    runeHoles: [...nextHoles.values()].sort((a, b) => a.holeId - b.holeId),
    inventory: nextInventory,
  };
  account.gameState = nextState;
  return {
    ok: true,
    changed,
    alreadyMax,
    unloaded,
    created,
    holes: adminRealmSummary(account, options).holes,
    holeMaxGrade: maxGrade,
    gemMaxGrade: maxGemGrade,
  };
}

module.exports = {
  REALM_HOLE_NAMES,
  TARGET_GEM_TYPES,
  TARGET_GEM_SON_TYPE,
  REALM_DRILL_TEMPLATE_ID,
  adminMaxAllRealms,
  adminRealmSummary,
  bestHoleSkill,
  gemMaxGrade,
  holeMaxGrade,
  openHoleIds,
  targetGemTemplates,
};
