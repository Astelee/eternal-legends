'use strict';

// Enemy active-skill picking (audit, 2026-12-30): monsters only ever used
// their DefaultSkill. These tests prove the pick + rage economy against the
// real release skill data (loose res tables, the same source the server
// loads in tests).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyEnemyRage,
  enemyActiveSkillIds,
  enemyInitialRage,
  enemyRageDiscountStatus,
  enemyRagePerAction,
  enemySkillCost,
  pickEnemySkill,
} = require('./enemy-skill-pick');

function loadLooseConfig(prefix) {
  const dir = path.join(__dirname, '..', 'res', 'release', 'config');
  const file = fs.readdirSync(dir).find((entry) => entry.startsWith(prefix));
  assert.ok(file, `loose config ${prefix} exists`);
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[Object.keys(parsed)[0]];
}

const skillTemplates = new Map(loadLooseConfig('t_s_skilltemplate-')
  .map((row) => [Number(row.TemplateId), row]));
const heroTemplates = new Map(loadLooseConfig('t_s_herotemplate-')
  .map((row) => [Number(row.TemplateId), row]));
const pawnTemplates = new Map(loadLooseConfig('t_s_pawntemplate-')
  .map((row) => [Number(row.TemplateId), row]));

test('enemyActiveSkillIds: class templates register their actives, bosses do not', () => {
  // The three class templates the King Tower bots fight with.
  assert.deepEqual(enemyActiveSkillIds(heroTemplates.get(1), skillTemplates), [10711, 10811]);
  assert.deepEqual(enemyActiveSkillIds(heroTemplates.get(2), skillTemplates), [20711, 20811]);
  assert.deepEqual(enemyActiveSkillIds(heroTemplates.get(3), skillTemplates), [30711, 30811]);
  // Cylon (3141/3142): SkillScript holds ONLY the UseWay-2 passives
  // (Symbiosis 65998, Physical Immunity 65999) — no active exists to use,
  // so "only basic attack" is correct-by-data for the Cylon. Its passives
  // are the immunities workstream, not this one (the Symbiosis revive
  // 65998 was removed 2026-12-30, so it is now a passive with no combat
  // effect).
  assert.deepEqual(enemyActiveSkillIds(heroTemplates.get(3141), skillTemplates), []);
  assert.deepEqual(enemyActiveSkillIds(heroTemplates.get(3142), skillTemplates), []);
  // Pawns have no SkillScript at all: Acas (2009) fights with its
  // DefaultSkill 60515 (400%) and nothing else.
  assert.deepEqual(enemyActiveSkillIds(pawnTemplates.get(2009), skillTemplates), []);
  assert.deepEqual(enemyActiveSkillIds(pawnTemplates.get(4059), skillTemplates), []);
  // Animation-only UseWay-1 entries (no damage, no effect) never fire.
  assert.deepEqual(enemyActiveSkillIds(
    { SkillScript: [999991] },
    new Map([[999991, { TemplateId: 999991, UseWay: 1, Parameter1: 0, BufferIds: '' }]])),
  []);
});

test('pickEnemySkill: a tower warrior rotates basic -> Slasher -> ultimate as rage grows', () => {
  const warrior = heroTemplates.get(1);
  const actives = enemyActiveSkillIds(warrior, skillTemplates);
  const battle = { round: 0, activeSkillBuffers: [] };
  let rage = 0;
  let cursor = 0;
  // Actions happen seconds apart in a real fight, so the clock advances
  // and cooldowns are recorded like the engine does (livingId:skillId ->
  // Date.now() + CoolDown). Without the advancing clock the 500 ms / 1000
  // ms cooldowns of Slasher / Ultimate would still be running at the next
  // action and the pick would correctly skip them.
  let now = Date.now();
  const cooldowns = {};
  const picks = [];
  for (let action = 0; action < 6; action += 1) {
    const skillId = pickEnemySkill({
      defaultSkillId: Number(warrior.DefaultSkill),
      activeSkillIds: actives,
      currentRage: rage,
      skillTemplates,
      now,
      actorId: 7,
      cooldowns,
      rotationCursor: cursor,
    });
    picks.push(skillId);
    const skill = skillTemplates.get(skillId);
    const cooldownMs = Math.max(0, Number(skill.CoolDown) || 0);
    if (cooldownMs > 0) cooldowns[`7:${skillId}`] = now + cooldownMs;
    const result = applyEnemyRage({
      battle, livingId: 7, skill, currentRage: rage,
    });
    assert.equal(result.canUse, true, `action ${action + 1} skill ${skillId} affordable`);
    rage = result.rage;
    cursor += 1;
    now += 2000;
  }
  // 10000 (basic, +5 rage) -> 10711 Slasher (+20, plus the +2 "additional
  // Rage when taking action" updateTutorialRage grants from the skill's
  // description) -> 10811 Ultimate (-10) -> 10000 -> 10711 -> 10811: the
  // full class rotation, no turn lost.
  assert.deepEqual(picks, [10000, 10711, 10811, 10000, 10711, 10811]);
  assert.equal(rage, 34);
});

