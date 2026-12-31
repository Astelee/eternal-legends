// Chance-based combat passives (talent procs) — the counterpart of the
// permanent auras in battlePassiveSkillEffects (server/index.js).
//
// Root cause (Cosmos-values fix, 2026-12-30): battlePassiveSkillEffects
// treated every UseWay-2 combat skill as a PERMANENT self-aura. That is
// right for auras (Random 100, e.g. Aptidão para Batalha 20551, "Dano
// Sofrido -15%") but wrong for PROC skills: a skill whose buffer row has
// Random < 100 and ValidCount > 0 only fires on a chance roll when its
// trigger happens, for ValidCount turns — it is not always on.
//
// The worst case was Perspicácia 20251 (Archer talent, grade 5): "Ao
// lançar um ataque, há 10% de chance de diminuir o Dano Causado dos alvos
// em 30% por 3 turnos." The server made it a permanent status on the HERO
// himself (AT20, valuePercent -30, targetId = hero), so Dex permanently
// dealt 30% less damage — and the client showed it as the red
// "DANO -30% / Turnos: 99" icon on his own buff bar. The other classes
// have the same shape: Coração Raivoso 10251 (Warrior, "Quando atacado,
// 10% de chance de aumentar o próprio DANO em 30% por 3 turnos"),
// Coração Elemental 30251 (Mage, "Ao lançar um ataque, 10% de chance de
// aumentar o DANO Sofrido pelos alvos em 30% por 3 turnos") and Mestre
// Tático 12151 (Warrior, "Após um bloqueio, 20% de chance de reduzir
// 30% do dano recebido por 2 turnos").
//
// Classification is data-driven, from the skill row + its buffer row:
//   - a proc has Random in (0, 100) and ValidCount > 0, and no Cosmos
//     event trigger (the Cosmos AT33 heals and the Ilusão debuff already
//     have their own trigger handling in star-battle.js);
//   - AttackData 2 (debuff) always fires on attack, on the attack's
//     target — every AD-2 proc in the data is "Ao lançar um ataque /
//     Ao causar DANO / Ao atacar";
//   - AttackData 1 (self buff) fires on the trigger its description
//     names: "quando atacado / ao ser atacado / ao sofrer dano" ->
//     onAttacked, "após um bloqueio / ao bloquear" -> onBlock,
//     "ao agir" -> onAct (the default for an unrecognised phrase, so an
//     unclassified proc still rolls instead of silently becoming
//     permanent).
//
// The applier runs after a strike in tutorialBattleAttack: it rolls the
// actor's onAttack/onAct procs and the struck target's onAttacked/onBlock
// procs, appends the temporary statuses to battle.activeSkillBuffers (so
// the normal expiry pruning and the buff-bar sync count them down and
// remove them), and returns the client-buffer entries for the
// AttackOrderMsg — so the debuff shows on the ENEMY's bar (which is what
// lets the other player know when to dispel it), not on the hero's.
//
// One damage-path gap this fixes with it: the AT20/AT32 sum in
// tutorialBattleAttack only counted statuses whose sourceId was the
// attacker, so a damage debuff ON the attacker (Perspicácia: source =
// hero, target = enemy) was never applied when the enemy attacked. The
// filter now also counts statuses whose targetId is the attacker.

'use strict';

const {
  clientBufferCountWay,
  nextClientBufferId,
} = require('./battle-buff-visibility');

// Combat AttackTypes that can be a chance-based proc. 32 (crit disabled)
// is a permanent flag, 34 is a shield and 305 (bleed) needs an
// originating strike — none of them is a proc. 21 is the guard's
// Bloodthirsty Blade lifesteal (heal a percent of the damage just dealt):
// it is an onAttack proc whose heal needs the strike's damage, passed to
// applyBattleProcPassives as damageDealt.
const PROC_ATTACK_TYPES = new Set([14, 15, 16, 17, 20, 21, 31, 33, 38, 39, 43, 521]);
// 521 (defence %): the Ice Dwarf's Steal 10070901 — "30% chance to gain
// 31% PDEF and MDEF on action" (Random 30, ValidCount 3). Without it the
// proc fell through to the permanent seeding AND the payload fold, so
// the guard carried +31% DEF always and the proc never fired (audit
// Fase 3, §5). The defence fold reads AT521 statuses on the defender
// (index.js, battleDefenderCombatStats), so the proc status works both
// ways: positive on self = more defence, negative on an enemy = less.

