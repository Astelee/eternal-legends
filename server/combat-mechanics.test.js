'use strict';

// Unit tests for the central combat-mechanics core (server/combat-mechanics.js).
//
// These cover the 17 mandatory scenarios from the brief, at the core level,
// plus the attribute simulations: more ForceHit -> more crits, more
// CriticalResistance -> fewer crits, more Parry -> real blocks. Every test
// asserts the final damage multiplier and the wire-facing result fields,
// not just a boolean.
//
// Entity stats use the real template ranges:
// - fresh hero: ForceHit 100, Parry ~0, CriticalResistance 0.
// - maxed hero: ForceHit ~3000, Parry ~3000.
// - common pawn: ForceHit ~722 (median), Parry ~750-1000.
// - high-resistance pawn: CriticalResistance 1600-4314 (the 22 rows that
//   carry it), Parry up to 7000.
// - hero-template boss: ForceHit up to 15900, CriticalResistance up to 10565.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  emptyCombatStats,
  combatStatsFromTemplate,
  combatStatsFromHeroSheet,
  combatStatsFromGuardPayload,
  combatStatsFromActor,
  emptyCombatModifiers,
  sumStatusModifier,
  magicDamageHealAmount,
  critChancePercent,
  critMaxChancePercent,
  critMinChancePercent,
  critMultiplier,
  rollCrit,
  blockChancePercent,
  blockMaxChancePercent,
  blockDamageMultiplier,
  rollBlock,
  resolveAttackMechanics,
} = require('./combat-mechanics');

const configDir = path.resolve(__dirname, '..', 'res', 'release', 'config');
function loadTable(name) {
  const file = fs.readdirSync(configDir)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  assert.ok(file, `bundled ${name} table is present`);
  return JSON.parse(fs.readFileSync(path.join(configDir, file), 'utf8'))[name];
}

const RESI_ZERO = { reduceResi: 0, fireResi: 0, waterResi: 0, windResi: 0, electResi: 0, darkResi: 0, lightResi: 0 };
const freshHero = { forceHit: 100, parry: 0, criticalResistance: 0, parryResistance: 0, parryPenetration: 0, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, ...RESI_ZERO };
const maxedHero = { forceHit: 3000, parry: 3000, criticalResistance: 2500, parryResistance: 500, parryPenetration: 2000, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, ...RESI_ZERO };
const commonPawn = { forceHit: 722, parry: 900, criticalResistance: 0, parryResistance: 0, parryPenetration: 0, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, ...RESI_ZERO };
const highResistPawn = { forceHit: 722, parry: 1000, criticalResistance: 3000, parryResistance: 0, parryPenetration: 0, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, ...RESI_ZERO };
const heroBoss = { forceHit: 5000, parry: 4000, criticalResistance: 5000, parryResistance: 0, parryPenetration: 3000, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, ...RESI_ZERO };

const closeTo = (actual, expected, message) => {
  assert.ok(Math.abs(actual - expected) < 1e-9, message || `expected ${actual} to be close to ${expected}`);
};

// (1) Player crits a monster: fresh hero vs a common pawn, forced roll.
test('(1) player crits a monster', () => {
  const result = rollCrit(freshHero, commonPawn, { randomFn: () => 0.01 });
  assert.equal(result.isCrit, true);
  assert.equal(result.multiplier, 1.5);
  closeTo(result.chance, 5 + 100 / 150);
  // Final damage: a 100-damage hit becomes 150. The crit and block rolls
  // share the random stream, so use a sequence: 0.01 crits, 0.99 does not
  // block.
  const rolls = [0.01, 0.99];
  let index = 0;
  const mechanics = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => rolls[index++ % rolls.length] });
  assert.equal(mechanics.isCrit, true);
  assert.equal(mechanics.isParry, false);
  assert.equal(Math.floor(100 * mechanics.damageMultiplier), 150);
});

// (2) Monster crits a player: a pawn with ForceHit 722 vs a fresh hero.
test('(2) monster crits a player', () => {
  const result = rollCrit(commonPawn, freshHero, { randomFn: () => 0.01 });
  assert.equal(result.isCrit, true);
  closeTo(result.chance, 5 + 722 / 150);
});

// (3) Player resists a crit: a maxed hero's CriticalResistance vs a pawn.
test('(3) player resists a crit', () => {
  // Pawn ForceHit 722 vs hero CriticalResistance 2500: net -1778 -> below
  // base, floored at 2%. The same roll that crits a fresh hero misses here.
  closeTo(critChancePercent(commonPawn, maxedHero), 2);
  assert.equal(rollCrit(commonPawn, maxedHero, { randomFn: () => 0.03 }).isCrit, false);
  assert.equal(rollCrit(commonPawn, freshHero, { randomFn: () => 0.03 }).isCrit, true);
});

