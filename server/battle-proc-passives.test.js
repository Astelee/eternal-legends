'use strict';

// Unit tests for server/battle-proc-passives.js — the chance-based combat
// passives (talent procs) behind Diego's Cosmos report (30/12):
//
//  - Perspicácia 20251 (Archer talent, grade 5) was seeded as a PERMANENT
//    self-aura: Dex permanently dealt 30% less damage and showed a red
//    "DANO -30% / Turnos: 99" icon on his own buff bar. It is a proc:
//    10% on attack, -30% damage on the TARGET for 3 turns.
//  - The same shape exists for the other classes (Coração Raivoso 10251,
//    Coração Elemental 30251, Mestre Tático 12151) and for the block/
//    on-act procs.
//  - Auras (Random 100, e.g. Aptidão para Batalha 20551) stay permanent
//    self-statuses; Cosmos DefaultSkills with an event trigger (the AT33
//    heals, Ilusão) are not procs either.
//
// Proven here against the real official 4.2 tables (the ones the server
// reads) plus synthetic battles for the applier, including the AT33 heal
// at the correct value (30% of max HP, never overhealing) and the
// damage-path rule that an AT20 debuff ON the attacker counts (the
// tutorialBattleAttack filter now reads sourceId OR targetId).
// Run: node --test server/battle-proc-passives.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  applyBattleProcPassives,
  battleRoleHp,
  classifyPassiveProc,
  resolveSylphProcPassives,
  setBattleRoleHp,
} = require('./battle-proc-passives');
const { applyStarBattleTriggers } = require('./star-battle');

const CONFIG_DIR = path.join(__dirname, '..', 'artifacts', 'official-4.2-2026-11-24', 'release-config');

function table(name) {
  const data = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, `${name}.json`), 'utf8'));
  return Array.isArray(data) ? data : data[name];
}

const skillTemplates = new Map(
  table('t_s_skilltemplate').map((row) => [Number(row.TemplateId), row]),
);
const bufferRowsById = new Map(
  table('t_s_skillbuffertemplate').map((row) => [Number(row.Id), row]),
);

function classifyReal(skillId, hasSkillTrigger = false) {
  const skill = skillTemplates.get(Number(skillId));
  assert.ok(skill, `skill ${skillId} must exist in the official 4.2 data`);
  const bufferIds = String(skill.BufferIds || '').split(/[|,;]/)
    .map(Number).filter((id) => Number.isInteger(id) && id > 0);
  assert.equal(bufferIds.length, 1, `skill ${skillId} must have exactly one buffer`);
  const template = bufferRowsById.get(bufferIds[0]);
  assert.ok(template, `buffer ${bufferIds[0]} must exist`);
  return classifyPassiveProc({ skill, template, hasSkillTrigger });
}

test('Perspicácia 20251 is an on-attack proc: 10%, -30% damage on the enemy for 3 turns', () => {
  const proc = classifyReal(20251);
  assert.ok(proc, 'Perspicácia must classify as a proc');
  assert.equal(proc.trigger, 'onAttack');
  assert.equal(proc.target, 'enemy');
  assert.equal(proc.chance, 10);
  assert.equal(proc.durationRounds, 3);
  assert.equal(proc.attackType, 20);
  assert.equal(proc.valuePercent, -30);
});

test('Coração Raivoso 10251 is an on-attacked self proc (+30% damage, 3 turns)', () => {
  const proc = classifyReal(10251);
  assert.ok(proc, 'Coração Raivoso must classify as a proc');
  assert.equal(proc.trigger, 'onAttacked');
  assert.equal(proc.target, 'self');
  assert.equal(proc.chance, 10);
  assert.equal(proc.durationRounds, 3);
  assert.equal(proc.attackType, 20);
  assert.equal(proc.valuePercent, 30);
});

test('Coração Elemental 30251 is an on-attack proc on the enemy', () => {
  const proc = classifyReal(30251);
  assert.ok(proc, 'Coração Elemental must classify as a proc');
  assert.equal(proc.trigger, 'onAttack');
  assert.equal(proc.target, 'enemy');
  assert.equal(proc.chance, 10);
  assert.equal(proc.durationRounds, 3);
  assert.equal(proc.attackType, 15);
  // "aumentar o DANO Sofrido pelos alvos em 30%": the enemy takes 30%
  // MORE damage (AT15, target = enemy, read by targetId in
  // damageTakenPercentForTarget).
  assert.equal(proc.valuePercent, 30);
});

