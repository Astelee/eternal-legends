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
//     Instinct), AT521 PDEF+MDEF% (Dwarf's Blessing — Steal is a 30%
//     chance proc, not a permanent aura; see the fold's proc skip),
//     AT50 Max HP% (Knight Instinct, Crusade Will, Elven/Frost Instinct 2nd buffer —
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

const { classifyPassiveProc } = require('./battle-proc-passives');
const { clientBufferCountWay } = require('./battle-buff-visibility');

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
      // Chance-based procs are NOT permanent auras: they roll on their
      // trigger and last ValidCount turns. Steal 10070901 (Ice Dwarf,
      // AT521, Random 30) used to fall through here and fold +31% DEF
      // permanently — the proc never fired and the guard was over-buffed
      // (audit Fase 3, §5). The proc path (battlePassiveSkillEffects +
      // applyBattleProcPassives) owns it now; the fold skips it.
      if (classifyPassiveProc({ skill, template: buffer })) {
        detail.push({
          skillId: Number(skill.TemplateId),
          skillName: String(skill.TemplateName_en || ''),
          bufferId: templateId,
          attackType,
          valuePercent,
          attackValue,
          appliedAs: 'proc',
        });
        continue;
      }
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

// ── Talentskill mastery (audit Fase 3, §5) ─────────────────────────────
// The guard talent rows (t_s_guardtalent) grant one Mastery Skill per
// talent level 5/10/15/20/25/30 (Talentskill column, 6 skills per guard,
// 48 in the bundled tables — guards 1-8; guard 9 has no template, so
// its 5 skills are unreachable). They are UseWay-2 skills, but they are
// neither star passives (guardBattlePassiveSkillIds drops them — they
// are not in the template's Skill families) nor actives
// (guardBattleSkillIds drops them), so before this fix they never
// reached battle at all: the only place they appeared was the power
// display, and there talentBuffs is keyed by AttackType (1/2/3/50...)
// but read for types 6-13, so they contributed 0 even there.
//
// Architecture (deliberately NOT routed through passiveSkillIds):
// routing mastery through battlePassiveSkillEffects would seed the
// crit-DMG tiers as unconditional damage (the AT20 buffers carry no
// crit gate in their fields) and would expose the -2 effect rows to
// guardOnStrikeTalentEffects (10160400 would be filtered as a no-op,
// 10180200 would roll as a 100% on-hit proc on the struck enemy instead
// of a 30% on-act proc on a random ally). A dedicated resolver keeps
// those quirks out of the shared code.
//
// Tier semantics come from the buffers' CoverType: a tier whose
// CoverType names another buffer of the same family REPLACES it — only
// the highest value applies (AT502 -10/-20/-30, AT503 10/20/30, AT508
// 20/40/60, AT20 crit-DMG 10/20/30, [Inspire] 5/10/15%). Buffers that
// cover only themselves are independent and sum (Ice Dwarf AT14:
// three +20% tiers = +60% healing received; Ranger poison: two +20%
// ranks = +40% tick damage).

// Talentskill ids learned at the guard's talent level
// (TalentLevel <= talentLv), in skill-id order.
function guardTalentMasterySkillIds(guard, talentRows) {
  const guardId = Number(guard && guard.guardId) || 0;
  const talentLv = Number(guard && guard.talentLv) || 0;
  if (!guardId || !Array.isArray(talentRows)) return [];
  return talentRows
    .filter((row) => Number(row.GuardId) === guardId
      && Number(row.TalentLevel) <= talentLv
      && Number(row.Talentskill) > 0)
    .map((row) => Number(row.Talentskill))
    .sort((a, b) => a - b);
}

// Effect magnitude inside one CoverType group: the highest tier wins.
// AT50 is stored negated (-5 = +5% HP), so its magnitude is -VP;
// crit rate / rage cap ride on AttackValue.
function masteryEffectMagnitude(attackType, valuePercent, attackValue) {
  if (attackType === 16 || attackType === 71) return attackValue;
  // Percent types: the strongest tier wins, and the sign is the
  // direction (AT502 damage reduction is stored negative: -30 is
  // stronger than -10), so magnitude is the absolute value.
  return Math.abs(valuePercent);
}

