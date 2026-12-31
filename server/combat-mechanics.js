// Central combat-mechanics core for Eternal Legends.
//
// One implementation for crit / block / resistances / penetrations, shared
// by every combat path. All damage resolution routes through
// tutorialBattleAttack in server/index.js (campaigns, campaign bosses,
// multiplayer rooms, dungeons, PvP, troop battles, warfield, sylph arena,
// world boss, sylph expedition, confused tower, wilds). Blitz is a sweep
// auto-resolve of already-cleared campaigns: it never resolves per-strike
// damage, so there is no per-strike crit/block there to unify; the real
// battle for that campaign runs through this core.
//
// ── Sources (original data; nothing invented) ─────────────────────────────
// - t_s_pawntemplate / t_s_herotemplate: ForceHit, Parry, CriticalResistance
//   and ParryPenetration exist on the templates. Pawns have NO Tenacity,
//   Physique or ParryResistance field; hero templates have Physique on only
//   9 rows (max 5) and no Tenacity/ParryResistance field either.
// - t_s_skillbuffertemplate: AttackType 16 = "Crit Rate +{AttackValue}%",
//   17 = "Crit DMG +{ValuePercent}%", 31 = "Chance of Receiving Crit Hit
//   +{AttackValue}%", 43 = "Block Rate +{AttackValue}%".
// - The 4.2.1.0 client bundle: a damage result carries a boolean `parry`
//   field and `extraData` bit 0 = crit ("havoc"). The client renders "Parry"
//   text for a parried hit and suppresses the crit text when a hit is both
//   crit and parried. The client never computes crit/block chances itself
//   and never reads Tenacity (0 occurrences in the bundle).
// - The hero sheet (heroInfoPayload) already totals ForceHit, Parry,
//   CriticalResistance, ParryResistance and ParryPenetration from base
//   template + equipment + gems + skill passives + mount + sylph potential
//   + dragon soul + academy + marriage + troop enlightenment; the battle
//   HeroMsg adds the active battle sylph's passive skills on top.
//
// ── No official rate formula exists ────────────────────────────────────────
// t_s_config (627 rows) has no crit/parry row, and the client never rolls
// them, so no original crit/block rate formula could be recovered. The rate
// shape below is a TUNED APPROXIMATION kept compatible with the deployed
// behaviour (commit 77bc9ff): crit base 5%, +1% per 150 net points, floor
// 2%, cap 75% (raised from 35%: the old cap flattened the +90% Foco buff
// to one crit in three attacks), crit multiplier x1.5. Block mirrors it: base 0% (no Parry
// means no block), +1% per 150 effective Parry, floor 0%, cap 75%,
// blocked damage x0.5. Every constant is env-tunable so the rates can be
// retuned the moment an original formula is found, without a code change.
// The cap was 35% (commit 77bc9ff) and flattened every large Parry: a
// grade-160 hero with Parry 40,868 (272% uncapped) still blocked only one
// hit in three, while Diego expected to block almost always ("era pra eu
// está dando sempre [bloqueio]"). The cap is now 75%, mirroring the crit
// cap, so a maxed hero blocks three hits in four and a fresh hero with
// Parry 0 still never blocks.
//
// ── Tenacity ───────────────────────────────────────────────────────────────
// Tenacity now softens critical hits (see server/battle-defence.js): it
// does NOT change the chance to be crit — that is CriticalResistance's
// job — it reduces the crit DAMAGE BONUS of the crits that do land, by
// min(50%, Tenacity / (Tenacity + 10000)). The 4.2 client never reads
// Tenacity and monsters have no Tenacity field (their Physique, when
// present, is at most 5), so the effect is almost entirely a hero-side
// stat fed by equipment/gems — exactly the "atributo sem poder" Diego
// reported as not counting. The old code rolled crit from ForceHit minus
// the defender's Tenacity (read from template.Physique, which pawns do
// not have, so enemy Tenacity was always 0); that conflated the two
// anti-crit axes and was removed in commit 8851dbb. This version keeps
// them separate: CriticalResistance -> crit chance, Tenacity -> crit damage.
'use strict';

const {
  critDamageMultiplierWithTenacity,
} = require('./battle-defence');

function envNumber(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) ? raw : fallback;
}

