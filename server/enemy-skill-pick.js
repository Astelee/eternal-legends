'use strict';

// Enemy active-skill picking (Diego's audit, 2026-12-30): why do monsters
// only ever use their basic attack?
//
// Root cause (proven against the release data, not assumed): the skill
// picker in tutorialBattleAttack built an enemy's whole skill list as
// `[attackerTemplate.DefaultSkill]` — one skill, always the basic attack
// (or, for pawns like Acas, the DefaultSkill itself when it is a UseWay-1
// special, e.g. 60515 at 400%). Nothing ever read the other skills a
// template carries.
//
// What the data actually registers (swept 2026-12-30):
//  - Pawn templates (t_s_pawntemplate, 1,416 rows): the ONLY combat skill
//    field is DefaultSkill. HeroSkill is empty on every row; HighSkill /
//    DefaultSpecialTemps are the army-troop specials, not battle skills.
//    So for pawns there is nothing else to use — the fix changes nothing
//    for them.
//  - Hero-template bosses (t_s_herotemplate, 423 templates used as
//    campaign enemies): SkillScript holds ONLY UseWay-2 passives (31
//    entries, all Cylon-family Symbiosis 65998 / immunities 65999-66000).
//    No campaign boss registers a UseWay-1 active, so the fix changes
//    nothing for them either — including the Cylon (3141/3142), whose only
//    attack is DefaultSkill 10000 (100%). Its passives are a separate
//    workstream (immunities; the Symbiosis revive 65998 was removed
//    2026-12-30, so the skill is now a passive with no combat effect).
//  - King Tower bot defenders: their battle shell is a class template
//    (1/2/3) whose SkillScript IS the class actives — Slasher 10711 /
//    Ultimate Slasher 10811, Arrow Strike 20711 / Multi-shot 20811,
//    Lightning Bolt 30711 / Rain of Fire 30811. Those are the only
//    registered actives this fix unlocks, and only for the tower bots.
//    The pick below is generic (any enemy whose template registers a
//    UseWay-1 skill uses it), so future data behaves the same way.
//
// How enemies pick (no balance change — only registered skills firing):
//  - The pick reuses selectAutoFightSkill (the guard/pet rotation): the
//    enemy cycles its skills in list order on a per-actor cursor, skips
//    skills on cooldown, and never picks a rage-consuming skill it cannot
//    afford. The default attack is always in the list and has no cooldown,
//    so a turn can never be lost to the pick.
//  - Enemies track rage exactly like the hero economy
//    (updateTutorialRage): they start at their initial rage (AttackType
//    23 statuses, e.g. the tower suite's "Initial Rage +10"), gain the
//    used skill's Cost per action, and pay negative costs. Rage and the
//    rotation cursor live on the battle state, keyed by livingId —
//    per-battle-instance, so multiplayer fights (one instance per player)
//    track independently.
//  - AttackType 6 ("Restores N Rage per turn", e.g. tower suite 1094)
//    adds N rage on each of the enemy's own actions (one action per
//    round, so per-action IS per-turn for that actor). AttackType 7
//    ("Receives N Rage per turn", e.g. 71505/71510 "+5/+10") is the same
//    effect under a second type and sums with it. AttackType 11
//    ("Next skill's Rage Consumption -50%", e.g. 1142) halves the next
//    rage-consuming skill's cost (rounded, like adjustedSkillRageCost) and is consumed on that
//    use; it is never consumed by a free skill. AttackType 22 ("Rage
//    Consumption -10%", pet skill 72010) is a PERMANENT discount: it
//    reduces every rage-consuming cost but is never consumed. Both are read from the
//    live statuses in battle.activeSkillBuffers, so a dispelled buff
//    stops applying on the next strike — the same rule as every other
//    status in the engine.
//  - The helpers are actor-agnostic (they only read statuses by
//    livingId): the hero and the Sylph use the same applyEnemyRage as
//    the enemy, so a rage status on any actor behaves the same way.

