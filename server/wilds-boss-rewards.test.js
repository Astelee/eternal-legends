'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  WILDS_BOSS_REWARD_ATTEMPT_LIMITS,
  wildsBossTierForRow,
  wildsBossDropIdForRow,
  wildsBossDisplayName,
  selectWildsBossDrops,
  wildsBossRewardAttemptState,
  wildsBossRewardAttemptCounts,
  consumeWildsBossRewardAttempt,
  wildsBossKillAnnouncementText,
} = require('./wilds-boss-rewards');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const filename = fs.readdirSync(configDir)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(configDir, filename), 'utf8'))[name];
}

const positionRows = loadTable('t_s_mapphysicposition');
const dropItems = loadTable('t_s_dropitem');
const rowById = new Map(positionRows.map((row) => [Number(row.ID), row]));

// The two monsters from Diego's report (29/12): the Nv. 160 boss and the
// Nv. 30 elite he killed in the Wilds / Treasure Mine without receiving
// anything.
const chimera = rowById.get(419);
const lizardKing = rowById.get(501);
const common = rowById.get(601);

test('wilds boss, elite and common rows resolve to their reward tier', () => {
  assert.equal(wildsBossTierForRow(chimera), 'boss');
  assert.equal(wildsBossTierForRow(lizardKing), 'elite');
  assert.equal(wildsBossTierForRow(common), 'common');
  assert.equal(wildsBossTierForRow(rowById.get(101)), null, 'cities have no reward tier');
  assert.equal(wildsBossTierForRow(rowById.get(301)), null, 'gold mines have no reward tier');
});

test('wilds boss and elite rows carry their release loot table in Property1', () => {
  assert.equal(wildsBossDropIdForRow(chimera), 107382);
  assert.equal(wildsBossDropIdForRow(lizardKing), 107230);
  assert.equal(wildsBossDropIdForRow(common), 107120);
});

test('killing the Nv. 160 Chimera boss rolls its release loot: guaranteed items and gold', () => {
  // Deterministic roll so the guaranteed rows are asserted exactly; the
  // weighted/chance rows vary with the random source and are only checked
  // for belonging to the same DropId table.
  const drops = selectWildsBossDrops(chimera, dropItems, () => 0, {});
  assert.ok(drops.length > 0, 'a boss kill must roll at least one drop');
  const byItemId = new Map(drops.map((drop) => [Number(drop.itemId), Number(drop.count)]));
  assert.equal(byItemId.get(2131057), 24, '24x Pedra Misteriosa, guaranteed');
  assert.equal(byItemId.get(-100), 500000, '500.000 gold, guaranteed');
  assert.equal(byItemId.get(208012), 8, '8x Cristal Sombrio, guaranteed');
  assert.ok(drops.every((drop) => dropItems.some((row) => Number(row.DropId) === 107382
    && Number(row.ItemId) === Number(drop.itemId))),
  'every rolled drop comes from the Chimera table, nothing invented');
});

test('killing the Bloody Lizard King elite rolls its release loot', () => {
  const drops = selectWildsBossDrops(lizardKing, dropItems, () => 0, {});
  const byItemId = new Map(drops.map((drop) => [Number(drop.itemId), Number(drop.count)]));
  assert.equal(byItemId.get(2131057), 3, '3x Pedra Misteriosa, guaranteed');
  assert.equal(byItemId.get(-100), 40000, '40.000 gold, guaranteed');
  assert.equal(byItemId.get(208012), 1, '1x Cristal Sombrio, guaranteed');
});

test('a common wilds monster also has a (smaller) release loot table', () => {
  const drops = selectWildsBossDrops(common, dropItems, () => 0, {});
  const byItemId = new Map(drops.map((drop) => [Number(drop.itemId), Number(drop.count)]));
  assert.equal(byItemId.get(2131057), 1);
  assert.equal(byItemId.get(-100), 15000);
});

test('rows without a drop table roll nothing instead of inventing loot', () => {
  assert.deepEqual(selectWildsBossDrops({ ID: 101, Type: 1, Property1: 0 }, dropItems), []);
  assert.deepEqual(selectWildsBossDrops({ ID: 999, Type: 4, Property1: 123456789 }, dropItems), []);
});

