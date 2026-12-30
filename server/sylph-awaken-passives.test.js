'use strict';

// Unit tests for the pet-awakening passive fixes (Problema 4, 30/12):
// the external audit found that server/sylph-battle-passives.js never
// processed enemy-targeted passives or passives with a textual chance —
// Campo Estático (Thor 723201) and Eletronavalha (Thor 724301) were the
// reported examples, but the same shapes exist in every family. Proven
// here against the real release tables, with deterministic rolls for the
// applier (no RNG in these tests):
//  - Every UseWay-2 pet passive of all 6 families is covered by exactly
//    one path (permanent / on-act / proc) — no passive is ignored, none
//    is applied twice. The only exclusions are documented gaps, not
//    oversights: Water's Heart 715301 (AT53 awakening-decay, no combat
//    hook exists for it) and Malediction of Shadow 742201 (AT51 on
//    enemies — enemies have no awakening meter in this battle model).
//  - The chance is the BUFFER's Random when it is a real percent
//    (Breath Shield 731201: 10, not the skill's Parameter3 15); only
//    when the buffer's Random is 100 and the description carries a
//    "% chance" does the skill's Parameter3 hold it (Static Field
//    723201: 15). Parameter3 is 15 on almost every learned passive
//    whatever its text says, so reading it blindly overstates the odds.
//  - Fire's Might 705201 ("upon each action" / "a cada ação") is an
//    on-act stacker, not a permanent +5%: the bare "upon action"
//    pattern missed its wording and the permanent resolver then
//    claimed it.
//  - The permanent resolver no longer requires TargetType 2: the data
//    splits the permanent masteries across TT1 (Spirit Fire Mastery
//    706301, Master of Water 715201, Master of Wind 733201, Abyssal
//    Shield 740201) and TT2 (Master of Thunder 724201), all self-buffs.
//  - The applier rolls the chance (Campo fires at 5%, not at 50%),
//    fires onCrit/onBlock/onAttacked/onAct only on their trigger,
//    heals Ocean Mirror's lowest-HP teammate (not the caster), and
//    debuffs a random enemy for the on-act enemy passives.
// Run: node --test server/sylph-awaken-passives.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  resolveSylphPermanentPassives,
  resolveSylphOnActPassives,
  resolveSylphWhenActiveAuras,
} = require('./sylph-battle-passives');
const {
  resolveSylphProcPassives,
  applyBattleProcPassives,
} = require('./battle-proc-passives');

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

// The full learned + innate passive set per family (followSkills +
// UseWay-2 changeSkills, as the pets carry them): the god passive is a
// property aura, the rest are the learned passives from the audit.
const FAMILIES = {
  fire: [701101, 702101, 703101, 7016001, 704201, 705201, 706201, 706301],
  water: [710101, 711101, 712101, 7026001, 713201, 714201, 715201, 715301],
  thunder: [719101, 720101, 721101, 7036001, 722201, 723201, 724201, 724301],
  wind: [728101, 729101, 730101, 7046001, 731201, 732201, 733201, 733301],
  dark: [737101, 738101, 739101, 7056001, 740201, 741201, 742201, 745501],
  light: [746101, 747101, 748101, 7066001, 749201, 750201, 751201, 754501],
};
// Documented gaps: no combat hook exists for these two, so no resolver
// claims them (they are skipped, not misapplied).
const KNOWN_GAPS = new Set([715301, 742201]);

function coverage(familyIds) {
  const permanent = resolveSylphPermanentPassives(familyIds, {
    skillTemplates, bufferRowsById, propertyRows, targetId: 1,
  }).statuses.map((status) => status.templateId);
  const onAct = resolveSylphOnActPassives(familyIds, {
    skillTemplates, bufferRowsById, targetId: 1,
  }).map((trigger) => trigger.templateId);
  const procs = resolveSylphProcPassives(familyIds, {
    skillTemplates, bufferRowsById, ownerLivingId: 1,
  });
  return { permanent, onAct, procs };
}

function fakeBattle(procIds, { heroHp = 5000, awaken = 100 } = {}) {
  return {
    round: 1,
    awaken,
    heroHp,
    heroMaxHp: 10000,
    sylphActor: { livingId: 1001, hp: 4000, maxHp: 8000 },
    guardActor: { livingId: 1002, hp: 9000, maxHp: 9000 },
    allyLivingIds: [],
    allyHp: [],
    allyMaxHp: [],
    enemyLivingIds: [101, 102],
    enemyHp: [8000, 8000],
    enemyMaxHp: [8000, 8000],
    activeSkillBuffers: [],
    clientBufferSeq: 0,
    procPassives: resolveSylphProcPassives(procIds, {
      skillTemplates, bufferRowsById, ownerLivingId: 1,
    }),
  };
}

