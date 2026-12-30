'use strict';

// Defence / mitigation core for Eternal Legends (Diego's balance report,
// 2026-12-30): a maxed hero (9M+ power) was losing to the Elemental Forest
// on EASY, which the original Wartune clears on auto with 300k power.
//
// The audit found the combat calculation never used the defender's
// Defence/MagicDefence at all: damage was baseAttack x skill% (+ crit /
// block / percent modifiers), so a monster with Attack 100,000 hit a hero
// with Defence 234,386 for the full 100,000. Every other attribute on the
// account (equipment, gems, fashion, mounts, pets, titles, amulets, runes,
// Cosmos, Realms, Battle Protection, Astrology, talents, artifacts) was
// already totalled into the hero sheet — but Defence was a displayed
// number with no combat effect. This module is the missing term.
//
// ── The mitigation formula ───────────────────────────────────────────────
// There is no original defence formula in the data (t_s_config has no
// defence row and the client never computes damage), so this is a TUNED
// APPROXIMATION, documented like the crit/block formulas in
// server/combat-mechanics.js:
//
//   damage that gets through = ATK / (ATK + DEF)
//
// where ATK is the attacker's effective attack (the baseAttack the damage
// was computed from) and DEF is the defender's relevant defence (Defence
// for physical hits, MagicDefence for magic hits).
//
// Why a ratio and not a flat subtraction or a DEF/(DEF+K) curve: it is
// self-balancing across every power level and every class, with no constant
// to retune when the level cap moves:
//   - a much stronger attacker barely notices the defence
//     (Dex ~500k ATK vs a pawn's 3,000 DEF -> 99.4% of the damage);
//   - a similar-power attacker deals about half
//     (500k ATK vs 500k DEF -> 50%);
//   - a much weaker attacker deals almost nothing
//     (a 100k monster vs Dex's 234k DEF -> 30%; 200k magic vs 242k MDEF -> 45%).
// That is exactly Diego's rule: "não era para eu tomar nem dano de nada
// direito, só outro jogador com poder parecido poderia anular algo" — only
// another player of similar power can meaningfully hurt a maxed hero, and
// a monster far below him barely scratches him. PvP between similar-power
// players stays balanced (both sides near 50%), and the same formula
// governs Archer, Mage and Warrior, because it only reads the attacker's
// ATK and the defender's DEF — no class term anywhere.
//
// The mitigation applies to damaging hits only (never heals, never rune
// percent-of-max-HP damage) and it multiplies with the existing terms
// (Cosmos "damage taken -X%", block x0.5, crit x1.5), so a blocked hit from
// a weak monster is mitigated twice, as it should be.
//
// ── Tenacity ─────────────────────────────────────────────────────────────
// Tenacity is the hero sheet stat (totalTenacity, fed by equipment/gems).
// The 4.2 client never reads it and monsters have no Tenacity field, so
// the old code (and commit 8851dbb) left it out of combat entirely.
// Diego expects it to count. In the original Wartune it is the
// anti-crit stat: it does not change the chance to be crit (that is
// CriticalResistance's job), it softens the critical hits that do land.
// So Tenacity reduces the crit DAMAGE BONUS (not the crit chance):
//
//   effective crit multiplier = 1 + (base - 1) * (1 - reduction)
//   reduction = min(50%, Tenacity / (Tenacity + 10000))
//
// Tenacity 0 -> x1.5 (unchanged). Tenacity 10,000 -> x1.25. The 50% cap
// keeps crits meaningful even for a fully tenacity-stacked hero. The
// reduction lives in server/combat-mechanics.js (critMultiplier); the
// helper here is the shared formula so it is unit-tested in one place.
//
// ── Troop HP ─────────────────────────────────────────────────────────────
// Ally troops were computed as Live x count / 200 while enemy troops were
// Live x count — a 200x asymmetry with no basis in the data (the comment
// claimed a "released troop rule" from the client/wiki formula, but the
// client never computes troop HP either: it renders the HP the server
// sends). A player's 1000 Lancers (Live 323) had 1,615 HP while an enemy
// stack of the same size had 323,000 HP, so the player's troops evaporated
// on the first enemy strike and the hero took every hit alone. Ally and
// enemy troops now follow the same rule: Live x count.

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

// Fraction of the damage that gets through the defender's defence.
// Returns 1 when the defender has no defence (nothing mitigates) and 0
// when the attacker has no attack (nothing to mitigate).
function damageMitigationFactor(attackerAttack, defenderDefence) {
  const attack = Math.max(0, finiteNumber(attackerAttack));
  const defence = Math.max(0, finiteNumber(defenderDefence));
  if (attack <= 0) return 0;
  if (defence <= 0) return 1;
  return attack / (attack + defence);
}

// Damage after mitigation, floored at 1 (a hit always deals at least 1,
// matching the rest of the damage path).
function applyDamageMitigation(damage, attackerAttack, defenderDefence) {
  const amount = Math.max(0, finiteNumber(damage));
  if (amount <= 0) return 0;
  return Math.max(1, Math.floor(amount * damageMitigationFactor(attackerAttack, defenderDefence)));
}

// Fraction of the crit damage BONUS that Tenacity removes, in [0, 0.5].
// WARTUNE_BATTLE_TENACITY_DIVISOR tunes the curve (default 10000).
function tenacityCritReduction(tenacity) {
  const value = Math.max(0, finiteNumber(tenacity));
  if (value <= 0) return 0;
  const raw = Number(process.env.WARTUNE_BATTLE_TENACITY_DIVISOR);
  const divisor = Number.isFinite(raw) && raw > 0 ? raw : 10000;
  return Math.min(0.5, value / (value + divisor));
}

// Crit multiplier after the defender's Tenacity softens the bonus.
// baseMultiplier is the pre-tenacity multiplier (x1.5 by default, scaled
// by Crit DMG buffs); a defender with no Tenacity keeps it unchanged.
function critDamageMultiplierWithTenacity(baseMultiplier, tenacity) {
  const base = Math.max(1, finiteNumber(baseMultiplier) || 1);
  const reduction = tenacityCritReduction(tenacity);
  return Math.max(1, 1 + (base - 1) * (1 - reduction));
}

// Allied troop stack HP: Live x count, the same rule as enemy troops.
// bonusLive is the troop enlightenment / academy Live bonus for the stack.
function allyTroopMaxHp(templateLive, bonusLive, count) {
  const live = Math.max(1, finiteNumber(templateLive) || 1);
  const bonus = Math.max(0, finiteNumber(bonusLive));
  const units = Math.max(0, Math.floor(finiteNumber(count) || 0));
  return Math.max(1, Math.floor((live + bonus) * units));
}

module.exports = {
  damageMitigationFactor,
  applyDamageMitigation,
  tenacityCritReduction,
  critDamageMultiplierWithTenacity,
  allyTroopMaxHp,
};