const { selectAutoFightSkill } = require('./auto-fight');
const { MAX_TUTORIAL_RAGE, updateTutorialRage } = require('./tutorial-combat');

// Live statuses of one attack type on one actor, with the same liveness
// predicate the engine uses (tutorialBattleActiveStatuses): not expired,
// triggers remaining.
function liveStatuses(battle, livingId, attackType) {
  const round = Math.max(0, Number(battle && battle.round) || 0);
  return (Array.isArray(battle && battle.activeSkillBuffers) ? battle.activeSkillBuffers : [])
    .filter((entry) => Number(entry.targetId) === Number(livingId)
      && Number(entry.attackType) === Number(attackType)
      && Number(entry.expiresRound) >= round
      && (entry.remainingTriggers == null || Number(entry.remainingTriggers) > 0));
}

// Registered UseWay-1 active skills of an enemy template (its SkillScript
// list), in data order. Passives (UseWay 2) and the default attack are
// excluded — passives are seeded separately, the default is added by the
// caller. Animation-only entries (no damage and no effect: Parameter1 0
// and no BufferIds) are excluded: casting one would waste the turn on an
// action that deals nothing and applies nothing.
function enemyActiveSkillIds(template, skillTemplates) {
  const script = Array.isArray(template && template.SkillScript) ? template.SkillScript : [];
  return [...new Set(script.map(Number))].filter((id) => {
    if (!Number.isInteger(id) || id <= 0) return false;
    const skill = skillTemplates && skillTemplates.get(id);
    if (!skill || Number(skill.UseWay) !== 1) return false;
    return Number(skill.Parameter1) !== 0 || String(skill.BufferIds || '').trim() !== '';
  });
}

// Pick one skill for an enemy turn from [defaultSkillId, ...activeSkillIds].
// Returns the default attack when there are no actives (pawns, bosses),
// when every active is on cooldown, or when none is affordable — so the
// turn always resolves. `disabledSkillIds` (amnesia, AttackType 39)
// removes those actives from the rotation BEFORE the pick, so an
// amnesiac enemy cycles its remaining skills instead of "picking" a
// disabled one and falling back to basic every turn; the default attack
// is never disabled and is always in the list.
function pickEnemySkill({
  defaultSkillId = 0,
  activeSkillIds = [],
  disabledSkillIds = [],
  currentRage = 0,
  skillTemplates,
  now = Date.now(),
  actorId = 0,
  cooldowns = {},
  rotationCursor = 0,
} = {}) {
  const disabled = new Set((Array.isArray(disabledSkillIds) ? disabledSkillIds : []).map(Number));
  const defaultId = Number(defaultSkillId) || 0;
  const skillIds = [...new Set([defaultId,
    ...(Array.isArray(activeSkillIds) ? activeSkillIds : []).map(Number)])]
    .filter((id) => Number.isInteger(id) && id > 0 && (id === defaultId || !disabled.has(id)));
  if (!skillIds.length) return 0;
  // The rotation cursor stored on the battle grows without bound (one
  // increment per action), but selectAutoFightSkill's rotation distance
  // `(index - cursor + len) % len` goes negative once cursor >= len and
  // the pick then sticks on the first skill. Normalize here — the shared
  // picker is left untouched (guards / Sylph keep their current
  // behaviour), and the enemy cycles basic -> active -> ultimate forever.
  const cursor = skillIds.length
    ? (Math.max(0, Number(rotationCursor) || 0) % skillIds.length) : 0;
  return selectAutoFightSkill(skillIds, currentRage, skillTemplates,
    Number(defaultSkillId) || 0, {
      now,
      actorId,
      cooldownUntilByActor: cooldowns,
      rotationCursor: cursor,
    }) || 0;
}

// Initial rage of an enemy: its AttackType 23 ("Initial Rage") statuses
// (tower suite skill 4010 -> buffer 71310, +10). 0 for every other enemy.
function enemyInitialRage(battle, livingId) {
  return liveStatuses(battle, livingId, 23)
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.valueAdd) || 0), 0);
}

