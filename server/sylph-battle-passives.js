'use strict';

// Pet (Sylph) passive skills in battle.
//
// Two shapes of pet passive exist in the release tables, and until now
// neither was visible in a fight — and one of them did not apply at all:
//
// 1. "On act" stacking buffs (Tensão Instável 722201, Vento Espiritual
//    732201, Corpo Aquoso 714201, ...): UseWay 2 passives whose BufferIds
//    point at a combat-modifier buffer (Crit Rate, Block Rate, Damage
//    Taken, ...). The description says "Ao agir, ... por 3 turnos,
//    acumula até 3 vezes" — on acting, gain one stack for 3 turns, up to
//    3 stacks. They never reached battle: battlePassiveSkillEffects only
//    ever sees a role's skillId list (the pet's default attacks), never
//    the pet's learned passives, and passiveSkillStatBonuses only reads
//    t_s_skillpropertytemplate rows, where these skills have none. So
//    Tensão Instável did nothing at all — no crit bonus, no buff icon.
//    resolveSylphOnActPassives() turns each such passive into a trigger
//    descriptor; applySylphOnActStacks() applies one stack per hero/pet
//    action (server status + client buffer, pressedNum = stack count).
//
// 2. "When active" auras (Salpico de Relâmpago 7036001, Fúria de Fogo
//    701101, ...): UseWay 2 passives with NO BufferIds whose effect is a
//    t_s_skillpropertytemplate percent bonus (ATK +3% / +5%, ...). Those
//    DO apply — passiveSkillStatBonuses folds them into the hero's battle
//    stats through sylphPassiveStatValues — but nothing shows them: there
//    is no buffer row of their own to display. resolveSylphWhenActiveAuras()
//    emits a display-only client buffer (a generic permanent +X% damage
//    row with the attack icon) so the aura is visible in the battle buff
//    bar from the first turn. Display-only on purpose: the +X% already
//    rides in the hero's stats, so the aura carries no server-side status
//    and the bonus is never applied twice.
//
// Everything here is pure: tables are passed in, nothing is read from
// globals, so the behaviour is unit-testable without booting the server.

const LOCAL_BATTLE_PLAYER_HERO_ID = 1;

// Buff-bar visibility (see battle-buff-visibility.js): the client only
// lists buffers with currentTurn > 0. These auras used to be sent with
// curTurn: -1, so they were present in the BattlePrepareMsg packet but
// never rendered. They are permanent, so the remaining-turn display is
// the 99-turn sentinel.
const { PERMANENT_BUFF_TURNS, clientBufferCountWay } = require('./battle-buff-visibility');

// Combat-modifier buffer types the battle engine reads from
// activeSkillBuffers (see server/combat-mechanics.js,
// tutorialSylphSkillBuffers and damageTakenPercentForTarget):
// 15 Damage Taken, 16 Crit Rate, 17 Crit DMG, 20 Damage Dealt,
// 31 Chance of Receiving Crit Hit, 43 Block Rate. 16/31/43 are
// AttackValue-based, 15/17/20 are ValuePercent-based.
const ON_ACT_MODIFIER_ATTACK_TYPES = new Set([15, 16, 17, 20, 31, 43]);

// "Ao agir" / "Upon action" — the trigger wording on the skill's own
// description (checked in Portuguese and English). "A cada ação" /
// "upon each action" (Fire's Might 705201) and "when taking action"
// (Spirit of Wind 732201's English text) are the same trigger with
// different wording — the bare "upon action" pattern misses them, and
// the skill then fell through every resolver.
const ON_ACT_DESCRIPTION = /\bao agir\b|\bupon action\b|\bupon each action\b|\ba cada ação\b|\bwhen taking action\b/i;
// "inimigo" / "enemy" as the effect's target: those passives debuff a
// random enemy (Demência 741201, Alma Radiante 749201) and must never be
// applied to the hero. They need enemy targeting, which this module does
// not do; they are skipped, not misapplied.
// A "% de chance" / "% chance" trigger is not deterministic (Inspiração
// 10081001, Pedra Estelar 50000081, ...): applying it on every action
// would turn a 30%/50% roll into a 100% one. Those are skipped too; a
// chance roll belongs in the trigger itself, not in this resolver.
const ENEMY_TARGET_DESCRIPTION = /\binimigo\b|\benemy\b/i;
const CHANCE_TRIGGER_DESCRIPTION = /% de chance|% chance/i;
// "quando ativo" / "when active" — the aura wording.
const WHEN_ACTIVE_DESCRIPTION = /\bquando ativo\b|\bwhen active\b/i;
// A combat-event trigger ("when dealing/taking/blocking damage", "on
// crit", "when attacked"): the passive fires on that event, it is not a
// permanent bonus. Those belong in the proc resolver
// (resolveSylphProcPassives in battle-proc-passives.js), not in the
// permanent resolver — applying one permanently would grant e.g.
// Redeeming Light's -10% received-crit on every turn instead of only
// after a block.
const PROC_TRIGGER_DESCRIPTION = /when (dealing|taking|blocking|landing|launching)|on crit|when crit|when attacked|when blocking|ao causar|ao sofrer|ao bloquear|quando atacado/i;