test('Mestre Tático 12151 is an on-block self proc (-30% damage taken, 2 turns)', () => {
  const proc = classifyReal(12151);
  assert.ok(proc, 'Mestre Tático must classify as a proc');
  assert.equal(proc.trigger, 'onBlock');
  assert.equal(proc.target, 'self');
  assert.equal(proc.chance, 20);
  assert.equal(proc.durationRounds, 2);
  assert.equal(proc.attackType, 15);
  assert.equal(proc.valuePercent, -30);
});

test('Aptidão para Batalha 20551 (Random 100) is an aura, not a proc', () => {
  assert.equal(classifyReal(20551), null,
    'a Random-100 skill must stay a permanent self-aura');
});

// Audit Fase 6, §12 — Moer Attack rare weapons (50000041-46): "Gain Furious
// Power when crit, increase damage dealt by 7-13%, stacks up to 3, last
// for 2 turns". The buffer is AT20 Random 100, so the plain chance rule
// would call it an aura — but its description names a crit trigger and
// it carries a stack cap (PressCount 3) and a duration (ValidCount 3),
// so it is an onCrit proc with chance 100, not a permanent +7% aura.
test('Moer Attack rare weapons (Random 100, on-crit) are onCrit procs, not auras', () => {
  for (const [skillId, valuePercent] of [
    [50000041, 7], [50000042, 8], [50000043, 10],
    [50000044, 11], [50000045, 12], [50000046, 13],
  ]) {
    const proc = classifyReal(skillId);
    assert.ok(proc, `Moer ${skillId} must classify as a proc`);
    assert.equal(proc.trigger, 'onCrit');
    assert.equal(proc.target, 'self');
    assert.equal(proc.chance, 100, 'a crit always grants Furious Power');
    // The buffer's ValidCount is 3 — the description says 2 turns, but
    // the table is the truth.
    assert.equal(proc.durationRounds, 3);
    assert.equal(proc.maxStacks, 3, 'PressCount 3 = stacks up to 3');
    assert.equal(proc.attackType, 20);
    assert.equal(proc.valuePercent, valuePercent);
  }
});

// The only other AT20 Random-100 skills whose description matches a crit
// phrase are the Talentskill mastery tiers ("Critical DMG increase") —
// ValidCount -1 and PressCount 0, so they stay auras.
test('Talentskill mastery tiers (Random 100, VC -1, PC 0) stay auras', () => {
  for (const skillId of [10120200, 10120400, 10120600, 10140200, 10140400, 10140600]) {
    assert.equal(classifyReal(skillId), null,
      `mastery tier ${skillId} must stay a permanent aura`);
  }
});

test('Cosmos DefaultSkills are not procs: auras (Random 100) and triggered heals', () => {
  // 80202 DANO +30%, 80702 crit +20%, 81102 damage taken -30%: auras.
  assert.equal(classifyReal(80202), null);
  assert.equal(classifyReal(80702), null);
  assert.equal(classifyReal(81102), null);
  // 80603 (heal on attack) and 81203 (heal on block) have Random < 100
  // but a Cosmos event trigger — star-battle.js owns them, not the proc
  // mechanism. Without the trigger flag they WOULD classify as procs,
  // which is why the flag exists.
  assert.equal(classifyReal(80603, true), null);
  assert.equal(classifyReal(81203, true), null);
  assert.ok(classifyReal(80603, false),
    'without a trigger flag the heal skill classifies as a proc (guard)');
});

const HERO_ID = 1;
const ENEMY_ID = 99;

function perspicaciaProc(owner = HERO_ID) {
  return {
    ownerLivingId: owner,
    skillId: 20251,
    templateId: 20251,
    trigger: 'onAttack',
    target: 'enemy',
    chance: 10,
    durationRounds: 3,
    attackType: 20,
    valuePercent: -30,
    valueAdd: 0,
    countWay: -1,
  };
}