// Rage restored per own action: AttackType 6 ("Restores N Rage per
// turn") and AttackType 7 ("Receives N Rage per turn") statuses — the
// same effect under two types (tower suite 1094/1084 +10, skills
// 71505/71510 +5/+10), summed.
function enemyRagePerAction(battle, livingId) {
  return [6, 7].reduce((sum, attackType) => sum + liveStatuses(battle, livingId, attackType)
    .reduce((typeSum, entry) => typeSum + Math.max(0, Number(entry.valueAdd) || 0), 0), 0);
}

// The live AttackType 11 status ("Next skill's Rage Consumption -50%",
// tower suite skill 1142) on an enemy, or null. One trigger: it is
// consumed by the next rage-consuming skill (see applyEnemyRage).
function enemyRageDiscountStatus(battle, livingId) {
  return liveStatuses(battle, livingId, 11)[0] || null;
}

// Rage cost of one skill for an actor, after the live AttackType 11
// and AttackType 22 discounts: a rage-consuming skill (Cost < 0) costs
// less (rounded, like adjustedSkillRageCost). AttackType 11 is a
// one-shot discount (its status is consumed on use); AttackType 22 is
// permanent (pet skill 72010, -10%) and is never consumed, so it
// contributes to the percent but is never returned as `discount`.
// Free and rage-building skills are unaffected. Returns { cost,
// discount } where discount is the status to consume (null when the
// skill costs no rage or only the permanent discount applies).
function enemySkillCost(skill, battle, livingId) {
  const cost = Number(skill && skill.Cost) || 0;
  if (cost >= 0) return { cost, discount: null };
  const discount = enemyRageDiscountStatus(battle, livingId);
  const oneShot = discount && Number(discount.valuePercent) < 0 ? discount : null;
  const permanent = liveStatuses(battle, livingId, 22)
    .reduce((sum, entry) => sum + (Number(entry.valuePercent) || 0), 0);
  const percent = (oneShot ? Number(oneShot.valuePercent) || 0 : 0) + permanent;
  if (percent >= 0) return { cost, discount: null };
  return { cost: Math.round(cost * (1 + percent / 100)), discount: oneShot };
}

// Apply one actor's rage update, mirroring the hero economy:
// pay the (possibly discounted) cost, then restore the per-action rage.
// Consumes the AttackType 11 discount only when a rage-consuming skill
// actually fired; the AttackType 22 permanent discount is never
// consumed. Returns the updateTutorialRage-shaped object
// ({ rage, spAdded, cost, canUse }) for the caller to store per livingId.
function applyEnemyRage({ battle, livingId, skill, currentRage = 0, maxRage = MAX_TUTORIAL_RAGE } = {}) {
  const max = Math.max(0, Math.floor(Number(maxRage) || 0));
  const current = Math.min(max, Math.max(0, Math.floor(Number(currentRage) || 0)));
  const { cost, discount } = enemySkillCost(skill, battle, livingId);
  const base = updateTutorialRage(current, { ...(skill || {}), Cost: cost }, max);
  const restored = Math.min(max, Math.max(0, base.rage + enemyRagePerAction(battle, livingId)));
  if (discount && cost < 0) {
    discount.remainingTriggers = Math.max(0, (Number(discount.remainingTriggers) || 0) - 1);
  }
  return {
    rage: restored,
    spAdded: restored - current,
    cost,
    canUse: base.canUse,
  };
}

