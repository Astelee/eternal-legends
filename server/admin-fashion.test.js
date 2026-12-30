'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  FASHION_MAX_APPRAISAL_GRADE,
  FASHION_SLOTS,
  adminFashionSummary,
  adminFashionAllSummary,
  adminMaxIdentifyFashion,
  adminMaxIdentifyAllFashion,
  gradeFiveSkillFor,
} = require('./admin-fashion');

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
const skillPropertyRows = table('t_s_skillpropertytemplate');
const options = { itemTemplates, skillTemplates, skillPropertyRows };

const USER_ID = 7002;

// The four equipped styles (the weak hypothesis from the investigation —
// real templates in the data, used here as fixtures, not as a claim
// about which styles Dex actually wears).
const WING = 1090103; // Asas da Partida, Property2 2 -> grade 5 skill 5309
const HAT = 1100101; // Juramentos de Amor de Qixi, Property2 4 -> 5269
const WEAPON = 1110101; // União Conjugal Harmoniosa, Property2 4 -> 5219
const CLOTHING = 1120101; // Sombras da Ponte das Pegas, Property2 4 -> 5369
const EXTRA_WING = 1090603; // Emperor's Wings, Property2 1 -> 5304
const EXTRA_HAT = 1100801; // Crowning Glory, Property2 1 -> 5254

const UNLOCKED = [WING, HAT, WEAPON, CLOTHING, EXTRA_WING, EXTRA_HAT];

function account(overrides = {}) {
  return {
    userId: USER_ID,
    grade: overrides.grade ?? 160,
    gameState: {
      gold: 2000000000,
      fashionAppearance: overrides.fashionAppearance ?? {
        wingAvata: WING,
        hatAvata: HAT,
        armAvata: WEAPON,
        clothAvata: CLOTHING,
      },
      unlockedFashionIds: overrides.unlockedFashionIds ?? [...UNLOCKED],
      fashionAppraisals: overrides.fashionAppraisals ?? {},
      inventory: overrides.inventory ?? [],
    },
  };
}

test('every slot x Property2 combo has a grade-5 appraisal skill with a property line', () => {
  assert.equal(FASHION_MAX_APPRAISAL_GRADE, 5);
  assert.equal(FASHION_SLOTS.length, 4);
  for (const sonType of [109, 110, 111, 112]) {
    for (const propertyGrade of [1, 2, 3, 4]) {
      const item = [...itemTemplates.values()].find((row) => (
        Number(row.MasterType) === 1 && Number(row.SonType) === sonType
        && Number(row.Property2) === propertyGrade
      ));
      assert.ok(item, `fashion item for ${sonType}/${propertyGrade}`);
      const skill = gradeFiveSkillFor(item, options);
      assert.ok(skill, `grade-5 skill for ${sonType}/${propertyGrade}`);
      assert.equal(Number(skill.MasterType), 10 * sonType);
      assert.equal(Number(skill.SonType), propertyGrade);
      assert.equal(Number(skill.Grades), 5);
      assert.ok(
        skillPropertyRows.some((row) => Number(row.TemplateId) === Number(skill.TemplateId)),
        `property line for ${skill.TemplateId}`,
      );
    }
  }
  // The four equipped fixtures resolve to the expected grade-5 skills.
  assert.equal(gradeFiveSkillFor(itemTemplates.get(WING), options).TemplateId, 5309);
  assert.equal(gradeFiveSkillFor(itemTemplates.get(HAT), options).TemplateId, 5269);
  assert.equal(gradeFiveSkillFor(itemTemplates.get(WEAPON), options).TemplateId, 5219);
  assert.equal(gradeFiveSkillFor(itemTemplates.get(CLOTHING), options).TemplateId, 5369);
  assert.equal(gradeFiveSkillFor(itemTemplates.get(EXTRA_WING), options).TemplateId, 5304);
  assert.equal(gradeFiveSkillFor(itemTemplates.get(EXTRA_HAT), options).TemplateId, 5254);
  // And to the expected pt-BR names.
  assert.equal(String(skillTemplates.get(5309).TemplateName_pt), 'Resistência +40');
  assert.equal(String(skillTemplates.get(5269).TemplateName_pt), 'Intelecto +20');
  assert.equal(String(skillTemplates.get(5219).TemplateName_pt), 'Força +20');
  assert.equal(String(skillTemplates.get(5369).TemplateName_pt), 'Armadura +20');
  assert.equal(String(skillTemplates.get(5304).TemplateName_pt), 'Resistência +100');
  assert.equal(String(skillTemplates.get(5254).TemplateName_pt), 'Intelecto +100');
});

