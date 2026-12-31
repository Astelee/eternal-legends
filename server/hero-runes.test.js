'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  RUNESTONE_DAILY_LIMIT,
  heroRuneSnapshot,
  performHeroRuneOperation,
  rageRuneRestoreAmount,
} = require('./hero-runes');

function releaseTable(name) {
  const directory = path.join(__dirname, '..', 'res', 'release', 'config');
  const filename = fs.readdirSync(directory).find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${name}`);
  return JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'))[name];
}

const templates = releaseTable('t_s_runetemplate');
const itemTemplates = new Map(releaseTable('t_s_itemtemplate').map((row) => [Number(row.TemplateId), row]));
const options = { templates, itemTemplates, runestoneId: 3020010, dateKey: '2026-10-29' };
const account = (grade = 35, state = {}) => ({
  userId: 17,
  grade,
  gameState: { inventory: [], ...state },
});

test('learning a rune consumes one matching runestone at the requested bag position', () => {
  const player = account(35, {
    inventory: [{ id: 1, templateId: 3020001, count: 2, bagType: 1, objectId: 0, pos: 4 }],
  });
  const result = performHeroRuneOperation(player, {
    userId: 17, opType: 1, runeId: 101, learnRunePos: 4, learnRuneCount: 1,
  }, options);

  assert.equal(result.ok, true);
  assert.equal(result.inventoryChanged, true);
  assert.equal(result.gameState.inventory[0].count, 1);
  assert.deepEqual(result.gameState.heroRunes.map(({ runeId, runeType }) => ({ runeId, runeType })), [
    { runeId: 101, runeType: 1 },
  ]);
  assert.equal(result.response.opResult, true);
});

test('a mismatched runestone, low character level, or duplicate learning is rejected without mutation', () => {
  const player = account(35, {
    inventory: [{ id: 1, templateId: 3020002, count: 2, bagType: 1, objectId: 0, pos: 4 }],
  });
  const wrongStone = performHeroRuneOperation(player, {
    userId: 17, opType: 1, runeId: 101, learnRunePos: 4, learnRuneCount: 1,
  }, options);
  assert.equal(wrongStone.reason, 'matching-runestone-required');
  assert.equal(JSON.stringify(player.gameState), JSON.stringify({
    inventory: [{ id: 1, templateId: 3020002, count: 2, bagType: 1, objectId: 0, pos: 4 }],
  }));

  const lowLevel = performHeroRuneOperation(account(34), {
    userId: 17, opType: 1, runeId: 101, learnRunePos: 4, learnRuneCount: 1,
  }, options);
  assert.equal(lowLevel.reason, 'level-required');

  const alreadyLearned = account(35, { heroRunes: [{ runeId: 101, runeGp: 0 }] });
  const duplicate = performHeroRuneOperation(alreadyLearned, {
    userId: 17, opType: 1, runeId: 101, learnRunePos: 4, learnRuneCount: 1,
  }, options);
  assert.equal(duplicate.reason, 'already-learned');
});

test('normal rune training consumes generic runestones and advances via release GP thresholds', () => {
  const player = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 0, swallowCount: 0 }],
    inventory: [{ id: 1, templateId: 3020010, count: 30, bagType: 1, objectId: 0, pos: 8 }],
  });
  const result = performHeroRuneOperation(player, {
    userId: 17, opType: 2, runeId: 101, count: 20,
  }, options);

  assert.equal(result.ok, true);
  assert.equal(result.gameState.heroRunes[0].runeId, 102);
  assert.equal(result.gameState.heroRunes[0].runeGp, 1000);
  assert.equal(result.gameState.heroRunes[0].swallowCount, 20);
  assert.equal(result.gameState.inventory[0].count, 10);
  assert.equal(result.gameState.heroRuneDaily.countByType['1'], 20);

  const atLimit = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 0 }],
    heroRuneDaily: { date: options.dateKey, countByType: { 1: RUNESTONE_DAILY_LIMIT - 1 } },
    inventory: [{ id: 1, templateId: 3020010, count: 10, bagType: 1, objectId: 0, pos: 8 }],
  });
  const capped = performHeroRuneOperation(atLimit, {
    userId: 17, opType: 2, runeId: 101, count: 2,
  }, options);
  assert.equal(capped.reason, 'daily-runestone-limit');
  assert.equal(atLimit.gameState.inventory[0].count, 10);
});

test('rune loadout validates ownership, duplicate types, and level-unlocked slots', () => {
  const player = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 0 }],
  });
  const set = performHeroRuneOperation(player, {
    userId: 17, opType: 3, runeKey: '101,-1,-1',
  }, options);
  assert.equal(set.ok, true);
  assert.equal(set.gameState.heroRuneKey, '101,-1,-1');
  assert.equal(heroRuneSnapshot({ ...player, gameState: set.gameState }, options).runeKey, '101,-1,-1');

  const twoRunes = account(35, { heroRunes: [{ runeId: 101 }, { runeId: 201 }] });
  const lockedSlot = performHeroRuneOperation(twoRunes, {
    userId: 17, opType: 3, runeKey: '101,201,-1',
  }, options);
  assert.equal(lockedSlot.reason, 'rune-slot-locked-or-duplicate');

  const duplicateType = account(40, { heroRunes: [{ runeId: 101 }] });
  const duplicate = performHeroRuneOperation(duplicateType, {
    userId: 17, opType: 3, runeKey: '101,101,-1',
  }, options);
  assert.equal(duplicate.reason, 'rune-slot-locked-or-duplicate');
});

test('unimplemented paid training and rune-hole variants reject without charging or changing runes', () => {
  const player = account(45, {
    heroRunes: [{ runeId: 101, runeGp: 0 }],
    inventory: [{ id: 1, templateId: 3020010, count: 10, bagType: 1, objectId: 0, pos: 8 }],
  });
  const paid = performHeroRuneOperation(player, { userId: 17, opType: 2, runeId: 101, count: 0 }, options);
  assert.equal(paid.reason, 'paid-rune-training-unavailable');
  const holeVariant = performHeroRuneOperation(player, { userId: 17, opType: 4 }, options);
  assert.equal(holeVariant.reason, 'rune-hole-operation-unavailable');
  assert.equal(player.gameState.inventory[0].count, 10);
  assert.deepEqual(player.gameState.heroRunes, [{ runeId: 101, runeGp: 0 }]);
});
// Audit Fase 6, §10 — the Rage rune (9101-9110) restores 50/70/90 by
// rank from the official skill description (2 ranks at 50, 4 at 70, 4
// at 90), not a fixed +50. The skill rows carry no buffer, so the
// description (with Cost as fallback) is the only source.
test('rage rune restore amount is 50/70/90 by rank from the official skill rows', () => {
  const skills = releaseTable('t_s_skilltemplate');
  const byId = new Map(skills.map((row) => [Number(row.TemplateId), row]));
  const expected = {
    9101: 50, 9102: 50, 9103: 70, 9104: 70, 9105: 70, 9106: 70,
    9107: 90, 9108: 90, 9109: 90, 9110: 90,
  };
  for (const [id, amount] of Object.entries(expected)) {
    const skill = byId.get(Number(id));
    assert.ok(skill, `missing skill ${id}`);
    assert.equal(rageRuneRestoreAmount(skill), amount, `skill ${id}`);
    assert.equal(Number(skill.Cost), amount, `Cost mirrors the description for ${id}`);
  }
});

test('rage rune restore falls back to Cost, then to 50', () => {
  assert.equal(rageRuneRestoreAmount({ Description_en: 'No rage here.', Cost: 70 }), 70);
  assert.equal(rageRuneRestoreAmount({ Description_en: 'Restaura imediatamente 90 de Fúria.', Cost: 0 }), 90);
  assert.equal(rageRuneRestoreAmount({}), 50);
  assert.equal(rageRuneRestoreAmount(null), 50);
});