// Generic permanent damage-buff rows used as the visible face of a
// "when active" ATK aura, keyed by the ATK percent the aura grants.
// 80202 is "DANO +{ValuePercent}%" (3%, icon /buff_atk.png); 40703001
// is "[DMG +5%]" (icon /buff_atk.png). The name says DMG rather than
// ATK because no +X% ATK buffer row exists; the magnitude is exact and
// the effect really is +X% attack, which lands as +X% damage. Only ATK
// auras are displayed: DEF/HP auras have no honest damage-row face, so
// they keep applying silently through the stats.
// The 3% face used to be 50000001 — same AttackType 20 and AttackValue 3,
// but ValuePercent 2, so the client rendered "DANO +2%" for a +3% aura
// (Diego's report, 2026-12-30: "essa de 2% veio de onde?"). 80202 is
// the buffer of Cosmos skill 80202, but Cosmos buffers are hidden from
// battle since 0b24544, so it never collides with a live Cosmos icon.
const WHEN_ACTIVE_AURA_BUFFER_BY_ATK_PERCENT = new Map([
  [3, 80202],
  [5, 40703001],
]);

function integerList(value) {
  return String(value || '').split(/[|,;]/)
    .map((entry) => Number(entry))
    .filter((id) => Number.isInteger(id) && id > 0);
}

function skillDescription(skill) {
  return `${String((skill && skill.Description_pt) || '')} ${String((skill && skill.Description_en) || '')}`;
}

// The active battle Sylph's learned passive skills: the template
// follow-skills plus the learned (change) skills that are passives
// (UseWay 2). Active change-skills (UseWay 1) are the morph bar, not
// passives, and are excluded.
function sylphPassiveSkillIds(pet, skillTemplates) {
  const followSkills = integerList(pet && pet.followSkills);
  const changeSkills = integerList(pet && pet.changeSkills);
  const passiveChangeSkills = changeSkills.filter((id) => {
    const skill = skillTemplates && skillTemplates.get(id);
    return skill && Number(skill.UseWay) === 2;
  });
  return [...new Set([...followSkills, ...passiveChangeSkills])];
}

// "On act" stacking triggers for the pet's passives. One descriptor per
// distinct buffer template: the stack cap is the buffer's PressCount
// (Tensão Instável: 3), the duration is its ValidCount (3 rounds), the
// per-stack value is its AttackValue (types 16/31/43) or ValuePercent
// (types 15/17/20). The server status targets the hero; the client
// buffer is sourced from the pet so the buff bar attributes it to the
// pet. Enemy-targeted passives are skipped.
function resolveSylphOnActPassives(passiveSkillIds, {
  skillTemplates,
  bufferRowsById,
  sourceId = 0,
  targetId = LOCAL_BATTLE_PLAYER_HERO_ID,
} = {}) {
  const triggers = [];
  const seenTemplates = new Set();
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId) || 0);
    if (!skill || Number(skill.UseWay) !== 2) continue;
    if (!ON_ACT_DESCRIPTION.test(skillDescription(skill))) continue;
    if (ENEMY_TARGET_DESCRIPTION.test(skillDescription(skill))) continue;
    if (CHANCE_TRIGGER_DESCRIPTION.test(skillDescription(skill))) continue;
    for (const templateId of integerList(skill.BufferIds)) {
      if (seenTemplates.has(templateId)) continue;
      const template = bufferRowsById && bufferRowsById.get(templateId);
      if (!template) continue;
      const attackType = Number(template.AttackType) || 0;
      if (!ON_ACT_MODIFIER_ATTACK_TYPES.has(attackType)) continue;
      // The buffer's own TargetType must be the caster (2): a buffer
      // aimed elsewhere is not a self-buff, whatever the skill text says.
      if (Number(template.TargetType) !== 2) continue;
      seenTemplates.add(templateId);
      const valueAdd = [16, 31, 43].includes(attackType)
        ? Number(template.AttackValue) || 0 : 0;
      const valuePercent = [15, 17, 20].includes(attackType)
        ? Number(template.ValuePercent) || 0 : 0;
      if (!valueAdd && !valuePercent) continue;
      triggers.push({
        skillId: Number(skillId),
        templateId,
        attackType,
        valueAdd,
        valuePercent,
        maxStacks: Math.max(1, Number(template.PressCount) || 1),
        durationRounds: Math.max(1, Number(template.ValidCount) || 1),
        attackWay: Number(template.AttackWay) || 1,
        countWay: Number(template.CountWay) || 0,
        sourceId: Number(sourceId) || 0,
        targetId: Number(targetId) || LOCAL_BATTLE_PLAYER_HERO_ID,
      });
    }
  }
  return triggers;
}

