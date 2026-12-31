'use strict';

// Audit Fase 4 (tropas) — unit tests for the 11 troop HighSkills' effect
// TYPES (official 4.2, one per MasterType):
//   11 Lancer      AT20 enemy DMG dealt -25%     21 Hunter     AT31 enemy receiveCrit +30
//   31 Paladin     AT31 enemy receiveCrit +50    41 Griffin    AT14 enemy healing -50%
//   51 Priest      AT20 enemy DMG dealt -15%     61 Knight     AT16 enemy crit rate -50
//   71 Angel       AT15 ally DMG received -15%   81 Templar    AT43 enemy block -50
//   91 Warlock     AT14 enemy healing -30%       86 Demon Knight AT17 enemy crit DMG -30%
//   96 Dark Angel  AT15 ally DMG received -10%
//
// What is proven where:
//  - Config truth (this file): every HighSkill exists with UseWay 1,
//    SkillRandom 50, one buffer, Random 100, ValidCount 2, and the buffer
//    row carries the expected AttackType/value — in BOTH the official 4.2
//    capture (the source) and the bundled runtime config (what the server
//    loads). Same for the 11 DefaultSpecialTemps (HP Transformation +5%).
//  - Effect readers (this file): the exported pure functions that
//    translate the stored buffers into combat numbers —
//    damageTakenPercentForTarget (AT15), sumStatusModifier + crit/block
//    primitives (AT16/17/31/43) — fed with statuses in the exact shape
//    the buffer store writes (tutorialSylphSkillBuffers, index.js:27550).
//  - Target resolution (this file): skillDamageTargetIndexes and
//    enemySkillTargets with the real skill rows.
//  - End-to-end execution (troop-highskill-remaining.integration.test.js):
//    the 9 remaining skills cast + land in a real Wilds Chimera fight,
//    51 cuts the Chimera damage to exactly 0.85x and 96 to exactly 0.90x,
//    61 suppresses Chimera crits (45% base -> 10% observed), 86 cuts
//    Chimera crit damage to exactly 1.05x, 21/31 raise troop crits on the
//    Chimera above the 2% floor, 81 cuts Chimera blocks from ~40% to ~3%.
//    The AT14 heal-reduction (41/91) has no battle observable — the
//    Chimera never heals — so it is proven here at the reader level only
//    (the heal branch sums AT14 on the healed target, index.js:30560),
//    and its buffer landing is proven by the integration test.
//  - isHeroHeal (index.js:29837) is hero-only by construction and feeds
//    only isSylphHeal; P13's parallel isTroopHeal (index.js:29595) owns
//    the troop-heal path and is proven by the integration test (71 in
//    P13, 96 here). No code change was needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  emptyCombatModifiers,
  sumStatusModifier,
  critChancePercent,
  critMultiplier,
  rollCrit,
  blockChancePercent,
  rollBlock,
} = require('./combat-mechanics');
const { damageTakenPercentForTarget } = require('./advanced-talent-battle');
const { skillDamageTargetIndexes } = require('./skill-combat');
const { enemySkillTargets } = require('./battle-targets');

