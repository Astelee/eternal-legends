'use strict';

// Bleed family (audit Fase 1, §2): AttackTypes 300–309 and 400–409.
//
// What the 4.2 data actually holds (swept 2026-12-30, t_s_skillbuffertemplate):
//   - Cast-path bleeds (AttackType 305, ValuePercent 20–200, ValidCount
//     2–10): "Receives {damage} DMG when taking action" and its siblings
//     ("Loses HP by {ValuePercent}% of Skill DMG per turn",
//     "【Bleeding】Take {damage} PDMG when taking action"). The tick is
//     ValuePercent% of the damage the originating strike dealt — the P5/P12
//     model, already working for 305.
//   - "Bleed Lv. 1–10" passives (skills 300–309 / 400–409, UseWay 2):
//     "When dealing DMG, inflicts Bleed on the targets, causing them to
//     take 5–45% DMG when taking action for 5 turns. Stacks up to 20
//     times". The percent lives ONLY in the buffer NAME (ValuePercent 0,
//     AttackValue 0, PressCount 99, Multiple 1, ValidCount -1) — 300→5%,
//     301→5%, 302→10%, 303→15%, 304→20%, 305→25%, 306→30%, 307→35%,
//     308→40%, 309→45%, same pattern 400→5% … 409→45%. These are
//     on-damage inflictions, not cast skills: the bearer applies the
//     bleed when he deals damage (see the isBleedInfliction marker and
//     the post-strike infliction in tutorialBattleAttack).
//   - Non-bleed rows that happen to use these types (the name is the
//     guard): 40401001/41001005/23040401 (AT306, "All resistances
//     increase 200%" / "Boss Resistance Reduction increase 100% in Guard
//     War" — resistance buffs, no bleed executor in Fase 1), 40502301
//     (AT303, "Controlled (Removed when HP below 50%)") and 40502202
//     (AT304, "Engulf Minions") — boss mechanics, Fase 5. A family
//     member with no bleed language in its name is NOT a bleed, whatever
//     its ValuePercent says (40401001 carries VP 200 and must not tick
//     for 200% of strike damage; 6501831 "Take 0 DMG each action" carries
//     VP 50 and must tick 0, not 50%).
//
// The tick percent is therefore: the "take N% DMG" number in the buffer
// name when present (the infliction rows), else ValuePercent when the
// name is bleed language, else 0 (not a bleed — the caller skips the
// status, so a zero-percent or non-bleed row never ticks 1 by the
// max(1, …) floor the old 305 code applied to every VP=0 row — Diego's
// live "bleeding only did 1").

const BLEED_ATTACK_TYPES = new Set([
  300, 301, 302, 303, 304, 305, 306, 307, 308, 309,
  400, 401, 402, 403, 404, 405, 406, 407, 408, 409,
]);

function isBleedAttackType(attackType) {
  return BLEED_ATTACK_TYPES.has(Number(attackType) || 0);
}

// The per-tick percent for a bleed buffer row: 0 when the row is not a
// bleed (see the module header). The name percent wins over
// ValuePercent — the infliction rows carry the percent only in the name.
function bleedPercentForTemplate(template) {
  if (!template || typeof template !== 'object') return 0;
  const name = String(template.BufferName_en || '');
  const namePercent = name.match(/take\s+(\d+(?:\.\d+)?)\s*%\s*DMG/i);
  if (namePercent) return Number(namePercent[1]);
  const valuePercent = Number(template.ValuePercent) || 0;
  if (valuePercent !== 0
    && /bleed|DMG when taking action|DMG per turn|PDMG when act/i.test(name)) {
    return valuePercent;
  }
  return 0;
}

// How long an inflicted bleed lasts, in triggers (actions of the
// afflicted actor). The infliction rows carry ValidCount -1 (permanent
// marker) and the duration in the name: "for 5 turns". Cast-path rows
// carry a real ValidCount and never reach this helper.
function bleedDurationForTemplate(template) {
  if (!template || typeof template !== 'object') return 5;
  const name = String(template.BufferName_en || '');
  const match = name.match(/for\s+(\d+)\s+turns?/i);
  if (match) return Math.max(1, Number(match[1]));
  const validCount = Number(template.ValidCount) || 0;
  if (validCount > 0) return validCount;
  return 5;
}

module.exports = {
  BLEED_ATTACK_TYPES,
  isBleedAttackType,
  bleedPercentForTemplate,
  bleedDurationForTemplate,
};
