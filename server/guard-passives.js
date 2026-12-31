'use strict';

// Guard star passives (P7, 2026-12-30) — the counterpart of the hero/pet
// passive seeding in server/index.js.
//
// ── The defect ───────────────────────────────────────────────────────────
// Every guard has 11 skill families in t_s_guardtemplate (6 actives,
// SkillType 1, UseWay 1, ranks 1-10; 5 passives, SkillType 2, UseWay 2,
// rank 1, star-gated 1-5 — 8 guards x 5 = 40 passives). A maxed guard
// learns all 11 (guard.skills). But guardBattleSkillIds() in index.js
// keeps only UseWay-1 skills, so the guard payload's `skillId` never
// contained a passive, and seedPassiveRole() — which feeds
// battlePassiveSkillEffects() from role.skillId — never saw them. The
// hero's skillId DOES carry its UseWay-2 skills (heroSkillIdsForAccount)
// and enemy heroes seed theirs from template.SkillScript, so the guard
// was the one actor whose passives never reached combat: no buff-bar
// icon, no status, no effect. The star/talent/equip attributes in
// guardBattlePayloadFor and the Talentskill percentages in
// guardComputedProperties() (power display only) were the only things
// the passives ever contributed.
//
// ── How the 40 break down (all from the bundled release data) ───────────
//   * Stat auras (folded into the payload, see guardPassiveBattleEffects):
//     AT1 PATK% (Hunter/Elven/Frost Instinct), AT3 MATK% (Cleric/Mage
//     Instinct), AT521 PDEF+MDEF% (Dwarf's Blessing, Steal), AT50 Max HP%
//     (Knight Instinct, Crusade Will, Elven/Frost Instinct 2nd buffer —
//     ValuePercent is stored NEGATED for AT50: -25 means +25% HP, the
//     same convention as the other Max-HP buffers 11911/12011), AT71 Max
//     Rage +AttackValue (Rage Aura, Awakened Mastery).
//   * Combat-mechanic passives (seeded as statuses/procs, read by the
//     battle loop): AT16 crit aura (Mage Instinct), AT20/15/14/33 procs
//     (Heart of Rage, Heart of Acuity, Sanctuary Arrow, Rejuvenation
//     Barrier, HP Regeneration, Healing Resonance — all already handled
//     by battlePassiveSkillEffects + classifyPassiveProc once seeded),
//     AT21 lifesteal (Bloodthirsty Blade), AT24 reflect (Reverse
//     Attack), AT506 execute (Deterrence), AT522 vs [Poisoned]
//     (Lethal Poison).
//   * Linked Delphic modifiers (resolved here via BufferIds ->
//     TalentEffIds -> t_s_talenteffecttemplate, the guard linkage —
//     heroes key effect rows by passive skill id directly, guards by the
//     passive's buffer id): Delphic Enhancement, Meteor erosive armor,
//     Divine Blessing, Pray, Smite, Holy Smite, Wind Mark, Poison Arrow,
//     Dwarf's Wrath, Inspire, Battle Instinct. They apply when the guard
//     casts the active skill whose SonType matches EffSkillType (Smite
//     and Inspire are post-strike triggers, EffSkillType -1/-2).
//   * Not implementable from the data (documented, not invented):
//     - Awakening Mastery AT53 (3 guards): our server has no awakening
//       decay — the guard meter only fills (+10/action) and is spent on
//       the awakening — so there is no consumption rate to reduce. The
//       passive is seeded (visible) but has no numeric effect here.
//     - Crusade Will's "+35% healing received": EN/PT/ZH descriptions
//       agree, but no buffer row implements it. It IS applied — as a
//       permanent AT14 +35 status (extraStatuses below) — because the
//       description is triply corroborated release data and AT14 is an
//       existing engine mechanic, not an invented one.
//     - The [Poisoned] DoT tick (AT501, 15% of PATK per action) now
//       has an engine: tutorialBattleAttack ticks it next to the AT305
//       bleed tick, with damagePerTick fixed at application from the
//       applying guard's PATK (tutorialSylphSkillBuffers) and +20% when
//       the poison came from the Windwhisper Ranger (Wind Mark).

const GUARD_POISON_MARKER_TEMPLATE_ID = 10060301;