// The mastery battle effects: a stat-aura fold (same shape as
// guardPassiveBattleEffects, merged into the payload fold by the
// caller), permanent extra statuses (seeded by seedPassiveRole with
// valueAdd / thresholdPercent / onlyOnCrit carried through), and the
// [Poisoned] tick bonus (EffBufferType 501 rows — the Ranger's
// "Increase damage dealt by [Poisoned] by 20%", EffBuffPercent 20 per
// rank). The [Inspire] mastery is NOT here: it is a proc, resolved by
// guardTalentMasteryInspireProc below.
function guardTalentMasteryBattleEffects(masterySkillIds, skillTemplates,
  skillBufferRowsById, talentEffectTemplateById) {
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
  let poisonBonusPercent = 0;
  // Highest tier per (attackType, CoverType) group.
  const winners = new Map();
  for (const skillId of Array.isArray(masterySkillIds) ? masterySkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    if (!skill || Number(skill.UseWay) !== 2) continue;
    const description = [
      skill.Description_en, skill.Description_pt, skill.TemplateName_en,
    ].filter((value) => typeof value === 'string' && value.length)
      .join(' ').toLowerCase();
    for (const buffer of bufferRowsForSkill(skill, skillBufferRowsById)) {
      const attackType = Number(buffer.AttackType) || 0;
      const valuePercent = Number(buffer.ValuePercent) || 0;
      const attackValue = Number(buffer.AttackValue) || 0;
      const templateId = Number(buffer.Id) || Number(buffer.TemplateId) || 0;
      // Marker buffers (AttackType = the skill's own id, e.g. 10160400 /
      // 10180200) link to talent-effect rows instead of carrying a
      // status: a 501 row is the [Poisoned] tick bonus, a -2 row with
      // EffBufferIds is the [Inspire] proc (handled by its own
      // resolver — never routed through guardOnStrikeTalentEffects).
      if (attackType >= 10000000) {
        for (const effectId of parseIds(buffer.TalentEffIds)) {
          const effect = talentEffectTemplateById
            && talentEffectTemplateById.get(Number(effectId));
          if (!effect) continue;
          if (Number(effect.EffBufferType) === 501
            && Number(effect.EffBuffPercent) > 0) {
            poisonBonusPercent += Number(effect.EffBuffPercent);
            detail.push({
              skillId: Number(skill.TemplateId),
              skillName: String(skill.TemplateName_en || ''),
              bufferId: templateId,
              attackType,
              valuePercent,
              attackValue,
              appliedAs: 'poison-tick-bonus',
            });
          } else {
            detail.push({
              skillId: Number(skill.TemplateId),
              skillName: String(skill.TemplateName_en || ''),
              bufferId: templateId,
              attackType,
              valuePercent,
              attackValue,
              appliedAs: 'inspire-proc',
            });
          }
        }
        continue;
      }
      const coverType = Number(buffer.CoverType) || templateId;
      const key = `${attackType}:${coverType}`;
      const candidate = {
        skillId: Number(skill.TemplateId),
        skillName: String(skill.TemplateName_en || ''),
        bufferId: templateId,
        attackType,
        valuePercent,
        attackValue,
        thresholdPercent: Number(buffer.Param1) || 0,
        // "Critical DMG increase" (Hunter/Mage AT20 tiers): the buffer
        // says AT20 (damage dealt %) but every description says critical
        // damage — the parallel Ranger skill 10160200 uses AT17 for the
        // same text. The bonus applies only on a crit (onlyOnCrit),
        // never as a flat +30% on every strike.
        onlyOnCrit: attackType === 20 && /crit/i.test(description),
        magnitude: masteryEffectMagnitude(attackType, valuePercent, attackValue),
      };
      const current = winners.get(key);
      if (!current || candidate.magnitude > current.magnitude) {
        winners.set(key, candidate);
      }
    }
  }
  for (const winner of winners.values()) {
    const { attackType, valuePercent, attackValue } = winner;
    let appliedAs = 'status';
    if (attackType === 1) {
      fold.phyAttackPercent += valuePercent;
      appliedAs = 'payload-phyAttack';
    } else if (attackType === 3) {
      fold.magAttackPercent += valuePercent;
      appliedAs = 'payload-magAttack';
    } else if (attackType === 2) {
      fold.phyDefencePercent += valuePercent;
      appliedAs = 'payload-phyDefence';
    } else if (attackType === 4) {
      fold.magDefencePercent += valuePercent;
      appliedAs = 'payload-magDefence';
    } else if (attackType === 521) {
      fold.phyDefencePercent += valuePercent;
      fold.magDefencePercent += valuePercent;
      appliedAs = 'payload-defence';
    } else if (attackType === 50) {
      fold.maxHpPercent += -valuePercent;
      appliedAs = 'payload-maxHp';
    } else if (attackType === 71) {
      fold.rageCapBonus += attackValue;
      appliedAs = 'payload-rageCap';
    } else if (attackType === 14 || attackType === 16 || attackType === 17
      || attackType === 20 || attackType === 502 || attackType === 503
      || attackType === 508) {
      const status = {
        templateId: winner.bufferId,
        attackType,
        valuePercent,
        sourceSkillId: winner.skillId,
      };
      if (attackType === 16) status.valueAdd = attackValue;
      if (attackType === 503) status.thresholdPercent = winner.thresholdPercent;
      if (winner.onlyOnCrit) status.onlyOnCrit = true;
      extraStatuses.push(status);
    } else {
      appliedAs = 'unhandled';
    }
    detail.push({ ...winner, appliedAs });
  }
  return { fold, extraStatuses, detail, poisonBonusPercent };
}

