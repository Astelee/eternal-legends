'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  consumeDamageTakenTriggers,
  damageTakenFlatForTarget,
  damageTakenPercentForTarget,
  makeDamageRageStatus,
  triggerDamageRage,
} = require('./advanced-talent-battle');

const HERO_ID = 1001;

test('Advanced Resurrection grants Rage only on actual damage, up to three times', () => {
  const battle = {
    round: 0,
    heroSp: 10,
    activeSkillBuffers: [],
  };
  battle.activeSkillBuffers.push(makeDamageRageStatus({
    templateId: 30101011,
    sourceId: HERO_ID,
    targetId: HERO_ID,
    round: battle.round,
    attackValue: 2,
    validRounds: 3,
    triggerCount: 3,
  }));

  assert.equal(battle.heroSp, 10, 'applying the buff does not grant Rage');
  assert.equal(triggerDamageRage({ battle, targetId: HERO_ID, damage: 0, heroId: HERO_ID, maxRage: 100 }), 0);
  assert.equal(triggerDamageRage({ battle, targetId: HERO_ID + 1, damage: 20, heroId: HERO_ID, maxRage: 100 }), 0);
  assert.deepEqual([1, 2, 3].map(() => triggerDamageRage({
    battle, targetId: HERO_ID, damage: 1, heroId: HERO_ID, maxRage: 100,
  })), [2, 2, 2]);
  assert.equal(battle.heroSp, 16);
  assert.equal(battle.activeSkillBuffers.length, 0, 'the trigger count is exhausted');
  assert.equal(triggerDamageRage({ battle, targetId: HERO_ID, damage: 1, heroId: HERO_ID, maxRage: 100 }), 0);
});

test('damage-taken talent debuff honors its per-target trigger limit and expiry', () => {
  const battle = {
    round: 1,
    activeSkillBuffers: [{
      templateId: 30103051,
      sourceId: HERO_ID + 1,
      targetId: HERO_ID + 1,
      attackType: 15,
      valuePercent: 22,
      remainingTriggers: 4,
      expiresRound: 2,
    }],
  };

  assert.equal(damageTakenPercentForTarget({ battle, targetId: HERO_ID }), 0);
  assert.equal(damageTakenPercentForTarget({ battle, targetId: HERO_ID + 1 }), 22);
  assert.equal(consumeDamageTakenTriggers({ battle, targetId: HERO_ID, damage: 100 }), 0);
  assert.equal(consumeDamageTakenTriggers({ battle, targetId: HERO_ID + 1, damage: 0 }), 0);
  assert.equal(battle.activeSkillBuffers[0].remainingTriggers, 4,
    'no damage means the trigger is not consumed');
  assert.equal(consumeDamageTakenTriggers({ battle, targetId: HERO_ID + 1, damage: 1 }), 1);
  assert.equal(battle.activeSkillBuffers[0].remainingTriggers, 3);

  battle.activeSkillBuffers[0].remainingTriggers = 1;
  consumeDamageTakenTriggers({ battle, targetId: HERO_ID + 1, damage: 1 });
  assert.equal(battle.activeSkillBuffers.length, 0, 'the fourth hit removes the exhausted debuff');

  battle.activeSkillBuffers.push({
    targetId: HERO_ID + 1, attackType: 15, valuePercent: 22,
    remainingTriggers: 4, expiresRound: 0,
  });
  assert.equal(damageTakenPercentForTarget({ battle, targetId: HERO_ID + 1 }), 0);
});

test('Advanced Resurrection expires after its configured rounds and respects the Rage cap', () => {
  const expired = {
    round: 3,
    heroSp: 98,
    activeSkillBuffers: [makeDamageRageStatus({
      templateId: 30101051,
      sourceId: HERO_ID,
      targetId: HERO_ID,
      round: 0,
      attackValue: 10,
      validRounds: 3,
      triggerCount: 3,
    })],
  };
  assert.equal(triggerDamageRage({
    battle: expired, targetId: HERO_ID, damage: 1, heroId: HERO_ID, maxRage: 100,
  }), 0);
  assert.equal(expired.heroSp, 98);
  assert.equal(expired.activeSkillBuffers.length, 0);

  const capped = {
    round: 0,
    heroSp: 98,
    activeSkillBuffers: [makeDamageRageStatus({
      templateId: 30101051,
      sourceId: HERO_ID,
      targetId: HERO_ID,
      round: 0,
      attackValue: 10,
      validRounds: 3,
      triggerCount: 3,
    })],
  };
  assert.equal(triggerDamageRage({
    battle: capped, targetId: HERO_ID, damage: 1, heroId: HERO_ID, maxRage: 100,
  }), 2);
  assert.equal(capped.heroSp, 100);
});

