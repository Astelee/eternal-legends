'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  FORGE_MATERIAL_ADVANCED,
  FORGE_MATERIAL_COMMON,
  FORGE_MATERIAL_GRANT,
  adminMaxAllPowerWeapons,
  adminPowerWeaponsSummary,
  maxWeaponTemplate,
  weaponTypes,
} = require('./admin-power-weapons');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

function configMap() {
  const filename = fs.readdirSync(DATA_DIR)
    .find((entry) => entry.startsWith('release-config-map-') && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf8'));
}

function table(name) {
  const map = configMap();
  const mapped = map[`res/release/config/${name}.json`];
  const filename = mapped ? path.basename(mapped)
    : fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const templates = table('t_s_rareweapontemplate');
const upgrades = table('t_s_rareweaponupgrade');
const controls = table('t_s_gachacontrol');
const gachaSets = table('t_s_gachaset');
const skillTemplates = new Map(table('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const itemTemplates = new Map(table('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));

function configRows(name) {
  const rows = table('t_s_config');
  const row = rows.find((entry) => entry.ConfigName === name);
  return row ? String(row.ConfigValue) : '';
}

function options(overrides = {}) {
  return {
    templates,
    upgrades,
    controls,
    gachaSets,
    itemTemplates,
    skillTemplates,
    forgeChestExp: configRows('ForgingChestExp'),
    forgeChestItem: configRows('ForgingChestItem'),
    bagCapacity: 500,
    ...overrides,
  };
}

const USER_ID = 7004;

function weaponEntry(type, tempId, level, index, holePos = -1) {
  return { tempId, type, level, index, holePos };
}

// Dex-like account, from the prints: Moer Attack star 5 level 350
// equipped on the player, Geiboruga star 4 level 303, Geiboriga star 0
// level 2, Geigarig star 0 level 0, no forge material at all.
function dexLikeAccount() {
  return {
    userId: USER_ID,
    grade: 160,
    job: 2,
    gameState: {
      gold: 1878000000,
      rareWeaponInfo: [
        weaponEntry(4, 404, 303, -1),
        weaponEntry(5, 505, 350, 0),
        weaponEntry(6, 600, 2, -1),
        weaponEntry(10, 1000, 0, -1),
      ],
      rareWeaponDrawPoint: 0,
      rareWeaponSpecialDrawPoint: 0,
      inventory: [
        { id: 1, templateId: 9020001, count: 500, bagType: 1, objectId: 0, pos: 0 },
        { id: 2, templateId: 9010005, count: 100, bagType: 1, objectId: 0, pos: 1 },
      ],
    },
  };
}

test('real data: 4 mighty weapons, each maxes at star 5 / level 350 / skill 5', () => {
  assert.deepEqual(weaponTypes(options()).map((row) => row.Type), [4, 5, 6, 10]);
  const expected = new Map([
    [4, { tempId: 405, skillId: 50000036 }],
    [5, { tempId: 505, skillId: 50000046 }],
    [6, { tempId: 605, skillId: 50000056 }],
    [10, { tempId: 1005, skillId: 50000096 }],
  ]);
  for (const [type, want] of expected) {
    const max = maxWeaponTemplate(type, options());
    assert.equal(max.TemplateId, want.tempId, `type ${type} tempId`);
    assert.equal(max.Levelmax, 350, `type ${type} level`);
    assert.equal(max.Star, 5, `type ${type} star`);
    assert.equal(max.SkillId, want.skillId, `type ${type} skill`);
    // The next template does not exist: star 5 is the last star.
    assert.equal(templates.some((row) => Number(row.TemplateId) === Number(max.NextTemplateId)),
      false, `type ${type} next template`);
    const skill = skillTemplates.get(want.skillId);
    assert.equal(Number(skill.Grades), 5, `type ${type} skill level`);
  }
  // Forge: Common costs Mithril 208101, Advanced costs Adamantite
  // 208102, 2000 per draw; the chest is every 50 points and pays a
  // Mighty Weapon Shard Optional Chest (2273204). The Type-6 pool is
  // closed (Open 0).
  const common = controls.find((row) => Number(row.Type) === 4);
  const advanced = controls.find((row) => Number(row.Type) === 5);
  const closed = controls.find((row) => Number(row.Type) === 6);
  assert.equal(common.Cost, '208101,2000');
  assert.equal(advanced.Cost, '208102,2000');
  assert.equal(Number(closed.Open), 0);
  assert.equal(configRows('ForgingChestExp'), '50,50');
  assert.equal(configRows('ForgingChestItem'), '2273204,1|2273204,1');
  assert.equal(itemTemplates.get(2273204).TemplateName_en,
    'Mighty Weapon Shard Optional Chest (Orange)');
  assert.equal(itemTemplates.get(FORGE_MATERIAL_COMMON).TemplateName_en, 'Mithril');
  assert.equal(itemTemplates.get(FORGE_MATERIAL_ADVANCED).TemplateName_en, 'Adamantite');
});

test('summary reports the Dex-like state: 1 of 4 maxed, forge at 0, chest not ready', () => {
  const summary = adminPowerWeaponsSummary(dexLikeAccount(), options());
  assert.equal(summary.totalWeapons, 4);
  assert.equal(summary.maxedWeapons, 1);
  const moer = summary.weapons.find((weapon) => weapon.type === 5);
  assert.equal(moer.tempId, 505);
  assert.equal(moer.star, 5);
  assert.equal(moer.level, 350);
  assert.equal(moer.skillLevel, 5);
  assert.equal(moer.equippedOn, 'player');
  assert.equal(moer.isMaxed, true);
  const geiboruga = summary.weapons.find((weapon) => weapon.type === 4);
  assert.equal(geiboruga.tempId, 404);
  assert.equal(geiboruga.star, 4);
  assert.equal(geiboruga.level, 303);
  assert.equal(geiboruga.isMaxed, false);
  assert.equal(summary.forge.materialCommon, 0);
  assert.equal(summary.forge.materialAdvanced, 0);
  assert.equal(summary.forge.drawPoint, 0);
  assert.equal(summary.forge.chestThreshold, 50);
  assert.equal(summary.forge.chestReady, false);
  assert.equal(summary.forge.chestItemName, 'Baú Opcional de Frags. Arma Poderosa (Laranja)');
});

test('max-all: all 4 weapons to star 5 / level 350, forge points to 50, materials topped up', () => {
  const account = dexLikeAccount();
  const result = adminMaxAllPowerWeapons(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.changed.length, 3);
  assert.equal(result.alreadyMax.length, 1);
  assert.deepEqual(result.granted, { common: FORGE_MATERIAL_GRANT, advanced: FORGE_MATERIAL_GRANT });
  assert.equal(result.forgePointBefore, 0);
  assert.equal(result.forgePointAfter, 50);
  assert.equal(result.chestThreshold, 50);
  for (const weapon of result.weapons) {
    assert.equal(weapon.star, 5, `type ${weapon.type} star`);
    assert.equal(weapon.level, 350, `type ${weapon.type} level`);
    assert.equal(weapon.skillLevel, 5, `type ${weapon.type} skill`);
    assert.equal(weapon.isMaxed, true, `type ${weapon.type} maxed`);
  }
  assert.deepEqual(result.weapons.map((weapon) => weapon.tempId), [405, 505, 605, 1005]);
  // The equipped Moer Attack stays equipped on the player; the others
  // stay unequipped. Nothing else in the weapon entries changes.
  const moer = account.gameState.rareWeaponInfo.find((entry) => entry.type === 5);
  assert.equal(moer.index, 0);
  assert.equal(moer.holePos, -1);
  assert.ok(account.gameState.rareWeaponInfo
    .filter((entry) => entry.type !== 5).every((entry) => entry.index === -1));
  // Materials topped up to 200,000 of each (100 draws per pool).
  assert.equal(result.forge.materialCommon, FORGE_MATERIAL_GRANT);
  assert.equal(result.forge.materialAdvanced, FORGE_MATERIAL_GRANT);
  assert.equal(result.forge.drawPoint, 50);
  assert.equal(result.forge.chestReady, true);
  // Nothing consumed: gold and the existing bag items are untouched.
  assert.equal(account.gameState.gold, 1878000000);
  assert.equal(account.gameState.inventory
    .find((item) => item.templateId === 9020001).count, 500);
  assert.equal(account.gameState.inventory
    .find((item) => item.templateId === 9010005).count, 100);
  assert.equal(account.gameState.rareWeaponSpecialDrawPoint, 0,
    'the closed Type-6 pool is left alone');
});

test('max-all is idempotent: a second call changes nothing', () => {
  const account = dexLikeAccount();
  adminMaxAllPowerWeapons(account, options());
  const before = JSON.stringify(account.gameState);
  const result = adminMaxAllPowerWeapons(account, options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.changed, []);
  assert.deepEqual(result.alreadyMax.length, 4);
  assert.deepEqual(result.granted, { common: 0, advanced: 0 });
  assert.equal(result.forgePointBefore, 50);
  assert.equal(result.forgePointAfter, 50);
  assert.equal(JSON.stringify(account.gameState), before);
});

test('max-all tops up materials spent after the first call', () => {
  const account = dexLikeAccount();
  adminMaxAllPowerWeapons(account, options());
  // Diego spends 150,000 Mithril on draws (leaving 50,000); the next
  // call restocks it to the 200,000 target.
  const inventory = account.gameState.inventory
    .filter((item) => item.templateId !== FORGE_MATERIAL_COMMON);
  inventory.push({
    id: 99, templateId: FORGE_MATERIAL_COMMON, count: 50000,
    bagType: 1, objectId: 0, pos: 2,
  });
  account.gameState.inventory = inventory;
  const result = adminMaxAllPowerWeapons(account, options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.changed, []);
  assert.equal(result.granted.common, 150000);
  assert.equal(result.granted.advanced, 0);
  assert.equal(result.forge.materialCommon, FORGE_MATERIAL_GRANT);
});

test('max-all keeps a point pool above the threshold instead of lowering it', () => {
  const account = dexLikeAccount();
  account.gameState.rareWeaponDrawPoint = 120;
  const result = adminMaxAllPowerWeapons(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.forgePointBefore, 120);
  assert.equal(result.forgePointAfter, 120);
});

test('max-all fails without changing anything when the bag is full', () => {
  const account = dexLikeAccount();
  const result = adminMaxAllPowerWeapons(account, { ...options(), bagCapacity: 2 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'power-weapon-bag-full');
  assert.equal(account.gameState.rareWeaponInfo
    .find((entry) => entry.type === 4).tempId, 404);
  assert.equal(account.gameState.rareWeaponDrawPoint, 0);
});