// ---------------------------------------------------------------------------
// Boss / monster AI profiles (audit Fase 5, §7; t_s_heroai.json).
//
// The Dec-30 sweep behind enemyActiveSkillIds() checked SkillScript,
// HeroSkill and HighSkill — and missed the field that actually carries a
// monster's combat skills: the template's `AI` id, which points at a
// t_s_heroai profile. The profile's `Skills` list is the rotation the
// boss fights with (order + repeats = cadence: Bloodfang 20041 is
// [50041 x5, 50042], five basics then the 200% + 500%-max-HP strike).
// Before this fix no code anywhere read t_s_heroai, so every hero- and
// pawn-template enemy fought with its DefaultSkill only: 1,400 of 1,420
// pawn templates and all 84 consortia bosses register skills their
// fights never used.
//
// What the data registers (swept 2026-12-31, official 4.2 + 4.2.1.0):
//  - Skills / BottomSkills hold UseWay 1 actives AND UseWay 3 basics
//    (1,506 basics, 3,506 actives, 0 passives across both lists) — the
//    basic attack is a rotation entry (e.g. pawn 2001 AI 10811:
//    [40081, 40082]), NOT the template DefaultSkill, so the rotation
//    must keep UseWay-3 entries and must NOT dedupe or re-sort the list:
//    dedupe would turn Bloodfang's 5:1 cadence into a 1:1 alternation.
//  - BottomHp / BottomSkills: below BottomHp% HP the boss switches to
//    the BottomSkills rotation (Cylon 3141/3142: 50%; 191 profiles).
//    The singular BottomSkill (139 profiles) is a separate one-time
//    threshold cast — a self-buff (e.g. 60176: damage +100% for 50
//    turns; 60180: damage taken -50% for 3 turns) that fires once per
//    battle when the boss first acts below BottomHp, then never again
//    (tracked on the battle state by the caller). Cylon's BottomSkill
//    67615 is already in both rotations, so it needs no special case.
//    Three BottomSkill ids are missing from the skill table (2050025,
//    2060361, 2650034 — AI 100004/100026/100032 and siblings) and one
//    references a missing buffer (60183 -> buffer 60183); those casts
//    are skipped, never invented.
//  - DeadlySkills / DeadlyTurn: on the listed rounds the boss uses the
//    DeadlySkills rotation instead (only Ultimate Mecha 47004/47014:
//    rounds 3,7,11,15,19,23). "Turn" is the engine's battle.round.
//  - CrazySkill / CrazyTurn: on that round the boss uses CrazySkill
//    once (all 84 consortia-boss profiles: 3860000 "Guild dungeon BOSS
//    instant kill", turn 6; Wilds bosses: 60997 "Fury Burst", turn 15).
//    60997's only content is buffer 60997, AttackType 60997 — no
//    executor exists for that type anywhere in the engine, so the cast
//    currently resolves as a no-op turn; implementing AT 60997 is
//    Fase-1 AttackType scope, recorded as a dependency, not invented
//    here. The selection itself is faithful to the config.
//  - LessHp / LessHpSkill: below LessHp% HP the boss uses LessHpSkill
//    (only Dinah 1004, AI 11811: 40% -> 40182; AI 11812 has no
//    template). No profile sets both BottomHp and LessHp, so the two
//    HP gates never compete.
//  - Precedence when several gates fire on the same turn (the data
//    leaves this open; only Ultimate Mecha overlaps, Deadly round 15
//    vs Crazy turn 15): Deadly > Crazy > LessHp > Bottom > Skills.
//  - NOT wired here, because no trigger is derivable from the data:
//    AwakenSkill / AwakenNum (29 of 49 AwakenSkills already fire via
//    the Skills list; the rest have no countable trigger), DevourSkill
//    / DevourIntervalTurn (3 Fire Demon Hakam profiles — devours
//    what, from whom, is not in the data), DeadSkill (1 profile,
//    229506: skill 65260 is a UseWay-2 passive, not a cast),
//    Soldiers (48 profiles — a battle-setup concern, not a pick),
//    ControlSkill / AngrySkill (all zero in both snapshots).
//  - SkillMode 1 vs 2: no semantic difference is derivable — both
//    modes' lists have the same shape (repeats, mixed UseWay 1/3,
//    BottomSkillMode 2 dominant) and no client/server source defines
//    the modes, so both rotate the same way. Recorded, not guessed.
//  - Missing references are skipped, never invented: skill 67646
//    (AI 4135/3860303, Barao) exists in neither snapshot; buffers
//    67203 (via skill 67645) and 67632 (via skill 67635) exist in
//    neither snapshot — the engine already skips a missing buffer
//    row on cast (index.js, `if (!template) continue`), so those
//    skills still deal their Parameter1 damage with no buffer.
//    Buffer 60165 was already fixed by P11 (BufferIds zeroed).
//
// The AI rotation replaces the SkillScript actives ONLY when the
// profile yields a non-empty sequence; otherwise the caller falls back
// to enemyActiveSkillIds() / DefaultSkill exactly as before — class
// templates 1-5 (King Tower bots, AI 0), maze commons 510201/510301
// (AI 0) and any template without a profile are unchanged.

