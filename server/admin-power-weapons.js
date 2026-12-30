'use strict';

// Admin (Mighty Weapon / Arma Poderosa) operations.
//
// Mighty weapons live in gameState.rareWeaponInfo — one entry per Type
// (4 Geiboruga, 5 Moer Attack, 6 Geiboriga, 10 Geigarig), each with a
// tempId (the star template), a level, an index (0 = equipped on the
// player, a guard id = socketed on that guard, -1 = unequipped) and a
// holePos. The in-game flows raise one thing at a time: a star-up costs
// weapon shards (901000X) plus Sasso Meteorite (9020002) plus gold, and
// a level-up costs gold plus Fate Stones (9020001, t_s_rareweaponupgrade
// by Type+Level) — reaching star 5 / level 350 on all four weapons that
// way would take thousands of shards and stones plus hundreds of
// millions of gold the player does not have. These helpers are the
// server-side counterpart: they use the weapon system's own data and
// write the entries directly — exactly like the in-game flows succeeding
// on every attempt. The HTTP route in index.js owns authentication,
// persistence (saveAccount) and pushing the snapshot to a live session
// (sendRareWeaponInfo, packet 553, and sendRareWeaponDrawInfo, 802).
//
// What "max" means, per weapon (all read from the bundled tables):
// - Star: the template with the highest Levelmax for the Type (star 5:
//   tempIds 405/505/605/1005). The NextTemplateId of the star-5 row
//   (406/506/606/1006) does not exist, so star 5 is the last star.
// - Level: that template's Levelmax (350).
// - Skill: each star template carries its SkillId (e.g. Moer Attack
//   50000041 at star 0 through 50000046 at star 5); the skill level is
//   the template's Star, so star 5 is skill level 5 (Furious Power
//   Lv. 5 on the maxed Moer Attack). No separate skill write is needed.
//
// The forge (Forjar tab) is the draw that feeds those upgrades: the
// Common pool (Type 4, "Forja Comum") costs Mithril (208101, 2000 per
// draw) and the Advanced pool (Type 5, "Forja Avançada") costs
// Adamantite (208102, 2000 per draw); draws yield Fate Stones, Sasso
// Meteorite and weapon shards, and every draw adds 1 point to the
// shared forge point pool (rareWeaponDrawPoint — both pools feed it).
// The forge has no terminal level: it is a repeatable draw, and the
// only milestone is the forge chest (ForgingChestExp "50,50" —
// claimable every 50 points, reward ForgingChestItem 2273204, a Mighty
// Weapon Shard Optional Chest). "Forged to max" therefore means:
// - every weapon at star 5 / level 350 (the forge's purpose, done);
// - the forge point pool at the chest threshold (50), so the chest is
//   claimable in-game right away;
// - Mithril and Adamantite topped up to 200,000 of each in the bag
//   (100 draws per pool, i.e. two more chest claims per pool), so the
//   player is never blocked by the 0 material the panel shows today.
//   A repeat call only tops up what was spent.
// The third pool (Type 6, Star Dust 208106) is closed in the bundled
// config (Open 0) and is left alone, as is its separate special point
// pool (rareWeaponSpecialDrawPoint).
//
// Deliberately untouched:
// - index / holePos (which weapon is equipped on the player, which are
//   socketed on guards — the equipped Moer Attack stays equipped),
//   pending draws (rareWeaponDraws), the pity counters
//   (rareWeaponGachaGuarantees) and gold: nothing is consumed.
//
// Everything here is pure with respect to the server process: no DB, no
// sockets, no globals. Options are the same shape the game handlers
// use: { templates, upgrades, controls, gachaSets, itemTemplates,
// skillTemplates, forgeChestExp, forgeChestItem, bagCapacity }.
// The inventory grant uses addInventoryTemplateItems (server/sylphs.js),
// the same helper the game handlers use, so bag capacity and the
// 99,999 MaxCount stacks are respected.

const { addInventoryTemplateItems } = require('./sylphs');
const {
  rareWeaponDrawSnapshot,
  rareWeaponMainSnapshot,
} = require('./rare-weapons');

const FORGE_MATERIAL_COMMON = 208101;
const FORGE_MATERIAL_ADVANCED = 208102;
const FORGE_MATERIAL_GRANT = 200000;
const FORGE_DRAW_COST = 2000;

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

function rowsOf(value) {
  return Array.isArray(value) ? value : [];
}

function itemTemplates(options = {}) {
  return asMap(options.itemTemplates);
}

function templateName(template) {
  if (!template) return '';
  return String(template.TemplateName_pt || template.TemplateName_en
    || template.TemplateName || '');
}

// The weapon Types, from the Call=1 (base) templates, in Type order.
function weaponTypes(options = {}) {
  const seen = new Map();
  for (const row of rowsOf(options.templates)) {
    if (integer(row && row.Call) !== 1) continue;
    const type = integer(row.Type);
    if (type > 0 && !seen.has(type)) seen.set(type, row);
  }
  return [...seen.values()].sort((a, b) => integer(a.Type) - integer(b.Type));
}

