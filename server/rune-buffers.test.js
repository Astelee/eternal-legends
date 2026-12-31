'use strict';

// Audit Fase 6, §10 — the official rune buffer values the engine reads
// dynamically. These are config pins, not behaviour: the integration
// tests prove the behaviour (Chaos ValidCount 2 in
// confusion-redirect.integration.test.js, Blood's tick and Purge's 5%
// in periodic-damage.integration.test.js). The engine reads each field
// at cast/seeding time, so the values below are what a rank actually
// does — the old Fase 1 comment on Amnesia ("9703-9705 disable 3")
// understated the top ranks (rank 9-10 disable 5).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  return JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'))[tableName];
}

const buffers = new Map(releaseRows('t_s_skillbuffertemplate')
  .map((row) => [Number(row.Id), row]));

test('Chaos rune buffers: ValidCount 1/2/3 by rank (the confusion uses)', () => {
  const expected = { 9601: 1, 9602: 1, 9603: 2, 9604: 2, 9605: 2, 9606: 2, 9607: 3, 9608: 3, 9609: 3, 9610: 3 };
  for (const [id, validCount] of Object.entries(expected)) {
    const row = buffers.get(Number(id));
    assert.ok(row, `buffer ${id}`);
    assert.equal(Number(row.AttackType), 38);
    assert.equal(Number(row.Random), 100);
    assert.equal(Number(row.ValidCount), validCount, `buffer ${id} ValidCount`);
  }
});

test('Amnesia rune buffers: AttackValue 1/3/5 by rank (the disabled-skill count)', () => {
  const expected = { 9701: 1, 9702: 1, 9703: 3, 9704: 3, 9705: 3, 9706: 3, 9707: 5, 9708: 5, 9709: 5, 9710: 5 };
  for (const [id, attackValue] of Object.entries(expected)) {
    const row = buffers.get(Number(id));
    assert.ok(row, `buffer ${id}`);
    assert.equal(Number(row.AttackType), 39);
    assert.equal(Number(row.ValidCount), 2, `buffer ${id} ValidCount`);
    assert.equal(Number(row.AttackValue), attackValue, `buffer ${id} AttackValue`);
  }
});

test('Blood rune buffers: ValuePercent 100/140/180 by rank (the bleed tick)', () => {
  const expected = { 9801: 100, 9802: 100, 9803: 140, 9804: 140, 9805: 140, 9806: 140, 9807: 180, 9808: 180, 9809: 180, 9810: 180 };
  for (const [id, valuePercent] of Object.entries(expected)) {
    const row = buffers.get(Number(id));
    assert.ok(row, `buffer ${id}`);
    assert.equal(Number(row.AttackType), 305);
    assert.equal(Number(row.ValidCount), 2, `buffer ${id} ValidCount`);
    assert.equal(Number(row.ValuePercent), valuePercent, `buffer ${id} ValuePercent`);
  }
  const companion = buffers.get(9800);
  assert.equal(Number(companion.AttackType), 33);
  assert.equal(Number(companion.AttackWay), 4, 'the 10% companion is true damage (AttackWay 4)');
  assert.equal(Number(companion.ValuePercent), -10);
});

test('Mire rune buffers: ValuePercent -20/-40/-60 by rank (the heal reduction)', () => {
  const expected = { 9911: -20, 9912: -20, 9913: -40, 9914: -40, 9915: -40, 9916: -40, 9917: -60, 9918: -60, 9919: -60, 9920: -60 };
  for (const [id, valuePercent] of Object.entries(expected)) {
    const row = buffers.get(Number(id));
    assert.ok(row, `buffer ${id}`);
    assert.equal(Number(row.AttackType), 14);
    assert.equal(Number(row.ValidCount), 3, `buffer ${id} ValidCount`);
    assert.equal(Number(row.ValuePercent), valuePercent, `buffer ${id} ValuePercent`);
  }
});

test('Purge rune buffers: 5% max-HP true damage + dispel 1/2/3 buffs by rank', () => {
  const companion = buffers.get(9400);
  assert.equal(Number(companion.AttackType), 33);
  assert.equal(Number(companion.AttackWay), 4, 'the 5% companion is true damage (AttackWay 4)');
  assert.equal(Number(companion.ValuePercent), -5);
  const expected = { 9401: 1, 9402: 1, 9403: 2, 9404: 2, 9405: 2, 9406: 2, 9407: 3, 9408: 3, 9409: 3, 9410: 3 };
  for (const [id, attackValue] of Object.entries(expected)) {
    const row = buffers.get(Number(id));
    assert.ok(row, `buffer ${id}`);
    assert.equal(Number(row.AttackType), 18);
    assert.equal(Number(row.AttackValue), attackValue, `buffer ${id} dispel count`);
  }
});
