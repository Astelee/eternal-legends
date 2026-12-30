'use strict';

// Unit tests for server/guard-passives.js (P7, 2026-12-30) — the external
// audit finding that guard star passives (UseWay = 2) never reached
// combat: guardBattleSkillIds() keeps only UseWay-1 actives, so the guard
// payload's `skillId` never contained a passive and seedPassiveRole()
// never fed them to battlePassiveSkillEffects(). This module is the
// guard-side counterpart: it selects the learned passives, folds their
// stat auras into the payload, and resolves their linked talent-effect
// rows (BufferIds -> TalentEffIds -> t_s_talenteffecttemplate, the guard
// linkage — heroes resolve the same table by passive skill id).
//
// Proven here against the real release tables the server loads
// (res/release/config, map 4.1.12.0 — NOT the artifacts/official-4.2
// copies, which carry only 7 guard templates): the 8-guard x 11-family
// catalog, the fold math for every aura type (incl. the AT50 negation),
// the Delphic/Poison resolver with its trigger chances, the Wind Mark
// bonus, the on-strike triggers (Smite/Inspire), and the execute /
// poison / reflect helpers the damage path reads.
// Run: node --test server/guard-passives.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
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
} = require('./guard-passives');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');

function table(name) {
  const file = fs.readdirSync(CONFIG_DIR)
    .find((filename) => filename.startsWith(`${name}-`) && filename.endsWith('.json'));
  assert.ok(file, `release table ${name} must exist in res/release/config`);
  const data = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'));
  return Array.isArray(data) ? data : data[name];
}

const guardTemplates = table('t_s_guardtemplate');
const guardSkillRows = table('t_s_guardskill');
const skillTemplates = new Map(
  table('t_s_skilltemplate').map((row) => [Number(row.TemplateId), row]),
);
const skillBufferRowsById = new Map(
  table('t_s_skillbuffertemplate').map((row) => [Number(row.Id), row]),
);
const talentEffectTemplateById = new Map(
  table('t_s_talenteffecttemplate').map((row) => [Number(row.TemplateId), row]),
);

const GUARD_TEMPLATE_BY_ID = new Map(
  guardTemplates.map((row) => [Number(row.TemplateId), row]),
);

function passiveSkillIdsForGuard(guardId) {
  const template = GUARD_TEMPLATE_BY_ID.get(guardId);
  const families = String(template.Skill || '').split(',').map(Number);
  return families.slice(6).map((familyBase) => familyBase);
}

function maxedGuard(guardId) {
  const template = GUARD_TEMPLATE_BY_ID.get(guardId);
  const families = String(template.Skill || '').split(',').map(Number);
  // Actives at rank 10 (base + 9), passives at rank 1 — the admin max-out
  // shape (one entry per family at max rank).
  const skills = families.map((familyBase, index) => (
    index < 6 ? familyBase + 9 : familyBase));
  return {
    guardId,
    guardStar: 5,
    guardStage: 4,
    talentLv: 30,
    isFight: true,
    skills: skills.join(','),
  };
}

// ── Catalog audit: 8 guards × 11 families ────────────────────────────────

test('catalog: 8 guard templates, each with 6 actives + 5 passives', () => {
  assert.equal(guardTemplates.length, 8);
  // SkillType lives on the t_s_guardskill rows (1 = active, 2 = passive),
  // not on the skill template — the template only carries UseWay.
  const skillTypeBySkillId = new Map(
    guardSkillRows.map((row) => [Number(row.SkillId), Number(row.SkillType)]));
  for (const template of guardTemplates) {
    const families = String(template.Skill || '').split(',').map(Number);
    assert.equal(families.length, 11,
      `guard ${template.TemplateId} must list 11 skill families`);
    const actives = families.slice(0, 6);
    const passives = families.slice(6);
    for (const familyBase of actives) {
      const rank1 = skillTemplates.get(familyBase);
      assert.ok(rank1, `active family ${familyBase} must exist`);
      assert.equal(skillTypeBySkillId.get(familyBase), 1, `family ${familyBase} must be SkillType 1`);
      assert.equal(Number(rank1.UseWay), 1, `family ${familyBase} must be UseWay 1`);
      assert.equal(Number(rank1.Grades), 1);
      const rank10 = skillTemplates.get(familyBase + 9);
      assert.ok(rank10, `active family ${familyBase} must reach rank 10`);
      assert.equal(Number(rank10.Grades), 10);
    }
    for (const familyBase of passives) {
      const rank1 = skillTemplates.get(familyBase);
      assert.ok(rank1, `passive family ${familyBase} must exist`);
      assert.equal(skillTypeBySkillId.get(familyBase), 2, `family ${familyBase} must be SkillType 2`);
      assert.equal(Number(rank1.UseWay), 2, `family ${familyBase} must be UseWay 2`);
      assert.equal(Number(rank1.Grades), 1, `passive ${familyBase} is rank 1 only`);
      assert.equal(skillTemplates.get(familyBase + 1), undefined,
        `passive ${familyBase} must have no rank 2`);
    }
  }
});