test('boss kill announcement names the killer and the boss, elite too, common never', () => {
  assert.equal(
    wildsBossKillAnnouncementText('Dex', chimera),
    'Dex derrotou [CHEFÃO] Besta do Vento Quimera Nv. 160!',
  );
  assert.equal(
    wildsBossKillAnnouncementText('Dex', lizardKing),
    'Dex derrotou [Monstro de Elite] Rei Lagarto Sangrento Nv. 30!',
  );
  assert.equal(wildsBossKillAnnouncementText('Dex', common), null,
    'common monsters must not spam the world chat');
  assert.equal(wildsBossKillAnnouncementText('', chimera), null);
  assert.equal(wildsBossKillAnnouncementText('Dex', rowById.get(101)), null);
});

test('boss display names use the client nameplate prefix and grade', () => {
  assert.deepEqual(wildsBossDisplayName(chimera), {
    tier: 'boss',
    name: 'Besta do Vento Quimera',
    grade: 160,
    prefix: '[CHEFÃO]',
    fullName: '[CHEFÃO] Besta do Vento Quimera',
  });
  assert.equal(wildsBossDisplayName(lizardKing).fullName, '[Monstro de Elite] Rei Lagarto Sangrento');
});

test('reward attempts follow the MapBoss panel limits: boss 1, elite 3, common 5 per day', () => {
  assert.deepEqual(WILDS_BOSS_REWARD_ATTEMPT_LIMITS, { boss: 1, elite: 3, common: 5 });
  const now = Date.parse('2026-12-29T12:00:00Z');
  let gameState = {};
  const firstBoss = consumeWildsBossRewardAttempt(gameState, 'boss', now);
  assert.equal(firstBoss.ok, true);
  assert.equal(firstBoss.attempts.boss, 1);
  gameState = firstBoss.gameState;
  assert.equal(consumeWildsBossRewardAttempt(gameState, 'boss', now).ok, false,
    'the single daily boss reward is spent after one boss kill');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = consumeWildsBossRewardAttempt(gameState, 'elite', now);
    assert.equal(result.ok, true, `elite attempt ${attempt} of 3 must be allowed`);
    gameState = result.gameState;
  }
  assert.equal(consumeWildsBossRewardAttempt(gameState, 'elite', now).ok, false,
    'the 4th elite kill of the day earns no loot');

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const result = consumeWildsBossRewardAttempt(gameState, 'common', now);
    assert.equal(result.ok, true, `common attempt ${attempt} of 5 must be allowed`);
    gameState = result.gameState;
  }
  assert.equal(consumeWildsBossRewardAttempt(gameState, 'common', now).ok, false,
    'the 6th common kill of the day earns no loot');
  assert.equal(consumeWildsBossRewardAttempt(gameState, 'city', now).ok, false);
});

test('reward attempts reset on a new day and the panel counts follow bosslist type order', () => {
  const dayOne = Date.parse('2026-12-29T12:00:00Z');
  const dayTwo = Date.parse('2026-12-30T12:00:00Z');
  let gameState = consumeWildsBossRewardAttempt({}, 'boss', dayOne).gameState;
  gameState = consumeWildsBossRewardAttempt(gameState, 'elite', dayOne).gameState;
  gameState = consumeWildsBossRewardAttempt(gameState, 'common', dayOne).gameState;
  // MapBossMsg: count1 = boss (type 1), count2 = elite (type 2),
  // count3 = common (type 3) — the "used" half of Comum 0/5, Elite 0/3,
  // CHEFÃO 0/1.
  assert.deepEqual(wildsBossRewardAttemptCounts(gameState, dayOne),
    { count1: 1, count2: 1, count3: 1 });
  assert.deepEqual(wildsBossRewardAttemptState(gameState, dayTwo),
    { day: '2026-12-30', boss: 0, elite: 0, common: 0 });
  assert.equal(consumeWildsBossRewardAttempt(gameState, 'boss', dayTwo).ok, true,
    'a new day restores the boss reward');
  assert.deepEqual(wildsBossRewardAttemptCounts({}, dayOne),
    { count1: 0, count2: 0, count3: 0 });
});