test('Perspicácia fires on a hit roll: temp -30% status on the enemy + client buffer', () => {
  const battle = {
    round: 5,
    activeSkillBuffers: [],
    procPassives: [perspicaciaProc()],
  };
  const { buffers, healResults } = applyBattleProcPassives(battle, {
    actorId: HERO_ID,
    targetId: ENEMY_ID,
    actorDealtDamage: true,
    random: () => 0.05,
  });
  assert.deepEqual(healResults, []);
  assert.equal(buffers.length, 1, 'one client buffer for the debuff');
  const buffer = buffers[0];
  assert.equal(buffer.templateId, 20251);
  assert.equal(buffer.targetId, ENEMY_ID, 'the debuff is ON the enemy, not the hero');
  assert.equal(buffer.sourceId, HERO_ID);
  assert.equal(buffer.curTurn, 3);
  assert.equal(buffer.maxTurn, 3);
  assert.ok(buffer.bufferId >= 100000000, 'cast/stack buffer ids never collide with template ids');
  const status = battle.activeSkillBuffers.find((entry) => Number(entry.templateId) === 20251);
  assert.ok(status, 'the temp status is in the battle');
  assert.equal(status.targetId, ENEMY_ID);
  assert.equal(status.sourceId, HERO_ID);
  assert.equal(status.attackType, 20);
  assert.equal(status.valuePercent, -30);
  assert.equal(status.expiresRound, 7, 'round 5 + 3 turns - 1');
  assert.equal(status.clientBufferId, buffer.bufferId, 'status links to its client buffer for sync');
  // Nothing on the hero himself: no self-debuff, no red icon.
  assert.ok(!battle.activeSkillBuffers.some((entry) => Number(entry.targetId) === HERO_ID),
    'the hero must not carry his own Perspicácia debuff');
});

test('Perspicácia does not fire when the roll misses or the hero dealt no damage', () => {
  const missed = {
    round: 5, activeSkillBuffers: [], procPassives: [perspicaciaProc()],
  };
  assert.deepEqual(applyBattleProcPassives(missed, {
    actorId: HERO_ID, targetId: ENEMY_ID, actorDealtDamage: true, random: () => 0.5,
  }).buffers, [], 'a 50 roll misses a 10% proc');
  assert.deepEqual(missed.activeSkillBuffers, []);

  const noDamage = {
    round: 5, activeSkillBuffers: [], procPassives: [perspicaciaProc()],
  };
  assert.deepEqual(applyBattleProcPassives(noDamage, {
    actorId: HERO_ID, targetId: ENEMY_ID, actorDealtDamage: false, random: () => 0.01,
  }).buffers, [], 'a pure buff / missed attack rolls no on-attack proc');
  assert.deepEqual(noDamage.activeSkillBuffers, []);
});

test('on-attacked and on-block procs fire on the defender, not the attacker', () => {
  const battle = {
    round: 2,
    activeSkillBuffers: [],
    procPassives: [
      {
        ownerLivingId: ENEMY_ID, skillId: 10251, templateId: 10251,
        trigger: 'onAttacked', target: 'self', chance: 10, durationRounds: 3,
        attackType: 20, valuePercent: 30, valueAdd: 0, countWay: -1,
      },
      {
        ownerLivingId: ENEMY_ID, skillId: 12151, templateId: 12151,
        trigger: 'onBlock', target: 'self', chance: 20, durationRounds: 3,
        attackType: 15, valuePercent: -15, valueAdd: 0, countWay: -1,
      },
    ],
  };
  // The hero hits the enemy (no block): only the on-attacked proc rolls.
  const hit = applyBattleProcPassives(battle, {
    actorId: HERO_ID, targetId: ENEMY_ID,
    actorDealtDamage: true, targetWasAttacked: true, targetBlocked: false,
    random: () => 0.05,
  });
  assert.equal(hit.buffers.length, 1);
  assert.equal(hit.buffers[0].templateId, 10251);
  assert.equal(hit.buffers[0].targetId, ENEMY_ID, 'the self-buff lands on the attacked enemy');
  // The hero hits the enemy and the enemy blocks: the on-block proc rolls too.
  const blocked = applyBattleProcPassives(battle, {
    actorId: HERO_ID, targetId: ENEMY_ID,
    actorDealtDamage: true, targetWasAttacked: true, targetBlocked: true,
    random: () => 0.05,
  });
  assert.ok(blocked.buffers.some((buffer) => buffer.templateId === 12151),
    'the on-block proc fires when the defender blocks');
});

