'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { applyStarBattleTriggers } = require('./star-battle');

const configDirectory = path.join(__dirname, '..', 'res', 'release', 'config');

function releaseRows(tableName) {
  const filename = fs.readdirSync(configDirectory)
    .find((entry) => entry.startsWith(`${tableName}-`) && entry.endsWith('.json'));
  assert.ok(filename, `missing release table ${tableName}`);
  return JSON.parse(fs.readFileSync(path.join(configDirectory, filename), 'utf8'))[tableName];
}

const HERO_ID = 1000001;

function battleWith(statuses, { heroHp = 5000, heroMaxHp = 10000, round = 0 } = {}) {
  return {
    round,
    heroHp,
    heroMaxHp,
    activeSkillBuffers: statuses.map((status) => ({ ...status })),
  };
}

function afterAttackHeal(overrides = {}) {
  return {
    templateId: 80601,
    sourceId: HERO_ID,
    targetId: HERO_ID,
    attackType: 33,
    valuePercent: 10,
    expiresRound: Number.MAX_SAFE_INTEGER,
    permanent: true,
    healTrigger: 'afterAttack',
    healChance: 10,
    healCooldownRounds: 5,
    nextAvailableRound: 0,
    ...overrides,
  };
}

function onBlockHeal(overrides = {}) {
  return afterAttackHeal({
    templateId: 81201,
    valuePercent: 30,
    healTrigger: 'onBlock',
    healChance: 15,
    healCooldownRounds: 3,
    ...overrides,
  });
}

test('after-attack heal restores ValuePercent of max HP and starts the cooldown', () => {
  const battle = battleWith([afterAttackHeal()], { heroHp: 5000, heroMaxHp: 10000, round: 3 });
  const { healResults, events } = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: true,
    random: () => 0.05,
  });
  assert.equal(battle.heroHp, 6000);
  assert.equal(healResults.length, 1);
  assert.deepEqual({ ...healResults[0], order: 0 }, {
    livingId: HERO_ID,
    damageValue: -1000,
    absorbedValue: 0,
    leftValue: 6000,
    hpLimit: 10000,
    order: 0,
    index: 0,
    isHarmful: false,
    isCrit: false,
    isParry: false,
  });
  assert.equal(events[0].type, 'star-heal');
  assert.equal(events[0].trigger, 'afterAttack');
  assert.equal(battle.activeSkillBuffers[0].nextAvailableRound, 8);
});

test('after-attack heal does not fire on a missed chance roll or without damage', () => {
  const battle = battleWith([afterAttackHeal()], { heroHp: 5000, heroMaxHp: 10000 });
  const missed = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: true,
    random: () => 0.5,
  });
  assert.equal(missed.healResults.length, 0);
  assert.equal(battle.heroHp, 5000);

  const noDamage = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: false,
    random: () => 0,
  });
  assert.equal(noDamage.healResults.length, 0);
});

test('heal respects the cooldown and never overheals', () => {
  const battle = battleWith([afterAttackHeal({ nextAvailableRound: 9 })],
    { heroHp: 5000, heroMaxHp: 10000, round: 3 });
  const cooling = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: true,
    random: () => 0,
  });
  assert.equal(cooling.healResults.length, 0);

  const full = battleWith([afterAttackHeal()], { heroHp: 10000, heroMaxHp: 10000 });
  const fullResult = applyStarBattleTriggers(full, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: true,
    random: () => 0,
  });
  assert.equal(fullResult.healResults.length, 0);
  assert.equal(full.activeSkillBuffers[0].nextAvailableRound, 0);

  const almostFull = battleWith([afterAttackHeal()], { heroHp: 9500, heroMaxHp: 10000 });
  const capped = applyStarBattleTriggers(almostFull, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroDealtDamage: true,
    random: () => 0,
  });
  assert.equal(capped.healResults[0].damageValue, -500);
  assert.equal(almostFull.heroHp, 10000);
});

test('on-block heal fires only when the hero blocked', () => {
  const battle = battleWith([onBlockHeal()], { heroHp: 4000, heroMaxHp: 10000 });
  const blocked = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroBlocked: true,
    random: () => 0.1,
  });
  assert.equal(blocked.healResults.length, 1);
  assert.equal(blocked.healResults[0].damageValue, -3000);

  const notBlocked = battleWith([onBlockHeal()], { heroHp: 4000, heroMaxHp: 10000 });
  const missed = applyStarBattleTriggers(notBlocked, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroBlocked: false,
    heroDealtDamage: true,
    random: () => 0,
  });
  assert.equal(missed.healResults.length, 0);
});

