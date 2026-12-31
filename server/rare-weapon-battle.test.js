'use strict';

// Audit Fase 6, §12: the equipped rare-weapon skills resolve to their
// battle descriptors, and the Geiboruga HP-lost bonus follows the official
// buffer chain (marker 50010031 ValuePercent 10 = the 10% step, linked
// effect 500100311 AT20 ValuePercent 2-7, PressCount 10 = max stacks).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  rareWeaponBattleDescriptors,
  hpLostDamageBonusPercent,
} = require('./rare-weapon-battle');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  return JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'))[tableName];
}

const templates = releaseRows('t_s_rareweapontemplate');
const skillTemplates = new Map(releaseRows('t_s_skilltemplate')
  .map((row) => [Number(row.TemplateId), row]));
const bufferRowsById = new Map(releaseRows('t_s_skillbuffertemplate')
  .map((row) => [Number(row.Id), row]));
const talentEffectRowsById = new Map(releaseRows('t_s_talenteffecttemplate')
  .map((row) => [Number(row.TemplateId), row]));

const config = { templateRows: templates, skillTemplates, bufferRowsById, talentEffectRowsById };

function accountWith(weapons, grade = 160) {
  return { grade, gameState: { rareWeaponInfo: weapons } };
}

test('all four weapon families resolve to their descriptors', () => {
  const descriptors = rareWeaponBattleDescriptors(accountWith([
    { tempId: 400, type: 4, level: 0, index: 0, holePos: -1 },
    { tempId: 503, type: 5, level: 0, index: 0, holePos: -1 },
    { tempId: 605, type: 6, level: 0, index: 0, holePos: -1 },
    { tempId: 1001, type: 10, level: 0, index: 0, holePos: -1 },
  ]), config);
  assert.deepEqual(descriptors.map((entry) => [entry.skillId, entry.kind]), [
    [50000031, 'hp-lost'],
    [50000044, 'on-crit'],
    [50000056, 'on-kill'],
    [50000092, 'defence-break'],
  ]);
  // Geiboruga: marker AT512 step 10, linked effect AT20 +2% (star 1).
  const hpLost = descriptors[0];
  assert.equal(Number(hpLost.markerBuffer.AttackType), 512);
  assert.equal(Number(hpLost.markerBuffer.ValuePercent), 10);
  assert.equal(Number(hpLost.effectBuffer.AttackType), 20);
  assert.equal(Number(hpLost.effectBuffer.ValuePercent), 2);
  // Moer: the marker buffer IS the AT20 effect (+11% at star 4; the
  // official star ladder is 7/8/10/11/12/13, not a straight +1).
  assert.equal(Number(descriptors[1].markerBuffer.AttackType), 20);
  assert.equal(Number(descriptors[1].effectBuffer.ValuePercent), 11);
  assert.equal(Number(descriptors[1].effectBuffer.ValidCount), 3);
  assert.equal(Number(descriptors[1].effectBuffer.PressCount), 3);
  // Geiboriga: marker AT513, linked effect AT20 +33% (star 6), 3 turns.
  assert.equal(Number(descriptors[2].markerBuffer.AttackType), 513);
  assert.equal(Number(descriptors[2].effectBuffer.AttackType), 20);
  assert.equal(Number(descriptors[2].effectBuffer.ValuePercent), 33);
  assert.equal(Number(descriptors[2].effectBuffer.ValidCount), 3);
  // Geigarig: marker AT 50010092 (star 2; the marker id varies by star)
  // -> talent effect -> AT521 -5% (star 2), 3 turns, 30% chance.
  assert.equal(Number(descriptors[3].markerBuffer.AttackType), 50010092);
  assert.equal(Number(descriptors[3].effectBuffer.AttackType), 521);
  assert.equal(Number(descriptors[3].effectBuffer.ValuePercent), -5);
  assert.equal(Number(descriptors[3].effectBuffer.ValidCount), 3);
  assert.equal(Number(descriptors[3].effectBuffer.Random), 30);
});

test('hp-lost bonus: one stack per 10% HP lost, capped at 10 stacks', () => {
  const [descriptor] = rareWeaponBattleDescriptors(accountWith([
    { tempId: 403, type: 4, level: 0, index: 0, holePos: -1 },
  ]), config);
  assert.equal(descriptor.skillId, 50000034);
  // Star 4: +5% per stack.
  assert.equal(hpLostDamageBonusPercent(descriptor, 1.0), 0);
  assert.equal(hpLostDamageBonusPercent(descriptor, 0.95), 0);
  assert.equal(hpLostDamageBonusPercent(descriptor, 0.9), 5);
  assert.equal(hpLostDamageBonusPercent(descriptor, 0.5), 25);
  assert.equal(hpLostDamageBonusPercent(descriptor, 0.05), 45);
  assert.equal(hpLostDamageBonusPercent(descriptor, 0.0), 50);
  // Other kinds and unresolved chains give no bonus.
  const [onCrit] = rareWeaponBattleDescriptors(accountWith([
    { tempId: 500, type: 5, level: 0, index: 0, holePos: -1 },
  ]), config);
  assert.equal(hpLostDamageBonusPercent(onCrit, 0.0), 0);
  assert.equal(hpLostDamageBonusPercent(null, 0.0), 0);
});

test('no equipped weapon, or below grade 81, resolves to nothing', () => {
  assert.deepEqual(rareWeaponBattleDescriptors(accountWith([]), config), []);
  assert.deepEqual(rareWeaponBattleDescriptors(accountWith([
    { tempId: 400, type: 4, level: 0, index: 0, holePos: -1 },
  ], 80), config), []);
});