test('AT33 proc heals immediately at the correct value and never overheals', () => {
  const battle = {
    round: 3,
    heroHp: 5000,
    heroMaxHp: 10000,
    activeSkillBuffers: [],
    procPassives: [
      {
        ownerLivingId: HERO_ID, skillId: 310, templateId: 310,
        trigger: 'onAct', target: 'self', chance: 10, durationRounds: 1,
        attackType: 33, valuePercent: 10, valueAdd: 0, countWay: -1,
      },
    ],
  };
  const { buffers, healResults } = applyBattleProcPassives(battle, {
    actorId: HERO_ID, random: () => 0.05,
  });
  assert.deepEqual(buffers, [], 'a heal proc sends no client buffer of its own');
  assert.equal(healResults.length, 1);
  assert.equal(healResults[0].livingId, HERO_ID);
  assert.equal(healResults[0].damageValue, -1000, '10% of 10000 max HP');
  assert.equal(healResults[0].leftValue, 6000);
  assert.equal(battle.heroHp, 6000, 'the battle HP is updated immediately');
  // A full-HP hero gets nothing.
  const full = {
    round: 3, heroHp: 10000, heroMaxHp: 10000, activeSkillBuffers: [],
    procPassives: battle.procPassives,
  };
  assert.deepEqual(applyBattleProcPassives(full, {
    actorId: HERO_ID, random: () => 0.05,
  }).healResults, []);
});

test('Cosmos heal on attack fires at 30% (not 3%) when the hero is damaged', () => {
  // The 80603 status battlePassiveSkillEffects builds for a grade-20
  // Blessed Health star: valuePercent already level-scaled (3 x 10).
  const battle = {
    round: 4,
    heroHp: 7000,
    heroMaxHp: 10000,
    activeSkillBuffers: [
      {
        templateId: 80603, sourceId: HERO_ID, targetId: HERO_ID,
        attackType: 33, valuePercent: 30, expiresRound: Number.MAX_SAFE_INTEGER,
        permanent: true, healTrigger: 'afterAttack', healChance: 10,
        healCooldownRounds: 5, nextAvailableRound: 0,
      },
    ],
  };
  const { healResults, events } = applyStarBattleTriggers(battle, {
    heroId: HERO_ID, heroMaxHp: 10000, heroDealtDamage: true, random: () => 0.05,
  });
  assert.equal(healResults.length, 1, 'the heal fires on a hit roll');
  assert.equal(healResults[0].damageValue, -3000, '30% of 10000 max HP — not 3%');
  assert.equal(healResults[0].leftValue, 10000, 'capped at max HP');
  assert.equal(events[0].type, 'star-heal');
  assert.equal(events[0].heal, 3000);
  // A full-HP hero never sees the heal — that is why Diego "never saw it
  // activate" in the Chimera fight, where he blocks/mitigates everything
  // and stays at full HP.
  const fullHpBattle = { ...battle, heroHp: 10000, activeSkillBuffers: battle.activeSkillBuffers.map((s) => ({ ...s, nextAvailableRound: 0 })) };
  assert.deepEqual(applyStarBattleTriggers(fullHpBattle, {
    heroId: HERO_ID, heroMaxHp: 10000, heroDealtDamage: true, random: () => 0.05,
  }).healResults, [], 'no heal at full HP');
});

test('Bloodthirsty Blade 10050901 is an on-attack lifesteal proc: 30% chance, 30% of damage dealt', () => {
  const proc = classifyReal(10050901);
  assert.ok(proc, 'Bloodthirsty Blade must classify as a proc');
  assert.equal(proc.trigger, 'onAttack', 'lifesteal rolls after the strike, not onAct');
  assert.equal(proc.target, 'self');
  assert.equal(proc.chance, 30);
  assert.equal(proc.attackType, 21);
  assert.equal(proc.valuePercent, 30);
});