// The Frost Leopardman's [Inspire] mastery (10180200/10180400/10180600):
// "When taking action, there is a 30% chance to apply [Inspire] to a
// random ally. [Inspire] increases the target's damage dealt by 5% for
// 2 turns" — the 30% lives on the [Inspire] buffer's Random, the value
// (5/10/15%) on its ValuePercent, the duration (2) on its ValidCount,
// and the highest rank replaces the lower ones (CoverType 10180201).
// Returns the proc descriptor for the highest learned rank (or null),
// in the battle-proc-passives shape (trigger onAct, target randomAlly);
// the caller stamps ownerLivingId when it joins battle.procPassives.
function guardTalentMasteryInspireProc(masterySkillIds, skillTemplates,
  skillBufferRowsById, talentEffectTemplateById) {
  // The three ranks share the [Inspire] name, but only the base skill
  // (10180200) carries the full mechanic text — "When taking action,
  // there is a 30% chance to apply [Inspire] to a random ally" — while
  // ranks 4/6 only say "Damage buff from [Inspire] increased to 10/15%".
  // So the family is identified by [Inspire] in the description, the
  // trigger/target are read from the family text, and the value comes
  // from the highest rank's [Inspire] buffer (CoverType 10180201).
  const candidates = [];
  let trigger = null;
  let target = null;
  for (const skillId of Array.isArray(masterySkillIds) ? masterySkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId));
    if (!skill || Number(skill.UseWay) !== 2) continue;
    const description = [
      skill.Description_en, skill.Description_pt, skill.TemplateName_en,
    ].filter((value) => typeof value === 'string' && value.length)
      .join(' ').toLowerCase();
    if (!/inspire/i.test(description)) continue;
    if (/taking action/i.test(description)) trigger = 'onAct';
    if (/random ally/i.test(description)) target = 'randomAlly';
    for (const buffer of bufferRowsForSkill(skill, skillBufferRowsById)) {
      for (const effectId of parseIds(buffer.TalentEffIds)) {
        const effect = talentEffectTemplateById
          && talentEffectTemplateById.get(Number(effectId));
        if (!effect) continue;
        for (const inspireBufferId of parseIds(effect.EffBufferIds)) {
          const inspire = skillBufferRowsById
            && skillBufferRowsById.get(Number(inspireBufferId));
          if (!inspire || Number(inspire.AttackType) !== 20) continue;
          const chance = Number(inspire.Random) || 0;
          if (!(chance > 0 && chance < 100)) continue;
          candidates.push({
            skillId: Number(skill.TemplateId),
            templateId: Number(inspire.Id) || Number(inspire.TemplateId) || 0,
            chance,
            durationRounds: Math.max(1, Number(inspire.ValidCount) || 1),
            maxStacks: 1,
            attackType: 20,
            valuePercent: Number(inspire.ValuePercent) || 0,
            valueAdd: 0,
            isSpeed: /speed/i.test(String(inspire.BufferName_en || '')),
            countWay: clientBufferCountWay(inspire),
          });
        }
      }
    }
  }
  if (!candidates.length || !trigger || !target) return null;
  let best = candidates[0];
  for (const candidate of candidates) {
    if (candidate.valuePercent > best.valuePercent) best = candidate;
  }
  return { ...best, trigger, target };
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
// Wind Mark detonation bonus (AT519, audit Fase 3, §5): the linked row
// 10060802 (Wind Mark, guard 6 star 2) carries EffBufferType 519 /
// EffBuffPercent 20 — "increases the detonation damage by 20%". The
// cast path resolves the rows for the cast's SonType
// (guardSkillTalentEffectRows, chance-filtered); this sums the 519
// bonus over them. Fase 1 applied the base 19% detonation but not the
// bonus — its comment said the bonus "needs the marker status seeded
// on the attacker"; the effect row IS the marker, no status is needed.
// A cast with no 519 row (any other guard, or Wind Mark unlearned)
// returns 0.
function guardDetonationBonusPercent(guardTalentEffectRows) {
  let bonus = 0;
  for (const row of Array.isArray(guardTalentEffectRows) ? guardTalentEffectRows : []) {
    if (Number(row.EffBufferType) === 519) bonus += Number(row.EffBuffPercent) || 0;
  }
  return bonus;
}

// The AT519 detonation damage itself: stacks x detonatePercent% of the
// strike damage, times (1 + bonusPercent/100) for the Wind Mark bonus
// above. Floor 1 — a detonation always deals at least 1 (it is TRUE
// damage: no mitigation, block, resistance or strike ceiling).
function poisonDetonationDamage(stacks, detonatePercent, strikeDamage, bonusPercent = 0) {
  return Math.max(1, Math.floor(
    Math.max(0, Number(stacks) || 0) * (Number(detonatePercent) || 0) / 100
    * Math.max(0, Number(strikeDamage) || 0)
    * (1 + (Number(bonusPercent) || 0) / 100)));
}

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
  guardTalentMasteryBattleEffects,
  guardTalentMasteryInspireProc,
  guardTalentMasterySkillIds,
  guardExecuteDamageBonus,
  guardPoisonDamageBonus,
  guardDetonationBonusPercent,
  poisonDetonationDamage,
  guardReflectPercent,
  guardOnStrikeTalentEffects,
};
