'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  activeSkillTalentEffectRows,
  adjustedSkillCooldown,
  adjustedSkillDamage,
  adjustedSkillRageCost,
  skillTalentEffectTotals,
} = require('./skill-specialization-effects');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  const data = JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'));
  return data[tableName];
}

const skillRows = releaseRows('t_s_skilltemplate');
const skillTemplates = new Map(skillRows.map((row) => [Number(row.TemplateId), row]));
const effectRows = releaseRows('t_s_talenteffecttemplate');
const effectMap = new Map(effectRows.map((row) => [Number(row.TemplateId), row]));

test('specialization and Realm boosts are selected for the matching active skill', () => {
  const effects = activeSkillTalentEffectRows(
    [916301, 916310, 93091, 93092, 93095], 309, skillTemplates, effectMap,
  );
  assert.equal(effects.length, 2,
    'only the top rank in each same-skill passive family is active');
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffDamPercent, 5,
    'the top normal Realm skill boost contributes its configured damage percent');
  assert.deepEqual(totals.EffBufferIds, [916360],
    'the learned specialization contributes its Rage proc buffer');

  assert.equal(activeSkillTalentEffectRows(
    [916310, 93095], 307, skillTemplates, effectMap,
  ).length, 0, 'effects for Thunderer do not leak onto Lightning Bolt');
});

test('specialization direct skill bonuses retain their shipped release values', () => {
  const effects = activeSkillTalentEffectRows([915310], 307, skillTemplates, effectMap);
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffDamPercent, 20);
  assert.equal(totals.EffSpValue, 10);
  assert.equal(adjustedSkillDamage(100, totals), 120);
  assert.equal(adjustedSkillRageCost(20, totals), 30);
});

test('specialization rage discounts reduce the existing rage cost', () => {
  assert.equal(adjustedSkillRageCost(-50, { EffSpPercent: 20, EffSpValue: 10 }), -50);
  assert.equal(adjustedSkillRageCost(-50, { EffSpValue: 50 }), 0);
});

test('specialization cooldown effects apply configured millisecond reductions', () => {
  // Advanced Mars' Will modifies the Warlord Will combat skill (SonType 117),
  // not its own passive talent's SonType 4.
  const effects = activeSkillTalentEffectRows([3010405], 117, skillTemplates, effectMap);
  const totals = skillTalentEffectTotals(effects);
  assert.equal(totals.EffCdValue, -20000,
    'rank 5 Advanced Mars\' Will carries the release 20-second reduction');
  assert.equal(adjustedSkillCooldown(30000, totals), 10000);
  assert.equal(adjustedSkillCooldown(10000, totals), 0,
    'cooldown cannot become negative');
  assert.equal(adjustedSkillCooldown(30000, { EffCdPercent: -25, EffCdValue: -20000 }), 2500);
});
