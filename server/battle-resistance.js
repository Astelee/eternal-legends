'use strict';

// Elemental resistance / anti-resistance (Reduce RES) core for Eternal
// Legends (Diego's Forest report, 2026-12-30, problem 6): the guard's
// "Redução de RES" (4445, shown as 98%) and every elemental resistance
// (Fire/Water/Wind/Electric/Dark/Light, e.g. 1,050 per element from the
// maxed Battle Protection crystals) were displayed numbers with NO combat
// effect at all, and the client NEVER showed the defence (resist-shield)
// animation — because the server always sent resistValue 0 / resistType 0
// in the damage result, and the client's playDenfence only fires when
// resistValue > 0 and the resisted share is over 30%.
//
// ── What the client expects ─────────────────────────────────────────────
// The 4.2.1.0 bundle (playDenfence): a damage result carries resistValue
// (amount resisted), resistType (element code) and resistPercent. When
// resistValue > 0 and resistValue / (resistValue + damageValue) > 0.3 the
// client plays the element's resist-shield effect on the defender.
// resistType codes (from the bundle's switch): 12 = Fire, 13 = Water,
// 14 = Electric, 15 = Wind, 16 = Dark, 17 = Light. They index
// Resist_Sheld_Names = [dark, electric, wind, light, fire, water].
//
// ── The resistance model (calibrated approximation) ──────────────────────
// No original resistance formula exists in the data (t_s_config has no
// resistance row and the client never computes damage), so — like the
// crit/block rates in server/combat-mechanics.js and the defence ratio in
// server/battle-defence.js — this is a TUNED APPROXIMATION, documented
// here so it can be retuned the moment an original formula is found:
//
//   effectiveResi = defenderResi x (1 - reduceResi%)
//   reduceResi%   = attackerReduceResi / (attackerReduceResi + 100)
//   reduction%    = effectiveResi / (effectiveResi + 100)
//   resisted      = damage x reduction%
//
// The curve is the one the game itself displays: the guard's ReduceResi
// 4445 shows as 98%, and 4445 / (4445 + 100) = 97.8% ≈ 98% — the same
// curve applied to elemental resistance. A hero with WaterResi 1,050
// resists 1050/1150 = 91% of a water hit; a fresh character with resi 0
// resists nothing. The attacker's ReduceResi (anti-resistance) strips the
// defender's resistance first — a guard with ReduceResi 4445 (98%) leaves
// a target with only 2% of its resistance standing.
//
// ── Where the element comes from ────────────────────────────────────────
// The release data carries NO element field on skills or pawns (the skill
// template's ProperType is 0 for the attacks that matter, pawns carry only
// AttackType 1/2 = physical/magic). The only element signal in the data
// is the NAME: the Elemental Forest pawns are elementals
// ("Water Elemental Dacia", "Wind Elemental Prana") and guard skills name
// their element ("Light Arrow"). elementFromName maps those keywords to
// the client's element codes; anything without a keyword has no element
// and resistance does not apply (unchanged behaviour — physical attacks
// are not elemental).
//
// ── Scope ───────────────────────────────────────────────────────────────
// Resistance applies to damaging hits only (never heals, never rune
// percent-of-max-HP damage) and it is a separate layer AFTER defence
// mitigation and block, so it multiplies with them. Monsters have no
// elemental resistance in the data, so a hero/guard attacking a monster
// resists nothing there (their ReduceResi only matters against resistant
// targets — PvP and resistant bosses). The visible effect in the Forest
// is the other direction: the elemental monsters' attacks ARE elemental,
// so the hero's/guard's elemental resistance resists them and the
// resist-shield animation finally plays.

const ELEMENT_CODES = {
  fire: 12,
  water: 13,
  electric: 14,
  wind: 15,
  dark: 16,
  light: 17,
};

const ELEMENT_RESIST_KEYS = {
  fire: 'fireResi',
  water: 'waterResi',
  electric: 'electResi',
  wind: 'windResi',
  dark: 'darkResi',
  light: 'lightResi',
};

