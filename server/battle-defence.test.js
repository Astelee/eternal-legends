'use strict';

// Unit tests for the defence / mitigation core (server/battle-defence.js):
// the missing term behind Diego's balance report (2026-12-30) — a maxed
// hero (9M+ power) lost to the Elemental Forest on EASY because the
// defender's Defence never reduced incoming damage.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  damageMitigationFactor,
  applyDamageMitigation,
  tenacityCritReduction,
  critDamageMultiplierWithTenacity,
  allyTroopMaxHp,
} = require('./battle-defence');

const closeTo = (actual, expected, message) => {
  assert.ok(Math.abs(actual - expected) < 1e-9, message || `expected ${actual} to be close to ${expected}`);
};

test('mitigation: a much stronger attacker barely notices the defence', () => {
  // Dex's damage (~500k ATK) vs a pawn's 3,000 DEF: 99.4% gets through.
  closeTo(damageMitigationFactor(500000, 3000), 500000 / 503000);
  // And vs a boss's 10,000 DEF: 98% gets through.
  closeTo(damageMitigationFactor(500000, 10000), 500000 / 510000);
});

test('mitigation: similar-power attacker deals about half', () => {
  closeTo(damageMitigationFactor(500000, 500000), 0.5);
  closeTo(damageMitigationFactor(100000, 100000), 0.5);
});

test('mitigation: a much weaker attacker deals almost nothing', () => {
  // A 100k monster vs Dex's 234,386 DEF: ~30% gets through.
  closeTo(damageMitigationFactor(100000, 234386), 100000 / 334386);
  // A 200k magic hit vs 242,737 MDEF: ~45% gets through.
  closeTo(damageMitigationFactor(200000, 242737), 200000 / 442737);
  // A 10k hit vs a 500k defence: ~2% gets through.
  closeTo(damageMitigationFactor(10000, 500000), 10000 / 510000);
});

test('mitigation: edges — no defence means full damage, no attack means none', () => {
  assert.equal(damageMitigationFactor(100000, 0), 1);
  assert.equal(damageMitigationFactor(100000, -50), 1);
  assert.equal(damageMitigationFactor(0, 100000), 0);
  assert.equal(damageMitigationFactor(-5, 100000), 0);
});

test('mitigation: damage after mitigation floors at 1', () => {
  assert.equal(applyDamageMitigation(100000, 100000, 234386), 29905);
  assert.equal(applyDamageMitigation(1, 100, 100000), 1);
  assert.equal(applyDamageMitigation(0, 100000, 1000), 0);
});

test('tenacity: no tenacity leaves crit damage unchanged', () => {
  assert.equal(tenacityCritReduction(0), 0);
  assert.equal(tenacityCritReduction(-100), 0);
  assert.equal(critDamageMultiplierWithTenacity(1.5, 0), 1.5);
  assert.equal(critDamageMultiplierWithTenacity(1.95, 0), 1.95);
});

test('tenacity: 10,000 tenacity halves the crit bonus', () => {
  closeTo(tenacityCritReduction(10000), 0.5);
  // x1.5 becomes x1.25: the +50% crit bonus is halved to +25%.
  closeTo(critDamageMultiplierWithTenacity(1.5, 10000), 1.25);
  // x1.95 (+95%) becomes x1.475 (+47.5%).
  closeTo(critDamageMultiplierWithTenacity(1.95, 10000), 1.475);
});

test('tenacity: the reduction caps at 50% even for huge tenacity', () => {
  closeTo(tenacityCritReduction(100000), 0.5);
  closeTo(tenacityCritReduction(1000000), 0.5);
  closeTo(critDamageMultiplierWithTenacity(1.5, 1000000), 1.25);
});

test('tenacity: a small tenacity softens crits only slightly', () => {
  // Tenacity 1,000 -> 1,000/11,000 = 9.09% of the bonus removed.
  closeTo(tenacityCritReduction(1000), 1000 / 11000);
  closeTo(critDamageMultiplierWithTenacity(1.5, 1000), 1 + 0.5 * (1 - 1000 / 11000));
});

test('troop HP: ally and enemy troops follow the same Live x count rule', () => {
  // 1000 Lancers (Live 323): 323,000 HP — not 323,000 / 200 = 1,615.
  assert.equal(allyTroopMaxHp(323, 0, 1000), 323000);
  // With a troop Live bonus the bonus adds to the per-unit Live.
  assert.equal(allyTroopMaxHp(323, 100, 1000), 423000);
  // A single unit is at least 1 HP; zero units is 1 HP (never 0).
  assert.equal(allyTroopMaxHp(600000, 0, 1), 600000);
  assert.equal(allyTroopMaxHp(323, 0, 0), 1);
});