// Display-only auras for the pet's "when active" ATK passives. The aura
// is honest only when the property bonus is Attack (+MagicAttack, same
// percent) and nothing else: DEF/HP auras have no damage-row face and
// are left invisible rather than mislabelled. Returns BattlePrepareMsg
// client-buffer entries (same shape as battlePassiveSkillEffects'
// clientBuffers): permanent, so the client shows them for the whole
// fight. No server-side status is produced — the percent already rides
// in the hero's stats through passiveSkillStatBonuses.
function resolveSylphWhenActiveAuras(passiveSkillIds, {
  skillTemplates,
  propertyRows,
  sourceId = 0,
  targetId = LOCAL_BATTLE_PLAYER_HERO_ID,
} = {}) {
  const properties = new Map((Array.isArray(propertyRows) ? propertyRows : [])
    .map((row) => [Number(row.TemplateId), row])
    .filter(([id]) => id > 0));
  const auras = [];
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId) || 0);
    if (!skill || Number(skill.UseWay) !== 2) continue;
    if (String(skill.BufferIds || '').trim()) continue;
    if (!WHEN_ACTIVE_DESCRIPTION.test(skillDescription(skill))) continue;
    const property = properties.get(Number(skillId));
    if (!property || Number(property.AddType) !== 0) continue;
    const attackPercent = Number(property.Attack) || 0;
    const magicAttackPercent = Number(property.MagicAttack) || 0;
    if (!attackPercent || attackPercent !== magicAttackPercent) continue;
    const otherPercent = ['Defence', 'MagicDefence', 'Live', 'Power', 'Agility',
      'Intellect', 'Captain', 'Physique', 'ForceHit', 'Parry', 'Conat',
      'DefensePenetration', 'CriticalResistance', 'ParryPenetration', 'ReduceResi',
      'FireResi', 'WaterResi', 'WindResi', 'ElectResi', 'DarkResi', 'LightResi']
      .some((key) => Number(property[key]) || 0);
    if (otherPercent) continue;
    const templateId = WHEN_ACTIVE_AURA_BUFFER_BY_ATK_PERCENT.get(attackPercent);
    if (!templateId) continue;
    auras.push({
      bufferId: templateId,
      templateId,
      sourceId: Number(sourceId) || 0,
      targetId: Number(targetId) || LOCAL_BATTLE_PLAYER_HERO_ID,
      curTurn: PERMANENT_BUFF_TURNS,
      execFrame: 0,
      seeType: 1,
      exeWay: 1,
      pressedNum: 1,
      damage: [],
      maxTurn: -1,
      unSkillIds: [],
      isPermanent: true,
      curRound: -1,
      maxRound: -1,
      level: 1,
    });
  }
  return auras;
}