function templatesByType(type, options = {}) {
  return rowsOf(options.templates)
    .filter((row) => integer(row && row.Type) === integer(type))
    .sort((a, b) => integer(a.Levelmax) - integer(b.Levelmax));
}

function maxWeaponTemplate(type, options = {}) {
  const rows = templatesByType(type, options);
  return rows.length ? rows[rows.length - 1] : null;
}

function skillLevelFor(template, options = {}) {
  if (!template) return 0;
  const byId = asMap(options.skillTemplates);
  const skill = byId.get(integer(template.SkillId));
  if (skill) return Math.max(0, integer(skill.Grades, integer(template.Star, 0)));
  return Math.max(0, integer(template.Star, 0));
}

function forgeChestThresholds(options = {}) {
  return String(options.forgeChestExp || '').split(',')
    .map((value) => Math.max(0, integer(value)));
}

function forgeChestRewards(options = {}) {
  return String(options.forgeChestItem || '').split('|').map((pair) => {
    const [itemId, amount] = pair.split(',').map(Number);
    return { itemId: integer(itemId), amount: integer(amount) };
  }).filter((reward) => reward.itemId > 0 && reward.amount > 0);
}

function forgePool(controlType, materialId, options = {}) {
  const control = rowsOf(options.controls)
    .find((row) => integer(row && row.Type) === controlType) || null;
  const templates = itemTemplates(options);
  const material = templates.get(materialId) || null;
  return {
    controlType,
    templateId: control ? integer(control.TemplateId) : 0,
    open: control ? integer(control.Open, 0) === 1 : false,
    costPerDraw: FORGE_DRAW_COST,
    materialId,
    materialName: templateName(material),
  };
}

function materialCount(account, templateId) {
  const state = (account && account.gameState) || {};
  return (Array.isArray(state.inventory) ? state.inventory : [])
    .filter((entry) => integer(entry && entry.templateId) === templateId
      && integer(entry && entry.bagType, 1) === 1
      && integer(entry && entry.objectId) === 0)
    .reduce((sum, entry) => sum + positive(entry.count), 0);
}

function describeWeapon(entry, options = {}) {
  const type = integer(entry && entry.type);
  const template = asMap(options.templates).get(integer(entry && entry.tempId)) || null;
  const max = maxWeaponTemplate(type, options);
  const level = Math.max(-1, integer(entry && entry.level, -1));
  const levelMax = max ? Math.max(0, integer(max.Levelmax, 0)) : 0;
  const index = integer(entry && entry.index, -1);
  return {
    type,
    name: templateName(template) || (max ? templateName(max) : ''),
    tempId: integer(entry && entry.tempId),
    star: template ? Math.max(0, integer(template.Star, 0)) : 0,
    starMax: max ? Math.max(0, integer(max.Star, 0)) : 0,
    level,
    levelMax,
    skillId: template ? integer(template.SkillId) : 0,
    skillLevel: skillLevelFor(template, options),
    skillMax: max ? skillLevelFor(max, options) : 0,
    index,
    holePos: integer(entry && entry.holePos, -1),
    equippedOn: index === 0 ? 'player' : index > 0 ? `guard ${index}` : null,
    isMaxed: Boolean(max && integer(entry && entry.tempId) === integer(max.TemplateId)
      && level >= levelMax),
  };
}

function adminPowerWeaponsSummary(account, options = {}) {
  const snapshot = rareWeaponMainSnapshot(account, options.templates);
  const draw = rareWeaponDrawSnapshot(account);
  const thresholds = forgeChestThresholds(options);
  const rewards = forgeChestRewards(options);
  const templates = itemTemplates(options);
  const chest = rewards[0] || null;
  const chestTemplate = chest ? templates.get(chest.itemId) : null;
  const weapons = snapshot.info
    .map((entry) => describeWeapon(entry, options))
    .sort((a, b) => a.type - b.type);
  return {
    weapons,
    totalWeapons: weapons.length,
    maxedWeapons: weapons.filter((weapon) => weapon.isMaxed).length,
    forge: {
      common: forgePool(4, FORGE_MATERIAL_COMMON, options),
      advanced: forgePool(5, FORGE_MATERIAL_ADVANCED, options),
      materialCommon: materialCount(account, FORGE_MATERIAL_COMMON),
      materialAdvanced: materialCount(account, FORGE_MATERIAL_ADVANCED),
      materialGrant: FORGE_MATERIAL_GRANT,
      drawsPerMaterialGrant: Math.floor(FORGE_MATERIAL_GRANT / FORGE_DRAW_COST),
      drawPoint: draw.drawPoint,
      specialDrawPoint: draw.specialDrawPoint,
      chestThreshold: thresholds[0] || 0,
      chestReady: (thresholds[0] || 0) > 0 && draw.drawPoint >= (thresholds[0] || 0),
      chestItemId: chest ? chest.itemId : 0,
      chestItemName: chestTemplate ? templateName(chestTemplate) : '',
      chestItemAmount: chest ? chest.amount : 0,
    },
  };
}