// A raw AI list (Skills, BottomSkills, DeadlySkills) reduced to the
// ordered rotation the engine can cast: entries that exist in the
// skill table, are UseWay 1 (active) or UseWay 3 (basic), and are not
// animation-only (Parameter1 0 with no BufferIds — casting one would
// waste the turn on an action that deals nothing and applies nothing,
// the same rule enemyActiveSkillIds applies). Order and repeats are
// preserved: they ARE the cadence. Accepts an array or a comma
// string (DeadlySkills ships as a string).
function aiSkillSequence(list, skillTemplates) {
  const raw = Array.isArray(list) ? list
    : String(list || '').split(/[|,;]/).map(Number);
  return raw.map(Number).filter((id) => {
    if (!Number.isInteger(id) || id <= 0) return false;
    const skill = skillTemplates && skillTemplates.get(id);
    if (!skill) return false;
    const useWay = Number(skill.UseWay);
    if (useWay !== 1 && useWay !== 3) return false;
    return Number(skill.Parameter1) !== 0 || String(skill.BufferIds || '').trim() !== '';
  });
}

function parseAiTurnList(value) {
  return new Set(String(value || '').split(/[|,;]/).map(Number)
    .filter((turn) => Number.isInteger(turn) && turn > 0));
}

// The effective AI rotation for one enemy turn, from its template's
// heroai profile. Returns { sequence, bottomSkillId }: the ordered
// rotation to pick from, plus the singular BottomSkill to fire this
// turn (0 when none applies — threshold not crossed, already used
// this battle, or not executable). Returns { sequence: [],
// bottomSkillId: 0 } when the template has no AI id, the profile is
// missing, or every list filters empty — the caller then falls back to
// the SkillScript actives / DefaultSkill.
function enemyAiSkillSequence(template, heroAiProfiles, skillTemplates,
  { hpFraction = 1, round = 0, bottomSkillUsed = false } = {}) {
  const empty = { sequence: [], bottomSkillId: 0 };
  const aiId = Number(template && template.AI) || 0;
  if (!aiId || !heroAiProfiles) return empty;
  const profile = heroAiProfiles.get(aiId);
  if (!profile) return empty;
  const hp = Number.isFinite(Number(hpFraction)) ? Math.max(0, Math.min(1, Number(hpFraction))) : 1;
  const currentRound = Math.max(0, Math.floor(Number(round) || 0));
  const skills = () => aiSkillSequence(profile.Skills, skillTemplates);
  // Deadly rounds first (explicit turn list), then the Crazy turn,
  // then the HP gates, then the main list. A gated list that filters
  // empty falls through to the main list — a missing skill must not
  // silence the boss for the whole turn.
  if (profile.DeadlySkills && parseAiTurnList(profile.DeadlyTurn).has(currentRound)) {
    const deadly = aiSkillSequence(profile.DeadlySkills, skillTemplates);
    if (deadly.length) return { sequence: deadly, bottomSkillId: 0 };
  }
  const crazySkill = Number(profile.CrazySkill) || 0;
  if (crazySkill > 0 && Number(profile.CrazyTurn) === currentRound) {
    const crazy = aiSkillSequence([crazySkill], skillTemplates);
    if (crazy.length) return { sequence: crazy, bottomSkillId: 0 };
  }
  const lessHp = Number(profile.LessHp) || 0;
  if (lessHp > 0 && hp * 100 <= lessHp) {
    const less = aiSkillSequence([Number(profile.LessHpSkill) || 0], skillTemplates);
    if (less.length) return { sequence: less, bottomSkillId: 0 };
  }
  const bottomHp = Number(profile.BottomHp) || 0;
  if (bottomHp > 0 && hp * 100 <= bottomHp) {
    const bottom = aiSkillSequence(profile.BottomSkills, skillTemplates);
    // The singular BottomSkill fires once, on the first turn below
    // the threshold, ahead of the bottom rotation — but only when it
    // is a distinct skill (Cylon's 67615 already rotates) and has not
    // fired yet this battle (bottomSkillUsed, tracked by the caller).
    const singular = Number(profile.BottomSkill) || 0;
    const singularUsable = singular > 0 && !bottomSkillUsed
      && !bottom.includes(singular)
      && aiSkillSequence([singular], skillTemplates).length === 1;
    if (bottom.length) {
      return { sequence: bottom, bottomSkillId: singularUsable ? singular : 0 };
    }
    if (singularUsable) return { sequence: [singular], bottomSkillId: singular };
  }
  return { sequence: skills(), bottomSkillId: 0 };
}

