'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { honorEquipmentBattlePower, honorEquipmentBonuses } = require('./honor-equipment');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
const tableName = fs.readdirSync(configDir)
  .find((entry) => entry.startsWith('t_s_honorequip-') && entry.endsWith('.json'));
const honorRows = JSON.parse(fs.readFileSync(path.join(configDir, tableName), 'utf8')).t_s_honorequip;

test('Honor ascension Intensity and Tenacity bonuses add to Battle Rating point-for-point', () => {
  const current = { gameState: { honorEquipLevel: 0, honorEquipStage: 51 } };
  const next = { gameState: { honorEquipLevel: 0, honorEquipStage: 52 } };
  const currentBonus = honorEquipmentBonuses(current, honorRows);
  const nextBonus = honorEquipmentBonuses(next, honorRows);

  assert.equal(currentBonus.Strength, 8325);
  assert.equal(currentBonus.Tenacity, 2735);
  assert.equal(nextBonus.Strength, 8665);
  assert.equal(nextBonus.Tenacity, 2810);
  assert.equal(honorEquipmentBattlePower(next, honorRows) - honorEquipmentBattlePower(current, honorRows), 415);
});
