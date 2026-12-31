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
  guardTalentMasteryBattleEffects,
  guardTalentMasteryInspireProc,
  guardTalentMasterySkillIds,
  guardExecuteDamageBonus,
  guardPoisonDamageBonus,
  guardDetonationBonusPercent,
  poisonDetonationDamage,
  guardReflectPercent,
  guardOnStrikeTalentEffects,
} = require('./guard-passives');
const { classifyPassiveProc } = require('./battle-proc-passives');

const {
  skillTalentEffectTotals,
  buffDamageBonusPercent,
} = require('./skill-specialization-effects');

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
const guardTalentRows = table('t_s_guardtalent');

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
        // Chance-based procs are not permanent auras: Steal (Ice Dwarf,
        // AT521, Random 30) is owned by the proc path, never the fold.
        if (classifyPassiveProc({ skill, template: buffer })) continue;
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

// Audit Fase 2, §13: the 35% Poison Arrow chance is the effect row's
// EffCtPercent (-65 on 10060901-03: 100 - 65 = 35), not just the marker
// buffer's Random — the totals now carry the field and the chance reads
// it first, with the marker as fallback for rows without EffCtPercent.
test('trigger chance: EffCtPercent on the effect row beats the marker Random', () => {
  const passives = passiveSkillIdsForGuard(6);
  const rows = guardSkillTalentEffectRows(
    passives, 100601, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].EffCtPercent), -65,
    'the release row carries EffCtPercent -65');
  assert.equal(guardTalentEffectTriggerChance(rows[0], skillBufferRowsById), 35);
  // The row wins even when the marker disagrees: a marker Random of 100
  // must not turn the 35% proc into an always-on one.
  const lyingMarker = new Map([[10060901, { Random: 100 }]]);
  assert.equal(guardTalentEffectTriggerChance(rows[0], lyingMarker), 35);
  // Without EffCtPercent the marker is still the source (Delphic: 100).
  const delphic = guardSkillTalentEffectRows(
    passives, 100606, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(delphic.length, 1);
  assert.equal(Number(delphic[0].EffCtPercent) || 0, 0);
  assert.equal(guardTalentEffectTriggerChance(delphic[0], skillBufferRowsById), 100);
  // EffCtPercent clamps: a +20 row cannot exceed 100%.
  assert.equal(guardTalentEffectTriggerChance(
    { TemplateId: 1, EffCtPercent: 20 }, new Map()), 100);
  assert.equal(guardTalentEffectTriggerChance(
    { TemplateId: 1, EffCtPercent: -100 }, new Map()), 0);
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

// ── Wind Mark detonation bonus (AT519, Fase 3 §5) ───────────────────────

test('Wind Mark detonation: the +20% lives on the same row 10060802 (EffBufferType 519)', () => {
  const rangerPassives = passiveSkillIdsForGuard(6);
  const rows = guardSkillTalentEffectRows(
    rangerPassives, 100606, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].EffBufferType), 519);
  assert.equal(Number(rows[0].EffBuffPercent), 20);
  assert.equal(guardDetonationBonusPercent(rows), 20);
  // Guards without Wind Mark resolve no 519 row on their Delphic.
  assert.equal(guardDetonationBonusPercent(guardSkillTalentEffectRows(
    passiveSkillIdsForGuard(1), 100106,
    skillTemplates, skillBufferRowsById, talentEffectTemplateById)), 0);
  // A 519 row on the wrong SonType never resolves: Poison Arrow rows
  // (EffSkillType 100601/100602/100604) carry no 519 bonus.
  assert.equal(guardDetonationBonusPercent(guardSkillTalentEffectRows(
    rangerPassives, 100601,
    skillTemplates, skillBufferRowsById, talentEffectTemplateById)), 0);
  assert.equal(guardDetonationBonusPercent([]), 0);
  assert.equal(guardDetonationBonusPercent(null), 0);
});