test('AT21 lifesteal heals 30% of the damage dealt and never overheals', () => {
  // The guard actor: livingId 0x20000000 + guardId (5 = Bloody Berserker).
  const GUARD_ID = 0x20000000 + 5;
  const battle = {
    round: 3,
    guardActor: { livingId: GUARD_ID, hp: 7000, maxHp: 10000 },
    activeSkillBuffers: [],
    procPassives: [
      {
        ownerLivingId: GUARD_ID, skillId: 10050901, templateId: 10050901,
        trigger: 'onAttack', target: 'self', chance: 30, durationRounds: 1,
        attackType: 21, valuePercent: 30, valueAdd: 0, countWay: -1,
      },
    ],
  };
  const { buffers, healResults } = applyBattleProcPassives(battle, {
    actorId: GUARD_ID, actorDealtDamage: true, damageDealt: 10000, random: () => 0.05,
  });
  assert.deepEqual(buffers, [], 'a lifesteal proc sends no client buffer of its own');
  assert.equal(healResults.length, 1);
  assert.equal(healResults[0].livingId, GUARD_ID);
  assert.equal(healResults[0].damageValue, -3000, '30% of 10000 damage dealt');
  assert.equal(healResults[0].leftValue, 10000, 'capped at max HP');
  assert.equal(battle.guardActor.hp, 10000, 'the guard HP is updated immediately');
  // No damage dealt means nothing to steal from, even on a hit roll.
  const noDamage = {
    round: 3,
    guardActor: { livingId: GUARD_ID, hp: 7000, maxHp: 10000 },
    activeSkillBuffers: [],
    procPassives: battle.procPassives,
  };
  assert.deepEqual(applyBattleProcPassives(noDamage, {
    actorId: GUARD_ID, actorDealtDamage: true, damageDealt: 0, random: () => 0.05,
  }).healResults, []);
  // A full-HP guard gets nothing.
  const full = {
    round: 3,
    guardActor: { livingId: GUARD_ID, hp: 10000, maxHp: 10000 },
    activeSkillBuffers: [],
    procPassives: battle.procPassives,
  };
  assert.deepEqual(applyBattleProcPassives(full, {
    actorId: GUARD_ID, actorDealtDamage: true, damageDealt: 10000, random: () => 0.05,
  }).healResults, []);
});

test('C5: setBattleRoleHp without maxHp must not collapse maxHp to 1', () => {
  // Diego, 2026-12-30 (C5): heal procs call setBattleRoleHp with only
  // (battle, livingId, hp) to change HP alone. Number(null) is 0, which
  // IS finite, so the old `Number.isFinite(Number(maxHp))` test treated
  // an omitted maxHp as 0 and wrote maxHp = max(1, 0) = 1 onto the role.
  // Every proc heal then collapsed the target's maxHp to 1, and the
  // per-target strike ceiling (maxHp/5, floored at 1) capped every later
  // hit on that role at 1 damage while its HP stayed full.
  const GUARD_ID = 0x20000000 + 3;
  const battle = {
    round: 3,
    guardActor: { livingId: GUARD_ID, hp: 7000, maxHp: 10000 },
    activeSkillBuffers: [],
  };
  setBattleRoleHp(battle, GUARD_ID, 8000);
  assert.equal(battle.guardActor.hp, 8000, 'the heal lands');
  assert.equal(battle.guardActor.maxHp, 10000,
    'an omitted maxHp must leave maxHp alone (was: collapsed to 1)');
  setBattleRoleHp(battle, GUARD_ID, 9000, undefined);
  assert.equal(battle.guardActor.maxHp, 10000, 'explicit undefined maxHp is also omitted');
  setBattleRoleHp(battle, GUARD_ID, 9500, NaN);
  assert.equal(battle.guardActor.maxHp, 10000, 'a NaN maxHp must not overwrite maxHp');
  // An explicit maxHp still writes (the AT50 revert path).
  setBattleRoleHp(battle, GUARD_ID, 9500, 12000);
  assert.equal(battle.guardActor.hp, 9500);
  assert.equal(battle.guardActor.maxHp, 12000);
  // The hero path behaves the same.
  const heroBattle = { round: 1, heroHp: 5000, heroMaxHp: 8000 };
  setBattleRoleHp(heroBattle, 1, 6000);
  assert.equal(heroBattle.heroHp, 6000);
  assert.equal(heroBattle.heroMaxHp, 8000, 'hero maxHp untouched by an HP-only call');
});