// Permanent flat passives (Maestria do Trovão 724201: Crit Rate +15%,
// permanent). These are UseWay-2 skills that are NONE of the other
// shapes: not "on act" stackers (Tensão Instável), not "when active"
// auras (Rugido, Salpico — property-based, no BufferIds), not chance
// procs (Campo Estático, Eletronavalha — handled by the proc paths).
// Their buffers are permanent combat modifiers on the caster (Random
// 100, ValidCount -1) and were never applied anywhere: the
// battlePassiveSkillEffects seeder only sees the pet's default skills,
// and the on-act/aura resolvers both skip them. Returns server statuses
// (permanent, read by battleCombatModifiers / the damage path, with the
// hero as both source and target — the only shape every reader accepts)
// plus permanent client buffers for the buff bar. Buffers with a
// property-template row are skipped: the property bonus already rides
// in the hero's stats through passiveSkillStatBonuses, and applying the
// buffer too would double it.
// TargetType is NOT a self/enemy discriminator in this data: the
// permanent masteries split across TT1 (Spirit Fire Mastery 706301,
// Master of Water 715201, Master of Wind 733201, Abyssal Shield
// 740201) and TT2 (Master of Thunder 724201), all self-buffs. The
// discriminator is AttackData 2 (enemy-targeted) plus the skill text
// naming an enemy — and a combat-event trigger phrase, which marks a
// proc (Redeeming Light 754501, "when blocking"), not a permanent.
function resolveSylphPermanentPassives(passiveSkillIds, {
  skillTemplates,
  bufferRowsById,
  propertyRows,
  sourceId = 0,
  targetId = LOCAL_BATTLE_PLAYER_HERO_ID,
} = {}) {
  const properties = new Set((Array.isArray(propertyRows) ? propertyRows : [])
    .map((row) => Number(row.TemplateId)).filter((id) => id > 0));
  const statuses = [];
  const clientBuffers = [];
  const seenTemplates = new Set();
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId) || 0);
    if (!skill || Number(skill.UseWay) !== 2) continue;
    if (ON_ACT_DESCRIPTION.test(skillDescription(skill))) continue;
    if (CHANCE_TRIGGER_DESCRIPTION.test(skillDescription(skill))) continue;
    if (PROC_TRIGGER_DESCRIPTION.test(skillDescription(skill))) continue;
    if (ENEMY_TARGET_DESCRIPTION.test(skillDescription(skill))) continue;
    if (properties.has(Number(skillId))) continue;
    for (const templateId of integerList(skill.BufferIds)) {
      if (seenTemplates.has(templateId)) continue;
      const template = bufferRowsById && bufferRowsById.get(templateId);
      if (!template) continue;
      const attackType = Number(template.AttackType) || 0;
      if (!ON_ACT_MODIFIER_ATTACK_TYPES.has(attackType)) continue;
      // AttackData 2 is enemy-targeted (a debuff on the target); a
      // permanent self-buff is AttackData 1 whatever its TargetType.
      if (Number(template.AttackData) === 2) continue;
      // A Random below 100 is a chance proc, not a permanent bonus.
      if (Number(template.Random) < 100) continue;
      seenTemplates.add(templateId);
      const valueAdd = [16, 31, 43].includes(attackType)
        ? Number(template.AttackValue) || 0 : 0;
      const valuePercent = [15, 17, 20].includes(attackType)
        ? Number(template.ValuePercent) || 0 : 0;
      if (!valueAdd && !valuePercent) continue;
      statuses.push({
        templateId,
        sourceId: Number(targetId) || LOCAL_BATTLE_PLAYER_HERO_ID,
        targetId: Number(targetId) || LOCAL_BATTLE_PLAYER_HERO_ID,
        attackType,
        valuePercent,
        ...(valueAdd ? { valueAdd } : {}),
        expiresRound: Number.MAX_SAFE_INTEGER,
        permanent: true,
      });
      const countWay = clientBufferCountWay(template);
      clientBuffers.push({
        bufferId: templateId,
        templateId,
        sourceId: Number(sourceId) || 0,
        targetId: Number(targetId) || LOCAL_BATTLE_PLAYER_HERO_ID,
        curTurn: PERMANENT_BUFF_TURNS,
        execFrame: 0,
        seeType: 1,
        exeWay: 1,
        pressedNum: 1,
        damage: [],
        maxTurn: -1,
        unSkillIds: [],
        isPermanent: true,
        curRound: countWay,
        maxRound: countWay,
        level: 1,
      });
    }
  }
  return { statuses, clientBuffers };
}