// AttackValue-based types (the modifier rides on valueAdd, not
// valuePercent) — the same split battlePassiveSkillEffects uses.
const VALUE_ADD_ATTACK_TYPES = new Set([16, 31, 43]);

const ATTACKED_PHRASES = [
  'quando atacado', 'ao ser atacado', 'ao sofrer dano', 'ao sofrer dan',
  'when attacked', 'when being attacked', 'when taking damage',
  'when taking dmg', 'taking dmg', 'when damaged', 'upon being attacked',
];
const BLOCK_PHRASES = [
  'após um bloqueio', 'apos um bloqueio', 'ao bloquear', 'após o bloqueio',
  'after block', 'when block', 'when blocking', 'block dmg',
  'upon blocking', 'after blocking',
];
const CRIT_PHRASES = [
  'ao causar dano crít', 'ao causar dano crit', 'dano crítico',
  'on crit', 'when crit', 'when dealing crit', 'upon crit',
  'causing crit', 'when landing a crit', 'crit hit', 'critical hit',
];
const ACT_PHRASES = [
  'ao agir', 'when acting', 'on act', 'upon acting',
  'upon each action', 'a cada ação', 'when taking action',
];

function procDescriptionText(skill) {
  if (!skill || typeof skill !== 'object') return '';
  return [
    skill.Description_pt, skill.TemplateName_pt,
    skill.Description_en, skill.TemplateName_en,
  ].filter((value) => typeof value === 'string' && value.length)
    .join(' ')
    .toLowerCase();
}

function classifyProcTrigger(skill, attackData) {
  if (Number(attackData) === 2) return 'onAttack';
  const text = procDescriptionText(skill);
  if (ATTACKED_PHRASES.some((phrase) => text.includes(phrase))) return 'onAttacked';
  if (BLOCK_PHRASES.some((phrase) => text.includes(phrase))) return 'onBlock';
  if (CRIT_PHRASES.some((phrase) => text.includes(phrase))) return 'onCrit';
  if (ACT_PHRASES.some((phrase) => text.includes(phrase))) return 'onAct';
  return 'onAct';
}

// Returns the proc descriptor for a UseWay-2 combat skill, or null when
// the skill is an aura (Random 100), an instant effect, or a Cosmos
// DefaultSkill with its own event trigger (handled by star-battle.js).
function classifyPassiveProc({ skill, template, hasSkillTrigger = false } = {}) {
  if (!skill || typeof skill !== 'object' || Number(skill.UseWay) !== 2) return null;
  if (!template || typeof template !== 'object') return null;
  const attackType = Number(template.AttackType) || 0;
  if (!PROC_ATTACK_TYPES.has(attackType)) return null;
  if (hasSkillTrigger) return null;
  const attackData = Number(template.AttackData) || 0;
  const chance = Number(template.Random) || 0;
  // Audit Fase 6, §12 — Moer Attack rare weapons (50000041-46): "Gain
  // Furious Power when crit, increase damage dealt by 7-13%, stacks up
  // to 3, last for 2 turns". The buffer is AT20 Random 100 — a plain
  // aura by the chance rule — but its description names a crit trigger
  // and it carries a stack cap (PressCount 3) and a duration
  // (ValidCount 3), so it is an onCrit proc with chance 100, not a
  // permanent +7% aura. Scoped to trigger === 'onCrit' plus ValidCount
  // > 0 and PressCount > 0: the only other AT20 Random-100 skills whose
  // description matches a crit phrase are the six Talentskill mastery
  // tiers (10120200/10120400/10120600/10140200/10140400/10140600,
  // "Critical DMG increase"), which have ValidCount -1 and PressCount 0,
  // so they stay auras. The description says 2 turns but the buffer's
  // ValidCount is 3 — the table is the truth.
  const isAlwaysOnCritProc = chance === 100 && attackType === 20
    && Number(template.ValidCount) > 0 && Number(template.PressCount) > 0
    && classifyProcTrigger(skill, attackData) === 'onCrit';
  if (!isAlwaysOnCritProc && !(chance > 0 && chance < 100)) return null;
  const durationRounds = Math.max(1, Number(template.ValidCount) || 1);
  // Lifesteal (AT21) only makes sense after a damaging strike, so it
  // rolls as onAttack even though its buffer carries AttackData 1 (the
  // description-based default would be onAct, which fires before any
  // damage exists to heal from).
  const trigger = attackType === 21
    ? 'onAttack' : classifyProcTrigger(skill, attackData);
  // Stack cap (audit Fase 3, §4): the buffer's PressCount is the stack
  // cap (Dementia 741201: 3). PressCount 0 means the proc does not
  // stack — a refire refreshes the live status instead of adding a
  // second one (Scorching Shield 704201: +30% DMG, not +60% on refire).
  // applyBattleProcPassives enforces it; the descriptor only carries it.
  return {
    skillId: Number(skill.TemplateId) || 0,
    templateId: Number(template.Id) || Number(template.TemplateId) || 0,
    trigger,
    target: attackData === 2 ? 'enemy' : 'self',
    chance,
    durationRounds,
    maxStacks: Math.max(1, Number(template.PressCount) || 1),
    attackType,
    valuePercent: Number(template.ValuePercent) || 0,
    valueAdd: VALUE_ADD_ATTACK_TYPES.has(attackType)
      ? Number(template.AttackValue) || 0 : 0,
    // Amnesia (39): the disabled-skill count is the buffer's AttackValue
    // (1 or 3) — carried separately because 39 is not a valueAdd type.
    disabledCount: attackType === 39 ? Math.max(0, Number(template.AttackValue) || 0) : 0,
    // AttackType 20 speed rows ("Speed -50%", "Speed +100%"): flagged
    // so the damage sum does not count a speed change as a damage
    // change — the proc status is a speed effect, not a damage buff.
    isSpeed: attackType === 20 && /speed/i.test(String(template.BufferName_en || '')),
    countWay: clientBufferCountWay(template),
  };
}