test('battleRoleHp handles the Sylph (audit §2: the periodic path reads battle.sylphActor, the proc heal must too)', () => {
  const SYLPH_ID = 5;
  const battle = {
    round: 3,
    heroHp: 9000,
    heroMaxHp: 10000,
    sylphActor: { livingId: SYLPH_ID, hp: 4000, maxHp: 8000 },
    guardActor: { livingId: 6, hp: 7000, maxHp: 10000 },
    allyHp: [5000],
    allyMaxHp: [6000],
    allyLivingIds: [2],
    enemyHp: [1000],
    enemyMaxHp: [2000],
    enemyLivingIds: [4],
    activeSkillBuffers: [],
  };
  assert.deepEqual(battleRoleHp(battle, SYLPH_ID), { hp: 4000, maxHp: 8000 },
    'the Sylph reads from battle.sylphActor, not from a missing fallback');
  setBattleRoleHp(battle, SYLPH_ID, 6000);
  assert.equal(battle.sylphActor.hp, 6000, 'the Sylph HP is written back');
  // A heal through the proc path lands on the Sylph and never overheals.
  setBattleRoleHp(battle, SYLPH_ID, Math.min(8000, battle.sylphActor.hp + 5000));
  assert.equal(battle.sylphActor.hp, 8000, 'capped at the Sylph max HP');
  // The other roles still resolve (the Sylph branch did not displace them).
  assert.deepEqual(battleRoleHp(battle, 1), { hp: 9000, maxHp: 10000 });
  assert.deepEqual(battleRoleHp(battle, 2), { hp: 5000, maxHp: 6000 });
  assert.deepEqual(battleRoleHp(battle, 4), { hp: 1000, maxHp: 2000 });
  assert.deepEqual(battleRoleHp(battle, 6), { hp: 7000, maxHp: 10000 });
  assert.equal(battleRoleHp(battle, 999), null, 'an unknown livingId reads nothing');
});

test('AT20 speed rows are flagged isSpeed in the proc path, damage rows are not', () => {
  // No UseWay-2 skill in the 4.2 data carries a speed buffer with a
  // chance roll (the speed rows ride on UseWay-1 casts), so the flag is
  // proven here with a synthetic UseWay-2 skill carrying the real
  // buffer rows — the flag logic is what the test pins, not a live
  // vector. Buffer 40162: "Speed -50%", R 40, VC 2.
  const speedTemplate = bufferRowsById.get(40162);
  assert.ok(speedTemplate, 'buffer 40162 must exist in the official 4.2 data');
  assert.equal(Number(speedTemplate.AttackType), 20);
  const speedProc = classifyPassiveProc({
    skill: { TemplateId: 40162, UseWay: 2, BufferIds: '40162', Description_en: '' },
    template: speedTemplate,
  });
  assert.ok(speedProc, 'a 40% AT20 speed buffer classifies as a proc');
  assert.equal(speedProc.isSpeed, true, 'the speed proc is flagged, so the damage sum skips it');
  // A damage AT20 proc (Perspicácia 20251, -30%) is not flagged.
  const damageProc = classifyReal(20251);
  assert.ok(damageProc, 'Perspicácia 20251 must classify as a proc');
  assert.equal(damageProc.isSpeed, false, 'a damage AT20 proc is not a speed row');
});

// Audit Fase 3, §4 — proc stacking: the damage path sums every live
// status of a type, so a proc that refires must respect the buffer's
// PressCount (stack cap) and refresh at the cap instead of appending
// forever. Dementia 741201 stacks to 3 (-10% block each); Scorching
// Shield 704201 does not stack (PressCount 0) — a refire refreshes the
// single +30% status instead of doubling it to +60%.
function sylphBattle(procIds, { round = 1 } = {}) {
  return {
    round,
    awaken: 100,
    heroHp: 5000,
    heroMaxHp: 10000,
    sylphActor: { livingId: 1001, hp: 4000, maxHp: 8000 },
    guardActor: { livingId: 1002, hp: 9000, maxHp: 9000 },
    allyLivingIds: [],
    allyHp: [],
    allyMaxHp: [],
    enemyLivingIds: [ENEMY_ID],
    enemyHp: [8000],
    enemyMaxHp: [8000],
    activeSkillBuffers: [],
    clientBufferSeq: 0,
    procPassives: resolveSylphProcPassives(procIds, {
      skillTemplates, bufferRowsById, ownerLivingId: HERO_ID,
    }),
  };
}