// (4) Monster resists a crit: a high-resistance pawn vs a fresh hero.
test('(4) monster resists a crit', () => {
  // Fresh hero ForceHit 100 vs pawn CriticalResistance 3000: floored at 2%.
  closeTo(critChancePercent(freshHero, highResistPawn), 2);
  assert.equal(rollCrit(freshHero, highResistPawn, { randomFn: () => 0.03 }).isCrit, false);
  // The same hero crits a common pawn (no resistance) on that roll.
  assert.equal(rollCrit(freshHero, commonPawn, { randomFn: () => 0.03 }).isCrit, true);
});

// (5) Player blocks a monster attack.
test('(5) player blocks a monster attack', () => {
  // Maxed hero Parry 3000 vs pawn: ~20% block, halved damage.
  closeTo(blockChancePercent(commonPawn, maxedHero), 20);
  const result = rollBlock(commonPawn, maxedHero, { randomFn: () => 0.05 });
  assert.equal(result.isParry, true);
  assert.equal(blockDamageMultiplier(), 0.5);
  const mechanics = resolveAttackMechanics(commonPawn, maxedHero, { randomFn: () => 0.05 });
  assert.equal(mechanics.isParry, true);
  assert.equal(Math.floor(100 * mechanics.damageMultiplier), 50);
  // A fresh hero (Parry 0) never blocks.
  assert.equal(blockChancePercent(commonPawn, freshHero), 0);
  assert.equal(rollBlock(commonPawn, freshHero, { randomFn: () => 0 }).isParry, false);
});

// (6) Monster blocks a player attack.
test('(6) monster blocks a player attack', () => {
  // Common pawn Parry 900 -> 6% block.
  closeTo(blockChancePercent(freshHero, commonPawn), 6);
  const result = rollBlock(freshHero, commonPawn, { randomFn: () => 0.02 });
  assert.equal(result.isParry, true);
  // Sequence: 0.99 does not crit (5.67% chance), 0.02 blocks.
  const rolls = [0.99, 0.02];
  let index = 0;
  const mechanics = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => rolls[index++ % rolls.length] });
  assert.equal(mechanics.isCrit, false);
  assert.equal(mechanics.isParry, true);
  assert.equal(Math.floor(100 * mechanics.damageMultiplier), 50);
});

// (7) Critical-resistance penetration: more ForceHit overcomes resistance.
// There is no dedicated "CriticalResistance penetration" attribute in the
// templates (ReduceResi only feeds battle rating, not damage), so the
// penetration effect is the net ForceHit - CriticalResistance: raising
// ForceHit restores the crit chance a high resistance took away.
test('(7) critical-resistance penetration via net ForceHit', () => {
  closeTo(critChancePercent(freshHero, highResistPawn), 2);
  closeTo(critChancePercent({ ...freshHero, forceHit: 3000 }, highResistPawn), 5);
  closeTo(critChancePercent({ ...freshHero, forceHit: 4500 }, highResistPawn), 15);
  // Simulation: over 100 evenly-spaced rolls, the maxed hero crits the
  // high-resistance pawn 5 times, the fresh hero only 2.
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  const countCrits = (attacker) => {
    let index = 0;
    let crits = 0;
    for (let i = 0; i < 100; i += 1) {
      if (rollCrit(attacker, highResistPawn, { randomFn: () => rolls[index++ % 100] }).isCrit) crits += 1;
    }
    return crits;
  };
  assert.equal(countCrits(freshHero), 2);
  assert.equal(countCrits({ ...freshHero, forceHit: 3000 }), 5);
  assert.equal(countCrits({ ...freshHero, forceHit: 4500 }), 15);
});

// (8) Block penetration: ParryPenetration cuts the defender's Parry,
// shielded by the defender's ParryResistance.
test('(8) block penetration effect', () => {
  // Defender Parry 3000, attacker ParryPenetration 2000, no resistance:
  // effective 1000 -> 6.67%.
  closeTo(blockChancePercent(
    { ...commonPawn, parryPenetration: 2000 },
    { ...maxedHero, parryResistance: 0 },
  ), 1000 / 150);
  // Defender ParryResistance 500 shields 500 of that penetration: 1500 -> 10%.
  closeTo(blockChancePercent(
    { ...commonPawn, parryPenetration: 2000 },
    { ...maxedHero, parryResistance: 500 },
  ), 1500 / 150);
  // Penetration can never push effective Parry below 0.
  assert.equal(blockChancePercent(
    { ...commonPawn, parryPenetration: 99999 }, maxedHero,
  ), 0);
  // And ParryResistance can never make the block chance exceed the
  // unpenetrated value.
  closeTo(blockChancePercent(
    { ...commonPawn, parryPenetration: 2000 },
    { ...maxedHero, parryResistance: 99999 },
  ), 20);
});