// Crit: base 5%, +1% per 150 net points (ForceHit - CriticalResistance),
// floor 2%, cap 75% (WARTUNE_BATTLE_CRIT_MAX_CHANCE), multiplier x1.5
// (WARTUNE_BATTLE_CRIT_MULTIPLIER). WARTUNE_BATTLE_CRIT_CHANCE is an
// outright probability override in [0, 1] (0 = never crit, 1 = always crit)
// for tests/tuning; it replaces the whole computation when set, exactly as
// the deployed code did.
// The cap was 35% (commit 77bc9ff) and flattened every large crit bonus:
// a +90% buff (talent skill Foco 930005, "Taxa de Crítico +90%") only
// lifted a hero from ~27% to the 35% ceiling, so a grade-160 hero with
// the buff active still crit no more than one attack in three — and a
// two-hit fight against a weak monster often showed no crit at all. The
// cap is now 75% so the buff does what it says (a +90% buff on a ~27%
// hero lands at the 75% ceiling, i.e. three crits in four attacks), while
// the rate stays bounded and the 2% floor still guarantees a minimum.
// These are the deployed values from commit 77bc9ff, kept as the tuned
// approximation until an original formula is found, except the cap, which
// was raised from 35% to 75% for the reason above.
function critBaseChancePercent() {
  return 5;
}
function critChanceOverridePercent() {
  const raw = Number(process.env.WARTUNE_BATTLE_CRIT_CHANCE);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw * 100 : null;
}
function critMinChancePercent() {
  return 2;
}
function critMaxChancePercent() {
  return envNumber('WARTUNE_BATTLE_CRIT_MAX_CHANCE', 75);
}
function critBaseMultiplier() {
  const raw = Number(process.env.WARTUNE_BATTLE_CRIT_MULTIPLIER);
  return Number.isFinite(raw) && raw > 0 ? raw : 1.5;
}

// Block: base 0% (WARTUNE_BATTLE_BLOCK_BASE_CHANCE, in percent), +1% per
// 150 effective Parry points, floor 0%, cap 75%
// (WARTUNE_BATTLE_BLOCK_MAX_CHANCE). WARTUNE_BATTLE_BLOCK_CHANCE is an
// outright probability override in [0, 1], mirroring the crit override.
// A blocked hit deals (1 - reduction) of its damage; the reduction is 50%
// (WARTUNE_BATTLE_BLOCK_REDUCTION, a fraction) by default.
function blockBaseChancePercent() {
  return envNumber('WARTUNE_BATTLE_BLOCK_BASE_CHANCE', 0);
}
function blockChanceOverridePercent() {
  const raw = Number(process.env.WARTUNE_BATTLE_BLOCK_CHANCE);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw * 100 : null;
}
function blockMaxChancePercent() {
  return envNumber('WARTUNE_BATTLE_BLOCK_MAX_CHANCE', 75);
}
function blockDamageReductionPercent() {
  return envNumber('WARTUNE_BATTLE_BLOCK_REDUCTION', 0.5);
}