test('Dementia 741201 caps at 3 stacks: a 4th fire refreshes, never -40% block', () => {
  const [proc] = resolveSylphProcPassives([741201], {
    skillTemplates, bufferRowsById, ownerLivingId: HERO_ID,
  });
  assert.ok(proc, 'Dementia must resolve as a proc');
  assert.equal(proc.maxStacks, 3, 'PressCount 3 is the stack cap');
  assert.equal(proc.chance, 100, 'Dementia is deterministic (Random 100, no chance text)');
  const battle = sylphBattle([741201]);
  for (let action = 0; action < 4; action += 1) {
    const outcome = applyBattleProcPassives(battle, {
      actorId: HERO_ID, targetId: ENEMY_ID, actorDealtDamage: true,
      targetWasAttacked: true, random: () => 0,
    });
    assert.equal(outcome.fired.length, 1, `action ${action + 1} fires Dementia`);
  }
  const stacks = battle.activeSkillBuffers.filter((entry) => Number(entry.templateId) === 741201);
  assert.equal(stacks.length, 3, 'four fires leave exactly 3 live stacks');
  assert.equal(stacks.reduce((sum, entry) => sum + (Number(entry.valueAdd) || 0), 0), -30,
    'the summed block mod is -30%, never -40%');
  assert.ok(stacks.every((entry) => Number(entry.expiresRound) >= 1),
    'every stack is live in round 1');
});

test('Scorching Shield 704201 refire refreshes the single +30% status, never +60%', () => {
  const [proc] = resolveSylphProcPassives([704201], {
    skillTemplates, bufferRowsById, ownerLivingId: HERO_ID,
  });
  assert.ok(proc, 'Scorching Shield must resolve as a proc');
  assert.equal(proc.maxStacks, 1, 'PressCount 0 means no stacking');
  assert.equal(proc.chance, 15, 'the 15% comes from the buffer Random');
  assert.equal(proc.isSpeed, false, '"DMG Dealt +30%" is damage, not a speed row');
  const battle = sylphBattle([704201]);
  const first = applyBattleProcPassives(battle, {
    actorId: ENEMY_ID, targetId: HERO_ID, actorDealtDamage: true,
    targetWasAttacked: true, random: () => 0,
  });
  assert.equal(first.buffers.length, 1, 'first fire adds one status + buffer');
  const firstBufferId = first.buffers[0].bufferId;
  battle.round = 2;
  const second = applyBattleProcPassives(battle, {
    actorId: ENEMY_ID, targetId: HERO_ID, actorDealtDamage: true,
    targetWasAttacked: true, random: () => 0,
  });
  assert.equal(second.buffers.length, 1, 'the refire still reports one buffer (refresh)');
  assert.equal(second.buffers[0].bufferId, firstBufferId,
    'the refresh reuses the live stack\'s client buffer id');
  assert.equal(second.buffers[0].pressedNum, 1, 'one live stack after the refresh');
  const statuses = battle.activeSkillBuffers.filter((entry) => Number(entry.templateId) === 704201);
  assert.equal(statuses.length, 1, 'exactly one live Scorching Shield status');
  assert.equal(statuses[0].valuePercent, 30, 'the bonus stays +30%, never +60%');
  assert.equal(statuses[0].expiresRound, 4, 'round 2 + 3 turns - 1: the duration refreshes');
});

test('Radiant Soul 749201 caps at 3 stacks like Dementia', () => {
  const [proc] = resolveSylphProcPassives([749201], {
    skillTemplates, bufferRowsById, ownerLivingId: HERO_ID,
  });
  assert.ok(proc, 'Radiant Soul must resolve as a proc');
  assert.equal(proc.maxStacks, 3, 'PressCount 3 is the stack cap');
  const battle = sylphBattle([749201]);
  for (let action = 0; action < 5; action += 1) {
    applyBattleProcPassives(battle, {
      actorId: HERO_ID, targetId: ENEMY_ID, actorDealtDamage: true,
      targetWasAttacked: true, random: () => 0,
    });
  }
  const stacks = battle.activeSkillBuffers.filter((entry) => Number(entry.templateId) === 749201);
  assert.equal(stacks.length, 3, 'five fires leave exactly 3 live stacks');
  assert.equal(stacks.reduce((sum, entry) => sum + (Number(entry.valueAdd) || 0), 0), -30,
    'the summed crit mod is -30%, never -50%');
});