// Pick one skill from an AI rotation sequence, preserving its cadence.
// Starting at rotationCursor % len, scan forward (wrapping) for the
// first entry that is usable right now: not amnesia-disabled, exists,
// affordable at the actor's rage, and not on cooldown. The stored
// cursor advances +1 per enemy action at the call site (like the
// SkillScript pick), so with nothing skipped the sequence fires in
// exact data order — Bloodfang: 50041 five times, then 50042, repeat.
// Returns the default attack when the sequence is empty or nothing in
// it is usable, so the turn always resolves.
function pickEnemyAiSkill({
  sequence = [],
  defaultSkillId = 0,
  disabledSkillIds = [],
  currentRage = 0,
  skillTemplates,
  now = Date.now(),
  actorId = 0,
  cooldowns = {},
  rotationCursor = 0,
} = {}) {
  const list = (Array.isArray(sequence) ? sequence : []).map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  const defaultId = Number(defaultSkillId) || 0;
  if (!list.length) return defaultId;
  const disabled = new Set((Array.isArray(disabledSkillIds) ? disabledSkillIds : []).map(Number));
  const rage = Math.max(0, Number(currentRage) || 0);
  const at = Math.max(0, Number(now) || Date.now());
  const onCooldown = (skillId) => Number(cooldowns[`${Number(actorId) || 0}:${skillId}`]) > at;
  const start = Math.max(0, Number(rotationCursor) || 0) % list.length;
  for (let offset = 0; offset < list.length; offset += 1) {
    const skillId = list[(start + offset) % list.length];
    if (skillId === defaultId || disabled.has(skillId)) {
      // The default attack inside the sequence is always usable (it
      // is the fallback anyway); a disabled non-default entry is
      // skipped like any other unusable entry.
      if (skillId !== defaultId) continue;
    }
    const skill = skillTemplates && skillTemplates.get(skillId);
    if (!skill) continue;
    const cost = Number(skill.Cost) || 0;
    if (cost < 0 && rage < Math.abs(cost)) continue;
    if (onCooldown(skillId)) continue;
    return skillId;
  }
  return defaultId;
}

module.exports = {
  aiSkillSequence,
  enemyAiSkillSequence,
  pickEnemyAiSkill,
  enemyActiveSkillIds,
  pickEnemySkill,
  enemyInitialRage,
  enemyRagePerAction,
  enemyRageDiscountStatus,
  enemySkillCost,
  applyEnemyRage,
};