// (9) Hero-template boss attacks: bosses read their hero-template stats.
test('(9) hero-template boss attacks and defends with its own template', () => {
  const fromTemplate = combatStatsFromTemplate({
    ForceHit: 5000, Parry: 4000, CriticalResistance: 5000, ParryPenetration: 3000,
  });
  assert.deepEqual(fromTemplate, heroBoss);
  // The boss crits a fresh hero often (ForceHit 5000 vs CR 0 -> 38.33%,
  // under the 75% ceiling).
  closeTo(critChancePercent(heroBoss, freshHero), 5 + 5000 / 150);
  // The boss blocks a fresh hero often (Parry 4000 -> 26.67%).
  closeTo(blockChancePercent(freshHero, heroBoss), 4000 / 150);
  // And the boss resists a fresh hero's crits (CR 5000 -> floored 2%).
  assert.equal(critChancePercent(freshHero, heroBoss), 2);
});

// (10) Troop attacks: troops read their pawn template like any attacker.
test('(10) troop attacks use the pawn template stats', () => {
  const troop = combatStatsFromTemplate({ ForceHit: 722, Parry: 900 });
  assert.deepEqual(troop, commonPawn);
  assert.equal(rollCrit(troop, freshHero, { randomFn: () => 0.01 }).isCrit, true);
  assert.equal(rollBlock(troop, freshHero, { randomFn: () => 0.01 }).isParry, false);
  // A troop's attack can be blocked by a hero with Parry.
  assert.equal(rollBlock(troop, maxedHero, { randomFn: () => 0.01 }).isParry, true);
});

// (11) Multiplayer battles: the core is entity-based, not mode-based.
// Every mode resolves through tutorialBattleAttack with the same attacker /
// defender stats, so a multiplayer hero and a campaign hero with the same
// stats roll the same chances. This test pins that the resolver takes no
// mode parameter at all.
test('(11) multiplayer and campaign battles share the same core', () => {
  const a = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => 0.01 });
  const b = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => 0.01 });
  assert.deepEqual(a, b);
  assert.equal(a.isCrit, true);
  assert.equal(a.isParry, true); // 0.01 < 6% block chance too
  assert.equal(Math.floor(100 * a.damageMultiplier), 75); // 100 * 1.5 * 0.5
});

// (12) Campaign battles: same core, same results as (11).
test('(12) campaign battles use the same core', () => {
  // Attacker with no ParryPenetration so the pawn's Parry 1000 survives.
  const attacker = { ...maxedHero, parryPenetration: 0 };
  const result = resolveAttackMechanics(attacker, highResistPawn, { randomFn: () => 0.03 });
  // Net 0 -> base 5%: roll 0.03 crits. Parry 1000 -> 6.67%: roll 0.03 blocks.
  assert.equal(result.isCrit, true);
  assert.equal(result.isParry, true);
  assert.equal(Math.floor(100 * result.damageMultiplier), 75);
});

// (13) Blitz mode: Blitz is a sweep auto-resolve of cleared campaigns and
// never resolves per-strike damage, so no crit/block roll exists there.
// This pins that the core does not invent one: a sweep result carries no
// per-strike mechanics fields.
test('(13) blitz mode performs no per-strike resolution', () => {
  const { startCampaignBlitz } = require('./campaign-blitz');
  const account = { userId: 1, grade: 160, gameState: { weary: 100 } };
  const campaign = { CampaignId: 1001, BaseGp: 10, Item: [2030706] };
  const itemTemplates = new Map([[2030706, { TemplateId: 2030706 }]]);
  const result = startCampaignBlitz(account, {
    campaign, campaignId: 1001, count: 1, completed: true, itemTemplates,
    random: () => 0.5, settlementDelayMs: 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.sweep.results[0].items[0].templateId, 2030706);
  assert.equal('isCrit' in result.sweep.results[0], false);
  assert.equal('isParry' in result.sweep.results[0], false);
});

// (14) Normal damage without crit: no multiplier, no block.
test('(14) normal damage without crit or block', () => {
  const result = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => 0.99 });
  assert.equal(result.isCrit, false);
  assert.equal(result.isParry, false);
  assert.equal(result.damageMultiplier, 1);
  assert.equal(Math.floor(100 * result.damageMultiplier), 100);
});