test('catalog: the 5 passives per guard are star-gated 1-5', () => {
  for (let guardId = 1; guardId <= 8; guardId += 1) {
    const passives = passiveSkillIdsForGuard(guardId);
    assert.equal(passives.length, 5, `guard ${guardId} must have 5 passives`);
    const starLimits = passives.map((skillId) => {
      const row = guardSkillRows.find((entry) => Number(entry.SkillId) === skillId);
      assert.ok(row, `guardskill row for passive ${skillId} must exist`);
      return Number(row.GuardStarLimit);
    });
    assert.deepEqual(starLimits, [1, 2, 3, 4, 5],
      `guard ${guardId} passives must unlock at stars 1-5 in order`);
  }
});

// ── Selection: learned UseWay-2, highest per SonType ─────────────────────

test('selection: a maxed guard yields exactly its 5 passives, no actives', () => {
  for (let guardId = 1; guardId <= 8; guardId += 1) {
    const guard = maxedGuard(guardId);
    const template = GUARD_TEMPLATE_BY_ID.get(guardId);
    const selected = guardBattlePassiveSkillIds(guard, template, skillTemplates);
    assert.deepEqual(selected.sort((a, b) => a - b),
      passiveSkillIdsForGuard(guardId).sort((a, b) => a - b),
      `guard ${guardId} must select its 5 passives`);
    for (const id of selected) {
      assert.equal(Number(skillTemplates.get(id).UseWay), 2);
    }
  }
});

test('selection: a star-2 guard yields only its first 2 passives', () => {
  const guard = maxedGuard(1);
  guard.guardStar = 2;
  // A star-2 guard has only learned the star-1 and star-2 passives.
  guard.skills = '10010110,10010210,10010310,10010410,10010510,10010610,10010701,10010801';
  const selected = guardBattlePassiveSkillIds(
    guard, GUARD_TEMPLATE_BY_ID.get(1), skillTemplates);
  assert.deepEqual(selected.sort((a, b) => a - b), [10010701, 10010801]);
});

test('selection: no guard / no skills / actives only yields nothing', () => {
  const template = GUARD_TEMPLATE_BY_ID.get(1);
  assert.deepEqual(guardBattlePassiveSkillIds(null, template, skillTemplates), []);
  assert.deepEqual(guardBattlePassiveSkillIds(
    { guardId: 1, skills: '' }, template, skillTemplates), []);
  assert.deepEqual(guardBattlePassiveSkillIds(
    { guardId: 1, skills: '10010110,10010210' }, template, skillTemplates), []);
});

// ── Fold: stat auras ─────────────────────────────────────────────────────

test('fold: Sacred Knight — Knight Instinct +25% Max HP, Rage Aura +30 rage cap', () => {
  const { fold, extraStatuses, detail } = guardPassiveBattleEffects(
    [10010701, 10010801, 10010901, 10011001, 10011101],
    skillTemplates, skillBufferRowsById);
  // AT50 is stored negated (-25 = +25% HP); AT71 carries AttackValue 30.
  assert.equal(fold.maxHpPercent, 25);
  assert.equal(fold.rageCapBonus, 30);
  assert.equal(fold.phyAttackPercent, 0);
  assert.equal(fold.magAttackPercent, 0);
  assert.deepEqual(extraStatuses, []);
  assert.equal(detail.find((entry) => entry.bufferId === 10010701).appliedAs, 'payload-maxHp');
  assert.equal(detail.find((entry) => entry.bufferId === 10011101).appliedAs, 'payload-rageCap');
});

test('fold: Bloody Berserker — Crusade Will +20% Max HP plus the description-sourced +35% healing received', () => {
  const { fold, extraStatuses } = guardPassiveBattleEffects(
    [10050701, 10050801, 10050901, 10051001, 10051101],
    skillTemplates, skillBufferRowsById);
  assert.equal(fold.maxHpPercent, 20);
  assert.equal(fold.rageCapBonus, 30);
  assert.equal(extraStatuses.length, 1);
  assert.equal(extraStatuses[0].templateId, CRUSADE_WILL_SKILL_ID);
  assert.equal(extraStatuses[0].attackType, 14);
  assert.equal(extraStatuses[0].valuePercent, CRUSADE_WILL_HEAL_RECEIVED_PERCENT);
  assert.equal(extraStatuses[0].sourceSkillId, CRUSADE_WILL_SKILL_ID);
});

