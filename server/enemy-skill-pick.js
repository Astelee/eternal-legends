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

module.exports = {
  enemyActiveSkillIds,
  pickEnemySkill,
  enemyInitialRage,
  enemyRagePerAction,
  enemyRageDiscountStatus,
  enemySkillCost,
  applyEnemyRage,
};