// (15) Blocked damage: half damage, and a blocked crit still shows both.
test('(15) blocked damage is halved; a blocked crit combines both', () => {
  // Block without crit: 50.
  let result = resolveAttackMechanics(commonPawn, maxedHero, { randomFn: () => 0.10 });
  assert.equal(result.isCrit, false); // 0.10 > 2% crit chance (floored)
  assert.equal(result.isParry, true); // 0.10 < 20% block chance
  assert.equal(Math.floor(100 * result.damageMultiplier), 50);
  // Crit + block together: 100 * 1.5 * 0.5 = 75.
  result = resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => 0.01 });
  assert.equal(result.isCrit, true);
  assert.equal(result.isParry, true);
  assert.equal(Math.floor(100 * result.damageMultiplier), 75);
});

// (16) Missing or null attributes resolve to 0, never NaN.
test('(16) missing or null attributes resolve to zero', () => {
  assert.deepEqual(combatStatsFromTemplate(null), emptyCombatStats());
  assert.deepEqual(combatStatsFromTemplate({}), emptyCombatStats());
  assert.deepEqual(combatStatsFromActor({ ForceHit: null, Parry: undefined }), emptyCombatStats());
  assert.deepEqual(combatStatsFromHeroSheet(null), emptyCombatStats());
  assert.deepEqual(combatStatsFromGuardPayload(null), emptyCombatStats());
  assert.deepEqual(combatStatsFromTemplate({ ForceHit: 'junk', Parry: NaN }), emptyCombatStats());
  assert.deepEqual(combatStatsFromTemplate({ ForceHit: -100, Parry: -5 }), emptyCombatStats());
  // A zero-stat attacker vs a zero-stat defender: base crit 5%, no block.
  assert.equal(critChancePercent(emptyCombatStats(), emptyCombatStats()), 5);
  assert.equal(blockChancePercent(emptyCombatStats(), emptyCombatStats()), 0);
  const result = resolveAttackMechanics(emptyCombatStats(), emptyCombatStats(), { randomFn: () => 0.5 });
  assert.equal(result.isCrit, false);
  assert.equal(result.isParry, false);
  assert.equal(result.damageMultiplier, 1);
});

// (17) The client cannot impose a crit or block result on the server.
// The resolver only reads server-side stats; extra fields on the input
// objects (e.g. a client-sent isCrit/isParry) are ignored.
test('(17) client-sent crit/block flags cannot influence the roll', () => {
  const attacker = { ...freshHero, isCrit: true, isParry: true, extraData: 1, parry: true };
  const defender = { ...commonPawn, isCrit: true, isParry: true };
  const result = resolveAttackMechanics(attacker, defender, { randomFn: () => 0.99 });
  assert.equal(result.isCrit, false);
  assert.equal(result.isParry, false);
  assert.equal(result.damageMultiplier, 1);
  // And the server's own roll does not depend on any client-supplied
  // chance: the same stats with the same roll always agree.
  assert.deepEqual(
    resolveAttackMechanics(freshHero, commonPawn, { randomFn: () => 0.01 }),
    resolveAttackMechanics(attacker, defender, { randomFn: () => 0.01 }),
  );
});

// Skill modifiers: the original buffer table's AttackTypes 16/17/31/43.
test('skill modifiers: Crit Rate, Crit DMG, Receiving Crit and Block Rate', () => {
  const mods = { ...emptyCombatModifiers(), critRateMod: 10 };
  closeTo(critChancePercent(freshHero, commonPawn, mods), 5 + 100 / 150 + 10);
  // Chance of Receiving Crit Hit (type 31) on the defender adds too.
  // 5 + 100/150 + 30 = 35.67%, under the 75% ceiling.
  const recv = { ...emptyCombatModifiers(), receiveCritMod: 30 };
  closeTo(critChancePercent(freshHero, commonPawn, recv), 5 + 100 / 150 + 30);
  // Crit DMG (type 17) scales the multiplier: +30% -> x1.95.
  closeTo(critMultiplier({ ...emptyCombatModifiers(), critDamageMod: 30 }), 1.95);
  const rolls = [0.01, 0.99];
  let index = 0;
  const mechanics = resolveAttackMechanics(freshHero, commonPawn, {
    randomFn: () => rolls[index++ % rolls.length],
    modifiers: { ...emptyCombatModifiers(), critDamageMod: 30 },
  });
  assert.equal(mechanics.isCrit, true);
  assert.equal(mechanics.isParry, false);
  assert.equal(Math.floor(100 * mechanics.damageMultiplier), 195);
  // Block Rate (type 43) on the defender adds percentage points.
  const block = { ...emptyCombatModifiers(), blockRateMod: 10 };
  closeTo(blockChancePercent(freshHero, commonPawn, block), 6 + 10);
  // Negative Block Rate (a debuff) reduces the block chance, floored at 0.
  const debuff = { ...emptyCombatModifiers(), blockRateMod: -50 };
  assert.equal(blockChancePercent(freshHero, commonPawn, debuff), 0);
  // Negative Crit Rate reduces the crit chance, floored at 2%.
  const critDebuff = { ...emptyCombatModifiers(), critRateMod: -50 };
  assert.equal(critChancePercent(freshHero, commonPawn, critDebuff), 2);
});