test('on-attacked debuff pushes a temporary receive-crit reduction and refreshes it', () => {
  const marker = {
    templateId: 81001,
    sourceId: HERO_ID,
    targetId: HERO_ID,
    attackType: 31,
    valueAdd: 0,
    valuePercent: 0,
    expiresRound: Number.MAX_SAFE_INTEGER,
    permanent: true,
    onAttacked: { chance: 10, valueAdd: -40, durationRounds: 2 },
  };
  const battle = battleWith([marker], { round: 4 });
  const first = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroWasAttacked: true,
    random: () => 0.05,
  });
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].type, 'star-receive-crit-debuff');
  const debuff = battle.activeSkillBuffers.find((entry) => entry.starTemporaryDebuff === true);
  assert.equal(debuff.valueAdd, -40);
  assert.equal(debuff.expiresRound, 5);
  assert.equal(battle.activeSkillBuffers.length, 2);

  const refreshed = applyStarBattleTriggers(battle, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroWasAttacked: true,
    random: () => 0.05,
  });
  assert.equal(refreshed.events.length, 1);
  assert.equal(battle.activeSkillBuffers.length, 2);
  assert.equal(battle.activeSkillBuffers.find((entry) => entry.starTemporaryDebuff).expiresRound, 5);

  const missed = battleWith([marker], { round: 4 });
  const noRoll = applyStarBattleTriggers(missed, {
    heroId: HERO_ID,
    heroMaxHp: 10000,
    heroWasAttacked: true,
    random: () => 0.5,
  });
  assert.equal(noRoll.events.length, 0);
  assert.equal(missed.activeSkillBuffers.length, 1);
});
// Audit Fase 6, §8 — every Cosmos DefaultSkill resolves and its buffers
// use a battle AttackType the engine handles (15/16/17/20/31/32/33/43:
// 15/16/17/20/32/43 seed as permanent auras via battlePassiveSkillEffects,
// 31/33 fire through applyStarBattleTriggers above). The only
// exceptions are the Energine consumption effects (80000/80001: "Consume
// to gain extra 500 / 5000 EXP"), which are correctly NOT battle effects.
test('all Cosmos DefaultSkills resolve and their buffers are battle effects (audit Fase 6, §8)', () => {
  const stars = releaseRows('t_s_startemplate');
  const skills = new Map(releaseRows('t_s_skilltemplate')
    .map((row) => [Number(row.TemplateId), row]));
  const buffers = new Map(releaseRows('t_s_skillbuffertemplate')
    .map((row) => [Number(row.Id), row]));
  assert.equal(stars.length, 76, '76 star templates in the official config');
  const withDefault = stars.filter((star) => Number(star.DefaultSkill) > 0);
  assert.equal(withDefault.length, 35, '35 stars carry a DefaultSkill');
  const attackTypes = new Map();
  for (const star of withDefault) {
    const skill = skills.get(Number(star.DefaultSkill));
    assert.ok(skill, `star ${star.TemplateId} DefaultSkill ${star.DefaultSkill} resolves`);
    const bufferIds = String(skill.BufferIds || '').split(/[|,;]/)
      .map(Number).filter((id) => id > 0);
    assert.ok(bufferIds.length > 0, `DefaultSkill ${skill.TemplateId} has buffers`);
    for (const bufferId of bufferIds) {
      const buffer = buffers.get(bufferId);
      assert.ok(buffer, `buffer ${bufferId} resolves`);
      const attackType = Number(buffer.AttackType) || 0;
      attackTypes.set(attackType, (attackTypes.get(attackType) || 0) + 1);
    }
  }
  assert.deepEqual([...attackTypes.keys()].sort((a, b) => a - b),
    [15, 16, 17, 20, 31, 32, 33, 43, 80000, 80001],
    'the Cosmos DefaultSkill buffer AttackTypes');
  const expBuffers = [...attackTypes.entries()]
    .filter(([type]) => type === 80000 || type === 80001);
  assert.deepEqual(expBuffers, [[80000, 1], [80001, 2]],
    'only the Energine EXP buffers (80000/80001) are non-battle effects');
});