// Bring every mighty weapon to star 5 / level 350 (skill level 5),
// bring the forge point pool to the chest threshold so the chest is
// claimable, and top Mithril + Adamantite up to 200,000 of each in the
// bag. Nothing is consumed; the equipped/socketed state is untouched.
// A second call changes nothing (the materials are only topped up when
// the stock is below the target — otherwise the forge is already maxed
// and nothing is added).
function adminMaxAllPowerWeapons(account, options = {}) {
  const types = weaponTypes(options);
  if (!types.length) {
    return { ok: false, reason: 'power-weapon-config-unavailable' };
  }
  const maxByType = new Map();
  for (const row of types) {
    const max = maxWeaponTemplate(integer(row.Type), options);
    if (!max || !integer(max.Levelmax)) {
      return { ok: false, reason: 'power-weapon-max-template-missing', type: integer(row.Type) };
    }
    maxByType.set(integer(row.Type), max);
  }
  const thresholds = forgeChestThresholds(options);
  const chestThreshold = thresholds[0] || 0;
  if (!chestThreshold) {
    return { ok: false, reason: 'power-weapon-forge-config-unavailable' };
  }
  const templates = itemTemplates(options);
  if (!templates.get(FORGE_MATERIAL_COMMON) || !templates.get(FORGE_MATERIAL_ADVANCED)) {
    return { ok: false, reason: 'power-weapon-forge-material-missing' };
  }

  const state = (account && account.gameState) || {};
  const snapshot = rareWeaponMainSnapshot(account, options.templates);
  const currentPoint = Math.max(0, integer(state.rareWeaponDrawPoint));
  const nextPoint = Math.max(currentPoint, chestThreshold);

  const changed = [];
  const alreadyMax = [];
  const nextInfo = snapshot.info.map((entry) => ({ ...entry }));
  for (const entry of nextInfo) {
    const max = maxByType.get(integer(entry.type));
    if (!max) continue;
    const before = describeWeapon(entry, options);
    if (integer(entry.tempId) === integer(max.TemplateId)
      && integer(entry.level) >= integer(max.Levelmax)) {
      alreadyMax.push(before);
      continue;
    }
    entry.tempId = integer(max.TemplateId);
    entry.level = integer(max.Levelmax);
    changed.push({
      ...describeWeapon(entry, options),
      tempIdBefore: before.tempId,
      levelBefore: before.level,
      starBefore: before.star,
    });
  }

  // Top the forge materials up to the target stock (200,000 of each —
  // 100 draws per pool), so a repeat call after the player spent some
  // restocks them, while a call with a full stock adds nothing.
  const grantCommon = Math.max(0, FORGE_MATERIAL_GRANT
    - materialCount(account, FORGE_MATERIAL_COMMON));
  const grantAdvanced = Math.max(0, FORGE_MATERIAL_GRANT
    - materialCount(account, FORGE_MATERIAL_ADVANCED));
  const needsMaterials = changed.length > 0 || nextPoint > currentPoint
    || grantCommon > 0 || grantAdvanced > 0;
  let nextInventory = Array.isArray(state.inventory)
    ? state.inventory.map((item) => ({ ...item })) : [];
  const granted = { common: 0, advanced: 0 };
  if (needsMaterials) {
    const capacity = Math.max(1, integer(
      options.bagCapacity ?? options.playerBagCapacity, 100));
    if (grantCommon > 0) {
      const withCommon = addInventoryTemplateItems(nextInventory, FORGE_MATERIAL_COMMON,
        grantCommon, { itemTemplates: templates, playerBagCapacity: capacity });
      if (!withCommon) return { ok: false, reason: 'power-weapon-bag-full' };
      nextInventory = withCommon;
      granted.common = grantCommon;
    }
    if (grantAdvanced > 0) {
      const withBoth = addInventoryTemplateItems(nextInventory, FORGE_MATERIAL_ADVANCED,
        grantAdvanced, { itemTemplates: templates, playerBagCapacity: capacity });
      if (!withBoth) return { ok: false, reason: 'power-weapon-bag-full' };
      nextInventory = withBoth;
      granted.advanced = grantAdvanced;
    }
  }

  account.gameState = {
    ...state,
    rareWeaponInfo: nextInfo,
    rareWeaponDrawPoint: nextPoint,
    inventory: nextInventory,
  };
  const summary = adminPowerWeaponsSummary(account, options);
  return {
    ok: true,
    changed,
    alreadyMax,
    granted,
    forgePointBefore: currentPoint,
    forgePointAfter: nextPoint,
    chestThreshold,
    weapons: summary.weapons,
    forge: summary.forge,
  };
}

module.exports = {
  FORGE_MATERIAL_COMMON,
  FORGE_MATERIAL_ADVANCED,
  FORGE_MATERIAL_GRANT,
  FORGE_DRAW_COST,
  adminMaxAllPowerWeapons,
  adminPowerWeaponsSummary,
  describeWeapon,
  maxWeaponTemplate,
  weaponTypes,
};
