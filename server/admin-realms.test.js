'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  REALM_HOLE_NAMES,
  TARGET_GEM_TYPES,
  adminMaxAllRealms,
  adminRealmSummary,
  gemMaxGrade,
  holeMaxGrade,
} = require('./admin-realms');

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

const itemTemplates = new Map(table('t_s_itemtemplate')
  .map((row) => [Number(row.TemplateId), row]));
const runeGemRows = table('t_s_runegem');
const upgradetemplate = table('t_s_upgradetemplate');
const upgradeRows = upgradetemplate.filter((row) => Number(row.Types) === 201);
const strengthenRows = upgradetemplate.filter((row) => Number(row.Types) === 200);

const OPEN_LEVELS = '35,40,45,50,55,60,65,70,75,80';

// Mock engraving candidates: two hunter skills whose requirements the
// maxed hole meets (Attack 1836, ForceHit 1836), plus one Live skill
// whose requirement (Live 4500) is NOT met by the 5 pure gems.
const mockActivationRows = [
  { SKillId: 92085, TemplateId: 60, Attack: 0, Defence: 0, ForceHit: 900, Live: 0, MagicAttack: 0, MagicDefence: 0, Parry: 0 },
  { SKillId: 92155, TemplateId: 100, Attack: 900, Defence: 0, ForceHit: 0, Live: 0, MagicAttack: 0, MagicDefence: 0, Parry: 0 },
  { SKillId: 92035, TemplateId: 55, Attack: 0, Defence: 0, ForceHit: 0, Live: 4500, MagicAttack: 0, MagicDefence: 0, Parry: 0 },
];
const mockSkillTemplates = new Map([
  [92085, { TemplateId: 92085, Icons: '/skill_hunter_crit' }],
  [92155, { TemplateId: 92155, Icons: '/skill_hunter_atk' }],
  [92035, { TemplateId: 92035, Icons: '/skill_hunter_hp' }],
]);

function options(overrides = {}) {
  return {
    openLevels: OPEN_LEVELS,
    openCosts: '0,0,0,1,3',
    effectEngravingCost: 5,
    upgradeRows,
    strengthenRows,
    activationRows: mockActivationRows,
    skillTemplates: mockSkillTemplates,
    runeGemRows,
    itemTemplates,
    ...overrides,
  };
}

const USER_ID = 7002;

function gemItem(id, templateId, overrides = {}) {
  return {
    id,
    templateId,
    count: 1,
    bagType: overrides.bagType ?? 26,
    objectId: 0,
    pos: overrides.pos ?? 0,
    bind: true,
    strengthenGrade: overrides.strengthenGrade ?? 0,
    gp: overrides.gp ?? 0,
    userId: USER_ID,
  };
}

function holeEntry(holeId, overrides = {}) {
  return {
    id: holeId,
    holeId,
    exp: 0,
    grade: overrides.grade ?? 0,
    skill: overrides.skill ?? 0,
    pos: overrides.pos ?? [0, 0, 0, 0, 0],
    tempSkillId: overrides.tempSkillId ?? 0,
  };
}

// Dex-like account: Midgard (hole 1) has the Legendary PATK gem at
// grade 5 (slot 1) and the Legendary Crit gem at grade 1 (slot 2);
// every other hole is untouched; the rune bag holds a few spare gems.
function dexLikeAccount() {
  return {
    userId: USER_ID,
    grade: 160,
    job: 2,
    gameState: {
      gold: 1108000000,
      runeNum: 640,
      runeHoles: [holeEntry(1, { pos: [101, 102, -1, -1, 0] })],
      inventory: [
        gemItem(101, 4155006, { pos: 0, strengthenGrade: 5 }),
        gemItem(102, 4155011, { pos: 1, strengthenGrade: 1 }),
        gemItem(201, 4144011, { bagType: 25, pos: 20, strengthenGrade: 0 }),
        gemItem(202, 4144019, { bagType: 25, pos: 54, strengthenGrade: 0 }),
      ],
    },
  };
}

test('real data: hole cap is grade 10, Legendary gem cap is grade 50, 5 target gems exist', () => {
  assert.equal(holeMaxGrade(options()), 10);
  assert.equal(gemMaxGrade(425, options()), 50);
  assert.deepEqual(REALM_HOLE_NAMES, ['Midgard', 'Asgard', 'Hel', 'Nifl', 'Muspel', 'Jotun']);
  assert.deepEqual(TARGET_GEM_TYPES.map((entry) => entry.key),
    ['Attack', 'ForceHit', 'Parry', 'Defence', 'MagicDefence']);
  const expected = new Map([
    [6, 4155006], [11, 4155011], [12, 4155012], [8, 4155008], [9, 4155009],
  ]);
  for (const [runeGemType, templateId] of expected) {
    const template = itemTemplates.get(templateId);
    assert.ok(template, `template ${templateId}`);
    assert.equal(Number(template.MasterType), 2);
    assert.equal(Number(template.SonType), 425);
    assert.equal(Number(template.Property1), runeGemType);
  }
  // Each pure Legendary gem gives 1530 of its stat at grade 50.
  const at50 = new Map([
    [6, 'Attack'], [11, 'ForceHit'], [12, 'Parry'], [8, 'Defence'], [9, 'MagicDefence'],
  ]);
  for (const [runeGemType, stat] of at50) {
    const row = runeGemRows.find((entry) => Number(entry.Types) === 425
      && Number(entry.RuneGemTypes) === runeGemType && Number(entry.Grades) === 50);
    assert.ok(row, `runegem 425/${runeGemType}/50`);
    assert.equal(Number(row[stat]), 1530);
  }
});