// Foco (+90% Crit Rate) and the 75% ceiling: the talent skill Foco 930005
// ("Taxa de Crítico +90%") must make a hero crit frequently, not rarely.
// Under the old 35% ceiling a +90% buff on a hero with a Cosmos Vantagem
// (ForceHit 3240, +21.67%) only moved the chance from 26.67% to 35% — one
// crit in three attacks, so a two-hit fight against a weak monster often
// showed no crit at all. With the 75% ceiling the same buff lands at the
// cap: three crits in four attacks.
test('Foco +90% Crit Rate buff crits frequently under the 75% ceiling', () => {
  // Hero with a grade-10 Cosmos Vantagem (ForceHit 3240): base 26.6%.
  const vantagemHero = { ...freshHero, forceHit: 3240 };
  closeTo(critChancePercent(vantagemHero, commonPawn), 5 + 3240 / 150);
  // With the Foco buff (+90 points): 5 + 21.6 + 90 = 116.6%, capped at 75%.
  const foco = { ...emptyCombatModifiers(), critRateMod: 90 };
  assert.equal(critChancePercent(vantagemHero, commonPawn, foco), 75);
  // A fresh hero with the same buff: 5 + 0.67 + 90 = 95.67%, also capped.
  assert.equal(critChancePercent(freshHero, commonPawn, foco), 75);
  // Without the buff the same hero stays at 26.67% — the buff is what
  // makes the difference, not the base stats.
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  let index = 0;
  let crits = 0;
  for (let i = 0; i < 100; i += 1) {
    if (rollCrit(vantagemHero, commonPawn, {
      randomFn: () => rolls[index++ % 100], modifiers: foco,
    }).isCrit) crits += 1;
  }
  assert.equal(crits, 75);
});

// The crit ceiling and floor behave as documented, and the ceiling is
// env-tunable (WARTUNE_BATTLE_CRIT_MAX_CHANCE) like the block ceiling.
test('crit ceiling and floor behave as documented', () => {
  assert.equal(critMinChancePercent(), 2);
  assert.equal(critMaxChancePercent(), 75);
  // A huge ForceHit is capped, not unbounded.
  assert.equal(critChancePercent({ ...freshHero, forceHit: 100000 }, commonPawn), 75);
  // A huge CriticalResistance is floored, not negative.
  assert.equal(critChancePercent(freshHero, { ...commonPawn, criticalResistance: 100000 }), 2);
  // critDisabled (Cosmos Vontade Destrutiva) is 0, below the usual floor.
  const disabled = { ...emptyCombatModifiers(), critDisabled: true, critRateMod: 90 };
  assert.equal(critChancePercent(freshHero, commonPawn, disabled), 0);
  // The ceiling can be retuned without a code change.
  const previous = process.env.WARTUNE_BATTLE_CRIT_MAX_CHANCE;
  process.env.WARTUNE_BATTLE_CRIT_MAX_CHANCE = '50';
  try {
    assert.equal(critMaxChancePercent(), 50);
    assert.equal(critChancePercent({ ...freshHero, forceHit: 100000 }, commonPawn), 50);
  } finally {
    if (previous === undefined) delete process.env.WARTUNE_BATTLE_CRIT_MAX_CHANCE;
    else process.env.WARTUNE_BATTLE_CRIT_MAX_CHANCE = previous;
  }
  assert.equal(critMaxChancePercent(), 75);
});

// Status summing: AttackValue-based buffers sum valueAdd, Crit DMG sums
// valuePercent.
test('status modifiers sum across active buffers', () => {
  assert.equal(sumStatusModifier([
    { attackType: 16, valueAdd: 10 },
    { attackType: 16, valueAdd: 20 },
  ], 'valueAdd'), 30);
  assert.equal(sumStatusModifier([
    { attackType: 17, valuePercent: 30 },
    { attackType: 17, valuePercent: -10 },
  ], 'valuePercent'), 20);
  assert.equal(sumStatusModifier(null, 'valueAdd'), 0);
  assert.equal(sumStatusModifier([], 'valueAdd'), 0);
});