// Apply one stack of each on-act trigger to the hero, after the hero (or
// the pet) has acted. The triggering action itself does NOT benefit —
// the stacks are added after damage is resolved, so the next action
// reads them through battleCombatModifiers / damageTakenPercentForTarget.
// At the cap, the oldest stack's expiry is refreshed instead of adding
// a fourth, so the buff survives while the hero keeps acting and drops
// `durationRounds` after the last action. Returns the client-buffer
// entries for this action's AttackOrderMsg (pressedNum = stack count
// after applying), so both the acting player's client and — through the
// shared attack order — the PvP opponent's client render the stacks.
//
// Server statuses carry sourceId = the hero: the damage path's type-20
// filter only counts statuses whose sourceId is the attacker, while the
// crit/block readers filter by targetId, so the hero as both source and
// target is the only shape every reader accepts. The client buffer keeps
// sourceId = the pet, so the buff bar attributes the stacks to the pet.
function applySylphOnActStacks(battle, triggers) {
  const round = Math.max(0, Number(battle && battle.round) || 0);
  const clientBuffers = [];
  if (!battle || !Array.isArray(triggers) || !triggers.length) return clientBuffers;
  battle.activeSkillBuffers = Array.isArray(battle.activeSkillBuffers)
    ? battle.activeSkillBuffers : [];
  for (const trigger of triggers) {
    const templateId = Number(trigger.templateId) || 0;
    const targetId = Number(trigger.targetId) || LOCAL_BATTLE_PLAYER_HERO_ID;
    if (!templateId) continue;
    const live = battle.activeSkillBuffers.filter((entry) => Number(entry.templateId) === templateId
      && Number(entry.targetId) === targetId
      && Number(entry.expiresRound) >= round);
    // Drop expired stacks of this buff so the list does not grow stale.
    if (live.length !== battle.activeSkillBuffers.length) {
      battle.activeSkillBuffers = battle.activeSkillBuffers.filter((entry) => !(
        Number(entry.templateId) === templateId
        && Number(entry.targetId) === targetId
        && Number(entry.expiresRound) < round
      ));
    }
    const maxStacks = Math.max(1, Number(trigger.maxStacks) || 1);
    const durationRounds = Math.max(1, Number(trigger.durationRounds) || 1);
    let stacks = live.length;
    // The client shows ONE icon per (template, target) with pressedNum =
    // the live stack count, so the buffer id is the template id (stable
    // across actions): a per-action id would pile up a duplicate icon per
    // action instead of updating the one entry (see
    // battle-buff-visibility.js). The newest stack's remaining turns and
    // the live count are refreshed by battleClientBufferSync.
    const stackBufferId = templateId;
    const stackCountWay = clientBufferCountWay({ CountWay: trigger.countWay });
    if (stacks >= maxStacks) {
      const oldest = [...live].sort((a, b) => Number(a.expiresRound) - Number(b.expiresRound))[0];
      if (oldest) oldest.expiresRound = round + durationRounds - 1;
    } else {
      const status = {
        templateId,
        sourceId: targetId,
        targetId,
        attackType: Number(trigger.attackType) || 0,
        expiresRound: round + durationRounds - 1,
        clientBufferId: stackBufferId,
        clientMaxTurn: durationRounds,
        clientCountWay: stackCountWay,
        clientExeWay: Number(trigger.attackWay) || 1,
        clientPressedNum: live.length + 1,
      };
      if (Number(trigger.valueAdd)) status.valueAdd = Number(trigger.valueAdd);
      if (Number(trigger.valuePercent)) status.valuePercent = Number(trigger.valuePercent);
      battle.activeSkillBuffers.push(status);
      stacks = live.length + 1;
    }
    clientBuffers.push({
      bufferId: stackBufferId,
      templateId,
      sourceId: Number(trigger.sourceId) || 0,
      targetId,
      curTurn: durationRounds,
      execFrame: 0,
      seeType: 0,
      exeWay: Number(trigger.attackWay) || 1,
      pressedNum: stacks,
      damage: [],
      maxTurn: durationRounds,
      unSkillIds: [],
      isPermanent: false,
      curRound: stackCountWay,
      maxRound: stackCountWay,
      level: 1,
    });
  }
  return clientBuffers;
}

module.exports = {
  LOCAL_BATTLE_PLAYER_HERO_ID,
  ON_ACT_MODIFIER_ATTACK_TYPES,
  WHEN_ACTIVE_AURA_BUFFER_BY_ATK_PERCENT,
  sylphPassiveSkillIds,
  resolveSylphOnActPassives,
  resolveSylphWhenActiveAuras,
  resolveSylphPermanentPassives,
  applySylphOnActStacks,
};
