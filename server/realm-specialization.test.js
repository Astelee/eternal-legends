'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  learnedRealmSpecializationSkillIds,
  patchRealmActivationConfig,
  realmSpecializationActivationRows,
  realmSpecializationActivationRowsForAccount,
} = require('./realm-specialization');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  const data = JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'));
  return data[tableName];
}

const activationRows = releaseRows('t_s_runeactivation');
const skillRows = releaseRows('t_s_skilltemplate');
const skillTemplates = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));

test('release specialization skill ranks receive a class-skill Realm requirement row', () => {
  const rows = realmSpecializationActivationRows(activationRows, skillTemplates);
  assert.equal(rows.length, 430,
    'all shipped specialization ranks and eligible passive rows are represented');
  assert.equal(new Set(rows.map((row) => Number(row.SKillId))).size, rows.length);
  assert.ok(rows.every((row) => Number(row.TemplateId) > 150));

  const wizardRankOne = rows.find((row) => Number(row.SKillId) === 916301);
  const wizardRankTen = rows.find((row) => Number(row.SKillId) === 916310);
  assert.deepEqual(
    ['Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'ForceHit', 'Parry']
      .filter((key) => Number(wizardRankOne[key]) > 0),
    ['Live'],
  );
  assert.equal(wizardRankOne.Live, 100);
  assert.equal(wizardRankTen.Live, 900,
    'specialization ranks scale across the five shipped Realm gates');
  assert.deepEqual(
    ['Attack', 'Defence', 'MagicAttack', 'MagicDefence', 'Live', 'ForceHit', 'Parry']
      .filter((key) => Number(rows.find((row) => Number(row.SKillId) === 915310)[key]) > 0),
    [],
    'core strikes without a matching Realm gate use their learned-talent unlock as the gate',
  );
});

test('only learned specializations from the active talent tree enter that character’s Realm pool', () => {
  const account = {
    job: 3,
    gameState: {
      talentIndex: 0,
      talentSkill: '916310,926310,916210,935310',
      talentTrees: {
        0: { talentSkill: '916310,926310,916210,935310' },
        1: { talentSkill: '916301' },
      },
    },
  };
  assert.deepEqual(learnedRealmSpecializationSkillIds(account, skillTemplates), [916310, 926310, 935310]);
  assert.deepEqual(
    realmSpecializationActivationRowsForAccount(account, activationRows, skillTemplates)
      .map((row) => Number(row.SKillId)),
    [916310, 926310, 935310],
  );

  account.gameState.talentIndex = 1;
  assert.deepEqual(learnedRealmSpecializationSkillIds(account, skillTemplates), [916301]);
});

test('the client Realm activation config receives all specialization rows without duplicating them', () => {
  const source = JSON.stringify({ t_s_runeactivation: activationRows });
  const first = patchRealmActivationConfig(source, skillTemplates);
  const second = patchRealmActivationConfig(first, skillTemplates);
  assert.equal(second, first, 'the config patch is idempotent');
  const parsed = JSON.parse(first).t_s_runeactivation;
  assert.equal(parsed.length, 580);
  assert.ok(parsed.some((row) => Number(row.SKillId) === 916310));
});