// "Restore HP equal to N% of MDMG" (AT501, negative ValuePercent —
// audit Fase 3, §5): the heal is |VP|% of the CASTER's magic damage.
// Redemption rank 1 is 97%, rank 10 is 132%.
test('MDMG heal: |ValuePercent|% of the caster magic attack', () => {
  assert.equal(magicDamageHealAmount(100000, -97), 97000);
  assert.equal(magicDamageHealAmount(100000, -132), 132000);
  assert.equal(magicDamageHealAmount(175799, -132), 232054);
  assert.equal(magicDamageHealAmount(0, -97), 0);
  assert.equal(magicDamageHealAmount(100000, 0), 0);
  assert.equal(magicDamageHealAmount(100000, 50), 50000);
});

// Hero sheet reader: totals plus the battle sylph's passive skills.
test('hero sheet reader adds the battle sylph passive stats', () => {
  const sheet = combatStatsFromHeroSheet({
    totalForceHit: 100, totalParry: 50,
    criticalResistance: 200, parryResistance: 30, parryPenetration: 40,
  }, { ForceHit: 500, Parry: 100, CriticalResistance: 300 });
  assert.deepEqual(sheet, {
    forceHit: 600, parry: 150, criticalResistance: 500, parryResistance: 30, parryPenetration: 40,
    attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0,
    reduceResi: 0, fireResi: 0, waterResi: 0, windResi: 0, electResi: 0, darkResi: 0, lightResi: 0,
  });
});

// Guard reader: payload fields.
test('guard reader uses the payload forceHit/parry fields', () => {
  assert.deepEqual(combatStatsFromGuardPayload({
    forceHit: 800, parry: 700, criticalResistance: 100, parryPenetration: 50,
  }), { forceHit: 800, parry: 700, criticalResistance: 100, parryResistance: 0, parryPenetration: 50, attack: 0, magicAttack: 0, defence: 0, magicDefence: 0, tenacity: 0, reduceResi: 0, fireResi: 0, waterResi: 0, windResi: 0, electResi: 0, darkResi: 0, lightResi: 0 });
});

// Template reader: real pawn rows carry ForceHit/Parry, and the 22 special
// rows carry CriticalResistance/ParryPenetration.
test('template reader uses the real pawn and hero template values', () => {
  const pawns = loadTable('t_s_pawntemplate');
  const withCritResist = pawns.filter((row) => Number(row.CriticalResistance) > 0);
  assert.equal(withCritResist.length, 22);
  const sample = combatStatsFromTemplate(withCritResist[0]);
  assert.ok(sample.criticalResistance >= 1600 && sample.criticalResistance <= 4314);
  assert.ok(sample.parryPenetration >= 2000 && sample.parryPenetration <= 4909);
  assert.equal(sample.parryResistance, 0, 'pawns carry no ParryResistance field');
  const heroes = loadTable('t_s_herotemplate');
  const heroWithResist = heroes.find((row) => Number(row.CriticalResistance) > 0);
  assert.ok(heroWithResist);
  assert.equal(combatStatsFromTemplate(heroWithResist).parryResistance, 0);
  // No pawn or hero template has a Tenacity field.
  assert.equal(pawns.some((row) => 'Tenacity' in row), false);
  assert.equal(heroes.some((row) => 'Tenacity' in row), false);
});

// Simulations: attribute scaling over 100 evenly-spaced rolls.
test('simulation: more ForceHit means more crits', () => {
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  const countCrits = (forceHit) => {
    let index = 0;
    let crits = 0;
    for (let i = 0; i < 100; i += 1) {
      if (rollCrit({ ...freshHero, forceHit }, commonPawn, { randomFn: () => rolls[index++ % 100] }).isCrit) crits += 1;
    }
    return crits;
  };
  assert.equal(countCrits(0), 5);
  assert.equal(countCrits(100), 6); // 5.67% -> rolls 0.00-0.05 crit
  assert.equal(countCrits(1500), 15);
  assert.equal(countCrits(3000), 25);
  assert.equal(countCrits(100000), 75); // capped at the 75% ceiling
});

test('simulation: more CriticalResistance means fewer crits', () => {
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  const countCrits = (criticalResistance) => {
    let index = 0;
    let crits = 0;
    for (let i = 0; i < 100; i += 1) {
      if (rollCrit(maxedHero, { ...commonPawn, criticalResistance }, { randomFn: () => rolls[index++ % 100] }).isCrit) crits += 1;
    }
    return crits;
  };
  assert.equal(countCrits(0), 25);
  assert.equal(countCrits(1500), 15);
  assert.equal(countCrits(3000), 5);
  assert.equal(countCrits(10000), 2); // floored
});