const ELEMENT_KEYWORDS = [
  [/fire|flame|burning|inferno/i, 'fire'],
  [/water|aqua|tide|frost|ice|glacier/i, 'water'],
  [/wind|storm|gale|tempest/i, 'wind'],
  [/electric|thunder|lightning|volt|spark/i, 'electric'],
  [/dark|shadow|doom|scourge|curse|condemn/i, 'dark'],
  [/light|holy|sacred|radiant|divine/i, 'light'],
];

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

// Element code (12-17) for a name, or 0 when the name carries no element.
// `name` is the pawn's or skill's English name.
function elementFromName(name) {
  const text = String(name || '');
  if (!text) return 0;
  for (const [pattern, element] of ELEMENT_KEYWORDS) {
    if (pattern.test(text)) return ELEMENT_CODES[element];
  }
  return 0;
}

// Element code for a pawn template (its English name is the element
// signal), or 0.
function elementFromPawnTemplate(template) {
  if (!template || typeof template !== 'object') return 0;
  return elementFromName(template.PawnName_en || template.PawnName_pt || '');
}

// Element code for a skill template (its English name), or 0.
function elementFromSkillTemplate(skill) {
  if (!skill || typeof skill !== 'object') return 0;
  return elementFromName(skill.TemplateName_en || skill.TemplateName_pt || '');
}

// Element key ('fire' | 'water' | ...) for a client element code, or null.
function elementKeyForCode(code) {
  const entry = Object.entries(ELEMENT_CODES)
    .find(([, value]) => value === Number(code));
  return entry ? entry[0] : null;
}

// ReduceResi as a fraction in [0, 1): 4445 -> 0.978 (shown as 98%).
function reduceResiFraction(reduceResi) {
  const value = Math.max(0, finiteNumber(reduceResi));
  if (value <= 0) return 0;
  return value / (value + 100);
}

// Resistance as a damage-reduction fraction in [0, 1): 1050 -> 0.913.
function resistanceReductionFraction(effectiveResi) {
  const value = Math.max(0, finiteNumber(effectiveResi));
  if (value <= 0) return 0;
  return value / (value + 100);
}

// The defender's resistance value for one element, from a combat-stats
// object (server/combat-mechanics.js shape).
function defenderResistanceFor(stats, elementCode) {
  const key = elementKeyForCode(elementCode);
  if (!key || !stats || typeof stats !== 'object') return 0;
  return Math.max(0, finiteNumber(stats[ELEMENT_RESIST_KEYS[key]]));
}

// Apply elemental resistance to one damaging hit. Returns the damage that
// gets through, the amount resisted, and the element code to report to the
// client (0 when nothing was resisted). `damage` is the post-mitigation,
// post-block amount; `attackerStats` / `defenderStats` are combat-stats
// objects (reduceResi on the attacker, elemental resi on the defender).
function applyElementalResistance(damage, attackerStats, defenderStats, elementCode) {
  const amount = Math.max(0, finiteNumber(damage));
  if (amount <= 0 || !Number(elementCode)) return { damage: amount, resisted: 0, resistType: 0 };
  const defenderResi = defenderResistanceFor(defenderStats, elementCode);
  if (defenderResi <= 0) return { damage: amount, resisted: 0, resistType: 0 };
  const attackerReduce = reduceResiFraction(
    attackerStats && finiteNumber(attackerStats.reduceResi));
  const effectiveResi = defenderResi * (1 - attackerReduce);
  const reduction = resistanceReductionFraction(effectiveResi);
  if (reduction <= 0) return { damage: amount, resisted: 0, resistType: 0 };
  const resisted = Math.floor(amount * reduction);
  if (resisted <= 0) return { damage: amount, resisted: 0, resistType: 0 };
  return {
    damage: Math.max(0, amount - resisted),
    resisted,
    resistType: Number(elementCode),
  };
}

module.exports = {
  ELEMENT_CODES,
  ELEMENT_RESIST_KEYS,
  elementFromName,
  elementFromPawnTemplate,
  elementFromSkillTemplate,
  elementKeyForCode,
  reduceResiFraction,
  resistanceReductionFraction,
  defenderResistanceFor,
  applyElementalResistance,
};