function loadLooseConfig(prefix) {
  const dir = path.join(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(dir).find((entry) => entry.startsWith(prefix));
  assert.ok(file, `loose config ${prefix} exists`);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}
function loadOfficialConfig(capture, file) {
  const parsed = JSON.parse(fs.readFileSync(path.join(
    __dirname, '..', 'artifacts', capture, 'release-config', file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

// Expected HighSkill truth (official 4.2): skill -> buffer, AttackType,
// value field, value, AcceptObject. Buffer values: AT20/15/14/17 use
// ValuePercent; AT31/16/43 use AttackValue.
const HIGH_SKILLS = [
  { skill: 11, buffer: 11, attackType: 20, field: 'ValuePercent', value: -25, ao: 6 },
  { skill: 21, buffer: 21, attackType: 31, field: 'AttackValue', value: 30, ao: 3 },
  { skill: 31, buffer: 31, attackType: 31, field: 'AttackValue', value: 50, ao: 6 },
  { skill: 41, buffer: 41, attackType: 14, field: 'ValuePercent', value: -50, ao: 1 },
  { skill: 51, buffer: 51, attackType: 20, field: 'ValuePercent', value: -15, ao: 3 },
  { skill: 61, buffer: 61, attackType: 16, field: 'AttackValue', value: -50, ao: 1 },
  { skill: 71, buffer: 71, attackType: 15, field: 'ValuePercent', value: -15, ao: 5 },
  { skill: 81, buffer: 81, attackType: 43, field: 'AttackValue', value: -50, ao: 6 },
  { skill: 91, buffer: 91, attackType: 14, field: 'ValuePercent', value: -30, ao: 3 },
  { skill: 86, buffer: 86, attackType: 17, field: 'ValuePercent', value: -30, ao: 6 },
  { skill: 96, buffer: 96, attackType: 15, field: 'ValuePercent', value: -10, ao: 3 },
];

test('HighSkill config truth: all 11 skills + buffers match official 4.2 and the bundled config', () => {
  const officialSkills = loadOfficialConfig('official-4.2-2026-11-24', 't_s_skilltemplate.json');
  const officialBuffers = loadOfficialConfig('official-4.2-2026-11-24', 't_s_skillbuffertemplate.json');
  const looseSkills = loadLooseConfig('t_s_skilltemplate-');
  const looseBuffers = loadLooseConfig('t_s_skillbuffertemplate-');
  // Skill rows key by TemplateId; buffer rows key by Id.
  const byId = (rows) => new Map(rows.map((r) => [Number(r.TemplateId ?? r.Id), r]));
  const oSkills = byId(officialSkills);
  const oBuffers = byId(officialBuffers);
  const lSkills = byId(looseSkills);
  const lBuffers = byId(looseBuffers);
  for (const expected of HIGH_SKILLS) {
    for (const [label, skills, buffers] of [['official 4.2', oSkills, oBuffers], ['bundled', lSkills, lBuffers]]) {
      const skill = skills.get(expected.skill);
      assert.ok(skill, `${label}: HighSkill ${expected.skill} exists`);
      assert.equal(Number(skill.UseWay), 1, `${label}: skill ${expected.skill} UseWay 1 (auto)`);
      assert.equal(Number(skill.SkillRandom), 50, `${label}: skill ${expected.skill} SkillRandom 50`);
      assert.equal(Number(skill.AcceptObject), expected.ao,
        `${label}: skill ${expected.skill} AcceptObject ${expected.ao}`);
      const bufferIds = String(skill.BufferIds || '').split(/[|,;]/).map(Number).filter((id) => id > 0);
      assert.deepEqual(bufferIds, [expected.buffer],
        `${label}: skill ${expected.skill} carries exactly buffer ${expected.buffer}`);
      const buffer = buffers.get(expected.buffer);
      assert.ok(buffer, `${label}: buffer ${expected.buffer} exists`);
      assert.equal(Number(buffer.AttackType), expected.attackType,
        `${label}: buffer ${expected.buffer} AttackType ${expected.attackType}`);
      assert.equal(Number(buffer[expected.field]), expected.value,
        `${label}: buffer ${expected.buffer} ${expected.field} ${expected.value}`);
      assert.equal(Number(buffer.Random), 100, `${label}: buffer ${expected.buffer} Random 100`);
      assert.equal(Number(buffer.ValidCount), 2,
        `${label}: buffer ${expected.buffer} ValidCount 2 (this round + next)`);
      assert.equal(Number(buffer.Multiple), 0,
        `${label}: buffer ${expected.buffer} Multiple 0 (refresh, never stack)`);
    }
  }
});

test('DefaultSpecialTemps truth: all 11 defaults are HP Transformation +5% (official 4.2 + bundled)', () => {
  const officialPawns = loadOfficialConfig('official-4.2-2026-11-24', 't_s_pawntemplate.json');
  const officialSpecials = loadOfficialConfig('official-4.2-2026-11-24', 't_s_specialtemplate.json');
  const loosePawns = loadLooseConfig('t_s_pawntemplate-');
  const looseSpecials = loadLooseConfig('t_s_specialtemplate-');
  const specialsById = (rows) => new Map(rows.map((r) => [Number(r.TemplateId), r]));
  const oSpecials = specialsById(officialSpecials);
  const lSpecials = specialsById(looseSpecials);
  // Level-1 template per MasterType 1..11, with its DefaultSpecialTemp.
  // (A 12th MasterType, 101, exists — template 2001, a placeholder pawn
  // with no HighSkill and no DefaultSpecialTemps; the enlightenment
  // executor skips it because no special is configured. It is not one of
  // the 11 troop families and is asserted as such below.)
  const level1 = new Map();
  for (const row of officialPawns) {
    if (Number(row.Level) === 1 && Number(row.MasterType) >= 1 && Number(row.MasterType) <= 11
      && !level1.has(Number(row.MasterType))) level1.set(Number(row.MasterType), row);
  }
  assert.equal(level1.size, 11, 'MasterTypes 1..11 each have a level-1 template');
  const placeholder = officialPawns.find((r) => Number(r.TemplateId) === 2001);
  assert.equal(Number(placeholder.MasterType), 101);
  assert.equal(String(placeholder.DefaultSpecialTemps || ''), '');
  assert.equal(String(placeholder.HighSkill || ''), '');
  for (let master = 1; master <= 11; master += 1) {
    const tpl = level1.get(master);
    const specialId = Number(String(tpl.DefaultSpecialTemps || '').split(',')
      .map((v) => v.trim()).find((v) => /^\d+$/.test(v) && Number(v) > 0));
    assert.equal(specialId, master * 100,
      `MasterType ${master} (template ${tpl.TemplateId}) DefaultSpecialTemp is ${master * 100}`);
    for (const [label, specials] of [['official 4.2', oSpecials], ['bundled', lSpecials]]) {
      const sp = specials.get(specialId);
      assert.ok(sp, `${label}: special ${specialId} exists`);
      assert.equal(Number(sp.PawnMasterType), master, `${label}: special ${specialId} PawnMasterType ${master}`);
      assert.equal(Number(sp.TarProperty), 4, `${label}: special ${specialId} targets Live`);
      assert.equal(Number(sp.ChangeRandom), 5, `${label}: special ${specialId} is +5%`);
      assert.match(String(sp.TemplateName_en || ''), /HP Transformation/i,
        `${label}: special ${specialId} is HP Transformation`);
    }
    // The bundled pawn row agrees with the official one.
    const looseTpl = loosePawns.find((r) => Number(r.TemplateId) === Number(tpl.TemplateId));
    assert.ok(looseTpl, `bundled pawn template ${tpl.TemplateId} exists`);
    assert.equal(String(looseTpl.DefaultSpecialTemps), String(tpl.DefaultSpecialTemps));
  }
});

// The buffer store writes statuses shaped like this (index.js:28066):
// valuePercent = ValuePercent, valueAdd = AttackValue, expiresRound =
// round + ValidCount - 1. These helpers build one in that shape.
function storedStatus({ templateId, targetId, attackType, valuePercent = 0, valueAdd = 0, round = 5, validCount = 2 }) {
  return {
    templateId, targetId, attackType, valuePercent, valueAdd,
    expiresRound: round + validCount - 1,
  };
}

test('AT15 reader: 71/96 buffers cut damage taken on the buffed ally, then expire', () => {
  const targetId = 6; // the measurement stack (first troop)
  const battle = (statuses, round = 5) => ({ round, activeSkillBuffers: statuses });
  // Angel 71: -15% damage received, live this round + next.
  assert.equal(damageTakenPercentForTarget({
    battle: battle([storedStatus({ templateId: 71, targetId, attackType: 15, valuePercent: -15 })]),
    targetId,
  }), -15);
  // Dark Angel 96: -10%.
  assert.equal(damageTakenPercentForTarget({
    battle: battle([storedStatus({ templateId: 96, targetId, attackType: 15, valuePercent: -10 })]),
    targetId,
  }), -10);
  // Different templates stack (the store refreshes per templateId, it does
  // not merge distinct debuffs): -15 + -10 = -25.
  assert.equal(damageTakenPercentForTarget({
    battle: battle([
      storedStatus({ templateId: 71, targetId, attackType: 15, valuePercent: -15 }),
      storedStatus({ templateId: 96, targetId, attackType: 15, valuePercent: -10 }),
    ]),
    targetId,
  }), -25);
  // Expired (ValidCount 2 from round 5 -> expiresRound 6; at round 7 it is gone).
  assert.equal(damageTakenPercentForTarget({
    battle: battle([storedStatus({ templateId: 71, targetId, attackType: 15, valuePercent: -15 })], 7),
    targetId,
  }), 0);
  // Another target's buffer does not leak onto this one.
  assert.equal(damageTakenPercentForTarget({
    battle: battle([storedStatus({ templateId: 71, targetId: 7, attackType: 15, valuePercent: -15 })]),
    targetId,
  }), 0);
  // No buffer at all.
  assert.equal(damageTakenPercentForTarget({ battle: battle([]), targetId }), 0);
});

test('AT16/17/31/43 readers: stored buffers translate into the combat modifiers', () => {
  // sumStatusModifier reads valueAdd for 16/31/43 and valuePercent for 17.
  assert.equal(sumStatusModifier(
    [storedStatus({ templateId: 61, targetId: 7, attackType: 16, valueAdd: -50 })], 'valueAdd'), -50);
  assert.equal(sumStatusModifier(
    [storedStatus({ templateId: 86, targetId: 7, attackType: 17, valuePercent: -30 })], 'valuePercent'), -30);
  assert.equal(sumStatusModifier([
    storedStatus({ templateId: 21, targetId: 7, attackType: 31, valueAdd: 30 }),
    storedStatus({ templateId: 31, targetId: 7, attackType: 31, valueAdd: 50 }),
  ], 'valueAdd'), 80);
  assert.equal(sumStatusModifier(
    [storedStatus({ templateId: 81, targetId: 7, attackType: 43, valueAdd: -50 })], 'valueAdd'), -50);

  const chimera = { forceHit: 6000, criticalResistance: 6000, parry: 6000 };
  const troop = { forceHit: 64, criticalResistance: 0, parry: 64 };
  // 61 (AT16 -50 crit rate): the Chimera's 45% base crit on a troop
  // (5 + 6000/150) falls to the 2% floor.
  assert.equal(critChancePercent(chimera, troop, { ...emptyCombatModifiers() }), 45);
  assert.equal(critChancePercent(chimera, troop,
    { ...emptyCombatModifiers(), critRateMod: -50 }), 2);
  // 21/31 (AT31 receiveCrit): a troop's base crit on the Chimera is the
  // 2% floor (5 + (64 - 6000)/150 = -34.6); +30 alone stays floored,
  // +50 lifts it to 15.43, both together to 45.43.
  assert.equal(critChancePercent(troop, chimera, { ...emptyCombatModifiers() }), 2);
  assert.equal(critChancePercent(troop, chimera,
    { ...emptyCombatModifiers(), receiveCritMod: 30 }), 2);
  assert.ok(Math.abs(critChancePercent(troop, chimera,
    { ...emptyCombatModifiers(), receiveCritMod: 50 }) - 15.4333) < 0.01);
  assert.ok(Math.abs(critChancePercent(troop, chimera,
    { ...emptyCombatModifiers(), receiveCritMod: 80 }) - 45.4333) < 0.01);
  // 86 (AT17 -30% crit damage): 1.5x -> 1.05x.
  assert.equal(critMultiplier({ ...emptyCombatModifiers() }, troop), 1.5);
  assert.ok(Math.abs(critMultiplier(
    { ...emptyCombatModifiers(), critDamageMod: -30 }, troop) - 1.05) < 1e-9);
  // 81 (AT43 -50 block): the Chimera blocks 40% of troop hits
  // (base 0% + Parry 6000/150); with 81 the rate hits the 0% floor.
  assert.equal(blockChancePercent(troop, chimera, { ...emptyCombatModifiers() }), 40);
  assert.equal(blockChancePercent(troop, chimera,
    { ...emptyCombatModifiers(), blockRateMod: -50 }), 0);
  // Deterministic rolls (randomFn injected): the 61-floored 2% crit and
  // the 81-floored 0% block behave at the boundary.
  assert.equal(rollCrit(chimera, troop,
    { randomFn: () => 0.01, modifiers: { ...emptyCombatModifiers(), critRateMod: -50 } }).isCrit, true);
  assert.equal(rollCrit(chimera, troop,
    { randomFn: () => 0.03, modifiers: { ...emptyCombatModifiers(), critRateMod: -50 } }).isCrit, false);
  assert.equal(rollBlock(troop, chimera,
    { randomFn: () => 0.39, modifiers: { ...emptyCombatModifiers() } }).isParry, true);
  assert.equal(rollBlock(troop, chimera,
    { randomFn: () => 0.41, modifiers: { ...emptyCombatModifiers() } }).isParry, false);
  assert.equal(rollBlock(troop, chimera,
    { randomFn: () => 0, modifiers: { ...emptyCombatModifiers(), blockRateMod: -50 } }).isParry, false);
});

test('Target resolution: the 9 damaging HighSkills resolve per their AcceptObject (real skill rows)', () => {
  const skills = loadLooseConfig('t_s_skilltemplate-');
  const byId = new Map(skills.map((r) => [Number(r.TemplateId), r]));
  // Roster: 4 living enemies. Positions: 1 = front column, 2/5 = middle,
  // 3 = back. Only index 0 sits in the front column.
  const hp = [1000, 800, 500, 300];
  const maxHp = [1000, 1000, 1000, 1000];
  const positions = [1, 2, 3, 5];
  // AO 6 (11/31/81/86): a single living target in the front column.
  for (const id of [11, 31, 81, 86]) {
    assert.deepEqual(skillDamageTargetIndexes(byId.get(id), hp, maxHp, positions), [0],
      `skill ${id} (AO 6) must hit the single front-column target`);
  }
  // AO 6 with two front-column targets picks one of them (random by design).
  const twoFront = skillDamageTargetIndexes(byId.get(11), hp, maxHp, [1, 4, 3, 5]);
  assert.equal(twoFront.length, 1, 'skill 11 with two front targets hits one');
  assert.ok([0, 1].includes(twoFront[0]), 'skill 11 front target is one of the front column');
  // AO 3 (21/51/91): all living enemies.
  for (const id of [21, 51, 91]) {
    assert.deepEqual(skillDamageTargetIndexes(byId.get(id), hp, maxHp, positions), [0, 1, 2, 3],
      `skill ${id} (AO 3) must hit all living enemies`);
  }
  // AO 1 (41/61): one random living enemy.
  for (const id of [41, 61]) {
    const targets = skillDamageTargetIndexes(byId.get(id), hp, maxHp, positions);
    assert.equal(targets.length, 1, `skill ${id} (AO 1) hits one target`);
    assert.ok(targets[0] >= 0 && targets[0] < 4, `skill ${id} target is a living enemy`);
  }
  // Dead enemies are never targeted.
  assert.deepEqual(skillDamageTargetIndexes(byId.get(21), [0, 800, 0, 300], maxHp, positions), [1, 3]);
  // Skill 11 with the front target dead falls back to the nearest occupied
  // column (middle). The pick inside that column is RANDOM by design (same
  // as the two-front case above: pinning the first roster entry would hand
  // every such attack to the same actor), so assert membership in the
  // middle column ([1] position 2, [3] position 5), not a single index.
  // (Phase 7: this assertion used to pin [1] and was flaky — it passed
  // ~2/3 of runs and failed whenever the random pick landed on [3].)
  const deadFront = skillDamageTargetIndexes(byId.get(11), [0, 800, 500, 300], maxHp, positions);
  assert.equal(deadFront.length, 1, 'skill 11 with the front target dead hits one target');
  assert.ok([1, 3].includes(deadFront[0]),
    'skill 11 with the front target dead falls back to the nearest occupied column (middle)');
  // The Chimera's own skill 60091 (AO 1, EMPTY description) falls through
  // to living[0] — that is why the Wilds Chimera always hits the first
  // living troop, which the integration test uses as the measurement stack.
  assert.deepEqual(skillDamageTargetIndexes(byId.get(60091), hp, maxHp, positions), [0]);
  assert.equal(byId.get(60091).Description_en, '');
});

test('Target resolution (enemy side): enemySkillTargets returns defender objects', () => {
  const skills = loadLooseConfig('t_s_skilltemplate-');
  const byId = new Map(skills.map((r) => [Number(r.TemplateId), r]));
  // Player side: 2 troops (positions 2 and 5, middle column), hero at 6.
  const battle = {
    allyHp: [900, 800],
    allyLivingIds: [2, 3],
    allyMaxHp: [1000, 1000],
    allyPositions: [2, 5],
    heroHp: 500,
    heroMaxHp: 1000,
    heroPosition: 6,
  };
  // AO 3 (21): every defender — troops + hero.
  const all = enemySkillTargets(byId.get(21), battle);
  assert.deepEqual(all.map((d) => d.livingId).sort((a, b) => a - b), [1, 2, 3]);
  assert.ok(all.every((d) => d.kind), 'each target carries its kind');
  // AO 6 (11): a single defender in the nearest occupied column — the
  // middle column here (no one stands in the front column).
  const front = enemySkillTargets(byId.get(11), battle);
  assert.equal(front.length, 1);
  assert.ok([2, 3].includes(front[0].livingId),
    'skill 11 must hit a middle-column defender when the front column is empty');
  // A dead troop is not a target.
  const battleOneDead = { ...battle, allyHp: [0, 800] };
  assert.deepEqual(
    enemySkillTargets(byId.get(21), battleOneDead).map((d) => d.livingId).sort((a, b) => a - b), [1, 3]);
});