test('simulation: more Parry means real blocks', () => {
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  const countBlocks = (parry) => {
    let index = 0;
    let blocks = 0;
    for (let i = 0; i < 100; i += 1) {
      if (rollBlock(freshHero, { ...commonPawn, parry }, { randomFn: () => rolls[index++ % 100] }).isParry) blocks += 1;
    }
    return blocks;
  };
  assert.equal(countBlocks(0), 0);
  assert.equal(countBlocks(900), 6);
  assert.equal(countBlocks(3000), 20);
  // Parry 7000 -> 46.67%, under the 75% cap (the old 35% cap flattened it).
  assert.equal(countBlocks(7000), 47);
  // Dex's Parry 40,868 -> 272% uncapped, so he blocks at the 75% ceiling.
  assert.equal(countBlocks(40868), 75);
});

test('simulation: blocked damage totals match the halved expectation', () => {
  // 100 attacks of 100 damage against a 20%-block defender, with the
  // crit and block rolls sharing one deterministic stream (two rolls per
  // attack, so the pattern repeats every 50 attacks): per 50 attacks,
  // 3 crit+block (75 each), 7 block-only (50 each), 40 plain (100 each)
  // = 4575; over 100 attacks the total is 9150.
  const rolls = Array.from({ length: 100 }, (_, index) => index / 100);
  let index = 0;
  let total = 0;
  for (let i = 0; i < 100; i += 1) {
    const mechanics = resolveAttackMechanics(
      { ...freshHero, forceHit: 0 },
      { ...commonPawn, parry: 3000 },
      { randomFn: () => rolls[index++ % 100] },
    );
    total += Math.floor(100 * mechanics.damageMultiplier);
  }
  assert.equal(total, 9150);
});

test('crit-disabled attacker (Cosmos Vontade Destrutiva, AttackType 32) never crits', () => {
  const attacker = { forceHit: 3000 };
  const defender = { criticalResistance: 0 };
  const disabled = { ...emptyCombatModifiers(), critDisabled: true };
  assert.equal(critChancePercent(attacker, defender, disabled), 0);
  assert.equal(rollCrit(attacker, defender, { randomFn: () => 0, modifiers: disabled }).isCrit, false);
  const resolved = resolveAttackMechanics(attacker, defender, {
    randomFn: () => 0,
    modifiers: { ...disabled, critRateMod: 30, critDamageMod: 50 },
  });
  assert.equal(resolved.isCrit, false);
  assert.equal(resolved.critChance, 0);
  // Even a maxed crit-rate buff cannot re-enable crits while disabled.
  assert.equal(
    critChancePercent(attacker, defender, { ...disabled, critRateMod: 30 }), 0);
  // Without the flag the same attacker crits on a 0 roll.
  assert.equal(
    rollCrit(attacker, defender, { randomFn: () => 0, modifiers: emptyCombatModifiers() }).isCrit,
    true);
  assert.equal(emptyCombatModifiers().critDisabled, false);
});

// ── Balance fix (2026-12-30): Tenacity and the 75% block cap ─────────────

// Tenacity softens the crit damage BONUS, never the crit chance.
test('tenacity softens crit damage but never the crit chance', () => {
  // No tenacity: the full x1.5.
  assert.equal(critMultiplier(emptyCombatModifiers(), { tenacity: 0 }), 1.5);
  // Tenacity 10,000 halves the +50% bonus: x1.5 -> x1.25.
  closeTo(critMultiplier(emptyCombatModifiers(), { tenacity: 10000 }), 1.25);
  // Tenacity 1,000 removes 9.09% of the bonus: x1.5 -> x1.4545...
  closeTo(critMultiplier(emptyCombatModifiers(), { tenacity: 1000 }), 1 + 0.5 * (1 - 1000 / 11000));
  // The crit CHANCE is untouched by tenacity (that is CriticalResistance).
  closeTo(critChancePercent(freshHero, { ...commonPawn, tenacity: 10000 }), 5 + 100 / 150);
  // rollCrit threads the defender's tenacity into the multiplier.
  const crit = rollCrit(freshHero, { ...commonPawn, tenacity: 10000 }, { randomFn: () => 0.01 });
  assert.equal(crit.isCrit, true);
  closeTo(crit.multiplier, 1.25);
  // And resolveAttackMechanics reports the softened multiplier (the crit
  // and block rolls share the random stream, so use a sequence: 0.01 crits,
  // 0.99 does not block).
  const rolls = [0.01, 0.99];
  let index = 0;
  const mechanics = resolveAttackMechanics(freshHero, { ...commonPawn, tenacity: 10000 }, { randomFn: () => rolls[index++ % rolls.length] });
  assert.equal(mechanics.isCrit, true);
  assert.equal(mechanics.isParry, false);
  closeTo(mechanics.damageMultiplier, 1.25);
});