for (const [family, ids] of Object.entries(FAMILIES)) {
  test(`every ${family} awakening passive is covered by exactly one path`, () => {
    const { permanent, onAct, procs } = coverage(ids);
    const all = [...permanent, ...onAct, ...procs.map((proc) => proc.templateId)];
    const dupes = all.filter((value, index) => all.indexOf(value) !== index);
    assert.deepEqual(dupes, [], `${family}: no passive may be applied twice (got ${dupes})`);
    const useWay2WithBuffers = ids.filter((id) => {
      const skill = skillTemplates.get(id);
      return skill && Number(skill.UseWay) === 2 && String(skill.BufferIds || '').trim();
    });
    const uncovered = useWay2WithBuffers.filter((id) => !all.includes(id) && !KNOWN_GAPS.has(id));
    assert.deepEqual(uncovered, [], `${family}: uncovered passives (got ${uncovered})`);
  });
}

test('permanent masteries cover TT1 and TT2, and exclude procs', () => {
  const { permanent } = coverage(FAMILIES.fire.concat(FAMILIES.water, FAMILIES.thunder, FAMILIES.wind, FAMILIES.dark));
  // TT1 masteries (the old TargetType-2 requirement dropped all four).
  for (const templateId of [706301, 715201, 733201, 740201, 724201]) {
    assert.ok(permanent.includes(templateId), `permanent must include ${templateId}`);
  }
  // Fire's Might is an on-act stacker, not a permanent buff.
  assert.ok(!permanent.includes(705201), 'Fire\'s Might 705201 must not be permanent');
  // Redeeming Light fires on block; it must not be a permanent buff.
  assert.ok(!permanent.includes(754501), 'Redeeming Light 754501 must not be permanent');
  // A permanent status is readable by the combat core: +15% crit for Maestria.
  const { statuses } = resolveSylphPermanentPassives([724201], {
    skillTemplates, bufferRowsById, propertyRows, targetId: 1,
  });
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].attackType, 16);
  assert.equal(statuses[0].valueAdd, 15);
  assert.equal(statuses[0].targetId, 1);
});

test("Fire's Might is an on-act stacker despite its wording", () => {
  const { onAct } = coverage(FAMILIES.fire);
  assert.ok(onAct.includes(705201), 'Fire\'s Might 705201 must resolve as on-act');
  const [trigger] = resolveSylphOnActPassives([705201], {
    skillTemplates, bufferRowsById, targetId: 1,
  });
  assert.equal(trigger.valuePercent, 5);
  assert.equal(trigger.maxStacks, 3);
  assert.equal(trigger.durationRounds, 3);
});

test('proc chances come from the buffer Random, not blindly from Parameter3', () => {
  const byTemplate = new Map(resolveSylphProcPassives(
    [704201, 706201, 713201, 723201, 724301, 731201, 733301, 741201, 745501, 749201, 750201, 751201, 754501],
    { skillTemplates, bufferRowsById, ownerLivingId: 1 },
  ).map((proc) => [proc.templateId, proc]));
  // Breath Shield's real chance is 10 (buffer Random); the skill's
  // Parameter3 is 15, like almost every learned passive.
  assert.equal(byTemplate.get(731201).chance, 10);
  assert.equal(byTemplate.get(731201).trigger, 'onAttacked');
  // Static Field's buffer Random is 100; its 15% lives in the skill's
  // Parameter3 together with the "% de chance" text.
  assert.equal(byTemplate.get(723201).chance, 15);
  assert.equal(byTemplate.get(723201).trigger, 'onAttack');
  assert.equal(byTemplate.get(723201).target, 'enemy');
  // Always-on triggers have chance 100.
  assert.equal(byTemplate.get(724301).chance, 100);
  assert.equal(byTemplate.get(724301).trigger, 'onCrit');
  assert.equal(byTemplate.get(751201).chance, 100);
  assert.equal(byTemplate.get(751201).trigger, 'onAttack');
  // Redeeming Light fires on block, not on crit (its text mentions
  // "Crit Hit" only as the effect).
  assert.equal(byTemplate.get(754501).trigger, 'onBlock');
  // Ocean Mirror heals the lowest-HP teammate; Dementia/Radiant Soul
  // debuff a random enemy when the hero acts.
  assert.equal(byTemplate.get(713201).target, 'lowestHpAlly');
  assert.equal(byTemplate.get(741201).target, 'randomEnemy');
  assert.equal(byTemplate.get(749201).target, 'randomEnemy');
  assert.equal(byTemplate.get(750201).trigger, 'onAct');
});