test('classifyPassiveProc carries maxStacks: Perspicácia refreshes instead of doubling', () => {
  const proc = classifyReal(20251);
  assert.equal(proc.maxStacks, 1, 'Perspicácia PressCount 0: no stacking');
  const battle = {
    round: 5, activeSkillBuffers: [], procPassives: [{ ...perspicaciaProc(), maxStacks: 1 }],
  };
  for (let fire = 0; fire < 2; fire += 1) {
    applyBattleProcPassives(battle, {
      actorId: HERO_ID, targetId: ENEMY_ID, actorDealtDamage: true, random: () => 0.05,
    });
  }
  const statuses = battle.activeSkillBuffers.filter((entry) => Number(entry.templateId) === 20251);
  assert.equal(statuses.length, 1, 'two fires leave one live -30% status');
  assert.equal(statuses[0].valuePercent, -30, 'the enemy damage cut stays -30%, never -60%');
});

test('[Inspire] randomAlly: the proc lands on a living random ally, never a dead one', () => {
  // Audit Fase 3, §5: the Frost Leopardman mastery [Inspire] (10180601)
  // targets 'randomAlly' — a new target kind in the applier. Candidates
  // are the hero, the guard and the allied troops; the dead are skipped.
  const GUARD_ID = 0x20000008;
  const inspireProc = {
    ownerLivingId: GUARD_ID,
    skillId: 10180600,
    templateId: 10180601,
    trigger: 'onAct',
    target: 'randomAlly',
    chance: 30,
    durationRounds: 2,
    maxStacks: 1,
    attackType: 20,
    valuePercent: 15,
    valueAdd: 0,
    countWay: -1,
  };
  const battle = {
    round: 5,
    activeSkillBuffers: [],
    procPassives: [inspireProc],
    heroHp: 1000,
    heroMaxHp: 1000,
    guardActor: { livingId: GUARD_ID, hp: 500, maxHp: 500 },
    allyLivingIds: [11],
    allyHp: [300],
    allyMaxHp: [300],
  };
  // The same `random` feeds the chance roll first (roll*100 < chance)
  // and the target pick second, so the test sequences it: 0.0 to pass
  // the 30% roll, then the pick value.
  const nextRandom = (pick) => {
    let calls = 0;
    return () => (calls++ === 0 ? 0.0 : pick);
  };
  // random 0.0 picks the first candidate (the hero).
  const toHero = applyBattleProcPassives(battle, {
    actorId: GUARD_ID, targetId: 0, actorDealtDamage: false, random: nextRandom(0.0),
  });
  assert.equal(toHero.buffers.length, 1, 'the proc must fire (chance 30, roll 0)');
  assert.equal(toHero.buffers[0].targetId, 1, 'roll 0.0 picks the hero');
  assert.equal(toHero.buffers[0].templateId, 10180601);
  assert.equal(toHero.buffers[0].curTurn, 2, 'duration is the [Inspire] buffer ValidCount');
  // random 0.99 picks the last candidate (the troop).
  const toTroop = applyBattleProcPassives(battle, {
    actorId: GUARD_ID, targetId: 0, actorDealtDamage: false, random: nextRandom(0.99),
  });
  assert.equal(toTroop.buffers[0].targetId, 11, 'roll 0.99 picks the troop');
  // A dead troop is not a candidate: roll 0.99 now picks the guard.
  battle.allyHp = [0];
  const toGuard = applyBattleProcPassives(battle, {
    actorId: GUARD_ID, targetId: 0, actorDealtDamage: false, random: nextRandom(0.99),
  });
  assert.equal(toGuard.buffers[0].targetId, GUARD_ID, 'a dead ally is skipped');
  // The proc only rolls when its owner acts.
  const wrongActor = applyBattleProcPassives(battle, {
    actorId: 1, targetId: 0, actorDealtDamage: false, random: nextRandom(0.0),
  });
  assert.equal(wrongActor.buffers.length, 0, 'no fire when the hero acts instead of the guard');
});