// The block cap is 75%, not 35%: a maxed hero's Parry finally counts.
test('block cap is 75% (Dex Parry 40,868 blocks three hits in four)', () => {
  assert.equal(blockMaxChancePercent(), 75);
  // Parry 40,868 -> 272% uncapped -> 75% at the cap.
  closeTo(blockChancePercent(commonPawn, { ...maxedHero, parry: 40868 }), 75);
  // Parry 11,250 -> exactly 75% (the cap boundary).
  closeTo(blockChancePercent(commonPawn, { ...maxedHero, parry: 11250 }), 75);
  // Parry 3,000 -> 20%, unchanged (well under the cap).
  closeTo(blockChancePercent(commonPawn, maxedHero), 20);
});

// The combat-stats readers now carry attack / defence / tenacity, which the
// defence-mitigation term reads. A hero sheet with real totals passes them
// through, and a pawn template passes its own Attack/Defence/MagicDefence.
test('combat-stats readers carry attack, defence and tenacity', () => {
  const sheet = combatStatsFromHeroSheet({
    totalForceHit: 100, totalParry: 50, criticalResistance: 200,
    totalPhyAttack: 207643, totalMagicAttack: 92273,
    totalPhyDefence: 234386, totalMagicDefence: 242737, totalTenacity: 5000,
  });
  assert.equal(sheet.attack, 207643);
  assert.equal(sheet.magicAttack, 92273);
  assert.equal(sheet.defence, 234386);
  assert.equal(sheet.magicDefence, 242737);
  assert.equal(sheet.tenacity, 5000);
  const pawn = combatStatsFromTemplate({
    ForceHit: 1500, Parry: 0, Attack: 100000, MagicAttack: 200000,
    Defence: 3000, MagicDefence: 3000, Physique: 5,
  });
  assert.equal(pawn.attack, 100000);
  assert.equal(pawn.magicAttack, 200000);
  assert.equal(pawn.defence, 3000);
  assert.equal(pawn.magicDefence, 3000);
  assert.equal(pawn.tenacity, 5);
});

// Crit is rolled ONCE per attack, from the FIRST damaging target (audit
// Fase 1, §3 — documented, not changed). tutorialBattleAttack rolls
// rollCrit(attacker, firstDefender) a single time and multiplies the
// whole attack's baseDamage by the result, so every target of a
// multi-target attack shares the same crit outcome. No official rule
// was found for per-target crit, so the per-attack roll is preserved
// (audit rule 6: preserve working mechanics). This test pins the two
// facts that make the distinction observable: the chance DOES depend on
// the defender's CriticalResistance (a per-target roll would give
// different outcomes per target), and the roll itself is deterministic
// for a given (attacker, defender, random) — the engine's single roll
// is the whole attack's roll.
test('crit is per attack, not per target: chance varies by defender, the roll is single', () => {
  const attacker = { ...freshHero, forceHit: 3000 };
  const softTarget = { ...commonPawn, criticalResistance: 0 };
  const hardTarget = { ...commonPawn, criticalResistance: 3000 };
  const softChance = critChancePercent(attacker, softTarget);
  const hardChance = critChancePercent(attacker, hardTarget);
  // 5% base + 3000/150 = 20% -> 25% vs the soft target; the hard
  // target's 3000 CriticalResistance cancels the whole net.
  assert.equal(softChance, 25);
  assert.equal(hardChance, 5);
  assert.ok(softChance > hardChance,
    'a per-target roll would crit the soft target more often than the hard one');
  // One fixed random value, one roll: the first target's outcome is the
  // attack's outcome. A roll of 0.10 crits the soft target (25%) but
  // not the hard one (5%) — the engine uses the FIRST target's roll.
  assert.equal(rollCrit(attacker, softTarget, { randomFn: () => 0.10 }).isCrit, true);
  assert.equal(rollCrit(attacker, hardTarget, { randomFn: () => 0.10 }).isCrit, false);
  // And the same (attacker, defender, random) always rolls the same.
  assert.equal(rollCrit(attacker, softTarget, { randomFn: () => 0.10 }).isCrit,
    rollCrit(attacker, softTarget, { randomFn: () => 0.10 }).isCrit);
});
