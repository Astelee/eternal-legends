'use strict';

// Audit Fase 6, §15 — guild skills from the official t_s_consortialevel
// table. The bonus is the CURRENT level row's absolute value (levels
// are totals, not cumulative) parsed from Description_en; Property2 is
// the upgrade cost, never the bonus. Types 6/8/9/10/12 feed the combat
// sheet (Power/Agility/Intellect/Captain/Physique); type 11 feeds the
// castle gold yield.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  guildPlayerGoldProductionPercent,
  guildPlayerSkillLevels,
  guildPlayerStatBonuses,
} = require('./local-guild-skills');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  return JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'))[tableName];
}

const levelRows = releaseRows('t_s_consortialevel');

test('the official guild-skill table has 10 levels per combat/gold type', () => {
  for (const type of [6, 8, 9, 10, 11, 12]) {
    const rows = levelRows.filter((row) => Number(row.Types) === type)
      .sort((a, b) => Number(a.Levels) - Number(b.Levels));
    assert.equal(rows.length, 10, `type ${type} has 10 levels`);
    assert.deepEqual(rows.map((row) => Number(row.Levels)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  }
});

test('combat guild skills map to the sheet stats at the level-row value (not cumulative)', () => {
  const levels = { 6: 10, 8: 1, 9: 5, 10: 10, 12: 3 };
  assert.deepEqual(guildPlayerStatBonuses(levels, levelRows), {
    Power: 400,
    Agility: 40,
    Intellect: 200,
    Captain: 200,
    Physique: 120,
  });
  // A level-1 row pays its own value, not a sum of anything.
  assert.deepEqual(guildPlayerStatBonuses({ 6: 1 }, levelRows), { Power: 40 });
  assert.deepEqual(guildPlayerStatBonuses({}, levelRows), {});
  assert.deepEqual(guildPlayerStatBonuses({ 6: 0, 11: 10 }, levelRows), {},
    'type 11 (gold) never lands in the combat stats');
});

test('gold production is +1%..+10% from the type-11 level row', () => {
  assert.equal(guildPlayerGoldProductionPercent({ 11: 1 }, levelRows), 1);
  assert.equal(guildPlayerGoldProductionPercent({ 11: 5 }, levelRows), 5);
  assert.equal(guildPlayerGoldProductionPercent({ 11: 10 }, levelRows), 10);
  assert.equal(guildPlayerGoldProductionPercent({}, levelRows), 0);
  assert.equal(guildPlayerGoldProductionPercent({ 6: 10 }, levelRows), 0);
});

test('skill levels read the saved map, then the wire fields, then the legacy fields', () => {
  const levels = guildPlayerSkillLevels({
    guildSkillLevels: { 6: 4, 8: 2 },
    consortiaAbility: 7,
    consortiaPower: 9,
    consortiaCaptain: 3,
    consortiaGold: 6,
    consortiaPhysique: 1,
  });
  assert.equal(levels[6], 4, 'the saved map wins over the wire/legacy fields');
  assert.equal(levels[8], 2);
  assert.equal(levels[9], 7, 'wire field consortiaAbility');
  assert.equal(levels[10], 3, 'wire field consortiaCaptain');
  assert.equal(levels[11], 6, 'wire field consortiaGold');
  assert.equal(levels[12], 1, 'wire field consortiaPhysique');
  const legacy = guildPlayerSkillLevels({ consortiaPower: 5, consortiaIntellect: 8 });
  assert.equal(legacy[6], 5, 'legacy consortiaPower fills type 6 when the wire field is absent');
  assert.equal(legacy[9], 8, 'legacy consortiaIntellect fills type 9');
  assert.equal(guildPlayerSkillLevels(null)[6], 0);
  assert.equal(guildPlayerSkillLevels({})[11], 0);
});
