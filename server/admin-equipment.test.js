'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  EQUIPMENT_MAX_MOULD_GRADE,
  EQUIPMENT_TARGETS,
  REFINEMENT_LINES,
  adminEquipmentSummary,
  adminMaxForgeRefine,
  lineTemplatesFor,
} = require('./admin-equipment');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');
const DATA_DIR = path.join(__dirname, 'data');

// Resolve through the same release-config map the server uses, so the
// test reads exactly the tables the live server loads.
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

function mapTable(name) {
  return new Map(table(name).map((row) => [Number(row.TemplateId), row]));
}

const itemTemplates = mapTable('t_s_itemtemplate');
const skillTemplates = mapTable('t_s_skilltemplate');
const options = { itemTemplates, skillTemplates };

const USER_ID = 7001;

function equippedEntry(templateId, overrides = {}) {
  return {
    id: 100 + templateId % 100,
    templateId,
    pos: overrides.pos ?? 0,
    bagType: 4,
    objectId: USER_ID,
    count: 1,
    bind: true,
    strengthenGrade: 160,
    mouldGrade: overrides.mouldGrade ?? 0,
    blessValue: overrides.blessValue ?? 0,
    randomSkill_1: overrides.randomSkill_1 ?? 0,
    randomSkill_2: overrides.randomSkill_2 ?? 0,
    randomSkill_3: overrides.randomSkill_3 ?? 0,
    randomSkill_4: overrides.randomSkill_4 ?? 0,
    randomSkill_5: overrides.randomSkill_5 ?? 0,
    randomLock_1: overrides.randomLock_1 ?? false,
    randomLock_2: overrides.randomLock_2 ?? false,
    randomLock_3: overrides.randomLock_3 ?? false,
    randomLock_4: overrides.randomLock_4 ?? false,
    randomLock_5: overrides.randomLock_5 ?? false,
  };
}

function account(inventory = []) {
  return {
    userId: USER_ID,
    grade: 160,
    gameState: { gold: 2000000000, inventory },
  };
}

function fullInventory() {
  // Besta part-way forged (Rank 12 Estrelas 2 = mouldGrade 82, like the
  // live Dex); Capacete with the exact lines from Diego's print.
  return [
    equippedEntry(2019201, { pos: 0, mouldGrade: 82, blessValue: 5 }),
    equippedEntry(2019203, {
      pos: 1,
      mouldGrade: 40,
      randomSkill_1: 310096,
      randomSkill_2: 301089,
      randomSkill_3: 302094,
      randomSkill_4: 306084,
      randomSkill_5: 321089,
      randomLock_3: true,
    }),
    equippedEntry(2019204, { pos: 2, mouldGrade: 10 }),
    equippedEntry(2019206, { pos: 3 }),
    equippedEntry(1180010, { pos: 4, mouldGrade: 160 }),
    equippedEntry(2019217, { pos: 5 }),
    equippedEntry(2019227, { pos: 6, mouldGrade: 160, blessValue: 0 }),
    equippedEntry(2019218, { pos: 7 }),
    equippedEntry(2019228, { pos: 8 }),
    equippedEntry(1170010, { pos: 9, mouldGrade: 3 }),
    // Out of scope: the Holy Dragon Insignia sits in the equipment bag
    // but the blacksmith does not accept it.
    equippedEntry(30100001, { pos: 10, strengthenGrade: 0 }),
  ];
}

