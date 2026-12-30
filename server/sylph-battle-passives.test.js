'use strict';

// Unit tests for server/sylph-battle-passives.js — the pet-passive fixes
// behind Diego's two reports (29/12):
//  A. "quando sobe o pet, as habilidades saem todas bagunçadas ou
//     lentas" — covered by the rotation-cursor fix in index.js and the
//     wire-level integration test (battle-pet-passives.integration.test.js);
//     this file covers the passive side of the same delivery.
//  B. "essas passivas deveriam aparecer acumulando no personagem durante
//     a luta" — Tensão Instável (722201) did nothing at all (no
//     skillproperty row, and its buffer never reached battle), and
//     Salpico de Relâmpago (7036001) applied invisibly (+3% ATK in the
//     hero's stats, no buff shown).
//
// Proven here against the real release tables:
//  - Tensão Instável resolves to an on-act trigger: +5% crit (AttackType
//    16, AttackValue 5), 3 stacks max (PressCount), 3 rounds (ValidCount).
//  - Stacks apply one per action, cap at 3, refresh the oldest at the
//    cap, expire after the duration, and sum to +15% crit through the
//    combat core's own sumStatusModifier.
//  - Enemy-targeted on-act passives (Demência 741201) and chance-based
//    ones (Pedra Estelar 50000081) are never applied to the hero.
//  - Salpico resolves to a display-only aura (template 80202,
//    "DANO +3%", attack icon) and carries no server status, so the +3%
//    already in the hero's stats is never doubled. The face used to be
//    50000001, whose ValuePercent is 2 — the client rendered "DANO +2%"
//    for a +3% aura (Diego, 2026-12-30).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  resolveSylphOnActPassives,
  resolveSylphWhenActiveAuras,
  applySylphOnActStacks,
  sylphPassiveSkillIds,
} = require('./sylph-battle-passives');
const { sumStatusModifier } = require('./combat-mechanics');

const CONFIG_DIR = path.join(__dirname, '..', 'res', 'release', 'config');

function table(name) {
  const filename = fs.readdirSync(CONFIG_DIR)
    .find((entry) => entry.startsWith(`${name}-`) && entry.endsWith('.json'));
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, filename), 'utf8'))[name];
}

const skillTemplates = new Map(
  table('t_s_skilltemplate').map((row) => [Number(row.TemplateId), row]),
);
const bufferRowsById = new Map(
  table('t_s_skillbuffertemplate').map((row) => [Number(row.Id), row]),
);
const propertyRows = table('t_s_skillpropertytemplate');

// Thor (103408), the pet in Diego's prints: follow-skills carry Salpico
// (7036001) and the learned change-skills carry Tensão Instável (722201).
const THOR_PET = {
  petId: 1,
  templateId: 103408,
  isFight: true,
  curGrade: 160,
  followSkills: '719101,720101,721101,7036001',
  changeSkills: '722001,723201,724101,726101,722201',
};
const PET_LIVING_ID = 0x10000000 + 1;
const HERO_LIVING_ID = 1;

function triggersFor(pet = THOR_PET) {
  const passiveIds = sylphPassiveSkillIds(pet, skillTemplates);
  return resolveSylphOnActPassives(passiveIds, {
    skillTemplates,
    bufferRowsById,
    sourceId: PET_LIVING_ID,
    targetId: HERO_LIVING_ID,
  });
}

test('Tensão Instável resolves to an on-act +5% crit trigger, 3 stacks, 3 rounds', () => {
  const triggers = triggersFor();
  const tensao = triggers.find((entry) => entry.skillId === 722201);
  assert.ok(tensao, 'Tensão Instável (722201) must resolve to a trigger');
  assert.equal(tensao.templateId, 722201);
  assert.equal(tensao.attackType, 16);
  assert.equal(tensao.valueAdd, 5);
  assert.equal(tensao.maxStacks, 3);
  assert.equal(tensao.durationRounds, 3);
  assert.equal(tensao.targetId, HERO_LIVING_ID);
  assert.equal(tensao.sourceId, PET_LIVING_ID);
});