function finiteStat(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function emptyCombatStats() {
  return {
    forceHit: 0,
    parry: 0,
    criticalResistance: 0,
    parryResistance: 0,
    parryPenetration: 0,
    // Attack / defence, for the defence-mitigation term (see
    // server/battle-defence.js): the attacker's effective attack vs the
    // defender's relevant defence. Tenacity softens crit damage taken.
    attack: 0,
    magicAttack: 0,
    defence: 0,
    magicDefence: 0,
    tenacity: 0,
    // Elemental resistance / anti-resistance (see
    // server/battle-resistance.js): the attacker's ReduceResi strips the
    // defender's elemental resistance before the reduction is computed.
    // The defender's six elemental resistances (Fire/Water/Wind/Electric/
    // Dark/Light) are the values the Battle Protection crystals and the
    // guard resonance feed.
    reduceResi: 0,
    fireResi: 0,
    waterResi: 0,
    windResi: 0,
    electResi: 0,
    darkResi: 0,
    lightResi: 0,
  };
}

// Monster / elite / boss / troop templates (t_s_pawntemplate and
// t_s_herotemplate). Values are read as-is; nothing is rescaled and no
// template value is ever modified by this module.
function combatStatsFromTemplate(template) {
  if (!template || typeof template !== 'object') return emptyCombatStats();
  return {
    forceHit: finiteStat(template.ForceHit),
    parry: finiteStat(template.Parry),
    criticalResistance: finiteStat(template.CriticalResistance),
    // Templates carry no ParryResistance field.
    parryResistance: 0,
    parryPenetration: finiteStat(template.ParryPenetration),
    attack: finiteStat(template.Attack),
    magicAttack: finiteStat(template.MagicAttack),
    defence: finiteStat(template.Defence),
    magicDefence: finiteStat(template.MagicDefence),
    // Monsters have no Tenacity field; their Physique, when present, is
    // at most 5, so this is ~0 for every monster and only matters for the
    // rare hero-template boss that carries a Physique value.
    tenacity: finiteStat(template.Tenacity ?? template.Physique),
    // Elemental resistance: pawns carry none in the data (0); hero
    // templates carry it when present.
    reduceResi: finiteStat(template.ReduceResi ?? template.reduceResi),
    fireResi: finiteStat(template.FireResi ?? template.fireResi),
    waterResi: finiteStat(template.WaterResi ?? template.waterResi),
    windResi: finiteStat(template.WindResi ?? template.windResi),
    electResi: finiteStat(template.ElectResi ?? template.electResi),
    darkResi: finiteStat(template.DarkResi ?? template.darkResi),
    lightResi: finiteStat(template.LightResi ?? template.lightResi),
  };
}

// Player hero sheet (heroInfoPayload) plus the active battle sylph's passive
// skills, which the battle HeroMsg adds on top of the sheet. `extra` is an
// object keyed by stat name (ForceHit, Parry, CriticalResistance,
// ParryResistance, ParryPenetration, Attack, MagicAttack, Defence,
// MagicDefence, Tenacity) — exactly the shape of
// battle.sylphPassiveStats.
function combatStatsFromHeroSheet(hero, extra) {
  const stats = emptyCombatStats();
  if (!hero || typeof hero !== 'object') return stats;
  stats.forceHit = finiteStat(hero.totalForceHit ?? hero.forceHit);
  stats.parry = finiteStat(hero.totalParry ?? hero.parry);
  stats.criticalResistance = finiteStat(hero.criticalResistance);
  stats.parryResistance = finiteStat(hero.parryResistance);
  stats.parryPenetration = finiteStat(hero.parryPenetration);
  stats.attack = finiteStat(hero.totalPhyAttack ?? hero.phyAttack);
  stats.magicAttack = finiteStat(hero.totalMagicAttack ?? hero.magAttack);
  stats.defence = finiteStat(hero.totalPhyDefence ?? hero.phyDefence);
  stats.magicDefence = finiteStat(hero.totalMagicDefence ?? hero.magDefence);
  stats.tenacity = finiteStat(hero.totalTenacity ?? hero.tenacity);
  // Elemental resistance / anti-resistance from the hero sheet
  // (heroInfoPayload totals FireResi/WaterResi/.../ReduceResi from base
  // template + equipment + gems + Battle Protection crystals + guard
  // resonance). The sheet field names are the camelCase totals.
  stats.reduceResi = finiteStat(hero.totalReduceResi ?? hero.reduceResi);
  stats.fireResi = finiteStat(hero.totalFireResi ?? hero.fireResi);
  stats.waterResi = finiteStat(hero.totalWaterResi ?? hero.waterResi);
  stats.windResi = finiteStat(hero.totalWindResi ?? hero.windResi);
  stats.electResi = finiteStat(hero.totalElectResi ?? hero.electResi);
  stats.darkResi = finiteStat(hero.totalDarkResi ?? hero.darkResi);
  stats.lightResi = finiteStat(hero.totalLightResi ?? hero.lightResi);
  if (extra && typeof extra === 'object') {
    stats.forceHit += finiteStat(extra.ForceHit);
    stats.parry += finiteStat(extra.Parry);
    stats.criticalResistance += finiteStat(extra.CriticalResistance);
    stats.parryResistance += finiteStat(extra.ParryResistance);
    stats.parryPenetration += finiteStat(extra.ParryPenetration);
    stats.attack += finiteStat(extra.Attack);
    stats.magicAttack += finiteStat(extra.MagicAttack);
    stats.defence += finiteStat(extra.Defence);
    stats.magicDefence += finiteStat(extra.MagicDefence);
    stats.tenacity += finiteStat(extra.Tenacity);
    stats.reduceResi += finiteStat(extra.ReduceResi);
    stats.fireResi += finiteStat(extra.FireResi);
    stats.waterResi += finiteStat(extra.WaterResi);
    stats.windResi += finiteStat(extra.WindResi);
    stats.electResi += finiteStat(extra.ElectResi);
    stats.darkResi += finiteStat(extra.DarkResi);
    stats.lightResi += finiteStat(extra.LightResi);
  }
  return stats;
}

// Guard payload entries (guardBattlePayloadFor): forceHit/parry come from
// the guard's attackProps (type 12/13), criticalResistance/parryPenetration
// from types 24/25, defence from types 7/9, elemental resistance from
// types 14-19 and ReduceResi from type 20. Guards have no ParryResistance
// prop and no real Tenacity — the payload's `tenacity` field is the
// ReduceResi value under a historical mislabel, so it is NOT read here
// (reading it would give the guard a false crit-damage cushion).
function combatStatsFromGuardPayload(entry) {
  if (!entry || typeof entry !== 'object') return emptyCombatStats();
  return {
    forceHit: finiteStat(entry.forceHit),
    parry: finiteStat(entry.parry),
    criticalResistance: finiteStat(entry.criticalResistance),
    parryResistance: finiteStat(entry.parryResistance),
    parryPenetration: finiteStat(entry.parryPenetration),
    attack: finiteStat(entry.phyAttack ?? entry.attack),
    magicAttack: finiteStat(entry.magAttack ?? entry.magicAttack),
    defence: finiteStat(entry.phyDefence ?? entry.defence),
    magicDefence: finiteStat(entry.magDefence ?? entry.magicDefence),
    tenacity: 0,
    reduceResi: finiteStat(entry.reduceResi),
    fireResi: finiteStat(entry.fireResi),
    waterResi: finiteStat(entry.waterResi),
    windResi: finiteStat(entry.windResi),
    electResi: finiteStat(entry.electResi),
    darkResi: finiteStat(entry.darkResi),
    lightResi: finiteStat(entry.lightResi),
  };
}

// Universal reader: accepts a template row, a hero sheet, a guard payload
// entry or a sylph driver (pet templates carry no crit/block attributes, so
// a sylph driver resolves to all zeros). Missing/null attributes resolve to
// 0 — never to NaN, never to a default that invents power.
function combatStatsFromActor(source) {
  if (!source || typeof source !== 'object') return emptyCombatStats();
  const stats = emptyCombatStats();
  stats.forceHit = finiteStat(
    source.ForceHit ?? source.totalForceHit ?? source.forceHit);
  stats.parry = finiteStat(
    source.Parry ?? source.totalParry ?? source.parry);
  stats.criticalResistance = finiteStat(
    source.CriticalResistance ?? source.criticalResistance);
  stats.parryResistance = finiteStat(
    source.ParryResistance ?? source.parryResistance);
  stats.parryPenetration = finiteStat(
    source.ParryPenetration ?? source.parryPenetration);
  stats.attack = finiteStat(
    source.Attack ?? source.totalPhyAttack ?? source.phyAttack ?? source.attack);
  stats.magicAttack = finiteStat(
    source.MagicAttack ?? source.totalMagicAttack ?? source.magAttack ?? source.magicAttack);
  stats.defence = finiteStat(
    source.Defence ?? source.totalPhyDefence ?? source.phyDefence ?? source.defence);
  stats.magicDefence = finiteStat(
    source.MagicDefence ?? source.totalMagicDefence ?? source.magDefence ?? source.magicDefence);
  stats.tenacity = finiteStat(
    source.Tenacity ?? source.totalTenacity ?? source.tenacity ?? source.Physique);
  stats.reduceResi = finiteStat(
    source.ReduceResi ?? source.totalReduceResi ?? source.reduceResi);
  stats.fireResi = finiteStat(
    source.FireResi ?? source.totalFireResi ?? source.fireResi);
  stats.waterResi = finiteStat(
    source.WaterResi ?? source.totalWaterResi ?? source.waterResi);
  stats.windResi = finiteStat(
    source.WindResi ?? source.totalWindResi ?? source.windResi);
  stats.electResi = finiteStat(
    source.ElectResi ?? source.totalElectResi ?? source.electResi);
  stats.darkResi = finiteStat(
    source.DarkResi ?? source.totalDarkResi ?? source.darkResi);
  stats.lightResi = finiteStat(
    source.LightResi ?? source.totalLightResi ?? source.lightResi);
  return stats;
}

// Skill-buffer modifiers, all in additive percentage points except
// critDamageMod, which scales the crit multiplier. They come from the
// original buffer table (AttackType 16/17/31/43) via
// tutorialBattleActiveStatuses: type 16 (Crit Rate) and type 17 (Crit DMG)
// sit on the ATTACKER, type 31 (Chance of Receiving Crit Hit) and type 43
// (Block Rate) sit on the DEFENDER. Values are the buffer's AttackValue
// (types 16/31/43) or ValuePercent (type 17). critDisabled comes from
// AttackType 32 (Vontade Destrutiva, the Cosmos DefaultSkill 80501/80502):
// the attacker cannot crit at all, in exchange for the type-20 damage bonus
// on the same buffer.
function emptyCombatModifiers() {
  return {
    critRateMod: 0, critDamageMod: 0, receiveCritMod: 0, blockRateMod: 0,
    critDisabled: false,
  };
}

// Sum one numeric field across active-status entries. `valueKey` is
// 'valueAdd' for AttackValue-based buffers (16/31/43) and 'valuePercent'
// for ValuePercent-based ones (17).
function sumStatusModifier(statuses, valueKey) {
  if (!Array.isArray(statuses)) return 0;
  return statuses.reduce((sum, entry) => sum + (Number(entry && entry[valueKey]) || 0), 0);
}

// A "Restore HP equal to N% of MDMG" heal (AT501, negative ValuePercent
// — audit Fase 3, §5): the amount is |valuePercent|% of the caster's
// magic damage (magic attack), floored, min 0. The caller caps it at the
// target's missing HP. Only the caster's own MDMG counts — the target's
// stats are irrelevant.
function magicDamageHealAmount(casterMagicAttack, valuePercent) {
  return Math.max(0, Math.floor(
    Math.max(0, Number(casterMagicAttack) || 0)
    * Math.abs(Number(valuePercent) || 0) / 100));
}

// Crit chance, in percent. Net precision is the attacker's ForceHit minus
// the defender's CriticalResistance: a monster with high CriticalResistance
// really does resist crits, and a hero with high ForceHit really does
// penetrate it. Skill modifiers add percentage points. A crit-disabled
// attacker (AttackType 32, Vontade Destrutiva) cannot crit at all — the
// chance is 0, below the usual 2% floor, because the buffer disables crits
// outright in exchange for its damage bonus.
function critChancePercent(attacker, defender, modifiers) {
  const override = critChanceOverridePercent();
  if (override !== null) return Math.min(100, Math.max(0, override));
  const mods = modifiers || emptyCombatModifiers();
  if (mods.critDisabled) return 0;
  const attack = attacker || emptyCombatStats();
  const defence = defender || emptyCombatStats();
  const net = Number(attack.forceHit || 0) - Number(defence.criticalResistance || 0);
  const chance = critBaseChancePercent() + net / 150
    + (Number(mods.critRateMod) || 0) + (Number(mods.receiveCritMod) || 0);
  return Math.min(critMaxChancePercent(), Math.max(critMinChancePercent(), chance));
}

// Crit damage multiplier. The base is x1.5; Crit DMG buffs (AttackType 17)
// scale it: a +30% Crit DMG buff makes it x1.95. The defender's Tenacity
// then softens the bonus (see server/battle-defence.js): Tenacity does
// not change the crit chance (that is CriticalResistance's job), it
// reduces the damage of the crits that do land, by up to 50%. A defender
// with no Tenacity keeps the full multiplier.
function critMultiplier(modifiers, defender) {
  const mods = modifiers || emptyCombatModifiers();
  const base = Math.max(1, critBaseMultiplier() * (1 + (Number(mods.critDamageMod) || 0) / 100));
  return critDamageMultiplierWithTenacity(base, defender && Number(defender.tenacity) || 0);
}

function rollCrit(attacker, defender, { randomFn = Math.random, modifiers } = {}) {
  const chance = critChancePercent(attacker, defender, modifiers);
  const roll = Math.max(0, Math.min(1, Number(randomFn()) || 0));
  const isCrit = roll * 100 < chance;
  return { isCrit, chance, multiplier: isCrit ? critMultiplier(modifiers, defender) : 1 };
}

// Block chance, in percent. Effective Parry is the defender's Parry minus
// the attacker's ParryPenetration, shielded by the defender's
// ParryResistance: penetration only bites through the part of the defender's
// Parry that their ParryResistance does not protect. Block Rate buffs
// (AttackType 43) add percentage points. No Parry means no block.
function blockChancePercent(attacker, defender, modifiers) {
  const override = blockChanceOverridePercent();
  if (override !== null) return Math.min(100, Math.max(0, override));
  const attack = attacker || emptyCombatStats();
  const defence = defender || emptyCombatStats();
  const mods = modifiers || emptyCombatModifiers();
  const penetration = Math.max(0,
    (Number(attack.parryPenetration) || 0) - (Number(defence.parryResistance) || 0));
  const effectiveParry = Math.max(0, (Number(defence.parry) || 0) - penetration);
  const chance = blockBaseChancePercent() + effectiveParry / 150
    + (Number(mods.blockRateMod) || 0);
  return Math.min(blockMaxChancePercent(), Math.max(0, chance));
}

// Damage multiplier for a blocked hit: 1 - reduction (0.5 by default).
function blockDamageMultiplier() {
  const reduction = blockDamageReductionPercent();
  return Math.max(0, Math.min(1, 1 - reduction));
}

function rollBlock(attacker, defender, { randomFn = Math.random, modifiers } = {}) {
  const chance = blockChancePercent(attacker, defender, modifiers);
  if (chance <= 0) return { isParry: false, chance };
  const roll = Math.max(0, Math.min(1, Number(randomFn()) || 0));
  return { isParry: roll * 100 < chance, chance };
}

// Full per-strike resolution: crit is rolled once per attack (from the
// first damaging target), block is rolled per target. Returns the combined
// damage multiplier so the caller applies one number.
function resolveAttackMechanics(attacker, defender, {
  randomFn = Math.random,
  modifiers,
} = {}) {
  const crit = rollCrit(attacker, defender, { randomFn, modifiers });
  const block = rollBlock(attacker, defender, { randomFn, modifiers });
  const damageMultiplier = (crit.isCrit ? crit.multiplier : 1)
    * (block.isParry ? blockDamageMultiplier() : 1);
  return {
    isCrit: crit.isCrit,
    critChance: crit.chance,
    critMultiplier: crit.multiplier,
    isParry: block.isParry,
    blockChance: block.chance,
    damageMultiplier,
  };
}

// ── Backwards-compatible names (used by the old crit helpers) ──────────────
// NOTE: the second argument is now CriticalResistance, NOT Tenacity. The
// old code passed the defender's Tenacity here (read from template.Physique,
// which pawns do not have, so it was always 0). Passing Tenacity now would
// silently compute the wrong chance.
function tutorialBattleCritChance(forceHit, criticalResistance) {
  return critChancePercent(
    { forceHit: finiteStat(forceHit) },
    { criticalResistance: finiteStat(criticalResistance) },
  );
}
function rollTutorialBattleCrit(forceHit, criticalResistance, randomFn = Math.random) {
  const result = rollCrit(
    { forceHit: finiteStat(forceHit) },
    { criticalResistance: finiteStat(criticalResistance) },
    { randomFn },
  );
  return { isCrit: result.isCrit, chance: result.chance };
}
function tutorialBattleCritMultiplier() {
  return critBaseMultiplier();
}

module.exports = {
  critBaseChancePercent,
  critChanceOverridePercent,
  critMinChancePercent,
  critMaxChancePercent,
  critBaseMultiplier,
  blockBaseChancePercent,
  blockChanceOverridePercent,
  blockMaxChancePercent,
  blockDamageReductionPercent,
  finiteStat,
  emptyCombatStats,
  combatStatsFromTemplate,
  combatStatsFromHeroSheet,
  combatStatsFromGuardPayload,
  combatStatsFromActor,
  emptyCombatModifiers,
  sumStatusModifier,
  magicDamageHealAmount,
  critChancePercent,
  critMultiplier,
  rollCrit,
  blockChancePercent,
  blockDamageMultiplier,
  rollBlock,
  resolveAttackMechanics,
  tutorialBattleCritChance,
  rollTutorialBattleCrit,
  tutorialBattleCritMultiplier,
};