test('the ten targets are job-change gear with five refinement lines', () => {
  assert.equal(EQUIPMENT_TARGETS.length, 10);
  for (const target of EQUIPMENT_TARGETS) {
    const template = itemTemplates.get(target.templateId);
    assert.ok(template, `item template for ${target.templateId}`);
    assert.equal(Number(template.MasterType), 1, `${target.templateId} MasterType`);
    assert.equal(Number(template.Property6), 1, `${target.templateId} is job-change`);
    assert.ok(Number(template.StrengthenMax) >= 160, `${target.templateId} StrengthenMax`);
    assert.ok(Number(template.RandomSkillCount) >= 5, `${target.templateId} RandomSkillCount`);
  }
  assert.deepEqual(
    EQUIPMENT_TARGETS.filter((target) => target.side === 'red').map((t) => t.templateId),
    [2019201, 2019203, 2019204, 2019206, 1180010],
  );
  assert.deepEqual(
    EQUIPMENT_TARGETS.filter((target) => target.side === 'green').map((t) => t.templateId),
    [2019217, 2019227, 2019218, 2019228, 1170010],
  );
});

test('every refinement line exists at grade 160 with the right name', () => {
  const expected = {
    306160: 'ATQ +640',
    301160: 'Força +160',
    310160: 'Crít. +640',
    321160: 'Bloqueio +640',
    302160: 'Armadura +160',
    309160: 'DEFM+640',
    502160: 'ATQ +3280',
    506160: 'Força +820',
    510160: 'Crít. +3280',
    511160: 'Bloqueio +3280',
    508160: 'Armadura +820',
    505160: 'DEFM+3280',
  };
  for (const [templateId, name] of Object.entries(expected)) {
    const line = skillTemplates.get(Number(templateId));
    assert.ok(line, `skill template ${templateId}`);
    assert.equal(Number(line.Grades), 160, `${templateId} grade`);
    assert.equal(Number(line.MasterType), 0, `${templateId} MasterType`);
    assert.equal(Number(line.ActionId), 0, `${templateId} ActionId`);
    assert.equal(String(line.TemplateName_pt), name, `${templateId} pt name`);
  }
  // The red and green sides share four lines; only the third differs.
  const red = lineTemplatesFor(itemTemplates.get(2019201), 'red');
  const green = lineTemplatesFor(itemTemplates.get(2019217), 'green');
  assert.deepEqual(red, [310160, 301160, 302160, 306160, 321160]);
  assert.deepEqual(green, [310160, 301160, 309160, 306160, 321160]);
  const redHeraldic = lineTemplatesFor(itemTemplates.get(1180010), 'red');
  const greenHeraldic = lineTemplatesFor(itemTemplates.get(1170010), 'green');
  assert.deepEqual(redHeraldic, [510160, 506160, 508160, 502160, 511160]);
  assert.deepEqual(greenHeraldic, [510160, 506160, 505160, 502160, 511160]);
});

test('summary on an empty account lists all ten as missing', () => {
  const summary = adminEquipmentSummary(account(), options);
  assert.deepEqual(summary.missingTargets, EQUIPMENT_TARGETS.map((t) => t.templateId));
  assert.equal(summary.maxedCount, 0);
  assert.equal(summary.totalTargets, 10);
  assert.deepEqual(summary.untouchedEquipped, []);
});

test('max-forge-refine sets mould 160 and the side lines on all ten', () => {
  const current = account(fullInventory());
  const result = adminMaxForgeRefine(current, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.maxed.length, 10);
  assert.equal(result.alreadyMax.length, 0);
  const inventory = current.gameState.inventory;
  for (const target of EQUIPMENT_TARGETS) {
    const entry = inventory.find((item) => item.templateId === target.templateId
      && item.bagType === 4 && item.objectId === USER_ID);
    assert.ok(entry, `equipped ${target.templateId}`);
    assert.equal(entry.mouldGrade, 160, `${target.templateId} mouldGrade`);
    assert.equal(entry.blessValue, 0, `${target.templateId} blessValue`);
    assert.equal(entry.strengthenGrade, 160, `${target.templateId} strengthen untouched`);
    const wanted = lineTemplatesFor(itemTemplates.get(target.templateId), target.side);
    assert.deepEqual(
      [entry.randomSkill_1, entry.randomSkill_2, entry.randomSkill_3,
        entry.randomSkill_4, entry.randomSkill_5],
      wanted,
      `${target.templateId} lines`,
    );
    assert.deepEqual(
      [entry.randomLock_1, entry.randomLock_2, entry.randomLock_3,
        entry.randomLock_4, entry.randomLock_5],
      [false, false, false, false, false],
      `${target.templateId} locks cleared`,
    );
  }
  // The insignia is untouched: still no mould, no lines.
  const insignia = inventory.find((item) => item.templateId === 30100001);
  assert.equal(insignia.mouldGrade, 0);
  assert.deepEqual(
    [insignia.randomSkill_1, insignia.randomSkill_2, insignia.randomSkill_3,
      insignia.randomSkill_4, insignia.randomSkill_5],
    [0, 0, 0, 0, 0],
  );
  const summary = adminEquipmentSummary(current, options);
  assert.equal(summary.maxedCount, 10);
  assert.deepEqual(summary.missingTargets, []);
  assert.equal(summary.untouchedEquipped.length, 1);
  assert.equal(summary.untouchedEquipped[0].templateId, 30100001);
});