test('stacks apply one per action, cap at 3, and sum to +15% crit', () => {
  const triggers = triggersFor();
  const battle = { round: 0, activeSkillBuffers: [] };
  const seen = [];
  for (let action = 1; action <= 5; action += 1) {
    const buffers = applySylphOnActStacks(battle, triggers);
    const tensao = buffers.find((entry) => entry.templateId === 722201);
    assert.ok(tensao, `action ${action} must emit a Tensão client buffer`);
    seen.push(tensao.pressedNum);
  }
  assert.deepEqual(seen, [1, 2, 3, 3, 3],
    'stacks grow 1 → 2 → 3 and stay capped at 3 while the hero keeps acting');
  const critStatuses = battle.activeSkillBuffers
    .filter((entry) => entry.templateId === 722201 && entry.attackType === 16);
  assert.equal(critStatuses.length, 3, 'exactly 3 stack statuses are kept');
  assert.equal(sumStatusModifier(critStatuses, 'valueAdd'), 15,
    'the combat core reads +15% crit from the three stacks');
  assert.ok(critStatuses.every((entry) => entry.targetId === HERO_LIVING_ID
    && entry.expiresRound === 2),
    'every stack targets the hero and expires after 3 rounds (round 0 + 3 - 1)');
});

test('stacks expire after the duration once the hero stops acting', () => {
  const triggers = triggersFor();
  const battle = { round: 0, activeSkillBuffers: [] };
  applySylphOnActStacks(battle, triggers);
  applySylphOnActStacks(battle, triggers);
  assert.equal(battle.activeSkillBuffers.filter((e) => e.templateId === 722201).length, 2);
  battle.round = 3;
  const buffers = applySylphOnActStacks(battle, triggers);
  const tensao = buffers.find((entry) => entry.templateId === 722201);
  assert.equal(tensao.pressedNum, 1,
    'at round 3 the old stacks (expiring round 2) are gone and a fresh stack starts');
  assert.equal(battle.activeSkillBuffers.filter((e) => e.templateId === 722201).length, 1);
});

test('enemy-targeted and chance-based on-act passives are never applied to the hero', () => {
  const passiveIds = [741201, 749201, 50000081, 10081001, 713201, 742201];
  const triggers = resolveSylphOnActPassives(passiveIds, {
    skillTemplates,
    bufferRowsById,
    sourceId: PET_LIVING_ID,
    targetId: HERO_LIVING_ID,
  });
  assert.deepEqual(triggers, [],
    'Demência/Alma Radiante (enemy debuffs), Pedra Estelar/Inspiração (chance rolls) and the heal/awakening ones must not become hero self-buffs');
});

test('Vento Espiritual (block +10%) resolves alongside Tensão Instável', () => {
  const pet = { ...THOR_PET, changeSkills: '722001,732201,722201' };
  const triggers = triggersFor(pet);
  const vento = triggers.find((entry) => entry.skillId === 732201);
  assert.ok(vento, 'Vento Espiritual (732201) must resolve too');
  assert.equal(vento.attackType, 43);
  assert.equal(vento.valueAdd, 10);
  assert.equal(vento.maxStacks, 3);
});

test('Salpico de Relâmpago resolves to a display-only +3% aura, no server status', () => {
  const passiveIds = sylphPassiveSkillIds(THOR_PET, skillTemplates);
  assert.ok(passiveIds.includes(7036001), 'Salpico must be among Thor\'s passives');
  const auras = resolveSylphWhenActiveAuras(passiveIds, {
    skillTemplates,
    propertyRows,
    sourceId: PET_LIVING_ID,
    targetId: HERO_LIVING_ID,
  });
  const salpico = auras.find((entry) => entry.templateId === 80202);
  assert.ok(salpico, 'Salpico (+3% ATK) must produce the DMG +3% aura buffer');
  assert.equal(salpico.targetId, HERO_LIVING_ID);
  assert.equal(salpico.sourceId, PET_LIVING_ID);
  assert.equal(salpico.isPermanent, true);
  // Display-only: the resolver returns client buffers, never a status.
  // The +3% itself stays where it already is — the hero's battle stats
  // via passiveSkillStatBonuses — so it is shown once, applied once.
  assert.equal(auras.filter((entry) => entry.templateId === 80202).length, 1);
});

test('the +5% ATK aura (Rugido do Relâmpago) uses the +5% face, DEF/HP auras stay hidden', () => {
  const passiveIds = sylphPassiveSkillIds(THOR_PET, skillTemplates);
  const auras = resolveSylphWhenActiveAuras(passiveIds, {
    skillTemplates,
    propertyRows,
    sourceId: PET_LIVING_ID,
    targetId: HERO_LIVING_ID,
  });
  const templates = auras.map((entry) => entry.templateId).sort((a, b) => a - b);
  assert.deepEqual(templates, [80202, 40703001],
    'Thor shows two ATK auras (+5% Rugido, +3% Salpico); the DEF/HP auras have no honest damage-row face and stay out');
});
