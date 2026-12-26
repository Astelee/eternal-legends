'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  activeRuneHoleSkillIds,
  performRuneHoleOperation,
  repairPendingRuneHoleEffects,
  runeHoleBonuses,
  runeHoleInfoSnapshot,
} = require('./rune-holes');

const options = {
  openLevels: '35,40',
  openCosts: '0,0,0,1,3',
  effectEngravingCost: 5,
  upgradeRows: [
    { Grades: 1, TemplateId: 2, Data: 10 },
    { Grades: 2, TemplateId: 4, Data: 20 },
  ],
  activationRows: [
    { SKillId: 91031, Attack: 0, Defence: 100, MagicAttack: 0,
      MagicDefence: 0, Live: 0, ForceHit: 0, Parry: 0 },
  ],
};

test('rune holes are only sent after their configured character level', () => {
  assert.deepEqual(runeHoleInfoSnapshot({}, 34, options), { info: [] });
  const snapshot = runeHoleInfoSnapshot({}, 35, options);
  assert.equal(snapshot.info.length, 1);
  assert.deepEqual(snapshot.info[0], {
    id: 1, holeId: 1, exp: 0, grade: 0, skill: 0,
    pos: '0,0,0,0,0', tempSkillId: 0,
  });
});

test('a level-80-or-higher character receives all ten configured Realms', () => {
  const configuredLevels = [35, 40, 45, 50, 55, 60, 65, 70, 75, 80];
  const belowLastRealm = runeHoleInfoSnapshot({}, 79, { ...options, openLevels: configuredLevels });
  const allRealms = runeHoleInfoSnapshot({}, 160, { ...options, openLevels: configuredLevels });
  assert.equal(belowLastRealm.info.length, 9);
  assert.equal(allRealms.info.length, 10);
  assert.deepEqual(allRealms.info.map((entry) => entry.holeId), configuredLevels.map((_, i) => i + 1));
});

test('opening rune sockets follows configured drill costs and preserves unrelated inventory', () => {
  const account = {
    grade: 35,
    gameState: { inventory: [
      { id: 1, templateId: 4010001, count: 1, bagType: 1, objectId: 0 },
      { id: 2, templateId: 777, count: 0, bagType: 1, objectId: 0 },
    ] },
  };
  for (let opPos = 1; opPos <= 3; opPos += 1) {
    const result = performRuneHoleOperation(account, { holeId: 1, op: 3, opPos }, options);
    assert.equal(result.ok, true);
    assert.equal(result.drillCost, 0);
  }
  const fourth = performRuneHoleOperation(account, { holeId: 1, op: 3, opPos: 4 }, options);
  assert.equal(fourth.ok, true);
  assert.equal(fourth.drillCost, 1);
  assert.equal(account.gameState.inventory.length, 1);
  assert.equal(account.gameState.inventory[0].templateId, 777);
  assert.equal(account.gameState.runeHoles[0].pos[3], -1);
});

test('Realm upgrades consume their next configured drill cost and increase the level', () => {
  const account = {
    grade: 35,
    gameState: {
      inventory: [{ id: 1, templateId: 4010001, count: 10, bagType: 1, objectId: 0 }],
      runeHoles: [{ id: 1, holeId: 1, exp: 0, grade: 0, skill: 0,
        pos: [-1, -1, -1, -1, -1], tempSkillId: 0 }],
    },
  };
  const upgraded = performRuneHoleOperation(account, { holeId: 1, op: 2 }, options);
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.grade, 1);
  assert.equal(upgraded.drillCost, 10);
  assert.equal(account.gameState.inventory.length, 0);
  assert.equal(account.gameState.runeHoles[0].grade, 1);
});

test('engraving and saving a rune skill consume the configured drills and persist the effect', () => {
  const account = {
    grade: 35,
    gameState: {
      inventory: [{ id: 1, templateId: 4010001, count: 10, bagType: 1, objectId: 0 }],
      runeHoles: [{ id: 1, holeId: 1, grade: 0, skill: 0, exp: 0,
        pos: [-1, -1, -1, -1, -1], tempSkillId: 0 }],
    },
  };
  const engraved = performRuneHoleOperation(account, { holeId: 1, op: 1 }, {
    ...options, random: () => 0,
  });
  assert.equal(engraved.ok, true);
  assert.equal(engraved.tempSkillId, 91031);
  assert.equal(account.gameState.inventory[0].count, 5);
  const saved = performRuneHoleOperation(account, { holeId: 1, op: 4 }, options);
  assert.equal(saved.ok, true);
  assert.equal(account.gameState.runeHoles[0].skill, 91031);
  assert.equal(account.gameState.runeHoles[0].tempSkillId, 0);
});

