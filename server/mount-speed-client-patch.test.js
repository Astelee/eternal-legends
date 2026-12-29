'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { patchMountSpeedClientBundle } = require('./mount-speed-client-patch');

// Minified identifiers per bundle family (mirrors mount-speed-client-patch.js).
const VARIANTS = {
  '4.2': {
    speedClass: 'fB', mountEnum: 'Mp', mountManager: 'Jp',
    playerManager: 'g3', playerModel: 'J2', mapManager: 'W7',
    readBodyType: 'jp', propertyEnum: 'Bp',
  },
  legacy: {
    speedClass: 'YN', mountEnum: 'Xp', mountManager: 'dm',
    playerManager: 'n0', playerModel: 'G$', mapManager: 'b6',
    readBodyType: 'nm', propertyEnum: 'Qp',
  },
};

function getMoveSpeedOriginal(v) {
  return `class ${v.speedClass}{static getMoveSpeed(t=null){var e=7;return t&&(t.mountTemplate?t.mountTemplate.MountType==${v.mountEnum}.NORMAL?(e=8+Math.ceil(t.mountGrade/2),e=Math.min(11,e)):(e=8+Math.ceil(t.mountGrade/2)+parseInt((t.mountTemplate.Speed/10).toString()),e=Math.min(11,e)):e=7),e}}`;
}

function mountInfoUpdateOriginal(v) {
  return `__onMountInfoUpdate(t){let e=t.readBody(${v.readBodyType});var i;this._mountInfo.templateId=e.mountTempId,this._mountInfo.growExp=e.mountTotalGp,this._mountInfo.propertyGradeMax=e.levelMax,this._mountInfo.discount=e.discount,(i=this._mountInfo.getProperty(${v.propertyEnum}.STRENGTH)).addition=e.power,i.propGp=e.powerGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.INTELLECT)).addition=e.intellect,i.propGp=e.intellectGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.STAMINA)).addition=e.physique,i.propGp=e.physiqueGp,(i=this._mountInfo.getProperty(${v.propertyEnum}.ARMOR)).addition=e.agility,i.propGp=e.agilityGp,this._mountInfo.dispatchChangeEvent()}`;
}

function fakeBundle(variantName) {
  const v = VARIANTS[variantName];
  return `class MountMgr{${mountInfoUpdateOriginal(v)}}\n${getMoveSpeedOriginal(v)}\n`;
}

// Extract a balanced {...} block starting at the given index of '{'.
function extractBlock(source, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBraceIndex, i + 1);
    }
  }
  throw new Error('unbalanced braces');
}

// Extract a whole `class X...{...}` / `name(t){...}` statement starting at startIndex.
function extractStatement(source, startIndex) {
  const braceIndex = source.indexOf('{', startIndex);
  const block = extractBlock(source, braceIndex);
  return source.slice(startIndex, braceIndex + block.length);
}

// Mount grade -> speedAdd, the client formula: 20 + 10 * ceil(grade / 2).
function speedAddForGrade(grade) {
  return 20 + 10 * Math.ceil(grade / 2);
}

// Evaluate the patched getMoveSpeed with mocked globals and call it.
function runPatchedGetMoveSpeed({ variantName, grade, templateId, role, selfUserId }) {
  const v = VARIANTS[variantName];
  const patched = patchMountSpeedClientBundle(fakeBundle(variantName));
  const classSrc = extractStatement(patched, patched.indexOf(`class ${v.speedClass}{`));
  const localArmy = { userId: selfUserId };
  const context = {
    [v.mountEnum]: { NORMAL: 0, MAGIC: 1 },
    [v.playerManager]: { Instance: { army: localArmy } },
    [v.playerModel]: { Instance: { currentPlayerModel: { playerInfo: { userId: selfUserId } } } },
    [v.mountManager]: {
      Instance: {
        mountInfo: {
          templateId,
          get speedAdd() { return speedAddForGrade(grade); },
        },
      },
    },
    console,
  };
  vm.createContext(context);
  vm.runInContext(`${classSrc}\nthis.__speedClass = ${v.speedClass};`, context);
  return context.__speedClass.getMoveSpeed(role === 'local-army' ? localArmy : role);
}

