'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  heroRuneSnapshot,
  performHeroRuneOperation,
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

  // There is no daily runestone limit on this realm: a bulk training above
  // the original 1,000-per-day cap goes through, limited only by the stones
  // actually owned.
  const bulk = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 0 }],
    inventory: [{ id: 1, templateId: 3020010, count: 5000, bagType: 1, objectId: 0, pos: 8 }],
  });
  const bulkResult = performHeroRuneOperation(bulk, {
    userId: 17, opType: 2, runeId: 101, count: 2000,
  }, options);
  assert.equal(bulkResult.ok, true);
  assert.equal(bulkResult.gameState.inventory[0].count, 3000);
  assert.equal(bulkResult.gameState.heroRunes[0].swallowCount, 2000);

  // The client sends the whole stack for a bulk training, but only the
  // stones the rune needs to reach its max grade are consumed: a rune at
  // 99,000/100,000 GP needs 20 stones (1,000 GP), so sending 5,000 leaves
  // 4,980 in the bag instead of burning the whole stack on one rune.
  const nearMax = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 99000, swallowCount: 0 }],
    inventory: [{ id: 1, templateId: 3020010, count: 5000, bagType: 1, objectId: 0, pos: 8 }],
  });
  const capped = performHeroRuneOperation(nearMax, {
    userId: 17, opType: 2, runeId: 101, count: 5000,
  }, options);
  assert.equal(capped.ok, true);
  assert.equal(capped.gameState.heroRunes[0].runeGp, 100000);
  assert.equal(capped.gameState.heroRunes[0].swallowCount, 20);
  assert.equal(capped.gameState.inventory[0].count, 4980);
  assert.deepEqual(capped.consumedItems, [{ templateId: 3020010, count: 20 }]);

  // A rune whose GP was pushed past its type's max threshold (the old
  // bulk-training bug consumed the whole stack) is clamped back to the max
  // when it is loaded, so the client never sees the overflowed value.
  const overflowed = account(35, {
    heroRunes: [{ runeId: 101, runeGp: 900000, swallowCount: 16014 }],
    inventory: [],
  });
  const normalized = performHeroRuneOperation(overflowed, {
    userId: 17, opType: 2, runeId: 101, count: 1,
  }, options);
  const snapshotRune = normalized.response.runeInfo.runeinfo
    .find((entry) => entry.runeId === 101);
  assert.ok(snapshotRune, 'rune snapshot should include the overflowed rune');
  assert.equal(snapshotRune.runeGp, 100000);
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
