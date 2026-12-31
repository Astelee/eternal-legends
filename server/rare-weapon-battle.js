'use strict';

// Audit Fase 6, §12: the rare-weapon SKILLS in combat (P9 wired only their
// ATTRIBUTES). The four weapon families (t_s_rareweapontemplate, official
// 4.2) each carry one passive skill (UseWay 2) on the equipped weapon:
//   Type 4 Geiboruga  50000031-36  SonType 500004  "For every 10% HP lost,
//     increase damage dealt by 2-7%."  Buffer 50010031 (AT512, ValuePercent
//     10 = the 10% HP step, Param1 = the linked effect buffer 500100311
//     AT20 ValuePercent 2-7, ValidCount 99, PressCount 10 = max stacks).
//   Type 5 Moer Attack 50000041-46  SonType 500005  "Gain Furious Power
//     when crit, increase damage dealt by 7-13%, stacks up to 3, last for
//     2 turns, cannot be dispelled."  Buffer 500100411 (AT20, ValuePercent
//     7-13, ValidCount 3, PressCount 3). The buffer's ValidCount (3) is
//     used, not the description's "2 turns" — the table is the truth.
//   Type 6 Geiboriga  50000051-56  SonType 500006  "After killing an enemy,
//     increase damage dealt by 17-33% for 3 turns. Cannot be dispelled.
//     Trigger a maximum of once each battle."  Buffer 50010051 (AT513,
//     Param1 = the linked effect buffer 500100511 AT20 ValuePercent
//     17-33, ValidCount 3, AttackWay 10).
//   Type 10 Geigarig 50000091-96  SonType 500010  "30% chance to reduce
//     the target's defense by 4-9% for 3 turns when skill dealing damage."
//     Marker buffer 50010091 (AttackType 50010091, TalentEffIds 50010091)
//     -> talent-effect row 50010091 EffBufferIds [500100911] -> effect
//     buffer 500100911 (AT521, ValuePercent -4..-9, ValidCount 3,
//     Random 30, AttackWay 12).
//
// The Moer skill is claimed by the proc classifier (classifyPassiveProc:
// an AT20 Random-100 skill with an on-crit trigger phrase is an onCrit
// proc with chance 100, maxStacks = PressCount, duration = ValidCount)
// and fires through applyBattleProcPassives. The other three are resolved
// here at use time from the account's equipped weapons: the AT512 bonus
// is computed in the damage fold (it depends on the hero's live HP
// fraction), the AT513 kill bonus and the Geigarig defence break fire in
// the post-damage trigger section of tutorialBattleAttack.
const { equippedRareWeaponSkillIds } = require('./rare-weapons');

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

// Maps a rare-weapon skill to its battle kind by SonType.
const RARE_WEAPON_KIND_BY_SON_TYPE = new Map([
  [500004, 'hp-lost'],
  [500005, 'on-crit'],
  [500006, 'on-kill'],
  [500010, 'defence-break'],
]);

// Resolves the equipped rare-weapon skills to their battle descriptors.
// config: { templateRows, skillTemplates (Map), bufferRowsById (Map),
//   talentEffectRowsById (Map) }. Returns one descriptor per equipped
// skill: { skillId, sonType, kind, markerBuffer, effectBuffer }.
// effectBuffer is null when the skill's buffer chain does not resolve
// (the trigger code then skips it instead of guessing a value).
function rareWeaponBattleDescriptors(account, config = {}) {
  const skillTemplates = config.skillTemplates || new Map();
  const bufferRowsById = config.bufferRowsById || new Map();
  const talentEffectRowsById = config.talentEffectRowsById || new Map();
  const descriptors = [];
  for (const skillId of equippedRareWeaponSkillIds(account, config.templateRows || [])) {
    const skill = skillTemplates.get(skillId);
    if (!skill) continue;
    const sonType = int(skill.SonType);
    const kind = RARE_WEAPON_KIND_BY_SON_TYPE.get(sonType);
    if (!kind) continue;
    const markerBuffer = (String(skill.BufferIds || '').split(',')
      .map((entry) => int(entry))
      .filter((id) => id > 0)
      .map((id) => bufferRowsById.get(id))
      .find((row) => row)) || null;
    let effectBuffer = null;
    if (markerBuffer) {
      if (kind === 'hp-lost' || kind === 'on-kill') {
        // The marker's Param1 names the linked effect buffer.
        effectBuffer = bufferRowsById.get(int(markerBuffer.Param1)) || null;
      } else if (kind === 'defence-break') {
        // The marker's TalentEffIds names the talent-effect row whose
        // EffBufferIds names the effect buffer.
        const effectRow = talentEffectRowsById.get(int(markerBuffer.TalentEffIds));
        const effectId = effectRow
          ? (String(effectRow.EffBufferIds || '').split(',')
            .map((entry) => int(entry)).find((id) => id > 0))
          : 0;
        effectBuffer = effectId ? bufferRowsById.get(effectId) || null : null;
      }
      // 'on-crit' (Moer): the marker buffer IS the effect (AT20); the
      // proc machinery applies it, so no linked buffer is needed.
      if (kind === 'on-crit') effectBuffer = markerBuffer;
    }
    descriptors.push({ skillId, sonType, kind, markerBuffer, effectBuffer });
  }
  return descriptors;
}

// AT512 (Geiboruga): +effect% damage per HP-lost step, capped at the
// effect buffer's PressCount stacks. hpFraction is the attacker's live
// HP / max HP at cast time (0..1). Returns the percent bonus (0 when the
// descriptor is not the hp-lost kind or the chain did not resolve).
function hpLostDamageBonusPercent(descriptor, hpFraction) {
  if (!descriptor || descriptor.kind !== 'hp-lost') return 0;
  const step = Number(descriptor.markerBuffer && descriptor.markerBuffer.ValuePercent) || 10;
  const perStack = Number(descriptor.effectBuffer && descriptor.effectBuffer.ValuePercent) || 0;
  if (perStack <= 0 || step <= 0) return 0;
  const cap = Math.max(1, int(descriptor.effectBuffer.PressCount) || 10);
  const lostPercent = Math.max(0, (1 - (Number(hpFraction) || 0)) * 100);
  // The +1e-9 epsilon keeps an exact 10% boundary (0.9 HP) from floating
  // to 9.999...% and losing a stack: (1 - 0.9) * 100 is 9.999999999999998.
  const stacks = Math.min(cap, Math.floor((lostPercent + 1e-9) / step));
  return stacks * perStack;
}

module.exports = {
  RARE_WEAPON_KIND_BY_SON_TYPE,
  rareWeaponBattleDescriptors,
  hpLostDamageBonusPercent,
};