test('fold: every guard matches an independent re-derivation from its buffer rows', () => {
  for (let guardId = 1; guardId <= 8; guardId += 1) {
    const passives = passiveSkillIdsForGuard(guardId);
    const expected = {
      phyAttackPercent: 0, magAttackPercent: 0,
      phyDefencePercent: 0, magDefencePercent: 0,
      maxHpPercent: 0, rageCapBonus: 0,
    };
    for (const skillId of passives) {
      const skill = skillTemplates.get(skillId);
      for (const bufferId of String(skill.BufferIds || '').split(/[|,;]/).map(Number).filter(Boolean)) {
        const buffer = skillBufferRowsById.get(bufferId);
        if (!buffer) continue;
        const attackType = Number(buffer.AttackType);
        if (attackType === 1) expected.phyAttackPercent += Number(buffer.ValuePercent) || 0;
        if (attackType === 3) expected.magAttackPercent += Number(buffer.ValuePercent) || 0;
        if (attackType === 521) {
          expected.phyDefencePercent += Number(buffer.ValuePercent) || 0;
          expected.magDefencePercent += Number(buffer.ValuePercent) || 0;
        }
        if (attackType === 50) expected.maxHpPercent += -(Number(buffer.ValuePercent) || 0);
        if (attackType === 71) expected.rageCapBonus += Number(buffer.AttackValue) || 0;
      }
    }
    const { fold } = guardPassiveBattleEffects(
      passives, skillTemplates, skillBufferRowsById);
    assert.deepEqual(fold, expected, `guard ${guardId} fold must match its buffers`);
  }
});

// ── Linked talent effects: Delphic / Poison Arrow ────────────────────────

test('resolver: Knight Delphic Enhancement fires on Delphic (SonType 100106) with the AT15 -30 buffer', () => {
  const rows = guardSkillTalentEffectRows(
    [10010701, 10010801, 10010901, 10011001, 10011101],
    100106, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].TemplateId), 10010802);
  assert.equal(Number(rows[0].EffSkillType), 100106);
  const bufferIds = (Array.isArray(rows[0].EffBufferIds)
    ? rows[0].EffBufferIds : String(rows[0].EffBufferIds).split(',')).map(Number);
  assert.deepEqual(bufferIds, [10010801]);
  const buffer = skillBufferRowsById.get(10010801);
  assert.equal(Number(buffer.AttackType), 15);
  assert.equal(Number(buffer.ValuePercent), -30);
  assert.equal(guardTalentEffectTriggerChance(rows[0], skillBufferRowsById), 100);
});

test('resolver: Windwhisper Poison Arrow fires on its arrow skills with a 35% chance and the [Poisoned] marker', () => {
  const passives = passiveSkillIdsForGuard(6);
  for (const sonType of [100601, 100602, 100604]) {
    const rows = guardSkillTalentEffectRows(
      passives, sonType, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
    assert.equal(rows.length, 1, `Poison Arrow must resolve on SonType ${sonType}`);
    const bufferIds = (Array.isArray(rows[0].EffBufferIds)
      ? rows[0].EffBufferIds : String(rows[0].EffBufferIds).split(',')).map(Number);
    assert.deepEqual(bufferIds, [GUARD_POISON_MARKER_TEMPLATE_ID]);
    assert.equal(guardTalentEffectTriggerChance(rows[0], skillBufferRowsById), 35);
  }
  const marker = skillBufferRowsById.get(GUARD_POISON_MARKER_TEMPLATE_ID);
  assert.equal(Number(marker.AttackType), 501);
  assert.equal(Number(marker.ValuePercent), 15);
  // Poison Arrow does NOT fire on family 03 (no row for SonType 100603).
  assert.equal(guardSkillTalentEffectRows(
    passives, 100603, skillTemplates, skillBufferRowsById, talentEffectTemplateById).length, 0);
});

test('resolver: no rows for a SonType the guard has no linked passive for', () => {
  assert.deepEqual(guardSkillTalentEffectRows(
    passiveSkillIdsForGuard(1), 100101,
    skillTemplates, skillBufferRowsById, talentEffectTemplateById), []);
  assert.deepEqual(guardSkillTalentEffectRows(
    [], 100106, skillTemplates, skillBufferRowsById, talentEffectTemplateById), []);
  assert.deepEqual(guardSkillTalentEffectRows(
    passiveSkillIdsForGuard(1), 0,
    skillTemplates, skillBufferRowsById, talentEffectTemplateById), []);
});

// ── Wind Mark ────────────────────────────────────────────────────────────

test('Wind Mark: the +20% Delphic damage already lives on talent-effect row 10060802 — no extra code path', () => {
  // The audit draft assumed Wind Mark had no effect row and added the
  // +20 a second time on top of skillTalentEffectTotals — that would
  // have dealt +40% on Delphic casts. The row exists: EffDamPercent 20
  // on the Delphic SonType, always (no marker buffer, so chance 100).
  const rangerPassives = passiveSkillIdsForGuard(6);
  assert.ok(rangerPassives.map(Number).includes(WIND_MARK_SKILL_ID));
  const rows = guardSkillTalentEffectRows(
    rangerPassives, 100606, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].TemplateId), 10060802);
  assert.equal(Number(rows[0].EffSkillType), 100606);
  assert.equal(Number(rows[0].EffDamPercent), 20);
  assert.deepEqual((Array.isArray(rows[0].EffBufferIds)
    ? rows[0].EffBufferIds : String(rows[0].EffBufferIds).split(',')).map(Number), [0]);
  assert.equal(guardTalentEffectTriggerChance(rows[0], skillBufferRowsById), 100);
  // Guards without Wind Mark resolve no such row on their Delphic.
  assert.equal(guardSkillTalentEffectRows(
    passiveSkillIdsForGuard(1), 100106,
    skillTemplates, skillBufferRowsById, talentEffectTemplateById)
    .filter((row) => Number(row.EffDamPercent) === 20).length, 0);
});