test('engraving choices and saved effects stay within the character class', () => {
  const classOptions = {
    ...options,
    activationRows: [91031, 92031, 93031].map((SKillId) => ({
      SKillId, Attack: 0, Defence: 0, MagicAttack: 0, MagicDefence: 0,
      Live: 0, ForceHit: 0, Parry: 0,
    })),
    skillTemplates: new Map([
      [91031, { Icons: '/skill_warrior_008.png' }],
      [92031, { Icons: '/skill_hunter_007.png' }],
      [93031, { Icons: '/skill_wizard_016.png' }],
    ]),
  };
  const mage = {
    job: 3,
    grade: 35,
    gameState: {
      inventory: [{ id: 1, templateId: 4010001, count: 10, bagType: 1, objectId: 0 }],
      runeHoles: [{ id: 1, holeId: 1, grade: 0, skill: 0, tempSkillId: 0,
        pos: [-1, -1, -1, -1, -1] }],
    },
  };
  const engraved = performRuneHoleOperation(mage, { holeId: 1, op: 1 }, {
    ...classOptions, random: () => 0,
  });
  assert.equal(engraved.tempSkillId, 93031,
    'a mage only sees the mage effect even when other classes sort first');
  assert.equal(performRuneHoleOperation(mage, { holeId: 1, op: 4 }, classOptions).ok, true);
  assert.deepEqual(activeRuneHoleSkillIds(mage, classOptions), [93031]);

  mage.gameState.runeHoles[0].skill = 0;
  mage.gameState.runeHoles[0].tempSkillId = 92031;
  const beforeInvalidSave = structuredClone(mage.gameState);
  const rejected = performRuneHoleOperation(mage, { holeId: 1, op: 4 }, classOptions);
  assert.equal(rejected.reason, 'rune-effect-class-mismatch');
  assert.deepEqual(mage.gameState, beforeInvalidSave,
    'legacy or cross-class effects cannot be saved or mutate the Realm');
  mage.gameState.runeHoles[0].skill = 92031;
  mage.gameState.runeHoles[0].tempSkillId = 0;
  assert.deepEqual(activeRuneHoleSkillIds(mage, classOptions), [],
    'a cross-class effect is not activated for combat');
});

test('an old cross-class pending effect is rerolled for free on Realm open', () => {
  const mage = {
    job: 3,
    gameState: {
      inventory: [{ id: 1, templateId: 4010001, count: 5, bagType: 1, objectId: 0 }],
      runeHoles: [{ id: 1, holeId: 1, grade: 0, skill: 0, tempSkillId: 92031,
        pos: [-1, -1, -1, -1, -1] }],
    },
  };
  const classOptions = {
    ...options,
    activationRows: [92031, 93031].map((SKillId) => ({ SKillId })),
    skillTemplates: new Map([
      [92031, { Icons: '/skill_hunter_007.png' }],
      [93031, { Icons: '/skill_wizard_016.png' }],
    ]),
    random: () => 0,
  };
  const result = repairPendingRuneHoleEffects(mage, classOptions);
  assert.equal(result.changed, true);
  assert.deepEqual(result.repaired, [{ holeId: 1, previousSkillId: 92031, tempSkillId: 93031 }]);
  assert.equal(mage.gameState.runeHoles[0].skill, 0,
    'repair changes only the unsaved pending effect');
  assert.equal(mage.gameState.runeHoles[0].tempSkillId, 93031);
  assert.equal(mage.gameState.inventory[0].count, 5,
    'repair does not charge Realm Drills');
});

test('learned same-class specialization effects can be engraved and activated', () => {
  const specialization = {
    job: 3,
    grade: 35,
    gameState: {
      talentSkill: '916310',
      inventory: [{ id: 1, templateId: 4010001, count: 10, bagType: 1, objectId: 0 }],
      runeHoles: [{ id: 1, holeId: 1, grade: 0, skill: 0, tempSkillId: 0,
        pos: [-1, -1, -1, -1, -1] }],
    },
  };
  const specializationOptions = {
    ...options,
    activationRows: [{ SKillId: 916310, Attack: 0, Defence: 0, MagicAttack: 0,
      MagicDefence: 0, Live: 0, ForceHit: 0, Parry: 0 }],
    skillTemplates: new Map([[916310, {
      Icons: '/talent_skill_wizard_003.png', UseWay: 2, MasterType: 30,
    }]]),
  };
  const wrongClass = performRuneHoleOperation({ ...specialization, job: 2 },
    { holeId: 1, op: 1 }, { ...specializationOptions, random: () => 0 });
  assert.equal(wrongClass.reason, 'rune-skill-config-unavailable',
    'an Archer cannot roll a Wizard specialization effect');

  const engraved = performRuneHoleOperation(specialization, { holeId: 1, op: 1 },
    { ...specializationOptions, random: () => 0 });
  assert.equal(engraved.tempSkillId, 916310);
  assert.equal(performRuneHoleOperation(specialization, { holeId: 1, op: 4 },
    specializationOptions).ok, true);
  assert.deepEqual(activeRuneHoleSkillIds(specialization, specializationOptions), [916310]);
});

test('equipped rune gems contribute stats and activate only threshold-qualified skills', () => {
  const account = {
    grade: 35,
    gameState: {
      runeHoles: [{ id: 1, holeId: 1, grade: 1, skill: 91031, exp: 0,
        pos: [-1, -1, -1, -1, 41], tempSkillId: 0 }],
      inventory: [{ id: 41, templateId: 9001, count: 1, bagType: 26, objectId: 0 }],
    },
  };
  const gemOptions = {
    ...options,
    itemTemplates: new Map([[9001, { Defence: 200 }]]),
    runeGemRows: [],
  };
  assert.deepEqual(runeHoleBonuses(account, gemOptions), { Defence: 204 });
  assert.deepEqual(activeRuneHoleSkillIds(account, gemOptions), [91031]);
});