// Current / max HP of a battle role, for the AT33 proc heal (and for
// the lowest-HP-ally target) and the AT21 lifesteal. Covers the hero,
// the pet, the guard, the allied troops and the enemies. The Sylph
// actor carries its HP on battle.sylphActor (hp/maxHp) in the main
// battle state, like the guard.
function battleRoleHp(battle, livingId) {
  if (!battle || typeof battle !== 'object') return null;
  const id = Number(livingId) || 0;
  if (!id) return null;
  if (id === 1) {
    return {
      hp: Math.max(0, Number(battle.heroHp) || 0),
      maxHp: Math.max(1, Number(battle.heroMaxHp) || 1),
    };
  }
  const sylph = battle.sylphActor;
  if (sylph && Number(sylph.livingId) === id) {
    return {
      hp: Math.max(0, Number(sylph.hp) || 0),
      maxHp: Math.max(1, Number(sylph.maxHp) || 1),
    };
  }
  const guard = battle.guardActor;
  if (guard && Number(guard.livingId) === id) {
    return {
      hp: Math.max(0, Number(guard.hp) || 0),
      maxHp: Math.max(1, Number(guard.maxHp) || 1),
    };
  }
  const allyIndex = (battle.allyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (allyIndex >= 0) {
    return {
      hp: Math.max(0, Number(battle.allyHp[allyIndex]) || 0),
      maxHp: Math.max(1, Number(battle.allyMaxHp[allyIndex]) || 1),
    };
  }
  const enemyIndex = (battle.enemyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (enemyIndex >= 0) {
    return {
      hp: Math.max(0, Number(battle.enemyHp[enemyIndex]) || 0),
      maxHp: Math.max(1, Number(battle.enemyMaxHp[enemyIndex]) || 1),
    };
  }
  return null;
}

// Sets a battle role's current HP. The damage loop already ran by the
// time procs roll, so — like applyStarBattleTriggers — a proc heal must
// write the new HP here; the order's damage results are only read after
// this point, never re-applied. `maxHp` is optional: the AT50 temporary
// Max-HP scaling (guard Battle Instinct) writes hp and maxHp together.
function setBattleRoleHp(battle, livingId, hp, maxHp = null) {
  if (!battle || typeof battle !== 'object') return;
  const id = Number(livingId) || 0;
  if (!id) return;
  const value = Math.max(0, Number(hp) || 0);
  // Diego, 2026-12-30 (C5): maxHp is optional — heal procs call this with
  // only (battle, livingId, hp) to change HP alone. Number(null) is 0,
  // which IS finite, so the old `Number.isFinite(Number(maxHp))` test
  // treated an omitted maxHp as 0 and wrote maxHp = max(1, 0) = 1 onto
  // the role. Every proc heal (Cleric's "restore 10% max HP on attack",
  // Cosmos heals, reflect) therefore collapsed the target's maxHp to 1,
  // and the per-target strike ceiling (maxHp/5, floored at 1) capped
  // every later hit on that role at 1 damage while its HP stayed full.
  // Only write maxHp when a value was actually passed.
  const maxValue = (maxHp === null || maxHp === undefined
    || !Number.isFinite(Number(maxHp))) ? null : Math.max(1, Number(maxHp));
  if (id === 1) {
    battle.heroHp = value;
    if (maxValue !== null) battle.heroMaxHp = maxValue;
    return;
  }
  const sylph = battle.sylphActor;
  if (sylph && Number(sylph.livingId) === id) {
    sylph.hp = value;
    if (maxValue !== null) sylph.maxHp = maxValue;
    return;
  }
  const guard = battle.guardActor;
  if (guard && Number(guard.livingId) === id) {
    guard.hp = value;
    if (maxValue !== null) guard.maxHp = maxValue;
    return;
  }
  const allyIndex = (battle.allyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (allyIndex >= 0) {
    battle.allyHp[allyIndex] = value;
    if (maxValue !== null) battle.allyMaxHp[allyIndex] = maxValue;
    return;
  }
  const enemyIndex = (battle.enemyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (enemyIndex >= 0) {
    battle.enemyHp[enemyIndex] = value;
    if (maxValue !== null) battle.enemyMaxHp[enemyIndex] = maxValue;
  }
}

function procApplies(proc, { actorId, targetId, actorDealtDamage, targetWasAttacked, targetBlocked, actorCrit }) {
  const owner = Number(proc.ownerLivingId) || 0;
  if (!owner) return false;
  if (proc.trigger === 'onAttack') {
    return owner === Number(actorId) && Boolean(actorDealtDamage);
  }
  if (proc.trigger === 'onCrit') {
    return owner === Number(actorId) && Boolean(actorCrit);
  }
  if (proc.trigger === 'onAct') {
    return owner === Number(actorId);
  }
  if (proc.trigger === 'onAttacked') {
    return owner === Number(targetId) && Boolean(targetWasAttacked);
  }
  if (proc.trigger === 'onBlock') {
    return owner === Number(targetId) && Boolean(targetBlocked);
  }
  return false;
}

// The pet's event-triggered passives, in one resolver. The external
// audit found the gap exactly: sylph-battle-passives.js only handles
// on-act stackers, when-active auras and (now) permanent modifiers —
// anything enemy-targeted or chance-textual fell through every resolver
// and never fired. This covers all of those shapes, for every family:
//   onAttack (dealing damage, enemy target): Static Field 723201 (15%,
//     -20% target crit, 2 turns), Master of Light 751201 (always, -10%
//     target block, stacks);
//   onCrit (landing a crit): Razor 724301 (+50 awakening, self),
//     Tainted Blood 745501 (-10% targets' crit, 3 turns);
//   onAttacked (taking damage): Scorching Shield 704201 (15%, +30%
//     damage, 3 turns), Master of Flames 706201 (15%, +50 awakening),
//     Breath Shield 731201 (10%, +30% block, 3 turns);
//   onBlock: Wind's Breath 733301 (+20 awakening), Redeeming Light
//     754501 (-10% received-crit, 3 turns, stacks);
//   onAct (enemy or chance, the shapes the on-act resolver skips):
//     Ocean Mirror 713201 (15%, heal the lowest-HP teammate 10%),
//     Dementia 741201 (-10% random enemy block), Radiant Soul 749201
//     (-10% random enemy crit), Illumination 750201 (+30 awakening).
// The chance is the BUFFER's Random when it is a real percent (Breath
// Shield: 10, not the skill's Parameter3 15); only when the buffer's
// Random is 100 and the description carries a "% chance" does the
// skill's Parameter3 hold it (Static Field: 15). Parameter3 is not a
// chance in general — most learned passives carry 15 there whatever
// their text says. Skills the on-act resolver already covers (Tensão
// Instável etc.) are skipped here so nothing is applied twice, and so
// are permanent modifiers (no trigger phrase — the permanent resolver
// owns them), AT53 awakening-decay (no combat hook exists for it) and
// AT51 on enemies (Malediction of Shadow 742201: enemies have no
// awakening meter in this battle model). Returns proc descriptors in
// the shape applyBattleProcPassives rolls, with ownerLivingId set.
const SYLPH_PROC_ATTACK_TYPES = new Set([14, 15, 16, 17, 20, 31, 33, 38, 39, 43, 51]);
const SYLPH_ON_ACT_DESCRIPTION = /\bao agir\b|\bupon action\b|\bupon each action\b|\ba cada ação\b|\bwhen taking action\b/i;
const SYLPH_CHANCE_DESCRIPTION = /% de chance|% chance/i;
const SYLPH_ENEMY_DESCRIPTION = /\binimigo\b|\benemy\b/i;

function resolveSylphProcPassives(passiveSkillIds, {
  skillTemplates,
  bufferRowsById,
  ownerLivingId = 0,
} = {}) {
  const procs = [];
  const seenTemplates = new Set();
  for (const skillId of Array.isArray(passiveSkillIds) ? passiveSkillIds : []) {
    const skill = skillTemplates && skillTemplates.get(Number(skillId) || 0);
    if (!skill || typeof skill !== 'object' || Number(skill.UseWay) !== 2) continue;
    const text = procDescriptionText(skill);
    for (const templateId of String(skill.BufferIds || '').split(/[|,;]/)
      .map((value) => Number(value)).filter((id) => id > 0)) {
      if (seenTemplates.has(templateId)) continue;
      const template = bufferRowsById && bufferRowsById.get(templateId);
      if (!template || typeof template !== 'object') continue;
      const attackType = Number(template.AttackType) || 0;
      if (!SYLPH_PROC_ATTACK_TYPES.has(attackType)) continue;
      // Already covered by the on-act stacker resolver: same trigger,
      // self-targeted, deterministic, a combat modifier.
      const onActCovered = SYLPH_ON_ACT_DESCRIPTION.test(text)
        && !SYLPH_ENEMY_DESCRIPTION.test(text)
        && !SYLPH_CHANCE_DESCRIPTION.test(text)
        && [15, 16, 17, 20, 31, 43].includes(attackType)
        && Number(template.TargetType) === 2;
      if (onActCovered) continue;
      // Trigger, in priority order: a block wording wins over a crit
      // wording (Redeeming Light 754501 blocks first and only mentions
      // "Crit Hit" in its effect), a crit/block/attacked wording wins
      // over "upon action" (Radiant Soul acts on action, Tainted Blood
      // on crit), and "upon action" wins over the enemy target (Dementia
      // fires when the hero acts, not only when he deals damage).
      let trigger = null;
      if (BLOCK_PHRASES.some((phrase) => text.includes(phrase))) trigger = 'onBlock';
      else if (CRIT_PHRASES.some((phrase) => text.includes(phrase))) trigger = 'onCrit';
      else if (ATTACKED_PHRASES.some((phrase) => text.includes(phrase))) trigger = 'onAttacked';
      else if (ACT_PHRASES.some((phrase) => text.includes(phrase))) trigger = 'onAct';
      else if (Number(template.AttackData) === 2) trigger = 'onAttack';
      if (!trigger) continue;
      const isEnemyTargeted = Number(template.AttackData) === 2;
      // Awakening points on enemies have no meter to land on.
      if (attackType === 51 && isEnemyTargeted) continue;
      let target = 'self';
      if (/lowest hp/i.test(text)) target = 'lowestHpAlly';
      else if (isEnemyTargeted) target = trigger === 'onAct' ? 'randomEnemy' : 'enemy';
      const bufferChance = Number(template.Random) || 0;
      const chance = bufferChance > 0 && bufferChance < 100 ? bufferChance
        : SYLPH_CHANCE_DESCRIPTION.test(text)
          && Number(skill.Parameter3) > 0 && Number(skill.Parameter3) < 100
          ? Number(skill.Parameter3) : 100;
      seenTemplates.add(templateId);
      procs.push({
        skillId: Number(skillId),
        templateId,
        trigger,
        target,
        chance,
        durationRounds: Math.max(1, Number(template.ValidCount) || 1),
        // Stack cap (audit Fase 3, §4): the buffer's PressCount
        // (Dementia/Radiant Soul/Tainted Blood/Master of Light/
        // Redeeming Light: 3). PressCount 0 means no stacking — a
        // refire refreshes the live status (Scorching Shield,
        // Static Field, Breath Shield) instead of doubling it.
        maxStacks: Math.max(1, Number(template.PressCount) || 1),
        attackType,
        valuePercent: Number(template.ValuePercent) || 0,
        valueAdd: VALUE_ADD_ATTACK_TYPES.has(attackType) || attackType === 51
          ? Number(template.AttackValue) || 0 : 0,
        // AttackType 20 speed rows ("Speed -50%"): flagged like the
        // generic proc path so the damage sum does not count a speed
        // change as a damage change. Scorching Shield's "DMG Dealt
        // +30%" is damage, not speed, and is not flagged.
        isSpeed: attackType === 20 && /speed/i.test(String(template.BufferName_en || '')),
        countWay: clientBufferCountWay(template),
        ownerLivingId: Number(ownerLivingId) || 0,
      });
    }
  }
  return procs;
}

// Rolls every applicable proc for one strike and applies the ones that
// fire. `random` defaults to Math.random; tests pass a deterministic
// function. `damageDealt` is the total harmful damage the actor dealt
// with this strike (0 when it dealt none) — the AT21 lifesteal heals a
// percent of it. Returns { buffers, healResults, awakenResults, fired }: the
// client-buffer entries for the AttackOrderMsg, the immediate heal
// results (AT33/AT21 procs) to merge into the order's damageResults — the
// same shape the Cosmos heal uses (negative damageValue = healing) —
// the awakening points added (AT51 onCrit procs) for the caller to
// surface in an event, and the procs that fired (skill/template/target)
// so the caller can log them for tests and debugging.
function applyBattleProcPassives(battle, {
  actorId = 0,
  targetId = 0,
  actorDealtDamage = false,
  targetWasAttacked = false,
  targetBlocked = false,
  actorCrit = false,
  maxAwaken = 3000,
  damageDealt = 0,
  random = Math.random,
} = {}) {
  const buffers = [];
  const healResults = [];
  const awakenResults = [];
  const fired = [];
  if (!battle || typeof battle !== 'object') return { buffers, healResults, awakenResults, fired };
  const procs = Array.isArray(battle.procPassives) ? battle.procPassives : [];
  if (!procs.length) return { buffers, healResults, awakenResults, fired };
  const round = Math.max(0, Number(battle.round) || 0);
  const roll = typeof random === 'function' ? random : Math.random;
  // A living random enemy, for on-act enemy debuffs (Dementia 741201,
  // Radiant Soul 749201): the proc fires when the owner acts, and the
  // debuff lands on a random enemy, not necessarily the one struck.
  const randomLivingEnemyId = () => {
    const living = (battle.enemyLivingIds || [])
      .filter((id, index) => Number(battle.enemyHp[index]) > 0);
    if (!living.length) return 0;
    return Number(living[Math.floor(roll() * living.length)]) || 0;
  };
  // The living ally with the lowest HP percentage (hero, pet, guard,
  // troops), for Ocean Mirror 713201.
  const lowestHpAllyId = () => {
    const candidates = [1];
    if (battle.sylphActor && Number(battle.sylphActor.livingId) > 0) {
      candidates.push(Number(battle.sylphActor.livingId));
    }
    if (battle.guardActor && Number(battle.guardActor.livingId) > 0) {
      candidates.push(Number(battle.guardActor.livingId));
    }
    for (const id of battle.allyLivingIds || []) candidates.push(Number(id));
    let best = 0;
    let bestRatio = Infinity;
    for (const id of candidates) {
      const hp = battleRoleHp(battle, id);
      if (!hp || hp.hp <= 0) continue;
      const ratio = hp.hp / hp.maxHp;
      if (ratio < bestRatio) { bestRatio = ratio; best = id; }
    }
    return best;
  };
  // A living random ally (hero, pet, guard, troops), for the Frost
  // Leopardman's mastery [Inspire] 10180200/10180400/10180600: "When
  // taking action, there is a 30% chance to apply [Inspire] to a random
  // ally." The proc descriptor carries target 'randomAlly' (audit
  // Fase 3, §5).
  const randomLivingAllyId = () => {
    const candidates = [1];
    if (battle.sylphActor && Number(battle.sylphActor.livingId) > 0) {
      candidates.push(Number(battle.sylphActor.livingId));
    }
    if (battle.guardActor && Number(battle.guardActor.livingId) > 0) {
      candidates.push(Number(battle.guardActor.livingId));
    }
    for (const id of battle.allyLivingIds || []) candidates.push(Number(id));
    const living = candidates.filter((id) => {
      const hp = battleRoleHp(battle, id);
      return hp && hp.hp > 0;
    });
    if (!living.length) return 0;
    return Number(living[Math.floor(roll() * living.length)]) || 0;
  };
  // Immediate heal for an owner, capped at the missing HP. A full-HP
  // owner gets nothing (and the roll is still consumed). Returns the
  // heal result to merge into the order, or null.
  const healOwner = (owner, amount) => {
    const hp = battleRoleHp(battle, owner);
    if (!hp) return null;
    const missing = hp.maxHp - hp.hp;
    if (missing <= 0) return null;
    const heal = Math.min(missing, Math.max(1, Math.floor(Number(amount) || 0)));
    if (heal <= 0) return null;
    setBattleRoleHp(battle, owner, hp.hp + heal);
    return {
      livingId: owner,
      damageValue: -heal,
      absorbedValue: 0,
      leftValue: hp.hp + heal,
      hpLimit: hp.maxHp,
      order: 0,
      index: 0,
      isHarmful: false,
      isCrit: false,
      isParry: false,
    };
  };
  for (const proc of procs) {
    if (!proc || typeof proc !== 'object') continue;
    if (!procApplies(proc, { actorId, targetId, actorDealtDamage, targetWasAttacked, targetBlocked, actorCrit })) continue;
    if (!(roll() * 100 < Number(proc.chance))) continue;
    const owner = Number(proc.ownerLivingId) || 0;
    const duration = Math.max(1, Number(proc.durationRounds) || 1);
    let target = proc.target === 'enemy' ? Number(targetId) || 0 : owner;
    if (proc.target === 'randomEnemy') target = randomLivingEnemyId();
    if (proc.target === 'randomAlly') target = randomLivingAllyId();
    if (proc.target === 'lowestHpAlly') target = lowestHpAllyId();
    if (!target) continue;
    fired.push({
      skillId: Number(proc.skillId) || 0,
      templateId: Number(proc.templateId) || 0,
      targetId: target,
    });
    // AttackType 51 (awakening points) procs add to the awakening meter
    // immediately, clamped to the cap: Eletronavalha +50 on crit. No
    // combat status is stored — the meter is the whole effect — but the
    // client buffer is sent so the trigger is visible in the buff bar.
    if (Number(proc.attackType) === 51) {
      const added = Math.min(Math.max(0, Number(maxAwaken) || 0)
        - Math.max(0, Number(battle.awaken) || 0),
        Math.max(0, Number(proc.valueAdd) || 0));
      if (added > 0) {
        battle.awaken = Math.max(0, Number(battle.awaken) || 0) + added;
        awakenResults.push({
          skillId: Number(proc.skillId) || 0,
          templateId: Number(proc.templateId) || 0,
          added,
        });
      }
      buffers.push({
        bufferId: nextClientBufferId(battle),
        templateId: Number(proc.templateId) || 0,
        sourceId: owner,
        targetId: owner,
        curTurn: duration,
        execFrame: 0,
        seeType: 0,
        exeWay: 1,
        pressedNum: 1,
        damage: [],
        maxTurn: duration,
        unSkillIds: [],
        isPermanent: false,
        curRound: Number(proc.countWay) || -1,
        maxRound: Number(proc.countWay) || -1,
        level: 1,
      });
      continue;
    }
    // AttackType 33 (heal) procs heal immediately, like the Cosmos heal:
    // a percentage of the TARGET's max HP, never overhealing. A full-HP
    // target gets nothing (and the roll is still consumed). The target
    // is the proc's target, not always the owner: Ocean Mirror heals
    // the lowest-HP teammate, not the caster.
    if (Number(proc.attackType) === 33) {
      const hp = battleRoleHp(battle, target);
      if (!hp) continue;
      const missing = hp.maxHp - hp.hp;
      if (missing <= 0) continue;
      const heal = Math.min(missing, Math.max(1,
        Math.floor((hp.maxHp * Number(proc.valuePercent || 0)) / 100)));
      if (heal <= 0) continue;
      setBattleRoleHp(battle, target, hp.hp + heal);
      healResults.push({
        livingId: target,
        damageValue: -heal,
        absorbedValue: 0,
        leftValue: hp.hp + heal,
        hpLimit: hp.maxHp,
        order: 0,
        index: 0,
        isHarmful: false,
        isCrit: false,
        isParry: false,
      });
      continue;
    }
    // AttackType 21 (lifesteal, Bloodthirsty Blade): heal a percentage
    // of the damage this strike dealt, never overhealing. No damage
    // dealt means nothing to steal from.
    if (Number(proc.attackType) === 21) {
      const dealt = Math.max(0, Number(damageDealt) || 0);
      if (dealt <= 0) continue;
      const healed = healOwner(owner,
        Math.floor(dealt * Number(proc.valuePercent || 0) / 100));
      if (healed) healResults.push(healed);
      continue;
    }
    // Stack cap (audit Fase 3, §4): the damage path sums every live
    // status of a type (battleCombatModifiers / damageTakenPercentForTarget),
    // so appending blindly stacked past the buffer's PressCount —
    // Dementia reached -40% block after 4 actions (cap 3, -30%) and a
    // Scorching Shield refire doubled the bonus to +60%. Live stacks
    // are the statuses of this template on this target from this owner
    // (another owner's same-template debuff on the same target is a
    // separate stack); at the cap the oldest stack's expiry is refreshed
    // instead of adding another, and a non-stacking proc (maxStacks 1)
    // refreshes its single live status. The client buffer reuses the
    // refreshed stack's id with pressedNum = the live stack count, so
    // the buff bar shows one icon per (template, target) like the
    // on-act stacker does.
    const maxStacks = Math.max(1, Number(proc.maxStacks) || 1);
    const liveStacks = (battle.activeSkillBuffers || []).filter((entry) => Number(entry.templateId) === Number(proc.templateId)
      && Number(entry.targetId) === target
      && Number(entry.sourceId) === owner
      && Number(entry.expiresRound) >= round
      && (entry.remainingUses == null || Number(entry.remainingUses) > 0)
      && (entry.remainingTurns == null || Number(entry.remainingTurns) > 0)
      && (entry.remainingTriggers == null || Number(entry.remainingTriggers) > 0));
    if (liveStacks.length >= maxStacks) {
      const oldest = [...liveStacks]
        .sort((a, b) => Number(a.expiresRound) - Number(b.expiresRound))[0];
      if (oldest) {
        oldest.expiresRound = round + duration - 1;
        if (Number(proc.attackType) === 38) oldest.remainingUses = duration;
        if (Number(proc.attackType) === 39) oldest.remainingTurns = duration;
        if (Number(proc.attackType) === 15 && Number(proc.countWay) > 0) {
          oldest.remainingTriggers = Math.floor(Number(proc.countWay));
        }
      }
      const bufferId = Number(oldest && oldest.clientBufferId) || nextClientBufferId(battle);
      if (oldest && !Number(oldest.clientBufferId)) oldest.clientBufferId = bufferId;
      buffers.push({
        bufferId,
        templateId: Number(proc.templateId) || 0,
        sourceId: owner,
        targetId: target,
        curTurn: duration,
        execFrame: 0,
        seeType: 0,
        exeWay: 1,
        pressedNum: liveStacks.length,
        damage: [],
        maxTurn: duration,
        unSkillIds: [],
        isPermanent: false,
        curRound: Number(proc.countWay) || -1,
        maxRound: Number(proc.countWay) || -1,
        level: 1,
      });
      continue;
    }
    const status = {
      templateId: Number(proc.templateId) || 0,
      sourceId: owner,
      targetId: target,
      attackType: Number(proc.attackType) || 0,
      valuePercent: Number(proc.valuePercent) || 0,
      expiresRound: round + duration - 1,
    };
    if (VALUE_ADD_ATTACK_TYPES.has(Number(proc.attackType))) {
      status.valueAdd = Number(proc.valueAdd) || 0;
    }
    if (Number(proc.attackType) === 38) status.remainingUses = duration;
    if (Number(proc.attackType) === 39) {
      status.remainingTurns = duration;
      status.disabledCount = Math.max(0, Number(proc.disabledCount) || 0);
    }
    if (Number(proc.attackType) === 15 && Number(proc.countWay) > 0) {
      status.remainingTriggers = Math.floor(Number(proc.countWay));
    }
    if (proc.isSpeed) status.isSpeed = true;
    const bufferId = nextClientBufferId(battle);
    status.clientBufferId = bufferId;
    status.clientMaxTurn = duration;
    status.clientCountWay = Number(proc.countWay) || -1;
    status.clientExeWay = 1;
    status.clientPressedNum = liveStacks.length + 1;
    battle.activeSkillBuffers = (battle.activeSkillBuffers || [])
      .filter((entry) => Number(entry.expiresRound) >= round)
      .concat(status);
    buffers.push({
      bufferId,
      templateId: Number(proc.templateId) || 0,
      sourceId: owner,
      targetId: target,
      curTurn: duration,
      execFrame: 0,
      seeType: 0,
      exeWay: 1,
      pressedNum: liveStacks.length + 1,
      damage: [],
      maxTurn: duration,
      unSkillIds: [],
      isPermanent: false,
      curRound: Number(proc.countWay) || -1,
      maxRound: Number(proc.countWay) || -1,
      level: 1,
    });
  }
  return { buffers, healResults, awakenResults, fired };
}

module.exports = {
  PROC_ATTACK_TYPES,
  applyBattleProcPassives,
  battleRoleHp,
  classifyPassiveProc,
  classifyProcTrigger,
  resolveSylphProcPassives,
  setBattleRoleHp,
};