test('Campo Estático rolls its 15%: fires at 5%, not at 50%', () => {
  const low = fakeBattle([723201]);
  const fired = applyBattleProcPassives(low, {
    actorId: 1, targetId: 101, actorDealtDamage: true, random: () => 0.05,
  });
  assert.deepEqual(fired.fired.map((entry) => entry.templateId), [723201]);
  assert.equal(low.activeSkillBuffers.length, 1);
  assert.equal(low.activeSkillBuffers[0].templateId, 723201);
  assert.equal(low.activeSkillBuffers[0].targetId, 101);
  assert.equal(low.activeSkillBuffers[0].valueAdd, -20);
  assert.equal(low.activeSkillBuffers[0].attackType, 16);

  const high = fakeBattle([723201]);
  const missed = applyBattleProcPassives(high, {
    actorId: 1, targetId: 101, actorDealtDamage: true, random: () => 0.5,
  });
  assert.deepEqual(missed.fired, []);
  assert.equal(high.activeSkillBuffers.length, 0);
});

test('Eletronavalha adds +50 awakening on crit only, never without one', () => {
  const onCrit = fakeBattle([724301], { awaken: 100 });
  const fired = applyBattleProcPassives(onCrit, {
    actorId: 1, targetId: 101, actorDealtDamage: true, actorCrit: true, random: () => 0.99,
  });
  assert.equal(onCrit.awaken, 150);
  assert.deepEqual(fired.awakenResults, [{ skillId: 724301, templateId: 724301, added: 50 }]);

  const noCrit = fakeBattle([724301], { awaken: 100 });
  applyBattleProcPassives(noCrit, {
    actorId: 1, targetId: 101, actorDealtDamage: true, actorCrit: false, random: () => 0.0,
  });
  assert.equal(noCrit.awaken, 100, 'a non-crit must not add awakening points');

  const capped = fakeBattle([724301], { awaken: 2990 });
  applyBattleProcPassives(capped, {
    actorId: 1, targetId: 101, actorDealtDamage: true, actorCrit: true, random: () => 0.0,
  });
  assert.equal(capped.awaken, 3000, 'awakening points clamp at the 3000 cap');
});

test('Ocean Mirror heals the lowest-HP teammate, not the caster', () => {
  const battle = fakeBattle([713201], { heroHp: 9500 });
  battle.sylphActor.hp = 2000; // 25% — the lowest
  const outcome = applyBattleProcPassives(battle, {
    actorId: 1, targetId: 101, actorDealtDamage: true, random: () => 0.05,
  });
  assert.equal(battle.sylphActor.hp, 2800, 'the pet heals 10% of its own max HP (800)');
  assert.equal(battle.heroHp, 9500, 'the hero is untouched');
  assert.equal(outcome.healResults.length, 1);
  assert.equal(outcome.healResults[0].livingId, 1001);
  assert.equal(outcome.healResults[0].damageValue, -800);
});

test('on-act enemy passives debuff a random living enemy', () => {
  const battle = fakeBattle([741201, 749201]);
  battle.enemyHp = [0, 8000]; // only enemy 102 is alive
  const outcome = applyBattleProcPassives(battle, {
    actorId: 1, targetId: 0, actorDealtDamage: false, random: () => 0.99,
  });
  assert.deepEqual(
    outcome.fired.map((entry) => [entry.templateId, entry.targetId]),
    [[741201, 102], [749201, 102]],
  );
  assert.ok(battle.activeSkillBuffers.every((status) => status.targetId === 102));
});

test('onAttacked and onBlock procs fire only on their trigger', () => {
  // The strike being rolled is the ENEMY's attack on the hero: the
  // actor is the enemy (101), the target is the hero (1) — procApplies
  // matches onAttacked/onBlock procs against the target, not the actor.
  const attacked = fakeBattle([704201, 731201]);
  const fired = applyBattleProcPassives(attacked, {
    actorId: 101, targetId: 1, actorDealtDamage: true,
    targetWasAttacked: true, random: () => 0.05,
  });
  assert.deepEqual(
    fired.fired.map((entry) => entry.templateId).sort(),
    [704201, 731201],
  );
  const notAttacked = fakeBattle([704201, 731201]);
  const missed = applyBattleProcPassives(notAttacked, {
    actorId: 1, targetId: 101, actorDealtDamage: true, random: () => 0.05,
  });
  assert.deepEqual(missed.fired, [], 'taking no damage must not fire onAttacked procs');

  const blocked = fakeBattle([733301, 754501]);
  const blockFired = applyBattleProcPassives(blocked, {
    actorId: 101, targetId: 1, actorDealtDamage: true,
    targetBlocked: true, random: () => 0.0,
  });
  assert.deepEqual(
    blockFired.fired.map((entry) => entry.templateId).sort(),
    [733301, 754501],
  );
  assert.equal(blocked.awaken, 120, "Wind's Breath adds +20 awakening on block");
});
