'use strict';

// Formula-preservation suite (audit Fase 1, §3, Commit 8).
//
// These tests do NOT change any formula — they pin the official values
// the audit §3 lists, so any future edit that moves a formula fails
// here first. Several values are also asserted in their feature files
// (combat-mechanics, battle-defence, battle-resistance); this file is
// the single audit list, kept together on purpose.
//
// The audit §3 formulas:
//   - Crit base 5%; chance = 5% + (ForceHit - CriticalResistance)/150,
//     floor 2%, cap 75%; crit damage multiplier 1.5x.
//   - Tenacity reduces the additional crit damage (the bonus over 1x),
//     capped at 50% of the bonus.
//   - Block/parry: 1% per 150 points of Parry, max 75%; a blocked hit
//     takes 50% damage.
//   - Mitigation: Attack / (Attack + Defense).
//   - Elemental resistance: the attacker's ReduceResi lowers the
//     defender's resistance; negative resistance amplifies damage;
//     ice (Gelo) is associated with water (Água).
//   - Damage order: base -> modifiers -> crit -> defense -> block ->
//     resistance -> cap -> damage-received triggers -> shields -> HP
//     ("Não reorganizar sem prova e testes"). The loop in index.js
//     applies exactly that order: crit multiplies baseDamage before
//     the per-target loop (~30178), then per target mitigation
//     (~30553), block (~30580), resistance (~30601), the per-target
//     cap (~30621), damage-received triggers (~30624) and shields
//     (~30628). The unit-level chain below pins the first five steps
//     with exact numbers; triggers-before-shields is pinned by the
//     loop order (see the comment at the cap step).

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  critBaseChancePercent,
  critMinChancePercent,
  critMaxChancePercent,
  critBaseMultiplier,
  critChancePercent,
  blockBaseChancePercent,
  blockMaxChancePercent,
  blockDamageMultiplier,
  blockChancePercent,
  tutorialBattleCritChance,
  tutorialBattleCritMultiplier,
  resolveAttackMechanics,
} = require('./combat-mechanics');
const {
  damageMitigationFactor,
  applyDamageMitigation,
  tenacityCritReduction,
  critDamageMultiplierWithTenacity,
} = require('./battle-defence');
const {
  ELEMENT_CODES,
  elementFromName,
  reduceResiFraction,
  resistanceReductionFraction,
  applyElementalResistance,
} = require('./battle-resistance');

test('crit: base exactly 5%, chance = 5 + (ForceHit - CriticalResistance)/150, floor 2%, cap 75%', () => {
  assert.equal(critBaseChancePercent(), 5);
  assert.equal(critMinChancePercent(), 2);
  assert.equal(critMaxChancePercent(), 75);
  // No difference between attacker and defender: exactly the base 5%.
  assert.equal(critChancePercent({ forceHit: 0 }, { criticalResistance: 0 }), 5);
  assert.equal(tutorialBattleCritChance(0, 0), 5);
  // 150 net ForceHit = +1%: 5 + 150/150 = 6.
  assert.equal(critChancePercent({ forceHit: 150 }, {}), 6);
  assert.equal(critChancePercent({ forceHit: 300 }, { criticalResistance: 150 }), 6);
  // 150 net CriticalResistance = -1%: 5 - 150/150 = 4.
  assert.equal(critChancePercent({}, { criticalResistance: 150 }), 4);
  // The cap: a huge advantage stops at 75% (5 + 10500/150 = 75, and
  // anything above is clamped).
  assert.equal(critChancePercent({ forceHit: 10500 }, {}), 75);
  assert.equal(critChancePercent({ forceHit: 100000 }, {}), 75);
  // The floor: a huge disadvantage stops at 2% (5 - 10500/150 = -65,
  // clamped to 2 — a crit is always possible).
  assert.equal(critChancePercent({}, { criticalResistance: 10500 }), 2);
  assert.equal(critChancePercent({}, { criticalResistance: 100000 }), 2);
});