test('a second call changes nothing and reports all ten already max', () => {
  const current = account(fullInventory());
  const first = adminMaxForgeRefine(current, options);
  assert.equal(first.ok, true);
  const snapshot = JSON.stringify(current.gameState.inventory);
  const second = adminMaxForgeRefine(current, options);
  assert.equal(second.ok, true);
  assert.equal(second.maxed.length, 0);
  assert.equal(second.alreadyMax.length, 10);
  assert.equal(JSON.stringify(current.gameState.inventory), snapshot);
});

test('a missing target fails and changes nothing', () => {
  const inventory = fullInventory().filter((item) => item.templateId !== 2019204);
  const current = account(inventory);
  const snapshot = JSON.stringify(current.gameState.inventory);
  const result = adminMaxForgeRefine(current, options);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'equipment-target-missing');
  assert.equal(result.templateId, 2019204);
  assert.equal(JSON.stringify(current.gameState.inventory), snapshot);
});

test('the red side keeps Armor and the green side gets Magic Defence', () => {
  const current = account(fullInventory());
  const result = adminMaxForgeRefine(current, options);
  assert.equal(result.ok, true);
  const inventory = current.gameState.inventory;
  const lineNames = (templateId) => {
    const entry = inventory.find((item) => item.templateId === templateId);
    return [1, 2, 3, 4, 5].map((index) => {
      const line = skillTemplates.get(entry[`randomSkill_${index}`]);
      return String(line.TemplateName_pt);
    });
  };
  const normalRed = ['Crít. +640', 'Força +160', 'Armadura +160', 'ATQ +640', 'Bloqueio +640'];
  const heraldicRed = ['Crít. +3280', 'Força +820', 'Armadura +820', 'ATQ +3280', 'Bloqueio +3280'];
  const normalGreen = ['Crít. +640', 'Força +160', 'DEFM+640', 'ATQ +640', 'Bloqueio +640'];
  const heraldicGreen = ['Crít. +3280', 'Força +820', 'DEFM+3280', 'ATQ +3280', 'Bloqueio +3280'];
  for (const templateId of [2019201, 2019203, 2019204, 2019206]) {
    assert.deepEqual(lineNames(templateId), normalRed, `${templateId} lines`);
  }
  assert.deepEqual(lineNames(1180010), heraldicRed, '1180010 lines');
  for (const templateId of [2019217, 2019227, 2019218, 2019228]) {
    assert.deepEqual(lineNames(templateId), normalGreen, `${templateId} lines`);
  }
  assert.deepEqual(lineNames(1170010), heraldicGreen, '1170010 lines');
  assert.equal(EQUIPMENT_MAX_MOULD_GRADE, 160);
  assert.equal(REFINEMENT_LINES.normal.armor, 302160);
  assert.equal(REFINEMENT_LINES.normal.magicDefence, 309160);
});