test('summary on an empty account lists all four slots as empty', () => {
  const current = account({
    fashionAppearance: {},
    unlockedFashionIds: [],
    fashionAppraisals: {},
  });
  const summary = adminFashionSummary(current, options);
  assert.equal(summary.equippedCount, 0);
  assert.equal(summary.maxedCount, 0);
  assert.equal(summary.totalSlots, 4);
  assert.deepEqual(summary.emptySlots, ['wingAvata', 'hatAvata', 'armAvata', 'clothAvata']);
  assert.deepEqual(summary.slots.map((slot) => slot.templateId), [0, 0, 0, 0]);
  const all = adminFashionAllSummary(current, options);
  assert.equal(all.totalUnlocked, 0);
  assert.equal(all.appraisedCount, 0);
  assert.equal(all.gradeFiveCount, 0);
  assert.deepEqual(all.missingSkillTemplateIds, []);
});

test('max-identify sets the grade-5 skill on the four equipped styles', () => {
  const current = account({
    fashionAppraisals: { [WING]: 5308, [HAT]: 5269 },
  });
  const result = adminMaxIdentifyFashion(current, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.maxed.length, 3);
  assert.equal(result.alreadyMax.length, 1);
  assert.equal(result.alreadyMax[0].templateId, HAT);
  assert.deepEqual(result.empty, []);
  const appraisals = current.gameState.fashionAppraisals;
  assert.equal(appraisals[WING], 5309);
  assert.equal(appraisals[HAT], 5269);
  assert.equal(appraisals[WEAPON], 5219);
  assert.equal(appraisals[CLOTHING], 5369);
  // The wing was grade 4 before (5308) and is reported with before x after.
  const wing = result.maxed.find((entry) => entry.templateId === WING);
  assert.equal(wing.skillIdBefore, 5308);
  assert.equal(wing.gradeBefore, 4);
  assert.equal(wing.currentSkillId, 5309);
  assert.equal(wing.currentGrade, 5);
  assert.equal(wing.wantedSkillName, 'Resistência +40');
  assert.deepEqual(wing.wantedBonus, { stat: 'Physique', value: 40 });
  // Gold untouched: identifying through the admin costs nothing.
  assert.equal(current.gameState.gold, 2000000000);
  const summary = adminFashionSummary(current, options);
  assert.equal(summary.maxedCount, 4);
});

test('a second max-identify changes nothing and reports all four already max', () => {
  const current = account();
  const first = adminMaxIdentifyFashion(current, options);
  assert.equal(first.ok, true);
  const snapshot = JSON.stringify(current.gameState.fashionAppraisals);
  const second = adminMaxIdentifyFashion(current, options);
  assert.equal(second.ok, true);
  assert.equal(second.maxed.length, 0);
  assert.equal(second.alreadyMax.length, 4);
  assert.equal(JSON.stringify(current.gameState.fashionAppraisals), snapshot);
});

test('an empty slot is skipped without error in max-identify', () => {
  const current = account({
    fashionAppearance: { wingAvata: 0, hatAvata: HAT, armAvata: WEAPON, clothAvata: CLOTHING },
  });
  const result = adminMaxIdentifyFashion(current, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.maxed.length, 3);
  assert.equal(result.empty.length, 1);
  assert.equal(result.empty[0].field, 'wingAvata');
  assert.equal(current.gameState.fashionAppraisals[WING], undefined);
  assert.equal(current.gameState.fashionAppraisals[HAT], 5269);
});

test('a physical piece in the equipment bag fills an empty appearance slot', () => {
  const current = account({
    fashionAppearance: { wingAvata: 0, hatAvata: HAT, armAvata: WEAPON, clothAvata: CLOTHING },
    inventory: [{
      id: 1, templateId: WING, pos: 0, bagType: 4, objectId: USER_ID, count: 1, bind: true,
    }],
  });
  const result = adminMaxIdentifyFashion(current, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.maxed.length, 4);
  assert.deepEqual(result.empty, []);
  assert.equal(current.gameState.fashionAppraisals[WING], 5309);
});