test('crit damage: multiplier exactly 1.5x; Tenacity cuts the BONUS, capped at 50%', () => {
  assert.equal(critBaseMultiplier(), 1.5);
  assert.equal(tutorialBattleCritMultiplier(), 1.5);
  // No Tenacity: the full 1.5x.
  assert.equal(critDamageMultiplierWithTenacity(1.5, 0), 1.5);
  // Tenacity 10,000 halves the bonus: 1 + 0.5 * (1 - 0.5) = 1.25.
  assert.equal(tenacityCritReduction(10000), 0.5);
  assert.equal(critDamageMultiplierWithTenacity(1.5, 10000), 1.25);
  // Tenacity can never remove more than half the bonus: even infinite
  // Tenacity leaves 1.25x.
  assert.equal(tenacityCritReduction(1000000), 0.5);
  assert.equal(critDamageMultiplierWithTenacity(1.5, 1000000), 1.25);
  // The reduction curve: 10,000/(10,000 + 10,000) = 0.5 at 10,000.
  assert.ok(Math.abs(tenacityCritReduction(5000) - 1 / 3) < 1e-9);
  assert.ok(Math.abs(critDamageMultiplierWithTenacity(1.5, 5000) - 4 / 3) < 1e-9);
});

test('block/parry: base 0%, 1% per 150 Parry, cap 75%; a blocked hit takes 50% damage', () => {
  assert.equal(blockBaseChancePercent(), 0);
  assert.equal(blockMaxChancePercent(), 75);
  const noMods = { blockRateMod: 0, blockRateFlat: 0, blockRatePercent: 0 };
  // (attacker, defender): the defender's Parry is what blocks; the
  // attacker's ParryPenetration subtracts from it.
  assert.equal(blockChancePercent({ parryPenetration: 0 }, { parry: 0 }, noMods), 0);
  assert.equal(blockChancePercent({ parryPenetration: 0 }, { parry: 150 }, noMods), 1);
  assert.equal(blockChancePercent({ parryPenetration: 0 }, { parry: 1500 }, noMods), 10);
  // ParryPenetration subtracts from the defender's Parry first.
  assert.equal(blockChancePercent({ parryPenetration: 750 }, { parry: 1500 }, noMods), 5);
  // The cap: 11,250 Parry = 75%, and more Parry never exceeds it.
  assert.equal(blockChancePercent({ parryPenetration: 0 }, { parry: 11250 }, noMods), 75);
  assert.equal(blockChancePercent({ parryPenetration: 0 }, { parry: 100000 }, noMods), 75);
  assert.equal(blockDamageMultiplier(), 0.5);
});

test('mitigation: factor = Attack / (Attack + Defense); a hit always deals at least 1', () => {
  // Equal attack and defence: half the damage gets through.
  assert.equal(damageMitigationFactor(1000, 1000), 0.5);
  // Attack 3,000 vs defence 1,000: 3,000/4,000 = 0.75.
  assert.equal(damageMitigationFactor(3000, 1000), 0.75);
  // No defence: everything gets through; no attack: nothing does.
  assert.equal(damageMitigationFactor(1000, 0), 1);
  assert.equal(damageMitigationFactor(0, 1000), 0);
  // The floored application: 1,000 damage at 0.5 = 500; a 1-damage hit
  // at any mitigation still deals 1.
  assert.equal(applyDamageMitigation(1000, 1000, 1000), 500);
  assert.equal(applyDamageMitigation(1, 1, 100000), 1);
  assert.equal(applyDamageMitigation(0, 1000, 1000), 0);
});