// Crusade Will (10050701, Bloody Berserker star 1): the skill description
// (EN/PT/ZH agree) promises "+35% healing received" alongside the +20%
// Max HP the AT50 buffer implements. No buffer row carries the heal part,
// so it is seeded here as a permanent AT14 status — the engine's existing
// healing-received mechanic — rather than dropped silently.
const CRUSADE_WILL_SKILL_ID = 10050701;
const CRUSADE_WILL_HEAL_RECEIVED_PERCENT = 35;

// Wind Mark (10060801, Windwhisper Ranger star 2): "Increases damage
// dealt by Secret Arts by 20%". Secret Arts (奥义) is the Delphic skill
// — family 06 of the guard's Skill list. Its talent-effect row 10060802
// already carries EffDamPercent 20, so it flows through
// skillTalentEffectTotals like every other linked effect — no extra
// code path exists for it (an earlier draft added the same +20 a second
// time and would have dealt +40%). The skill id is still needed by the
// [Poisoned] tick, which applies the +20% only when the poison came
// from this guard.
const WIND_MARK_SKILL_ID = 10060801;

function parseIds(value) {
  return String(value || '').split(/[|,;]/)
    .map((entry) => Number(entry.trim()))
    .filter((id) => Number.isInteger(id) && id > 0);
}

// Learned UseWay-2 (passive) guard skills, highest rank per SonType —
// the mirror of guardBattleSkillIds() (index.js), which keeps only
// UseWay-1 actives. Star-gating is enforced by construction: a passive
// only enters guard.skills when the player learns it (guard-mastery
// skill-up checks GuardStarLimit), and the template's DefaultSkills are
// actives, so nothing here can grant a passive the guard has not earned.
function guardBattlePassiveSkillIds(guard, template, skillTemplates) {
  if (!guard) return [];
  const learnedIds = [...new Set([
    ...parseIds(guard.skills),
    ...parseIds(template && template.DefaultSkills),
  ])];
  const highestBySonType = new Map();
  for (const id of learnedIds) {
    const row = skillTemplates && skillTemplates.get(id);
    const sonType = Number(row && row.SonType) || 0;
    if (!row || Number(row.UseWay) !== 2 || sonType <= 0) continue;
    const current = highestBySonType.get(sonType);
    if (!current || Number(row.Grades) > Number(current.Grades)
      || (Number(row.Grades) === Number(current.Grades) && id > Number(current.TemplateId))) {
      highestBySonType.set(sonType, row);
    }
  }
  return [...highestBySonType.values()].map((row) => Number(row.TemplateId));
}

function bufferRowsForSkill(skill, skillBufferRowsById) {
  return parseIds(skill && skill.BufferIds)
    .map((id) => skillBufferRowsById && skillBufferRowsById.get(id))
    .filter(Boolean);
}

// Stat-aura fold for the guard payload, from the learned passives'
// buffer rows. Percentages are additive across the guard's passives
// (no guard has two buffers of the same aura type, but the sum is the
// sane behaviour if the data ever adds one). Returns the fold plus the
// description-sourced extra statuses and a per-skill audit trail.
function guardPassiveBattleEffects(passiveSkillIds, skillTemplates, skillBufferRowsById) {
  const fold = {
    phyAttackPercent: 0,
    magAttackPercent: 0,
    phyDefencePercent: 0,
    magDefencePercent: 0,
    maxHpPercent: 0,
    rageCapBonus: 0,
  };
  const extraStatuses = [];
  const detail = [];
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    if (!skill || Number(skill.UseWay) !== 2) continue;
    for (const buffer of bufferRowsForSkill(skill, skillBufferRowsById)) {
      const attackType = Number(buffer.AttackType) || 0;
      const valuePercent = Number(buffer.ValuePercent) || 0;
      const attackValue = Number(buffer.AttackValue) || 0;
      const templateId = Number(buffer.Id) || Number(buffer.TemplateId) || 0;
      let appliedAs = 'status';
      if (attackType === 1) {
        fold.phyAttackPercent += valuePercent;
        appliedAs = 'payload-phyAttack';
      } else if (attackType === 3) {
        fold.magAttackPercent += valuePercent;
        appliedAs = 'payload-magAttack';
      } else if (attackType === 521) {
        fold.phyDefencePercent += valuePercent;
        fold.magDefencePercent += valuePercent;
        appliedAs = 'payload-defence';
      } else if (attackType === 50) {
        // AT50 ValuePercent is stored negated: -25 means +25% Max HP.
        fold.maxHpPercent += -valuePercent;
        appliedAs = 'payload-maxHp';
      } else if (attackType === 71) {
        fold.rageCapBonus += attackValue;
        appliedAs = 'payload-rageCap';
      }
      detail.push({
        skillId: Number(skill.TemplateId),
        skillName: String(skill.TemplateName_en || ''),
        bufferId: templateId,
        attackType,
        valuePercent,
        attackValue,
        appliedAs,
      });
    }
    if (Number(skillId) === CRUSADE_WILL_SKILL_ID) {
      extraStatuses.push({
        templateId: Number(skill.BufferIds) || CRUSADE_WILL_SKILL_ID,
        attackType: 14,
        valuePercent: CRUSADE_WILL_HEAL_RECEIVED_PERCENT,
        sourceSkillId: CRUSADE_WILL_SKILL_ID,
        reason: 'description-only: EN/PT/ZH agree on +35% healing received, no buffer row',
      });
    }
  }
  return { fold, extraStatuses, detail };
}

