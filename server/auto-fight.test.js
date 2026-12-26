'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AUTO_FIGHT,
  AUTO_PETS,
  normalizeAutoFightMode,
  shouldAutoMorphSylph,
  sylphTransformationSkillId,
  applyAutoFightMode,
  activeBattleCooldownSlots,
  selectAutoFightSkill,
  selectAutoFightAction,
} = require('./auto-fight');

test('AFK mode keeps only the four supported client flags', () => {
  assert.equal(normalizeAutoFightMode(0), 0);
  assert.equal(normalizeAutoFightMode(15), 15);
  assert.equal(normalizeAutoFightMode(255), 15);
  assert.equal(normalizeAutoFightMode('invalid'), 0);
});

test('AFK awakened-skill toggle morphs only with a full meter and an active Sylph', () => {
  const enabledMode = AUTO_FIGHT | AUTO_PETS;
  assert.equal(shouldAutoMorphSylph({
    mode: enabledMode, hasBattleSylph: true, awaken: 3000, maxAwaken: 3000,
  }), true);
  assert.equal(shouldAutoMorphSylph({
    mode: AUTO_FIGHT, hasBattleSylph: true, awaken: 3000, maxAwaken: 3000,
  }), false);
  assert.equal(shouldAutoMorphSylph({
    mode: enabledMode, hasBattleSylph: true, awaken: 2999, maxAwaken: 3000,
  }), false);
  assert.equal(shouldAutoMorphSylph({
    mode: enabledMode, hasBattleSylph: true, isSylphAwakened: true,
    awaken: 3000, maxAwaken: 3000,
  }), false);
});

test('automatic Sylph morph resolves to the native transformation skill ID', () => {
  assert.equal(sylphTransformationSkillId({ morphRequested: true }), 700001);
  assert.equal(sylphTransformationSkillId({ unMorphRequested: true }), 700002);
  assert.equal(sylphTransformationSkillId({ requestedSkillId: 700001 }), 700001);
  assert.equal(sylphTransformationSkillId({ requestedSkillId: 55 }), 55);
});

test('AFK mode can be enabled during battle loading and rejects another battle/army', () => {
  const battle = { battleId: 'battle-1', state: 'loading', autoFightMode: 0 };
  assert.deepEqual(applyAutoFightMode(battle, {
    battleId: 'battle-2', armyId: 7, mode: AUTO_FIGHT,
  }, 7), { ok: false, reason: 'battle-id-mismatch' });
  assert.deepEqual(applyAutoFightMode(battle, {
    battleId: 'battle-1', armyId: 8, mode: AUTO_FIGHT,
  }, 7), { ok: false, reason: 'army-id-mismatch' });

  const result = applyAutoFightMode(battle, {
    battleId: 'battle-1', armyId: 7, mode: AUTO_FIGHT | 2,
  }, 7);
  assert.equal(result.ok, true);
  assert.equal(result.enabled, true);
  assert.equal(result.autoRunes, true);
  assert.equal(battle.autoFightMode, 3);
});

test('AFK selects an affordable rage skill and falls back to a rage-building skill', () => {
  const skills = new Map([
    [101, { Cost: 20, Parameter1: 100, Parameter2: 0 }],
    [202, { Cost: -30, Parameter1: 220, Parameter2: 5 }],
  ]);
  assert.equal(selectAutoFightSkill([101, 202], 29, skills, 101), 101);
  assert.equal(selectAutoFightSkill([101, 202], 30, skills, 101), 202);
});

test('AFK skips skills that are still cooling down', () => {
  const skills = new Map([
    [101, { Cost: 0, Parameter1: 400, Parameter2: 0 }],
    [202, { Cost: 0, Parameter1: 220, Parameter2: 0 }],
  ]);
  const options = {
    now: 1000,
    actorId: 3,
    cooldownUntilByActor: { '3:101': 5000 },
  };
  assert.equal(selectAutoFightSkill([101, 202], 0, skills, 101, options), 202);
  assert.equal(selectAutoFightSkill([101], 0, skills, 101, options), 0);
});

test('AFK Sylph skill rotation follows slot order across available skills', () => {
  const skills = new Map([
    [101, { Cost: 0, Parameter1: 330, Parameter2: 0 }],
    [202, { Cost: 0, Parameter1: 0, Parameter2: 0 }],
    [303, { Cost: 0, Parameter1: 450, Parameter2: 0 }],
  ]);
  const options = { rotationCursor: 1 };
  assert.equal(selectAutoFightSkill([101, 202, 303], 0, skills, 101, options), 202);
  assert.equal(selectAutoFightSkill([101, 202, 303], 0, skills, 101, {
    ...options, rotationCursor: 2,
  }), 303);
});

test('AFK casts equipped runes only when Rune Skill is enabled', () => {
  const skills = new Map([
    [101, { Cost: 0, Parameter1: 500, Parameter2: 0 }],
    [202, { Cost: 0, Parameter1: 100, Parameter2: 0 }],
  ]);
  const base = {
    skillIds: [101],
    runeSkillIds: [202],
    currentRage: 0,
    skillTemplates: skills,
    defaultSkillId: 101,
  };
  assert.equal(selectAutoFightAction({ ...base, mode: AUTO_FIGHT }), 101);
  assert.equal(selectAutoFightAction({ ...base, mode: AUTO_FIGHT | 2 }), 202);
});

test('battle cooldown slots include each active hero, rune, Sylph, Guard, and marriage skill', () => {
  const active = (id, sonType = 1) => ({ TemplateId: id, UseWay: 1, SonType: sonType });
  const skills = new Map([
    [31651, active(31651, 316)], [30751, active(30751, 307)],
    [9999, active(9999, 10000)], [9410, active(9410, 9004)],
    [747101, active(747101, 747)], [748101, active(748101, 748)],
    [10020409, active(10020409, 100204)],
    [746101, { TemplateId: 746101, UseWay: 2, SonType: 746 }],
    [60307, active(60307, 0)],
    ...[101, 102, 103, 104].map((id) => [id, active(id, 101)]),
  ]);
  const payload = {
    heros: [{
      side: 1,
      skillId: [31651, 30751, 9410, 60307],
      item: [{ skillTempId: 9410 }],
      marSkills: [{ skillId: 9999 }],
    }],
    pets: [{ side: 1, skillId: [746101, 747101, 748101] }],
    guards: [{ side: 1, skillId: [10020409] }, { side: 2, skillId: [10020409] }],
  };
  const slots = activeBattleCooldownSlots(payload, skills);
  assert.deepEqual(new Map(slots.map((slot) => [slot.templatedId, slot.coolType])), new Map([
    [101, 1], [102, 1], [103, 1], [104, 1], [31651, 1], [30751, 1], [9999, 1],
    [9410, 2], [747101, 1], [748101, 1], [10020409, 1],
  ]));
});