test('resistance: ReduceResi lowers it; negative resistance amplifies; ice is water', () => {
  // Element codes (official: fire 12, water 13, electric 14, wind 15,
  // dark 16, light 17).
  assert.deepEqual(ELEMENT_CODES, {
    fire: 12, water: 13, electric: 14, wind: 15, dark: 16, light: 17,
  });
  // ReduceResi 4,445 removes ~97.8% of the resistance (v/(v+100)).
  assert.ok(Math.abs(reduceResiFraction(4445) - 4445 / 4545) < 1e-9);
  // Resistance 1,050 removes ~91.3% of the damage.
  assert.ok(Math.abs(resistanceReductionFraction(1050) - 1050 / 1150) < 1e-9);
  // Gelo is water (audit §3): ice, frost and glacier all map to 13.
  assert.equal(elementFromName('Ice Blast'), 13);
  assert.equal(elementFromName('Frost Nova'), 13);
  assert.equal(elementFromName('Glacier Strike'), 13);
  assert.equal(elementFromName('Water Arrow'), 13);
  assert.equal(elementFromName('Fireball'), 12);
  assert.equal(elementFromName('Plain Strike'), 0);
  // Negative resistance amplifies: fire resistance -1,000 adds ~91%
  // damage to a fire hit (the signed resistance path).
  const amplified = applyElementalResistance(
    1000,
    { reduceResi: 0 },
    { fireResi: -1000 },
    ELEMENT_CODES.fire,
  );
  assert.ok(amplified.damage > 1900 && amplified.damage < 1920);
  assert.ok(amplified.resistPercent < 0);
});

test('damage order (audit §3): base -> crit -> defense -> block -> resistance -> cap', () => {
  // The same hit, run through the five unit-testable steps in the
  // audit's order, with the exact numbers at each step. The steps are
  // pure multipliers except the cap, which applies LAST (after
  // resistance): a resisted hit is capped on its resisted amount.
  const baseDamage = 1000;
  // 1. Crit x1.5: 1000 -> 1500.
  const afterCrit = Math.floor(baseDamage * critBaseMultiplier());
  assert.equal(afterCrit, 1500);
  // 2. Defense: attack 3,000 vs defence 1,000 -> x0.75: 1500 -> 1125.
  const afterMitigation = applyDamageMitigation(afterCrit, 3000, 1000);
  assert.equal(afterMitigation, 1125);
  // 3. Block x0.5: 1125 -> 562 (floored).
  const afterBlock = Math.max(1, Math.floor(afterMitigation * blockDamageMultiplier()));
  assert.equal(afterBlock, 562);
  // 4. Resistance: water resistance 1,050 removes 1050/1150 of the hit:
  //    floor(562 * 1050/1150) = 513 resisted, 49 left.
  const resisted = applyElementalResistance(
    afterBlock,
    { reduceResi: 0 },
    { waterResi: 1050 },
    ELEMENT_CODES.water,
  );
  assert.equal(resisted.resisted, 513);
  assert.equal(resisted.damage, 49);
  // 5. Cap (1/5 of this target's max HP): a 10,000-HP target caps at
  //    2,000 — the 49 passes. A 100-HP target caps at 20 — the cap
  //    bites the RESISTED amount (49 -> 20), not the pre-resistance one.
  assert.equal(Math.min(resisted.damage, Math.max(1, Math.floor(10000 / 5))), 49);
  assert.equal(Math.min(resisted.damage, Math.max(1, Math.floor(100 / 5))), 20);
  // The central core agrees: a crit that is also blocked combines both
  // multipliers (1.5 x 0.5 = 0.75) on the same hit. randomFn () => 0
  // makes both rolls land (chance 75% crit, 10% block).
  const mechanics = resolveAttackMechanics(
    { forceHit: 100000, parry: 0, parryPenetration: 0 },
    { criticalResistance: 0, tenacity: 0, parry: 1500, parryPenetration: 0 },
    {
      randomFn: () => 0,
      modifiers: { critRateMod: 0, critRateFlat: 0, critDamageMod: 0, blockRateMod: 0, blockRateFlat: 0, blockRatePercent: 0 },
    },
  );
  assert.equal(mechanics.isCrit, true);
  assert.equal(mechanics.isParry, true);
  assert.equal(mechanics.damageMultiplier, 1.5 * 0.5);
});