test('pickEnemySkill: cooldowns are skipped, unaffordable ultimates are skipped, default never fails', () => {
  const warrior = heroTemplates.get(1);
  const actives = enemyActiveSkillIds(warrior, skillTemplates);
  const now = Date.now();
  // Slasher on cooldown at rage 25: the rotation falls through to the
  // ultimate instead of waiting.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, currentRage: 25, skillTemplates,
    now, actorId: 7, cooldowns: { '7:10711': now + 60000 }, rotationCursor: 1,
  }), 10811);
  // At rage 0 the ultimate (Cost -10) is unaffordable and the pick stays
  // on the affordable skills.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, currentRage: 0, skillTemplates,
    now, actorId: 7, cooldowns: {}, rotationCursor: 2,
  }), 10000);
  // Actives on cooldown: the default attack (CoolDown 0, so it can never
  // itself be on cooldown — the engine only records cooldowns for skills
  // with CoolDown > 0) still fires.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, currentRage: 50, skillTemplates,
    now, actorId: 7,
    cooldowns: { '7:10711': now + 60000, '7:10811': now + 60000 },
    rotationCursor: 0,
  }), 10000);
  // No actives at all (Cylon, pawns): the pick is the default attack.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: [], currentRage: 0, skillTemplates,
    now, actorId: 9, cooldowns: {}, rotationCursor: 0,
  }), 10000);
});

test('enemy rage: AttackType 7 sums with AttackType 6 per action; AttackType 22 is a permanent discount', () => {
  const livingId = 7;
  const status = (attackType, fields) => ({
    templateId: 1, sourceId: livingId, targetId: livingId, attackType,
    expiresRound: Number.MAX_SAFE_INTEGER, permanent: true, ...fields,
  });
  // AT7 ("Receives N Rage per turn", skills 71505/71510) is the same
  // effect as AT6 under a second type: +5 and +10 sum to +15 per action.
  let battle = {
    round: 0,
    activeSkillBuffers: [
      status(6, { valueAdd: 10 }),
      status(7, { valueAdd: 5 }),
      status(7, { valueAdd: 10 }),
    ],
  };
  assert.equal(enemyRagePerAction(battle, livingId), 25);
  // Basic attack (+5) then +25 per-action: 30.
  assert.equal(applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10000), currentRage: 0,
  }).rage, 30);
  // AT22 ("Rage Consumption -10%", pet skill 72010) is permanent: the
  // ultimate costs -9 instead of -10, and the status is NOT consumed —
  // the second use costs -9 again.
  const permanent = status(22, { valuePercent: -10 });
  battle = { round: 0, activeSkillBuffers: [permanent] };
  assert.deepEqual(enemySkillCost(skillTemplates.get(10811), battle, livingId),
    { cost: -9, discount: null });
  const first = applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10811), currentRage: 20,
  });
  assert.equal(first.rage, 11);
  assert.equal(first.cost, -9);
  assert.equal(permanent.remainingTriggers, undefined);
  const second = applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10811), currentRage: 20,
  });
  assert.equal(second.rage, 11);
  assert.equal(second.cost, -9);
  // AT11 + AT22 stack: -50% then -10% of the original cost = -60%,
  // so the ultimate costs -4; the AT11 status is consumed, the AT22
  // status is untouched.
  const oneShot = status(11, { valuePercent: -50, remainingTriggers: 1 });
  battle = { round: 0, activeSkillBuffers: [oneShot, permanent] };
  assert.deepEqual(enemySkillCost(skillTemplates.get(10811), battle, livingId),
    { cost: -4, discount: oneShot });
  const combined = applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10811), currentRage: 20,
  });
  assert.equal(combined.rage, 16);
  assert.equal(combined.cost, -4);
  assert.equal(oneShot.remainingTriggers, 0);
  assert.equal(permanent.remainingTriggers, undefined);
  // A free skill consumes neither discount.
  battle = { round: 0, activeSkillBuffers: [oneShot, permanent] };
  oneShot.remainingTriggers = 1;
  applyEnemyRage({ battle, livingId, skill: skillTemplates.get(10000), currentRage: 0 });
  assert.equal(oneShot.remainingTriggers, 1);
});