test('summary reports the Dex-like state: 10 open holes, Midgard 2 gems, rest empty', () => {
  const summary = adminRealmSummary(dexLikeAccount(), options());
  assert.equal(summary.totalHoles, 10);
  assert.equal(summary.maxedHoles, 0);
  assert.deepEqual(summary.lockedHoles, []);
  assert.equal(summary.holeMaxGrade, 10);
  assert.equal(summary.gemMaxGrade, 50);
  const midgard = summary.holes[0];
  assert.equal(midgard.name, 'Midgard');
  assert.equal(midgard.grade, 0);
  assert.equal(midgard.positions[0].state, 'equipped');
  assert.equal(midgard.positions[0].gem.templateId, 4155006);
  assert.equal(midgard.positions[0].gem.strengthenGrade, 5);
  assert.equal(midgard.positions[1].gem.templateId, 4155011);
  assert.equal(midgard.positions[1].gem.strengthenGrade, 1);
  assert.equal(midgard.positions[2].state, 'empty');
  assert.equal(midgard.positions[4].state, 'locked');
  assert.equal(summary.holes[1].name, 'Asgard');
  assert.ok(summary.holes[1].positions.every((position) => position.state === 'locked'));
});

test('max-all: every open hole gets grade 10 and 5 Legendary gems at grade 50', () => {
  const account = dexLikeAccount();
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.changed.length, 10);
  assert.equal(result.alreadyMax.length, 0);
  assert.equal(result.created.length, 48);
  assert.deepEqual(result.unloaded, []);
  for (const hole of result.holes) {
    assert.equal(hole.grade, 10, `hole ${hole.holeId} grade`);
    assert.equal(hole.isMaxed, true, `hole ${hole.holeId} maxed`);
    assert.deepEqual(hole.positions.map((position) => position.gem.templateId),
      [4155006, 4155011, 4155012, 4155008, 4155009]);
    assert.ok(hole.positions.every((position) => position.gem.strengthenGrade === 50));
    // Best engraved skill: the highest-tier met candidate (92155, Attack 900).
    assert.equal(hole.skill, 92155, `hole ${hole.holeId} skill`);
    assert.equal(hole.tempSkillId, 0);
  }
  // The two gems Dex already had were upgraded in place (same item ids).
  const inventory = account.gameState.inventory;
  const patk = inventory.find((item) => Number(item.id) === 101);
  const crit = inventory.find((item) => Number(item.id) === 102);
  assert.equal(patk.strengthenGrade, 50);
  assert.equal(patk.gp, 0);
  assert.equal(crit.strengthenGrade, 50);
  assert.equal(crit.gp, 0);
  // Nothing consumed, bag gems untouched.
  assert.equal(account.gameState.gold, 1108000000);
  assert.equal(account.gameState.runeNum, 640);
  assert.equal(inventory.find((item) => Number(item.id) === 201).bagType, 25);
  assert.equal(inventory.find((item) => Number(item.id) === 202).bagType, 25);
  // Per-hole stat totals at max: 1836 in each of the 5 stats (1530 * 1.2).
  const midgard = result.holes[0];
  assert.equal(midgard.positions.length, 5);
});

test('max-all is idempotent: a second call changes nothing', () => {
  const account = dexLikeAccount();
  adminMaxAllRealms(account, options());
  const before = JSON.stringify(account.gameState);
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  assert.deepEqual(result.changed, []);
  assert.equal(result.created.length, 0);
  assert.equal(result.alreadyMax.length, 10);
  assert.equal(JSON.stringify(account.gameState), before);
});

test('max-all unloads a non-target gem from a slot back to the rune bag', () => {
  const account = dexLikeAccount();
  // Slot 3 of Midgard holds a Rare Block gem (4133012, RuneGemTypes 12
  // but SonType 423, not the Legendary 425 target).
  account.gameState.runeHoles[0].pos = [101, 102, 103, -1, 0];
  account.gameState.inventory.push(gemItem(103, 4133012, { pos: 2, strengthenGrade: 3 }));
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.unloaded.length, 1);
  assert.equal(result.unloaded[0].templateId, 4133012);
  const unloaded = account.gameState.inventory.find((item) => Number(item.id) === 103);
  assert.equal(unloaded.bagType, 25);
  const midgard = result.holes[0];
  assert.equal(midgard.positions[2].gem.templateId, 4155012);
  assert.equal(midgard.positions[2].gem.strengthenGrade, 50);
});

test('max-all skips holes above the character grade', () => {
  const account = dexLikeAccount();
  account.grade = 44;
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  // Open levels 35, 40 -> holes 1 and 2 only.
  assert.equal(result.changed.length, 2);
  const summary = adminRealmSummary(account, options());
  assert.equal(summary.totalHoles, 2);
  assert.equal(summary.lockedHoles.length, 8);
});

test('max-all fails without changing anything when a target gem template is missing', () => {
  const account = dexLikeAccount();
  const templates = new Map(itemTemplates);
  templates.delete(4155009);
  const result = adminMaxAllRealms(account, { ...options(), itemTemplates: templates });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'realm-target-gem-missing');
  assert.equal(account.gameState.runeHoles[0].grade, 0);
  assert.equal(account.gameState.inventory.find((item) => Number(item.id) === 101).strengthenGrade, 5);
});

test('max-all keeps an already-active skill instead of replacing it', () => {
  const account = dexLikeAccount();
  account.gameState.runeHoles[0].skill = 92085;
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.holes[0].skill, 92085);
});

test('max-all replaces an inactive skill with the best met candidate', () => {
  const account = dexLikeAccount();
  // Live 4500 can never be met by the 5 pure gems (Live total is 0).
  account.gameState.runeHoles[0].skill = 92035;
  const result = adminMaxAllRealms(account, options());
  assert.equal(result.ok, true);
  assert.equal(result.holes[0].skill, 92155);
});