test('poison detonation damage: stacks x 19% of the strike, x1.2 with Wind Mark', () => {
  assert.equal(poisonDetonationDamage(2, 19, 10000, 0), 3800);
  assert.equal(poisonDetonationDamage(2, 19, 10000, 20), 4560);
  assert.equal(poisonDetonationDamage(4, 19, 5000, 20), 4560);
  assert.equal(poisonDetonationDamage(1, 23, 1000, 20), 276);
  assert.equal(poisonDetonationDamage(0, 19, 10000, 20), 1);
  assert.equal(poisonDetonationDamage(2, 19, 0, 20), 1);
  assert.equal(poisonDetonationDamage(2, 19, 10000), 3800);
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

// Audit Fase 2, §13: the Wind Mark +20% detonation bonus (EffBuffPercent
// type 519) reaches the guard's totals only through the guard linkage —
// row 10060802 is a SIBLING row, not keyed by the passive skill id
// (10060801), so the hero path (keyed by skill id) never sees it. The
// guard resolves it via the Wind Mark marker buffer's TalentEffIds
// (buffer 10060804 -> 10060802), and the detonation reads it as
// guardDetonationBonusPercent(rows) (audit Fase 3, §5 — the Fase 2
// buffDamageBonusPercent(totals, 519) application was dropped in the
// rebase so the +20% is applied exactly once). A data audit of all 9569 UseWay-2
// skills showed no hero-learnable passive has such a sibling row, so
// the hero path is left as-is and this bonus is proven here, not with
// a hero stand-in (see talent-specialization.integration.test.js).
test('Wind Mark: guard 6 casting Hurricane Shot resolves row 10060802 for +20% detonation (519)', () => {
  const passives = passiveSkillIdsForGuard(6);
  assert.ok(passives.includes(10060801), 'guard 6 must learn Wind Mark 10060801');
  const rows = guardSkillTalentEffectRows(
    passives, 100606, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  const windMark = rows.find((row) => Number(row.TemplateId) === 10060802);
  assert.ok(windMark, `row 10060802 must resolve for SonType 100606; got ${JSON.stringify(rows.map((r) => r.TemplateId))}`);
  assert.equal(Number(windMark.EffBuffPercent), 20);
  assert.equal(Number(windMark.EffBufferType), 519);
  assert.equal(Number(windMark.EffDamPercent), 20,
    'the same row also carries the +20% Delphic strike damage — separate field, not double-counted');
  const totals = skillTalentEffectTotals(rows);
  assert.equal(buffDamageBonusPercent(totals, 519), 20);
  assert.equal(buffDamageBonusPercent(totals, 501), 0,
    'the 519 bonus must not leak into the [Poisoned] tick type');
  // And the guard casting an unrelated skill sees no Wind Mark bonus.
  const otherRows = guardSkillTalentEffectRows(
    passives, 100601, skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(buffDamageBonusPercent(skillTalentEffectTotals(otherRows), 519), 0);
});

// ── Talentskill mastery (audit Fase 3, §5) ──────────────────────────────
// 53 Talentskill references in the 4.2 artifacts; the bundled runtime
// tables carry 48 (guards 1-8 x 6 skills, talentLv 5/10/15/20/25/30).
// Guard 9 (Flying Spirit Rabbit) has no template in either table set,
// so its 5 skills (1019xxxx, incl. the suspect AT16 AttackValue 500
// row 10190500) are unreachable — recorded as [!] in the report, not
// implemented. The mastery skills never reached battle: they are not
// UseWay-1 actives (guardBattleSkillIds drops them) and not star
// passives (guardBattlePassiveSkillIds drops them), and the only place
// they appeared was the power display — with talentBuffs keyed by
// AttackType but read for types 6-13, so they contributed 0 there too.

function masterySkillIdsForGuard(guardId) {
  return guardTalentMasterySkillIds(
    { guardId, guardStar: 5, talentLv: 30 }, guardTalentRows);
}

test('mastery selection: a maxed guard yields its 6 Talentskill ids, gated by talentLv', () => {
  assert.deepEqual(masterySkillIdsForGuard(1),
    [10110100, 10110200, 10110300, 10110400, 10110500, 10110600]);
  assert.deepEqual(masterySkillIdsForGuard(8),
    [10180100, 10180200, 10180300, 10180400, 10180500, 10180600]);
  assert.deepEqual(guardTalentMasterySkillIds(
    { guardId: 1, guardStar: 5, talentLv: 10 }, guardTalentRows),
    [10110100, 10110200]);
  assert.deepEqual(guardTalentMasterySkillIds(
    { guardId: 1, guardStar: 5, talentLv: 0 }, guardTalentRows), []);
  assert.deepEqual(guardTalentMasterySkillIds(
    { guardId: 9, guardStar: 5, talentLv: 30 }, guardTalentRows),
    [], 'guard 9 has no talent rows in the bundled tables');
});

test('mastery: Sacred Knight — PATK/DEF/HP auras fold, shield tiers collapse to -30%', () => {
  const { fold, extraStatuses, poisonBonusPercent, detail } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(1), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.phyAttackPercent, 5);
  assert.equal(fold.phyDefencePercent, 5, 'AT2 +5% PDEF');
  assert.equal(fold.magDefencePercent, 5, 'AT4 +5% MDEF');
  assert.equal(fold.maxHpPercent, 5);
  assert.equal(fold.magAttackPercent, 0);
  assert.equal(fold.rageCapBonus, 0);
  assert.equal(poisonBonusPercent, 0);
  // The three shield tiers share CoverType 10110200: the highest
  // (-30%) wins. Summing them would give -60% damage taken with a
  // shield — the descriptions say -10% + -10% + -10% = -30%.
  const shield = extraStatuses.filter((entry) => entry.attackType === 502);
  assert.equal(shield.length, 1, 'one AT502 status, not three');
  assert.equal(shield[0].valuePercent, -30);
  assert.equal(shield[0].templateId, 10110600, 'the highest tier carries the value');
  assert.equal(extraStatuses.length, 1);
  assert.equal(detail.filter((entry) => entry.appliedAs === 'payload-phyAttack').length, 1);
});

test('mastery: Hunter crit damage is crit-gated (onlyOnCrit), never a flat damage buff', () => {
  const { fold, extraStatuses } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(2), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.phyAttackPercent, 5);
  assert.equal(fold.maxHpPercent, 5);
  // The buffers say AT20 (damage dealt %) but every description says
  // "Critical DMG increase" — the parallel Ranger skill 10160200 uses
  // AT17 for the same text. Seeding the AT20 unconditionally would
  // give +30% damage on EVERY strike at talentLv 30.
  const critDmg = extraStatuses.filter((entry) => entry.attackType === 20);
  assert.equal(critDmg.length, 1, 'tiers collapse to one status (CoverType 10120200)');
  assert.equal(critDmg[0].valuePercent, 30);
  assert.equal(critDmg[0].onlyOnCrit, true);
  const critRate = extraStatuses.filter((entry) => entry.attackType === 16);
  assert.equal(critRate.length, 1);
  assert.equal(critRate[0].valueAdd, 5, 'crit rate rides on AttackValue, like AT16 everywhere');
});

test('mastery: Battle Cleric heal tiers collapse to +30% below 60% HP', () => {
  const { fold, extraStatuses } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(3), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.magAttackPercent, 5);
  assert.equal(fold.phyDefencePercent, 5);
  assert.equal(fold.magDefencePercent, 5);
  assert.equal(fold.maxHpPercent, 5);
  const heal = extraStatuses.filter((entry) => entry.attackType === 503);
  assert.equal(heal.length, 1, 'tiers collapse to one status (CoverType 10130200)');
  assert.equal(heal[0].valuePercent, 30);
  assert.equal(heal[0].thresholdPercent, 60, 'buffer Param1 = the 60% HP threshold');
});

test('mastery: Berserker lifesteal tiers collapse to +60%', () => {
  const { fold, extraStatuses } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(5), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.phyAttackPercent, 5);
  assert.equal(fold.maxHpPercent, 5);
  const lifesteal = extraStatuses.filter((entry) => entry.attackType === 508);
  assert.equal(lifesteal.length, 1, 'tiers collapse to one status (CoverType 10150200)');
  assert.equal(lifesteal[0].valuePercent, 60);
});