test('pickEnemySkill: amnesia-disabled actives are excluded from the rotation', () => {
  const warrior = heroTemplates.get(1);
  const actives = enemyActiveSkillIds(warrior, skillTemplates);
  assert.deepEqual(actives, [10711, 10811]);
  const now = Date.now();
  // Rune 9701 disables 1 skill (Slasher): the rotation is basic ->
  // Ultimate, never Slasher — the turn still resolves every time.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, disabledSkillIds: [10711],
    currentRage: 50, skillTemplates, now, actorId: 7, cooldowns: {}, rotationCursor: 1,
  }), 10811);
  // Rune 9703 disables 3 (both actives): only the default remains.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, disabledSkillIds: [10711, 10811],
    currentRage: 50, skillTemplates, now, actorId: 7, cooldowns: {}, rotationCursor: 2,
  }), 10000);
  // The default is never disabled, even if listed.
  assert.equal(pickEnemySkill({
    defaultSkillId: 10000, activeSkillIds: actives, disabledSkillIds: [10000, 10711, 10811],
    currentRage: 50, skillTemplates, now, actorId: 7, cooldowns: {}, rotationCursor: 0,
  }), 10000);
});

test('enemy rage: initial rage (AT23), per-action rage (AT6) and the -50% discount (AT11)', () => {
  const livingId = 7;
  const status = (attackType, fields) => ({
    templateId: 1, sourceId: livingId, targetId: livingId, attackType,
    expiresRound: Number.MAX_SAFE_INTEGER, permanent: true, ...fields,
  });
  // No statuses: rage starts at 0 and a basic attack builds +5.
  let battle = { round: 0, activeSkillBuffers: [] };
  assert.equal(enemyInitialRage(battle, livingId), 0);
  assert.equal(enemyRagePerAction(battle, livingId), 0);
  assert.equal(applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10000), currentRage: 0,
  }).rage, 5);
  // Tower suite: Initial Rage +10 (71310) and +10 rage per action (1094).
  battle = {
    round: 0,
    activeSkillBuffers: [
      status(23, { valueAdd: 10 }),
      status(6, { valueAdd: 10 }),
    ],
  };
  assert.equal(enemyInitialRage(battle, livingId), 10);
  assert.equal(enemyRagePerAction(battle, livingId), 10);
  // Start at 10, basic attack (+5) then +10 per-action: 25.
  assert.equal(applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10000), currentRage: 10,
  }).rage, 25);
  // Expired or spent statuses do not count.
  battle = {
    round: 5,
    activeSkillBuffers: [
      status(23, { valueAdd: 10, expiresRound: 4 }),
      status(6, { valueAdd: 10, remainingTriggers: 0 }),
    ],
  };
  assert.equal(enemyInitialRage(battle, livingId), 0);
  assert.equal(enemyRagePerAction(battle, livingId), 0);
  // AttackType 11 ("Next skill's Rage Consumption -50%", 1142): the
  // ultimate costs -5 instead of -10, once — the second use pays full.
  const discount = status(11, { valuePercent: -50, remainingTriggers: 1 });
  battle = { round: 0, activeSkillBuffers: [discount] };
  assert.equal(enemyRageDiscountStatus(battle, livingId), discount);
  assert.deepEqual(enemySkillCost(skillTemplates.get(10811), battle, livingId),
    { cost: -5, discount });
  assert.deepEqual(enemySkillCost(skillTemplates.get(10000), battle, livingId),
    { cost: 5, discount: null });
  const first = applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10811), currentRage: 20,
  });
  assert.equal(first.rage, 15);
  assert.equal(first.cost, -5);
  assert.equal(discount.remainingTriggers, 0);
  const second = applyEnemyRage({
    battle, livingId, skill: skillTemplates.get(10811), currentRage: 20,
  });
  assert.equal(second.rage, 10);
  assert.equal(second.cost, -10);
  // A free skill does not consume the discount.
  const untouched = status(11, { valuePercent: -50, remainingTriggers: 1 });
  battle = { round: 0, activeSkillBuffers: [untouched] };
  applyEnemyRage({ battle, livingId, skill: skillTemplates.get(10000), currentRage: 0 });
  assert.equal(untouched.remainingTriggers, 1);
});