// Linked talent-effect rows for a guard cast: passive skill -> BufferIds
// -> buffer row -> TalentEffIds -> t_s_talenteffecttemplate row, kept
// when EffSkillType matches the cast skill's SonType. (Heroes resolve
// the same table by passive skill id; guards resolve it by the passive's
// buffer id — the two linkages differ, which is why the hero helper
// activeSkillTalentEffectRows() finds nothing for guards.)
function guardSkillTalentEffectRows(passiveSkillIds, skillSonType, skillTemplates,
  skillBufferRowsById, talentEffectTemplateById) {
  const rows = [];
  const seen = new Set();
  const sonType = Number(skillSonType) || 0;
  if (!sonType) return rows;
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    if (!skill || Number(skill.UseWay) !== 2) continue;
    for (const buffer of bufferRowsForSkill(skill, skillBufferRowsById)) {
      for (const effectId of parseIds(buffer.TalentEffIds)) {
        const effect = talentEffectTemplateById
          && talentEffectTemplateById.get(Number(effectId));
        if (!effect || Number(effect.EffSkillType) !== sonType) continue;
        const key = Number(effect.TemplateId) || effectId;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(effect);
      }
    }
  }
  return rows;
}

// The chance a linked passive fires on the cast lives on its marker
// buffer — the buffer whose Id equals the effect row's TemplateId.
// Poison Arrow's markers carry Random 35; the Delphic markers carry
// Random 100. A missing marker means "always" (the hero path's
// respectRandom default). When the effect row itself carries
// EffCtPercent (audit Fase 2, §13), the chance comes from the row:
// 100 + EffCtPercent — Poison Arrow 10060901-03 carry -65, i.e. a 35%
// chance to apply [Poisoned] (buffer 10060301) when the guard attacks
// with Wind-Piercing / Power / Snipe Arrow, exactly the marker's
// Random 35. The row is the source of truth; the marker is the
// fallback for rows without EffCtPercent.
function guardTalentEffectTriggerChance(effectRow, skillBufferRowsById) {
  const ctPercent = Number(effectRow && effectRow.EffCtPercent) || 0;
  if (ctPercent !== 0) {
    return Math.max(0, Math.min(100, 100 + ctPercent));
  }
  const marker = skillBufferRowsById
    && skillBufferRowsById.get(Number(effectRow && effectRow.TemplateId));
  const chance = marker ? Number(marker.Random) : 100;
  return Number.isFinite(chance) && chance > 0 && chance <= 100 ? chance : 100;
}

// Deterrence (AT506): +valuePercent% damage against a target below
// Param1% of its max HP. `attackerStatuses` are the attacker's live
// statuses (attackType 506 carries thresholdPercent from the buffer's
// Param1); `targetHpFraction` is the target's current HP / max HP
// before this strike.
function guardExecuteDamageBonus(attackerStatuses, targetHpFraction) {
  let bonus = 0;
  for (const status of Array.isArray(attackerStatuses) ? attackerStatuses : []) {
    if (Number(status.attackType) !== 506) continue;
    const threshold = Number(status.thresholdPercent) || 0;
    if (threshold > 0 && Number(targetHpFraction) < threshold / 100) {
      bonus += Number(status.valuePercent) || 0;
    }
  }
  return bonus;
}