for (const variantName of ['4.2', 'legacy']) {
  const v = VARIANTS[variantName];

  test(`mount speed patch applies to both anchors and is idempotent (${variantName})`, () => {
    const bundle = fakeBundle(variantName);
    const patched = patchMountSpeedClientBundle(bundle);
    assert.notEqual(patched, bundle);
    assert.ok(patched.includes('__m.speedAdd/100'), 'patched getMoveSpeed uses speedAdd');
    assert.ok(patched.includes(`${v.speedClass}.getMoveSpeed(${v.playerManager}.Instance.army)`), 'mount update re-applies speed');
    assert.ok(patched.includes(`__elMountSpeedPatched (${variantName})`), 'patch marks the variant');
    assert.equal(patchMountSpeedClientBundle(patched), patched);
  });

  test(`local hero mounted uses speedAdd per grade, base 7 (${variantName})`, () => {
    const selfUserId = 23;
    // grade 1-2 -> 30%: 7 * 1.30 = 9.1
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 1, templateId: 3073, role: 'local-army', selfUserId }), 9.1);
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 2, templateId: 3073, role: 'local-army', selfUserId }), 9.1);
    // grade 3-4 -> 40%: 7 * 1.40 = 9.8
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 3, templateId: 3073, role: 'local-army', selfUserId }), 9.8);
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 4, templateId: 3073, role: 'local-army', selfUserId }), 9.8);
    // grade 5-6 -> 50%: 7 * 1.50 = 10.5
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 5, templateId: 3073, role: 'local-army', selfUserId }), 10.5);
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 6, templateId: 3073, role: 'local-army', selfUserId }), 10.5);
    // grade 7-8 -> 60% (max): 7 * 1.60 = 11.2
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 3073, role: 'local-army', selfUserId }), 11.2);
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 8, templateId: 7001, role: 'local-army', selfUserId }), 11.2);
  });

  test(`local hero on foot returns base speed 7 (${variantName})`, () => {
    const selfUserId = 23;
    // Not riding: mountInfo.templateId is 0 even at grade 7.
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 0, role: 'local-army', selfUserId }), 7);
    // Mount info not loaded yet (templateId 0, grade 1).
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 1, templateId: 0, role: 'local-army', selfUserId }), 7);
  });

  test(`other players keep the original getMoveSpeed formula (${variantName})`, () => {
    const selfUserId = 23;
    const other = (mountGrade, mountType) => ({
      userId: 99,
      mountTemplate: mountType === null ? null : { MountType: mountType, Speed: 0 },
      mountGrade,
    });
    // Other player, Normal mount, grade 4 -> 8 + 2 = 10.
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 3073, role: other(4, 0), selfUserId }), 10);
    // Other player, Normal mount, grade 7 -> 8 + 4 = 12, capped at 11.
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 3073, role: other(7, 0), selfUserId }), 11);
    // Other player, no mount -> 7.
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 3073, role: other(0, null), selfUserId }), 7);
    // No role at all -> 7.
    assert.equal(runPatchedGetMoveSpeed({ variantName, grade: 7, templateId: 3073, role: null, selfUserId }), 7);
  });

  test(`mount info update re-applies speed to the current map self hero (${variantName})`, () => {
    const patched = patchMountSpeedClientBundle(fakeBundle(variantName));
    const methodSrc = extractStatement(patched, patched.indexOf('__onMountInfoUpdate(t){'));
    const classSrc = extractStatement(patched, patched.indexOf(`class ${v.speedClass}{`));

    const heroInfo = { speed: 7 };
    const mountPayload = {
      mountTempId: 3073, mountTotalGp: 583260, levelMax: 8, discount: 0,
      power: 1, powerGp: 1, intellect: 1, intellectGp: 1,
      physique: 1, physiqueGp: 1, agility: 1, agilityGp: 1,
    };
    // One shared mountInfo object, like the mount manager's _mountInfo.
    const mountInfo = {
      templateId: 0,
      get speedAdd() { return speedAddForGrade(7); },
      getProperty() { return { addition: 0, propGp: 0 }; },
      dispatchChangeEvent() {},
    };
    const context = {
      [v.mountEnum]: { NORMAL: 0, MAGIC: 1 },
      [v.propertyEnum]: { STRENGTH: 'Strength', INTELLECT: 'Intellect', STAMINA: 'Stamina', ARMOR: 'Armor' },
      [v.readBodyType]: {},
      [v.playerManager]: { Instance: { army: { userId: 23 } } },
      [v.playerModel]: { Instance: { currentPlayerModel: { playerInfo: { userId: 23 } } } },
      [v.mapManager]: {
        Instance: {
          mapModel: { selfMemberData: { userId: 23 } },
          controller: { getArmyView: () => ({ info: heroInfo }) },
        },
      },
      console,
    };
    vm.createContext(context);
    vm.runInContext(`${classSrc}\nthis.__speedClass = ${v.speedClass};`, context);
    context[v.speedClass] = context.__speedClass;
    context[v.mountManager] = { Instance: { mountInfo } };
    const methodBody = methodSrc.slice(methodSrc.indexOf('{') + 1, methodSrc.lastIndexOf('}'));
    vm.runInContext(`
      this.__holder = { _mountInfo: ${v.mountManager}.Instance.mountInfo };
      this.__holder.__onMountInfoUpdate = function(t) { ${methodBody} };
    `, context);
    vm.runInContext(`
      this.__holder.__onMountInfoUpdate({ readBody: () => (${JSON.stringify(mountPayload)}) });
    `, context);
    // Mounted at grade 7 -> 7 * 1.60 = 11.2 applied to the hero.
    assert.equal(heroInfo.speed, 11.2);
    // The mount update also stored templateId 3073 on the shared mountInfo.
    assert.equal(mountInfo.templateId, 3073);
  });
}

test('mount speed patch refuses a bundle without the anchors', () => {
  assert.throws(() => patchMountSpeedClientBundle('class fB{}'), /getMoveSpeed/);
  assert.throws(() => patchMountSpeedClientBundle(getMoveSpeedOriginal(VARIANTS['4.2'])), /__onMountInfoUpdate/);
});

test('patched bundle parses as valid JS (4.2.1.0, 4.2.0.0 and legacy 4.1.12.0)', () => {
  const candidates = [
    path.join(__dirname, '..', 'artifacts', 'official-4.2.1.0-2026-12-06', 'files', 'js', 'bundle_release-6476d7123a.js'),
    path.join(__dirname, '..', 'js', 'bundle_release-261fa38578.js'),
    path.join(__dirname, '..', 'js', 'bundle_release-ad60bfe795.js'),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const source = fs.readFileSync(candidate, 'utf8');
    const patched = patchMountSpeedClientBundle(source);
    assert.notEqual(patched, source, `expected patch to apply to ${candidate}`);
    new vm.Script(patched, { filename: candidate });
  }
});