test('an equipped style that is not unlocked fails and changes nothing', () => {
  const current = account({ unlockedFashionIds: [HAT, WEAPON, CLOTHING, EXTRA_WING, EXTRA_HAT] });
  const snapshot = JSON.stringify(current.gameState.fashionAppraisals);
  const result = adminMaxIdentifyFashion(current, options);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'fashion-not-unlocked');
  assert.equal(result.templateId, WING);
  assert.equal(JSON.stringify(current.gameState.fashionAppraisals), snapshot);
});

test('a character below grade 27 fails and changes nothing', () => {
  const current = account({ grade: 20 });
  const snapshot = JSON.stringify(current.gameState.fashionAppraisals);
  const result = adminMaxIdentifyFashion(current, options);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'fashion-appraisal-level-too-low');
  assert.equal(JSON.stringify(current.gameState.fashionAppraisals), snapshot);
});

test('max-identify-all sets grade 5 on every unlocked style and highlights the equipped four', () => {
  const current = account({
    fashionAppraisals: { [WING]: 5308, [HAT]: 5269, 9999999: 1234 },
  });
  const result = adminMaxIdentifyAllFashion(current, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.total, 6);
  assert.equal(result.changed, 5);
  assert.equal(result.alreadyMax, 1);
  assert.deepEqual(result.skipped, []);
  const appraisals = current.gameState.fashionAppraisals;
  assert.equal(appraisals[WING], 5309);
  assert.equal(appraisals[HAT], 5269);
  assert.equal(appraisals[WEAPON], 5219);
  assert.equal(appraisals[CLOTHING], 5369);
  assert.equal(appraisals[EXTRA_WING], 5304);
  assert.equal(appraisals[EXTRA_HAT], 5254);
  // A stale entry for a style that is not unlocked survives untouched.
  assert.equal(appraisals[9999999], 1234);
  // The four equipped slots come back with before x after.
  assert.equal(result.equipped.length, 4);
  const wing = result.equipped.find((entry) => entry.field === 'wingAvata');
  assert.equal(wing.templateId, WING);
  assert.equal(wing.name, 'Asas da Partida');
  assert.equal(wing.skillIdBefore, 5308);
  assert.equal(wing.gradeBefore, 4);
  assert.equal(wing.currentSkillId, 5309);
  assert.equal(wing.currentGrade, 5);
  const hat = result.equipped.find((entry) => entry.field === 'hatAvata');
  assert.equal(hat.skillIdBefore, 5269);
  assert.equal(hat.gradeBefore, 5);
  // Gold untouched.
  assert.equal(current.gameState.gold, 2000000000);
  const all = adminFashionAllSummary(current, options);
  assert.equal(all.totalUnlocked, 6);
  assert.equal(all.appraisedCount, 6);
  assert.equal(all.gradeFiveCount, 6);
  assert.deepEqual(all.missingSkillTemplateIds, []);
});

test('a second max-identify-all changes nothing', () => {
  const current = account();
  const first = adminMaxIdentifyAllFashion(current, options);
  assert.equal(first.ok, true);
  assert.equal(first.changed, 6);
  const snapshot = JSON.stringify(current.gameState.fashionAppraisals);
  const second = adminMaxIdentifyAllFashion(current, options);
  assert.equal(second.ok, true);
  assert.equal(second.total, 6);
  assert.equal(second.changed, 0);
  assert.equal(second.alreadyMax, 6);
  assert.deepEqual(second.skipped, []);
  assert.equal(JSON.stringify(current.gameState.fashionAppraisals), snapshot);
});

test('a style with no grade-5 skill is skipped without failing the rest', () => {
  const withoutWingGrade5 = {
    ...options,
    skillTemplates: new Map([...skillTemplates].filter(([id]) => id !== 5309)),
  };
  const current = account();
  const result = adminMaxIdentifyAllFashion(current, withoutWingGrade5);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.total, 6);
  assert.equal(result.changed, 5);
  assert.equal(result.alreadyMax, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].templateId, WING);
  assert.equal(result.skipped[0].reason, 'fashion-appraisal-data-unavailable');
  assert.equal(current.gameState.fashionAppraisals[WING], undefined);
  assert.equal(current.gameState.fashionAppraisals[HAT], 5269);
  assert.equal(current.gameState.fashionAppraisals[EXTRA_WING], 5304);
});