// ── On-strike triggers: Smite / Inspire ──────────────────────────────────

test('on-strike: Scourge Mage Smite fires on crit (healing received -30%), always', () => {
  const effects = guardOnStrikeTalentEffects(
    passiveSkillIdsForGuard(4), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  const smite = effects.filter((entry) => entry.trigger === 'onCrit');
  assert.equal(smite.length, 1);
  assert.deepEqual(smite[0].bufferIds, [10040902]);
  assert.equal(smite[0].chance, 100);
  const buffer = skillBufferRowsById.get(10040902);
  assert.equal(Number(buffer.AttackType), 14);
  assert.equal(Number(buffer.ValuePercent), -30);
});

test('on-strike: Ice Dwarf Inspire fires on hit with a 30% chance (target -20% damage, self +18%)', () => {
  const effects = guardOnStrikeTalentEffects(
    passiveSkillIdsForGuard(7), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  const inspire = effects.filter((entry) => entry.trigger === 'onHit');
  assert.equal(inspire.length, 1);
  assert.deepEqual(inspire[0].bufferIds, [10071001, 10071002]);
  assert.equal(inspire[0].chance, 30);
  assert.equal(Number(skillBufferRowsById.get(10071001).ValuePercent), -20);
  assert.equal(Number(skillBufferRowsById.get(10071002).ValuePercent), 18);
});

test('on-strike: guards without -1/-2 rows yield nothing', () => {
  assert.deepEqual(guardOnStrikeTalentEffects(
    passiveSkillIdsForGuard(1), skillTemplates, skillBufferRowsById, talentEffectTemplateById), []);
  assert.deepEqual(guardOnStrikeTalentEffects(
    [], skillTemplates, skillBufferRowsById, talentEffectTemplateById), []);
});

// ── Damage-path helpers: execute / poison / reflect ──────────────────────

test('execute: Deterrence +30% only below 35% max HP', () => {
  const statuses = [{ attackType: 506, valuePercent: 30, thresholdPercent: 35 }];
  assert.equal(guardExecuteDamageBonus(statuses, 0.34), 30);
  assert.equal(guardExecuteDamageBonus(statuses, 0.35), 0);
  assert.equal(guardExecuteDamageBonus(statuses, 0.9), 0);
  assert.equal(guardExecuteDamageBonus([], 0.1), 0);
  assert.equal(guardExecuteDamageBonus(statuses, 0), 30);
});

test('poison: Lethal Poison +20% only against a [Poisoned] target', () => {
  const attacker = [{ attackType: 522, valuePercent: 20 }];
  const poisoned = [{ templateId: GUARD_POISON_MARKER_TEMPLATE_ID, attackType: 501 }];
  const clean = [{ templateId: 10010801, attackType: 15 }];
  assert.equal(guardPoisonDamageBonus(attacker, poisoned), 20);
  assert.equal(guardPoisonDamageBonus(attacker, clean), 0);
  assert.equal(guardPoisonDamageBonus([], poisoned), 0);
  assert.equal(guardPoisonDamageBonus(attacker, []), 0);
});

test('reflect: Reverse Attack sums AT24 over the target statuses', () => {
  assert.equal(guardReflectPercent([{ attackType: 24, valuePercent: 15 }]), 15);
  assert.equal(guardReflectPercent([
    { attackType: 24, valuePercent: 15 },
    { attackType: 24, valuePercent: 10 },
  ]), 25);
  assert.equal(guardReflectPercent([{ attackType: 20, valuePercent: 30 }]), 0);
  assert.equal(guardReflectPercent([]), 0);
});