// Lethal Poison (AT522): +valuePercent% damage against a target carrying
// the [Poisoned] marker (buffer 10060301, applied by Poison Arrow).
function guardPoisonDamageBonus(attackerStatuses, targetStatuses) {
  const poisoned = (Array.isArray(targetStatuses) ? targetStatuses : [])
    .some((status) => Number(status.templateId) === GUARD_POISON_MARKER_TEMPLATE_ID);
  if (!poisoned) return 0;
  let bonus = 0;
  for (const status of Array.isArray(attackerStatuses) ? attackerStatuses : []) {
    if (Number(status.attackType) === 522) bonus += Number(status.valuePercent) || 0;
  }
  return bonus;
}

// Reflect (AT24, Reverse Attack): the percent of the damage taken that
// bounces back to the attacker, summed over the target's live AT24
// statuses. The caller applies it once per strike (no recursion: the
// reflected hit never reflects again).
function guardReflectPercent(targetStatuses) {
  let percent = 0;
  for (const status of Array.isArray(targetStatuses) ? targetStatuses : []) {
    if (Number(status.attackType) === 24) percent += Number(status.valuePercent) || 0;
  }
  return percent;
}

// Post-strike linked effects: passive skills whose talent-effect rows
// are not tied to a cast SonType — EffSkillType -1 fires after dealing
// a critical hit (Smite, guard 4 star 3: healing received -30% for 3
// rounds) and -2 fires on a hit (Inspire, guard 7 star 4: target damage
// -20%, own damage +18%). The chance is the passive's own buffer
// Random (Inspire's marker carries 30, Smite's 100). Returns
// [{ trigger: 'onCrit' | 'onHit', bufferIds, chance }] — one entry per
// trigger, with all of the trigger's buffers merged: the chance gates
// the whole passive at once (Inspire's two buffers are one 30% roll,
// not two independent rolls).
function guardOnStrikeTalentEffects(passiveSkillIds, skillTemplates,
  skillBufferRowsById, talentEffectTemplateById) {
  const byTrigger = new Map();
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    if (!skill || Number(skill.UseWay) !== 2) continue;
    const buffers = bufferRowsForSkill(skill, skillBufferRowsById);
    if (!buffers.length) continue;
    const chance = Number(buffers[0].Random) || 100;
    for (const buffer of buffers) {
      for (const effectId of parseIds(buffer.TalentEffIds)) {
        const effect = talentEffectTemplateById
          && talentEffectTemplateById.get(Number(effectId));
        if (!effect) continue;
        const triggerType = Number(effect.EffSkillType);
        if (triggerType !== -1 && triggerType !== -2) continue;
        const bufferIds = (Array.isArray(effect.EffBufferIds)
          ? effect.EffBufferIds : String(effect.EffBufferIds || '').split(','))
          .map((value) => Math.floor(Number(value) || 0)).filter((id) => id > 0);
        if (!bufferIds.length) continue;
        const trigger = triggerType === -1 ? 'onCrit' : 'onHit';
        const entry = byTrigger.get(trigger) || {
          trigger,
          bufferIds: [],
          chance: Number.isFinite(chance) && chance > 0 && chance <= 100 ? chance : 100,
        };
        for (const bufferId of bufferIds) {
          if (!entry.bufferIds.includes(bufferId)) entry.bufferIds.push(bufferId);
        }
        byTrigger.set(trigger, entry);
      }
    }
  }
  return [...byTrigger.values()];
}

module.exports = {
  GUARD_POISON_MARKER_TEMPLATE_ID,
  CRUSADE_WILL_SKILL_ID,
  CRUSADE_WILL_HEAL_RECEIVED_PERCENT,
  WIND_MARK_SKILL_ID,
  guardBattlePassiveSkillIds,
  guardPassiveBattleEffects,
  guardSkillTalentEffectRows,
  guardTalentEffectTriggerChance,
  guardExecuteDamageBonus,
  guardPoisonDamageBonus,
  guardReflectPercent,
  guardOnStrikeTalentEffects,
};