test('flat damage-taken reduction (passive 1000, AttackValue -200) sums valueAdd, not valuePercent', () => {
  const battle = {
    round: 0,
    activeSkillBuffers: [{
      // Buffer 1000: AttackType 15, AttackValue -200, ValuePercent 0.
      templateId: 1000,
      sourceId: 2002,
      targetId: 2002,
      attackType: 15,
      valuePercent: 0,
      valueAdd: -200,
      expiresRound: Number.MAX_SAFE_INTEGER,
    }],
  };
  assert.equal(damageTakenFlatForTarget({ battle, targetId: 2002 }), -200);
  assert.equal(damageTakenPercentForTarget({ battle, targetId: 2002 }), 0,
    'the flat buffer contributes nothing to the percent path');
  assert.equal(damageTakenFlatForTarget({ battle, targetId: 2003 }), 0);
});

test('flat and percent damage-taken reductions stack independently', () => {
  const battle = {
    round: 0,
    activeSkillBuffers: [
      {
        templateId: 1000, sourceId: 2002, targetId: 2002, attackType: 15,
        valuePercent: 0, valueAdd: -200, expiresRound: Number.MAX_SAFE_INTEGER,
      },
      {
        templateId: 920001, sourceId: 2002, targetId: 2002, attackType: 15,
        valuePercent: -110, valueAdd: 0, expiresRound: Number.MAX_SAFE_INTEGER,
      },
    ],
  };
  assert.equal(damageTakenFlatForTarget({ battle, targetId: 2002 }), -200);
  assert.equal(damageTakenPercentForTarget({ battle, targetId: 2002 }), -110);
});

test('flat damage-taken reduction honors expiry and trigger limits', () => {
  const expired = {
    round: 2,
    activeSkillBuffers: [{
      templateId: 1000, sourceId: 2002, targetId: 2002, attackType: 15,
      valuePercent: 0, valueAdd: -200, expiresRound: 1,
    }],
  };
  assert.equal(damageTakenFlatForTarget({ battle: expired, targetId: 2002 }), 0);
  const exhausted = {
    round: 0,
    activeSkillBuffers: [{
      templateId: 1000, sourceId: 2002, targetId: 2002, attackType: 15,
      valuePercent: 0, valueAdd: -200, expiresRound: Number.MAX_SAFE_INTEGER,
      remainingTriggers: 0,
    }],
  };
  assert.equal(damageTakenFlatForTarget({ battle: exhausted, targetId: 2002 }), 0);
});

test('AT502 shield-conditional reduction counts only with a live shield', () => {
  // Sacred Knight Mastery 10110200: -10% DMG taken when protected by
  // shield (ValuePercent -10, permanent passive). Without a shield the
  // mastery does nothing; with a live shield it rides in the same
  // percentModifier as AT15.
  const mastery = {
    templateId: 10110200, sourceId: 2002, targetId: 2002, attackType: 502,
    valuePercent: -10, expiresRound: Number.MAX_SAFE_INTEGER,
  };
  const at15 = {
    templateId: 1000, sourceId: 2002, targetId: 2002, attackType: 15,
    valuePercent: -5, expiresRound: Number.MAX_SAFE_INTEGER,
  };
  const shielded = {
    round: 0,
    activeSkillBuffers: [mastery, at15],
    activeSkillShields: [{ templateId: 1, targetId: 2002, remainingHp: 500, expiresRound: 2 }],
  };
  assert.equal(damageTakenPercentForTarget({ battle: shielded, targetId: 2002 }), -15,
    'shield live: AT502 -10% + AT15 -5%');
  const unshielded = { round: 0, activeSkillBuffers: [mastery, at15], activeSkillShields: [] };
  assert.equal(damageTakenPercentForTarget({ battle: unshielded, targetId: 2002 }), -5,
    'no shield: only AT15 counts');
  const depletedShield = {
    round: 0,
    activeSkillBuffers: [mastery, at15],
    activeSkillShields: [{ templateId: 1, targetId: 2002, remainingHp: 0, expiresRound: 2 }],
  };
  assert.equal(damageTakenPercentForTarget({ battle: depletedShield, targetId: 2002 }), -5,
    'a shield with 0 HP left is not live');
  const expiredShield = {
    round: 3,
    activeSkillBuffers: [mastery, at15],
    activeSkillShields: [{ templateId: 1, targetId: 2002, remainingHp: 500, expiresRound: 2 }],
  };
  assert.equal(damageTakenPercentForTarget({ battle: expiredShield, targetId: 2002 }), -5,
    'an expired shield is not live');
  const otherTargetShield = {
    round: 0,
    activeSkillBuffers: [mastery, at15],
    activeSkillShields: [{ templateId: 1, targetId: 2003, remainingHp: 500, expiresRound: 2 }],
  };
  assert.equal(damageTakenPercentForTarget({ battle: otherTargetShield, targetId: 2002 }), -5,
    'a shield on someone else does not count');
});