test('mastery: Windwhisper poison tick bonus is +40% at max (both ranks, no CoverType)', () => {
  const { fold, extraStatuses, poisonBonusPercent } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(6), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.phyAttackPercent, 5);
  assert.equal(fold.maxHpPercent, 5);
  // The two [Poisoned] skills carry their own CoverType (10160400 /
  // 10160600), so they do NOT replace each other: +20% + +20%.
  assert.equal(poisonBonusPercent, 40);
  const critDmg = extraStatuses.filter((entry) => entry.attackType === 17);
  assert.equal(critDmg.length, 1);
  assert.equal(critDmg[0].valuePercent, 10, 'AT17 is inherently crit-gated, no onlyOnCrit flag needed');
  const critRate = extraStatuses.filter((entry) => entry.attackType === 16);
  assert.equal(critRate.length, 1);
  assert.equal(critRate[0].valueAdd, 5);
});

test('mastery: Ice Dwarf healing-received stacks to +60% (no CoverType across tiers)', () => {
  const { fold, extraStatuses } = guardTalentMasteryBattleEffects(
    masterySkillIdsForGuard(7), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.equal(fold.phyAttackPercent, 5);
  assert.equal(fold.maxHpPercent, 5);
  assert.equal(fold.phyDefencePercent, 5, 'AT521 +5% PDEF+MDEF folds like Dwarf\'s Blessing');
  assert.equal(fold.magDefencePercent, 5);
  // Unlike AT502/503/508, the three AT14 tiers cover only themselves
  // (CoverType = own id), so all three apply: +20% x 3.
  const healReceived = extraStatuses.filter((entry) => entry.attackType === 14);
  assert.equal(healReceived.length, 3);
  assert.equal(healReceived.reduce((sum, entry) => sum + entry.valuePercent, 0), 60);
});

test('mastery: Frost Leopardman [Inspire] is an onAct proc on a random ally, highest rank only', () => {
  const proc = guardTalentMasteryInspireProc(
    masterySkillIdsForGuard(8), skillTemplates, skillBufferRowsById, talentEffectTemplateById);
  assert.ok(proc, 'guard 8 at talentLv 30 must yield an Inspire proc');
  assert.equal(proc.trigger, 'onAct', 'description: "When taking action"');
  assert.equal(proc.target, 'randomAlly', 'description: "to a random ally"');
  assert.equal(proc.chance, 30, 'the [Inspire] buffer\'s Random is the 30% chance');
  assert.equal(proc.templateId, 10180601, 'the highest rank (15%) wins — CoverType 10180201');
  assert.equal(proc.valuePercent, 15);
  assert.equal(proc.durationRounds, 2, 'the [Inspire] buffer\'s ValidCount');
  assert.equal(proc.attackType, 20);
  assert.equal(proc.maxStacks, 1);
  assert.equal(guardTalentMasteryInspireProc(
    masterySkillIdsForGuard(1), skillTemplates, skillBufferRowsById, talentEffectTemplateById),
    null, 'no other guard has an Inspire mastery');
});

// ── Steal (audit Fase 3, §5): AT521 chance proc, not a permanent aura ───

test('proc: Steal classifies as an onAct self-proc (30%, +31% DEF for 3 turns)', () => {
  const proc = classifyPassiveProc({
    skill: skillTemplates.get(10070901),
    template: skillBufferRowsById.get(10070901),
  });
  assert.ok(proc, 'AT521 must be a proc type — Steal has Random 30, ValidCount 3');
  assert.equal(proc.trigger, 'onAct', 'description: "on action" / "ao agir"');
  assert.equal(proc.target, 'self');
  assert.equal(proc.chance, 30);
  assert.equal(proc.durationRounds, 3);
  assert.equal(proc.attackType, 521);
  assert.equal(proc.valuePercent, 31);
  assert.equal(proc.maxStacks, 1);
});

test('fold: Steal is NOT folded — a 30% proc is never a permanent +31% DEF aura', () => {
  const { fold } = guardPassiveBattleEffects(
    passiveSkillIdsForGuard(7), skillTemplates, skillBufferRowsById);
  // Dwarf's Blessing (+25%, permanent, Random 100) still folds; Steal
  // (+31%, Random 30, ValidCount 3) must not — before this fix the
  // guard carried +56% DEF permanently and the proc never fired.
  assert.equal(fold.phyDefencePercent, 25);
  assert.equal(fold.magDefencePercent, 25);
});
