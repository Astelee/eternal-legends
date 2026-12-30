'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  RUNESTONE_TEMPLATE_ID,
  QUEST_911_RUNE_TYPE,
  QUEST_911_GP_TARGET,
  adminRunesSummary,
  adminResetRune,
  runestonesToGrade3,
} = require('./admin-runes');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');

function table(name) {
  const filename = fs.readdirSync(CONFIG_DIR).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

function mapTable(name) {
  return new Map(table(name).map((row) => [Number(row.TemplateId), row]));
}

const heroRuneTemplates = table('t_s_runetemplate');
const heroRuneTemplateById = mapTable('t_s_runetemplate');
const itemTemplates = mapTable('t_s_itemtemplate');
const options = {
  templates: heroRuneTemplates,
  templatesById: heroRuneTemplateById,
  itemTemplates,
  runestoneId: RUNESTONE_TEMPLATE_ID,
};

function account(heroRunes = [], extraState = {}) {
  return {
    userId: 7001,
    grade: 160,
    gameState: {
      gold: 2000000000,
      inventory: [],
      heroRunes,
      heroRuneKey: '-1,-1,-1',
      ...extraState,
    },
  };
}

function rune(runeId, runeGp, swallowCount = 0) {
  return {
    runeId, runeGp, swallowCount, runeHole: '', tempHole: '', newSkillTempId: 0, baseProperties: {},
  };
}

test('summary on an empty account lists no runes and no type-5 rune for quest 911', () => {
  const summary = adminRunesSummary(account(), options);
  assert.deepEqual(summary.runes, []);
  assert.equal(summary.runestoneTemplateId, 3020010);
  assert.equal(summary.runestoneExp, 50);
  assert.equal(summary.runestoneCount, 0);
  assert.equal(summary.quest186Consumed, 0);
  assert.equal(summary.quest911.runeType, 5);
  assert.equal(summary.quest911.gpTarget, 150);
  assert.equal(summary.quest911.hasRune, false);
  assert.equal(summary.quest911.runeGp, 0);
  assert.equal(summary.quest911.runestonesToTarget, null);
});

test('summary describes learned runes with grade, GP, name and equipped slot', () => {
  // RuneType 5 (Cleanse) grade 5 = template 505, 12000 GP; RuneType 1
  // (Rage) grade 10 = template 110, 100000 GP, equipped in slot 1.
  const current = account([rune(505, 12000, 240), rune(110, 100000, 2000)], {
    heroRuneKey: '110,-1,-1',
    inventory: [{ templateId: 3020010, pos: 0, bagType: 1, objectId: 0, count: 37 }],
    questCounters: { '186:1': 3 },
  });
  const summary = adminRunesSummary(current, options);
  assert.equal(summary.runes.length, 2);
  const cleanse = summary.runes.find((entry) => entry.runeType === 5);
  assert.equal(cleanse.name, 'Pedra Rúnica da Limpeza');
  assert.equal(cleanse.runeId, 505);
  assert.equal(cleanse.runeGrade, 5);
  assert.equal(cleanse.runeGp, 12000);
  assert.equal(cleanse.equipped, false);
  assert.equal(cleanse.nextGrade, 6);
  assert.equal(cleanse.gpToNextGrade, 8000);
  assert.equal(cleanse.runestonesToGrade3, 0);
  const rage = summary.runes.find((entry) => entry.runeType === 1);
  assert.equal(rage.name, 'Pedra Rúnica da Fúria');
  assert.equal(rage.runeGrade, 10);
  assert.equal(rage.equipped, true);
  assert.equal(rage.nextGrade, null);
  assert.equal(summary.runestoneCount, 37);
  assert.equal(summary.quest186Consumed, 3);
  assert.equal(summary.quest911.hasRune, true);
  assert.equal(summary.quest911.runeGp, 12000);
  assert.equal(summary.quest911.runestonesToTarget, 0);
});

test('runestonesToGrade3: 40 stones from 0 GP, 37 from 150 GP, 0 at grade 3', () => {
  assert.equal(runestonesToGrade3(0), 40);
  assert.equal(runestonesToGrade3(150), 37);
  assert.equal(runestonesToGrade3(1999), 1);
  assert.equal(runestonesToGrade3(2000), 0);
  assert.equal(runestonesToGrade3(100000), 0);
});

test('reset-one resets a grade-5 rune to grade 1 / 0 GP and re-points the loadout slot', () => {
  const current = account([rune(505, 12000, 240), rune(110, 100000, 2000)], {
    heroRuneKey: '505,110,-1',
  });
  const result = adminResetRune(current, { runeType: 5 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.alreadyReset, false);
  assert.deepEqual(result.before, {
    runeType: 5, runeId: 505, runeGrade: 5, runeGp: 12000, swallowCount: 240,
  });
  assert.deepEqual(result.after, {
    runeType: 5, runeId: 501, runeGrade: 1, runeGp: 0, swallowCount: 0,
  });
  // The other rune is untouched and the loadout slot follows the new rank.
  assert.equal(current.gameState.heroRunes.length, 2);
  assert.equal(current.gameState.heroRunes[1].runeId, 110);
  assert.equal(current.gameState.heroRunes[1].runeGp, 100000);
  assert.equal(current.gameState.heroRuneKey, '501,110,-1');
  const cleanse = result.runes.find((entry) => entry.runeType === 5);
  assert.equal(cleanse.runeGrade, 1);
  assert.equal(cleanse.runeGp, 0);
  assert.equal(cleanse.runestonesToGrade3, 40);
  assert.equal(cleanse.equipped, true);
  assert.equal(result.runes.find((entry) => entry.runeType === 1).runeGrade, 10);
});

test('reset-one is idempotent: a grade-1 / 0 GP rune changes nothing', () => {
  const current = account([rune(501, 0, 0)], { heroRuneKey: '501,-1,-1' });
  const before = JSON.stringify(current.gameState);
  const result = adminResetRune(current, { runeType: 5 }, options);
  assert.equal(result.ok, true);
  assert.equal(result.alreadyReset, true);
  assert.deepEqual(result.after, result.before);
  assert.equal(JSON.stringify(current.gameState), before);
});

test('reset-one fails cleanly on an unlearned type without touching anything', () => {
  const current = account([rune(110, 100000, 2000)]);
  const before = JSON.stringify(current.gameState);
  const result = adminResetRune(current, { runeType: 5 }, options);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'rune-not-learned');
  assert.equal(JSON.stringify(current.gameState), before);
});

test('quest 911 math: a type-5 rune at 0 GP needs 3 stones to reach 150 GP', () => {
  const current = account([rune(501, 0, 0)]);
  const summary = adminRunesSummary(current, options);
  assert.equal(summary.quest911.hasRune, true);
  assert.equal(summary.quest911.runeGp, 0);
  assert.equal(summary.quest911.runestonesToTarget, 3);
});
