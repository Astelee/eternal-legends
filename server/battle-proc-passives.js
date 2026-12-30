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
// originating strike — none of them is a proc.
const PROC_ATTACK_TYPES = new Set([14, 15, 16, 17, 20, 31, 33, 38, 39, 43]);

// AttackValue-based types (the modifier rides on valueAdd, not
// valuePercent) — the same split battlePassiveSkillEffects uses.
const VALUE_ADD_ATTACK_TYPES = new Set([16, 31, 43]);

const ATTACKED_PHRASES = [
  'quando atacado', 'ao ser atacado', 'ao sofrer dano', 'ao sofrer dan',
  'when attacked', 'when being attacked', 'when taking damage',
  'when damaged', 'upon being attacked',
];
const BLOCK_PHRASES = [
  'após um bloqueio', 'apos um bloqueio', 'ao bloquear', 'após o bloqueio',
  'after block', 'when block', 'upon blocking', 'after blocking',
];
const ACT_PHRASES = [
  'ao agir', 'when acting', 'on act', 'upon acting',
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
  const chance = Number(template.Random) || 0;
  if (!(chance > 0 && chance < 100)) return null;
  const durationRounds = Math.max(1, Number(template.ValidCount) || 1);
  const attackData = Number(template.AttackData) || 0;
  return {
    skillId: Number(skill.TemplateId) || 0,
    templateId: Number(template.Id) || Number(template.TemplateId) || 0,
    trigger: classifyProcTrigger(skill, attackData),
    target: attackData === 2 ? 'enemy' : 'self',
    chance,
    durationRounds,
    attackType,
    valuePercent: Number(template.ValuePercent) || 0,
    valueAdd: VALUE_ADD_ATTACK_TYPES.has(attackType)
      ? Number(template.AttackValue) || 0 : 0,
    countWay: clientBufferCountWay(template),
  };
}

// Current / max HP of a battle role, for the AT33 proc heal. The Sylph
// actor has no HP fields on the battle object, so a proc owned by the pet
// cannot heal here (returns null and the heal is skipped).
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
// this point, never re-applied.
function setBattleRoleHp(battle, livingId, hp) {
  if (!battle || typeof battle !== 'object') return;
  const id = Number(livingId) || 0;
  if (!id) return;
  const value = Math.max(0, Number(hp) || 0);
  if (id === 1) {
    battle.heroHp = value;
    return;
  }
  const guard = battle.guardActor;
  if (guard && Number(guard.livingId) === id) {
    guard.hp = value;
    return;
  }
  const allyIndex = (battle.allyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (allyIndex >= 0) {
    battle.allyHp[allyIndex] = value;
    return;
  }
  const enemyIndex = (battle.enemyLivingIds || []).findIndex((entry) => Number(entry) === id);
  if (enemyIndex >= 0) battle.enemyHp[enemyIndex] = value;
}

function procApplies(proc, { actorId, targetId, actorDealtDamage, targetWasAttacked, targetBlocked }) {
  const owner = Number(proc.ownerLivingId) || 0;
  if (!owner) return false;
  if (proc.trigger === 'onAttack') {
    return owner === Number(actorId) && Boolean(actorDealtDamage);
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

// Rolls every applicable proc for one strike and applies the ones that
// fire. `random` defaults to Math.random; tests pass a deterministic
// function. Returns { buffers, healResults }: the client-buffer entries
// for the AttackOrderMsg and the immediate heal results (AT33 procs) to
// merge into the order's damageResults — the same shape the Cosmos heal
// uses (negative damageValue = healing).
function applyBattleProcPassives(battle, {
  actorId = 0,
  targetId = 0,
  actorDealtDamage = false,
  targetWasAttacked = false,
  targetBlocked = false,
  random = Math.random,
} = {}) {
  const buffers = [];
  const healResults = [];
  if (!battle || typeof battle !== 'object') return { buffers, healResults };
  const procs = Array.isArray(battle.procPassives) ? battle.procPassives : [];
  if (!procs.length) return { buffers, healResults };
  const round = Math.max(0, Number(battle.round) || 0);
  const roll = typeof random === 'function' ? random : Math.random;
  for (const proc of procs) {
    if (!proc || typeof proc !== 'object') continue;
    if (!procApplies(proc, { actorId, targetId, actorDealtDamage, targetWasAttacked, targetBlocked })) continue;
    if (!(roll() * 100 < Number(proc.chance))) continue;
    const owner = Number(proc.ownerLivingId) || 0;
    const duration = Math.max(1, Number(proc.durationRounds) || 1);
    const target = proc.target === 'enemy' ? Number(targetId) || 0 : owner;
    if (!target) continue;
    // AttackType 33 (heal) procs heal immediately, like the Cosmos heal:
    // a percentage of the owner's max HP, never overhealing. A full-HP
    // owner gets nothing (and the roll is still consumed).
    if (Number(proc.attackType) === 33) {
      const hp = battleRoleHp(battle, owner);
      if (!hp) continue;
      const missing = hp.maxHp - hp.hp;
      if (missing <= 0) continue;
      const heal = Math.min(missing, Math.max(1,
        Math.floor((hp.maxHp * Number(proc.valuePercent || 0)) / 100)));
      if (heal <= 0) continue;
      setBattleRoleHp(battle, owner, hp.hp + heal);
      healResults.push({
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
    if (Number(proc.attackType) === 38) status.remainingUses = 1;
    if (Number(proc.attackType) === 39) status.remainingTurns = duration;
    if (Number(proc.attackType) === 15 && Number(proc.countWay) > 0) {
      status.remainingTriggers = Math.floor(Number(proc.countWay));
    }
    const bufferId = nextClientBufferId(battle);
    status.clientBufferId = bufferId;
    status.clientMaxTurn = duration;
    status.clientCountWay = Number(proc.countWay) || -1;
    status.clientExeWay = 1;
    status.clientPressedNum = 1;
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
      pressedNum: 1,
      damage: [],
      maxTurn: duration,
      unSkillIds: [],
      isPermanent: false,
      curRound: Number(proc.countWay) || -1,
      maxRound: Number(proc.countWay) || -1,
      level: 1,
    });
  }
  return { buffers, healResults };
}

module.exports = {
  PROC_ATTACK_TYPES,
  applyBattleProcPassives,
  battleRoleHp,
  classifyPassiveProc,
  classifyProcTrigger,
  setBattleRoleHp,
};
